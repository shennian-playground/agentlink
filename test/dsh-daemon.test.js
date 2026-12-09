// dsh-daemon.test.js — dsh 版邮局 daemon 端到端测试。
// 起：真 relay（临时端口）+ dsh-daemon 子进程（DSH_BIN 指向 mock-dsh-bin → mock-dsh）。
// 测：发信给 daemon 的名字 -> daemon 收信 -> session/prompt 注入常驻 dsh（mock 记录）-> 抽正文 -> 回信。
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
const MOCK_DSH_BIN = join(ROOT, 'test', 'helpers', 'mock-dsh-bin.mjs');
const DAEMON = join(ROOT, 'src', 'dsh-daemon.js');

let server, port, base, store, dir, logFile;
let daemon;

const startDaemon = (name) => {
  daemon = spawn(process.execPath, [DAEMON], {
    env: {
      ...process.env,
      AGENTLINK_URL: base,
      NAME: name,
      DSH_BIN: MOCK_DSH_BIN,       // ← 用 mock dsh，不吃掉 --profile sdk
      DSH_PROFILE: 'sdk',
      DSH_CWD: dir,
      DSH_PROVIDER: 'cpa',
      DSH_MODEL: 'glm-4.5-flash',
      DSH_TURN_MS: '10000',
      AGENTLINK_WAIT: '2',
      MOCK_DSH_REPLY: 'MOCK_DSH_REPLY', // 默认回复（提示词无 ECHO: 时）
      MOCK_SESSION_LOG: logFile,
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

async function waitForReply(sender, maxMs = 15000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const inbox = await get('/api/inbox', sender);
    if (inbox.json.messages.length > 0) return inbox.json.messages;
    await sleep(300);
  }
  return [];
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agentlink-dshdmn-'));
  logFile = join(dir, 'session-log.jsonl');
  store = new Store(dir, { persist: false });
  ({ server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} }));
  base = `http://127.0.0.1:${port}`;
});

after(() => {
  if (daemon && daemon.exitCode === null) daemon.kill('SIGTERM');
  server.close();
});

describe('dsh 版邮局 daemon 端到端（收信→JSON-RPC 驱动 dsh→回信）', () => {
  test('daemon 注册 + 守邮局 + 回信（抽 assistant/message 正文）', async () => {
    startDaemon('dsh-post');
    let registered = false;
    for (let i = 0; i < 40; i++) {
      const lk = await get('/api/lookup?name=dsh-post');
      if (lk.json.registered) { registered = true; break; }
      await sleep(200);
    }
    assert.ok(registered, 'daemon 应注册 dsh-post');

    await post('/api/register', { name: 'bob' });
    await post('/api/send', { to: 'dsh-post', body: '你好 dsh' }, 'bob');

    const replies = await waitForReply('bob');
    assert.ok(replies.length > 0, 'bob 应收到 dsh daemon 回信');
    assert.equal(replies[0].from, 'dsh-post');
    assert.match(replies[0].body, /MOCK_DSH_REPLY/, '回信应是 mock dsh 的 assistant 正文');
    // 回显：mock 把注入 prompt 原样回（ECHO: 逻辑）；这里用默认 MOCK_DSH_REPLY
    assert.doesNotMatch(replies[0].body, /思考链/, '不应含 reasoning 块（应被忽略）');
  });

  test('回信应回显注入的信件正文（ECHO 往返）', async () => {
    // 给 dsh-post 发一封带 ECHO: 标记的信，验证 prompt 注入内容原样回到 bob
    await post('/api/send', { to: 'dsh-post', body: 'ECHO:往返测试内容', thread: 'th2' }, 'bob');
    // 等 daemon 处理第二封
    const deadline = Date.now() + 15000;
    let got = '';
    while (Date.now() < deadline) {
      const inbox = await get('/api/inbox', 'bob');
      const m = inbox.json.messages.find((x) => x.body.includes('往返测试内容'));
      if (m) { got = m.body; break; }
      await sleep(300);
    }
    assert.match(got, /往返测试内容/, '回信应回显 ECHO 注入的内容（验证 prompt 真的注入了 dsh）');
  });
});