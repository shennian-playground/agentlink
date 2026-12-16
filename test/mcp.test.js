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
  test('tools/list -> 3 个工具（register/send_message/read；unread_count/listen 已瘦身删除）', async () => {
    const r = await rpc('tools/list', {});
    const names = r.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['read', 'register', 'send_message']);
  });
});

describe('MCP 工具调用链', () => {
  test('register + send_message + read 全链路（无 unread_count 探活）', async () => {
    const reg = await rpc('tools/call', { name: 'register', arguments: { name: 'bob' } }, 'bob');
    assert.match(toolText(reg), /bob/);

    await rpc('tools/call', { name: 'register', arguments: { name: 'alice' } }, 'alice');
    const sent = await rpc('tools/call', { name: 'send_message', arguments: { to: 'bob', body: 'mcp hi' } }, 'alice');
    assert.match(toolText(sent), /bob|sent|ok/i);

    // bob 直接 read 取走即焚（没有 unread_count 探活工具了）
    const read = await rpc('tools/call', { name: 'read', arguments: {} }, 'bob');
    assert.match(toolText(read), /mcp hi/);

    const read2 = await rpc('tools/call', { name: 'read', arguments: {} }, 'bob');
    assert.match(toolText(read2), /No unread|empty/i);
  });

  test('已删工具(unread_count/listen)调用返回 unknown tool，不再是邮箱功能', async () => {
    for (const gone of ['unread_count', 'listen']) {
      const r = await rpc('tools/call', { name: gone, arguments: {} }, 'bob');
      assert.match(JSON.stringify(r), /unknown tool/i, `${gone} 应已不存在: ${JSON.stringify(r)}`);
    }
  });

  test('I16: 发往未注册收件人原地报错(节点不通); read 未注册 -> 空信箱（不报错）', async () => {
    await rpc('tools/call', { name: 'register', arguments: { name: 'bob2' } }, 'bob2');
    // 给已注册的 bob2 发信正常(发送方 ghost 未注册不是门禁对象, 门禁只查收件人)
    const sent = await rpc('tools/call', { name: 'send_message', arguments: { to: 'bob2', body: 'blind' } }, 'ghost');
    assert.match(toolText(sent), /Sent/i);
    // 给不存在的名字发: 原地返回错误, 不建幽灵邮箱
    const bad = await rpc('tools/call', { name: 'send_message', arguments: { to: 'nobody-xyz', body: 'x' } }, 'ghost');
    assert.ok(bad.result === undefined || bad.error, '未注册收件人应报错: ' + JSON.stringify(bad));
    assert.match(JSON.stringify(bad), /not registered/i);
    // read：ghost 未注册，read 返回空信箱（无信可读，不算错）
    const read = await rpc('tools/call', { name: 'read', arguments: {} }, 'ghost');
    assert.match(toolText(read), /No unread|empty/i);
    // 而 bob2 能读到 ghost 发来的那封; nobody-xyz 无邮箱
    const bobRead = await rpc('tools/call', { name: 'read', arguments: {} }, 'bob2');
    assert.match(toolText(bobRead), /blind/);
    const nobodyRead = await rpc('tools/call', { name: 'read', arguments: {} }, 'nobody-xyz');
    assert.match(toolText(nobodyRead), /No unread|empty/i);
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
    // B 读信，from 应为 headless-a
    const readB = await call('tools/call', { name: 'read', arguments: {} }, sidB);
    const msgs = readB.json.result.structuredContent.messages;
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].from, 'headless-a');
    assert.equal(msgs[0].body, 'hi from A no-header');
    // 同名再注册应被拒（服务器内不重名）
    const initC = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    const dup = await call('tools/call', { name: 'register', arguments: { name: 'headless-a' } }, initC.headers.get('mcp-session-id'));
    assert.match(toolText(dup.json), /already|taken|exist/i, '重名应被拒');
  });
});
