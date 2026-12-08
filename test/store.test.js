// store.test.js — Store 单元测试（纯逻辑，不碰网络）。
// 断言按 src/store.js 的实际行为：
//   register -> {name, registered:true}；重复/非法 THROWS
//   unregister -> {name, unregistered:true}，并丢弃该名未读邮件
//   fanout -> 消息对象数组（取 .length 当 count）
//   thread(id) -> 消息对象数组
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, validName } from '../src/store.js';

// names.json 总是落盘（即使 persist=false），所以每个 store 必须用独立临时目录
function tmp() {
  const dir = mkdtempSync(join(tmpdir(), 'agentlink-store-'));
  return new Store(dir, { persist: false });
}

describe('validName', () => {
  test('合法名字（1-64，字母数字开头，含 . _ -）', () => {
    for (const n of ['a', 'pi-a', 'pi.a', 'pi_a', 'A1-b_c.d', 'x'.repeat(64)]) {
      assert.equal(validName(n), true, n);
    }
  });
  test('非法名字', () => {
    for (const n of ['', '-a', '.a', '_a', 'a b', 'a/b', '中文', 'x'.repeat(65), null, 123]) {
      assert.equal(validName(n), false, String(n));
    }
  });
});

describe('register / unregister', () => {
  let s;
  beforeEach(() => { s = tmp(); });

  test('注册成功 -> {name, registered:true}', () => {
    assert.deepEqual(s.register('pi-a'), { name: 'pi-a', registered: true });
    assert.equal(s.isRegistered('pi-a'), true);
  });
  test('重复注册 THROWS name taken', () => {
    s.register('pi-a');
    assert.throws(() => s.register('pi-a'), /already taken/);
  });
  test('非法名注册 THROWS invalid name', () => {
    assert.throws(() => s.register('坏名字'), /invalid name/);
  });
  test('注销 -> {name, unregistered:true}，可被他人重占', () => {
    s.register('pi-a');
    assert.deepEqual(s.unregister('pi-a'), { name: 'pi-a', unregistered: true });
    assert.equal(s.isRegistered('pi-a'), false);
    assert.deepEqual(s.register('pi-a'), { name: 'pi-a', registered: true });
  });
  test('listNames 只列已注册', () => {
    s.register('a'); s.register('b'); s.unregister('a');
    assert.deepEqual(s.listNames().sort(), ['b']);
  });
});

describe('send / inbox / read-to-empty', () => {
  let s;
  beforeEach(() => { s = tmp(); s.register('a'); s.register('b'); });

  test('一对一：只有收件人收到', () => {
    s.fanout({ from: 'a', to: 'b', body: 'hi' });
    assert.equal(s.unreadCount('b'), 1);
    assert.equal(s.unreadCount('a'), 0);
  });
  test('扇出：N 个独立一对一，每个收件人各一份', () => {
    const msgs = s.fanout({ from: 'a', to: ['b', 'c', 'd'], body: 'fan' });
    assert.equal(msgs.length, 3);
    assert.equal(s.unreadCount('b'), 1);
    assert.equal(s.unreadCount('c'), 1);
    assert.equal(s.unreadCount('d'), 1);
  });
  test('扇出同 thread：N 份共享同一 thread id', () => {
    const msgs = s.fanout({ from: 'a', to: ['b', 'c'], body: 'fan' });
    assert.equal(msgs[0].thread, msgs[1].thread);
  });
  test('read-to-empty：ack 后即焚', () => {
    s.fanout({ from: 'a', to: 'b', body: 'once' });
    const got = s.inbox('b');
    assert.equal(got.length, 1);
    s.ack('b', got.map((m) => m.id));
    assert.equal(s.inbox('b').length, 0);
    assert.equal(s.unreadCount('b'), 0);
  });
  test('inbox 只看自己的线', () => {
    s.fanout({ from: 'a', to: ['b', 'c'], body: 'x' });
    const b = s.inbox('b');
    assert.equal(b.length, 1);
    assert.equal(b[0].to, 'b');
    assert.ok(!s.inbox('b').some((m) => m.to === 'c'));
  });
  test('thread 归组：同 thread 的往来串起来', () => {
    const first = s.fanout({ from: 'a', to: 'b', body: 'q' });
    const th = first[0].thread;
    s.addMessage({ from: 'b', to: 'a', body: 'a-reply', thread: th });
    s.addMessage({ from: 'a', to: 'b', body: 'a-q2', thread: th });
    const t = s.thread(th);
    assert.equal(t.length, 3);
    assert.ok(t.every((m) => m.thread === th));
  });
  test('未注册名也能收信（信箱盲投，email 式）', () => {
    const msgs = s.fanout({ from: 'a', to: 'zzz', body: 'blind' });
    assert.equal(msgs.length, 1);
    assert.equal(s.unreadCount('zzz'), 1);
  });
});

describe('unregister 丢弃绑定邮件', () => {
  test('注销后其未读邮件被清', () => {
    const s = tmp(); s.register('a'); s.register('b');
    s.fanout({ from: 'a', to: 'b', body: 'for b' });
    assert.equal(s.unreadCount('b'), 1);
    s.unregister('b');
    assert.equal(s.unreadCount('b'), 0);
  });
});