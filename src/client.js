// Minimal HTTP client for the agentlink relay. Used by the CLI and the cross-machine bridge.
// The MCP protocol is served over HTTP POST /mcp by the same server; see
// src/mcp-protocol.js for the JSON-RPC handler.
// Identity: a name is the address; the console binds name ↔ session; every send
// carries `from: <your name>` explicitly.
export class Client {
  constructor({ url, name, admin, clusterSecret, node }) {
    this.url = String(url || 'http://127.0.0.1:7777').replace(/\/+$/, '');
    this.name = name || '';
    this.admin = admin || '';
    this.clusterSecret = clusterSecret || process.env.AGENTLINK_CLUSTER_SECRET || '';
    // 节点 ID(机器/实例)。跨机(设了 node)时身份 = "nodeID/name"; 单机不设 = 纯名字(兼容 Go 中转)。
    this.node = node || process.env.AGENTLINK_NODE || '';
  }

  _cred() {
    // 跨机(Go 中转)凭据 = nodeID/name; 单机 = 名字。
    return this.node ? `${this.node}/${this.name}` : this.name;
  }

  async _req(method, pathname, { body, timeoutMs = 15000, admin = false } = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const h = { 'content-type': 'application/json', accept: 'application/json' };
      const cred = admin ? (this.admin || this._cred()) : this._cred();
      if (cred) h.authorization = 'Bearer ' + cred;
      if (this.clusterSecret) h['x-agentlink-secret'] = this.clusterSecret;
      const res = await fetch(this.url + pathname, {
        method,
        headers: h,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ac.signal,
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
      if (!res.ok) {
        const msg = (data && data.error) || `${res.status} ${res.statusText}`;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  health() { return this._req('GET', '/health'); }
  // 跨机 Go 中转桥协议用: POST /api/register(注册 node/name)。
  // 本机 relay 的 /api/register 是 admin-only 登记名字，管理请用 issueName/revokeName。
  register(name, description, meta = {}) {
    const body = { name, ...(description ? { description } : {}), ...meta };
    if (this.node) body.node = this.node;
    return this._req('POST', '/api/register', { body });
  }
  // 控制台管理（admin）：登记名字
  issueName(name, meta = {}) {
    return this._req('POST', '/api/register', { body: { name, ...meta }, admin: true });
  }
  // 控制台管理（admin）：名字 ↔ 会话 手写绑定
  bindName({ name, sessionId, sessionFile, agent, description, cwd }) {
    return this._req('POST', '/api/bind', { body: { name, sessionId, sessionFile, agent, description, cwd }, admin: true });
  }
  // 控制台管理（admin）：撤销名字（连启动项一起清）
  revokeName(name) { return this._req('POST', '/api/unregister', { body: { name }, admin: true }); }
  // 控制台管理（admin）：解绑名字
  unbindName(name) { return this._req('POST', '/api/unbind', { body: { name }, admin: true }); }
  // 查名字是否已登记。
  lookup(name) { return this._req('GET', '/api/lookup?name=' + encodeURIComponent(name)); }
  // 名字目录。
  names() { return this._req('GET', '/api/names'); }
  // `to` is a peer name, or an array of peer names to fan out into independent 1:1s.
  // `from` = sender's name.
  send({ from, to, body, thread }) {
    return this._req('POST', '/api/send', { body: { from, to, body, thread } });
  }
  message(id) { return this._req('GET', '/api/message?id=' + encodeURIComponent(id)); }
  thread(id) { return this._req('GET', '/api/thread?id=' + encodeURIComponent(id)); }
  // 跨机 Go 中转桥协议用: 长轮询中转 /hook/next 取远程消息(不是本机插件队列)。
  next({ wait = 60, limit = 1 } = {}) {
    return this._req('POST', '/hook/next', { body: { wait, limit }, timeoutMs: (wait + 20) * 1000 });
  }
}

export function loadClientConfig(env = process.env) {
  return {
    url: env.AGENTLINK_URL || 'http://127.0.0.1:7777',
    name: env.AGENTLINK_NAME || '',
    admin: env.AGENTLINK_ADMIN_TOKEN || '',
    maxWait: Number(env.AGENTLINK_MAX_WAIT || 300),
  };
}

export function formatMessage(m) {
  return [
    `#${m.seq} ${m.id}`,
    `from: ${m.from}`,
    `to:   ${m.to}`,
    `thread: ${m.thread}`,
    `time: ${m.ts}`,
    '---',
    m.body,
  ].join('\n');
}
