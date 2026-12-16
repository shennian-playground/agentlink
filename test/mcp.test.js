// mcp.test.js — MCP 端点测试。模拟外部 MCP 客户端 POST JSON-RPC 到 /mcp，测工具调用链。
// 覆盖：initialize 握手、tools/list（2 个工具）、register/send_message(I17 同步在线)。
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
  test('tools/list -> 2 个工具（register/send_message；邮箱工具已瘦身删除）', async () => {
    const r = await rpc('tools/list', {});
    const names = r.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['register', 'send_message']);
  });
});

describe('MCP 工具调用链', () => {
  test('register + send_message 全链路（在线投递，无邮箱工具）', async () => {
    const reg = await rpc('tools/call', { name: 'register', arguments: { name: 'bob' } }, 'bob');
    assert.match(toolText(reg), /bob/);

    await rpc('tools/call', { name: 'register', arguments: { name: 'alice' } }, 'alice');
    const sent = await rpc('tools/call', { name: 'send_message', arguments: { to: 'bob', body: 'mcp hi' } }, 'alice');
    assert.match(toolText(sent), /bob|sent|ok/i);

    // 投递已落地历史窗（面板可见）；收信靠事件通道（/hook/next），不在 MCP 工具里
    const all = await (await fetch(base + '/api/all')).json();
    assert.ok(all.messages.some((m) => m.to === 'bob' && m.body === 'mcp hi'));
  });

  test('已删工具(unread_count/listen/read)调用返回 unknown tool', async () => {
    for (const gone of ['unread_count', 'listen', 'read']) {
      const r = await rpc('tools/call', { name: gone, arguments: {} }, 'bob');
      assert.match(JSON.stringify(r), /unknown tool/i, `${gone} 应已不存在: ${JSON.stringify(r)}`);
    }
  });

  test('I17: 发往离线/未注册收件人原地报错', async () => {
    await rpc('tools/call', { name: 'register', arguments: { name: 'bob2' } }, 'bob2');
    const sent = await rpc('tools/call', { name: 'send_message', arguments: { to: 'bob2', body: 'blind' } }, 'ghost');
    assert.match(toolText(sent), /Sent/i);
    const bad = await rpc('tools/call', { name: 'send_message', arguments: { to: 'nobody-xyz', body: 'x' } }, 'ghost');
    assert.ok(bad.result === undefined || bad.error, '离线收件人应报错: ' + JSON.stringify(bad));
    assert.match(JSON.stringify(bad), /not online/i);
  });
});
describe('无头连接 + 会话内 register（名字不写死）', () => {
  test('initialize 发 Mcp-Session-Id；register 绑定后 send 自动带名；两连接互不串', async () => {
    const call = async (method, params, sid) => {
      const r = await fetch(base + '/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(sid ? { 'mcp-session-id': sid } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++idSeq, method, params }),
      });
      return { headers: r.headers, json: await r.json() };
    };
    // 连接 A：无头 initialize
    const initA = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    const sidA = initA.headers.get('mcp-session-id');
    assert.ok(sidA, 'initialize 应回 Mcp-Session-Id');
    // A 立名（无任何 Authorization 头）
    const regA = await call('tools/call', { name: 'register', arguments: { name: 'headless-a' } }, sidA);
    assert.equal(regA.json.result.structuredContent.name, 'headless-a');
    // 连接 B：独立 initialize + 立名
    const initB = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    const sidB = initB.headers.get('mcp-session-id');
    assert.ok(sidB && sidB !== sidA, '每连接应发不同会话 id');
    await call('tools/call', { name: 'register', arguments: { name: 'headless-b' } }, sidB);
    // A 发信（不带任何名字头），应自动以 headless-a 为发件人
    const sent = await call('tools/call', { name: 'send_message', arguments: { to: 'headless-b', body: 'hi from A no-header', thread: 'headless-1' } }, sidA);
    assert.equal(sent.json.result.structuredContent.id.startsWith('msg_'), true);
    // B 的信已投递落地（历史窗可见，from 应为 headless-a）
    const allB = await (await fetch(base + '/api/all')).json();
    const msgs = allB.messages.filter((m) => m.to === 'headless-b');
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].from, 'headless-a');
    assert.equal(msgs[0].body, 'hi from A no-header');
    // 同名再注册应被拒（服务器内不重名）
    const initC = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    const dup = await call('tools/call', { name: 'register', arguments: { name: 'headless-a' } }, initC.headers.get('mcp-session-id'));
    assert.match(toolText(dup.json), /already|taken|exist/i, '重名应被拒');
  });
});
