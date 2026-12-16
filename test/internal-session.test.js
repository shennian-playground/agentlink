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

describe('MCP register 透传 meta (名字即身份)', () => {
  test('register(name, agent, description, sessionId, cwd) 落进连接会话', async () => {
    const { tmpStore: _ } = { tmpStore: null }; // placeholder no-op
    const { createHandler } = await import('../src/mcp-protocol.js');
    const s = tmpStore();
    const api = {
      register: (o) => s.register(o.name, o.description, { agent: o.agent, sessionId: o.sessionId, cwd: o.cwd }),
      unregister: () => s.unregister('x'), lookup: () => ({}), send: () => ({}), unread: () => ({ unread: 0 }), inbox: () => ({ messages: [] }), message: () => null,
    };
    const h = createHandler(api);
    const r = await h({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'register', arguments: { name: 'claude-workbench', agent: 'claude', description: '在 workbench 改支付', sessionId: 'frame-9f3a', cwd: '/wt' } } });
    assert.equal(r.result.structuredContent.name, 'claude-workbench');
    const saved = s.sessions.get('claude-workbench');
    assert.equal(saved.agent, 'claude');
    assert.equal(saved.description, '在 workbench 改支付');
    assert.equal(saved.sessionId, 'frame-9f3a');
  });
});

describe('禁止新建 Pi 会话（铁律回归）', () => {
  test('沙箱无旧 jsonl 且未开 AGENTLINK_PI_NEW_SESSION 时，create 必须拒绝', async () => {
    const sandbox = await import('./helpers/sandbox.js');
    const sb = await sandbox.TestSandbox.create({ strict: false });
    const prev = process.env.AGENTLINK_PI_NEW_SESSION;
    delete process.env.AGENTLINK_PI_NEW_SESSION;
    delete process.env.AGENTLINK_PI_SESSION_FILE;
    try {
      const { getDriver } = await import('../src/drivers/index.js');
      const d = await getDriver('pi');
      await assert.rejects(
        () => d.create({ cwd: sb.cwd }),
        /阻止新建会话/,
        '没有旧会话又没显式允许时，不许默默新建（continueSession 旧 bug 的回归）',
      );
    } finally {
      if (prev !== undefined) process.env.AGENTLINK_PI_NEW_SESSION = prev;
      await sb.dispose();
    }
  });
});

describe('注入提示词收敛（事件驱动，不等不轮询）', () => {
  test('收信任务注入只含一句提醒 + 最小标识，不含长篇契约/等待话术', async () => {
    const { readFileSync } = await import('node:fs');
    const agentlink = readFileSync(new URL('../src/agentlink.js', import.meta.url), 'utf8');
    const tpl = readFileSync(new URL('../templates/receiver-instruction.md', import.meta.url), 'utf8');
    // 内置默认与模板文件都必须短：无长规则列表、无“最终回复会被投递”假话
    assert.doesNotMatch(agentlink, /最终回复会被投递/, '内置默认不许再写代发假话（I15 回潮）');
    assert.doesNotMatch(tpl, /规则:\n1\./, '模板不许再用编号长规则');
    assert.match(agentlink, /想回就自己调 send_message/, '注入提醒必须只有一句');
    assert.match(tpl, /想回就自己调/, '模板必须只有一句提醒');
    assert.match(agentlink, /thread=\$\{/, '注入必须带 thread 标识供 agent 分清新信');
    // 不许再把 inbox --wait / 等信话术写进注入与 MCP 文案
    const mcp = readFileSync(new URL('../src/mcp-protocol.js', import.meta.url), 'utf8');
    assert.doesNotMatch(mcp, /Do NOT call listen again in a loop/, 'listen 文案不许再用等信话术');
  });
});

describe('Pi 忙时排队(I16 纠正: 队列在 agent 会话内, 非 relay 语义)', () => {
  test('session.prompt 忙时无 streamingBehavior 抛错(镜像真 SDK); pi driver 带 followUp 入队', async (t) => {
    const prev = process.env.PI_SDK_PATH;
    process.env.PI_SDK_PATH = new URL('./helpers/mock-sdk.mjs', import.meta.url).pathname;
    process.env.MOCK_PROMPT_MS = '300';
    process.env.AGENTLINK_PI_NEW_SESSION = '1'; // 测试首建(与其它用例约定一致)
    t.after(() => { if (prev === undefined) delete process.env.PI_SDK_PATH; else process.env.PI_SDK_PATH = prev; delete process.env.MOCK_PROMPT_MS; delete process.env.AGENTLINK_PI_NEW_SESSION; });
    const { default: pi } = await import('../src/drivers/pi.js');
    const session = await pi.create({ cwd: process.cwd() });
    const first = pi.drive(session, '第一轮(忙)');
    await new Promise((r) => setTimeout(r, 60)); // 第一轮已 streaming
    await assert.rejects(() => session.prompt('裸投忙会话'), /already processing/);
    const second = pi.drive(session, '第二轮(忙时入队)');
    await Promise.all([first, second]);
    assert.deepEqual(session.messages.filter((m) => m.role === 'user').map((m) => m.content), ['第一轮(忙)', '第二轮(忙时入队)']);
  });
});
