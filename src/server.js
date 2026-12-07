// Central relay: HTTP JSON API + long-poll inbox + web console. No dependencies.
// Server responsibility is exactly one thing: tell each agent how many unread messages it has.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const uiDir = path.join(here, 'ui');

const json = (res, status, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readBody(req, limitBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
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
  // Blocking wait for unread, for `listen`. Returns the messages and the server
  // does NOT consume them here; the caller acks what it wants to consume.
  async function longPollInbox(box, { since, wait, limit }) {
    const deadline = Date.now() + Math.min(Math.max(0, wait), maxWait) * 1000;
    for (;;) {
      const msgs = store.inbox(box, { since, limit });
      if (msgs.length > 0) return msgs;
      const left = deadline - Date.now();
      if (left <= 0) return [];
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

      // ---- auth ----
      const auth = req.headers.authorization || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : (req.headers['x-api-key'] || '');
      const identity = store.resolveToken(token);

      if (pathname.startsWith('/api/')) {
        if (!identity) return json(res, 401, { error: 'invalid or missing API key' });
      }
      const isAdmin = identity?.admin === true;
      const box = (req.headers['x-agent-box'] || identity?.name || '').toString().trim() || identity?.name;
      if (identity && !isAdmin) store.touch(identity.name);

      if (req.method === 'GET' && pathname === '/api/whoami') {
        return json(res, 200, { agent: identity.name, admin: isAdmin, box });
      }
      if (req.method === 'GET' && pathname === '/api/agents') {
        if (!isAdmin) return json(res, 403, { error: 'admin only' });
        return json(res, 200, { agents: store.listAgents() });
      }

      if (req.method === 'POST' && pathname === '/api/send') {
        const body = JSON.parse(await readBody(req) || '{}');
        const to = String(body.to || '').trim();
        const text = String(body.body ?? '');
        if (!to) return json(res, 400, { error: 'missing "to"' });
        if (!text) return json(res, 400, { error: 'missing "body"' });
        if (to === '*') return json(res, 400, { error: 'broadcast is not supported — send pairwise' });
        const from = isAdmin ? String(body.from || 'admin').trim() : identity.name;
        if (!store.agents.has(to) && to !== 'admin') {
          return json(res, 400, { error: `unknown agent "${to}"` });
        }
        const msg = store.addMessage({ from, to, body: text, thread: body.thread ? String(body.thread) : undefined });
        return json(res, 200, { seq: msg.seq, id: msg.id, thread: msg.thread, to: msg.to });
      }

      // The one job of the server: how many unread messages do you have?
      if (req.method === 'GET' && pathname === '/api/unread') {
        if (isAdmin) return json(res, 403, { error: 'admin has no mailbox; use /api/all' });
        return json(res, 200, { box, unread: store.unreadCount(box) });
      }

      if (req.method === 'GET' && pathname === '/api/inbox') {
        if (isAdmin) return json(res, 403, { error: 'admin has no mailbox; use /api/all' });
        const since = Number(url.searchParams.get('since') || 0);
        const wait = Number(url.searchParams.get('wait') || 0);
        const limit = Math.min(Number(url.searchParams.get('limit') || 100), 500);
        const messages = await longPollInbox(box, { since, wait, limit });
        return json(res, 200, { box, messages });
      }

      if (req.method === 'GET' && pathname === '/api/all') {
        if (!isAdmin) return json(res, 403, { error: 'admin only' });
        const limit = Math.min(Number(url.searchParams.get('limit') || 500), 1000);
        return json(res, 200, { messages: store.all({ limit }) });
      }

      if (req.method === 'GET' && pathname === '/api/message') {
        const id = url.searchParams.get('id');
        const msg = id ? store.getMessage(id) : null;
        if (!msg) return json(res, 404, { error: 'message not found or already reclaimed' });
        if (!isAdmin && !msg.recipients.includes(box)) {
          return json(res, 403, { error: 'not a recipient' });
        }
        return json(res, 200, msg);
      }

      if (req.method === 'GET' && pathname === '/api/thread') {
        const id = url.searchParams.get('id');
        if (!id) return json(res, 400, { error: 'missing id' });
        const msgs = store.thread(id);
        if (!isAdmin && !msgs.some((m) => m.recipients.includes(box))) {
          return json(res, 403, { error: 'not a recipient' });
        }
        return json(res, 200, { thread: msgs.length ? msgs[0].thread : String(id), messages: msgs });
      }

      if (req.method === 'POST' && pathname === '/api/ack') {
        const body = JSON.parse(await readBody(req) || '{}');
        const ids = Array.isArray(body.ids) ? body.ids : [];
        const n = store.ack(isAdmin ? 'admin' : box, ids);
        return json(res, 200, { acked: n });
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
  logger(`web console:  http://${host}:${address.port}/ui/`);
  return { server, port: address.port };
}