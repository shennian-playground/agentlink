// store-sandbox.test.js — Store(名字目录/待送达队列)在沙箱里跑:文件 I/O 全落临时目录。
// 验证注册/fanout/ACK/持久化重载,不碰任何真数据。

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTempDir } from './helpers/tmp.js';

let dir;
before(() => { dir = makeTempDir('agentlink-store-sbx-'); });

describe('Store:登记/目录/扇出(沙箱目录)', () => {
  test('register + 占用冲突', () => {
    const s = new Store(dir, { persist: false });
    s.register('alice');
    assert.throws(() => s.register('alice'), /already registered/);
    assert.ok(s.isRegistered('alice'));
  });

  test('fanout 1:1 隔离:目标名字之间互不可见', () => {
    const s = new Store(join(dir, 'f1'), { persist: false });
    s.register('alice'); s.register('bob'); s.register('carol');
    s.fanout({ from: 'alice', to: ['bob', 'carol'], body: 'hi' });
    assert.equal(s.all().filter((m) => m.to === 'bob').length, 1);
    assert.equal(s.all().filter((m) => m.to === 'carol').length, 1);
    const bobMsgs = s.all().filter((m) => m.to === 'bob');
    assert.equal(bobMsgs.length, 1);
    assert.equal(bobMsgs[0].from, 'alice');
    // bob 那份的 to 字段是 bob,不是 carol(1:1 隔离,各收独立副本)
    assert.equal(bobMsgs[0].to, 'bob');
    const carolMsgs = s.all().filter((m) => m.to === 'carol');
    assert.equal(carolMsgs[0].to, 'carol');
    // 两封是不同副本(id 不同)
    assert.notEqual(bobMsgs[0].id, carolMsgs[0].id, '各目标名字独立副本');
  });

  test('ack() 为空实现(返回 0)且不影响历史窗', () => {
    const s = new Store(join(dir, 'f2'), { persist: false });
    s.register('x');
    s.fanout({ from: 'a', to: 'x', body: 'm1' });
    s.fanout({ from: 'a', to: 'x', body: 'm2' });
    assert.equal(s.all().filter((m) => m.to === 'x').length, 2);
    assert.equal(s.ack('x', ['whatever']), 0);
    assert.equal(s.all().filter((m) => m.to === 'x').length, 2);
  });

  test('未登记名字 fanout 原地拒绝; addMessage 仅内部原语', () => {
    const s = new Store(join(dir, 'f3'), { persist: false });
    s.register('a');
    assert.throws(() => s.fanout({ from: 'a', to: 'ghost', body: 'to-ghost' }), /unknown name/);
    assert.equal(s.all().filter((m) => m.to === 'ghost').length, 0, '不投递');
    // addMessage 是内部原语(ACK 标记/handoff 用), 不做登记门禁——门禁在 fanout 与 handoff
    s.addMessage({ from: 'a', to: 'ghost', body: 'internal' });
    assert.ok(s.getMessage, 'transcript 可查');
  });

  test('目录 = 当前已登记名字', () => {
    const s = new Store(join(dir, 'f4'), { persist: false });
    s.register('n1'); s.register('n2');
    assert.deepEqual(s.listNames(), ['n1', 'n2']);
    s.unregister('n1');
    assert.deepEqual(s.listNames(), ['n2']);
  });
});

describe('Store:持久化重载(沙箱目录)', () => {
  test('名字落盘重载;历史默认内存(不跨重启)', () => {
    const d2 = join(dir, 'persist-sub');
    const s1 = new Store(d2, { persist: true });
    s1.register('p1');
    s1.addMessage({ from: 'a', to: 'p1', body: 'persisted-msg' });
    const s2 = new Store(d2, { persist: true });
    assert.ok(s2.isRegistered('p1'), '注册名应重载');
    assert.equal(s2.all().length, 0, '未开 --log 时历史窗重启清零');
  });

  test('transcript 损坏行被跳过不崩(其余保留)', () => {
    const d3 = join(dir, 'corrupt-sub');
    const s = new Store(d3, { persist: true, logFile: true });
    s.register('c1');
    s.addMessage({ from: 'a', to: 'c1', body: 'good-1' });
    s.addMessage({ from: 'a', to: 'c1', body: 'good-2' });
    // 人为插入一行坏 JSON, 模拟断电/半行写入
    appendFileSync(join(d3, 'transcript.jsonl'), '{"broken": tru\n');
    const s2 = new Store(d3, { persist: true, logFile: true });
    assert.ok(s2.isRegistered('c1'), '名字目录不受影响');
    const bodies = s2.all({ limit: 100 }).map((m) => m.body);
    assert.ok(bodies.includes('good-1') && bodies.includes('good-2'), '坏行只跳过自己, 好行全部读回');
  });
});
