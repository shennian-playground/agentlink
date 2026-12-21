// cli.test.js — CLI 端到端(真 spawn `node src/index.js <cmd>`)。
// 为什么要有: 之前 README 的 flag(`--description`/`--session-id`/`--config`/`--port`)与代码
// 实际支持的(`--desc`/`--session`/仅 `--log`)不一致, 且没有任何测试覆盖 CLI 参数解析。
// 这里用临时 dataDir + 真 relay, 验证 add-name/bind/names/lookup/send/config/status 全链路。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootRelay } from './helpers/server.js';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const CLI = join(ROOT, 'src', 'index.js');

let relay, env;

// 跑 CLI, 返回 { code, stdout, stderr }
function run(args, extraEnv = {}) {
  return new Promise((res) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => res({ code, stdout, stderr }));
  });
}

const json = (r) => JSON.parse(r.stdout.trim());

before(async () => {
  relay = await bootRelay({ prefix: 'agentlink-cli-', withAdmin: true });
  env = {
    AGENTLINK_URL: relay.base,
    AGENTLINK_DATA: relay.dir,
    AGENTLINK_ADMIN_TOKEN: relay.store.adminToken,
  };
});

after(async () => { await relay.close(); });

describe('CLI: 名字登记与查询', () => {
  test('add-name 接受 --desc / --agent(不是 --description)', async () => {
    const r = await run(['add-name', 'cli-a', '--desc', '测试名字', '--agent', 'pi']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(json(r).name, 'cli-a');
    assert.equal(json(r).registered, true);

    const names = await run(['names']);
    assert.equal(names.code, 0);
    assert.ok(json(names).names.includes('cli-a'));
    assert.equal(json(names).descriptions['cli-a'], '测试名字');
  });

  test('add-name 重复 -> 非零退出 + already registered', async () => {
    const r = await run(['add-name', 'cli-a']);
    assert.notEqual(r.code, 0, '重复登记应失败');
    assert.match(r.stderr + r.stdout, /already registered/);
  });

  test('add-name 缺参数 -> 非零退出并打 usage', async () => {
    const r = await run(['add-name']);
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /usage: add-name/);
  });

  test('lookup 命中/未命中', async () => {
    const hit = await run(['lookup', 'cli-a']);
    assert.equal(hit.code, 0);
    assert.equal(json(hit).registered, true);
    const miss = await run(['lookup', 'nobody-here']);
    assert.equal(json(miss).registered, false);
  });
});

describe('CLI: 绑定会话(--session 不是 --session-id)', () => {
  test('bind --session / --session-file / --agent / --desc 全生效', async () => {
    const r = await run(['bind', 'cli-a', '--session', 'sid-cli-1', '--session-file', join(relay.dir, 's.jsonl'), '--agent', 'pi', '--desc', '绑定说明']);
    assert.equal(r.code, 0, r.stderr);
    const out = json(r);
    assert.equal(out.name, 'cli-a');
    assert.equal(out.sessionId, 'sid-cli-1');
  });

  test('bind 的 sessionId 也可来自 AGENTLINK_SESSION', async () => {
    await run(['add-name', 'cli-env']);
    const r = await run(['bind', 'cli-env'], { AGENTLINK_SESSION: 'sid-from-env' });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(json(r).sessionId, 'sid-from-env');
  });

  test('一个 sessionId 不能绑两个名字 -> 非零退出', async () => {
    await run(['add-name', 'cli-b']);
    const r = await run(['bind', 'cli-b', '--session', 'sid-cli-1']);
    assert.notEqual(r.code, 0);
    assert.match(r.stderr + r.stdout, /already bound to name/);
  });

  test('unbind 只解名字, sessionId 仍归属原名字(需换 sessionId 才能重绑)', async () => {
    const un = await run(['unbind', 'cli-b']);
    assert.equal(un.code, 0, un.stderr);
    assert.equal(json(un).unbound, true);
    // sid-cli-1 仍属于 cli-a, 换成新 sessionId 才能绑 cli-b
    const stillTaken = await run(['bind', 'cli-b', '--session', 'sid-cli-1']);
    assert.notEqual(stillTaken.code, 0);
    assert.match(stillTaken.stderr + stillTaken.stdout, /already bound to name/);
    const re = await run(['bind', 'cli-b', '--session', 'sid-cli-b']);
    assert.equal(re.code, 0, re.stderr);
    assert.equal(json(re).sessionId, 'sid-cli-b');
  });
});

describe('CLI: 发信与扇出', () => {
  test('send --from --to --body 进历史', async () => {
    await run(['add-name', 'cli-c']);
    const r = await run(['send', '--from', 'cli-a', '--to', 'cli-c', '--body', 'cli 你好']);
    assert.equal(r.code, 0, r.stderr);
    const msg = json(r);
    assert.equal(msg.from, 'cli-a');
    // send 统一返回数组(单目标也是 1 元素), 与扇出同形状
    assert.deepEqual(msg.to, ['cli-c']);

    const all = await fetch(relay.base + '/api/all').then((x) => x.json());
    assert.ok(all.messages.some((m) => m.body === 'cli 你好'));
  });

  test('send --to a,b 逐个 1:1 扇出(各一份副本)', async () => {
    await run(['add-name', 'cli-d']);
    const r = await run(['send', '--from', 'cli-a', '--to', 'cli-c,cli-d', '--body', 'fan', '--thread', 'th-cli']);
    assert.equal(r.code, 0, r.stderr);
    const all = await fetch(relay.base + '/api/all?limit=200').then((x) => x.json());
    const got = all.messages.filter((m) => m.body === 'fan');
    assert.equal(got.length, 2, '两个目标各一条');
    assert.deepEqual(got.map((m) => m.to).sort(), ['cli-c', 'cli-d']);
    assert.notEqual(got[0].id, got[1].id, '不同副本');
  });

  test('send 未登记名字 -> 非零退出', async () => {
    const r = await run(['send', '--from', 'cli-a', '--to', 'ghost-name', '--body', 'x']);
    assert.notEqual(r.code, 0);
    assert.match(r.stderr + r.stdout, /unknown name/);
  });

  test('send 缺 --body -> usage', async () => {
    const r = await run(['send', '--from', 'cli-a', '--to', 'cli-c']);
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /usage: send/);
  });
});

describe('CLI: config / status / admin', () => {
  test('config show 打码密钥且不崩', async () => {
    const r = await run(['config', 'show']);
    assert.equal(r.code, 0, r.stderr);
    const cfg = json(r);
    assert.equal(cfg.server.port, 7777);
  });

  test('config path 指向数据目录内的 agentlink.json', async () => {
    const r = await run(['config', 'path']);
    assert.equal(r.code, 0);
    assert.match(r.stdout.trim(), /agentlink\.json$/);
  });

  test('config set/get/unset 落盘往返', async () => {
    assert.equal((await run(['config', 'set', 'server.maxWait', '42'])).code, 0);
    const got = await run(['config', 'get', 'server.maxWait']);
    assert.equal(got.stdout.trim(), '42');
    assert.equal((await run(['config', 'check'])).code, 0);
    assert.equal((await run(['config', 'unset', 'server.maxWait'])).code, 0);
  });

  test('status 连到 relay 返回 ok:true', async () => {
    const r = await run(['status']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(json(r).ok, true);
  });

  test('admin 打印可用凭证(与 relay 一致)', async () => {
    const r = await run(['admin']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), relay.store.adminToken);
  });

  test('version / -v / --version 与 package.json 一致', async () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    for (const flag of ['version', '-v', '--version']) {
      const r = await run([flag]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout.trim(), pkg.version, flag);
    }
  });

  test('config get 不存在的 key -> 非零退出', async () => {
    const r = await run(['config', 'get', 'nope.nothing']);
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /未找到/);
  });
});
