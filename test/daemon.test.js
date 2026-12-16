// daemon.test.js — 邮局 daemon 端到端测试。
// 起：真 relay（临时端口）+ daemon 子进程（PI_SDK_PATH 指向 mock-sdk）。
// 测：发信给 daemon 的名字 -> daemon 收信 -> session.prompt 注入（mock 记录）-> 【显式 opt-in 代发】回信 -> 发件人收到。默认模式（REPLY 关）只注入不代发，见 events/daemon 源码。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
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

const startDaemon = (name) => {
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
      AGENTLINK_REPLY: '1',
      AGENTLINK_REPLY_MODE: 'always',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  daemon.stderr.on('data', (d) => daemonLog.push(String(d)));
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

// 等发件人收到回信（I17: 查历史窗,不再有 inbox）
async function waitForReply(sender, maxMs = 15000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const all = await get('/api/all');
    const mine = (all.json.messages || []).filter((m) => m.to === sender);
    if (mine.length > 0) return mine;
    await sleep(300);
  }
  return [];
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agentlink-dmn-'));
  logFile = join(dir, 'session-log.jsonl');
  store = new Store(dir, { persist: false });
  ({ server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} }));
  base = `http://127.0.0.1:${port}`;
});

after(() => {
  if (daemon && daemon.exitCode === null) daemon.kill('SIGTERM');
  server.close();
});

describe('邮局 daemon 端到端（收信→注入会话→回信）', () => {
  test('daemon 注册 + 守邮局 + 回信', async () => {
    startDaemon('pi-post');
    // 等 daemon 注册并开始守（lookup 是 GET 端点）
    let registered = false;
    for (let i = 0; i < 40; i++) {
      const lk = await get('/api/lookup?name=pi-post');
      if (lk.json.registered) { registered = true; break; }
      await sleep(200);
    }
    assert.ok(registered, 'daemon 应注册 pi-post');

    // 发件人注册并发信
    await post('/api/register', { name: 'alice' });
    await post('/api/send', { to: 'pi-post', body: '你好邮局' }, 'alice');

    // 等回信
    const replies = await waitForReply('alice');
    assert.ok(replies.length > 0, 'alice 应收到 daemon 回信');
    assert.equal(replies[0].from, 'pi-post');
    assert.match(replies[0].body, /MOCK_REPLY/);
    assert.match(replies[0].body, /你好邮局/, '回信应回显注入的 prompt 内容');
  });

  test('mock session 确实被注入了结构化拼好的信件', async () => {
    // 等 mock 写日志
    for (let i = 0; i < 20 && !existsSync(logFile); i++) await sleep(200);
    assert.ok(existsSync(logFile), 'mock session 应记录 prompt 日志');
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const injected = lines.map((l) => l.prompt).join('\n');
    assert.match(injected, /来自 alice/, '注入文本应含结构化 [来自 发件人] 前缀');
    assert.match(injected, /你好邮局/, '注入文本应含邮件正文');
  });
});