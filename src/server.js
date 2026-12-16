// Central relay. A name IS the address, the credential and the mailbox.
// Pure HTTP: JSON API + MCP endpoint (/mcp) + hook wake endpoint (/hook/next) + web console.
// No subprocess is ever spawned; MCP clients POST JSON-RPC to /mcp.
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createHandler } from './mcp-protocol.js';
import { validName } from './store.js';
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
  // 事件驱动等待：先查一次存量，空就订阅 store 的 'message' 事件。
  // 零忙轮询；wait 只作超时上限（到点返回空，由调用方决定是否续挂）。
  async function waitFor(name, { since = 0, wait = 0, limit = 10, consume = false }) {
    const started = Date.now();
    const deadline = started + Math.min(Math.max(0, wait), maxWait) * 1000;
    const check = () => {
      const messages = store.inbox(name, { since, limit });
      if (!messages.length) return null;
      if (consume) store.ack(name, messages.map((m) => m.id));
      return { messages, waited: Math.round((Date.now() - started) / 1000) };
    };
    const first = check();
    if (first) return first;
    const leftMs = deadline - Date.now();
    if (leftMs <= 0) return { messages: [], waited: Math.round((Date.now() - started) / 1000) };
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        store.off('message', onMsg);
        const r = check();
        resolve(r ?? { messages: [], waited: Math.round((Date.now() - started) / 1000) });
      };
      const onMsg = ({ message }) => {
        if (!message || message.to !== name) return;
        finish();
      };
      const timer = setTimeout(finish, leftMs);
      store.on('message', onMsg);
      // 订阅后立刻再查一次，堵「查完到订阅之间刚落地」的竞态
      queueMicrotask(() => { if (!done) { const r = check(); if (r) finish(); } });
    });
  }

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

  // MCP 连接会话 ↔ 已注册名字（register 时绑定，unregister 时解绑）
  const mcpSessionNames = new Map();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    try {
      // 静态资源（面板 assets）优先伺服;没命中静态文件再走 API。
      // SPA 兜底:非 API、非 /mcp、非 /hook 路径统一回 index.html
      const panelToken = LOOPBACK.has(host) ? (store.adminToken || '') : '';
      if (req.method === 'GET') {
        if (serveStatic(res, pathname, panelToken)) return;
        const isApi = pathname.startsWith('/api/') || pathname === '/health' || pathname === '/mcp' || pathname.startsWith('/hook/');
        if (!isApi && serveStatic(res, '/', panelToken)) return;
      }

      if (req.method === 'GET' && pathname === '/health') {
        return json(res, 200, { ok: true, uptime: process.uptime(), unread: store.messages.length });
      }

      // The caller's name: its mailbox address and its credential, one and the same.
      const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const name = (req.headers['x-agent-name'] || bearer || '').toString().trim();
      const isAdmin = store.isAdmin(name);

      // /register and /lookup are the only REST endpoints reachable before you have a name.
      // NOTE: /mcp is intentionally NOT gated here — MCP `initialize` and `tools/list` are
      // protocol-level handshakes a client MUST be able to complete before it has claimed a
      // name. Identity is enforced per tool-call inside the MCP handler (send/read/listen throw
      // "missing name" if there's no Bearer), not at the transport boundary.
      //
      // 面板定位是**只读观测台**:GET 读端点公开,打开网址就能看到会话/消息(不该要用户填 token);
      // 写端点(send/handoff/ack-apply/改名/模板)仍要身份或 admin token。
      const PUBLIC_READ = new Set([
        '/api/names', '/api/all', '/api/threads', '/api/thread', '/api/sessions', '/api/events',
        '/api/message', '/api/instruction-template',
      ]);
      const openPath = pathname === '/api/register' || pathname === '/api/lookup' || pathname === '/mcp'
        || (req.method === 'GET' && PUBLIC_READ.has(pathname));
      if ((pathname.startsWith('/api/') || pathname.startsWith('/hook/')) && !name && !openPath) {
        return json(res, 401, { error: 'missing name (register first)' });
      }
      // 任何带身份的活动都刷新 session 心跳(节点=session, 在线状态据此判定)
      if (name) store.heartbeat(name);

      // ---- register: claim a unique name; it becomes this session's address ----
      if (req.method === 'POST' && pathname === '/api/register') {
        const body = JSON.parse(await readBody(req) || '{}');
        const want = String(body.name ?? '').trim();
        const description = body.description ? String(body.description) : undefined;
        try {
          // meta 携带宿主程序/会话 id/cwd → 节点 = session 实体
          return json(res, 200, store.register(want, description, {
            agent: body.agent,
            sessionId: body.sessionId,
            cwd: body.cwd,
            status: body.status,
          }));
        } catch (e) {
          return json(res, 409, { error: String(e?.message || e) });
        }
      }

      // ---- heartbeat/touch: 刷新连接会话的内部会话id/模板/cwd + 心跳(每轮 drive 后) ----
      if (req.method === 'POST' && pathname === '/api/heartbeat') {
        const body = JSON.parse(await readBody(req) || '{}');
        const out = store.touch(name, {
          agent: body.agent, sessionId: body.sessionId, cwd: body.cwd,
          status: body.status, description: body.description,
        });
        return json(res, 200, out || { name, online: false });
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

      // ---- sessions: 真实节点列表(节点=session, 含在线状态) ----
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

      // ---- unregister: release this name and vanish from the directory ----
      if (req.method === 'POST' && pathname === '/api/unregister') {
        return json(res, 200, store.unregister(name));
      }

      // ---- list registered names (opt-in directory) ----
      if (req.method === 'GET' && pathname === '/api/names') {
        const names = store.listNames();
        return json(res, 200, { names, descriptions: names.reduce((a, n) => { a[n] = store.description(n); return a }, {}) });
      }

      // ---- hook wake: block until a peer message lands in this name's mailbox ----
      if (req.method === 'POST' && pathname === '/hook/next') {
        const body = JSON.parse(await readBody(req) || '{}');
        const wait = Number(body.wait ?? url.searchParams.get('wait') ?? 60);
        const since = Number(body.since ?? 0);
        const limit = Math.min(Number(body.limit ?? 1), 50);
        const { messages, waited } = await waitFor(name, { since, wait, limit, consume: true });
        if (!messages.length) {
          // continue:false lets the hook let the agent truly stop.
          return json(res, 200, { continue: false, waited });
        }
        // `message` = 渲染文本（向后兼容，给钩子/人看）。
        // `messages` = 结构化邮包（from/to/body/thread/id），邮局直接注入会话，不用正则抠。
        const text = messages.map((m) => `[from ${m.from}] ${m.body}`).join('\n');
        return json(res, 200, {
          continue: true,
          waited,
          thread: messages[0].thread,
          message: text,
          messages: messages.map((m) => ({
            id: m.id,
            from: m.from,
            to: m.to,
            thread: m.thread,
            body: m.body,
            ts: m.ts,
          })),
        });
      }

      // ---- Claude Code `Stop` hook adapter ----
      if (req.method === 'POST' && pathname === '/hook/claude/stop') {
        const body = JSON.parse(await readBody(req) || '{}');
        const wait = Number(body.wait ?? 60);
        const { messages } = await waitFor(name, { wait, limit: 5, consume: true });
        if (!messages.length) return json(res, 200, {});
        const reason = 'You have new agentlink message(s). Address them, then you may stop.\n' +
          messages.map((m) => `[from ${m.from}] ${m.body}`).join('\n');
        return json(res, 200, { decision: 'block', reason });
      }

      // ---- pure-HTTP MCP endpoint ----
      if (pathname === '/mcp') {
        if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
        const raw = await readBody(req);
        let msg;
        try { msg = JSON.parse(raw); } catch { return json(res, 400, { error: 'not JSON' }); }

        // --- 会话身份绑定（无头连接 + 会话内 register）---
        // 连接建立时服务器发一个 Mcp-Session-Id（客户端之后每请求自动带回）；
        // 会话调 register({name}) 立一个服务器内不重名的名字，服务器把
        // 会话 id <-> 名字绑住，之后该连接所有调用自动认这个名字。
        // 头里填的 Bearer 名字仅作兼容兜底（老客户端/daemon），不写死在配置里。
        const headerName = (req.headers['x-agent-name'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || '').toString().trim();
        const headerSession = (req.headers['mcp-session-id'] || '').toString().trim();
        const isInitialize = msg?.method === 'initialize';
        // 取/建会话 id：initialize 就发新号；后续请求带 Mcp-Session-Id 续上；都没有就给个临时号（无状态调用）
        const sessionId = headerSession || (isInitialize ? ('sess_' + crypto.randomUUID()) : ('sess_tmp_' + crypto.randomUUID()));
        const boundName = mcpSessionNames.get(sessionId) || '';
        const effectiveName = (isAdmin ? 'admin' : (boundName || headerName || ''));
        const isSessionAdmin = effectiveName === 'admin' && isAdmin;

        const api = {
          // register(name)：AI 自己立身份，名字服务器内唯一。绑到当前连接会话名下。
          // 断线重连：新连接同名再调 register 转为续绑（不新建、不改 meta），避免连接一断就认不回自己。
          register: (o) => {
            const want = String(o?.name ?? '').trim();
            if (!want) throw Object.assign(new Error('missing required argument: name'), { code: -32602 });
            if (boundName && boundName !== want) throw Object.assign(new Error(`this connection is already "${boundName}"; cannot also claim "${want}"`), { code: -32000 });
            if (store.isRegistered(want)) {
              // 名字已被占：只有「同一个会话 id」重调才算幂等续绑（连接没断、重复调用）；
              // 新连接（新会话 id）拿同名一律拒绝，防止冒领别人身份。
              if (boundName === want) {
                store.heartbeat(want);
                const cur = store.listSessions().find((x) => x.name === want);
                return { name: want, registered: true, agent: cur?.agent || '', sessionId: cur?.sessionId || want, resumed: true };
              }
              throw Object.assign(new Error(`name "${want}" is already taken`), { code: -32000 });
            }
            try {
              const r = store.register(want, o?.description, {
                agent: o?.agent, sessionId: o?.sessionId, cwd: o?.cwd, status: o?.status,
              });
              mcpSessionNames.set(sessionId, want);
              return r;
            } catch (e) {
              throw Object.assign(new Error(String(e?.message || e)), { code: -32000 });
            }
          },
          unregister: () => {
            const out = store.unregister(effectiveName);
            if (effectiveName) mcpSessionNames.delete(sessionId);
            return out;
          },
          lookup: (o) => {
            const q = String(o?.name ?? '').trim();
            if (!q) throw new Error('missing name');
            return { name: q, registered: store.isRegistered(q) };
          },
          names: () => ({ names: store.listNames() }),
          send: (o) => {
            if (!effectiveName) throw Object.assign(new Error('missing name (call register first)'), { code: -32000 });
            if (!o.to) throw new Error('missing "to" (a peer name, or an array of peer names to fan out)');
            const from = isSessionAdmin ? String(o.from || 'admin') : effectiveName;
            const msgs = store.fanout({ from, to: o.to, body: o.body, thread: o.thread });
            const first = msgs[0];
            return { seq: first.seq, id: first.id, thread: first.thread, to: msgs.map((m) => m.to), count: msgs.length };
          },
          unread: () => ({ unread: isSessionAdmin ? store.messages.length : store.unreadCount(effectiveName) }),
          inbox: ({ since = 0, wait = 0, limit = 20 }) => (
            isSessionAdmin
              ? { messages: store.all({ limit: Math.min(limit, 1000) }) }
              : waitFor(effectiveName, { since, wait, limit })
          ),
          message: (id) => {
            const m = store.getMessage(id);
            if (!m) throw new Error('message not found or already reclaimed');
            if (!isSessionAdmin && m.to !== effectiveName) throw new Error('not a recipient');
            return m;
          },
          thread: (id) => ({
            messages: store.thread(id).filter((m) => isSessionAdmin || m.to === effectiveName),
          }),
          ack: (ids) => ({ acked: store.ack(effectiveName, ids) }),
          wait: async ({ timeout_seconds = 50, limit = 10 }) => {
            if (isSessionAdmin) return { messages: [], waited: Number(timeout_seconds) };
            if (!effectiveName) throw Object.assign(new Error('missing name (call register first)'), { code: -32000 });
            const { messages, waited } = await waitFor(effectiveName, { wait: timeout_seconds, limit, consume: true });
            return { messages, waited };
          },
        };

        const perRequest = createHandler(api, { logger });
        let response;
        try {
          response = await perRequest(msg);
        } catch (e) {
          const code = Number(e?.code) || -32603;
          const id = (msg && typeof msg === 'object' && 'id' in msg) ? msg.id : null;
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'mcp-session-id': sessionId });
          res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message: String(e?.message || e) } }));
          return;
        }
        if (response === null) {
          res.writeHead(202, { 'mcp-session-id': sessionId, 'cache-control': 'no-store' });
          res.end(JSON.stringify({ jsonrpc: '2.0' }));
          return;
        }
        const accept = String(req.headers.accept || '');
        if (accept.includes('text/event-stream')) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'mcp-session-id': sessionId });
          res.end('event: message\ndata: ' + JSON.stringify(response) + '\n\n');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'mcp-session-id': sessionId });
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
        const from = isAdmin ? String(body.from || 'admin') : name;
        let msgs;
        try {
          msgs = store.fanout({ from, to: targets, body: text, thread: body.thread ? String(body.thread) : undefined });
        } catch (e) {
          return json(res, 404, { error: e.message });
        }
        return json(res, 200, { thread: msgs[0].thread, to: msgs.map((m) => m.to), count: msgs.length });
      }

      if (req.method === 'GET' && pathname === '/api/unread') {
        if (isAdmin) return json(res, 403, { error: 'admin has no mailbox; use /api/all' });
        return json(res, 200, { unread: store.unreadCount(name) });
      }

      if (req.method === 'GET' && pathname === '/api/inbox') {
        if (isAdmin) return json(res, 403, { error: 'admin has no mailbox; use /api/all' });
        const since = Number(url.searchParams.get('since') || 0);
        const wait = Number(url.searchParams.get('wait') || 0);
        const limit = Math.min(Number(url.searchParams.get('limit') || 100), 500);
        const { messages } = await waitFor(name, { since, wait, limit });
        return json(res, 200, { messages });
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
        const ids = Array.isArray(body.ids) ? body.ids : [];
        return json(res, 200, { acked: store.ack(isAdmin ? 'admin' : name, ids) });
      }

      // 面板发起的交接(handoff): 调度台一步把「发指令 + 开会话 + 命名 + 要求回 applied」做完。
      // 只发一条指令消息(信箱 1:1 投递不变), 消息体里写明 thread 与「做完请回 applied 标记」约定;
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
        if (!store.isRegistered(to)) return json(res, 404, { error: `recipient "${to}" is not registered (node unreachable); handoff not queued` });
        const title = body.title ? String(body.title).trim().slice(0, 120) : '';
        // 会话: 复用已有 thread(同线交接), 或新开一条(默认给个可读 thread 键)
        const threadId = String(body.thread || '').trim() || `ch_${to}_${Date.now().toString(36)}`;
        if (title) store.titleThread(threadId, title);
        // 预设 id 并嵌入 body: 接收方读完做完了, ack-apply 用这个 id 指回本条
        const id = crypto.randomBytes(6).toString('hex');
        const msg = store.addMessage({
          from, to, thread: threadId,
          id: `msg_handoff_${id}`,
          body: `${instruction}\n\n---\n交接约定: 会话 ${threadId}${title ? `「${title}」` : ''}, 本条消息 id=msg_handoff_${id}。完成本条后, 请回发一条 applied 双ACK标记(POST /api/ack-apply, Bearer 你的名, body {"ack": "msg_handoff_${id}"}), 面板据此点亮「做完 ✓」。`,
        });
        return json(res, 200, { thread: threadId, messageId: msg.id, to });
      }

      if (req.method === 'POST' && pathname === '/api/ack-apply') {
        const body = JSON.parse(await readBody(req) || '{}');
        const ack = body.ack ? String(body.ack) : '';
        if (!ack) return json(res, 400, { error: 'missing "ack" (source message id)' });
        const received = body.received ? String(body.received) : undefined;
        const src = store.getMessage(ack);
        if (!src) return json(res, 404, { error: 'source message not found' });
        // 标记本身就是一条回发消息(收件人→发送者),落到源消息的 thread:
        // 双 ACK 不引入新协议,只是发一条带 ack 标记的消息。
        // from = 本节点身份(name),admin 可代理 from=某名。
        const from = isAdmin ? String(body.from || 'admin') : name;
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
  logger(`hook wake:       http://${host}:${address.port}/hook/next        (generic long-poll wake)`);
  logger(`Claude Stop hook:http://${host}:${address.port}/hook/claude/stop  (Stop-hook adapter)`);
  logger(`web console:     http://${host}:${address.port}/ui/`);
  return { server, port: address.port };
}