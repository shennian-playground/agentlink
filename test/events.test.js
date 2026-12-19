// events.test.js — 事件驱动回归：SSE 推送 + waitFor 真订阅（无忙轮询）。
// 背景：此前面板 5 路轮询、waitFor 200ms 忙轮询。现在 store 发事件，
// /api/events 推 SSE，hook/listen 订阅 store 事件即时唤醒。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { startServer } from '../src/server.js';

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'agentlink-events-'));
  const store = new Store(dir);
  const { server } = await startServer({ store, host: '127.0.0.1', port: 0 });
  return { store, server, base: `http://127.0.0.1:${server.address().port}` };
}

describe('store 事件总线', () => {
  test('addMessage 发 message；register/touch 发 session；titleThread 发 thread', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentlink-events-store-'));
    const s = new Store(dir);
    const seen = [];
    s.on('message', (p) => seen.push(['message', p.message?.id]));
    s.on('session', (p) => seen.push(['session', p.session?.name]));
    s.on('thread', (p) => seen.push(['thread', p.threadId]));
    s.register('alice');
    s.addMessage({ from: 'bob', to: 'alice', body: 'hi', thread: 't1' });
    s.touch('alice', { sessionId: 'real-1' });
    s.titleThread('t1', '标题');
    const kinds = seen.map(([k]) => k);
    assert.ok(kinds.includes('message'));
    assert.ok(kinds.filter((k) => k === 'session').length >= 2, 'register+touch 都发 session');
    assert.ok(kinds.includes('thread'));
  });
});

describe('SSE /api/events + hook 即时唤醒', () => {
  test('订阅后发消息，SSE 立刻收到 event:message', async () => {
    const { store, server, base } = await boot();
    try {
      store.register('alice');
      const ac = new AbortController();
      const sse = await fetch(base + '/api/events', { signal: ac.signal });
      assert.equal(sse.status, 200);
      assert.match(sse.headers.get('content-type') || '', /text\/event-stream/);
      const reader = sse.body.getReader();
      const dec = new TextDecoder();
      await new Promise((r) => setTimeout(r, 200));
      store.addMessage({ from: 'bob', to: 'alice', body: 'event hi', thread: 'ev-t' });
      // SSE 应收到 message 事件
      let buf = '';
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !buf.includes('event: message')) {
        const { value, done } = await Promise.race([
          reader.read(),
          new Promise((r) => setTimeout(() => r({ done: true, value: undefined }), 500)),
        ]);
        if (value) buf += dec.decode(value);
        if (done && !value) break;
      }
      assert.ok(buf.includes('event: message'), `SSE 没收到 message 事件: ${buf.slice(0, 200)}`);
      assert.ok(buf.includes('event hi'));
      ac.abort();
    } finally {
      server.close();
    }
  });
});

describe('禁同步代发（I15 回归）', () => {
  test('Pi 插件只注入不代发，回复靠 agent 自己调 send_message', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../plugins/pi/agentlink.js', import.meta.url), 'utf8');
    assert.match(src, /想回就自己调 send_message/, '只提醒 agent 自己回，不代发');
    assert.match(src, /showReminder|reminded/, '提醒只随首次注入发，不每条重复');
    assert.doesNotMatch(src, /store\.fanout\(/, '插件自己不发信');
  });
});
