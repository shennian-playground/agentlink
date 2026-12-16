// go-relay.test.js — 跨机中转(Go 单二进制)双节点端到端。
// 起: Go 中转(临时端口, AGENTLINK_CLUSTER_SECRET) + 两个 daemon 子进程(mock-sdk)
//     各连 Go 中转(模拟两台机器上的 agent)。
// 测: 节点 B 发信 -> A 收到(mock-sdk 日志) -> A 回信 -> B 收到(mock-sdk 日志);
//     离线投递 -> 404; 错 secret -> 401; 重名 -> 409; 健康/目录正常。
// 零真 token(mock-sdk), 零 Docker(mkdtemp 目录隔离)。
// 注意: Go 中转是纯投递(不存历史窗), 故断言用各 daemon 自己的 mock-sdk 日志,
//       不依赖 /api/all(与单机 relay 的 transcript 窗语义不同, 跨机不保留历史)。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const MOCK_SDK = join(ROOT, 'test', 'helpers', 'mock-sdk.mjs');
const DAEMON = join(ROOT, 'src', 'agentlink-daemon.js');
const GO_RELAY = join(ROOT, 'go', 'relay');
const SECRET = 'test-cluster-secret';

let goProc, port, base, dir, daemons = [], logs = [];

const startGo = () => {
  const out = join(dir, 'agentlink-go-relay');
  const r = spawnSync('go', ['build', '-o', out, '.'], { cwd: GO_RELAY, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('go build failed: ' + r.stderr);
  goProc = spawn(out, [], {
    env: {
      ...process.env,
      AGENTLINK_CLUSTER_SECRET: SECRET,
      AGENTLINK_HOST: '127.0.0.1',
      AGENTLINK_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  goProc.stderr.on('data', (d) => logs.push(String(d)));
  return goProc;
};

const startDaemon = (name, logFile, node) => {
  const log = [];
  const p = spawn(process.execPath, [DAEMON], {
    env: {
      ...process.env,
      AGENTLINK_URL: base,
      AGENTLINK_CLUSTER_SECRET: SECRET, // 跨机: daemon 也要带密钥
      ...(node ? { AGENTLINK_NODE: node } : {}),
      NAME: name,
      PI_SDK_PATH: MOCK_SDK,
      PI_CWD: dir,
      AGENTLINK_PI_NEW_SESSION: '1',
      AGENTLINK_WAIT: '2',
      MOCK_SESSION_LOG: logFile, // 每个 daemon 自己的注入日志
      AGENTLINK_REPLY: '1',
      AGENTLINK_REPLY_MODE: 'always',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.stderr.on('data', (d) => log.push(String(d)));
  daemons.push(p); logs.push(log);
  return p;
};

const post = (path, body, name, secret = SECRET) =>
  fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(name ? { authorization: `Bearer ${name}` } : {}),
      ...(secret ? { 'x-agentlink-secret': secret } : {}),
    },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

const get = (path) =>
  fetch(base + path).then(async (r) => ({ status: r.status, json: await r.json() }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitRegistered(name, maxMs = 15000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const lk = await get(`/api/lookup?name=${name}`);
    if (lk.json.registered) return true;
    await sleep(200);
  }
  return false;
}

// 等某个 daemon 的 mock-sdk 日志里出现含 pattern 的注入记录
async function waitInjected(logFile, pattern, maxMs = 15000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    if (existsSync(logFile)) {
      const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean);
      const hit = lines.map((l) => JSON.parse(l)).find((r) => pattern.test(r.prompt));
      if (hit) return hit;
    }
    await sleep(300);
  }
  return null;
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agentlink-go-'));
  port = 19000 + Math.floor(Math.random() * 1000);
  base = `http://127.0.0.1:${port}`;
  startGo();
  for (let i = 0; i < 30; i++) {
    try { const h = await get('/health'); if (h.status === 200) break; } catch { /* retry */ }
    await sleep(200);
  }
});

after(() => {
  for (const d of daemons) if (d.exitCode === null) d.kill('SIGTERM');
  if (goProc && goProc.exitCode === null) goProc.kill('SIGTERM');
});

describe('Go 中转跨机: 双节点互发(方案 A 集群密钥)', () => {
  test('健康 + 错密钥 401', async () => {
    const h = await get('/health');
    assert.equal(h.status, 200);
    assert.equal(h.json.ok, true);

    const bad = await post('/api/register', { name: 'x' }, undefined, 'wrong-secret');
    assert.equal(bad.status, 401);
  });

  test('双节点: B 发信 -> A 收到并回信 -> B 收到', async () => {
    const logA = join(dir, 'log-a.jsonl');
    const logB = join(dir, 'log-b.jsonl');
    const a = startDaemon('node-a', logA);
    const b = startDaemon('node-b', logB);

    assert.ok(await waitRegistered('node-a'), 'node-a 应注册');
    assert.ok(await waitRegistered('node-b'), 'node-b 应注册');

    // B 发信给 A(经 Go 中转)
    const send = await post('/api/send', { to: 'node-a', body: '跨机你好' }, 'node-b');
    assert.equal(send.status, 200);
    assert.equal(send.json.count, 1);

    // A 的 mock 会话应被注入 "跨机你好"
    const injectedA = await waitInjected(logA, /跨机你好/);
    assert.ok(injectedA, 'node-a 应被注入跨机来信');

    // A daemon 回信(mock 自动回) -> B 的 mock 会话应被注入 MOCK_REPLY
    const injectedB = await waitInjected(logB, /MOCK_REPLY/);
    assert.ok(injectedB, 'node-b 应收到 node-a 回信');
    assert.match(injectedB.prompt, /跨机你好/, 'B 收到的回信应回显注入内容');
  });

  test('离线投递 -> 404(同步在线, 不存不信)', async () => {
    const send = await post('/api/send', { to: 'ghost-node', body: 'x' }, 'node-a');
    assert.equal(send.status, 404);
    assert.match(send.json.error, /not online/);
  });

  test('重名注册 -> 409', async () => {
    const dup = await post('/api/register', { name: 'node-a' }, 'node-c');
    assert.equal(dup.status, 409);
  });

  test('节点+名字: 两台机器同名 agent 共存(靠节点区分)', async () => {
    // 机器A 和 机器B 都有 pi-a(同名), 不同节点
    const logM = join(dir, 'log-m.jsonl');
    const m = startDaemon('pi-a', logM, 'macM');
    const logN = join(dir, 'log-n.jsonl');
    const n = startDaemon('pi-a', logN, 'macN');

    assert.ok(await waitRegistered('macN/pi-a'), 'macN/pi-a 应注册');
    assert.ok(await waitRegistered('macM/pi-a'), 'macM/pi-a 应注册');

    // 机器M 发给 机器N 的 pi-a(显式寻址 macN/pi-a)
    const send = await post('/api/send', { to: 'macN/pi-a', body: '同名共存测试' }, 'macM/pi-a');
    assert.equal(send.status, 200);

    // 只有 macN 的 pi-a 被注入, macM 的 pi-a 不注入
    const injectedN = await waitInjected(logN, /同名共存测试/);
    assert.ok(injectedN, 'macN/pi-a 应收到');
    await new Promise((r) => setTimeout(r, 500));
    const injectedM = await waitInjected(logM, /同名共存测试/, 1000);
    assert.equal(injectedM, null, 'macM/pi-a 不应收到(寻址精确到节点)');

    // 目录应显示两个带节点的条目
    const names = await get('/api/names');
    const addrs = (names.json.nodes || []).map((x) => x.addr);
    assert.ok(addrs.includes('macM/pi-a'));
    assert.ok(addrs.includes('macN/pi-a'));
  });
});
