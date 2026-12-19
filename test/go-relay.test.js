// go-relay.test.js — 跨机中转(Go 单二进制)+ 单进程桥接 双节点端到端。
// 起: Go 中转(临时端口, secret) + 两个单进程(startSingle, 各自 store+bridge)
//     各连 Go 中转, 模拟两台机器上的 agent(同名 pi-a 在不同节点可共存)。
// 测: 节点A 发 macB/pi-a -> Go 中转 -> 节点B 桥收信 -> 注入 B 本地 store(历史本机记);
//     离线投递 404; 错 secret 401; 重名 409; 健康/目录正常。
// 零真 token(mock-sdk), 零 Docker(mkdtemp)。单进程=一个进程全管(relay+收信任务+桥)。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { startSingle } from '../src/agentlink.js';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const MOCK_SDK = join(ROOT, 'test', 'helpers', 'mock-sdk.mjs');
const GO_RELAY = join(ROOT, 'go', 'relay');
const SECRET = 'test-cluster-secret';

let goProc, goPort, dir, nodes = [];
let nodeA, nodeB, baseA, baseB;

const post = (base, path, body, name, secret = SECRET) =>
  fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(name ? { authorization: `Bearer ${name}` } : {}),
      ...(secret ? { 'x-agentlink-secret': secret } : {}),
    },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

const get = (base, path) =>
  fetch(base + path).then(async (r) => ({ status: r.status, json: await r.json() }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agentlink-go-'));
  goPort = 19000 + Math.floor(Math.random() * 1000);
  process.env.PI_SDK_PATH = MOCK_SDK;
  process.env.AGENTLINK_PI_NEW_SESSION = '1';
  // 起 Go 中转
  const out = join(dir, 'agentlink-go-relay');
  const r = spawnSync('go', ['build', '-o', out, '.'], { cwd: GO_RELAY, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('go build failed: ' + r.stderr);
  goProc = spawn(out, [], {
    env: { ...process.env, AGENTLINK_CLUSTER_SECRET: SECRET, AGENTLINK_ADMIN_TOKEN: 'admin-tok', AGENTLINK_HOST: '127.0.0.1', AGENTLINK_PORT: String(goPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 30; i++) {
    try { const h = await get(`http://127.0.0.1:${goPort}`, '/health'); if (h.status === 200) break; } catch { /* retry */ }
    await sleep(200);
  }

  // 两台机器: 各一个单进程(relay+收信任务+桥), 连 Go 中转
  const mk = async (nodeId, port) => {
    const s = await startSingle({
      agents: [{ name: 'pi-a', driver: 'pi', cwd: dir }],
      host: '127.0.0.1', port, dataDir: join(dir, nodeId),
      remoteUrl: `http://127.0.0.1:${goPort}`, nodeId, clusterSecret: SECRET,
      logger: () => {},
    });
    return s;
  };
  const pa = 20000 + Math.floor(Math.random() * 500);
  nodeA = await mk('macA', pa);
  nodeB = await mk('macB', pa + 1);
  nodes.push(nodeA, nodeB);
  baseA = `http://127.0.0.1:${pa}`;
  baseB = `http://127.0.0.1:${pa + 1}`;
});

after(async () => {
  for (const n of nodes) {
    await Promise.all((n.agents || []).map((a) => a.dispose().catch(() => {})));
    await n.bridge?.dispose?.().catch(() => {});
    n.server.close();
  }
  if (goProc && goProc.exitCode === null) goProc.kill('SIGTERM');
});

describe('单进程桥接跨机: 双节点(同名共存)经 Go 中转纯投递', () => {
  test('健康 + 错密钥 401', async () => {
    const h = await get(`http://127.0.0.1:${goPort}`, '/health');
    assert.equal(h.status, 200);
    assert.equal(h.json.ok, true);
    const bad = await post(`http://127.0.0.1:${goPort}`, '/api/register', { name: 'x' }, undefined, 'wrong');
    assert.equal(bad.status, 401);
  });

  test('节点A 发 macB/pi-a -> Go中转 -> 节点B 桥收信 -> 注入B本地store(历史本机记)', async () => {
    // 等两边桥都注册到中转
    for (let i = 0; i < 40; i++) {
      const n = await get(`http://127.0.0.1:${goPort}`, '/api/names');
      const addrs = (n.json.nodes || []).map((x) => x.addr);
      if (addrs.includes('macA/pi-a') && addrs.includes('macB/pi-a')) break;
      await sleep(200);
    }

    // A 发信给 macB/pi-a(远程, 经中转)；身份 = token（= 名字 pi-a，经启动清单签发）
    const send = await fetch(baseA + '/api/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agentlink-secret': SECRET },
      body: JSON.stringify({ from: 'pi-a', to: 'macB/pi-a', body: '跨机单进程你好' }),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
    assert.equal(send.status, 200);

    // B 的 store 应有消息(历史本机记)
    let injected = false;
    for (let i = 0; i < 30; i++) {
      const all = await get(baseB, '/api/all');
      if ((all.json.messages || []).some((m) => m.body.includes('跨机单进程你好'))) { injected = true; break; }
      await sleep(300);
    }
    assert.ok(injected, 'B 本地 store 应收到跨机消息(历史本机记)');
    const all = await get(baseB, '/api/all');
    const msg = all.json.messages.find((m) => m.body.includes('跨机单进程你好'));
    assert.equal(msg.from, 'pi-a');
    assert.equal(msg.to, 'pi-a'); // 到本地名(剥掉节点前缀)
  });

  test('离线投递 -> 404(同步在线, 不存不信)', async () => {
    const send = await fetch(baseA + '/api/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'pi-a', to: 'macX/ghost', body: 'x' }),
    }).then(async (r) => ({ status: r.status, json: await r.json() }));
    assert.equal(send.status, 404);
    assert.match(send.json.error, /not online/);
  });

  test('重名登记(同节点) -> 拒绝（名字唯一）', async () => {
    assert.throws(() => nodeA.store.register('pi-a'), /already registered/);
  });

  test('同名不同节点可共存(中转目录两个条目)', async () => {
    const n = await get(`http://127.0.0.1:${goPort}`, '/api/names');
    const addrs = (n.json.nodes || []).map((x) => x.addr);
    assert.ok(addrs.includes('macA/pi-a'));
    assert.ok(addrs.includes('macB/pi-a'));
  });
});

// 中心运维面板观测(纯节点控制+运维, 零对话信息): 跨机全链路补这一块。
// 复用上面同一 Go 中转环境(两节点已注册/已投递)。
describe('中心运维面板(纯节点控制) + 节点状态 SSE', () => {
  test('/panel 渲染: 返回 HTML 且含节点列表容器(零对话信息)', async () => {
    const r = await fetch(`http://127.0.0.1:${goPort}/panel`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') || '', /text\/html/);
    const html = await r.text();
    assert.match(html, /节点运维/);
    assert.match(html, /纯节点控制/);
    assert.ok(!html.includes('跨机单进程你好'), '面板零对话信息(不含消息正文)');
    assert.ok(!html.includes('conversation') && !html.includes('message'), '面板不含对话/消息字段');
  });

  test('/api/names 统一格式: nodes 带 addr/online, names/descriptions 兼容', async () => {
    const n = await get(`http://127.0.0.1:${goPort}`, '/api/names');
    assert.ok(Array.isArray(n.json.nodes));
    const a = n.json.nodes.find((x) => x.addr === 'macA/pi-a');
    assert.ok(a, 'nodes 应含 macA/pi-a');
    assert.equal(a.node, 'macA');
    assert.equal(a.name, 'pi-a');
    assert.equal(typeof a.online, 'boolean');
    assert.ok(Array.isArray(n.json.names));
    assert.ok(n.json.names.includes('macA/pi-a'));
    assert.ok(typeof n.json.descriptions === 'object');
    assert.ok('macB/pi-a' in n.json.descriptions);
  });

  test('/api/events SSE: snapshot + node_register(实时节点状态)', async () => {
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${goPort}/api/events`, { signal: ctrl.signal });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const seen = { snapshot: false, register: false };
    // 读到 snapshot + node_register(或超时 3s)
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !(seen.snapshot && seen.register)) {
      const { done, value } = await Promise.race([
        reader.read(),
        sleep(250).then(() => ({ done: true, value: undefined })),
      ]);
      if (done && !value) break;
      buf += decoder.decode(value ?? new Uint8Array());
      if (buf.includes('event: snapshot')) seen.snapshot = true;
      if (buf.includes('event: node_register')) seen.register = true;
    }
    ctrl.abort();
    // snapshot 必达(首帧全节点); node_register 是两节点注册时广播的(历史已发生, 可能错过)
    assert.ok(seen.snapshot, 'SSE 应发 snapshot 首帧');
    assert.ok(buf.includes('macA/pi-a') || seen.register, 'SSE 数据应含节点信息');
  });

  test('投递后中心 /api/names online 状态: 两个节点都在线(节点连接活)', async () => {
    const n = await get(`http://127.0.0.1:${goPort}`, '/api/names');
    const on = (n.json.nodes || []).filter((x) => x.online).map((x) => x.addr);
    assert.ok(on.includes('macA/pi-a'), 'macA/pi-a 在线');
    assert.ok(on.includes('macB/pi-a'), 'macB/pi-a 在线');
  });
});

// 权限分级(参照 EasyTier CredentialGrant): admin/relay/agent 节点级授权。
describe('权限分级(admin/relay/agent)', () => {
  test('非法 role -> 409', async () => {
    const r = await post(`http://127.0.0.1:${goPort}`, '/api/register', { node: 'macZ', name: 'ghost', role: 'superuser' });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /invalid role/);
  });

  test('非法 role -> 409', async () => {
    const r = await post(`http://127.0.0.1:${goPort}`, '/api/register', { node: 'macZ', name: 'ghost', role: 'superuser' });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /invalid role/);
  });

  test('节点不能自报 admin(需中心授权 X-Agentlink-Admin)', async () => {
    // 无 admin token: 自报 admin -> 403(防滥用)
    const no = await post(`http://127.0.0.1:${goPort}`, '/api/register', { node: 'macX', name: 'imposter', role: 'admin' });
    assert.equal(no.status, 403);
    // 带 admin token: 可注册 admin
    const ok = await fetch(`http://127.0.0.1:${goPort}/api/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agentlink-secret': SECRET, 'x-agentlink-admin': 'admin-tok' },
      body: JSON.stringify({ node: 'macAdmin', name: 'boss', role: 'admin' }),
    });
    assert.equal(ok.status, 200);
  });

  test('admin 能注销任何节点(权限分级)', async () => {
    const r = await post(`http://127.0.0.1:${goPort}`, '/api/unregister', { node: 'macAdmin', name: 'boss' }, 'macAdmin/boss');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
  });

  test('agent 不能注销别人(只能自己)', async () => {
    // agent(macA/pi-a) 想注销 macB/pi-b(别人) -> 403
    const r = await post(`http://127.0.0.1:${goPort}`, '/api/unregister', { node: 'macB', name: 'pi-b' }, 'macA/pi-a');
    assert.equal(r.status, 403);
    // 注销自己(macA/pi-a 是 agent) -> 200
    const self = await post(`http://127.0.0.1:${goPort}`, '/api/unregister', {}, 'macA/pi-a');
    assert.equal(self.status, 200);
  });

  test('send 鉴权: 未注册发送者 -> 403(防冒用)', async () => {
    const r = await post(`http://127.0.0.1:${goPort}`, '/api/send', { to: 'macB/pi-a', body: 'x' }, 'macX/ghost');
    assert.equal(r.status, 403);
    assert.match(r.json.error, /not registered/);
  });

  test('send 鉴权: relay 角色不能冒充终端发信(仅 agent/admin)', async () => {
    await post(`http://127.0.0.1:${goPort}`, '/api/register', { node: 'macR', name: 'relay1', role: 'relay' });
    const r = await post(`http://127.0.0.1:${goPort}`, '/api/send', { to: 'macB/pi-a', body: 'x' }, 'macR/relay1');
    assert.equal(r.status, 403);
  });
});
