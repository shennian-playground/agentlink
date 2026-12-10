// driver-sandbox.test.js — 各驱动从(隔离)会话盘读 history / 沿用模型。
// 全程在 TestSandbox 里:预置假会话文件,验证 driver 的纯读路径,不碰真数据。
// 用 withSandbox 一行套住每个测试,自动 dispose(即使断言失败也清理)。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { TestSandbox, withSandbox } from './helpers/sandbox.js';

import * as PiDriver from '../src/drivers/pi.js';
import * as ClaudeDriver from '../src/drivers/claude.js';
import * as CodexDriver from '../src/drivers/codex.js';

describe('Pi driver:会话盘沿用模型 + history(沙箱隔离)', () => {
  test('seedPi 后,describeModel 读到沿用模型', async () => {
    await withSandbox({ seedPi: true, piModel: 'pi-inherited-model', piProvider: 'pi-prov' }, async (sb) => {
      const driver = PiDriver.default;
      const session = {
        messages: [],
        sessionFile: sb.piSessionsRoot + '/--tmp--/seed-pi-session-0001.jsonl',
        __modelSource: 'inherited',
      };
      const m = await driver.describeModel(session);
      assert.deepEqual(m, { provider: 'pi-prov', id: 'pi-inherited-model', source: 'inherited' });
    });
  });

  test('没有 model_change 的会话 → describeModel null(不崩)', async () => {
    await withSandbox({}, async (sb) => {
      const driver = PiDriver.default;
      const session = { messages: [], sessionFile: sb.root + '/nonexistent/x.jsonl', __modelSource: 'default' };
      const m = await driver.describeModel(session);
      assert.equal(m, null);
    });
  });

  test('history:纯读内存 messages(零留痕)', async () => {
    await withSandbox({ seedPi: true }, async (sb) => {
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
      assert.equal(session.messages.length, 4, 'history 不应改动会话');
    });
  });
});

describe('Claude driver:transcript 读 model + history(沙箱隔离)', () => {
  test('seedClaude 后,describeModel 读到 transcript 的 model', async () => {
    await withSandbox({ seedClaude: true, claudeModel: 'claude-inherited-model' }, async (sb) => {
      const driver = ClaudeDriver.default;
      const session = { sessionId: 'seed-claude-session-0001', __modelSource: 'inherited' };
      const m = await driver.describeModel(session);
      assert.equal(m.id, 'claude-inherited-model');
      assert.equal(m.source, 'inherited');
    });
  });

  test('history:读 transcript 的 user/assistant 消息', async () => {
    await withSandbox({ seedClaude: true }, async (sb) => {
      const driver = ClaudeDriver.default;
      const session = { sessionId: 'seed-claude-session-0001' };
      const h = await driver.history(session, 10);
      assert.ok(Array.isArray(h));
      assert.ok(h.some((m) => m.role === 'assistant'));
    });
  });

  test('未知 sessionId → history 空数组(不崩)', async () => {
    await withSandbox({}, async () => {
      const driver = ClaudeDriver.default;
      const h = await driver.history({ sessionId: 'does-not-exist' }, 5);
      assert.deepEqual(h, []);
    });
  });
});

describe('Codex driver:rollout 读 model + history(沙箱隔离)', () => {
  test('seedCodex 后,describeModel 读到 rollout 的 model', async () => {
    await withSandbox({ seedCodex: true, codexModel: 'codex-inherited-model' }, async (sb) => {
      const driver = CodexDriver.default;
      const thread = { id: 'seed-codex-thread-0001', __modelSource: 'inherited' };
      const m = await driver.describeModel(thread);
      assert.equal(m.id, 'codex-inherited-model');
      assert.equal(m.source, 'inherited');
    });
  });

  test('history:读 rollout 的 message 项', async () => {
    await withSandbox({ seedCodex: true }, async (sb) => {
      const driver = CodexDriver.default;
      const h = await driver.history({ id: 'seed-codex-thread-0001' }, 10);
      assert.ok(Array.isArray(h));
      assert.ok(h.some((m) => m.role === 'assistant'));
    });
  });

  test('未知 threadId → history 空数组(不崩)', async () => {
    await withSandbox({}, async () => {
      const driver = CodexDriver.default;
      const h = await driver.history({ id: 'does-not-exist' }, 5);
      assert.deepEqual(h, []);
    });
  });
});

describe('TestSandbox 组件本身(隔离验证)', () => {
  test('指进临时目录,dispose 后目录被删', async () => {
    const sb = await TestSandbox.create({ seedPi: true, seedClaude: true, seedCodex: true });
    assert.ok(sb.root.startsWith('/'), '沙箱应在系统临时目录');
    assert.ok(sb.root.includes('agentlink-sbx-'), '沙箱目录应有标识前缀');
    assert.ok(sb.piSessionsRoot.startsWith(sb.root));
    assert.ok(sb.claudeProjectsRoot.startsWith(sb.root));
    assert.ok(sb.codexSessionsRoot.startsWith(sb.root));
    // 预置文件确实在
    assert.ok(existsSync(sb.piSessionsRoot + '/--tmp--/seed-pi-session-0001.jsonl'));
    assert.ok(existsSync(sb.claudeProjectsRoot + '/-tmp/seed-claude-session-0001.jsonl'));
    const root = sb.root;
    await sb.dispose();
    assert.equal(existsSync(root), false, 'dispose 后沙箱目录应被删');
  });

  test('dispose 幂等(重复调不崩)', async () => {
    const sb = await TestSandbox.create();
    await sb.dispose();
    await sb.dispose(); // 第二次
    assert.ok(true, '重复 dispose 不抛错');
  });

  test('withSandbox 在 fn 抛错时也 dispose', async () => {
    let disposed = false;
    await assert.rejects(async () => {
      await withSandbox({}, async (sb) => {
        // 包一层:dispose 前先标记
        const origDispose = sb.dispose.bind(sb);
        sb.dispose = async () => { disposed = true; await origDispose(); };
        throw new Error('测试内故意抛错');
      });
    }, /故意抛错/);
    assert.ok(disposed, 'fn 抛错后 withSandbox 仍应 dispose');
  });
});
