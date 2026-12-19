// single-process.test.js — 单进程全管(用户设计 2026-12-17)。
// 一个进程 = relay + 每 agent 一个收信任务(进程内直接订阅 store, 零 HTTP 轮询)。
// 起: startSingle({agents:[pi-a,pi-b]}) + mock-sdk(零真 token, PI_SDK_PATH)。
// 测: 两 agent 注册; 外部发信 pi-b->pi-a -> 收信任务注入(mock 日志);
//     历史本进程记(/api/all 有消息); 离线投递 404; 重名 409。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSingle } from '../src/agentlink.js';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const MOCK_SDK = join(ROOT, 'test', 'helpers', 'mock-sdk.mjs');

let dir, base, server, store, logA;

// 身份 = 名字；send 显式带 from:<名字>
const postAs = (path, body) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agentlink-single-'));
  logA = join(dir, 'a.jsonl');
  process.env.PI_SDK_PATH = MOCK_SDK;
  process.env.AGENTLINK_PI_NEW_SESSION = '1';
  process.env.MOCK_SESSION_LOG = logA;
  const port = 18000 + Math.floor(Math.random() * 1000);
  const r = await startSingle({
    agents: [
      { name: 'pi-a', driver: 'pi', cwd: dir },
      { name: 'pi-b', driver: 'pi', cwd: dir },
    ],
    host: '127.0.0.1', port, dataDir: dir, logger: () => {},
  });
  server = r.server; store = r.store;
  base = `http://127.0.0.1:${port}`;
});

after(() => { if (server) server.close(); });

describe('单进程全管: relay + agent 收信任务(进程内, 零 HTTP)', () => {
  test('两个 agent 注册进同一进程目录', () => {
    assert.ok(store.registered.has('pi-a'));
    assert.ok(store.registered.has('pi-b'));
  });

  test('外部发信 pi-b->pi-a -> 收信任务注入(mock 日志)', async () => {
    const send = await postAs('/api/send', { from: 'pi-b', to: 'pi-a', body: '单进程你好' });
    assert.equal(send.status, 200);
    // 等 mock 会话被注入
    for (let i = 0; i < 30; i++) {
      if (existsSync(logA) && readFileSync(logA, 'utf8').includes('单进程你好')) break;
      await sleep(200);
    }
    assert.ok(existsSync(logA), 'pi-a 会话应被注入');
    assert.match(readFileSync(logA, 'utf8'), /单进程你好/, '注入内容应为来信');
  });

  test('历史本进程记(/api/all 有消息)', async () => {
    const all = await (await fetch(base + '/api/all')).json();
    assert.ok(all.messages.length >= 1, '历史窗应有消息');
    assert.equal(all.messages[0].from, 'pi-b');
    assert.equal(all.messages[0].to, 'pi-a');
  });

  test('未登记名字投递 -> 404', async () => {
    const send = await postAs('/api/send', { from: 'pi-b', to: 'ghost', body: 'x' });
    assert.equal(send.status, 404);
    assert.match(send.json.error, /unknown name/);
  });

  test('名字唯一（重复登记被拒）', async () => {
    assert.throws(() => store.register('pi-a'), /already registered/);
  });

  test('agent 不能自己登记/撤销名字（/api/register、/api/unregister 需 admin）', async () => {
    const r1 = await postAs('/api/register', { name: 'pi-c' });
    assert.equal(r1.status, 403, JSON.stringify(r1));
    const r2 = await postAs('/api/unregister', { name: 'pi-a' });
    assert.equal(r2.status, 403, JSON.stringify(r2));
  });

  test('同名两个 agent 任务：第二个跳过启动（一对一）', async () => {
    const dupDir = mkdtempSync(join(tmpdir(), 'agentlink-single-dup-'));
    const port2 = 19000 + Math.floor(Math.random() * 1000);
    const r = await startSingle({
      agents: [
        { name: 'pi-x', driver: 'pi', cwd: dupDir },
        { name: 'pi-x', driver: 'pi', cwd: dupDir },
      ],
      host: '127.0.0.1', port: port2, dataDir: dupDir, logger: () => {},
    });
    try {
      assert.equal(r.agents.length, 2);
      assert.ok(r.agents[0].session, '第一个启动');
      assert.equal(r.agents[1].session, null, '第二个同名跳过');
    } finally {
      for (const h of r.agents) await h.dispose?.();
      r.server.close();
    }
  });
});
