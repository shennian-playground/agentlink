// dsh-daemon.test.js — dsh 版邮局 daemon 端到端测试（web host + /api RPC 路）。
// 起：真 relay（临时端口）+ mock dsh web host + dsh-daemon 子进程。
// 测：发信给 daemon 的名字 -> daemon 收信 -> 通过 web host /api 注入会话 -> mock 记录投递（mode/content）。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Store } from '../src/store.js';
import { startServer } from '../src/server.js';
import { createMockDshWeb } from './helpers/mock-dsh-web.mjs';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const DAEMON = join(ROOT, 'src', 'dsh-daemon.js');
const TOKEN = 'test-token';
const SESSION_CWD = '/tmp/dsh-workspace';

let server, port, base, store, dir, logFile;
let daemon;
let mockWeb;

const startDaemon = (name) => {
  daemon = spawn(process.execPath, [DAEMON], {
    env: {
      ...process.env,
      AGENTLINK_URL: base,
      NAME: name,
      DSH_WEB_HOST: mockWeb.url,
      DSH_TOKEN: TOKEN,
      DSH_CWD: SESSION_CWD,
      AGENTLINK_WAIT: '2',
      AGENTLINK_REPLY: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  daemon.stderr.on('data', () => {}); // 吞掉 daemon 日志，避免污染测试输出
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

async function waitForInboxEntry(maxMs = 15000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    if (existsSync(logFile)) {
      const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
      if (lines.length > 0) return lines.map((l) => JSON.parse(l));
    }
    await sleep(300);
  }
  return [];
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agentlink-dshweb-'));
  logFile = join(dir, 'inbox-log.jsonl');
  store = new Store(dir, { persist: false });
  ({ server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} }));
  base = `http://127.0.0.1:${port}`;
  // mock dsh web host：一个 idle 会话，cwd 匹配 DSH_CWD
  mockWeb = await createMockDshWeb({
    token: TOKEN,
    logFile,
    sessions: [{ sessionId: 'sess-1', running: false, cwd: SESSION_CWD, title: '工作会话' }],
  });
});

after(() => {
  if (daemon && daemon.exitCode === null) daemon.kill('SIGTERM');
  server.close();
  mockWeb.server.close();
});

describe('dsh 版邮局 daemon（web host + /api 注入）', () => {
  test('daemon 注册 + 守邮局 + 通过 /api 注入会话（idle=queue）', async () => {
    startDaemon('dsh-web-post');
    let registered = false;
    for (let i = 0; i < 40; i++) {
      const lk = await get('/api/lookup?name=dsh-web-post');
      if (lk.json.registered) { registered = true; break; }
      await sleep(200);
    }
    assert.ok(registered, 'daemon 应注册 dsh-web-post');

    await post('/api/register', { name: 'carol' });
    await post('/api/send', { to: 'dsh-web-post', body: '你好 dsh web' }, 'carol');

    const entries = await waitForInboxEntry();
    assert.ok(entries.length > 0, 'mock dsh web host 应收到注入');
    assert.equal(entries[0].sessionId, 'sess-1', '应注入到 cwd 匹配的会话');
    assert.equal(entries[0].mode, 'queue', 'idle 会话应走 queue 唤醒');
    assert.match(entries[0].text, /来自 carol/, '注入文本应含结构化 [来自 发件人] 前缀');
    assert.match(entries[0].text, /你好 dsh web/, '注入文本应含邮件正文');
  });

  test('running 会话应走 steer 打断（不是 queue）', async () => {
    // 把 mock web host 的会话改成 running（同端口，不重启），再发一封，断言 mode=steer
    mockWeb.setSessions([{ sessionId: 'sess-1', running: true, cwd: SESSION_CWD, title: '忙碌会话' }]);
    await post('/api/send', { to: 'dsh-web-post', body: '插话测试', thread: 'th2' }, 'carol');
    const deadline = Date.now() + 15000;
    let hit = null;
    while (Date.now() < deadline) {
      if (existsSync(logFile)) {
        const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
        hit = lines.find((e) => e.text && e.text.includes('插话测试'));
        if (hit) break;
      }
      await sleep(300);
    }
    assert.ok(hit, '应收到插话注入');
    assert.equal(hit.mode, 'steer', 'running 会话应走 steer 打断');
  });
});