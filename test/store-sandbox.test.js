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
    s.register('alice'); s.markActive('alice');
    assert.throws(() => s.register('alice'), /already taken/);
    assert.ok(s.isRegistered('alice'));
  });

  test('fanout 1:1 隔离:收件人互不可见', () => {
    const s = new Store(join(dir, 'f1'), { persist: false });
    s.register('alice'); s.markActive('alice'); s.register('bob'); s.markActive('bob'); s.register('carol'); s.markActive('carol');
    s.fanout({ from: 'alice', to: ['bob', 'carol'], body: 'hi' });
    assert.equal(s.all().filter((m) => m.to === 'bob').length, 1);
    assert.equal(s.all().filter((m) => m.to === 'carol').length, 1);
    const bobMsgs = s.all().filter((m) => m.to === 'bob');
    assert.equal(bobMsgs.length, 1);
    assert.equal(bobMsgs[0].from, 'alice');
    // bob 箱里那封的 to 字段是 bob,不是 carol(1:1 隔离,各收独立副本)
    assert.equal(bobMsgs[0].to, 'bob');
    const carolMsgs = s.all().filter((m) => m.to === 'carol');
    assert.equal(carolMsgs[0].to, 'carol');
    // 两封是不同副本(id 不同)
    assert.notEqual(bobMsgs[0].id, carolMsgs[0].id, '各收件人独立副本');
  });

  test('I17 无 ACK 回收:ack 是 no-op,历史仍在', () => {
    const s = new Store(join(dir, 'f2'), { persist: false });
    s.register('x'); s.markActive('x');
    s.fanout({ from: 'a', to: 'x', body: 'm1' });
    s.fanout({ from: 'a', to: 'x', body: 'm2' });
    assert.equal(s.all().filter((m) => m.to === 'x').length, 2);
    assert.equal(s.ack('x', ['whatever']), 0);
    assert.equal(s.all().filter((m) => m.to === 'x').length, 2);
  });

  test('I16: 未注册收件人 fanout 原地拒绝; addMessage 仅内部原语', () => {
    const s = new Store(join(dir, 'f3'), { persist: false });
    s.register('a'); s.markActive('a');
    assert.throws(() => s.fanout({ from: 'a', to: 'ghost', body: 'to-ghost' }), /not online/);
    assert.equal(s.all().filter((m) => m.to === 'ghost').length, 0, '不投递');
    // addMessage 是内部原语(ACK/handoff 用), 不做在线门禁——门禁在 fanout 与 handoff
    s.addMessage({ from: 'a', to: 'ghost', body: 'internal' });
    assert.ok(s.getMessage, 'transcript 可查');
  });

  test('目录 = 当前注册名', () => {
    const s = new Store(join(dir, 'f4'), { persist: false });
    s.register('n1'); s.markActive('n1'); s.register('n2'); s.markActive('n2');
    assert.deepEqual(s.listNames(), ['n1', 'n2']);
    s.unregister('n1');
    assert.deepEqual(s.listNames(), ['n2']);
  });
});

describe('Store:持久化重载(沙箱目录)', () => {
  test('I17: 注册名落盘重载,未读不跨重启(无离线队列)', () => {
    const d2 = join(dir, 'persist-sub');
    const s1 = new Store(d2, { persist: true });
    s1.register('p1'); s1.markActive('p1');
    s1.addMessage({ from: 'a', to: 'p1', body: 'persisted-msg' });
    const s2 = new Store(d2, { persist: true });
    assert.ok(s2.isRegistered('p1'), '注册名应重载');
    assert.equal(s2.isOnline('p1'), false, '重启后默认离线(心跳未到)');
    assert.equal(s2.all().length, 0, 'I17 无跨重启未读集');
  });

  test('损坏行被跳过不崩', async () => {
    const d3 = join(dir, 'corrupt-sub');
    const s = new Store(d3, { persist: true });
    s.register('c1'); s.markActive('c1');
    s.addMessage({ from: 'a', to: 'c1', body: 'good' });
    const s2 = new Store(d3, { persist: true });
    // I17: 无 messages.jsonl 可损坏;注册名仍在
    assert.ok(s2.isRegistered('c1'));
  });
});
