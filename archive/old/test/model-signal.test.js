import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeModel, sameModel, getDriver } from '../src/drivers/index.js';
import * as PiDriver from '../src/drivers/pi.js';
import * as ClaudeDriver from '../src/drivers/claude.js';
import * as CodexDriver from '../src/drivers/codex.js';
import * as OpenCodeDriver from '../src/drivers/opencode.js';
import * as DshDriver from '../src/drivers/dsh.js';

// ---------- normalizeModel ----------
test('normalizeModel: 各形状输入归一化', () => {
  assert.deepEqual(normalizeModel({ provider: 'p', id: 'm' }), { provider: 'p', id: 'm', source: 'default' });
  assert.deepEqual(normalizeModel({ model: 'm2' }), { provider: '', id: 'm2', source: 'default' });
  assert.equal(normalizeModel(null), null);
  assert.equal(normalizeModel({}), null);
  assert.equal(normalizeModel({ provider: 'p' }), null); // 没 id
});

// ---------- sameModel ----------
test('sameModel: 比较规则', () => {
  assert.ok(sameModel({ provider: 'p', id: 'm' }, { provider: 'p', id: 'm' }));
  assert.ok(sameModel({ provider: '', id: 'm' }, { provider: '', id: 'm' }));
  assert.ok(sameModel({ provider: '', id: 'm' }, { provider: 'p', id: 'm' })); // 空 provider 不比
  assert.ok(!sameModel({ provider: 'p', id: 'm1' }, { provider: 'p', id: 'm2' }));
  assert.ok(!sameModel(null, { provider: 'p', id: 'm' }));
  assert.ok(!sameModel({ provider: 'p', id: 'm' }, { provider: 'q', id: 'm' }));
});

// ---------- describeModel 接口存在 ----------
test('五家 driver 都有 describeModel', () => {
  for (const d of [PiDriver.default, ClaudeDriver.default, CodexDriver.default, OpenCodeDriver.default, DshDriver.default]) {
    assert.equal(typeof d.describeModel, 'function', `${d.name} 缺 describeModel`);
  }
});

// ---------- Pi: readSessionModel(读会话文件的 model_change)----------
test('Pi.readSessionModel: 从会话文件读 model_change', async () => {
  // Pi 的会话文件在 ~/.pi/agent/sessions/**/<id>.jsonl
  // 用 fake 测试:直接调 describeModel 传一个有 sessionFile 的 handle
  const driver = PiDriver.default;
  const fakeSession = {
    sessionFile: '/nonexistent/should/make/readFile/fail.jsonl',
    messages: [],
  };
  const r = await driver.describeModel(fakeSession);
  // 文件不存在 → null(不崩)
  assert.equal(r, null);
});

// ---------- Claude: readSessionModel(transcript 里 assistant.model)----------
test('Claude.describeModel: 从 init 消息缓存读 liveModel', async () => {
  const driver = ClaudeDriver.default;
  // 模拟 drive 后缓存了 __liveModel
  const fakeSession = {
    sessionId: 'fake',
    __liveModel: { provider: 'anthropic', id: 'claude-sonnet-5' },
    __modelSource: 'pin',
  };
  const r = await driver.describeModel(fakeSession);
  assert.deepEqual(r, { provider: 'anthropic', id: 'claude-sonnet-5', source: 'pin' });
});

test('Claude.describeModel: 没有 liveModel 时走请求的 model', async () => {
  const driver = ClaudeDriver.default;
  const fakeSession = { sessionId: 'fake', model: 'claude-sonnet-5', __modelSource: 'pin' };
  const r = await driver.describeModel(fakeSession);
  assert.deepEqual(r, { provider: 'anthropic', id: 'claude-sonnet-5', source: 'pin' });
});

// ---------- Codex: describeModel ----------
test('Codex.describeModel: thread.model 优先', async () => {
  const driver = CodexDriver.default;
  const fakeThread = { model: 'gpt-5', __modelSource: 'pin' };
  const r = await driver.describeModel(fakeThread);
  assert.deepEqual(r, { provider: 'openai', id: 'gpt-5', source: 'pin' });
});

test('Codex.describeModel: 没有 live model 时 null(不崩)', async () => {
  const driver = CodexDriver.default;
  const r = await driver.describeModel({ id: 'nonexistent-thread' });
  // 文件不存在 → 走 readSessionModel 返回 null → 再走 __requestedModel → null
  assert.equal(r, null);
});

// ---------- OpenCode: describeModel ----------
test('OpenCode.describeModel: session.info.model', async () => {
  const driver = OpenCodeDriver.default;
  // mock opencode.sessions.get
  const handle = {
    opencode: {
      sessions: { get: async () => ({ model: { id: 'glm-5.3-flash', providerID: 'cpa' } }) },
      close: async () => {},
    },
    sessionID: 's1',
    __modelSource: 'default',
  };
  const r = await driver.describeModel(handle);
  assert.deepEqual(r, { provider: 'cpa', id: 'glm-5.3-flash', source: 'inherited' });
});

// ---------- dsh: describeModel ----------
test('dsh.describeModel: 从 __lastEvents 读 model', async () => {
  const driver = DshDriver.default;
  const fakeHarness = {
    __modelSource: 'pin',
    __requestedModel: 'deepseek-v4-flash',
    __lastEvents: [
      { type: 'model_info', provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      { type: 'other' },
    ],
  };
  const r = await driver.describeModel(fakeHarness);
  assert.deepEqual(r, { provider: 'deepseek-official', id: 'deepseek-v4-flash', source: 'pin' });
});

test('dsh.describeModel: 没有 events 时返回请求的 model', async () => {
  const driver = DshDriver.default;
  const fakeHarness = { __modelSource: 'default', __requestedModel: 'deepseek-v4-flash' };
  const r = await driver.describeModel(fakeHarness);
  assert.deepEqual(r, { provider: 'deepseek-official', id: 'deepseek-v4-flash', source: 'default' });
});

test('dsh.describeModel: 什么都没设 → null', async () => {
  const driver = DshDriver.default;
  assert.equal(await driver.describeModel({}), null);
});
