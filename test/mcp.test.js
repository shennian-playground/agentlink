// mcp.test.js — MCP endpoint tests (name as identity: `from` = your name).
// 覆盖：initialize、tools/list（list_names/send_message）、
// 显式 from 发消息、未登记名字报错、缺 from 报错、旧工具已移除。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { makeTempDir } from './helpers/tmp.js';
import { startServer } from '../src/server.js';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));

let server, port, base, dir, store;
let idSeq = 0;

before(async () => {
  dir = makeTempDir('agentlink-mcp-');
  store = new Store(dir, { persist: false });
  ({ server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} }));
  base = `http://127.0.0.1:${port}`;
});

after(() => server.close());

// JSON-RPC 调用
async function rpc(method, params, headers = {}) {
  const id = ++idSeq;
  const r = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  return r.json();
}

function toolCall(name, args) {
  return rpc('tools/call', { name, arguments: args });
}

function toolText(res) {
  const c = res.result?.content;
  return Array.isArray(c) ? c.map((x) => x.text ?? '').join('\n') : '';
}

// 控制台登记名字
function issue(name, extra = {}) {
  return store.register(name, extra.description, extra);
}

describe('MCP 握手与工具目录', () => {
  test('initialize -> serverInfo agentlink', async () => {
    const r = await rpc('initialize', {});
    assert.equal(r.result.serverInfo.name, 'agentlink');
  });
  test('initialize -> serverInfo.version 与 package.json 一致', async () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const r = await rpc('initialize', {});
    assert.equal(r.result.serverInfo.version, pkg.version);
  });
  test('tools/list -> 2 个工具（list_names/send_message；register/unregister/whoami 已移除）', async () => {
    const r = await rpc('tools/list', {});
    const names = r.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['list_names', 'send_message']);
  });
});

describe('MCP 身份：from = 自己的名字（控制台绑定，显式传参）', () => {
  test('list_names: 列出已登记名字 + 描述', async () => {
    issue('alice', { agent: 'claude', description: '写代码的' });
    const r = await toolCall('list_names', {});
    const sc = r.result.structuredContent;
    assert.ok(sc.names.includes('alice'));
    assert.equal(sc.descriptions.alice, '写代码的');
  });

  test('send_message: 带 from 发信，from = 名字', async () => {
    issue('bob');
    issue('alice2');
    const sent = await toolCall('send_message', { from: 'bob', to: 'alice', body: 'hi from bob' });
    assert.match(toolText(sent), /Sent as "bob"/);
    assert.equal(sent.result.structuredContent.from, 'bob');

    const all = await (await fetch(base + '/api/all')).json();
    const m = all.messages.find((x) => x.body === 'hi from bob');
    assert.ok(m, '消息应落地');
    assert.equal(m.from, 'bob');
    assert.equal(m.to, 'alice');
  });

  test('send_message: 未登记名字 / 缺 from → 报错', async () => {
    const missing = await toolCall('send_message', { to: 'alice', body: 'x' });
    assert.match(JSON.stringify(missing), /missing required argument: from/i);

    const fake = await toolCall('send_message', { from: 'nope-not-registered', to: 'alice', body: 'x' });
    assert.equal(fake.result.isError, true, JSON.stringify(fake));
    assert.match(toolText(fake), /unknown name/i);
  });

  test('send_message: 目标名字未登记 → 报 unknown name；已登记名字即可投递', async () => {
    const r = await toolCall('send_message', { from: 'bob', to: 'nobody', body: 'x' });
    assert.equal(r.result.isError, true, JSON.stringify(r));
    assert.match(toolText(r), /unknown name/i);
    issue('carol'); // 已登记但没 markActive（未订阅）
    const ok = await toolCall('send_message', { from: 'bob', to: 'carol', body: 'stored' });
    assert.equal(ok.result.isError, undefined, JSON.stringify(ok));
    assert.equal(ok.result.structuredContent.from, 'bob');
  });

  test('已移除的 whoami / register / unregister 调用 → unknown tool', async () => {
    for (const gone of ['whoami', 'register', 'unregister', 'unread_count', 'listen', 'read']) {
      const r = await toolCall(gone, { name: 'x' });
      assert.match(JSON.stringify(r), /unknown tool/i, `${gone} 应已不存在: ${JSON.stringify(r)}`);
    }
  });
});
