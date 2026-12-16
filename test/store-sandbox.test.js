// store-sandbox.test.js — Store(持久化信箱)在沙箱里跑:文件 I/O 全落临时目录。
// 验证注册/fanout/ACK/持久化重载,不碰任何真数据。

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), 'agentlink-store-sbx-')); });
after(() => rmSync(dir, { recursive: true, force: true }));

describe('Store:注册/信箱/fanout(沙箱目录)', () => {
  test('register + 占用冲突', () => {
    const s = new Store(dir, { persist: false });
    s.register('alice');
    assert.throws(() => s.register('alice'), /already taken/);
    assert.ok(s.isRegistered('alice'));
  });

  test('fanout 1:1 隔离:收件人互不可见', () => {
    const s = new Store(join(dir, 'f1'), { persist: false });
    s.register('alice'); s.register('bob'); s.register('carol');
    s.fanout({ from: 'alice', to: ['bob', 'carol'], body: 'hi' });
    assert.equal(s.unreadCount('bob'), 1);
    assert.equal(s.unreadCount('carol'), 1);
    const bobMsgs = s.inbox('bob');
    assert.equal(bobMsgs.length, 1);
    assert.equal(bobMsgs[0].from, 'alice');
    // bob 箱里那封的 to 字段是 bob,不是 carol(1:1 隔离,各收独立副本)
    assert.equal(bobMsgs[0].to, 'bob');
    const carolMsgs = s.inbox('carol');
    assert.equal(carolMsgs[0].to, 'carol');
    // 两封是不同副本(id 不同)
    assert.notEqual(bobMsgs[0].id, carolMsgs[0].id, '各收件人独立副本');
  });

  test('ACK 读空:收到即销毁', () => {
    const s = new Store(join(dir, 'f2'), { persist: false });
    s.register('x');
    s.fanout({ from: 'a', to: ['x'], body: 'm1' });
    s.fanout({ from: 'a', to: ['x'], body: 'm2' });
    assert.equal(s.unreadCount('x'), 2);
    const ids = s.inbox('x').map((m) => m.id);
    const n = s.ack('x', ids);
    assert.equal(n, 2);
    assert.equal(s.unreadCount('x'), 0, 'ACK 后应空');
  });

  test('I16: 未注册收件人 fanout 原地拒绝; addMessage 仅内部原语', () => {
    const s = new Store(join(dir, 'f3'), { persist: false });
    s.register('a');
    assert.throws(() => s.fanout({ from: 'a', to: 'ghost', body: 'to-ghost' }), /not registered/);
    assert.equal(s.unreadCount('ghost'), 0, '不建幽灵邮箱');
    // addMessage 是内部原语(ACK/handoff 用), 不做注册门禁——门禁在 fanout 与 handoff
    s.addMessage({ from: 'a', to: 'ghost', body: 'internal' });
    assert.equal(s.unreadCount('ghost'), 1);
  });

  test('目录 = 当前注册名', () => {
    const s = new Store(join(dir, 'f4'), { persist: false });
    s.register('n1'); s.register('n2');
    assert.deepEqual(s.listNames(), ['n1', 'n2']);
    s.unregister('n1');
    assert.deepEqual(s.listNames(), ['n2']);
  });
});

describe('Store:持久化重载(沙箱目录)', () => {
  test('注册名 + 未读消息 落盘,重启后恢复', () => {
    const d2 = join(dir, 'persist-sub');
    const s1 = new Store(d2, { persist: true });
    s1.register('p1');
    s1.addMessage({ from: 'a', to: 'p1', body: 'persisted-msg' });
    // 新实例(模拟重启)
    const s2 = new Store(d2, { persist: true });
    assert.ok(s2.isRegistered('p1'), '注册名应重载');
    assert.equal(s2.unreadCount('p1'), 1, '未读消息应重载');
    assert.equal(s2.inbox('p1')[0].body, 'persisted-msg');
  });

  test('损坏行被跳过不崩', async () => {
    const d3 = join(dir, 'corrupt-sub');
    const s = new Store(d3, { persist: true });
    s.register('c1');
    s.addMessage({ from: 'a', to: 'c1', body: 'good' });
    // 手工塞一行坏 JSON
    const { appendFileSync } = await import('node:fs');
    appendFileSync(join(d3, 'messages.jsonl'), '{not json\n');
    const s2 = new Store(d3, { persist: true });
    // 坏行跳过,好行仍在
    assert.equal(s2.unreadCount('c1'), 1);
  });
});
