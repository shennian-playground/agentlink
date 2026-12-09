// dsh-web-client.js — 通过 dsh web host 的 HTTP `/api` RPC 驱动 dsh（边缘端，零依赖）。
//
// 范式：dsh web 是一个**常驻后端**（web UI 只是顺带的前端）。客户端通过 HTTP 往会话投信，
// 不 spawn dsh、不解析事件流。这是参考项目（a2a-mailbox、dsh-mesh）验证过的正解路。
// 详见 docs/EXPERIENCE-dsh-web-host-drive.md。
//
// 鉴权：launch token（host 启动日志里的 ?token=...）→ GET /connect?token= 换 dsh-auth cookie
//       → 之后每个请求带 Cookie。cookie 约 30 天有效，缓存复用（token 随 host 重启更换）。
//
// 核心：
//   listSessions()   -> { items: [{sessionId, running, cwd, title, ...}] }
//   prompt(sessionId, text, mode) -> 投信进会话原生收件箱，入队即返回（不等回复）
//   inject(text, {cwd}) -> listSessions 找 cwd 匹配的会话，running=steer 打断 / idle=queue 唤醒
import http from 'node:http';

/**
 * @param {object} o
 * @param {string} o.host       dsh web host 地址（默认 http://127.0.0.1:3080）
 * @param {string} o.token      launch token（host 启动日志里的 ?token=...）
 * @param {string} [o.cookie]   已缓存的 dsh-auth cookie（有就跳过换 cookie）
 */
export function createDshWeb({ host = 'http://127.0.0.1:3080', token, cookie } = {}) {
  const base = new URL(host);
  let cachedCookie = cookie || '';

  /** 底层 HTTP 请求，返回 {status, headers, body} */
  function request(method, path, { body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = http.request(
        {
          hostname: base.hostname,
          port: base.port || 80,
          path,
          method,
          headers: {
            ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
            ...headers,
          },
          timeout: 8000,
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (d) => { raw += d; });
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: raw }));
        },
      );
      req.on('timeout', () => { req.destroy(); reject(new Error(`dsh web 请求超时: ${method} ${path}`)); });
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
  }

  /** launch token 换 dsh-auth cookie（期望 302 + Set-Cookie） */
  async function exchangeCookie() {
    if (!token) throw new Error('缺 launch token（host 启动日志里的 ?token=...）');
    const res = await request('GET', `/connect?token=${encodeURIComponent(token)}&interactions=none`);
    if (res.status !== 302) throw new Error(`/connect 期望 302，实得 ${res.status}`);
    const setCookie = res.headers['set-cookie']?.[0] || '';
    const pair = setCookie.split(';')[0] || '';
    const eq = pair.indexOf('=');
    if (eq < 0 || !pair.slice(eq + 1)) throw new Error('/connect 未下发 dsh-auth cookie');
    cachedCookie = pair;
    return cachedCookie;
  }

  /** 确保有可用 cookie（缓存有效就复用，否则用 token 换） */
  async function ensureCookie() {
    if (cachedCookie) return cachedCookie;
    return exchangeCookie();
  }

  /** 调一个 /api RPC 方法。返回 result.value；result.ok===false 时抛错。 */
  async function callRpc(method, args, rpcId) {
    const cookie = await ensureCookie();
    const envelope = { type: 'client-request', rpcId: rpcId || `agentlink-${Date.now()}`, method, payload: { args } };
    const res = await request('POST', `/api/${method}`, {
      body: envelope,
      headers: { Cookie: cookie },
    });
    if (res.status !== 200) throw new Error(`${method} 期望 200，实得 ${res.status}`);
    const payload = JSON.parse(res.body || '{}');
    const result = payload.result || {};
    if (result.ok === false) {
      const msg = result.error?.message || method;
      // cookie 失效（host 重启换 token）→ 清缓存，下次重新换
      if (/auth|cookie|401|403/i.test(msg)) cachedCookie = '';
      throw new Error(msg);
    }
    return result.value;
  }

  /** 列会话。返回 items: [{sessionId, running, cwd, title, ...}] */
  async function listSessions() {
    const value = await callRpc('session/list', { _request: {} }, 'agentlink-list');
    return (value && value.items) || [];
  }

  /**
   * 往指定会话投一句话。mode: 'steer'(打断正在跑的) | 'queue'(排队/唤醒) | 'branch'(fork)。
   * 入队即返回，不等回复、不解析通知流。
   */
  async function prompt(sessionId, text, mode = 'queue') {
    const request_ = {
      requestId: `agentlink-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      sessionId,
      mode,
      content: [{ type: 'text', text: String(text ?? '') }],
    };
    return callRpc('session/prompt', { request: request_ }, 'agentlink-prompt');
  }

  /**
   * 注入一句话到"cwd 匹配的会话"：running → steer 打断；idle → queue 唤醒。
   * 这是 agentlink daemon 投信的主入口。找不到匹配会话返回 {ok:false, reason}。
   */
  async function inject(text, { cwd } = {}) {
    const items = await listSessions();
    const target = pickSession(items, cwd);
    if (!target) return { ok: false, reason: cwd ? `无 cwd 匹配的会话: ${cwd}` : '无可用会话' };
    const mode = target.running ? 'steer' : 'queue';
    await prompt(target.sessionId, text, mode);
    return { ok: true, sessionId: target.sessionId, mode };
  }

  return { listSessions, prompt, inject, exchangeCookie, _setCookie: (c) => { cachedCookie = c; }, _getCookie: () => cachedCookie };
}

/** 按 cwd 挑目标会话（cwd 精确匹配；不指定 cwd 则取第一个非空白会话）。 */
function pickSession(items, cwd) {
  const list = Array.isArray(items) ? items : [];
  if (cwd) {
    const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
    return list.find((s) => norm(s.cwd) === norm(cwd)) || null;
  }
  return list[0] || null;
}