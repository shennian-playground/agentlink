// plugin-agents.test.js — 插件支线: 五家 agent 端注入的沙箱测试(零真 token/零真 agent)。
// 统一模型: agentlink relay 只排队; 各家进程内插件/桥挂起连接 /plugin/next 投递,
// 再用该 agent 自己的原生入口注入(不写 session 文件)。
//   Pi:       进程内扩展 pi.sendMessage(triggerTurn, followUp)
//   Claude:   命令 hook stdin/stdout (Stop/UserPromptSubmit/SessionStart)
//   Codex:    codex queue --thread --message
//   OpenCode: POST /api/session/{id}/prompt (delivery=queue; 1.19.5 没有 api 子命令)
//   DSH:      web host /connect token→cookie + session/list + session/prompt (steer/queue)
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { startSingle } from '../src/agentlink.js';
import { makeTempDir } from './helpers/tmp.js';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const post = (base, path, body) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

async function waitFor(fn, { timeoutMs = 5000, everyMs = 50, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v;
    await sleep(everyMs);
  }
  throw new Error(`timeout waiting for ${label}`);
}

function makeFakeCli(dir, name) {
  const bin = join(dir, name);
  writeFileSync(bin, `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');\n`, { mode: 0o755 });
  chmodSync(bin, 0o755);
  return bin;
}

function readArgEntries(logFile) {
  if (!existsSync(logFile)) return { invocations: [], raw: '' };
  const raw = readFileSync(logFile, 'utf8');
  const invocations = raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { invocations, raw };
}

function spawnNode(script, env) {
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.getStderr = () => stderr;
  return child;
}

const KILL = new Set();
function track(child) { KILL.add(child); return child; }
async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await waitFor(() => child.exitCode !== null || child.signalCode !== null, { timeoutMs: 2000, label: 'child exit' }).catch(() => {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  });
  KILL.delete(child);
}

async function runCommandCollect(cmd, args, { env, input, timeoutMs = 10000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}

describe('插件注入: 每家在沙箱里跑通(统一队列 + 原生入口)', () => {
  let dir, base, r, relayPort;

  before(async () => {
    dir = makeTempDir('agentlink-plugins-all-');
    r = await startSingle({
      mode: 'plugin',
      agents: ['pi-a', 'claude-a', 'codex-a', 'opencode-a', 'dsh-a'].map((name) => ({ name, driver: 'pi' })),
      host: '127.0.0.1', port: 0, dataDir: join(dir, 'relay'), logger: () => {},
    });
    relayPort = r.server.address().port;
    base = `http://127.0.0.1:${relayPort}`;
    // 控制台绑定: pi-auto 没有 session 进程里的 AGENTLINK_NAME, 靠 sessionId/sessionFile 认名
    r.store.bindName({ name: 'pi-auto', sessionId: 'sid-auto', sessionFile: join(dir, 'auto-session.jsonl'), agent: 'pi' });
  });

  after(async () => {
    for (const child of [...KILL]) await stopChild(child);
    if (r?.server) r.server.close();
  });

  const send = (from, to, body, thread) => post(base, '/api/send', { from, to, body, ...(thread ? { thread } : {}) });

  test('Pi: 进程内扩展挂起连接 → pi.sendMessage(triggerTurn, followUp) 并消费队列', async () => {
    process.env.AGENTLINK_URL = base;
    process.env.AGENTLINK_NAME = 'pi-a';
    process.env.AGENTLINK_WAIT = '2';
    const mod = await import('../plugins/pi/agentlink.js');
    const handlers = {};
    const calls = [];
    const pi = {
      on: (ev, fn) => { handlers[ev] = fn; },
      sendMessage: (msg, opts) => { calls.push({ msg, opts }); },
    };
    mod.default(pi);
    assert.equal(typeof handlers.session_start, 'function');
    assert.equal(typeof handlers.session_shutdown, 'function');
    await handlers.session_start();
    await sleep(100);
    const sent = await send('claude-a', 'pi-a', 'pi injection test', 'th_pi');
    assert.equal(sent.status, 200);
    await waitFor(() => calls.length > 0, { label: 'pi sendMessage' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].msg.customType, 'agentlink');
    assert.equal(calls[0].msg.display, true);
    assert.match(calls[0].msg.content, /来自 claude-a/);
    assert.match(calls[0].msg.content, /pi injection test/);
    assert.match(calls[0].msg.content, /thread=th_pi/);
    assert.match(calls[0].msg.content, /^\[来自 claude-a thread=th_pi\]\npi injection test$/);
    assert.doesNotMatch(calls[0].msg.content, / id=msg_|agentlink pi-a:|send_message/);
    assert.deepEqual(calls[0].opts, { triggerTurn: true, deliverAs: 'followUp' });
    // 队列已被送达
    const next = await post(base, '/plugin/next', { name: 'pi-a', wait: 0 });
    assert.equal(next.json.continue, false);
    await handlers.session_shutdown();
  });

  test('Pi: 没设 AGENTLINK_NAME 时按控制台绑定(sessionId/sessionFile)自动认名注入', async () => {
    const prevUrl = process.env.AGENTLINK_URL;
    const prevName = process.env.AGENTLINK_NAME;
    const prevWait = process.env.AGENTLINK_WAIT;
    process.env.AGENTLINK_URL = base;
    process.env.AGENTLINK_NAME = '';
    process.env.AGENTLINK_WAIT = '2';
    try {
      const mod = await import('../plugins/pi/agentlink.js?auto=1');
      const handlers = {};
      const calls = [];
      const pi = {
        on: (ev, fn) => { handlers[ev] = fn; },
        sendMessage: (msg, opts) => { calls.push({ msg, opts }); },
      };
      mod.default(pi);
      const ctx = {
        sessionManager: {
          getSessionId: () => 'sid-auto',
          getSessionFile: () => join(dir, 'auto-session.jsonl'),
        },
      };
      await handlers.session_start({ reason: 'reload' }, ctx);
      await sleep(150);
      await send('claude-a', 'pi-auto', 'auto-resolved injection');
      await waitFor(() => calls.length > 0, { label: 'pi auto-resolve sendMessage' });
      assert.match(calls[0].msg.content, /^\[来自 claude-a thread=th_[^\]]+\]\nauto-resolved injection$/);
      assert.match(calls[0].msg.content, /auto-resolved injection/);
      assert.deepEqual(calls[0].opts, { triggerTurn: true, deliverAs: 'followUp' });
      const next = await post(base, '/plugin/next', { name: 'pi-auto', wait: 0 });
      assert.equal(next.json.continue, false);
      await handlers.session_shutdown();
    } finally {
      process.env.AGENTLINK_URL = prevUrl;
      process.env.AGENTLINK_NAME = prevName;
      process.env.AGENTLINK_WAIT = prevWait;
    }
  });

  test('Pi: 忙时收到的消息不丢(不塞 followUp 队列), 缓冲到 agent_settled 再注入', async () => {
    const prevUrl = process.env.AGENTLINK_URL;
    const prevName = process.env.AGENTLINK_NAME;
    const prevWait = process.env.AGENTLINK_WAIT;
    process.env.AGENTLINK_URL = base;
    process.env.AGENTLINK_NAME = 'pi-a';
    process.env.AGENTLINK_WAIT = '2';
    try {
      const mod = await import('../plugins/pi/agentlink.js?busy=1');
      const handlers = {};
      const calls = [];
      const pi = {
        on: (ev, fn) => { handlers[ev] = fn; },
        sendMessage: (msg, opts) => { calls.push({ msg, opts }); },
      };
      mod.default(pi);
      let busy = false;
      const ctx = { isIdle: () => !busy };
      await handlers.session_start({ reason: 'startup' }, ctx);
      await sleep(100); // 轮询请求已在路上
      busy = true;
      await handlers.agent_start({});
      await send('claude-a', 'pi-a', 'arrived mid-turn', 'th_busy');
      await sleep(200);
      assert.equal(calls.length, 0, 'agent 忙时绝不调用 pi.sendMessage');
      const next = await post(base, '/plugin/next', { name: 'pi-a', wait: 0 });
      assert.equal(next.json.continue, false, '消息已被插件收到并缓冲, 不在 relay 队列里');
      busy = false;
      await handlers.agent_settled({});
      await waitFor(() => calls.length > 0, { label: 'pi settled sendMessage' });
      assert.equal(calls.length, 1);
      assert.match(calls[0].msg.content, /^\[来自 claude-a thread=th_busy\]\narrived mid-turn$/);
      assert.doesNotMatch(calls[0].msg.content, /agentlink|send_message/);
      assert.deepEqual(calls[0].opts, { triggerTurn: true, deliverAs: 'followUp' });
      // 后续消息同样只带来源+正文, 不带随机消息 id/提醒头
      await handlers.agent_settled({});
      await sleep(100);
      await send('claude-a', 'pi-a', 'second turn', 'th_busy');
      await waitFor(() => calls.length > 1, { label: 'pi second sendMessage' });
      assert.match(calls[1].msg.content, /^\[来自 claude-a thread=th_busy\]\nsecond turn$/);
      assert.doesNotMatch(calls[1].msg.content, /agentlink|send_message| id=msg_/);
      await handlers.session_shutdown();
    } finally {
      process.env.AGENTLINK_URL = prevUrl;
      process.env.AGENTLINK_NAME = prevName;
      process.env.AGENTLINK_WAIT = prevWait;
    }
  });

  const claudeHook = join(ROOT, 'plugins', 'claude', 'agentlink-hook.mjs');
  const hook = (event, name, extra = {}) =>
    runCommandCollect(process.execPath, [claudeHook], {
      env: { AGENTLINK_URL: base, AGENTLINK_NAME: name, AGENTLINK_CLAUDE_WAIT: '0' },
      input: JSON.stringify({ hook_event_name: event, session_id: 'sid-1', cwd: dir, ...extra }),
    }).then((x) => ({ ...x, json: JSON.parse(x.stdout.trim() || '{}') }));

  test('Claude: 命令 hook 读 stdin → relay → stdout (UserPromptSubmit/Stop/SessionStart 都注入)', async () => {
    // UserPromptSubmit: 积压 → additionalContext
    await send('pi-a', 'claude-a', 'claude prompt backlog');
    const prompt = await hook('UserPromptSubmit', 'claude-a');
    assert.equal(prompt.code, 0);
    assert.equal(prompt.json.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(prompt.json.hookSpecificOutput.additionalContext, /claude prompt backlog/);
    assert.match(prompt.json.hookSpecificOutput.additionalContext, /^\[来自 pi-a thread=th_[^\]]+\]\nclaude prompt backlog$/);
    assert.doesNotMatch(prompt.json.hookSpecificOutput.additionalContext, /You have new agentlink/);

    // Stop: 有消息 → decision block + reason; 并消费
    await send('pi-a', 'claude-a', 'claude stop work');
    const stop = await hook('Stop', 'claude-a');
    assert.equal(stop.json.decision, 'block');
    assert.match(stop.json.reason, /claude stop work/);

    // SessionStart: 积压 → additionalContext
    await send('pi-a', 'claude-a', 'claude start backlog');
    const start = await hook('SessionStart', 'claude-a');
    assert.equal(start.json.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.match(start.json.hookSpecificOutput.additionalContext, /claude start backlog/);

    // 空队列 → {};  未配置名字 → {} 且不报错
    const empty = await hook('Stop', 'claude-a');
    assert.deepEqual(empty.json, {});
    const noName = await hook('UserPromptSubmit', '');
    assert.equal(noName.code, 0);
    assert.deepEqual(noName.json, {});
  });

  test('Codex: 桥挂起连接 → codex queue --thread <id> --message <text>', async () => {
    const fake = makeFakeCli(dir, 'fake-codex');
    const log = join(dir, 'codex-calls.log');
    const child = track(spawnNode(join(ROOT, 'plugins', 'codex', 'agentlink-queue.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: 'codex-a', CODEX_THREAD: 'thread-abc',
      CODEX_BIN: fake, FAKE_CLI_LOG: log, AGENTLINK_WAIT: '2',
    }));
    await sleep(200);
    await send('pi-a', 'codex-a', 'codex hello', 'th_codex');
    const inv = await waitFor(() => {
      const { invocations } = readArgEntries(log);
      return invocations.length ? invocations[0] : null;
    }, { label: `codex queue (stderr: ${child.getStderr()})` });
    assert.equal(inv[0], 'queue');
    assert.ok(inv.includes('--thread') && inv[inv.indexOf('--thread') + 1] === 'thread-abc');
    const msg = inv[inv.indexOf('--message') + 1];
    assert.match(msg, /^\[来自 pi-a thread=th_codex\]\n/);
    assert.doesNotMatch(msg, / id=msg_/);
    assert.match(msg, /codex hello$/);
    // 队列已消费
    const next = await post(base, '/plugin/next', { name: 'codex-a', wait: 0 });
    assert.equal(next.json.continue, false);
    await stopChild(child);
  });

  test('OpenCode: 桥挂起连接 → POST /api/session/{id}/prompt (delivery=queue)', async () => {
    // 真 CLI 1.19.5 没有 `api` 子命令（`opencode api ...` 会被当成项目目录），
    // 所以投递走 server HTTP API。这里用 mock server 验证请求形状。
    const calls = [];
    const mock = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const u = new URL(req.url, 'http://localhost');
        const body = Buffer.concat(chunks).toString('utf8');
        calls.push({ method: req.method, path: u.pathname, body });
        if (req.method === 'GET' && u.pathname === '/api/session') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ data: [{ id: 'ses_123', location: { directory: dir }, time: { updated: 1 } }] }));
        }
        if (req.method === 'POST' && u.pathname === '/api/session/ses_123/prompt') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ data: { id: 'msg_1', delivered: true } }));
        }
        res.writeHead(404); res.end('{}');
      });
    });
    await new Promise((r) => mock.listen(0, '127.0.0.1', r));
    const child = track(spawnNode(join(ROOT, 'plugins', 'opencode', 'agentlink-prompt.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: 'opencode-a',
      OPENCODE_URL: `http://127.0.0.1:${mock.address().port}`, AGENTLINK_WAIT: '2',
    }));
    await sleep(200);
    await send('pi-a', 'opencode-a', 'opencode hello', 'th_oc');
    const prompt = await waitFor(() => calls.find((c) => c.path.endsWith('/prompt')), {
      label: `opencode prompt (stderr: ${child.getStderr()})`,
    });
    assert.equal(prompt.method, 'POST');
    assert.equal(prompt.path, '/api/session/ses_123/prompt');
    const payload = JSON.parse(prompt.body);
    assert.equal(payload.delivery, 'queue');
    assert.equal(payload.prompt.text, '[来自 pi-a thread=th_oc]\nopencode hello');
    await stopChild(child);
    await new Promise((r) => mock.close(r));
  });

  test('DSH: 桥 token→cookie, session/list 选会话, session/prompt 入队(steer/queue)', async () => {
    const calls = [];
    let running = true;
    const mock = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const bodyText = Buffer.concat(chunks).toString('utf8');
        const u = new URL(req.url, 'http://localhost');
        calls.push({ method: req.method, path: u.pathname, query: u.search, cookie: req.headers.cookie || '', body: bodyText });
        if (req.method === 'GET' && u.pathname === '/connect') {
          if (u.searchParams.get('token') !== 'tok-123') { res.writeHead(403); return res.end('bad token'); }
          res.writeHead(302, { 'set-cookie': 'dsh-auth=ck-abc; Path=/', location: '/' });
          return res.end();
        }
        if (req.method === 'POST' && u.pathname === '/api/session/list') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ result: { ok: true, value: { items: [
            { sessionId: 'ses_dsh_1', cwd: dir, running, updatedAt: 100 },
            { sessionId: 'ses_other', cwd: '/elsewhere', running: false, updatedAt: 999 },
          ] } } }));
        }
        if (req.method === 'POST' && u.pathname === '/api/session/prompt') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ result: { ok: true, value: { accepted: true } } }));
        }
        res.writeHead(404); res.end('{}');
      });
    });
    await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
    const mockPort = mock.address().port;
    const child = track(spawnNode(join(ROOT, 'plugins', 'dsh', 'agentlink-prompt.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: 'dsh-a',
      DSH_RPC_URL: `http://127.0.0.1:${mockPort}`, DSH_TOKEN: 'tok-123', DSH_CWD: dir,
      AGENTLINK_WAIT: '2',
    }));
    await sleep(200);

    // 第一条: running=true → mode=steer
    await send('pi-a', 'dsh-a', 'dsh hello', 'th_dsh');
    const first = await waitFor(() => calls.find((c) => c.path === '/api/session/prompt'), { label: `dsh prompt (stderr: ${child.getStderr()})` });
    const promptEnvelope = JSON.parse(first.body);
    assert.equal(promptEnvelope.type, 'client-request');
    assert.equal(promptEnvelope.method, 'session/prompt');
    const req1 = promptEnvelope.payload.args.request;
    assert.equal(req1.sessionId, 'ses_dsh_1');
    assert.equal(req1.mode, 'steer');
    assert.match(req1.requestId, /^agentlink-msg_/);
    assert.equal(req1.content[0].type, 'text');
    assert.match(req1.content[0].text, /^\[来自 pi-a thread=th_dsh\]\n/);
    assert.match(req1.content[0].text, /dsh hello$/);
    // 走了 /connect 换 cookie, 后续 RPC 都带 cookie
    assert.ok(calls.some((c) => c.path === '/connect' && c.query.includes('token=tok-123')));
    const listCall = calls.find((c) => c.path === '/api/session/list');
    assert.equal(JSON.parse(listCall.body).type, 'client-request');
    assert.equal(listCall.cookie, 'dsh-auth=ck-abc');
    assert.equal(first.cookie, 'dsh-auth=ck-abc');

    // 第二条: running=false → mode=queue
    running = false;
    await send('pi-a', 'dsh-a', 'dsh queued');
    const prompts = await waitFor(() => {
      const ps = calls.filter((c) => c.path === '/api/session/prompt');
      return ps.length >= 2 ? ps : null;
    }, { label: 'dsh second prompt' });
    const req2 = JSON.parse(prompts[1].body).payload.args.request;
    assert.equal(req2.sessionId, 'ses_dsh_1');
    assert.equal(req2.mode, 'queue');
    assert.match(req2.content[0].text, /dsh queued$/);

    await stopChild(child);
    await new Promise((resolve) => mock.close(resolve));
  });
});
