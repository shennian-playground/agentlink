// real-cli.test.js — 用真 CLI 在沙箱里验，不留痕、不落盘、不花 token。
//
// 为什么要有这层：假 CLI 只能证明“我们发出的参数形状稳定”，证明不了“真 CLI 还认这些参数”。
// 这一层用的是机器上真实安装的 CLI，但把它们整个关进一次性临时 HOME + 临时 cwd：
//   - HOME / XDG_* 全指临时目录 → 真账号、真配置、真会话一个都不碰
//   - 进程退出时临时目录递归删除（makeTempDir 的 exit 钩子）
//   - 不触发模型调用（只验“消息能不能进队列/会话历史”），所以零 token
// 机器上没有对应 CLI 时自动跳过，CI 不会因此挂。
//
// 用法：
//   npm test                 # 自动检测，有就跑
//   AGENTLINK_REAL_CLI=0     # 强制跳过
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { startSingle } from '../src/agentlink.js';
import { makeTempDir } from './helpers/tmp.js';
import { freePort } from './helpers/server.js';

const ROOT = process.cwd();
const REAL = process.env.AGENTLINK_REAL_CLI !== '0';
const has = (bin) => spawnSync('sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' }).status === 0;
const skipNo = (bin) => !REAL || !has(bin);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, { timeoutMs = 15000, everyMs = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { last = await fn(); } catch { last = undefined; }
    if (last) return last;
    await sleep(everyMs);
  }
  throw new Error(`timeout waiting for ${label} (last=${JSON.stringify(last)})`);
}

// 一次性 HOME：把所有 agent 的配置/缓存/会话都关进去
function sandboxEnv() {
  const home = makeTempDir('al-real-home-');
  return {
    home,
    env: {
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_CACHE_HOME: join(home, '.cache'),
      XDG_STATE_HOME: join(home, '.local', 'state'),
    },
  };
}

// 起一个进程，但整个进程组可一次收掉（server 可能派生 worker）
function spawnGroup(cmd, args, opts) {
  const child = spawn(cmd, args, { ...opts, detached: true });
  child._group = true;
  return child;
}
async function killGroup(child, { timeoutMs = 5000 } = {}) {
  if (!child) return;
  const kill = (sig) => {
    try { process.kill(child._group ? -child.pid : child.pid, sig); } catch { /* gone */ }
  };
  if (child.exitCode !== null) return;
  kill('SIGTERM');
  const done = await waitFor(() => child.exitCode !== null, { timeoutMs, label: 'child exit' }).catch(() => null);
  if (!done) kill('SIGKILL');
}

// ---------------------------------------------------------------- OpenCode

describe('真 CLI: OpenCode（server HTTP 投递）', () => {
  let relay, base, dir, oc, ocBase, env;

  before(async () => {
    if (skipNo('opencode')) return;
    dir = makeTempDir('al-real-oc-');
    const sb = sandboxEnv();
    env = { ...process.env, ...sb.env };
    const port = await freePort();
    oc = spawnGroup('opencode', ['serve', '--port', String(port), '--hostname', '127.0.0.1'], {
      cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    oc.stdout.on('data', (d) => { out += d; });
    oc.stderr.on('data', (d) => { out += d; });
    ocBase = await waitFor(() => {
      const m = out.match(/listening on (http:\/\/[^\s]+)/);
      if (m) return m[1].replace(/\/+$/, '');
      if (oc.exitCode !== null) throw new Error(`opencode serve 退出: ${out.slice(0, 300)}`);
      return null;
    }, { timeoutMs: 25000, everyMs: 200, label: 'opencode serve start' });

    relay = await startSingle({
      mode: 'plugin', agents: [{ name: 'oc-real', driver: 'opencode' }],
      host: '127.0.0.1', port: 0, dataDir: join(dir, 'relay'), logger: () => {},
    });
    base = `http://127.0.0.1:${relay.server.address().port}`;
    relay.store.register('pi-a');
  });

  after(async () => {
    await killGroup(oc);
    if (relay) await new Promise((r) => relay.server.close(r));
  });

  test('真 CLI: opencode 没有 api 子命令（旧实现会静默丢消息）', { skip: skipNo('opencode') }, () => {
    const sb = sandboxEnv();
    const r = spawnSync('opencode', ['--help'], {
      encoding: 'utf8', timeout: 15000, cwd: sb.home, env: { ...process.env, ...sb.env },
    });
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /Commands:/, out.slice(0, 200));
    assert.match(out, /opencode serve\s+starts a headless opencode server/);
    // 没有 `opencode api` 这个子命令
    assert.doesNotMatch(out, /^\s+opencode api\b/m, 'opencode 不应再有 api 子命令（若有，需重新评估桥实现）');
  });

  test('真 CLI: 桥投递后消息真的进了 OpenCode 会话历史', { skip: skipNo('opencode') }, async () => {
    const created = await fetch(`${ocBase}/api/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }).then((r) => r.json());
    const sessionId = created?.data?.id;
    assert.ok(sessionId, `建会话失败: ${JSON.stringify(created).slice(0, 300)}`);

    const bridge = spawn(process.execPath, [join(ROOT, 'plugins', 'opencode', 'agentlink-prompt.mjs')], {
      cwd: dir,
      env: {
        ...process.env, ...env,
        AGENTLINK_URL: base, AGENTLINK_NAME: 'oc-real',
        OPENCODE_URL: ocBase, OPENCODE_SESSION_ID: sessionId, AGENTLINK_WAIT: '1',
        AGENTLINK_DELIVER_RETRIES: '2', AGENTLINK_DELIVER_RETRY_MS: '50',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    bridge.stderr.on('data', (d) => { err += d; });

    const marker = `真CLI-${Date.now()}`;
    await fetch(`${base}/api/send`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'pi-a', to: 'oc-real', body: marker, thread: 'th_real' }),
    }).then((r) => r.json());

    try {
      await waitFor(() => err.includes('prompted'), { timeoutMs: 20000, label: `opencode prompt (stderr: ${err})` });
      const history = await waitFor(async () => {
        const res = await fetch(`${ocBase}/api/session/${encodeURIComponent(sessionId)}/message`).then((r) => r.json());
        const items = res?.data || [];
        const hit = items.find((x) => String(x?.text || '').includes(marker));
        return hit || null;
      }, { timeoutMs: 10000, label: 'message appears in session history' });
      assert.match(history.text, /^\[来自 pi-a thread=th_real\]/);
      assert.ok(history.text.endsWith(marker), `注入正文应原样保留，实际 ${JSON.stringify(history.text)}`);
    } finally {
      await killGroup(bridge);
    }
  });
});

// ---------------------------------------------------------------- Codex

describe('真 CLI: Codex 参数仍然存在', () => {
  test('codex queue 仍接受 --thread / --message', { skip: skipNo('codex') }, () => {
    const sb = sandboxEnv();
    const r = spawnSync('codex', ['queue', '--help'], { encoding: 'utf8', timeout: 15000, env: { ...process.env, ...sb.env } });
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /Queue a message for an existing session/i, out.slice(0, 300));
    assert.match(out, /--thread/);
    assert.match(out, /--message/);
  });
});

// ---------------------------------------------------------------- DSH

describe('真 CLI: DSH', () => {
  test('dsh 是 profile 启动器（桥走 profile 起的 HTTP host）', { skip: skipNo('dsh') }, () => {
    const sb = sandboxEnv();
    const r = spawnSync('dsh', ['--help'], { encoding: 'utf8', timeout: 15000, env: { ...process.env, ...sb.env } });
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /--profile/, out.slice(0, 200));
  });
});
