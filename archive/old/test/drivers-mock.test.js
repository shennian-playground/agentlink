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
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

// ---------- claude-agent-sdk 假实现 ----------
const claudeCalls = [];
mock.module('@anthropic-ai/claude-agent-sdk', {
  exports: {
    query({ prompt, options }) {
      claudeCalls.push({ prompt, options });
      const outbox = [];
      let outResolve = null;
      let closed = false;
      const emit = (msg) => {
        if (outResolve) { const r = outResolve; outResolve = null; r({ value: msg, done: false }); }
        else outbox.push(msg);
      };
      // 内部消费输入流(prompt 异步迭代器):init 先行,每条用户消息回一条 result。
      (async () => {
        emit({ type: 'system', subtype: 'init', session_id: 'sess-42' });
        let n = 0;
        try {
          for await (const m of prompt) {
            n++;
            const text = typeof m?.message?.content === 'string' ? m.message.content : JSON.stringify(m?.message?.content ?? '');
            claudeCalls.push({ fed: text });
            emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }] } });
            emit({ type: 'result', result: n === 1 ? 'CLAUDE_FINAL' : `CLAUDE_FINAL_${n}` });
          }
        } catch { /* closed */ }
      })();
      return {
        [Symbol.asyncIterator]() { return this; },
        async next() {
          if (outbox.length) return { value: outbox.shift(), done: false };
          if (closed) return { done: true };
          return new Promise((res) => { outResolve = res; });
        },
        async return() { closed = true; return { done: true }; },
        close() { closed = true; if (outResolve) { const r = outResolve; outResolve = null; r({ done: true }); } },
      };
    },
  },
});

// ---------- codex app-server 假实现(直连 codex app-server --listen stdio://) ----------
// 驱动不再用 @openai/codex-sdk 的 exec 薄壳(并发 resume 撞单写者锁),改直连 app-server:
// initialize -> thread/start -> turn/start(空闲)/turn/steer(在飞) -> item/completed 取回复。
// 这里 mock 的是 child_process.spawn 给出的假 app-server 进程(行 JSON-RPC)。
const codexServerCalls = [];
mock.module('node:child_process', {
  exports: {
    spawn: (..._args) => {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => true;
      let buf = '';
      const send = (obj) => child.stdout.write(JSON.stringify(obj) + '\n');
      child.stdin.on('data', (d) => {
        buf += String(d);
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          let msg; try { msg = JSON.parse(line); } catch { continue; }
          if (msg.method === undefined) continue; // 纯应答不回
          codexServerCalls.push({ method: msg.method, params: msg.params });
          if (msg.method === 'initialize') send({ id: msg.id, result: { userAgent: 'fake' } });
          else if (msg.method === 'thread/start') send({ id: msg.id, result: { thread: { id: 'th-1' } } });
          else if (msg.method === 'turn/start') {
            send({ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } });
            send({ method: 'item/completed', params: { threadId: 'th-1', turnId: 'turn-1', item: { type: 'agentMessage', text: 'CODEX_FINAL' } } });
            send({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 'turn-1', status: 'completed' } } });
          } else if (msg.method === 'turn/steer') {
            send({ id: msg.id, result: { turnId: msg.params.expectedTurnId } });
            send({ method: 'item/completed', params: { threadId: 'th-1', turnId: msg.params.expectedTurnId, item: { type: 'agentMessage', text: 'STEERED' } } });
            send({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: msg.params.expectedTurnId, status: 'completed' } } });
          }
        }
      });
      return child;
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

describe('Claude 驱动（常驻流队列）', () => {
  test('query 参数形状 + init 抓 session_id + result 取文本；第二轮同流续发', async () => {
    claudeCalls.length = 0;
    const d = await getDriver('claude');
    const session = await d.create({ cwd: '/tmp/work', model: 'claude-x' });

    const reply = await d.drive(session, '你好');
    assert.equal(reply, 'CLAUDE_FINAL');
    assert.equal(session.sessionId, 'sess-42');
    const q = claudeCalls.find((c) => c.options);
    assert.ok(q, '必须调 query()');
    assert.equal(q.options.cwd, '/tmp/work');
    assert.equal(q.options.model, 'claude-x');
    assert.equal(q.options.resume, undefined, '首轮不带 resume');
    assert.equal(typeof q.prompt?.[Symbol.asyncIterator], 'function', 'prompt 必须是异步输入流');
    assert.ok(claudeCalls.some((c) => c.fed === '你好'), '用户消息经输入流喂入');

    const reply2 = await d.drive(session, '第二轮');
    assert.equal(reply2, 'CLAUDE_FINAL_2');
    assert.equal(claudeCalls.filter((c) => c.options).length, 1, '第二轮同流续发,不另起 query');
    await d.dispose(session);
  });

  test('忙时连发:两条在飞按序结算(FIFO),不另起进程', async () => {
    claudeCalls.length = 0;
    const d = await getDriver('claude');
    const session = await d.create({ cwd: '/tmp/work', model: 'claude-x' });
    const p1 = d.drive(session, '第一轮');
    const p2 = d.drive(session, '第二轮');
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, 'CLAUDE_FINAL');
    assert.equal(r2, 'CLAUDE_FINAL_2');
    assert.equal(claudeCalls.filter((c) => c.options).length, 1, '忙时第二条进同一命令队列,不另起 query');
    await d.dispose(session);
  });
});

describe('Codex 驱动（app-server 直连）', () => {
  test('initialize/thread/start/turn/start 形状 + item/completed 取回复', async () => {
    codexServerCalls.length = 0;
    const d = await getDriver('codex');
    const thread = await d.create({ cwd: '/tmp/work', model: 'gpt-x' });

    const reply = await d.drive(thread, '干活');
    assert.equal(reply, 'CODEX_FINAL');
    const methods = codexServerCalls.map((c) => c.method);
    assert.deepEqual(methods.slice(0, 3), ['initialize', 'initialized', 'thread/start']);
    assert.equal(codexServerCalls[2].params.cwd, '/tmp/work');
    assert.equal(codexServerCalls[2].params.model, 'gpt-x');
    const ts = codexServerCalls.find((c) => c.method === 'turn/start');
    assert.equal(ts.params.threadId, 'th-1');
    assert.equal(ts.params.input[0].text, '干活');
    await d.dispose(thread);
  });

  test('在飞时第二轮 drive 走 turn/steer(不 spawn 新 exec、不撞单写者)', async () => {
    codexServerCalls.length = 0;
    const d = await getDriver('codex');
    const thread = await d.create({ cwd: '/tmp/work', model: 'gpt-x' });
    // 第一轮在飞:turn/start 已发、activeTurnId 已置(假 server 立刻 completed,
    // 这里手动续上活跃态模拟「第一轮还没完成」)
    thread.activeTurnId = 'turn-busy';
    const reply = await d.drive(thread, '第二条');
    assert.equal(reply, 'STEERED');
    const steer = codexServerCalls.find((c) => c.method === 'turn/steer');
    assert.ok(steer, `第二轮必须走 turn/steer, 实际方法: ${codexServerCalls.map((c) => c.method).join(',')}`);
    assert.equal(steer.params.expectedTurnId, 'turn-busy');
    assert.equal(steer.params.input[0].text, '第二条');
    await d.dispose(thread).catch(() => {});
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
