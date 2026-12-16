// Minimal HTTP client for the agentlink relay. Used by the CLI and the watcher.
// The MCP protocol is served over HTTP POST /mcp by the same server; see
// src/mcp-protocol.js for the JSON-RPC handler.
// Addressing: a name IS the address and the credential. No tokens, no boxes.
export class Client {
  constructor({ url, name, admin, clusterSecret, node }) {
    this.url = String(url || 'http://127.0.0.1:7777').replace(/\/+$/, '');
    this.name = name || '';
    this.admin = admin || '';
    this.clusterSecret = clusterSecret || process.env.AGENTLINK_CLUSTER_SECRET || '';
    // 节点 ID(机器/实例)。跨机(设了 node)时身份 = "nodeID/name"; 单机不设 = 纯名字(兼容)。
    this.node = node || process.env.AGENTLINK_NODE || '';
  }

  _cred() {
    // 跨机身份 = nodeID/name(服务器按 (node,name) 解析); 单机 = 纯名字。
    return this.node ? `${this.node}/${this.name}` : this.name;
  }

  _headers() {
    const h = { 'content-type': 'application/json', accept: 'application/json' };
    const cred = this.admin || this._cred();
    if (cred) h.authorization = 'Bearer ' + cred;
    // 跨机模式: 集群共享密钥(方案 A)。单机不设 = 不鉴权, 向后兼容。
    if (this.clusterSecret) h['x-agentlink-secret'] = this.clusterSecret;
    return h;
  }

  async _req(method, pathname, { body, timeoutMs = 15000, admin = false } = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const h = { 'content-type': 'application/json', accept: 'application/json' };
      const cred = admin ? (this.admin || this.name) : this._cred();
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
  // Claim a unique name; it becomes this session's address.
  // node: 跨机时带节点 ID(机器/实例), 服务器按 (node,name) 唯一; 单机不带 = 单节点。
  register(name, description, meta = {}) {
    const body = { name, ...(description ? { description } : {}), ...meta };
    if (this.node) body.node = this.node;
    return this._req('POST', '/api/register', { body });
  }
  // Refresh connection-session meta (agent template / internal sessionId / cwd) for an
  // already-registered name. Used by the daemon after driver.create() and after each
  // drive() round, when the framework's internal session id becomes known/changes.
  touch(meta = {}) { return this._req('POST', '/api/heartbeat', { body: { ...meta } }); }
  // Release this name.
  unregister() { return this._req('POST', '/api/unregister', { body: {} }); }
  // Check whether a peer name is registered/reachable.
  lookup(name) { return this._req('GET', '/api/lookup?name=' + encodeURIComponent(name)); }
  // List registered names (opt-in directory).
  names() { return this._req('GET', '/api/names'); }
  // `to` is a peer name, or an array of peer names to fan out into independent 1:1s.
  send({ to, body, thread }) { return this._req('POST', '/api/send', { body: { to, body, thread } }); }
  unread() { return this._req('GET', '/api/unread'); }
  inbox({ since = 0, wait = 0, limit = 100 } = {}) {
    const q = new URLSearchParams({ since: String(since), wait: String(Math.max(0, Math.floor(wait))), limit: String(limit) });
    return this._req('GET', '/api/inbox?' + q, { timeoutMs: (wait + 20) * 1000 });
  }
  message(id) { return this._req('GET', '/api/message?id=' + encodeURIComponent(id)); }
  thread(id) { return this._req('GET', '/api/thread?id=' + encodeURIComponent(id)); }
  ack(ids) { return this._req('POST', '/api/ack', { body: { ids } }); }
  // Hook wake (I17 同步在线): long-poll the live event stream; resolves with the
  // first message that lands while waiting. No backlog — if nobody is waiting
  // when a message is sent, it is not stored for later.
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