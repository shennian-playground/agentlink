// server.test.js — Relay HTTP 集成测试。真起 server（临时端口 + 注入内存 store），用 fetch 打端点。
// 模型：名字=地址；控制台手写 名字↔会话 绑定；send 显式带 from:<名字>；管理写端点 admin-only。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { makeTempDir } from './helpers/tmp.js';
import { startServer } from '../src/server.js';

let server, port, base, store, dir;

before(async () => {
  dir = makeTempDir('agentlink-srv-');
  store = new Store(dir, { persist: false });
  store.ensureAdmin();
  ({ server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} }));
  base = `http://127.0.0.1:${port}`;
});

after(() => server.close());

const authHeaders = (who) => {
  if (!who) return {};
  if (typeof who === 'string') return { authorization: `Bearer ${who}` };
  if (who.admin) return { authorization: `Bearer ${store.adminToken}` };
  return {};
};

const post = (path, body, who) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders(who) },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

const get = (path, who) =>
  fetch(base + path, { headers: authHeaders(who) }).then(async (r) => ({ status: r.status, json: await r.json() }));

const ADMIN = { admin: true };
const issue = (name, extra = {}) => post('/api/register', { name, ...extra }, ADMIN);

describe('登记 / 绑定 / 撤销 / lookup / names（只限控制台）', () => {
  test('登记 -> 200 {name, registered:true}', async () => {
    const r = await issue('pi-a', { agent: 'pi' });
    assert.equal(r.status, 200);
    assert.equal(r.json.registered, true);
    assert.equal(r.json.name, 'pi-a');
    assert.equal(r.json.agent, 'pi');
  });
  test('agent 不能自己登记 / 撤销（无 admin 凭证 -> 403）', async () => {
    const r1 = await post('/api/register', { name: 'hack' }, 'pi-a');
    assert.equal(r1.status, 403, JSON.stringify(r1));
    const r2 = await post('/api/unregister', { name: 'pi-a' }, 'pi-a');
    assert.equal(r2.status, 403, JSON.stringify(r2));
  });
  test('重复登记 -> 409 already registered', async () => {
    const r = await issue('pi-a');
    assert.equal(r.status, 409);
    assert.match(r.json.error, /already registered/);
  });
  test('非法名 -> 409（store throw 统一映射 409）', async () => {
    const r = await issue('坏名字');
    assert.equal(r.status, 409);
    assert.match(r.json.error, /invalid name/);
  });
  test('lookup GET -> {name, registered}', async () => {
    const hit = await get('/api/lookup?name=pi-a');
    assert.equal(hit.json.registered, true);
    const miss = await get('/api/lookup?name=nobody');
    assert.equal(miss.json.registered, false);
  });
  test('names 只列已登记', async () => {
    await issue('pi-b');
    const r = await get('/api/names');
    assert.deepEqual(r.json.names.sort(), ['pi-a', 'pi-b']);
  });

  test('登记带 description: /api/names 回能力描述', async () => {
    const r1 = await issue('card-a', { description: '只做代码 review' });
    assert.equal(r1.json.registered, true);
    const r2 = await issue('card-b');
    assert.equal(r2.json.registered, true);
    const r = await get('/api/names');
    assert.equal(r.json.descriptions['card-a'], '只做代码 review');
    assert.equal(r.json.descriptions['card-b'], '');
  });

  test('控制台手写绑定: /api/bind 名字↔会话(sessionId)；同名改绑替换；同 sessionId 不能绑两名；agent 不能调', async () => {
    const b1 = await post('/api/bind', { name: 'bind-a', sessionId: 'sess-bind-a', agent: 'pi', description: '绑定测试' }, ADMIN);
    assert.equal(b1.status, 200);
    assert.equal(b1.json.sessionId, 'sess-bind-a');
    // 同名改绑替换旧会话
    const b2 = await post('/api/bind', { name: 'bind-a', sessionId: 'sess-bind-a2' }, ADMIN);
    assert.equal(b2.status, 200);
    assert.equal(b2.json.sessionId, 'sess-bind-a2');
    // 一对一：同 sessionId 不能绑两个名字
    const dup = await post('/api/bind', { name: 'bind-b', sessionId: 'sess-bind-a2' }, ADMIN);
    assert.equal(dup.status, 409);
    assert.match(dup.json.error, /already bound to name/);
    // agent 不能自己绑
    const no = await post('/api/bind', { name: 'bind-a', sessionId: 'x' }, 'pi-a');
    assert.equal(no.status, 403);
    // 面板 /api/sessions 看得到绑定
    const sess = await get('/api/sessions');
    const rec = sess.json.sessions.find((x) => x.name === 'bind-a');
    assert.equal(rec.sessionId, 'sess-bind-a2');
    // /api/unbind 撤销（admin）
    const un = await post('/api/unbind', { name: 'bind-a' }, ADMIN);
    assert.equal(un.status, 200);
    assert.equal(un.json.unbound, true);
  });
});

describe('send / 投递与历史', () => {
  test('缺 from -> 401', async () => {
    const r = await post('/api/send', { to: 'pi-b', body: 'x' });
    assert.equal(r.status, 401);
  });
  test('投递成功;旧接收端点 /api/unread 与 /api/inbox 已移除(410)', async () => {
    const r = await post('/api/send', { from: 'pi-a', to: 'pi-b', body: 'hello' });
    assert.equal(r.status, 200);
    assert.equal(r.json.from, 'pi-a');
    const u = await get('/api/unread');
    assert.equal(u.status, 410);
    const inbox = await get('/api/inbox');
    assert.equal(inbox.status, 410);
  });
  test('未登记名字发信 -> 401', async () => {
    const r = await post('/api/send', { from: 'not-registered', to: 'pi-b', body: 'x' });
    assert.equal(r.status, 401);
    assert.match(r.json.error, /unknown name/i);
  });
  test('扇出 -> 目标名字各一份;未登记混入整批拒(404)', async () => {
    await issue('c1');
    await issue('c2');
    const ok = await post('/api/send', { from: 'pi-a', to: ['c1', 'c2'], body: 'fan' });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.count, 2);
    const bad = await post('/api/send', { from: 'pi-a', to: ['c1', 'nobody-x'], body: 'x' });
    assert.equal(bad.status, 404);
    // 整批拒绝: c1 未多收
    const all = await get('/api/all');
    assert.equal(all.json.messages.filter((m) => m.to === 'c1').length, 1);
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
  test('GET / 返回 HTML 面板（dist 存在用 React 面板, 不存在回退 src/ui 单文件页）', async () => {
    const r = await fetch(`${base}/`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    const html = await r.text();
    assert.match(html, /<\/html>/i);
    assert.match(html, /id="(root|names|state)"/);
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
  test('admin 发起: 指令消息带约定 + 会话命名; 接收方带 from ack-apply 点亮双ACK', async () => {
    await issue('hf-a');
    await issue('hf-b');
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
    // 接收方 hf-b 做完, 凭 token 回发 ack-apply 指回本条
    const ack = await post('/api/ack-apply', { from: 'hf-b', ack: messageId })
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
      headers: { 'content-type': 'application/json', authorization: 'Bearer pi-a' },
      body: JSON.stringify({ content: 'x' }),
    })
    assert.equal(r.status, 403, `PUT 非 admin 应拒, 实际 ${r.status}`)
  })
})
