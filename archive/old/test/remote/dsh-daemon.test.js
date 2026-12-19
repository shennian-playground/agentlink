// dsh-daemon.test.js — dsh 后台收信守护（走 dsh-wake-relay 的 /wake）的 e2e 测试。
// 端到端：真 relay（临时端口）← daemon 轮询 → mail → wake() 经 /wake 投到 mock wake-relay。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Store } from '../../src/store.js';
import { startServer } from '../../src/server.js';
import { createDshDaemon } from '../../src/remote/dsh-daemon.js';
import { createDshWake } from '../../src/remote/dsh-wake-client.js';
import { createMockWakeRelay } from '../helpers/mock-dsh-wake.mjs';

async function waitFor(fn, { timeout = 15000, step = 50 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return false;
}

const post = (base, path, body, name) =>
  fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(name ? { authorization: `Bearer ${name}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));

test('dsh daemon（/wake 范式）e2e：mail → wake 投到 dsh-wake-relay', { concurrency: false }, async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'agentlink-dshwake-'));
  const store = new Store(workDir, { persist: false });
  const { server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} });
  const base = `http://127.0.0.1:${port}`;

  let mockWake, daemon, timer;
  try {
    mockWake = await createMockWakeRelay({ token: 'test-token' });
    await mockWake.listen();
    mockWake.setSessions(['sess-existing']); // 存在 → 200 可投递

    // 默认绑定 sessionId（模拟 wake-endpoint.json 的 sessionId）
    const dsh = createDshWake({ host: mockWake.url(), token: 'test-token', sessionId: 'sess-existing' });
    daemon = createDshDaemon({ name: 'main', relayUrl: base, dsh, pollMs: 50, log: () => {} });
    timer = setInterval(() => daemon.run().catch(() => {}), 50);

    // 派一封信（from=alice 经 Bearer 鉴权）; 先等 daemon enroll 完(I16 收件人必须已注册)
    await waitFor(() => store.isOnline('dsh-main'));
    await new Promise((r) => setTimeout(r, 300)); // 等 daemon 的 /hook/next 真正挂上(I17 无 backlog)
    const send = await post(base, '/api/send', {
      to: 'dsh-main', body: '开会提醒',
    }, 'alice');
    assert.equal(send.status, 200);

    const delivered = await waitFor(() => mockWake.delivered.length >= 1);
    assert.ok(delivered, 'dsh-wake-relay 应收到投递');
    assert.match(mockWake.delivered[0].text, /开会提醒/);
    assert.equal(mockWake.delivered[0].session, 'sess-existing');
    assert.equal(mockWake.delivered[0].event_id.startsWith('agentlink-'), true);
  } finally {
    if (timer) clearInterval(timer);
    if (daemon) daemon.stop();
    if (mockWake) await mockWake.close();
    server.close();
    rmSync(workDir, { force: true, recursive: true });
  }
});

test('dsh daemon：503（session 不存在）→ 同 event_id 重试，session 出现后投递成功', { concurrency: false }, async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'agentlink-dshwake-retry-'));
  const store = new Store(workDir, { persist: false });
  const { server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} });
  const base = `http://127.0.0.1:${port}`;

  let mockWake, daemon, timer;
  try {
    mockWake = await createMockWakeRelay({ token: 'test-token' });
    await mockWake.listen();
    mockWake.setSessions([]); // 初始无会话 → 503 retryable

    // 默认绑定 sess-later（模拟 wake-endpoint.json）；初始不存在→503，出现后重试成功
    const dsh = createDshWake({ host: mockWake.url(), token: 'test-token', sessionId: 'sess-later' });
    daemon = createDshDaemon({ name: 'main', relayUrl: base, dsh, pollMs: 50, log: () => {} });
    timer = setInterval(() => daemon.run().catch(() => {}), 50);

    await waitFor(() => store.isOnline('dsh-main'));
    await new Promise((r) => setTimeout(r, 300)); // 等 daemon 的 /hook/next 真正挂上(I17 无 backlog)
    const send = await post(base, '/api/send', { to: 'dsh-main', body: '重试我' }, 'alice');
    assert.equal(send.status, 200);

    // 第一轮 503 → 同 event_id 重试；稍后让 session 出现 → 重试成功
    await new Promise((r) => setTimeout(r, 800));
    mockWake.setSessions(['sess-later']);

    const delivered = await waitFor(() => mockWake.delivered.length >= 1, { timeout: 20000 });
    assert.ok(delivered, 'session 出现后重试应投递成功');
    assert.match(mockWake.delivered[0].text, /重试我/);
  } finally {
    if (timer) clearInterval(timer);
    if (daemon) daemon.stop();
    if (mockWake) await mockWake.close();
    server.close();
    rmSync(workDir, { force: true, recursive: true });
  }
});

test('dsh daemon：429 duplicate（同 event_id）不重复投递', { concurrency: false }, async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'agentlink-dshwake-dup-'));
  const store = new Store(workDir, { persist: false });
  const { server, port } = await startServer({ store, host: '127.0.0.1', port: 0, logger: () => {} });
  const base = `http://127.0.0.1:${port}`;

  let mockWake;
  try {
    mockWake = await createMockWakeRelay({ token: 'test-token' });
    await mockWake.listen();
    mockWake.setSessions(['sess-x']);

    const dsh = createDshWake({ host: mockWake.url(), token: 'test-token' });
    const r1 = await dsh.wake({ text: 'hi', reason: 'T', eventId: 'evt-1', session: 'sess-x' });
    const r2 = await dsh.wake({ text: 'hi', reason: 'T', eventId: 'evt-1', session: 'sess-x' });
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, false);
    assert.equal(r2.status, 429);
    assert.equal(r2.retryable, false); // 429 不要重试
    assert.equal(mockWake.delivered.length, 1); // 只投一次
  } finally {
    if (mockWake) await mockWake.close();
    server.close();
    rmSync(workDir, { force: true, recursive: true });
  }
});
