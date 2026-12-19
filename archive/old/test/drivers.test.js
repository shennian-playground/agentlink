// drivers.test.js — 统一驱动抽象的纯逻辑测试。
//
// 覆盖:
//   1. 注册表:五家驱动全注册;未知驱动报清晰错误
//   2. extractLastAssistantText:各家消息结构 → 统一文本
//   3. OpenCode 的 extractText/extractLastAssistantText:assistant message → 文本
//   4. 驱动契约:每个驱动都有 create/drive/dispose 三方法
//
// 全部纯逻辑,不 import 真实 SDK、不启动任何 agent。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getDriver, driverNames, extractLastAssistantText } from '../src/drivers/index.js';
import { extractText, extractLastAssistantText as extractOpencodeLast } from '../src/drivers/opencode.js';

describe('驱动注册表', () => {
  test('五家驱动全注册', () => {
    const names = driverNames();
    for (const expected of ['pi', 'claude', 'codex', 'dsh', 'opencode']) {
      assert.ok(names.includes(expected), `应注册 ${expected}`);
    }
  });

  test('未知驱动报清晰错误', async () => {
    await assert.rejects(
      () => getDriver('nonexistent-agent'),
      (err) => {
        assert.match(err.message, /未知驱动/);
        assert.match(err.message, /pi/);
        return true;
      },
    );
  });

  test('每个驱动都满足 Driver 契约(create/drive/dispose)', async () => {
    for (const name of driverNames()) {
      const driver = await getDriver(name);
      assert.equal(driver.name, name, `${name} 驱动名应自报家门`);
      assert.equal(typeof driver.create, 'function', `${name}.create 应是函数`);
      assert.equal(typeof driver.drive, 'function', `${name}.drive 应是函数`);
      assert.equal(typeof driver.dispose, 'function', `${name}.dispose 应是函数`);
    }
  });
});

describe('extractLastAssistantText(各家消息结构 → 文本)', () => {
  test('content 是字符串', () => {
    assert.equal(
      extractLastAssistantText([{ role: 'assistant', content: 'hello' }]),
      'hello',
    );
  });

  test('content 是 block 数组(Claude 风格)', () => {
    const msgs = [
      { role: 'user', content: 'q' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'part1' },
          { type: 'tool_use', id: 'x' },
          { type: 'text', text: 'part2' },
        ],
      },
    ];
    assert.equal(extractLastAssistantText(msgs), 'part1\npart2');
  });

  test('取最后一条 assistant(不是第一条)', () => {
    const msgs = [
      { role: 'assistant', content: 'first' },
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'second' },
    ];
    assert.equal(extractLastAssistantText(msgs), 'second');
  });

  test('没有 assistant 时返回空串', () => {
    assert.equal(extractLastAssistantText([{ role: 'user', content: 'q' }]), '');
    assert.equal(extractLastAssistantText([]), '');
    assert.equal(extractLastAssistantText(null), '');
  });
});

describe('OpenCode extractText(assistant message → 文本)', () => {
  test('content 里的 text part 被拼接', () => {
    assert.equal(
      extractText({ type: 'assistant', content: [{ type: 'text', text: 'hello' }, { type: 'tool', id: 'x' }, { type: 'text', text: 'world' }] }),
      'hello\nworld',
    );
  });

  test('无 text 时返回空串(不抛)', () => {
    assert.equal(extractText(null), '');
    assert.equal(extractText({}), '');
    assert.equal(extractText({ type: 'assistant', content: [{ type: 'tool', id: 'x' }] }), '');
  });

  test('extractLastAssistantText 取 message.list 的最后一条 assistant', () => {
    const resp = {
      data: [
        { type: 'user', payload: { text: 'q' } },
        { type: 'assistant', content: [{ type: 'text', text: 'first' }] },
        { type: 'user', payload: { text: 'q2' } },
        { type: 'assistant', content: [{ type: 'text', text: 'second' }] },
      ],
    };
    assert.equal(extractOpencodeLast(resp), 'second');
    assert.equal(extractOpencodeLast({ data: [] }), '');
    assert.equal(extractOpencodeLast(null), '');
  });
});

describe('Driver.history(监工旁路:读最近消息,零留痕)', () => {
  test('Pi: 从内存 session.messages 取最后 n 条', async () => {
    const pi = await getDriver('pi');
    const fake = { messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }] };
    const last2 = await pi.history(fake, 2);
    assert.equal(last2.length, 2);
    assert.equal(last2[1].content, 'c');
  });

  test('Pi: n 大于总数时返回全部', async () => {
    const pi = await getDriver('pi');
    const fake = { messages: [{ role: 'user', content: 'a' }] };
    assert.equal((await pi.history(fake, 50)).length, 1);
  });

  test('Pi: 无 messages 时返回空数组(不抛)', async () => {
    const pi = await getDriver('pi');
    assert.deepEqual(await pi.history({}, 10), []);
    assert.deepEqual(await pi.history(null, 10), []);
  });

  test('Claude: 读不到 transcript 时返回空数组(不抛)', async () => {
    const claude = await getDriver('claude');
    assert.deepEqual(await claude.history({ sessionId: 'no-such-session-xyz' }, 5), []);
    assert.deepEqual(await claude.history({}, 5), []);
  });

  test('Codex: 读不到 transcript 时返回空数组(不抛)', async () => {
    const codex = await getDriver('codex');
    assert.deepEqual(await codex.history({ threadId: 'no-such-thread-xyz' }, 5), []);
    assert.deepEqual(await codex.history({}, 5), []);
  });

  test('OpenCode: 调 message.list,失败时返回空数组', async () => {
    const oc = await getDriver('opencode');
    const handle = {
      sessionID: 's1',
      opencode: {
        message: { list: async ({ sessionID, limit }) => ({ data: [{ id: 'm1', type: 'assistant', text: sessionID, limit }] }) },
      },
    };
    const h = await oc.history(handle, 3);
    assert.equal(h.length, 1);
    assert.equal(h[0].text, 's1');

    const bad = await oc.history({ sessionID: 's2', opencode: { message: { list: async () => { throw new Error('boom'); } } } }, 3);
    assert.deepEqual(bad, []);
  });

  test('dsh: 返回最近一次 run 的事件流', async () => {
    const dsh = await getDriver('dsh');
    const harness = { __lastEvents: [{ role: 'assistant', content: 'x' }, { role: 'user', content: 'y' }] };
    const h = await dsh.history(harness, 1);
    assert.equal(h.length, 1);
    assert.equal(h[0].content, 'y');
  });

  test('每家都实现了 history(契约)', async () => {
    for (const name of driverNames()) {
      const driver = await getDriver(name);
      assert.equal(typeof driver.history, 'function', `${name}.history 应是函数`);
    }
  });
});
