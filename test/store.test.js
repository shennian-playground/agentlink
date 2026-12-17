// store.test.js — Store 单元测试（纯逻辑，不碰网络）。
// 断言按 src/store.js 的实际行为：
//   register -> {name, registered:true}；重复/非法 THROWS
//   unregister -> {name, unregistered:true}，并丢弃该名未读邮件
//   fanout -> 消息对象数组（取 .length 当 count）
//   thread(id) -> 消息对象数组
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import fs from 'node:fs';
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
    assert.deepEqual(s.register('pi-a'), { name: 'pi-a', registered: true, agent: '', sessionId: 'pi-a' });
    assert.equal(s.isRegistered('pi-a'), true);
  });
  test('重复注册 THROWS name taken', () => {
    s.register('pi-a'); s.markActive('pi-a'); s.markActive('pi-a');
    assert.throws(() => s.register('pi-a'), /already taken/);
  });
  test('非法名注册 THROWS invalid name', () => {
    assert.throws(() => s.register('坏名字'), /invalid name/);
  });
  test('注销 -> {name, unregistered:true}，可被他人重占', () => {
    s.register('pi-a'); s.markActive('pi-a'); s.markActive('pi-a');
    assert.deepEqual(s.unregister('pi-a'), { name: 'pi-a', unregistered: true });
    assert.equal(s.isRegistered('pi-a'), false);
    assert.deepEqual(s.register('pi-a'), { name: 'pi-a', registered: true, agent: '', sessionId: 'pi-a' });
  });
  test('listNames 只列已注册', () => {
    s.register('a'); s.markActive('a'); s.markActive('a'); s.register('b'); s.markActive('b'); s.markActive('b'); s.unregister('a');
    assert.deepEqual(s.listNames().sort(), ['b']);
  });
});

const delivered = (st, name) => st.all({ limit: 1000 }).filter((m) => m.to === name);
const deliveredCount = (st, name) => delivered(st, name).length;

describe('send / 同步在线投递(I17)', () => {
  let s;
  beforeEach(() => { s = tmp(); s.register('a'); s.markActive('a'); s.markActive('a'); s.register('b'); s.markActive('b'); s.markActive('b'); });

  test('一对一：只有收件人收到', () => {
    s.fanout({ from: 'a', to: 'b', body: 'hi' });
    assert.equal(deliveredCount(s, 'b'), 1);
    assert.equal(deliveredCount(s, 'a'), 0);
  });
  test('扇出：N 个独立一对一，每个收件人各一份', () => {
    s.register('c'); s.markActive('c'); s.markActive('c'); s.register('d'); s.markActive('d'); s.markActive('d');
    const msgs = s.fanout({ from: 'a', to: ['b', 'c', 'd'], body: 'fan' });
    assert.equal(msgs.length, 3);
    assert.equal(deliveredCount(s, 'b'), 1);
    assert.equal(deliveredCount(s, 'c'), 1);
    assert.equal(deliveredCount(s, 'd'), 1);
  });
  test('扇出同 thread：N 份共享同一 thread id', () => {
    s.register('c'); s.markActive('c'); s.markActive('c');
    const msgs = s.fanout({ from: 'a', to: ['b', 'c'], body: 'fan' });
    assert.equal(msgs[0].thread, msgs[1].thread);
  });
  test('无 ack 回收(I17):投递即落地 transcript,ack 是 no-op', () => {
    const m = s.fanout({ from: 'a', to: 'b', body: 'once' })[0];
    assert.equal(s.ack('b', [m.id]), 0, 'I17 无销账');
    assert.equal(deliveredCount(s, 'b'), 1, '历史窗里仍在(面板可见)');
  });
  test('投递只看自己的线', () => {
    s.register('c'); s.markActive('c'); s.markActive('c');
    s.fanout({ from: 'a', to: ['b', 'c'], body: 'x' });
    const b = delivered(s, 'b');
    assert.equal(b.length, 1);
    assert.equal(b[0].to, 'b');
    assert.ok(!b.some((m) => m.to === 'c'));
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
  test('离线/未注册收件人(I17): 节点不通原地拒绝, 零投递', () => {
    assert.throws(() => s.fanout({ from: 'a', to: 'zzz', body: 'blind' }), /not online/);
    assert.equal(deliveredCount(s, 'zzz'), 0, '不投递不留痕');
    // 扇出一批里混入离线: 整批拒绝, 已注册在线的也零投递
    assert.throws(() => s.fanout({ from: 'a', to: ['b', 'zzz'], body: 'x' }), /not online/);
    assert.equal(deliveredCount(s, 'b'), 0, '全量预检, 零投递');
  });
  test('已注册即在线(单进程语义, 非心跳 TTL): 注册=在线, 注销=离线', () => {
    const sess = s.sessions.get('b');
    sess.lastSeen = Date.now() - 200_000; // 旧心跳 TTL 之外——但注册即在线, 不依赖心跳
    assert.equal(s.isOnline('b'), true, '注册即在线(收信任务活着), 与心跳无关');
    s.fanout({ from: 'a', to: 'b', body: 'back online' });
    assert.equal(deliveredCount(s, 'b'), 1);
    sess.lastSeen = Date.now();
    assert.equal(s.isOnline('b'), true);
  });
});

describe('unregister(I17)', () => {
  test('注销后节点离线不可达(不影响历史窗)', () => {
    const s = tmp(); s.register('a'); s.markActive('a'); s.markActive('a'); s.register('b'); s.markActive('b'); s.markActive('b');
    s.fanout({ from: 'a', to: 'b', body: 'for b' });
    assert.equal(deliveredCount(s, 'b'), 1);
    s.unregister('b');
    assert.equal(s.isOnline('b'), false);
    assert.throws(() => s.fanout({ from: 'a', to: 'b', body: 'x' }), /not online/);
  });
});

describe('append-only transcript(观察层)', () => {
  test('all() 读历史窗:ack 销账后仍能查全历史(默认内存)', () => {
    const s = tmp(); s.register('a'); s.markActive('a'); s.markActive('a'); s.register('b'); s.markActive('b'); s.markActive('b');
    const m = s.fanout({ from: 'a', to: 'b', body: 'hi' })[0];
    s.ack('b', [m.id]);            // I17 no-op
    assert.equal(deliveredCount(s, 'b'), 1);
    // 但内存历史窗里还在,面板全量可见
    assert.equal(s.all().length, 1);
    assert.equal(s.all()[0].id, m.id);
    // getMessage 回退到历史窗(详情页能开已读消息)
    assert.ok(s.getMessage(m.id));
  });
  test('默认内存-only:重启后历史清空(不落盘)', () => {
    const dir = fs.mkdtempSync('/tmp/atk-tr-');
    const s1 = new Store(dir); s1.register('a'); s1.markActive('a'); s1.register('b'); s1.markActive('b');
    const m = s1.fanout({ from: 'a', to: 'b', body: 'gone' })[0];
    s1.ack('b', [m.id]);
    assert.equal(s1.all().length, 1);          // 本进程内存里还在
    const s2 = new Store(dir);                 // 模拟重启(默认)
    assert.equal(s2.all().length, 0, '未开 --log 时重启清零');
  });
  test('--log 落盘:重启后历史不丢且 seq 接着旧值(不撞号)', () => {
    const dir = fs.mkdtempSync('/tmp/atk-tr-');
    const s1 = new Store(dir, { logFile: true }); s1.register('a'); s1.markActive('a'); s1.register('b'); s1.markActive('b');
    const m1 = s1.fanout({ from: 'a', to: 'b', body: 'first' })[0];
    const m2 = s1.fanout({ from: 'a', to: 'b', body: 'second' })[0];
    s1.ack('b', [m1.id, m2.id]);   // 销账后未读集清空
    const s2 = new Store(dir, { logFile: true });   // 模拟重启(开日志)
    assert.equal(s2.all().length, 2);
    s2.markActive('b'); s2.markActive('a'); // 单进程语义: 收信任务订阅才在线(非心跳)
    const m3 = s2.fanout({ from: 'a', to: 'b', body: 'third' })[0];
    assert.equal(m3.seq, 3, '落盘重启: seq 接着旧最大值, 不撞号');
  });
  test('纯内存:重启后 seq 从 1 起(历史清零, 这是默认常态)', () => {
    const dir = fs.mkdtempSync('/tmp/atk-tr-');
    const s1 = new Store(dir); s1.addMessage({ from: 'a', to: 'b', body: 'x' });
    const s2 = new Store(dir);                 // 重启, 默认无日志
    const m = s2.addMessage({ from: 'a', to: 'b', body: 'y' });
    assert.equal(m.seq, 1);
  });
  test('历史窗有界:超过 historyLimit 截断最旧(防堆积)', () => {
    const s = new Store(fs.mkdtempSync('/tmp/atk-tr-'), { historyLimit: 100 });
    for (let i = 0; i < 250; i++) s.addMessage({ from: 'a', to: 'b', body: `m${i}` });
    assert.equal(s.transcript.length, 100);
    assert.equal(s.all()[0].body, 'm150');     // 最新的 100 条
  });
});

describe('双 ACK(received / applied)', () => {
  test('默认:落地即 implicit received,无 applied', () => {
    const s = tmp(); s.register('a'); s.markActive('a'); s.markActive('a'); s.register('b'); s.markActive('b'); s.markActive('b');
    const m = s.fanout({ from: 'a', to: 'b', body: 'task' })[0];
    const st = s.ackState(m);
    assert.equal(st.received, true, '落地到收件人信箱 = 收到');
    assert.equal(st.applied, false);
  });
  test('接收方回发 applied 标记后,源消息 applied=true', () => {
    const s = tmp(); s.register('a'); s.markActive('a'); s.markActive('a'); s.register('b'); s.markActive('b'); s.markActive('b');
    const m = s.fanout({ from: 'a', to: 'b', body: 'task' })[0];
    // b 做完活,回发一条 applied 标记消息(ack 指向源)
    s.addMessage({ from: 'b', to: 'a', body: '', thread: m.thread, ack: m.id });
    const st = s.ackState(m);
    assert.equal(st.applied, true);
    assert.ok(st.ackMsg && st.ackMsg.ack === m.id);
  });
  test('received 显式标记(比落地更强)', () => {
    const s = tmp(); s.register('a'); s.markActive('a'); s.markActive('a'); s.register('b'); s.markActive('b'); s.markActive('b');
    const m = s.fanout({ from: 'a', to: 'b', body: 'task' })[0];
    s.addMessage({ from: 'b', to: 'a', body: '', thread: m.thread, received: m.id });
    assert.equal(s.ackState(m).received, true);
  });
});