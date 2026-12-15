// internal-session.test.js — 内部会话感知回归: 驱动 captureSessionId + relay touch 落盘。
// 背景: 此前 daemon 注册只发 {name}, relay 存的 sessionId 全是假的(=name)。
// 现在: 五家驱动从各自会话对象取真实内部 id, daemon 经 /api/heartbeat 同步到连接会话记录。
import { test, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
const tmpStore = () => new Store(mkdtempSync(join(tmpdir(), 'agentlink-internal-')), { persist: false });

const claudeCalls = [];
mock.module('@anthropic-ai/claude-agent-sdk', {
  exports: {
    async *query({ prompt, options }) {
      claudeCalls.push({ prompt, options });
      yield { type: 'system', subtype: 'init', session_id: 'claude-sess-42' };
      yield { type: 'result', result: 'CLAUDE_FINAL' };
    },
  },
});

describe('captureSessionId (五家内部会话 id)', () => {
  test('claude: create 时 null(未 init), drive 后拿到 init 的 session_id', async () => {
    const { default: drv } = await import('../src/drivers/claude.js');
    const s = await drv.create({ cwd: '/tmp' });
    assert.equal(drv.captureSessionId(s), null);
    await drv.drive(s, 'hi');
    assert.equal(drv.captureSessionId(s), 'claude-sess-42');
    assert.equal(claudeCalls[0].options.resume, undefined, '首轮不带 resume');
  });

  test('opencode: create 时即有 sessionID', async () => {
    mock.module('@opencode/sdk', {
      exports: {
        OpenCode: {
          async create() {
            return {
              sessions: {
                async create() { return { id: 'oc-123' }; },
                async prompt() {},
                async get() { return { model: { id: 'm', providerID: 'fake' } }; },
              },
              experimental: { session: { async wait() {} } },
              message: { async list() { return { messages: [] }; } },
            };
          },
        },
      },
    });
    const { default: drv } = await import('../src/drivers/opencode.js');
    const h = await drv.create({ cwd: '/tmp' });
    assert.equal(drv.captureSessionId(h), 'oc-123');
  });

  test('pi: 从 sessionFile basename 取 id', async () => {
    const { default: drv } = await import('../src/drivers/pi.js');
    const fake = { sessionFile: '/home/x/.pi/agent/sessions/--tmp--/2026-01-01T00-00-00-000Z_abc123.jsonl' };
    assert.equal(drv.captureSessionId(fake), '2026-01-01T00-00-00-000Z_abc123');
    assert.equal(drv.captureSessionId({ id: 'pi-9' }), 'pi-9');
  });
});

describe('store.touch (连接会话刷新)', () => {
  test('更新 agent/sessionId/cwd + 心跳; 未注册名 no-op', () => {
    const s = tmpStore();
    s.register('box1');
    assert.equal(s.sessions.get('box1').sessionId, 'box1', '注册时无 meta → 兜底=name');
    const out = s.touch('box1', { agent: 'claude', sessionId: 'real-internal-1', cwd: '/work' });
    assert.equal(out.agent, 'claude');
    assert.equal(out.sessionId, 'real-internal-1');
    assert.equal(out.cwd, '/work');
    assert.equal(out.online, true);
    assert.equal(s.touch('ghost', { sessionId: 'x' }), null);
    // 不传的字段不覆盖
    s.touch('box1', { sessionId: 'real-internal-2' });
    assert.equal(s.sessions.get('box1').agent, 'claude');
    assert.equal(s.sessions.get('box1').sessionId, 'real-internal-2');
  });
});
