// drivers-mock.test.js — 四家非 Pi 驱动的**调用形状**测试（不碰真 agent）。
//
// 目的：真跑前先锁死"我们怎么调 SDK、怎么从返回值里取回复"——用 mock.module 把官方 SDK
// 换成假实现，验证：
//   claude: query({prompt, options}) 的参数形状；init 消息抓 session_id；result 取文本；
//            第二轮带 resume
//   codex:  startThread 的 workingDirectory/skipGitRepoCheck；run() 取 finalResponse
//   dsh:    DeepSeekHarness 的 launch/cwd/model；run() 取 finalResponse；close() 被调用
//   opencode: sessions.create({location:{directory}})；sessions.prompt({sessionID,text}) 取文本
//
// 运行需要 --experimental-test-module-mocks（见 package.json 的 test 脚本）。
import { test, describe, mock } from 'node:test';
import assert from 'node:assert/strict';

// ---------- claude-agent-sdk 假实现 ----------
const claudeCalls = [];
mock.module('@anthropic-ai/claude-agent-sdk', {
  exports: {
    async *query({ prompt, options }) {
      claudeCalls.push({ prompt, options });
      yield { type: 'system', subtype: 'init', session_id: 'sess-42' };
      yield { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }] } };
      yield { type: 'result', result: 'CLAUDE_FINAL' };
    },
  },
});

// ---------- codex-sdk 假实现 ----------
const codexCalls = [];
mock.module('@openai/codex-sdk', {
  exports: {
    Codex: class {
      constructor(opts) { codexCalls.push({ ctor: opts }); }
      startThread(opts) {
        codexCalls.push({ startThread: opts });
        const self = this;
        return {
          async run(text) {
            codexCalls.push({ run: text });
            return { finalResponse: 'CODEX_FINAL', threadId: 'th-1' };
          },
          threadId: 'th-1',
          _self: self,
        };
      }
    },
  },
});

// ---------- dsh-sdk-client 假实现 ----------
const dshCalls = [];
mock.module('@deepseek-ai/dsh-sdk-client', {
  exports: {
    DeepSeekHarness: class {
      constructor(opts) { dshCalls.push({ ctor: opts }); this.opts = opts; }
      async run(text) {
        dshCalls.push({ run: text });
        return {
          sessionId: 'dsh-sess',
          finalResponse: 'DSH_FINAL',
          events: [{ role: 'assistant', content: 'DSH_FINAL' }],
          notifications: [],
        };
      }
      async close() { dshCalls.push({ close: true }); }
    },
  },
});

// ---------- opencode/sdk 假实现 ----------
const opencodeCalls = [];
mock.module('@opencode/sdk', {
  exports: {
    OpenCode: {
      async create(opts) {
        opencodeCalls.push({ create: opts });
        return {
          sessions: {
            async create(input) {
              opencodeCalls.push({ sessionCreate: input });
              return { id: 'oc-sess-1' };
            },
            async prompt(input) {
              opencodeCalls.push({ prompt: input });
              return { id: 'inbox-1', type: 'user', payload: { text: input.text } };
            },
          },
          experimental: {
            session: {
              async wait(input) {
                opencodeCalls.push({ wait: input });
              },
            },
          },
          message: {
            async list(input) {
              opencodeCalls.push({ messageList: input });
              return { data: [{ id: 'm-1', type: 'assistant', content: [{ type: 'text', text: 'OPENCODE_FINAL' }] }], cursor: {} };
            },
          },
          async close() { opencodeCalls.push({ close: true }); },
        };
      },
    },
  },
});

const { getDriver } = await import('../src/drivers/index.js');

describe('Claude 驱动（mock SDK）', () => {
  test('query 参数形状 + init 抓 session_id + result 取文本', async () => {
    claudeCalls.length = 0;
    const d = await getDriver('claude');
    const session = await d.create({ cwd: '/tmp/work', model: 'claude-x' });

    const reply = await d.drive(session, '你好');
    assert.equal(reply, 'CLAUDE_FINAL');
    assert.equal(claudeCalls.length, 1);
    assert.equal(claudeCalls[0].prompt, '你好');
    assert.equal(claudeCalls[0].options.cwd, '/tmp/work');
    assert.equal(claudeCalls[0].options.model, 'claude-x');
    // init 消息里的 session_id 被缓存
    assert.equal(session.sessionId, 'sess-42');
  });

  test('第二轮带 resume（上下文连续）', async () => {
    claudeCalls.length = 0;
    const d = await getDriver('claude');
    const session = await d.create({ cwd: '/tmp' });
    await d.drive(session, '第一轮');
    await d.drive(session, '第二轮');
    assert.equal(claudeCalls[1].options.resume, 'sess-42');
  });
});

describe('Codex 驱动（mock SDK）', () => {
  test('startThread 参数 + run 取 finalResponse', async () => {
    codexCalls.length = 0;
    const d = await getDriver('codex');
    const thread = await d.create({ cwd: '/tmp/work', model: 'gpt-x' });

    const reply = await d.drive(thread, '干活');
    assert.equal(reply, 'CODEX_FINAL');
    assert.ok(codexCalls.some((c) => c.ctor && 'model' in c.ctor));
    const st = codexCalls.find((c) => c.startThread);
    assert.equal(st.startThread.workingDirectory, '/tmp/work');
    assert.equal(st.startThread.skipGitRepoCheck, true);
    assert.ok(codexCalls.some((c) => c.run === '干活'));
  });
});

describe('dsh 驱动（mock SDK）', () => {
  test('DeepSeekHarness launch/cwd + run 取 finalResponse + close 被调用', async () => {
    dshCalls.length = 0;
    const d = await getDriver('dsh');
    const harness = await d.create({ cwd: '/tmp/work' });

    const reply = await d.drive(harness, '干活');
    assert.equal(reply, 'DSH_FINAL');
    const ctor = dshCalls.find((c) => c.ctor);
    assert.ok(ctor.ctor.launch.command, '必须有 launch.command');
    assert.ok(Array.isArray(ctor.ctor.launch.args));
    assert.equal(ctor.ctor.cwd, '/tmp/work');

    await d.dispose(harness);
    assert.ok(dshCalls.some((c) => c.close), 'dispose 必须 close（否则子进程不回收）');
  });
});

describe('OpenCode 驱动（mock SDK）', () => {
  test('sessions.create/prompt 形状 + 取文本 + close', async () => {
    opencodeCalls.length = 0;
    const d = await getDriver('opencode');
    const handle = await d.create({ cwd: '/tmp/work' });

    const reply = await d.drive(handle, '干活');
    assert.equal(reply, 'OPENCODE_FINAL');
    const sc = opencodeCalls.find((c) => c.sessionCreate);
    assert.equal(sc.sessionCreate.location.directory, '/tmp/work');
    const pr = opencodeCalls.find((c) => c.prompt);
    assert.equal(pr.prompt.sessionID, 'oc-sess-1');
    assert.equal(pr.prompt.text, '干活');
    const w = opencodeCalls.find((c) => c.wait);
    assert.equal(w.wait.sessionID, 'oc-sess-1');
    const ml = opencodeCalls.find((c) => c.messageList);
    assert.equal(ml.messageList.sessionID, 'oc-sess-1');

    await d.dispose(handle);
    assert.ok(opencodeCalls.some((c) => c.close));
  });
});
