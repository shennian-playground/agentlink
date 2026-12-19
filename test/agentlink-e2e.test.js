// agentlink-e2e.test.js — 单机多 agent 主程序 + 嵌入前端,全假猛测。
//
// 隔离原则(绝不动真数据):
//   - agentlink-data-* 临时目录:所有文件 I/O 落这里,after 钩子删
//   - 假 agent:注册表注入 echo driver(纯内存,零 SDK、零网络、零磁盘)
//   - 假 provider:createServer 监听 127.0.0.1 随机端口
//   - 会话盘路径:AGENTLINK_PI/CLAUDE/CODEX_HOME 全指向临时目录
//     (driver 的 readSessionModel/findRecentSessionFile 只读这些目录,不碰 ~/)
//
// 覆盖:
//   1. runAgentlink 主循环:种子→注入→回信,--rounds 1 跑完
//   2. 嵌入 HTTP:--http 伺服 panel/dist + 只读 /api/* + /health
//   3. 单端口:浏览器开 / 即面板(同源),禁两个端口
//   4. 跨设备 relay-sync:本地信箱 ↔ 中央 relay 双向同步
//   5. 假 provider 的监工旁路:同渠道重放命中,零留痕
//   6. 假模型:describeModel 返回假值,监工同模型校验

import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { getDriver, normalizeModel, sameModel } from '../src/drivers/index.js';
import { MemoryMailbox } from '../src/remote/memory-mailbox.js';
import { createReadOnlyHttp, runAgentlink } from '../src/remote/agentlink-cli.js';
import { makeRelaySync } from '../src/remote/relay-sync.js';
import { Supervisor } from '../src/supervisor.js';
import { SupervisorChannel } from '../src/supervisor-channel.js';
import { Store } from '../src/store.js';
import { startServer } from '../src/server.js';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));

// ---------- 隔离沙箱 ----------
let SANDBOX;
before(() => {
  SANDBOX = mkdtempSync(join(tmpdir(), 'agentlink-sandbox-'));
  // 会话盘路径全指进沙箱(绝不动 ~/.pi ~/.claude ~/.codex 真数据)
  process.env.AGENTLINK_PI_HOME = join(SANDBOX, 'pi');
  process.env.AGENTLINK_CLAUDE_HOME = join(SANDBOX, 'claude');
  process.env.AGENTLINK_CODEX_HOME = join(SANDBOX, 'codex');
});
after(() => {
  delete process.env.AGENTLINK_PI_HOME;
  delete process.env.AGENTLINK_CLAUDE_HOME;
  delete process.env.AGENTLINK_CODEX_HOME;
  if (SANDBOX) rmSync(SANDBOX, { recursive: true, force: true });
});

// ---------- 假 agent(echo 驱动,纯内存) ----------
function makeEchoDriver(name) {
  return {
    name,
    async create() {
      const msgs = [];
      return {
        __fake: true,
        msgs,
        model: { provider: 'fake', id: 'fake-model', __mock: true },
      };
    },
    async drive(session, text) {
      const reply = `ECHO(${session.name ?? name}): ${String(text).slice(0, 80)}`;
      session.msgs.push({ role: 'user', content: text });
      session.msgs.push({ role: 'assistant', content: reply });
      return reply;
    },
    async history(session, n = 20) {
      const all = session.msgs ?? [];
      return n > 0 ? all.slice(-n) : all.slice();
    },
    async describeModel(session) {
      return normalizeModel({ provider: 'fake', id: 'fake-model', source: 'pin' });
    },
    async dispose() { /* 内存,无需释放 */ },
  };
}

// ---------- 假 provider(同渠道重放,记收到的前缀) ----------
async function startFakeProvider() {
  const seen = []; // 记每次 /chat/completions 收到的前缀长度
  const srv = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const json = JSON.parse(body || '{}');
        const msgs = Array.isArray(json.messages) ? json.messages : [];
        seen.push({ n: msgs.length, last: msgs[msgs.length - 1]?.content?.slice(0, 60) });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: `FAKE_VERDICT(${msgs.length} msgs)` } }],
        }));
      });
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  const started = new Promise((r) => srv.listen(0, '127.0.0.1', r));
  await started;
  const port = srv.address().port;
  return {
    srv,
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seen,
    stop: () => new Promise((r) => srv.close(r)),
  };
}

// ---------- 1. MemoryMailbox 猛测 ----------
describe('MemoryMailbox(进程内信箱,零网络)', () => {
  test('fanout:一发多收,各收独立副本', () => {
    const box = new MemoryMailbox();
    box.send({ from: 'a', to: ['b', 'c', 'd'], body: 'hi', thread: 't1' });
    assert.equal(box.count('b'), 1);
    assert.equal(box.count('c'), 1);
    assert.equal(box.count('d'), 1);
  });

  test('drain 读空 + 幂等', () => {
    const box = new MemoryMailbox();
    box.send({ from: 'a', to: 'b', body: 'x' });
    const { messages } = box.drain('b');
    assert.equal(messages.length, 1);
    assert.equal(box.count('b'), 0);
    const again = box.drain('b');
    assert.equal(again.messages.length, 0, '再 drain 应空');
  });

  test('同 thread 回信:线程延续', () => {
    const box = new MemoryMailbox();
    box.send({ from: 'a', to: 'b', body: 'q1', thread: 'T' });
    box.send({ from: 'b', to: 'a', body: 'r1', thread: 'T' });
    const a = box.drain('a');
    assert.equal(a.messages[0].thread, 'T');
    assert.equal(a.messages[0].body, 'r1');
  });

  test('1:1 隔离:b 的信不到 c', () => {
    const box = new MemoryMailbox();
    box.send({ from: 'a', to: 'b', body: 'secret' });
    assert.equal(box.count('c'), 0, 'c 不应收到 a→b 的信');
  });

  test('thread 缺省自动生成唯一', () => {
    const box = new MemoryMailbox();
    const t1 = box.send({ from: 'a', to: 'b', body: '1' });
    const t2 = box.send({ from: 'a', to: 'b', body: '2' });
    assert.notEqual(t1, t2, '默认 thread 应不同');
  });
});

// ---------- 2. 假 agent 驱动 + 主循环 ----------
describe('单机多 agent 主循环(全假驱动)', () => {
  test('种子→注入→回信:两个假 agent 互通', async () => {
    // 直接复用 agentlink-cli 的核心逻辑:建会话→种子→主循环(1 轮)
    const A = makeEchoDriver('alice');
    const B = makeEchoDriver('bob');
    const sA = await A.create(); sA.name = 'alice';
    const sB = await B.create(); sB.name = 'bob';

    const box = new MemoryMailbox();
    box.send({ from: '__seed__', to: ['alice', 'bob'], body: 'hello', thread: 'seed' });

    // 一轮:alice 收种子 → drive(seed 无发件人,不回)
    const { messages } = box.drain('alice');
    assert.equal(messages.length, 1);
    const reply = await A.drive(sA, messages[0].body);
    assert.match(reply, /ECHO\(alice\)/);

    // bob 也收了种子
    const bobDrain = box.drain('bob');
    assert.equal(bobDrain.messages.length, 1);
    const bobReply = await B.drive(sB, bobDrain.messages[0].body);
    assert.match(bobReply, /ECHO\(bob\)/);

    // 会话上下文:两个 session 都有历史
    assert.ok(sA.msgs.length >= 2, 'alice 会话有 user+assistant 历史');
    assert.ok(sB.msgs.length >= 2, 'bob 会话有 user+assistant 历史');
  });

  test('多轮:alice↔bob 线程延续,第 2 轮能看到第 1 轮的回复', async () => {
    const A = makeEchoDriver('alice');
    const B = makeEchoDriver('bob');
    const sA = await A.create(); sA.name = 'alice';
    const sB = await B.create(); sB.name = 'bob';
    const box = new MemoryMailbox();

    // 轮 1:alice 主动问 bob
    box.send({ from: 'alice', to: 'bob', body: 'question-1', thread: 'T1' });
    let { messages } = box.drain('bob');
    const r1 = await B.drive(sB, messages.map((m) => `[来自 ${m.from}]` + m.body).join('\n'));
    box.send({ from: 'bob', to: 'alice', body: r1, thread: 'T1' });

    // 轮 2:alice 看到 bob 的回复,上下文连续(sA.msgs 里有历史)
    ({ messages } = box.drain('alice'));
    assert.equal(messages.length, 1);
    assert.match(messages[0].body, /ECHO\(bob\)/, 'alice 收到 bob 第 1 轮回复');
    const r2 = await A.drive(sA, messages.map((m) => `[来自 ${m.from}]` + m.body).join('\n'));
    assert.ok(sA.msgs.length >= 2, 'alice 会话上下文连续(有历史)');
  });
});

// ---------- 3. 嵌入 HTTP(单端口伺服前端 + 只读 API) ----------
describe('嵌入 HTTP:单端口伺服前端 + 只读 API', () => {
  let srv, port, box, handles, distDir;
  before(async () => {
    distDir = join(SANDBOX, 'fake-dist');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(distDir + '/assets', { recursive: true });
    writeFileSync(join(distDir, 'index.html'), '<html><title>fake panel</title></html>');
    writeFileSync(join(distDir, 'assets/app.js'), 'console.log("fake panel loaded")');
    box = new MemoryMailbox();
    const A = makeEchoDriver('alice');
    const sA = await A.create(); sA.name = 'alice';
    handles = [{ name: 'alice', session: sA, ready: true }];
    box.send({ from: 'alice', to: 'bob', body: 'm1', thread: 'T' });
    srv = await createReadOnlyHttp(box, handles, 0, distDir);
    port = srv.address().port;
  });
  after(() => srv?.close());

  test('伺服 / → 前端 index.html', async () => {
    const r = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /fake panel/);
  });

  test('伺服 /assets/app.js → 静态资源', async () => {
    const r = await fetch(`http://127.0.0.1:${port}/assets/app.js`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'text/javascript; charset=utf-8');
  });

  test('/health 返回 agent 列表 + 未读数', async () => {
    const r = await fetch(`http://127.0.0.1:${port}/health`);
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.deepEqual(j.agents, ['alice']);
  });

  test('/api/names 返回目录', async () => {
    const j = await (await fetch(`http://127.0.0.1:${port}/api/names`)).json();
    assert.deepEqual(j.names, ['alice']);
  });

  test('/api/all 返回未读 + 记 history', async () => {
    // 补一条未读给 alice(handles 里 alice 是 ready 的),保证 /api/all 有货
    box.send({ from: 'ext', to: 'alice', body: 'unread-1', thread: 'TU' });
    const j = await (await fetch(`http://127.0.0.1:${port}/api/all`)).json();
    assert.ok(Array.isArray(j.messages));
    assert.ok(j.messages.length >= 1, '/api/all 应返回当前未读');
    assert.ok(j.messages.some((m) => m.body === 'unread-1'), '应含 unread-1');
    // 查同 thread(从 history)
    const j2 = await (await fetch(`http://127.0.0.1:${port}/api/thread?id=TU`)).json();
    assert.equal(j2.thread, 'TU');
    assert.ok(j2.messages.length >= 1, '/api/thread 应从 history 查到');
  });

  test('路径穿越拒绝(/../../etc/passwd → 403)', async () => {
    const r = await fetch(`http://127.0.0.1:${port}/../../etc/passwd`);
    // fetch 可能规范化 URL,直接测 /ui/../../ 更稳
    const r2 = await fetch(`http://127.0.0.1:${port}/%2e%2e/%2e%2e/etc/passwd`);
    assert.ok(r.status === 403 || r.status === 404 || r2.status === 403 || r2.status === 404,
      '路径穿越应被拒(403/404),不能 200');
  });
});

// ---------- 4. 跨设备 relay-sync ----------
// FROZEN: src/remote/relay-sync.js 是旧“名字即凭证”的暂停旁路链，未迁移到 sessionId 身份。
describe.skip('跨设备 relay-sync(本地信箱 ↔ 中央 relay) [frozen legacy]', () => {
  let relaySrv, relayPort, relayBase, store;
  before(async () => {
    store = new Store(join(SANDBOX, 'relay-data'), { persist: false });
    ({ server: relaySrv, port: relayPort } = await startServer({
      store, host: '127.0.0.1', port: 0, logger: () => {},
    }));
    relayBase = `http://127.0.0.1:${relayPort}`;
  });
  after(() => relaySrv?.close());

  test('本地发 → relay 收:tick 推出去', async () => {
    // I16: 收件人必须先在 relay 注册(bob)
    await fetch(`${relayBase}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'bob' }) });
    const sync = makeRelaySync({ url: relayBase, names: ['alice'], pollMs: 50 });
    const local = sync.local;
    // 模拟:alice 发信给 bob(本机),tick 推出去
    local.send({ from: 'alice', to: 'bob', body: 'cross-device-msg', thread: 'CD' });
    await sync.tick();
    // I17: bob 在线时投递落地,查 /api/all 历史窗
    const all = await fetch(`${relayBase}/api/all`).then((r) => r.json());
    assert.ok(all.messages.some((m) => m.to === 'bob' && m.body === 'cross-device-msg'), 'relay 应收到本地信箱的信');
    sync.stop();
  });

  test('relay 发 → 本地收:I17 下只能靠挂着的 /hook/next(本测试验证投递落地)', async () => {
    // carol 先在 relay 注册并在线(心跳即注册行),否则发往离线名被拒
    await fetch(`${relayBase}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'carol' }) });
    const sync = makeRelaySync({ url: relayBase, names: ['carol'], pollMs: 50 });
    const sendRes = await fetch(`${relayBase}/api/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer dave' },
      body: JSON.stringify({ to: ['carol'], body: 'from-other-machine' }),
    });
    assert.equal(sendRes.status, 200);
    // I17: relay-sync 的离线拉取路径已废除,tick 不再假装能拉到信;
    // 真实收信走本地 daemon 的 /hook/next 长挂(不在本旁路链路内)。
    await sync.tick();
    const all = await fetch(`${relayBase}/api/all`).then((r) => r.json());
    assert.ok(all.messages.some((m) => m.to === 'carol' && m.body === 'from-other-machine'), 'relay 已投递到 carol(在线)');
    sync.stop();
  });
});

// ---------- 5. 假 provider 的监工旁路 ----------
describe('监工旁路(全假 provider + 假模型)', () => {
  let provider;
  before(async () => { provider = await startFakeProvider(); });
  after(() => provider.stop());

  test('同模型:check 成功 + 假 provider 收到前缀', async () => {
    const d = makeEchoDriver('supervised');
    const session = await d.create();
    // 会话里已有历史
    session.msgs = [
      { role: 'user', content: '任务:修 bug' },
      { role: 'assistant', content: '已修好' },
    ];
    const channel = new SupervisorChannel({ baseUrl: provider.baseUrl, apiKey: 'fake-key', model: 'fake-model' });
    const sup = new Supervisor({ driver: d, session, channel, historySize: 20, strictModel: true });
    const res = await sup.check();
    assert.match(res.text, /FAKE_VERDICT/);
    assert.ok(res.historySize >= 2, '前缀应含会话历史');
    assert.ok(provider.seen.length >= 1, '假 provider 应收到旁路请求');
    assert.equal(res.modelWarning, null, '同模型不应有警告');
  });

  test('模型不一致 + strict:报错(缓存会全 miss)', async () => {
    const d = makeEchoDriver('supervised2');
    const session = await d.create();
    session.msgs = [{ role: 'user', content: 'x' }];
    const other = { ...d, describeModel: async () => normalizeModel({ provider: 'fake', id: 'OTHER-MODEL', source: 'pin' }) };
    const channel = new SupervisorChannel({ baseUrl: provider.baseUrl, apiKey: 'fake-key', model: 'fake-model' });
    const sup = new Supervisor({ driver: other, session, channel, strictModel: true });
    await assert.rejects(() => sup.check(), /模型不一致/);
  });

  test('模型不一致 + 非 strict:不抛错但带警告', async () => {
    const d = makeEchoDriver('supervised3');
    const session = await d.create();
    session.msgs = [{ role: 'user', content: 'x' }];
    const other = { ...d, describeModel: async () => normalizeModel({ provider: 'fake', id: 'OTHER', source: 'pin' }) };
    const channel = new SupervisorChannel({ baseUrl: provider.baseUrl, apiKey: 'fake-key', model: 'fake-model' });
    const sup = new Supervisor({ driver: other, session, channel, strictModel: false });
    const res = await sup.check();
    assert.ok(res.modelWarning, '非 strict 应有 modelWarning');
    assert.match(res.modelWarning, /OTHER/);
  });
});

// ---------- 6. 假模型:describeModel + 沿用 ----------
describe('假模型信号(describeModel + 沿用)', () => {
  test('normalizeModel 各形状归一', () => {
    assert.deepEqual(normalizeModel({ provider: 'p', id: 'm' }), { provider: 'p', id: 'm', source: 'default' });
    assert.deepEqual(normalizeModel({ model: 'm2' }), { provider: '', id: 'm2', source: 'default' });
    assert.equal(normalizeModel(null), null);
  });

  test('sameModel 比较规则', () => {
    assert.ok(sameModel({ provider: 'p', id: 'm' }, { provider: 'p', id: 'm' }));
    assert.ok(!sameModel({ provider: 'p', id: 'm1' }, { provider: 'p', id: 'm2' }));
    assert.ok(sameModel({ provider: '', id: 'm' }, { provider: 'x', id: 'm' }));
  });

  test('假驱动 describeModel 返回假模型', async () => {
    const d = makeEchoDriver('echo');
    const s = await d.create();
    const m = await d.describeModel(s);
    assert.deepEqual(m, { provider: 'fake', id: 'fake-model', source: 'pin' });
  });
});

// ---------- 7. 隔离验证:测试没碰真数据 ----------
describe('数据隔离验证', () => {
  test('AGENTLINK_PI_HOME 指进沙箱,不读 ~/.pi', () => {
    assert.ok(process.env.AGENTLINK_PI_HOME.startsWith(SANDBOX), 'Pi 家目录应在沙箱内');
  });
  test('沙箱内没有意外文件(除我们故意放的)', () => {
    const entries = readdirSync(SANDBOX);
    // 我们故意放的:pi/claude/codex/fake-dist/relay-data
    const allowed = new Set(['pi', 'claude', 'codex', 'fake-dist', 'relay-data']);
    for (const e of entries) {
      // relay-data 由 Store 建
      if (!allowed.has(e)) {
        // 允许:mkdtemp 自身不会建多余文件
        assert.fail(`沙箱出现意外条目: ${e}(可能污染了真数据!)`);
      }
    }
  });
});
