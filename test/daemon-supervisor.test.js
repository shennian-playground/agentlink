// daemon-supervisor.test.js — daemon 内建监工的端到端测试。
//
// 起：真 relay + daemon 子进程（PI_SDK_PATH 指向 mock-sdk）+ 假 provider（daemon 子进程里
//      没法直接换 fetch，所以用一个本地假 provider HTTP 服务，同渠道指向它）。
// 测：daemon 定期读会话历史 → 同渠道旁路判读 → 判读结果回传到信箱（零留痕：会话不被注入）。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Store } from '../src/store.js';
import { startServer } from '../src/server.js';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const MOCK_SDK = join(ROOT, 'test', 'helpers', 'mock-sdk.mjs');
const DAEMON = join(ROOT, 'src', 'agentlink-daemon.js');

let server, port, base, store, dir, logFile;
let daemon, daemonLog;
const daemons = [];
let fakeProvider, fakeProviderPort;
let providerHits = [];

// 假 provider：记录收到的请求，返回固定判读文本
function startFakeProvider() {
  return new Promise((resolveP) => {
    fakeProvider = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        providerHits.push({ url: req.url, body: body ? JSON.parse(body) : null, headers: req.headers });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: 'SUPERVISOR_VERDICT 进展正常' } }],
          usage: { total_tokens: 7 },
        }));
      });
    });
    fakeProvider.listen(0, '127.0.0.1', () => {
      fakeProviderPort = fakeProvider.address().port;
      resolveP();
    });
  });
}

const startDaemon = (name, extraEnv = {}) => {
  daemonLog = [];
  daemon = spawn(process.execPath, [DAEMON], {
    env: {
      ...process.env,
      AGENTLINK_URL: base,
      NAME: name,
      PI_SDK_PATH: MOCK_SDK,
      PI_CWD: dir,
        AGENTLINK_PI_NEW_SESSION: '1',
      AGENTLINK_WAIT: '2',
      MOCK_SESSION_LOG: logFile,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  daemon.stderr.on('data', (d) => daemonLog.push(String(d)));
  daemons.push(daemon);
  return daemon;
};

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
  dir = mkdtempSync(join(tmpdir(), 'agentlink-sup-'));
  logFile = join(dir, 'session-log.jsonl');
  store = new Store(dir, { persist: false });
  ({ server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} }));
  base = `http://127.0.0.1:${port}`;
  await startFakeProvider();
});

after(async () => {
  // 关掉所有 daemon 子进程并等待退出（否则测试进程挂住）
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

describe('daemon 内建监工（零留痕旁路）', () => {
  test('定期判读并回传到指定信箱,会话本身不被注入监工问题', async () => {
    providerHits = [];
    const supName = 'supervisor-box';
    await post('/api/register', { name: supName });

    startDaemon('pi-sup-post', {
      SUPERVISOR_BASE_URL: `http://127.0.0.1:${fakeProviderPort}/v1`,
      SUPERVISOR_MODEL: 'fake-model',
      SUPERVISOR_API_KEY: 'fake-key',
      SUPERVISOR_INTERVAL: '1',       // 1s 检查一次（代码下限 30s，这里只是先验证接线）
      AGENTLINK_SUPERVISOR_TO: supName,
    });

    // 等 daemon 注册
    let registered = false;
    for (let i = 0; i < 40; i++) {
      const lk = await get('/api/lookup?name=pi-sup-post');
      if (lk.json.registered) { registered = true; break; }
      await sleep(200);
    }
    assert.ok(registered, 'daemon 应注册');

    // 发一封信,让会话有历史
    await post('/api/register', { name: 'alice2' });
    await post('/api/send', { to: 'pi-sup-post', body: '干活去' }, 'alice2');
    await waitForReply('alice2');

    // 等监工发起旁路请求（provider 收到 /chat/completions）
    const deadline = Date.now() + 20000;
    while (providerHits.length === 0 && Date.now() < deadline) await sleep(300);

    assert.ok(providerHits.length > 0, '监工应向同渠道 provider 发旁路请求');
    const hit = providerHits[0];
    assert.equal(hit.url, '/v1/chat/completions');
    assert.equal(hit.body.model, 'fake-model');
    assert.equal(hit.headers.authorization, 'Bearer fake-key');
    // 末尾是监工问题
    const msgs = hit.body.messages;
    assert.ok(Array.isArray(msgs) && msgs.length > 0);
    assert.equal(msgs[msgs.length - 1].role, 'user');

    // 关键:会话历史里没有监工问题(零留痕)
    if (existsSync(logFile)) {
      const logged = readFileSync(logFile, 'utf8');
      assert.doesNotMatch(logged, /监工|SUPERVISOR_VERDICT/, '监工问题不应写进被监工会话');
    }

    // 判读结果回传到信箱
    const box = await waitForReply(supName, 15000);
    assert.ok(box.length > 0, '监工结果应回传到指定信箱');
    assert.match(box[0].body, /SUPERVISOR_VERDICT/);
  });

  test('没配 SUPERVISOR_BASE_URL/MODEL 时不启用监工(不发请求)', async () => {
    providerHits = [];
    startDaemon('pi-nosup', {
      SUPERVISOR_BASE_URL: '',
      SUPERVISOR_MODEL: '',
      OPENAI_BASE_URL: '',
      OPENAI_MODEL: '',
      AGENTLINK_BASE_URL: '',
      AGENTLINK_MODEL: '',
    });
    await sleep(2500);
    assert.equal(providerHits.length, 0, '未配置同渠道时不应发旁路请求');
    assert.ok(!daemonLog.join('').includes('监工已启用'), '未配置时不应打印监工启用日志');
  });
});
