// Minimal HTTP client for the agentlink relay. Used by the CLI and the watcher.
// The MCP protocol is served over HTTP POST /mcp by the same server; see
// src/mcp-protocol.js for the JSON-RPC handler.
// Addressing: a token IS the address and the credential. No names, no boxes.
export class Client {
  constructor({ url, token, admin }) {
    this.url = String(url || 'http://127.0.0.1:7777').replace(/\/+$/, '');
    this.token = token || admin || '';
  }

  _headers() {
    const h = { 'content-type': 'application/json', accept: 'application/json' };
    if (this.token) h.authorization = 'Bearer ' + this.token;
    return h;
  }

  async _req(method, pathname, { body, timeoutMs = 15000 } = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(this.url + pathname, {
        method,
        headers: this._headers(),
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
  // `to` is a peer token, or an array of peer tokens to fan out into independent 1:1s.
  send({ to, body, thread }) { return this._req('POST', '/api/send', { body: { to, body, thread } }); }
  unread() { return this._req('GET', '/api/unread'); }
  inbox({ since = 0, wait = 0, limit = 100 } = {}) {
    const q = new URLSearchParams({ since: String(since), wait: String(Math.max(0, Math.floor(wait))), limit: String(limit) });
    return this._req('GET', '/api/inbox?' + q, { timeoutMs: (wait + 20) * 1000 });
  }
  message(id) { return this._req('GET', '/api/message?id=' + encodeURIComponent(id)); }
  thread(id) { return this._req('GET', '/api/thread?id=' + encodeURIComponent(id)); }
  ack(ids) { return this._req('POST', '/api/ack', { body: { ids } }); }
  // Hook wake: long-poll; blocks until a peer message lands in this token's mailbox.
  next({ wait = 60, since = 0, limit = 1 } = {}) {
    return this._req('POST', '/hook/next', { body: { wait, since, limit }, timeoutMs: (wait + 20) * 1000 });
  }
}

export function loadClientConfig(env = process.env) {
  return {
    url: env.AGENTLINK_URL || 'http://127.0.0.1:7777',
    token: env.AGENTLINK_TOKEN || env.AGENTLINK_ADMIN_TOKEN || '',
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