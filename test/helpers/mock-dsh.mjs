// mock-dsh.mjs — 假的 dsh stdio JSON-RPC 服务（测试用，零依赖）。
// 模拟 `dsh --profile sdk` 的 JSON-RPC 行为：忽略所有 argv（含 --profile sdk），
// 在 stdin 上读 JSON-RPC，stdout 上写响应 + 通知。
//
// ⚠️ 只在「被 `node --test` 直接当测试文件跑」时退出，不影响「被 mock-dsh-bin spawn」。
//    区分依据：只有 mock-dsh-bin 会设 MOCK_DSH_CHILD=1；node --test 直跑本文件时没有。
import { createInterface } from 'node:readline';

if (process.env.MOCK_DSH_CHILD !== '1') process.exit(0);
//
// 行为：
//   initialize        -> { serverInfo: { name: 'mock-dsh', version: '0.0.0' } }
//   session/prompt    -> { messageId }，然后异步吐通知流：
//                        session.event(assistant/message, content=[{type:'text',text}])
//                        session.event(turn/end)
//   其它方法          -> JSON-RPC error (method not found)
//
// 回复正文可定制：设环境变量 MOCK_DSH_REPLY（默认一句固定话）。
// 若提示词里含 "ECHO:"，则把其后内容原样作为回复（便于测试断言往返）。

const REPLY = process.env.MOCK_DSH_REPLY || '（mock dsh 回复）这是模拟的助手正文。';

const rl = createInterface({ input: process.stdin, terminal: false });
let nextId = 1;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function emitNotification(method, params) {
  send({ jsonrpc: '2.0', method, params });
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; } // 跳过非 JSON 行
  const { id, method, params } = msg;
  if (id === undefined || !method) return; // notification：忽略

  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { serverInfo: { name: 'mock-dsh', version: '0.0.0' } } });
    return;
  }

  if (method === 'session/prompt') {
    const sessionId = params?.sessionId ?? 'mock-session';
    const messageId = `mock-msg-${nextId++}`;
    send({ jsonrpc: '2.0', id, result: { messageId } });

    // 算回复正文：提示词含 "ECHO:" 则回显其后内容，否则用固定话
    const text = (params?.contentBlocks ?? [])
      .filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    const echoIdx = text.indexOf('ECHO:');
    const replyText = echoIdx !== -1 ? text.slice(echoIdx + 5).trim() : REPLY;

    // 异步吐通知流（模拟真实 dsh 的异步正文）
    setTimeout(() => {
      emitNotification('session.event', {
        sessionId,
        event: {
          type: 'assistant/message',
          seq: 1,
          data: { turn: 1, step: 1, message: { role: 'assistant', content: [
            { type: 'reasoning', text: '（思考链，应被忽略）' },
            { type: 'text', text: replyText },
          ] } },
        },
      });
      emitNotification('session.event', { sessionId, event: { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } } });
    }, 20);
    return;
  }

  // 未知方法 -> error
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: `mock-dsh: unknown method ${method}` } });
});

// stdin EOF -> 正常退出
rl.on('close', () => process.exit(0));