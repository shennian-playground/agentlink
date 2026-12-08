// Central relay. A name IS the address, the credential and the mailbox.
// Pure HTTP: JSON API + MCP endpoint (/mcp) + hook wake endpoint (/hook/next) + web console.
// No subprocess is ever spawned; MCP clients POST JSON-RPC to /mcp.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler } from './mcp-protocol.js';
import { validName } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const uiDir = path.join(here, 'ui');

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

const CONTENT_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function serveStatic(res, pathname) {
  const rel = pathname === '/' || pathname === '/ui' || pathname === '/ui/' ? '/index.html' : pathname.replace(/^\/ui\//, '/');
  const file = path.normalize(path.join(uiDir, rel));
  if (!file.startsWith(uiDir)) return false;
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return false;
  res.writeHead(200, { 'content-type': CONTENT_TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(fs.readFileSync(file));
  return true;
}

export async function startServer({ store, host = '127.0.0.1', port = 7777, maxWait = 300, logger = console.error } = {}) {
  // Block until a message arrives for `name`; returns the messages and consumes them
  // when consume=true (used by the hook wake and by listen).
  async function waitFor(name, { since = 0, wait = 0, limit = 10, consume = false }) {
    const started = Date.now();
    const deadline = started + Math.min(Math.max(0, wait), maxWait) * 1000;
    for (;;) {
      const messages = store.inbox(name, { since, limit });
      if (messages.length > 0) {
        if (consume) store.ack(name, messages.map((m) => m.id));
        return { messages, waited: Math.round((Date.now() - started) / 1000) };
      }
      const left = deadline - Date.now();
      if (left <= 0) return { messages: [], waited: Math.round((Date.now() - started) / 1000) };
      await sleep(Math.min(200, left));
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    try {
      if (req.method === 'GET' && (pathname === '/' || pathname.startsWith('/ui'))) {
        if (serveStatic(res, pathname)) return;
        return json(res, 404, { error: 'not found' });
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
      const openPath = pathname === '/api/register' || pathname === '/api/lookup' || pathname === '/mcp';
      if ((pathname.startsWith('/api/') || pathname.startsWith('/hook/')) && !name && !openPath) {
        return json(res, 401, { error: 'missing name (register first)' });
      }

      // ---- register: claim a unique name; it becomes this session's address ----
      if (req.method === 'POST' && pathname === '/api/register') {
        const body = JSON.parse(await readBody(req) || '{}');
        const want = String(body.name ?? '').trim();
        try {
          return json(res, 200, store.register(want));
        } catch (e) {
          return json(res, 409, { error: String(e?.message || e) });
        }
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
        return json(res, 200, { names: store.listNames() });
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

        const api = {
          register: (o) => {
            const want = String(o?.name ?? '').trim();
            try {
              return store.register(want);
            } catch (e) {
              throw new Error(String(e?.message || e));
            }
          },
          unregister: () => store.unregister(name),
          lookup: (o) => {
            const q = String(o?.name ?? '').trim();
            if (!q) throw new Error('missing name');
            return { name: q, registered: store.isRegistered(q) };
          },
          names: () => ({ names: store.listNames() }),
          send: (o) => {
            if (!o.to) throw new Error('missing "to" (a peer name, or an array of peer names to fan out)');
            const msgs = store.fanout({ from: name, to: o.to, body: o.body, thread: o.thread });
            const first = msgs[0];
            return { seq: first.seq, id: first.id, thread: first.thread, to: msgs.map((m) => m.to), count: msgs.length };
          },
          unread: () => ({ unread: isAdmin ? store.messages.length : store.unreadCount(name) }),
          inbox: ({ since = 0, wait = 0, limit = 20 }) => (
            isAdmin
              ? { messages: store.all({ limit: Math.min(limit, 1000) }) }
              : waitFor(name, { since, wait, limit })
          ),
          message: (id) => {
            const m = store.getMessage(id);
            if (!m) throw new Error('message not found or already reclaimed');
            if (!isAdmin && m.to !== name) throw new Error('not a recipient');
            return m;
          },
          thread: (id) => ({
            messages: store.thread(id).filter((m) => isAdmin || m.to === name),
          }),
          ack: (ids) => ({ acked: store.ack(name, ids) }),
          wait: async ({ timeout_seconds = 50, limit = 10 }) => {
            if (isAdmin) return { messages: [], waited: Number(timeout_seconds) };
            const { messages, waited } = await waitFor(name, { wait: timeout_seconds, limit, consume: true });
            return { messages, waited };
          },
        };

        const perRequest = createHandler(api, { logger });
        const response = await perRequest(msg);
        if (response === null) return json(res, 202, { jsonrpc: '2.0' });
        const accept = String(req.headers.accept || '');
        if (accept.includes('text/event-stream')) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
          res.end('event: message\ndata: ' + JSON.stringify(response) + '\n\n');
          return;
        }
        return json(res, 200, response);
      }

      if (req.method === 'POST' && pathname === '/api/send') {
        const body = JSON.parse(await readBody(req) || '{}');
        const to = body.to;
        const text = String(body.body ?? '');
        const targets = Array.isArray(to) ? to : (to ? [String(to)] : []);
        if (!targets.length) return json(res, 400, { error: 'missing "to" (a peer name or an array)' });
        if (!text) return json(res, 400, { error: 'missing "body"' });
        const from = isAdmin ? String(body.from || 'admin') : name;
        const msgs = store.fanout({ from, to: targets, body: text, thread: body.thread ? String(body.thread) : undefined });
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
        if (!isAdmin) return json(res, 403, { error: 'admin only' });
        const limit = Math.min(Number(url.searchParams.get('limit') || 500), 1000);
        return json(res, 200, { messages: store.all({ limit }) });
      }

      if (req.method === 'GET' && pathname === '/api/message') {
        const id = url.searchParams.get('id');
        const m = id ? store.getMessage(id) : null;
        if (!m) return json(res, 404, { error: 'message not found or already reclaimed' });
        if (!isAdmin && m.to !== name) return json(res, 403, { error: 'not a recipient' });
        return json(res, 200, m);
      }

      if (req.method === 'GET' && pathname === '/api/thread') {
        const id = url.searchParams.get('id');
        if (!id) return json(res, 400, { error: 'missing id' });
        const msgs = store.thread(id);
        if (!isAdmin && !msgs.some((m) => m.to === name)) return json(res, 403, { error: 'not a recipient' });
        return json(res, 200, { thread: msgs.length ? msgs[0].thread : String(id), messages: msgs });
      }

      if (req.method === 'POST' && pathname === '/api/ack') {
        const body = JSON.parse(await readBody(req) || '{}');
        const ids = Array.isArray(body.ids) ? body.ids : [];
        return json(res, 200, { acked: store.ack(isAdmin ? 'admin' : name, ids) });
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