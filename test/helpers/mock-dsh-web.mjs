// mock-dsh-web.mjs — 假的 dsh web host（测试用，零依赖）。
// 模拟 `dsh web` 的 HTTP `/api` RPC 行为（a2a-mailbox 验证过的协议），供 dsh-daemon 测试。
//
// ⚠️ 被 `node --test` 直接扫描时（NODE_TEST_CONTEXT 已设）不自动起服务——由测试代码 import 它的
//    createMockDshWeb() 起在临时端口。这样既不污染测试扫描，又能精确控制行为。
//
// 行为（照 a2a-mailbox dsh_inbox.py 验证过的协议）：
//   GET  /connect?token=...  -> 302 + Set-Cookie: dsh-auth=<cookie>   （token 换 cookie）
//   POST /api/session/list   -> { result: { value: { items: [...] } } }
//   POST /api/session/prompt -> { result: { value: {...} } }，记录收到的投递（mode/content）
//
// 记录的投递写到 MOCK_INBOX_LOG（JSONL，每行一条 {sessionId, mode, text}），供测试断言往返。
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';

/**
 * 起一个 mock dsh web host。
 * @param {object} o
 * @param {string} o.token       期望的 launch token（不匹配则 /connect 拒绝）
 * @param {Array}  o.sessions    session/list 返回的会话（[{sessionId, running, cwd, title}]）
 * @param {string} o.logFile     收到的投递写到这里（JSONL）
 * @returns {Promise<{server, port, url, requests: Array}>}
 */
export function createMockDshWeb({ token = 'test-token', sessions = [], logFile } = {}) {
  const requests = []; // 记录所有 /api 调用，供测试断言
  let currentSessions = sessions; // 可变：测试中可改会话状态（running 等），不必重启 host
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    // token 换 cookie
    if (url.pathname === '/connect') {
      const t = url.searchParams.get('token');
      if (t !== token) { res.writeHead(403); res.end(); return; }
      res.writeHead(302, { 'Set-Cookie': 'dsh-auth=mock-cookie; Path=/' });
      res.end();
      return;
    }
    // /api/<method>
    if (url.pathname.startsWith('/api/')) {
      const method = url.pathname.slice('/api/'.length);
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => {
        let envelope = {};
        try { envelope = JSON.parse(raw || '{}'); } catch { /* ignore */ }
        requests.push({ method, envelope });
        if (method === 'session/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: { value: { items: currentSessions } } }));
          return;
        }
        if (method === 'session/prompt') {
          const request_ = envelope.payload?.args?.request || {};
          const text = (request_.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
          if (logFile) {
            try {
              appendFileSync(logFile, JSON.stringify({ sessionId: request_.sessionId, mode: request_.mode, text }) + '\n');
            } catch { /* best effort */ }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: { value: { ok: true } } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: { value: {} } }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server, port, url: `http://127.0.0.1:${port}`, requests,
        setSessions: (s) => { currentSessions = s; }, // 动态改会话状态（不必重启 host）
      });
    });
  });
}

// 被 node --test 直接扫描时不起服务（守卫）：本模块只导出工厂函数，无副作用。
if (process.env.NODE_TEST_CONTEXT) {
  // no-op：不自动 listen
}