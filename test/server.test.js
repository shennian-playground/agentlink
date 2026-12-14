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
  store.ensureAdmin();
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

  test('register 带 description: /api/names 回能力描述', async () => {
    const r1 = await post('/api/register', { name: 'card-a', description: '只做代码 review' })
    assert.equal(r1.json.registered, true)
    const r2 = await post('/api/register', { name: 'card-b' })
    assert.equal(r2.json.registered, true)
    const r = await get('/api/names', 'card-a')
    assert.equal(r.json.descriptions['card-a'], '只做代码 review')
    assert.equal(r.json.descriptions['card-b'], '')
  })
})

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
// 静态伺服:relay 现在复用 static-serve.js,优先伺服 React 面板(panel/dist)。
// 没有 dist 时 UI_ROOT 回退 src/ui 单文件面板,同样有 index.html —— 两种情况都能测。
describe('relay 静态伺服(面板)', () => {
  test('GET / 返回 HTML 面板', async () => {
    const r = await fetch(`${base}/`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.match(await r.text(), /<div id="root">/);
  });

  test('GET 非 API 路径 SPA 兜底回 index.html', async () => {
    const r = await fetch(`${base}/threads`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
  });

  test('GET 不存在的 /assets/* → SPA 兜底回 index.html(不是 API 404)', async () => {
    const r = await fetch(`${base}/assets/__nope__.js`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
  });

  test('/health 仍是 JSON(不被 SPA 兜底吞掉)', async () => {
    const r = await fetch(`${base}/health`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /application\/json/);
  });
});




describe('handoff (面板发起的交接, admin)', () => {
  test('缺 to -> 400', async () => {
    const r = await post('/api/handoff', { instruction: '做点事' }, store.adminToken)
    assert.equal(r.status, 400)
  })
  test('缺 instruction -> 400', async () => {
    const r = await post('/api/handoff', { to: 'hf-a' }, store.adminToken)
    assert.equal(r.status, 400)
  })
  test('admin 发起: 指令消息带约定 + 会话命名; 接收方 ack-apply 点亮双ACK', async () => {
    await post('/api/register', { name: 'hf-a' })
    await post('/api/register', { name: 'hf-b' })
    const r = await post('/api/handoff', {
      from: 'hf-a', to: 'hf-b', instruction: '重构 X', title: '重构 X',
    }, store.adminToken)
    assert.equal(r.status, 200)
    const { thread, messageId } = r.json
    assert.ok(messageId.startsWith('msg_handoff_'))
    // 会话已命名
    const th = await get('/api/threads', store.adminToken)
    const conv = th.json.conversations.find((c) => c.thread === thread)
    assert.equal(conv.title, '重构 X')
    // 指令消息 body 里嵌了本条 id
    const msg = await get(`/api/message?id=${messageId}`, store.adminToken)
    assert.ok(msg.json.body.includes(messageId))
    // 接收方 hf-b 做完, ack-apply 指回本条
    const ack = await post('/api/ack-apply', { ack: messageId }, 'hf-b')
    assert.equal(ack.status, 200)
    // 源消息双ACK: applied 点亮
    const all = await get('/api/all?acks=1&limit=100', store.adminToken)
    const src = all.json.messages.find((m) => m.id === messageId)
    assert.equal(src.ackState.applied, true, '接收方回发 applied 后, 源消息双ACK点亮')
    assert.equal(src.ackState.received, true)
  })
})


describe('instruction-template (面板内编辑预设提示词)', () => {
  test('GET 默认回读仓内模板; PUT 改后 GET 回改过的', async () => {
    const g1 = await get('/api/instruction-template', store.adminToken)
    assert.equal(g1.status, 200)
    assert.ok(typeof g1.json.content === 'string')
    // 改
    const p = await fetch(base + '/api/instruction-template', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${store.adminToken}` },
      body: JSON.stringify({ content: '# 我的模板\n规则: 做完回 applied' }),
    }).then(async (r) => ({ status: r.status, json: await r.json() }))
    assert.equal(p.status, 200)
    const g2 = await get('/api/instruction-template', store.adminToken)
    assert.equal(g2.json.content, '# 我的模板\n规则: 做完回 applied')
  })
  test('GET 公开读(观测面板不绑 token); PUT 写仍需 admin', async () => {
    // GET 不带身份也要 200(面板是只读观测台, 打开就能看模板)
    const pub = await get('/api/instruction-template')
    assert.equal(pub.status, 200)
    // PUT 非 admin -> 403(写才需要 admin token)
    const r = await fetch(base + '/api/instruction-template', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-agent-name': 'pi-a' },
      body: JSON.stringify({ content: 'x' }),
    })
    assert.equal(r.status, 403)
  })
})
