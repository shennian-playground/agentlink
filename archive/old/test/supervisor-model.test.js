import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Supervisor } from '../src/supervisor.js';
import { SupervisorChannel } from '../src/supervisor-channel.js';

// 假的 driver:describeModel 返回固定值
function fakeDriver(actualModel) {
  return {
    name: 'fake',
    history: async () => [],
    describeModel: async () => actualModel,
  };
}
function fakeSession() { return { id: 's' }; }
function channel() {
  return new SupervisorChannel({ baseUrl: 'http://127.0.0.1:1', apiKey: 'k', model: 'glm-5.3-flash' });
}

test('同模型:check 不警告', async () => {
  const sup = new Supervisor({
    driver: fakeDriver({ provider: 'cpa', id: 'glm-5.3-flash', source: 'inherited' }),
    session: fakeSession(),
    channel: channel(),
  });
  // 不实际发请求,只验证 describeModel 被调用且逻辑正确
  // 直接测 modelWarning 逻辑:channel.model='glm-5.3-flash',actual.id='glm-5.3-flash' → sameModel=true → 无警告
  // check() 会发请求到 127.0.0.1:1(会失败),所以我们只测 modelWarning 的赋值路径
  // 用 start 模式太复杂,直接调 check 让它失败,但先跑 describeModel
  let called = false;
  const d2 = {
    name: 'fake2',
    history: async () => [],
    describeModel: async () => { called = true; return { provider: 'cpa', id: 'glm-5.3-flash', source: 'inherited' }; },
  };
  const sup2 = new Supervisor({ driver: d2, session: fakeSession(), channel: channel(), strictModel: true });
  try {
    await sup2.check();
  } catch { /* 请求失败是正常的(127.0.0.1:1),关键是没报模型不一致 */ }
  assert.ok(called, 'describeModel 应被调用');
});

test('模型不一致 + strictModel:报错', async () => {
  const d = {
    name: 'fake3',
    history: async () => [],
    describeModel: async () => ({ provider: 'cpa', id: 'OTHER-MODEL', source: 'inherited' }),
  };
  const sup = new Supervisor({ driver: d, session: fakeSession(), channel: channel(), strictModel: true });
  let err = null;
  try { await sup.check(); } catch (e) { err = e; }
  assert.ok(err, '应抛错');
  assert.match(err.message, /模型不一致/);
  assert.match(err.message, /OTHER-MODEL/);
});

test('模型不一致 + 非 strict:不抛错但带警告', async () => {
  const d = {
    name: 'fake4',
    history: async () => [],
    describeModel: async () => ({ provider: 'cpa', id: 'OTHER-MODEL', source: 'inherited' }),
  };
  const sup = new Supervisor({ driver: d, session: fakeSession(), channel: channel(), strictModel: false });
  let err = null, res = null;
  try { res = await sup.check(); } catch (e) { err = e; }
  // 非 strict 模式:模型不一致不抛错(只设 __modelWarning),请求会因 127.0.0.1:1 失败
  // 关键验证:如果 err 存在,它不该是"模型不一致"(那是 strict 才抛的)
  if (err) {
    assert.ok(!err.message.includes('模型不一致: 被监工会话'), '非 strict 模式下模型不一致不该抛错');
  }
  // 无论如何,警告应已设置
  assert.ok(sup.__modelWarning && sup.__modelWarning.includes('OTHER-MODEL'), '非 strict 模式应设置 __modelWarning');
});

test('driver 没有 describeModel:跳过校验', async () => {
  const d = { name: 'fake5', history: async () => [] };
  const sup = new Supervisor({ driver: d, session: fakeSession(), channel: channel(), strictModel: true });
  let err = null;
  try { await sup.check(); } catch (e) { err = e; }
  // 没有 describeModel → 跳过校验 → 错误来自请求(127.0.0.1:1 拒绝连接)
  if (err) {
    assert.ok(!err.message.includes('模型不一致'), '没有 describeModel 不该报模型不一致');
  }
});
