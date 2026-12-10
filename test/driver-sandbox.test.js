// driver-sandbox.test.js — 各驱动从(隔离)会话盘读 history / 沿用模型。
// 全程在 TestSandbox 里:预置假会话文件,验证 driver 的纯读路径,不碰真数据。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { TestSandbox } from './helpers/sandbox.js';

import * as PiDriver from '../src/drivers/pi.js';
import * as ClaudeDriver from '../src/drivers/claude.js';
import * as CodexDriver from '../src/drivers/codex.js';

describe('Pi driver:会话盘沿用模型 + history(沙箱隔离)', () => {
  let sb;
  test('seedPi 后,describeModel 读到沿用模型', async () => {
    sb = TestSandbox.create({ seedPi: true, piModel: 'pi-inherited-model', piProvider: 'pi-prov' });
    const driver = PiDriver.default;
    // 模拟一个会话句柄:sessionFile 指向沙箱里预置的会话
    const session = {
      messages: [],
      sessionFile: sb.piSessionsRoot + '/--tmp--/seed-pi-session-0001.jsonl',
      __modelSource: 'inherited',
    };
    const m = await driver.describeModel(session);
    assert.deepEqual(m, { provider: 'pi-prov', id: 'pi-inherited-model', source: 'inherited' });
    sb.dispose();
  });

  test('没有 model_change 的会话 → describeModel null(不崩)', async () => {
    sb = TestSandbox.create(); // 不 seed
    const driver = PiDriver.default;
    const session = { messages: [], sessionFile: '/nonexistent-in-sandbox/x.jsonl', __modelSource: 'default' };
    const m = await driver.describeModel(session);
    assert.equal(m, null);
    sb.dispose();
  });

  test('history:纯读内存 messages(零留痕)', async () => {
    sb = TestSandbox.create({ seedPi: true });
    const driver = PiDriver.default;
    const session = {
      messages: [
        { role: 'user', content: 'q1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'q2' },
        { role: 'assistant', content: 'a2' },
      ],
      sessionFile: sb.piSessionsRoot + '/--tmp--/seed-pi-session-0001.jsonl',
    };
    const h = await driver.history(session, 2);
    assert.equal(h.length, 2);
    assert.equal(h[0].content, 'q2');
    assert.equal(h[1].content, 'a2');
    // 纯读:session.messages 不变
    assert.equal(session.messages.length, 4, 'history 不应改动会话');
    sb.dispose();
  });
});

describe('Claude driver:transcript 读 model + history(沙箱隔离)', () => {
  let sb;
  test('seedClaude 后,describeModel 读到 transcript 的 model', async () => {
    sb = TestSandbox.create({ seedClaude: true, claudeModel: 'claude-inherited-model' });
    const driver = ClaudeDriver.default;
    const session = {
      sessionId: 'seed-claude-session-0001',
      __modelSource: 'inherited',
    };
    const m = await driver.describeModel(session);
    // Claude 的 provider 固定 anthropic(或空),id 来自 transcript
    assert.equal(m.id, 'claude-inherited-model');
    assert.equal(m.source, 'inherited');
    sb.dispose();
  });

  test('history:读 transcript 的 user/assistant 消息', async () => {
    sb = TestSandbox.create({ seedClaude: true });
    const driver = ClaudeDriver.default;
    const session = { sessionId: 'seed-claude-session-0001' };
    const h = await driver.history(session, 10);
    assert.ok(Array.isArray(h));
    // 预置了 1 条 assistant
    assert.ok(h.some((m) => m.role === 'assistant'));
    sb.dispose();
  });

  test('未知 sessionId → history 空数组(不崩)', async () => {
    sb = TestSandbox.create();
    const driver = ClaudeDriver.default;
    const session = { sessionId: 'does-not-exist' };
    const h = await driver.history(session, 5);
    assert.deepEqual(h, []);
    sb.dispose();
  });
});

describe('Codex driver:rollout 读 model + history(沙箱隔离)', () => {
  let sb;
  test('seedCodex 后,describeModel 读到 rollout 的 model', async () => {
    sb = TestSandbox.create({ seedCodex: true, codexModel: 'codex-inherited-model' });
    const driver = CodexDriver.default;
    const thread = { id: 'seed-codex-thread-0001', __modelSource: 'inherited' };
    const m = await driver.describeModel(thread);
    assert.equal(m.id, 'codex-inherited-model');
    assert.equal(m.source, 'inherited');
    sb.dispose();
  });

  test('history:读 rollout 的 message 项', async () => {
    sb = TestSandbox.create({ seedCodex: true });
    const driver = CodexDriver.default;
    const thread = { id: 'seed-codex-thread-0001' };
    const h = await driver.history(thread, 10);
    assert.ok(Array.isArray(h));
    // 预置了 1 条 assistant message
    assert.ok(h.some((m) => m.role === 'assistant'));
    sb.dispose();
  });

  test('未知 threadId → history 空数组(不崩)', async () => {
    sb = TestSandbox.create();
    const driver = CodexDriver.default;
    const thread = { id: 'does-not-exist' };
    const h = await driver.history(thread, 5);
    assert.deepEqual(h, []);
    sb.dispose();
  });
});

describe('沙箱隔离验证', () => {
  test('TestSandbox 指进临时目录,dispose 后目录被删', () => {
    const sb = TestSandbox.create({ seedPi: true, seedClaude: true, seedCodex: true });
    assert.ok(sb.root.startsWith('/'), '沙箱应在系统临时目录');
    assert.ok(sb.root.includes('agentlink-sbx-'), '沙箱目录应有标识前缀');
    // 三家会话盘都在沙箱内
    assert.ok(sb.piSessionsRoot.startsWith(sb.root));
    assert.ok(sb.claudeProjectsRoot.startsWith(sb.root));
    assert.ok(sb.codexSessionsRoot.startsWith(sb.root));
    const existed = sb.root;
    sb.dispose();
    assert.equal(existsSync(existed), false, 'dispose 后沙箱目录应被删');
  });

  test('dispose 幂等(重复调不崩)', () => {
    const sb = TestSandbox.create();
    const root = sb.root;
    sb.dispose();
    sb.dispose(); // 第二次
    assert.ok(true, '重复 dispose 不抛错');
  });
});
