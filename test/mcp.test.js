// mcp.test.js — MCP 端点测试。模拟外部 MCP 客户端 POST JSON-RPC 到 /mcp，测工具调用链。
// 覆盖：initialize 握手、tools/list（5 个工具）、register/send_message/unread_count/read/listen。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { startServer } from '../src/server.js';

let server, port, base, dir;
let idSeq = 0;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agentlink-mcp-'));
  const store = new Store(dir, { persist: false });
  ({ server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} }));
  base = `http://127.0.0.1:${port}`;
});

after(() => server.close());

// JSON-RPC 调用；name 作 Bearer 凭证
async function rpc(method, params, name) {
  const id = ++idSeq;
  const r = await fetch(base + '/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(name ? { authorization: `Bearer ${name}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  return r.json();
}

// 取工具返回的文本内容
function toolText(res) {
  const c = res.result?.content;
  return Array.isArray(c) ? c.map((x) => x.text ?? '').join('\n') : '';
}

describe('MCP 握手与工具目录', () => {
  test('initialize -> serverInfo agentlink', async () => {
    const r = await rpc('initialize', {});
    assert.equal(r.result.serverInfo.name, 'agentlink');
  });
  test('tools/list -> 5 个工具（register/unread_count/send_message/read/listen）', async () => {
    const r = await rpc('tools/list', {});
    const names = r.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['listen', 'read', 'register', 'send_message', 'unread_count']);
  });
});

describe('MCP 工具调用链', () => {
  test('register + send_message + unread_count + read 全链路', async () => {
    // bob 注册（MCP register）
    const reg = await rpc('tools/call', { name: 'register', arguments: { name: 'bob' } }, 'bob');
    assert.match(toolText(reg), /bob/);

    // alice 也注册，给 bob 发信（MCP send_message）
    await rpc('tools/call', { name: 'register', arguments: { name: 'alice' } }, 'alice');
    const sent = await rpc('tools/call', { name: 'send_message', arguments: { to: 'bob', body: 'mcp hi' } }, 'alice');
    assert.match(toolText(sent), /bob|sent|ok/i);

    // bob 查未读（MCP unread_count）
    const un = await rpc('tools/call', { name: 'unread_count', arguments: {} }, 'bob');
    assert.match(toolText(un), /1/);

    // bob 读信（MCP read -> 取走即焚）
    const read = await rpc('tools/call', { name: 'read', arguments: {} }, 'bob');
    assert.match(toolText(read), /mcp hi/);

    // 读后未读归零
    const un2 = await rpc('tools/call', { name: 'unread_count', arguments: {} }, 'bob');
    assert.match(toolText(un2), /0/);
  });

  test('listen 无信 -> 返回空/超时（不挂死，分钟级）', async () => {
    await rpc('tools/call', { name: 'register', arguments: { name: 'lonely' } }, 'lonely');
    const r = await rpc('tools/call', { name: 'listen', arguments: { timeout_seconds: 1 } }, 'lonely');
    // 返回内容应表明无信（空或提示），且不能抛错
    assert.ok(r.result || r.error === undefined);
    assert.match(toolText(r), /Nothing arrived|one-shot/i);
  });

  test('未注册名能盲投发信（email 式）；read 未注册 -> 空信箱（不报错）', async () => {
    await rpc('tools/call', { name: 'register', arguments: { name: 'bob2' } }, 'bob2');
    // 发：ghost 未注册，用 bearer 当 from 照样能盲投
    const sent = await rpc('tools/call', { name: 'send_message', arguments: { to: 'bob2', body: 'blind' } }, 'ghost');
    assert.match(toolText(sent), /Sent/i);
    // 读：ghost 未注册，read 返回空信箱（无信可读，不算错）
    const read = await rpc('tools/call', { name: 'read', arguments: {} }, 'ghost');
    assert.match(toolText(read), /No unread|empty/i);
    // 而 bob2 能读到 ghost 盲投来的那封
    const bobRead = await rpc('tools/call', { name: 'read', arguments: {} }, 'bob2');
    assert.match(toolText(bobRead), /blind/);
  });
});