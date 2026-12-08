// server.test.js — Relay HTTP 集成测试。真起 server（临时端口 + 注入内存 store），用 fetch 打端点。
// 断言按 src/server.js 实际行为：
//   register 重复/非法 -> 409；缺凭证 -> 401；lookup 是 GET；inbox 返回 {messages}；ack 返回 {acked}
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { startServer } from '../src/server.js';

let server, port, base, store, dir;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agentlink-srv-'));
  store = new Store(dir, { persist: false });
  ({ server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} }));
  base = `http://127.0.0.1:${port}`;
});

after(() => server.close());

const post = (path, body, name) =>
  fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(name ? { authorization: `Bearer ${name}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

const get = (path, name) =>
  fetch(base + path, {
    headers: name ? { authorization: `Bearer ${name}` } : {},
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

describe('register / lookup / names', () => {
  test('注册 -> 200 {name, registered:true}', async () => {
    const r = await post('/api/register', { name: 'pi-a' });
    assert.equal(r.status, 200);
    assert.equal(r.json.registered, true);
  });
  test('重复注册 -> 409', async () => {
    const r = await post('/api/register', { name: 'pi-a' });
    assert.equal(r.status, 409);
  });
  test('非法名 -> 409（store throw 统一映射 409）', async () => {
    const r = await post('/api/register', { name: '坏名字' });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /invalid name/);
  });
  test('lookup GET -> {name, registered}', async () => {
    const hit = await get('/api/lookup?name=pi-a');
    assert.equal(hit.json.registered, true);
    const miss = await get('/api/lookup?name=nobody');
    assert.equal(miss.json.registered, false);
  });
  test('names 只列已注册', async () => {
    await post('/api/register', { name: 'pi-b' });
    const r = await get('/api/names', 'pi-a');
    assert.deepEqual(r.json.names.sort(), ['pi-a', 'pi-b']);
  });
});

describe('send / unread / inbox / read-to-empty', () => {
  test('缺凭证 -> 401', async () => {
    const r = await post('/api/send', { to: 'pi-b', body: 'x' });
    assert.equal(r.status, 401);
  });
  test('一对一发送 -> 未读计数', async () => {
    const r = await post('/api/send', { to: 'pi-b', body: 'hello' }, 'pi-a');
    assert.equal(r.status, 200);
    const u = await get('/api/unread', 'pi-b');
    assert.equal(u.json.unread, 1);
  });
  test('扇出 -> 每人 unread=1', async () => {
    await post('/api/register', { name: 'c1' });
    await post('/api/register', { name: 'c2' });
    await post('/api/send', { to: ['c1', 'c2'], body: 'fan' }, 'pi-a');
    for (const n of ['c1', 'c2']) {
      const u = await get('/api/unread', n);
      assert.equal(u.json.unread, 1, n);
    }
  });
  test('inbox -> {messages}，ack 后 read-to-empty', async () => {
    await post('/api/register', { name: 'c3' });
    await post('/api/send', { to: 'c3', body: 'consume-me' }, 'pi-a');
    const inbox = await get('/api/inbox', 'c3');
    assert.equal(inbox.json.messages.length, 1);
    const ids = inbox.json.messages.map((m) => m.id);
    const ack = await post('/api/ack', { ids }, 'c3');
    assert.ok(ack.json.acked >= 1);
    const after = await get('/api/inbox', 'c3');
    assert.equal(after.json.messages.length, 0);
  });
});

describe('/hook/next 结构化邮包', () => {
  test('有信 -> continue:true + messages[]（结构化）+ message（渲染，向后兼容）', async () => {
    await post('/api/register', { name: 'hook-in' });
    await post('/api/send', { to: 'hook-in', body: '邮件正文' }, 'pi-a');
    const r = await post('/hook/next', { wait: 2 }, 'hook-in');
    assert.equal(r.status, 200);
    assert.equal(r.json.continue, true);
    assert.ok(Array.isArray(r.json.messages));
    assert.equal(r.json.messages[0].from, 'pi-a');
    assert.equal(r.json.messages[0].body, '邮件正文');
    assert.ok(r.json.messages[0].id);
    assert.ok(r.json.messages[0].thread);
    assert.match(r.json.message, /\[from pi-a\]/);
  });
  test('hook 默认 consume -> 信取走后再 poll 为空', async () => {
    const r = await post('/hook/next', { wait: 1 }, 'hook-in');
    assert.equal(r.json.continue, false);
  });
  test('无凭证 -> 401', async () => {
    const r = await post('/hook/next', { wait: 1 });
    assert.equal(r.status, 401);
  });
});

describe('健康检查', () => {
  test('/health -> {ok:true}', async () => {
    const r = await get('/health');
    assert.equal(r.json.ok, true);
  });
});