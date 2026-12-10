// drivers.test.js — 统一驱动抽象的纯逻辑测试。
//
// 覆盖:
//   1. 注册表:五家驱动全注册;未知驱动报清晰错误
//   2. extractLastAssistantText:各家消息结构 → 统一文本
//   3. OpenCode 的 extractText:prompt 返回体各种形态 → 文本
//   4. 驱动契约:每个驱动都有 create/drive/dispose 三方法
//
// 全部纯逻辑,不 import 真实 SDK、不启动任何 agent。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getDriver, driverNames, extractLastAssistantText } from '../src/drivers/index.js';
import { extractText } from '../src/drivers/opencode.js';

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

describe('OpenCode extractText(prompt 返回体 → 文本)', () => {
  test('parts 数组(OpenCode 消息结构)', () => {
    assert.equal(
      extractText({ parts: [{ type: 'text', text: 'answer' }] }),
      'answer',
    );
  });

  test('message.parts 嵌套', () => {
    assert.equal(
      extractText({ message: { parts: [{ type: 'text', text: 'nested' }] } }),
      'nested',
    );
  });

  test('纯字符串', () => {
    assert.equal(extractText('plain'), 'plain');
  });

  test('text 字段', () => {
    assert.equal(extractText({ text: 'field' }), 'field');
  });

  test('finalResponse 字段', () => {
    assert.equal(extractText({ finalResponse: 'final' }), 'final');
  });

  test('认不出结构时返回空串(不抛)', () => {
    assert.equal(extractText(null), '');
    assert.equal(extractText({}), '');
    assert.equal(extractText({ parts: [{ type: 'tool', id: 'x' }] }), '');
  });
});
