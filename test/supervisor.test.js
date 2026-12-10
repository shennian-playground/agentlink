// supervisor.test.js — 监工模块的纯逻辑测试。
//
// 验证:history 纯读 → 同渠道旁路 → 结果只回监工(全程不调用 driver.drive())。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Supervisor, supervisorFromEnv } from '../src/supervisor.js';

function fakeDriver({ history = [], driveCalls = [] } = {}) {
  return {
    name: 'fake',
    driveCalls,
    async create() { return {}; },
    async drive(session, text) { driveCalls.push(text); return 'driven'; },
    async history() { return history; },
    async dispose() {},
  };
}

describe('Supervisor.check(零留痕监工)', () => {
  test('读历史 → 同渠道旁路 → 返回判读结果', async () => {
    const driveCalls = [];
    const driver = fakeDriver({
      driveCalls,
      history: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }],
    });
    const asked = [];
    const channel = {
      async ask(history, question) {
        asked.push({ history, question });
        return { text: '判读:在正常干活', usage: { total_tokens: 100 } };
      },
    };

    const sup = new Supervisor({ driver, session: { id: 's1' }, channel });
    const res = await sup.check();

    assert.equal(res.text, '判读:在正常干活');
    assert.equal(res.usage.total_tokens, 100);
    assert.equal(res.historySize, 2);
    // 历史被原样传给旁路
    assert.equal(asked[0].history.length, 2);
    assert.match(asked[0].question, /监工/);
  });

  test('全程不调用 drive()(这是零留痕的关键)', async () => {
    const driveCalls = [];
    const driver = fakeDriver({ driveCalls, history: [{ role: 'user', content: 'q' }] });
    const channel = { async ask() { return { text: 'x', usage: null }; } };
    const sup = new Supervisor({ driver, session: {}, channel });

    await sup.check();
    await sup.check();

    assert.equal(driveCalls.length, 0, '监工绝不能 drive 被监工会话');
  });

  test('driver 没有 history 时也能工作(前缀为空)', async () => {
    const driver = { name: 'nohist', async drive() { return ''; }, async dispose() {} };
    const seen = [];
    const channel = { async ask(history) { seen.push(history); return { text: 'ok', usage: null }; } };
    const sup = new Supervisor({ driver, session: {}, channel });
    const res = await sup.check();
    assert.equal(res.text, 'ok');
    assert.deepEqual(seen[0], []);
  });

  test('缺 driver/session/channel 报清晰错误', () => {
    assert.throws(() => new Supervisor({ session: {}, channel: {} }), /driver/);
    assert.throws(() => new Supervisor({ driver: {}, channel: {} }), /session/);
    assert.throws(() => new Supervisor({ driver: {}, session: {} }), /channel/);
  });
});

describe('Supervisor.start(定期监工)', () => {
  test('立即查一次,stop() 后不再查', async () => {
    let count = 0;
    const driver = fakeDriver({ history: [] });
    const channel = { async ask() { count += 1; return { text: 'x', usage: null }; } };
    const sup = new Supervisor({ driver, session: {}, channel });

    const stop = sup.start(50_000, () => {}); // 间隔很大,只有立即那次会跑
    await new Promise((r) => setTimeout(r, 50));
    stop();
    const afterStop = count;
    await new Promise((r) => setTimeout(r, 100));

    assert.equal(afterStop, 1);
    assert.equal(count, 1, 'stop() 后不应再查');
  });

  test('出错时通过 onResult 回调上报,不抛出', async () => {
    const driver = fakeDriver({ history: [] });
    const channel = { async ask() { throw new Error('boom'); } };
    const sup = new Supervisor({ driver, session: {}, channel });

    let gotErr = null;
    const stop = sup.start(50_000, (result, err) => { gotErr = err; });
    await new Promise((r) => setTimeout(r, 50));
    stop();

    assert.ok(gotErr instanceof Error);
    assert.match(gotErr.message, /boom/);
  });
});

describe('supervisorFromEnv', () => {
  test('缺同渠道配置报清晰错误', () => {
    assert.throws(
      () => supervisorFromEnv({ driver: fakeDriver(), session: {} }, {}),
      /baseUrl|model/i,
    );
  });

  test('用 OPENAI_* 也能构造', () => {
    const sup = supervisorFromEnv(
      { driver: fakeDriver(), session: {} },
      { OPENAI_BASE_URL: 'http://gw/v1', OPENAI_API_KEY: 'k', OPENAI_MODEL: 'm' },
    );
    assert.ok(sup instanceof Supervisor);
    assert.equal(sup.channel.model, 'm');
  });
});
