// plugin.test.js — 插件支线: agentlink 只做 relay+队列; 进程内插件 /plugin/next 取件注入。
// 零真 token(不启 SDK 会话); 验证队列落盘/取件/长轮询/Claude hooks/插件模式启动。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { startSingle } from '../src/agentlink.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const post = (base, path, body) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

const get = (base, path) =>
  fetch(base + path).then(async (r) => ({ status: r.status, json: await r.json() }));

describe('插件队列 store: 入队/落盘/取件/清理', () => {
  test('fanout 进待投队列, takePending 取走即出队, 历史仍在 transcript', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentlink-pq-'));
    const s = new Store(dir);
    s.register('a'); s.register('b');
    s.fanout({ from: 'a', to: 'b', body: 'hello' });
    assert.equal(s.pendingCount('b'), 1);
    assert.equal(s.pendingFor('b')[0].body, 'hello');
    const taken = s.takePending('b', 10);
    assert.equal(taken.length, 1);
    assert.equal(taken[0].from, 'a');
    assert.equal(s.pendingCount('b'), 0);
    assert.equal(s.takePending('b', 10).length, 0);
    assert.ok(s.all().some((m) => m.body === 'hello'), '历史仍在 transcript');
  });

  test('待投队列落盘: 新 Store 读回 pending; 取出后清空', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentlink-pq2-'));
    const s1 = new Store(dir);
    s1.register('a'); s1.register('b');
    s1.fanout({ from: 'a', to: 'b', body: 'persist me' });
    const s2 = new Store(dir);
    assert.equal(s2.pendingCount('b'), 1);
    assert.equal(s2.pendingFor('b')[0].body, 'persist me');
    const t = s2.takePending('b', 10);
    assert.equal(t.length, 1);
    const s3 = new Store(dir);
    assert.equal(s3.pendingCount('b'), 0);
  });

  test('ack/received 标记消息不入注入队列', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentlink-pq3-'));
    const s = new Store(dir);
    s.register('a'); s.register('b');
    const src = s.fanout({ from: 'a', to: 'b', body: 'work' })[0];
    s.takePending('b', 10);
    s.addMessage({ from: 'b', to: 'a', body: '', thread: src.thread, ack: src.id });
    assert.equal(s.pendingCount('a'), 0, 'ack 标记不应触发注入');
  });

  test('unregister 清掉该名字待投队列', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentlink-pq4-'));
    const s = new Store(dir);
    s.register('a'); s.register('b');
    s.fanout({ from: 'a', to: 'b', body: 'x' });
    assert.equal(s.pendingCount('b'), 1);
    s.unregister('b');
    assert.equal(s.pendingCount('b'), 0);
    const s2 = new Store(dir);
    assert.equal(s2.pendingCount('b'), 0);
  });
});

describe('插件模式 serve: relay+队列, 不打开 sessionFile', () => {
  let dir, base, r;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'agentlink-plugin-'));
    const port = 23000 + Math.floor(Math.random() * 1000);
    r = await startSingle({
      mode: 'plugin',
      agents: [
        { name: 'pi-a', driver: 'pi', cwd: dir },
        { name: 'pi-b', driver: 'pi', cwd: dir },
      ],
      host: '127.0.0.1', port, dataDir: dir, logger: () => {},
    });
    base = `http://127.0.0.1:${port}`;
  });

  after(() => { if (r?.server) r.server.close(); });

  test('启动: 名字已登记, 但没有起任何 SDK 会话', () => {
    assert.equal(r.mode, 'plugin');
    assert.equal(r.agents.length, 0, '插件模式不应有 SDK agent 任务');
    assert.ok(r.store.registered.has('pi-a'));
    assert.ok(r.store.registered.has('pi-b'));
  });

  test('/api/send 进入对方待投队列, /plugin/next 取走并返回结构化消息', async () => {
    const send = await post(base, '/api/send', { from: 'pi-b', to: 'pi-a', body: 'plugin hi', thread: 'th_x' });
    assert.equal(send.status, 200);
    const next = await post(base, '/plugin/next', { name: 'pi-a', wait: 0, limit: 5 });
    assert.equal(next.status, 200);
    assert.equal(next.json.continue, true);
    assert.equal(next.json.messages.length, 1);
    assert.equal(next.json.messages[0].from, 'pi-b');
    assert.equal(next.json.messages[0].body, 'plugin hi');
    assert.equal(next.json.messages[0].thread, 'th_x');
    // 已取走: 再取为空
    const again = await post(base, '/plugin/next', { name: 'pi-a', wait: 0 });
    assert.equal(again.json.continue, false);
  });

  test('GET /plugin/next 也可用; 未登记名字 404; 缺 name 400', async () => {
    await post(base, '/api/send', { from: 'pi-b', to: 'pi-a', body: 'via get' });
    const g = await get(base, '/plugin/next?name=pi-a&wait=0');
    assert.equal(g.status, 200);
    assert.equal(g.json.continue, true);
    assert.equal(g.json.messages[0].body, 'via get');
    const unknown = await post(base, '/plugin/next', { name: 'ghost', wait: 0 });
    assert.equal(unknown.status, 404);
    const missing = await post(base, '/plugin/next', { wait: 0 });
    assert.equal(missing.status, 400);
  });

  test('长轮询: 先挂起等, 消息到达即刻返回', async () => {
    const pending = post(base, '/plugin/next', { name: 'pi-b', wait: 5, limit: 5 });
    await sleep(150);
    await post(base, '/api/send', { from: 'pi-a', to: 'pi-b', body: 'wake up' });
    const got = await pending;
    assert.equal(got.status, 200);
    assert.equal(got.json.continue, true);
    assert.equal(got.json.messages[0].body, 'wake up');
  });

  test('长轮询超时: continue=false', async () => {
    const got = await post(base, '/plugin/next', { name: 'pi-a', wait: 0.3 });
    assert.equal(got.status, 200);
    assert.equal(got.json.continue, false);
  });

  test('MCP send_message 同样进入待投队列', async () => {
    const rpc = await post(base, '/mcp', {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'send_message', arguments: { from: 'pi-b', to: 'pi-a', body: 'from mcp' } },
    });
    assert.equal(rpc.status, 200);
    const next = await post(base, '/plugin/next', { name: 'pi-a', wait: 0 });
    assert.equal(next.json.continue, true);
    assert.equal(next.json.messages[0].body, 'from mcp');
  });

  test('Claude Stop hook: 有消息 block+reason, 并消费队列', async () => {
    await post(base, '/api/send', { from: 'pi-b', to: 'pi-a', body: 'claude work' });
    const stop = await post(base, '/hook/claude/stop', { name: 'pi-a', wait: 0 });
    assert.equal(stop.status, 200);
    assert.equal(stop.json.decision, 'block');
    assert.match(stop.json.reason, /claude work/);
    assert.match(stop.json.reason, /pi-b/);
    const none = await post(base, '/hook/claude/stop', { name: 'pi-a', wait: 0 });
    assert.deepEqual(none.json, {});
  });

  test('Claude Stop hook 名字可走 query 或 Authorization Bearer(只是名字)', async () => {
    await post(base, '/api/send', { from: 'pi-b', to: 'pi-a', body: 'via header' });
    const res = await fetch(base + '/hook/claude/stop', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer pi-a' },
      body: JSON.stringify({ wait: 0 }),
    }).then(async (x) => ({ status: x.status, json: await x.json() }));
    assert.equal(res.json.decision, 'block');
    assert.match(res.json.reason, /via header/);
  });

  test('Claude UserPromptSubmit / SessionStart hook: 返回 additionalContext 并取走积压', async () => {
    await post(base, '/api/send', { from: 'pi-b', to: 'pi-a', body: 'prompt backlog' });
    const prompt = await post(base, '/hook/claude/prompt?name=pi-a', {});
    assert.equal(prompt.status, 200);
    assert.equal(prompt.json.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(prompt.json.hookSpecificOutput.additionalContext, /prompt backlog/);

    await post(base, '/api/send', { from: 'pi-b', to: 'pi-a', body: 'start backlog' });
    const start = await post(base, '/hook/claude/start', { name: 'pi-a' });
    assert.equal(start.json.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.match(start.json.hookSpecificOutput.additionalContext, /start backlog/);

    // 空队列 → {}
    const empty = await post(base, '/hook/claude/prompt', { name: 'pi-a' });
    assert.deepEqual(empty.json, {});
  });
});
