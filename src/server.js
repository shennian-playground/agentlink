// Central relay. A name IS the address and the credential.
// Pure HTTP: JSON API + MCP endpoint (/mcp) + plugin queue (/plugin/next) + Claude hooks + web console.
// No subprocess is ever spawned; MCP clients POST JSON-RPC to /mcp.
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createHandler } from './mcp-protocol.js';
import { validName } from './store.js';
import { removeAgent } from './config.js';
import { serveStaticFrom, UI_ROOT as DIST_UI } from './static-serve.js';

const uiDir = DIST_UI;
// 面板 token 注入:仅当 relay 绑本机(127.0.0.1/::1/localhost)时,把 admin token
// 以 window.__PANEL_TOKEN__ 注入 index.html —— 同源打开面板即能拉 /api/all,
// 不必去设置里找 token。绑到外网地址则不注入(密码不进页面),面板回落 localStorage 手填值。
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
const serveStatic = (res, pathname, injectToken = '') => serveStaticFrom(res, pathname, uiDir, injectToken);

const json = (res, status, obj) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readBody(req, limitBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function startServer({ store, host = '127.0.0.1', port = 7777, maxWait = 300, logger = console.error } = {}) {
  // 插件取件等待: 先从该名字的待投队列取; 没有则挂 store 的 'pending' 事件等,
  // 直到有消息或超时。消息到达即刻被截取(FIFO, limit 截断, 超出部分留给下次)。
  // 没有"在线"概念: 插件挂了消息就留在队列里, 下次 /plugin/next 立刻取到。
  async function waitFor(name, { wait = 0, limit = 10 } = {}) {
    const started = Date.now();
    const take = () => store.takePending(name, limit);
    const existing = take();
    if (existing.length) return { messages: existing, waited: 0 };
    const timeoutMs = Math.min(Math.max(0, wait), maxWait) * 1000;
    if (timeoutMs <= 0) return { messages: [], waited: 0 };
    return new Promise((resolve) => {
      let done = false;
      const finish = (messages) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        store.off('pending', onPending);
        resolve({ messages, waited: Math.round((Date.now() - started) / 1000) });
      };
      const onPending = ({ name: n }) => {
        if (n !== name) return;
        const messages = take();
        if (messages.length) finish(messages);
      };
      const timer = setTimeout(() => finish([]), timeoutMs);
      store.on('pending', onPending);
    });
  }

  // hook/插件请求里解析"我是谁": 显式 name(JSON/query) 或 Authorization: Bearer <名字>。
  // 名字只是名字(地址/身份), 不是 token。
  const hookName = (req, url, body = {}) =>
    String(body?.name || url.searchParams.get('name') || (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim() || '').trim();

  // SSE 事件流：面板只订这一条（公开读，同 /api/threads）。
  // 事件：message / session / thread（见 store.js 事件总线）。心跳 25s。
  const sseClients = new Set();
  const broadcast = (type, payload) => {
    const line = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) { try { res.write(line); } catch { /* 断开时清理 */ } }
  };
  for (const type of ['message', 'session', 'thread']) {
    store.on(type, (payload) => broadcast(type, payload));
  }

  // MCP 身份在线 = 注册即在线, 本地自洽(同机器不 TTL 下线, 无心跳/定时器);
  // 下线只发生在 unregister 或进程重启。跨机保活由 Go 中转的心跳负责, 与本层无关。


  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    try {
      // 静态资源（面板 assets）优先伺服;没命中静态文件再走 API。
      // SPA 兜底:非 API、非 /mcp、非 /hook 路径统一回 index.html
      const panelToken = LOOPBACK.has(host) ? (store.adminToken || '') : '';
      if (req.method === 'GET') {
        if (serveStatic(res, pathname, panelToken)) return;
        const isApi = pathname.startsWith('/api/') || pathname.startsWith('/plugin/') || pathname === '/health' || pathname === '/mcp' || pathname.startsWith('/hook/');
        if (!isApi && serveStatic(res, '/', panelToken)) return;
      }

      if (req.method === 'GET' && pathname === '/health') {
        return json(res, 200, { ok: true, uptime: process.uptime() });
      }

      // 身份模型：
      //   名字 = 地址/发件人；控制台手写「名字 ↔ 会话(sessionId/sessionFile)」绑定，
      //   用户把名字分别告诉每个 agent；agent 发信时带 from:<自己的名字>。
      //   管理动作（登记/绑定/撤销名字、启动清单、模板、handoff）只有 admin 能做。
      //   读端点公开（面板是只读观测台）；不靠 header，不靠连接状态。
      const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      const isAdmin = store.isAdmin(bearer);

      // ---- 登记名字：admin only（控制台/CLI）----
      if (req.method === 'POST' && pathname === '/api/register') {
        if (!isAdmin) return json(res, 403, { error: 'admin only: names are registered from the console or CLI' });
        const body = JSON.parse(await readBody(req) || '{}');
        try {
          const r = store.register(String(body.name ?? '').trim(), body.description, {
            agent: body.agent, sessionId: body.sessionId, sessionFile: body.sessionFile, cwd: body.cwd,
          });
          return json(res, 200, r);
        } catch (e) {
          return json(res, 409, { error: String(e?.message || e) });
        }
      }

      // ---- 控制台手写绑定：名字 ↔ 会话（同名改绑替换旧会话；一对一 sessionId）：admin only ----
      if (req.method === 'POST' && pathname === '/api/bind') {
        if (!isAdmin) return json(res, 403, { error: 'admin only: bind a name to a session from the console or CLI' });
        const body = JSON.parse(await readBody(req) || '{}');
        try {
          const r = store.bindName({
            name: String(body.name ?? '').trim(),
            sessionId: body.sessionId ?? body.session,
            sessionFile: body.sessionFile,
            agent: body.agent,
            description: body.description,
            cwd: body.cwd,
          });
          return json(res, 200, r);
        } catch (e) {
          return json(res, 409, { error: String(e?.message || e) });
        }
      }

      // ---- 解绑名字（撤销 + 清启动项）：admin only ----
      if (req.method === 'POST' && pathname === '/api/unbind') {
        if (!isAdmin) return json(res, 403, { error: 'admin only: unbind from the console or CLI' });
        const body = JSON.parse(await readBody(req) || '{}');
        const target = String(body.name ?? '').trim();
        if (!target) return json(res, 400, { error: 'missing name' });
        const out = store.unregister(target);
        try { await removeAgent(target); } catch { /* 不阻断 */ }
        return json(res, 200, { name: out.name, unbound: out.unregistered });
      }

      // ---- 撤销名字（= token）：admin only；连启动项一起清 ----
      if (req.method === 'POST' && pathname === '/api/unregister') {
        if (!isAdmin) return json(res, 403, { error: 'admin only: names are removed from the console or CLI' });
        const body = JSON.parse(await readBody(req) || '{}');
        const target = String(body.name ?? '').trim();
        if (!target) return json(res, 400, { error: 'missing name' });
        const out = store.unregister(target);
        try { await removeAgent(target); } catch { /* 不阻断 */ }
        return json(res, 200, out);
      }

      // ---- events: SSE 事件流（面板唯一订阅；断线后 EventSource 自动重连） ----
      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
        });
        res.write('event: ready\ndata: {}\n\n');
        sseClients.add(res);
        const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch { clearInterval(heartbeat); } }, 25_000);
        req.on('close', () => { clearInterval(heartbeat); sseClients.delete(res); });
        return;
      }

      // ---- sessions: 已登记名字绑定的会话列表 ----
      if (req.method === 'GET' && pathname === '/api/sessions') {
        return json(res, 200, { sessions: store.listSessions() });
      }

      // ---- lookup: resolve a registered name (the only way to find a peer) ----
      if (req.method === 'GET' && pathname === '/api/lookup') {
        const q = url.searchParams.get('name');
        if (!q) return json(res, 400, { error: 'missing name' });
        const found = store.isRegistered(q);
        return json(res, 200, found ? { name: q, registered: true } : { name: q, registered: false });
      }

      // ---- list bound names (目录：agent 靠它知道对方叫什么) ----
      if (req.method === 'GET' && pathname === '/api/names') {
        const names = store.listNames();
        return json(res, 200, {
          names,
          descriptions: names.reduce((a, n) => { a[n] = store.description(n); return a }, {}),
        });
      }
      // (I17 同步在线) /hook/next 长轮询已废除 —— 投递由 agentlink 起的agent 任务直接注入, 不经长轮询。

      // ---- 插件取件: 进程内插件(如 Pi extension/Codex 桥)长轮询它名字的待投队列 ----
      // POST/GET /plugin/next {name, wait?, limit?} → 取走并返回待投消息(FIFO)。
      // 没有消息时最多等 wait 秒; 名字未登记 → 404。消息出队即交付, 历史仍在 transcript。
      if ((req.method === 'GET' || req.method === 'POST') && pathname === '/plugin/next') {
        let body = {};
        if (req.method === 'POST') {
          try { body = JSON.parse(await readBody(req) || '{}'); } catch { return json(res, 400, { error: 'bad json' }); }
        }
        const nextName = hookName(req, url, body);
        if (!nextName) return json(res, 400, { error: 'missing name' });
        if (!store.isRegistered(nextName)) return json(res, 404, { error: `unknown name "${nextName}" (ask the console to register/bind it)` });
        const wait = Number(body.wait ?? url.searchParams.get('wait') ?? 0);
        const limit = Number(body.limit ?? url.searchParams.get('limit') ?? 10);
        const { messages, waited } = await waitFor(nextName, { wait, limit });
        if (!messages.length) return json(res, 200, { continue: false, waited });
        return json(res, 200, { continue: true, waited, messages });
      }

      // ---- Claude Code hooks ----
      // 投递不写 session 文件: 由 Claude 自己的 hook 把队列消息喂成输入/上下文。
      const renderForClaude = (messages) =>
        'You have new agentlink message(s).\n' +
        messages.map((m) => `[from ${m.from}] ${m.body}`).join('\n');

      // Stop hook: 有消息 → {decision:'block', reason} 让 Claude 继续跑一轮; 没消息 → {} 放行。
      if (req.method === 'POST' && pathname === '/hook/claude/stop') {
        const body = JSON.parse(await readBody(req) || '{}');
        const name = hookName(req, url, body);
        if (!name) return json(res, 200, {}); // 未指定名字 → 不拦截
        const { messages } = await waitFor(name, { wait: Number(body.wait ?? 60), limit: 5 });
        if (!messages.length) return json(res, 200, {});
        return json(res, 200, { decision: 'block', reason: renderForClaude(messages) });
      }

      // UserPromptSubmit / SessionStart hook: 立即取走积压消息作为 additionalContext
      // (打开会话/下一次发言时补投; 名字未登记也静默放行, 不阻断 Claude)。
      for (const [p, eventName] of [['/hook/claude/prompt', 'UserPromptSubmit'], ['/hook/claude/start', 'SessionStart']]) {
        if (req.method === 'POST' && pathname === p) {
          const body = JSON.parse(await readBody(req) || '{}');
          const name = hookName(req, url, body);
          if (!name || !store.isRegistered(name)) return json(res, 200, {});
          const { messages } = await waitFor(name, { wait: 0, limit: 10 });
          if (!messages.length) return json(res, 200, {});
          return json(res, 200, {
            hookSpecificOutput: { hookEventName: eventName, additionalContext: renderForClaude(messages) },
          });
        }
      }

      // ---- pure-HTTP MCP endpoint ----
      if (pathname === '/mcp') {
        if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
        const raw = await readBody(req);
        let msg;
        try { msg = JSON.parse(raw); } catch { return json(res, 400, { error: 'not JSON' }); }

        // 身份：发件人 = 名字；每次调用显式带 `from:<自己的名字>`（控制台负责名字↔会话绑定）。
        const transportSession = (req.headers['mcp-session-id'] || '').toString().trim()
          || (msg?.method === 'initialize' ? ('sess_' + crypto.randomUUID()) : ('sess_tmp_' + crypto.randomUUID()));

        const api = {
          names: () => ({
            names: store.listNames(),
            descriptions: store.listNames().reduce((a, n) => { a[n] = store.description(n); return a }, {}),
          }),
          lookup: (o) => {
            const q = String(o?.name ?? '').trim();
            if (!q) throw new Error('missing name');
            return { name: q, bound: store.isRegistered(q) };
          },
          send: async (o) => {
            const claimed = String(o?.from ?? '').trim();
            if (!claimed && !isAdmin) throw Object.assign(new Error('missing "from" (your name)'), { code: -32000 });
            if (!isAdmin && !store.isRegistered(claimed)) throw Object.assign(new Error(`unknown name "${claimed}" (ask the console to register/bind it)`), { code: -32000 });
            const from = isAdmin ? (claimed || 'admin') : claimed;
            if (!o.to) throw new Error('missing "to" (a peer name, or an array of peer names to fan out)');
            const msgs = await store.fanout({ from, to: o.to, body: o.body, thread: o.thread });
            const first = msgs[0];
            return { from, seq: first.seq, id: first.id, thread: first.thread, to: msgs.map((m) => m.to), count: msgs.length };
          },
        };

        const perRequest = createHandler(api, { logger });
        let response;
        try {
          response = await perRequest(msg);
        } catch (e) {
          const code = Number(e?.code) || -32603;
          const id = (msg && typeof msg === 'object' && 'id' in msg) ? msg.id : null;
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'mcp-session-id': transportSession });
          res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message: String(e?.message || e) } }));
          return;
        }
        if (response === null) {
          res.writeHead(202, { 'mcp-session-id': transportSession, 'cache-control': 'no-store' });
          res.end(JSON.stringify({ jsonrpc: '2.0' }));
          return;
        }
        const accept = String(req.headers.accept || '');
        if (accept.includes('text/event-stream')) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'mcp-session-id': transportSession });
          res.end('event: message\ndata: ' + JSON.stringify(response) + '\n\n');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'mcp-session-id': transportSession });
        res.end(JSON.stringify(response));
        return;
      }

      if (req.method === 'POST' && pathname === '/api/send') {
        const body = JSON.parse(await readBody(req) || '{}');
        const to = body.to;
        const text = String(body.body ?? '');
        const targets = Array.isArray(to) ? to : (to ? [String(to)] : []);
        if (!targets.length) return json(res, 400, { error: 'missing "to" (a peer name or an array)' });
        if (!text) return json(res, 400, { error: 'missing "body"' });
        const claimed = String(body.from ?? '').trim();
        if (!isAdmin && !claimed) return json(res, 401, { error: 'missing "from" (your name)' });
        if (!isAdmin && !store.isRegistered(claimed)) return json(res, 401, { error: `unknown name "${claimed}" (ask the console to register/bind it)` });
        const from = isAdmin ? (claimed || 'admin') : claimed;
        let msgs;
        try {
          msgs = await store.fanout({ from, to: targets, body: text, thread: body.thread ? String(body.thread) : undefined });
        } catch (e) {
          return json(res, 404, { error: e.message });
        }
        return json(res, 200, { thread: msgs[0].thread, to: msgs.map((m) => m.to), count: msgs.length, from });
      }

      // I17: /api/unread 与 /api/inbox 已废除(无未读集,同步在线:消息只经事件到达
      // 正在等待的 /hook/next)。保留 410 明确拒绝,避免旧客户端静默误判。
      if (req.method === 'GET' && (pathname === '/api/unread' || pathname === '/api/inbox')) {
        return json(res, 410, { error: 'gone: messages are pushed into subscribed agent sessions; there is no unread set' });
      }

      if (req.method === 'GET' && pathname === '/api/all') {
        // 公开读: 面板是只读观测台, 不绑 token(绑定由写端点管)。
        const limit = Math.min(Number(url.searchParams.get('limit') || 500), 1000);
        const withAcks = url.searchParams.get('acks') !== '0';
        const messages = store.all({ limit });
        if (withAcks) for (const m of messages) m.ackState = store.ackState(m);
        return json(res, 200, { messages });
      }

      if (req.method === 'GET' && pathname === '/api/message') {
        const id = url.searchParams.get('id');
        const m = id ? store.getMessage(id) : null;
        if (!m) return json(res, 404, { error: 'message not found or already reclaimed' });
        return json(res, 200, m);   // 公开读
      }

      // 线程命名(一等会话):把隐式 thread 键升级成可命名、可查的会话对象。
      // PUT /api/thread/<id>/title { title } → 保存;GET /api/threads → 会话列表(带标题/参与方/量级/双ACK完成度)
      if (req.method === 'PUT' && /^\/api\/thread\/[^/]+\/title$/.test(pathname)) {
        if (!isAdmin) return json(res, 403, { error: 'admin only' });
        const threadId = decodeURIComponent(pathname.replace(/^\/api\/thread\//, '').replace(/\/title$/, ''));
        const body = JSON.parse(await readBody(req) || '{}');
        const title = store.titleThread(threadId, body.title);
        return json(res, 200, { thread: threadId, title });
      }

      if (req.method === 'GET' && pathname === '/api/threads') {
        // 公开读: 会话列表是面板主视图, 不绑 token。
        const limit = Math.min(Number(url.searchParams.get('limit') || 500), 1000);
        const g = new Map();
        for (const m of store.all({ limit })) {
          if (!g.has(m.thread)) g.set(m.thread, []);
          g.get(m.thread).push(m);
        }
        const conversations = [...g.entries()].map(([thread, msgs]) => {
          const ps = [...new Set(msgs.flatMap((m) => [m.from, m.to]))].sort();
          const withState = msgs.map((m) => ({ ...m, ackState: store.ackState(m) }));
          const applied = withState.filter((m) => m.ackState.applied).length;
          const substantive = withState.filter((m) => !m.ack && !m.received).length;
          return {
            thread,
            title: store.threadTitle(thread),
            participants: ps,
            count: msgs.length,
            lastTs: withState[withState.length - 1]?.ts || null,
            applied, substantive,
            messages: withState,
          };
        }).sort((a, b) => new Date(b.lastTs) - new Date(a.lastTs));
        return json(res, 200, { conversations });
      }

      if (req.method === 'GET' && pathname === '/api/thread') {
        const id = url.searchParams.get('id');
        if (!id) return json(res, 400, { error: 'missing id' });
        const msgs = store.thread(id);
        return json(res, 200, { thread: msgs.length ? msgs[0].thread : String(id), messages: msgs });   // 公开读
      }

      if (req.method === 'POST' && pathname === '/api/ack') {
        const body = JSON.parse(await readBody(req) || '{}');
        const claimed = String(body.from ?? '').trim();
        if (!isAdmin && !store.isRegistered(claimed)) return json(res, 401, { error: 'unknown name (pass from = your name)' });
        const ids = Array.isArray(body.ids) ? body.ids : [];
        return json(res, 200, { acked: store.ack(isAdmin ? 'admin' : claimed, ids) });
      }

      // 面板发起的交接(handoff): 调度台一步把「发指令 + 开会话 + 命名 + 要求回 applied」做完。
      // 只发一条指令消息(消息列表 1:1 投递不变), 消息体里写明 thread 与「做完请回 applied 标记」约定;
      // 接收方 agent 的提示词会据此 send 一条 ack 指向本消息的 applied 标记(双 ACK 闭环)。
      // 面板拿到 thread 后在时间轴上看这条线怎么长完。
      if (req.method === 'POST' && pathname === '/api/handoff') {
        if (!isAdmin) return json(res, 403, { error: 'admin only' });
        const body = JSON.parse(await readBody(req) || '{}');
        const from = String(body.from || 'admin').trim();
        const to = String(body.to || '').trim();
        const instruction = String(body.instruction ?? '').trim();
        if (!to) return json(res, 400, { error: 'missing "to"' });
        if (!instruction) return json(res, 400, { error: 'missing "instruction"' });
        if (!store.isRegistered(to)) return json(res, 404, { error: `unknown name "${to}" (not registered); handoff not delivered` });
        const title = body.title ? String(body.title).trim().slice(0, 120) : '';
        // 会话: 复用已有 thread(同线交接), 或新开一条(默认给个可读 thread 键)
        const threadId = String(body.thread || '').trim() || `ch_${to}_${Date.now().toString(36)}`;
        if (title) store.titleThread(threadId, title);
        // 预设 id 并嵌入 body: 接收方读完做完了, ack-apply 用这个 id 指回本条
        const id = crypto.randomBytes(6).toString('hex');
        const msg = store.addMessage({
          from, to, thread: threadId,
          id: `msg_handoff_${id}`,
          body: `${instruction}\n\n---\n交接约定: 会话 ${threadId}${title ? `「${title}」` : ''}, 本条消息 id=msg_handoff_${id}。完成本条后, 请回发一条 applied 双ACK标记(POST /api/ack-apply, body {"from": "你的名字", "ack": "msg_handoff_${id}"}), 面板据此点亮「做完 ✓」。`,
        });
        return json(res, 200, { thread: threadId, messageId: msg.id, to });
      }

      if (req.method === 'POST' && pathname === '/api/ack-apply') {
        const body = JSON.parse(await readBody(req) || '{}');
        const ack = body.ack ? String(body.ack) : '';
        if (!ack) return json(res, 400, { error: 'missing "ack" (source message id)' });
        const claimed = String(body.from ?? '').trim();
        if (!isAdmin && !store.isRegistered(claimed)) return json(res, 401, { error: 'unknown name (pass from = your name)' });
        const received = body.received ? String(body.received) : undefined;
        const src = store.getMessage(ack);
        if (!src) return json(res, 404, { error: 'source message not found' });
        // 标记本身就是一条回发消息(接收方→发送者),落到源消息的 thread:
        // 双 ACK 不引入新协议,只是发一条带 ack 标记的消息。
        // from = 名字，admin 可代理 from=某名。
        const from = isAdmin ? String(body.from || 'admin') : claimed;
        const m = store.addMessage({
          from, to: src.from, body: '',
          thread: src.thread, ack, ...(received ? { received } : {}),
        });
        return json(res, 200, { ok: true, marker: m });
      }

      // 预设提示词模板的读/改(面板控制台里编辑, 不是开 vim)。
      // 文件: data/instruction-template.json (默认模板另在 templates/receiver-instruction.md,
      // 这里存的是"用户改过的版本"; 未改过则 GET 回读仓内默认模板)。
      if (req.method === 'GET' && pathname === '/api/instruction-template') {
        // 公开读: 模板内容给面板展示/预览。写(PUT)仍要 admin。
        const p = path.join(store.dir, 'instruction-template.json');
        let content = null;
        try { content = fs.readFileSync(p, 'utf8'); } catch { content = null; }
        if (content === null) {
          // 回读仓内默认模板(若存在), 否则给空
          try {
            const def = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'receiver-instruction.md'), 'utf8');
            content = def;
          } catch { content = ''; }
        }
        return json(res, 200, { content, source: 'user' });
      }

      if (req.method === 'PUT' && pathname === '/api/instruction-template') {
        if (!isAdmin) return json(res, 403, { error: 'admin only' });
        const body = JSON.parse(await readBody(req) || '{}');
        const content = String(body.content ?? '');
        fs.writeFileSync(path.join(store.dir, 'instruction-template.json'), content, { mode: 0o600 });
        return json(res, 200, { ok: true, len: content.length });
      }

      return json(res, 404, { error: 'not found' });
    } catch (err) {
      logger('[server] error:', err?.message || err);
      if (!res.headersSent) json(res, 500, { error: String(err?.message || err) });
      else res.end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  logger(`agentlink relay listening on http://${host}:${address.port}`);
  logger(`MCP endpoint:    http://${host}:${address.port}/mcp             (POST JSON-RPC — no subprocess)`);
  logger(`plugin next:     http://${host}:${address.port}/plugin/next      (long-poll queue for in-process plugins)`);
  logger(`Claude Stop hook:http://${host}:${address.port}/hook/claude/stop  (Stop-hook adapter)`);
  logger(`Claude hooks:    http://${host}:${address.port}/hook/claude/prompt, /hook/claude/start`);
  logger(`web console:     http://${host}:${address.port}/ui/`);
  return { server, port: address.port };
}