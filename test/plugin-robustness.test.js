// plugin-robustness.test.js — 「模拟真机」：插件/桥在异常与边界下的行为。
// 已有 plugin-agents.test.js 测 happy path；这里只测真实部署会遇到的坑：
//   投递失败重试 / relay 中途不可用 / 凭据过期 / 空会话 / 会话按 cwd 选 /
//   消息批量合并 / malformed stdin / 无名字 / relay 404。
// 全部沙箱：假 CLI + mock HTTP + 临时 relay，零真实 agent、零真实 token。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { startSingle } from '../src/agentlink.js';
import { makeTempDir } from './helpers/tmp.js';
import { formatIncoming, fetchNext, runQueueBridge } from '../plugins/lib/bridge.js';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeoutMs = 6000, everyMs = 50, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(everyMs);
  }
  throw new Error(`timeout waiting for ${label}`);
}

const post = (base, path, body) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

// 假 CLI：把收到的 argv 追加进日志；前 N 次按失败退出，之后成功。
function makeFlakyCli(dir, name) {
  const bin = join(dir, name);
  const counter = join(dir, `${name}.count`);
  const source = `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
const counter = ${JSON.stringify(counter)};
const log = process.env.FAKE_CLI_LOG;
const args = process.argv.slice(2);
if (log) appendFileSync(log, JSON.stringify(args) + '\\n');
const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0;
writeFileSync(counter, String(n + 1));
const failTimes = Number(process.env.FAKE_FAIL_TIMES || 0);
if (n < failTimes) {
  console.error('fake failure #' + (n + 1));
  process.exit(Number(process.env.FAKE_FAIL_CODE || 1));
}
process.exit(0);
`;
  writeFileSync(bin, source, { mode: 0o755 });
  chmodSync(bin, 0o755);
  return { bin, counter };
}

const readCalls = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const KILL = new Set();
function spawnNode(script, env) {
  const child = spawn(process.execPath, [script], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.getStderr = () => stderr;
  KILL.add(child);
  return child;
}
async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await waitFor(() => child.exitCode !== null || child.signalCode !== null, { timeoutMs: 2500, label: 'child exit' }).catch(() => {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  });
  KILL.delete(child);
}

function runScript(cmd, args, { env, input, timeoutMs = 15000 } = {}) {
  return new Promise((res) => {
    const child = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => { clearTimeout(timer); res({ code, stdout, stderr }); });
    child.stdin.end(input ?? '');
  });
}

// ---------------------------------------------------------------- 纯函数层

describe('bridge: 注入文本格式(最小、无 id)', () => {
  test('有 thread', () => {
    assert.equal(formatIncoming({ from: 'pi-a', thread: 'th_1', body: 'hi' }), '[来自 pi-a thread=th_1]\nhi');
  });
  test('无 thread 时不出现 thread=', () => {
    assert.equal(formatIncoming({ from: 'pi-a', body: 'hi' }), '[来自 pi-a]\nhi');
  });
  test('缺 from 用占位符，不抛', () => {
    assert.equal(formatIncoming({ body: 'x' }), '[来自 ?]\nx');
  });
  test('空 body 也不炸', () => {
    assert.equal(formatIncoming({ from: 'a' }), '[来自 a]\n');
  });
  test('绝不把消息 id / agentlink 字样塞进注入正文', () => {
    const text = formatIncoming({ id: 'msg_abc', from: 'a', thread: 't', body: 'b' });
    assert.doesNotMatch(text, /msg_abc|agentlink/);
  });
});

describe('bridge: fetchNext 协议', () => {
  const okFetch = (payload, status = 200) => async (url, init) => {
    assert.match(url, /\/plugin\/next$/);
    const body = JSON.parse(init.body);
    assert.equal(body.name, 'n1');
    assert.equal(body.limit, 3);
    assert.equal(body.wait, 7);
    return { ok: status === 200, status, json: async () => payload, text: async () => JSON.stringify(payload) };
  };

  test('continue+messages 原样返回', async () => {
    const r = await fetchNext({ url: 'http://x', name: 'n1', wait: 7, limit: 3, fetchImpl: okFetch({ continue: true, messages: [{ body: 'a' }] }) });
    assert.equal(r.continue, true);
    assert.equal(r.messages.length, 1);
  });

  test('非 200 抛错并带状态码', async () => {
    await assert.rejects(
      () => fetchNext({ url: 'http://x', name: 'n1', wait: 7, limit: 3, fetchImpl: okFetch({ error: 'unknown name' }, 404) }),
      /404/,
    );
  });

  test('缺 messages 字段当作空批次', async () => {
    const r = await fetchNext({ url: 'http://x', name: 'n1', wait: 7, limit: 3, fetchImpl: okFetch({ continue: true }) });
    assert.deepEqual(r.messages, []);
  });

  test('url 末尾斜杠被规范化(不出现 //plugin/next)', async () => {
    await fetchNext({ url: 'http://x///', name: 'n1', wait: 0, limit: 1, fetchImpl: async (url) => {
      assert.equal(url, 'http://x/plugin/next');
      return { ok: true, status: 200, json: async () => ({ continue: false }), text: async () => '' };
    } });
  });
});

describe('bridge: runQueueBridge 生命周期', () => {
  test('缺 name 立刻抛(不静默空转)', async () => {
    await assert.rejects(() => runQueueBridge({ name: '', onBatch: async () => {} }), /AGENTLINK_NAME/);
  });

  // 假 sleep: 必须真的让出事件循环并响应 abort，否则 runQueueBridge 在 wait=0 时空转。
  const fakeSleep = (ms, signal) => new Promise((r) => {
    if (signal?.aborted) return r();
    const t = setTimeout(r, Math.min(ms, 5));
    signal?.addEventListener?.('abort', () => { clearTimeout(t); r(); }, { once: true });
  });

  test('relay 报错后重试，恢复后继续投递', async () => {
    let calls = 0;
    const batches = [];
    const ctl = new AbortController();
    const run = runQueueBridge({
      name: 'n1', wait: 0, reconnectMs: 1, signal: ctl.signal,
      fetchImpl: async () => {
        calls += 1;
        if (calls <= 2) throw new Error('ECONNREFUSED');
        return { ok: true, status: 200, json: async () => (calls === 3 ? { continue: true, messages: [{ body: 'late' }] } : { continue: false }), text: async () => '' };
      },
      onBatch: async (msgs) => { batches.push(...msgs.map((m) => m.body)); },
      log: () => {},
      sleep: fakeSleep,
    });
    await waitFor(() => batches.length > 0, { label: 'batch after reconnect' });
    ctl.abort();
    await run.catch(() => {});
    assert.deepEqual(batches, ['late']);
    assert.ok(calls >= 3, `应重试过，实际 ${calls} 次`);
  });

  test('onBatch 抛错不会终止循环(消息丢失但桥活着)', async () => {
    let batches = 0;
    const ctl = new AbortController();
    const run = runQueueBridge({
      name: 'n1', wait: 0, reconnectMs: 1, signal: ctl.signal,
      fetchImpl: async () => {
        await sleep(1); // 真实现里这是网络往返, 必须真的让出事件循环
        return { ok: true, status: 200, json: async () => ({ continue: true, messages: [{ body: 'x' }] }), text: async () => '' };
      },
      onBatch: async () => { batches += 1; throw new Error('deliver failed'); },
      log: () => {},
      sleep: fakeSleep,
    });
    await waitFor(() => batches >= 3, { label: 'repeated batches' });
    ctl.abort();
    await run.catch(() => {});
    assert.ok(batches >= 3, '抛错后仍在继续轮询');
  });

  test('abort 后循环退出', async () => {
    const ctl = new AbortController();
    const run = runQueueBridge({
      name: 'n1', wait: 0, signal: ctl.signal,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ continue: false }), text: async () => '' }),
      onBatch: async () => {},
      log: () => {},
      sleep: fakeSleep,
    });
    await sleep(30);
    ctl.abort();
    await run;
  });
});

// ---------------------------------------------------------------- 真 relay + 桥进程

describe('Codex 桥: 重试与容错', () => {
  let relay, base, dir;
  before(async () => {
    dir = makeTempDir('al-rob-codex-');
    relay = await startSingle({
      mode: 'plugin',
      agents: [{ name: 'codex-a', driver: 'codex' }],
      host: '127.0.0.1', port: 0, dataDir: join(dir, 'relay'), logger: () => {},
    });
    base = `http://127.0.0.1:${relay.server.address().port}`;
    for (const sender of ['pi-a', 'x', 'y']) if (!relay.store.isRegistered(sender)) relay.store.register(sender);
  });
  after(async () => { for (const c of [...KILL]) await stopChild(c); await new Promise((r) => relay.server.close(r)); });

  // 每个用例独立名字：待送达队列持久，共用名字会把上个用例的残留消息带进来。
  const bind = (name) => { if (!relay.store.isRegistered(name)) relay.store.register(name); return name; };

  test('前 2 次失败、第 3 次成功：重试后仍投递成功', async () => {
    const name = bind('codex-retry');
    const { bin } = makeFlakyCli(dir, 'codex-flaky');
    const log = join(dir, 'codex-flaky.log');
    const child = spawnNode(join(ROOT, 'plugins', 'codex', 'agentlink-queue.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: name, CODEX_THREAD: 'th-1', CODEX_BIN: bin,
      FAKE_CLI_LOG: log, FAKE_FAIL_TIMES: '2', AGENTLINK_DELIVER_RETRIES: '3', AGENTLINK_DELIVER_RETRY_MS: '20', AGENTLINK_WAIT: '1',
    });
    await sleep(200);
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'retry me', thread: 'th_r' });
    await waitFor(() => child.getStderr().includes('queued'), { label: `codex retry success (stderr: ${child.getStderr()})` });
    const calls = readCalls(log);
    assert.equal(calls.length, 3, `应尝试 3 次，实际 ${calls.length}`);
    assert.equal(calls[0][0], 'queue');
    assert.ok(calls[0].includes('th-1'));
    assert.match(calls[0][calls[0].indexOf('--message') + 1], /^\[来自 pi-a thread=th_r\]\nretry me$/);
    await stopChild(child);
  });

  test('重试耗尽：报错但桥不退出，后续消息仍继续尝试', async () => {
    const name = bind('codex-dead');
    const { bin, counter } = makeFlakyCli(dir, 'codex-dead');
    const log = join(dir, 'codex-dead.log');
    const child = spawnNode(join(ROOT, 'plugins', 'codex', 'agentlink-queue.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: name, CODEX_THREAD: 'th-2', CODEX_BIN: bin,
      FAKE_CLI_LOG: log, FAKE_FAIL_TIMES: '99', AGENTLINK_DELIVER_RETRIES: '2', AGENTLINK_DELIVER_RETRY_MS: '20', AGENTLINK_WAIT: '1',
    });
    await sleep(200);
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'first dead' });
    await waitFor(() => child.getStderr().includes('codex queue failed'), { label: 'codex exhausted log' });
    assert.equal(readCalls(log).length, 2, 'RETRIES=2 应只尝试 2 次');
    assert.equal(child.exitCode, null, '桥不应退出');
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'second dead' });
    await waitFor(() => readCalls(log).length === 4, { label: 'second message attempts' });
    assert.ok(Number(readFileSync(counter, 'utf8')) >= 4);
    await stopChild(child);
  });

  test('缺 CODEX_THREAD 直接退出 2（不会静默空转）', async () => {
    const r = await runScript(process.execPath, [join(ROOT, 'plugins', 'codex', 'agentlink-queue.mjs')], {
      env: { AGENTLINK_NAME: 'codex-a' },
    });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /CODEX_THREAD/);
  });
});

describe('OpenCode 桥: 参数与重试', () => {
  let relay, base, dir;
  before(async () => {
    dir = makeTempDir('al-rob-oc-');
    relay = await startSingle({
      mode: 'plugin',
      agents: [{ name: 'oc-a', driver: 'opencode' }],
      host: '127.0.0.1', port: 0, dataDir: join(dir, 'relay'), logger: () => {},
    });
    base = `http://127.0.0.1:${relay.server.address().port}`;
    for (const sender of ['pi-a', 'x', 'y']) if (!relay.store.isRegistered(sender)) relay.store.register(sender);
  });
  after(async () => { for (const c of [...KILL]) await stopChild(c); await new Promise((r) => relay.server.close(r)); });

  const bind = (name) => { if (!relay.store.isRegistered(name)) relay.store.register(name); return name; };

  test('前 1 次 500、第 2 次成功：HTTP prompt 重试生效', async () => {
    const name = bind('oc-retry');
    const calls = [];
    let promptCalls = 0;
    const mock = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const u = new URL(req.url, 'http://localhost');
        calls.push({ path: u.pathname, body: Buffer.concat(chunks).toString('utf8') });
        if (req.method === 'GET' && u.pathname === '/api/session') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ data: [{ id: 'ses_9', location: { directory: dir }, time: { updated: 1 } }] }));
        }
        if (req.method === 'POST' && u.pathname === '/api/session/ses_9/prompt') {
          promptCalls += 1;
          if (promptCalls === 1) { res.writeHead(500); return res.end('boom'); }
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ data: { id: 'msg_ok' } }));
        }
        res.writeHead(404); res.end('{}');
      });
    });
    await new Promise((r) => mock.listen(0, '127.0.0.1', r));
    const child = spawnNode(join(ROOT, 'plugins', 'opencode', 'agentlink-prompt.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: name, OPENCODE_URL: `http://127.0.0.1:${mock.address().port}`,
      AGENTLINK_DELIVER_RETRIES: '3', AGENTLINK_DELIVER_RETRY_MS: '20', AGENTLINK_WAIT: '1',
    });
    await sleep(200);
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'oc retry', thread: 'th_oc' });
    await waitFor(() => child.getStderr().includes('prompted'), { label: `oc retry (stderr: ${child.getStderr()})` });
    assert.equal(promptCalls, 2, '应该重试一次才成功');
    const payload = JSON.parse(calls.find((c) => c.path.endsWith('/prompt')).body);
    assert.equal(payload.delivery, 'queue');
    assert.equal(payload.prompt.text, '[来自 pi-a thread=th_oc]\noc retry');
    await stopChild(child);
    mock.closeAllConnections?.();
    await new Promise((r) => mock.close(r));
  });

  test('OPENCODE_DELIVERY=steer → 插话而非排队', async () => {
    const name = bind('oc-steer');
    const bodies = [];
    const mock = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const u = new URL(req.url, 'http://localhost');
        if (req.method === 'GET' && u.pathname === '/api/session') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ data: [{ id: 'ses_s', location: { directory: dir }, time: { updated: 1 } }] }));
        }
        if (req.method === 'POST' && u.pathname.endsWith('/prompt')) {
          bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end('{}');
        }
        res.writeHead(404); res.end('{}');
      });
    });
    await new Promise((r) => mock.listen(0, '127.0.0.1', r));
    const child = spawnNode(join(ROOT, 'plugins', 'opencode', 'agentlink-prompt.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: name, OPENCODE_URL: `http://127.0.0.1:${mock.address().port}`,
      OPENCODE_DELIVERY: 'steer', AGENTLINK_WAIT: '1',
    });
    await sleep(200);
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'steer me' });
    await waitFor(() => bodies.length > 0, { label: 'oc steer' });
    assert.equal(bodies[0].delivery, 'steer');
    await stopChild(child);
    mock.closeAllConnections?.();
    await new Promise((r) => mock.close(r));
  });

  test('按 cwd 选最新会话；无会话时报错不退出', async () => {
    const name = bind('oc-pick');
    const paths = [];
    let sessions = [
      { id: 'old', location: { directory: dir }, time: { updated: 1 } },
      { id: 'new', location: { directory: dir + '/' }, time: { updated: 2 } },
      { id: 'other', location: { directory: '/elsewhere' }, time: { updated: 9 } },
    ];
    const mock = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        const u = new URL(req.url, 'http://localhost');
        paths.push(u.pathname);
        if (req.method === 'GET' && u.pathname === '/api/session') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ data: sessions }));
        }
        if (req.method === 'POST' && u.pathname.endsWith('/prompt')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end('{}');
        }
        res.writeHead(404); res.end('{}');
      });
    });
    await new Promise((r) => mock.listen(0, '127.0.0.1', r));
    const child = spawnNode(join(ROOT, 'plugins', 'opencode', 'agentlink-prompt.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: name, OPENCODE_URL: `http://127.0.0.1:${mock.address().port}`,
      OPENCODE_CWD: dir, AGENTLINK_WAIT: '1',
    });
    await sleep(200);
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'pick' });
    await waitFor(() => paths.some((p) => p.endsWith('/prompt')), { label: 'oc pick' });
    assert.ok(paths.includes('/api/session/new/prompt'), `应选同 cwd 最新，实际 ${paths.join(',')}`);

    sessions = [];
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'no session' });
    await waitFor(() => child.getStderr().includes('no opencode session found'), { label: 'oc no session' });
    assert.equal(child.exitCode, null, '桥不应退出');
    await stopChild(child);
    mock.closeAllConnections?.();
    await new Promise((r) => mock.close(r));
  });

  test('缺 OPENCODE_URL 退出 2', async () => {
    const r = await runScript(process.execPath, [join(ROOT, 'plugins', 'opencode', 'agentlink-prompt.mjs')], {
      env: { AGENTLINK_NAME: 'oc-a' },
    });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /OPENCODE_URL/);
  });
});

describe('DSH 桥: 凭据过期 / 会话选择 / 重试', () => {
  let relay, base, dir;

  async function bootMock(handler) {
    const calls = [];
    const mock = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const u = new URL(req.url, 'http://localhost');
        const rec = { method: req.method, path: u.pathname, query: u.search, cookie: req.headers.cookie || '', body };
        calls.push(rec);
        handler(rec, res, calls);
      });
    });
    await new Promise((r) => mock.listen(0, '127.0.0.1', r));
    return { mock, calls, port: mock.address().port };
  }

  const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

  before(async () => {
    dir = makeTempDir('al-rob-dsh-');
    relay = await startSingle({
      mode: 'plugin',
      agents: [{ name: 'dsh-a', driver: 'dsh' }],
      host: '127.0.0.1', port: 0, dataDir: join(dir, 'relay'), logger: () => {},
    });
    base = `http://127.0.0.1:${relay.server.address().port}`;
    for (const sender of ['pi-a', 'x', 'y']) if (!relay.store.isRegistered(sender)) relay.store.register(sender);
  });
  after(async () => { for (const c of [...KILL]) await stopChild(c); await new Promise((r) => relay.server.close(r)); });

  // 每个用例独立名字: 待送达队列持久，共用名字会让上个用例的残留消息投进下一个桥。
  const bind = (name) => { if (!relay.store.isRegistered(name)) relay.store.register(name); return name; };

  test('cookie 失效(401) → 自动重新 /connect 换 cookie 后成功', async () => {
    const name = bind('dsh-refresh');
    let authFailures = 0;
    const { mock, calls, port } = await bootMock((rec, res, all) => {
      if (rec.path === '/connect') {
        res.writeHead(302, { 'set-cookie': 'dsh-auth=ck-new; Path=/', location: '/' }); return res.end();
      }
      if (rec.path === '/api/session/list') {
        if (rec.cookie !== 'dsh-auth=ck-new') { authFailures += 1; res.writeHead(401); return res.end('expired'); }
        return json(res, 200, { result: { ok: true, value: { items: [{ sessionId: 's1', cwd: dir, running: false, updatedAt: 1 }] } } });
      }
      if (rec.path === '/api/session/prompt') return json(res, 200, { result: { ok: true, value: { accepted: true } } });
      res.writeHead(404); res.end('{}');
    });
    const child = spawnNode(join(ROOT, 'plugins', 'dsh', 'agentlink-prompt.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: name, DSH_RPC_URL: `http://127.0.0.1:${port}`,
      DSH_TOKEN: 'tok', DSH_COOKIE: 'dsh-auth=ck-old', DSH_CWD: dir, AGENTLINK_WAIT: '1',
    });
    await sleep(200);
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'after expiry' });
    await waitFor(() => child.getStderr().includes('prompted'), { label: `dsh refresh (stderr: ${child.getStderr()})` });
    assert.equal(authFailures, 1, '第一次用旧 cookie 被拒');
    const connect = calls.find((c) => c.path === '/connect');
    assert.ok(connect, '应重新换过 cookie');
    assert.equal(connect.query.includes('token=tok'), true);
    const prompt = calls.find((c) => c.path === '/api/session/prompt');
    assert.equal(prompt.cookie, 'dsh-auth=ck-new');
    await stopChild(child);
    mock.closeAllConnections?.();
    await new Promise((r) => mock.close(r));
  });

  test('按 cwd 选会话：过滤 blank、优先匹配 cwd、running→steer / idle→queue', async () => {
    const name = bind('dsh-pick');
    let running = true;
    const { mock, calls, port } = await bootMock((rec, res) => {
      if (rec.path === '/connect') { res.writeHead(302, { 'set-cookie': 'a=1; Path=/' }); return res.end(); }
      if (rec.path === '/api/session/list') {
        return json(res, 200, { result: { ok: true, value: { items: [
          { sessionId: 'blank', cwd: dir, blank: true, running: false, updatedAt: 999 },
          { sessionId: 'other', cwd: '/somewhere/else', running: false, updatedAt: 999 },
          { sessionId: 'mine-old', cwd: dir, running, updatedAt: 10 },
          { sessionId: 'mine-new', cwd: dir + '/', running, updatedAt: 20 },
        ] } } });
      }
      if (rec.path === '/api/session/prompt') return json(res, 200, { result: { ok: true, value: { accepted: true } } });
      res.writeHead(404); res.end('{}');
    });
    const child = spawnNode(join(ROOT, 'plugins', 'dsh', 'agentlink-prompt.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: name, DSH_RPC_URL: `http://127.0.0.1:${port}`,
      DSH_TOKEN: 'tok', DSH_CWD: dir, AGENTLINK_WAIT: '1',
    });
    await sleep(200);
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'pick session' });
    await waitFor(() => calls.some((c) => c.path === '/api/session/prompt'), { label: 'dsh pick' });
    const first = JSON.parse(calls.find((c) => c.path === '/api/session/prompt').body).payload.args.request;
    assert.equal(first.sessionId, 'mine-new', '同 cwd 取最新非 blank');
    assert.equal(first.mode, 'steer', 'running=true → steer');

    running = false;
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'idle now' });
    const prompts = await waitFor(() => {
      const ps = calls.filter((c) => c.path === '/api/session/prompt');
      return ps.length >= 2 ? ps : null;
    }, { label: 'dsh second prompt' });
    assert.equal(JSON.parse(prompts[1].body).payload.args.request.mode, 'queue', 'running=false → queue');
    await stopChild(child);
    mock.closeAllConnections?.();
    await new Promise((r) => mock.close(r));
  });

  test('session/prompt 失败两次后成功（重试生效）', async () => {
    const name = bind('dsh-retry');
    let promptCalls = 0;
    const { mock, port } = await bootMock((rec, res) => {
      if (rec.path === '/connect') { res.writeHead(302, { 'set-cookie': 'a=1; Path=/' }); return res.end(); }
      if (rec.path === '/api/session/list') return json(res, 200, { result: { ok: true, value: { items: [{ sessionId: 's1', cwd: dir, running: false, updatedAt: 1 }] } } });
      if (rec.path === '/api/session/prompt') {
        promptCalls += 1;
        if (promptCalls <= 2) return json(res, 200, { result: { ok: false, error: { message: 'busy' } } });
        return json(res, 200, { result: { ok: true, value: { accepted: true } } });
      }
      res.writeHead(404); res.end('{}');
    });
    const child = spawnNode(join(ROOT, 'plugins', 'dsh', 'agentlink-prompt.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: name, DSH_RPC_URL: `http://127.0.0.1:${port}`,
      DSH_TOKEN: 'tok', DSH_CWD: dir, AGENTLINK_DELIVER_RETRIES: '3', AGENTLINK_DELIVER_RETRY_MS: '20', AGENTLINK_WAIT: '1',
    });
    await sleep(200);
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'retry prompt' });
    await waitFor(() => child.getStderr().includes('prompted'), { label: `dsh prompt retry (stderr: ${child.getStderr()})` });
    assert.equal(promptCalls, 3);
    await stopChild(child);
    mock.closeAllConnections?.();
    await new Promise((r) => mock.close(r));
  });

  test('无匹配会话时报错但不退出', async () => {
    const name = bind('dsh-none');
    const { mock, port } = await bootMock((rec, res) => {
      if (rec.path === '/connect') { res.writeHead(302, { 'set-cookie': 'a=1; Path=/' }); return res.end(); }
      if (rec.path === '/api/session/list') return json(res, 200, { result: { ok: true, value: { items: [] } } });
      res.writeHead(404); res.end('{}');
    });
    const child = spawnNode(join(ROOT, 'plugins', 'dsh', 'agentlink-prompt.mjs'), {
      AGENTLINK_URL: base, AGENTLINK_NAME: name, DSH_RPC_URL: `http://127.0.0.1:${port}`,
      DSH_TOKEN: 'tok', DSH_CWD: '/nowhere', AGENTLINK_WAIT: '1',
    });
    await sleep(200);
    await post(base, '/api/send', { from: 'pi-a', to: name, body: 'no session' });
    await waitFor(() => child.getStderr().includes('no matching DSH session') || child.getStderr().includes('session/list failed'), {
      timeoutMs: 4000, label: `dsh no session log (stderr: ${child.getStderr()})`,
    });
    assert.equal(child.exitCode, null, '桥不应退出');
    await stopChild(child);
    mock.closeAllConnections?.();
    await new Promise((r) => mock.close(r));
  });

  test('缺 DSH_RPC_URL 退出 2', async () => {
    const r = await runScript(process.execPath, [join(ROOT, 'plugins', 'dsh', 'agentlink-prompt.mjs')], {
      env: { AGENTLINK_NAME: 'dsh-a' },
    });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /DSH_RPC_URL/);
  });
});

describe('Claude hook: 异常输入一律放行 {}', () => {
  let relay, base, dir;
  before(async () => {
    dir = makeTempDir('al-rob-claude-');
    relay = await startSingle({
      mode: 'plugin',
      agents: [{ name: 'claude-a', driver: 'claude' }],
      host: '127.0.0.1', port: 0, dataDir: join(dir, 'relay'), logger: () => {},
    });
    base = `http://127.0.0.1:${relay.server.address().port}`;
    for (const sender of ['pi-a', 'x', 'y']) if (!relay.store.isRegistered(sender)) relay.store.register(sender);
  });
  after(async () => { await new Promise((r) => relay.server.close(r)); });

  const hook = (env, input) => runScript(process.execPath, [join(ROOT, 'plugins', 'claude', 'agentlink-hook.mjs')], {
    env: { AGENTLINK_URL: base, AGENTLINK_CLAUDE_WAIT: '0', ...env },
    input,
  });

  test('malformed stdin → {} 且退出码 0', async () => {
    const r = await hook({ AGENTLINK_NAME: 'claude-a' }, '{not json');
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.stdout.trim()), {});
  });

  test('无 AGENTLINK_NAME → {}（不报错、不连 relay）', async () => {
    const r = await hook({ AGENTLINK_NAME: '' }, JSON.stringify({ hook_event_name: 'Stop' }));
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.stdout.trim()), {});
  });

  test('relay 不可达 → {} 且退出码 0', async () => {
    const r = await hook({ AGENTLINK_NAME: 'claude-a', AGENTLINK_URL: 'http://127.0.0.1:1' }, JSON.stringify({ hook_event_name: 'Stop' }));
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.stdout.trim()), {});
  });

  test('未知 hook_event_name → {}', async () => {
    const r = await hook({ AGENTLINK_NAME: 'claude-a' }, JSON.stringify({ hook_event_name: 'PreToolUse' }));
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.stdout.trim()), {});
  });

  test('stdin 无事件名时回退到 argv[2]', async () => {
    await post(base, '/api/send', { from: 'pi-a', to: 'claude-a', body: 'argv event' });
    const r = await runScript(process.execPath, [join(ROOT, 'plugins', 'claude', 'agentlink-hook.mjs'), 'prompt'], {
      env: { AGENTLINK_URL: base, AGENTLINK_NAME: 'claude-a', AGENTLINK_CLAUDE_WAIT: '0' },
      input: JSON.stringify({ session_id: 's1' }),
    });
    assert.equal(r.code, 0);
    const out = JSON.parse(r.stdout.trim());
    assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(out.hookSpecificOutput.additionalContext, /argv event/);
  });
});

describe('Pi 插件: 批量合并 / 按 sessionFile 认名 / relay 抖动', () => {
  let relay, base, dir;
  before(async () => {
    dir = makeTempDir('al-rob-pi-');
    relay = await startSingle({
      mode: 'plugin',
      agents: [{ name: 'pi-a', driver: 'pi' }],
      host: '127.0.0.1', port: 0, dataDir: join(dir, 'relay'), logger: () => {},
    });
    base = `http://127.0.0.1:${relay.server.address().port}`;
    for (const sender of ['pi-a', 'x', 'y']) if (!relay.store.isRegistered(sender)) relay.store.register(sender);
    relay.store.bindName({ name: 'pi-file', sessionFile: join(dir, 'file-only.jsonl'), agent: 'pi' });
  });
  after(async () => { await new Promise((r) => relay.server.close(r)); });

  function loadPi(tag) {
    const handlers = {};
    const calls = [];
    const pi = {
      on: (ev, fn) => { handlers[ev] = fn; },
      sendMessage: (msg, opts) => { calls.push({ msg, opts }); },
    };
    return import(`../plugins/pi/agentlink.js?${tag}`).then((mod) => { mod.default(pi); return { handlers, calls }; });
  }

  test('一次取到多条 → 合并成一次 sendMessage，空行分隔，顺序不变', async () => {
    const prev = { url: process.env.AGENTLINK_URL, name: process.env.AGENTLINK_NAME, wait: process.env.AGENTLINK_WAIT };
    process.env.AGENTLINK_URL = base; process.env.AGENTLINK_NAME = 'pi-a'; process.env.AGENTLINK_WAIT = '2';
    try {
      // 先入队两条再启动插件 —— 挂起连接一次最多取 5 条，这样才能测到“合并成一条”
      await post(base, '/api/send', { from: 'x', to: 'pi-a', body: 'one' });
      await post(base, '/api/send', { from: 'y', to: 'pi-a', body: 'two' });
      const { handlers, calls } = await loadPi('batch');
      await handlers.session_start({ reason: 'startup' }, {});
      await waitFor(() => calls.length > 0, { label: 'pi batch send' });
      await sleep(150);
      assert.equal(calls.length, 1, '同一批只调一次 sendMessage');
      const text = calls[0].msg.content;
      assert.match(text, /^\[来自 x thread=[^\]]+\]\none\n\n\[来自 y thread=[^\]]+\]\ntwo$/);
      assert.doesNotMatch(text, /agentlink|send_message| id=msg_/);
      await handlers.session_shutdown();
    } finally {
      process.env.AGENTLINK_URL = prev.url; process.env.AGENTLINK_NAME = prev.name; process.env.AGENTLINK_WAIT = prev.wait;
    }
  });

  test('只绑了 sessionFile 也能认名', async () => {
    const prev = { url: process.env.AGENTLINK_URL, name: process.env.AGENTLINK_NAME, wait: process.env.AGENTLINK_WAIT };
    process.env.AGENTLINK_URL = base; process.env.AGENTLINK_NAME = ''; process.env.AGENTLINK_WAIT = '2';
    try {
      const { handlers, calls } = await loadPi('fileonly');
      const ctx = { sessionManager: { getSessionId: () => '', getSessionFile: () => join(dir, 'file-only.jsonl') } };
      await handlers.session_start({ reason: 'reload' }, ctx);
      await sleep(150);
      await post(base, '/api/send', { from: 'x', to: 'pi-file', body: 'by file' });
      await waitFor(() => calls.length > 0, { label: 'pi file bind' });
      assert.match(calls[0].msg.content, /^\[来自 x thread=[^\]]+\]\nby file$/);
      await handlers.session_shutdown();
    } finally {
      process.env.AGENTLINK_URL = prev.url; process.env.AGENTLINK_NAME = prev.name; process.env.AGENTLINK_WAIT = prev.wait;
    }
  });

  test('认不出名字时持续重试(不崩、不注入)', async () => {
    const prev = { url: process.env.AGENTLINK_URL, name: process.env.AGENTLINK_NAME, wait: process.env.AGENTLINK_WAIT };
    process.env.AGENTLINK_URL = base; process.env.AGENTLINK_NAME = ''; process.env.AGENTLINK_WAIT = '2';
    try {
      const { handlers, calls } = await loadPi('unresolved');
      const ctx = { sessionManager: { getSessionId: () => 'no-such', getSessionFile: () => '/nope' } };
      await handlers.session_start({ reason: 'startup' }, ctx);
      await sleep(400);
      assert.equal(calls.length, 0);
      await handlers.session_shutdown();
    } finally {
      process.env.AGENTLINK_URL = prev.url; process.env.AGENTLINK_NAME = prev.name; process.env.AGENTLINK_WAIT = prev.wait;
    }
  });
});
