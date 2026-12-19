// FROZEN (2026-12-16): supervisor watch 跨进程链已detach(dameon /history 端口删除)。本文件保留但不进主套件(test/*.test.js glob 不含 test/remote/)。
// supervisor-remote.test.js — 跨进程监工:监管者通过被监工 daemon 的只读 /history 端点拉历史。
//
// 被监工 daemon 开 AGENTLINK_HISTORY_PORT(只读、只绑 127.0.0.1)
// 监管者用 remoteHistorySource 拉前缀 → 同渠道旁路判读 → 结果回传自己的信箱
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Store } from '../src/store.js';
import { startServer } from '../src/server.js';
import { remoteHistorySource } from '../src/history-source.js';
import { Supervisor } from '../src/supervisor.js';
import { SupervisorChannel } from '../src/supervisor-channel.js';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const MOCK_SDK = join(ROOT, 'test', 'helpers', 'mock-sdk.mjs');
// 🧊 冻结区: 引用 src/agentlink-daemon.js 已删(2026-12-17 单进程化)。
// 此冻结用例不再运行(不进主套件 glob), 保留仅作历史参照。
const DAEMON = join(ROOT, 'src', 'agentlink-daemon.js');

let server, port, base, store, dir, logFile;
const daemons = [];
let fakeProvider, fakeProviderPort;
let providerHits = [];

function startFakeProvider() {
  return new Promise((resolveP) => {
    fakeProvider = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        providerHits.push({ url: req.url, body: body ? JSON.parse(body) : null, headers: req.headers });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: 'REMOTE_VERDICT 一切正常' } }],
          usage: { total_tokens: 5 },
        }));
      });
    });
    fakeProvider.listen(0, '127.0.0.1', () => {
      fakeProviderPort = fakeProvider.address().port;
      resolveP();
    });
  });
}

const post = (path, body, name) =>
  fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(name ? { authorization: `Bearer ${name}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

const get = (path, name) =>
  fetch(base + path, { headers: name ? { authorization: `Bearer ${name}` } : {} })
    .then(async (r) => ({ status: r.status, json: await r.json() }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForReply(sender, maxMs = 15000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const inbox = await get('/api/all');
    const mine = (inbox.json.messages || []).filter((m) => m.to === sender);
    if (mine.length > 0) return mine;
    await sleep(300);
  }
  return [];
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agentlink-suprem-'));
  logFile = join(dir, 'session-log.jsonl');
  store = new Store(dir, { persist: false });
  ({ server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} }));
  base = `http://127.0.0.1:${port}`;
  await startFakeProvider();
});

after(async () => {
  for (const d of daemons) {
    if (d.exitCode === null) {
      const exited = new Promise((r) => d.once('exit', r));
      d.kill('SIGTERM');
      await Promise.race([exited, sleep(3000)]);
      if (d.exitCode === null) d.kill('SIGKILL');
    }
  }
  await new Promise((r) => server.close(r));
  await new Promise((r) => fakeProvider?.close(r) ?? r());
});

describe('跨进程监工(远程只读历史 + 同渠道旁路)', () => {
  test('监管者拉远程历史 → 重放前缀 → 旁路判读 → 回传', async () => {
    providerHits = [];

    // 被监工 daemon：开只读历史端点
    const histPort = 18899;
    const target = spawn(process.execPath, [DAEMON], {
      env: {
        ...process.env,
        AGENTLINK_URL: base,
        NAME: 'supervised',
        PI_SDK_PATH: MOCK_SDK,
        PI_CWD: dir,
        AGENTLINK_PI_NEW_SESSION: '1',
        AGENTLINK_WAIT: '2',
        MOCK_SESSION_LOG: logFile,
        AGENTLINK_HISTORY_PORT: String(histPort),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    daemons.push(target);
    let targetLog = '';
    target.stderr.on('data', (d) => { targetLog += String(d); });

    // 等它注册 + 历史端点起来
    let ready = false;
    for (let i = 0; i < 60; i++) {
      const lk = await get('/api/lookup?name=supervised');
      if (lk.json.registered) {
        const probe = await fetch(`http://127.0.0.1:${histPort}/history?n=5`).catch(() => null);
        if (probe && probe.ok) { ready = true; break; }
      }
      await sleep(200);
    }
    assert.ok(ready, `被监工 daemon 应就绪。日志:\n${targetLog.slice(-500)}`);

    // 给被监工 agent 发点活,让它有会话历史
    await post('/api/register', { name: 'boss' });
    await post('/api/send', { to: 'supervised', body: '去写个文档' }, 'boss');
    await waitForReply('boss');

    // 监管者：远程拉历史 + 同渠道旁路
    const channel = new SupervisorChannel({
      baseUrl: `http://127.0.0.1:${fakeProviderPort}/v1`,
      apiKey: 'k',
      model: 'm',
    });
    const sup = new Supervisor({
      driver: null,          // 跨进程:不需要本地 driver/session
      session: null,
      channel,
      historyProvider: remoteHistorySource(`http://127.0.0.1:${histPort}`),
    });

    const res = await sup.check();
    assert.match(res.text, /REMOTE_VERDICT/);
    assert.ok(res.historySize > 0, '应拉到被监工的历史消息');

    // provider 收到的请求：前缀是被监工的历史 + 末尾监工问题
    assert.ok(providerHits.length > 0);
    const msgs = providerHits[0].body.messages;
    assert.ok(msgs.length >= 2);
    assert.match(msgs[msgs.length - 1].content, /监工/);
  });

  test('远程端点 404/错误时抛清晰异常', async () => {
    const src = remoteHistorySource('http://127.0.0.1:18999'); // 没有服务监听
    await assert.rejects(() => src(5), /读远程历史失败/);
  });

  test('远程历史是活的:被监工 agent 收到新指令后,监管者能拉到新消息', async () => {
    const histPort = 18897;
    const target = spawn(process.execPath, [DAEMON], {
      env: {
        ...process.env,
        AGENTLINK_URL: base,
        NAME: 'supervised3',
        PI_SDK_PATH: MOCK_SDK,
        PI_CWD: dir,
        AGENTLINK_PI_NEW_SESSION: '1',
        AGENTLINK_WAIT: '2',
        MOCK_SESSION_LOG: join(dir, 'session-log3.jsonl'),
        AGENTLINK_HISTORY_PORT: String(histPort),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    daemons.push(target);
    let targetLog = '';
    target.stderr.on('data', (d) => { targetLog += String(d); });

    let ready = false;
    for (let i = 0; i < 60; i++) {
      const lk = await get('/api/lookup?name=supervised3');
      if (lk.json.registered) {
        const probe = await fetch(`http://127.0.0.1:${histPort}/history?n=20`).catch(() => null);
        if (probe && probe.ok) { ready = true; break; }
      }
      await sleep(200);
    }
    assert.ok(ready, `被监工 daemon 应就绪。日志:\n${targetLog.slice(-500)}`);

    const src = remoteHistorySource(`http://127.0.0.1:${histPort}`);
    const before = await src(20);
    assert.equal(before.length, 0, '初始应无历史');

    // 给被监工 agent 发一条指令
    await post('/api/register', { name: 'boss2' });
    await post('/api/send', { to: 'supervised3', body: '新的活儿' }, 'boss2');
    await waitForReply('boss2');

    // 监管者再拉一次,应看到新消息(历史是活的,不是快照)
    const after = await src(20);
    assert.ok(after.length > 0, '监管者应拉到被监工的新消息');
    const texts = after.map((m) => JSON.stringify(m)).join('\n');
    assert.match(texts, /新的活儿/, '应包含刚发的指令');
  });

  test('监管者 daemon: watch 模式远程读历史 → 判读 → drive 自己的会话(被监工零改动)', async () => {
    providerHits = [];

    // 被监工 daemon：开只读历史端点
    const histPort = 18898;
    const target = spawn(process.execPath, [DAEMON], {
      env: {
        ...process.env,
        AGENTLINK_URL: base,
        NAME: 'supervised2',
        PI_SDK_PATH: MOCK_SDK,
        PI_CWD: dir,
        AGENTLINK_PI_NEW_SESSION: '1',
        AGENTLINK_WAIT: '2',
        MOCK_SESSION_LOG: join(dir, 'session-log2.jsonl'),
        AGENTLINK_HISTORY_PORT: String(histPort),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    daemons.push(target);
    let targetLog = '';
    target.stderr.on('data', (d) => { targetLog += String(d); });

    let ready = false;
    for (let i = 0; i < 60; i++) {
      const lk = await get('/api/lookup?name=supervised2');
      if (lk.json.registered) {
        const probe = await fetch(`http://127.0.0.1:${histPort}/history?n=5`).catch(() => null);
        if (probe && probe.ok) { ready = true; break; }
      }
      await sleep(200);
    }
    assert.ok(ready, `被监工 daemon 应就绪。日志:\n${targetLog.slice(-500)}`);

    // 监管者 daemon：watch 模式 + 把判读结论 feed 进自己的会话
    const supLog = join(dir, 'session-log-sup.jsonl');
    const watcher = spawn(process.execPath, [DAEMON], {
      env: {
        ...process.env,
        AGENTLINK_URL: base,
        NAME: 'watcher',
        PI_SDK_PATH: MOCK_SDK,
        PI_CWD: dir,
        AGENTLINK_PI_NEW_SESSION: '1',
        AGENTLINK_WAIT: '2',
        MOCK_SESSION_LOG: supLog,
        SUPERVISOR_BASE_URL: `http://127.0.0.1:${fakeProviderPort}/v1`,
        SUPERVISOR_MODEL: 'fake-model',
        SUPERVISOR_API_KEY: 'fake-key',
        SUPERVISOR_INTERVAL: '1',
        AGENTLINK_SUPERVISOR_TARGET_URL: `http://127.0.0.1:${histPort}`,
        AGENTLINK_SUPERVISOR_TARGET_NAME: 'supervised2',
        AGENTLINK_SUPERVISOR_FEED: '监工结论：{verdict}。被监控者是 {target}，请据此采取必要行动。',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    daemons.push(watcher);
    let watcherLog = '';
    watcher.stderr.on('data', (d) => { watcherLog += String(d); });

    // 等监管者发出旁路请求
    const deadline = Date.now() + 25000;
    while (providerHits.length === 0 && Date.now() < deadline) await sleep(300);
    assert.ok(providerHits.length > 0, `监管者应发旁路请求。日志:\n${watcherLog.slice(-800)}`);

    // 等监管者把结论 drive 进自己的会话（mock SDK 写 session-log）
    let fed = false;
    for (let i = 0; i < 60; i++) {
      if (existsSync(supLog) && readFileSync(supLog, 'utf8').includes('监工结论')) { fed = true; break; }
      await sleep(300);
    }
    assert.ok(fed, `监管者应把判读结论注入自己的会话。日志:\n${watcherLog.slice(-800)}`);

    // {target} 占位符应被替换成被监工的名字
    const feedText = readFileSync(supLog, 'utf8');
    assert.ok(feedText.includes('supervised2'), 'feed 模板里的 {target} 应被替换为被监工名字');
    assert.ok(!feedText.includes('{target}'), '{target} 不应原样残留');
  });
});
