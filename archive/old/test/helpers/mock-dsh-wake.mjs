// mock-dsh-wake.mjs — 模拟 dsh-wake-relay 插件的 `/wake` 端点（边缘端测试用，零依赖）。
//
// 模拟 dsh-wake-relay 的行为：
//   POST /wake    {x-wake-token, body:{event_id, kind, reason, text, session}}
//                 200 = 已投递（记录到 delivered）
//                 429 = duplicate（同 event_id 重复）/ cooldown / burst
//                 503 = session 不存在（retryable，可同 event_id 重试）
//   GET  /health  公开健康检查
//
// 测试通过 setSessions() 控制"哪些会话存在"（不存在→503 retryable；存在→200 投递）。
import { createServer } from 'node:http';

export async function createMockWakeRelay({ port = 0, token = 'test-token' } = {}) {
  const sessions = new Map(); // session -> true（存在=可投递）
  const delivered = [];        // [{event_id, text, reason, session, attempts}]
  const seenEvents = new Set(); // 幂等：同 event_id 只投一次
  let server = null;
  let alive = false;

  /** 设置"存在"的会话列表。存在→200 可投递；不存在→503 retryable。 */
  function setSessions(list) {
    sessions.clear();
    for (const s of list || []) sessions.set(s, true);
  }

  function reply(res, code, payload) {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  }

  function handleWake(req, res, bodyText) {
    if (req.headers['x-wake-token'] !== token) {
      return reply(res, 401, { accepted: false, reason: 'unauthorized' });
    }
    let ev;
    try { ev = JSON.parse(bodyText || '{}'); } catch { return reply(res, 400, { accepted: false, reason: 'bad_json' }); }
    if (!ev.event_id) return reply(res, 400, { accepted: false, reason: 'missing_event_id' });

    // 幂等：同 event_id 重复 → 429 duplicate（不重复投）
    if (seenEvents.has(ev.event_id)) {
      return reply(res, 429, { accepted: false, reason: 'duplicate' });
    }

    const session = ev.session || 'default';
    // session 不存在 → 503 retryable（什么都没记，可同 event_id 重试）
    if (!sessions.has(session)) {
      return reply(res, 503, { accepted: false, reason: 'session_not_found', retryable: true });
    }

    // 投递成功
    seenEvents.add(ev.event_id);
    delivered.push({ event_id: ev.event_id, text: ev.text, reason: ev.reason, session, attempts: (ev._attempts || 1) });
    return reply(res, 200, { accepted: true, delivered: true, messageId: `msg-${Date.now()}`, sessionId: session });
  }

  async function listen() {
    server = createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const bodyText = Buffer.concat(chunks).toString('utf8');
        const url = (req.url || '/').split('?')[0];
        if (req.method === 'GET' && url === '/health') {
          return reply(res, 200, { ok: true, seen: seenEvents.size });
        }
        if (req.method === 'POST' && url === '/wake') return handleWake(req, res, bodyText);
        return reply(res, 404, { accepted: false, reason: 'not_found' });
      });
    });
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    alive = true;
  }

  async function close() {
    alive = false;
    if (server) await new Promise((r) => server.close(r));
  }

  function url() { return `http://127.0.0.1:${server.address().port}`; }
  function dshHomeDir() { return null; } // 测试直接给 host/port，不走 wake-endpoint.json 发现

  return { listen, close, url, setSessions, delivered, seenEvents, dshHomeDir, _alive: () => alive };
}