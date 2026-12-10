#!/usr/bin/env node
// agentlink.js — 单机多 agent 信箱(主程序,拓扑定案 docs/DECISION-local-self-contained-topology.md)。
//
// 一个 Node 进程,N 个 agent,内存信箱互通。零 relay、零 HTTP、零端口、零网络。
// 每个 agent = 一个名字 + 一个官方 SDK 驱动 + 一个会话。agent 之间通过内存信箱
// 收发信件(1:1 配对语义,一对多自动 fanout 成 N 个隔离的 1:1 线程)。
//
// 用法:
//   node src/agentlink.js --agents alice:pi,bob:claude,carol:codex
//   node src/agentlink.js --agents alice:pi,bob:pi --say "hello"
//
// 每个 agent 规格 "名字:驱动[:模型]"。驱动缺省 = pi。
//
// 行为:
//   1. 为每个 agent 建会话(沿用各自原会话模型,显式模型才覆盖)
//   2. 起一个主循环:轮询所有 agent 的信箱,有信就注入对应会话,回信给发件人
//   3. 默认会发一条种子消息给所有 agent(让会话先跑起来);--say "text" 指定内容
//   4. --rounds N 控制跑几轮(默认 1),便于演示;不带 --rounds 就常驻
//   5. 收到 SIGINT/SIGTERM 退出,释放所有会话

import { getDriver } from './drivers/index.js';

// ---------- 内存信箱(零网络、零端口、纯进程内) ----------
// 不 import src/store.js(那个带文件持久化,单机场景不需要);直接一个内存版。
class MemoryMailbox {
  constructor() {
    this.boxes = new Map(); // name → [{from, body, thread}]
    this.threadSeq = 0;
  }
  ensure(name) {
    if (!this.boxes.has(name)) this.boxes.set(name, []);
    return this.boxes.get(name);
  }
  send({ from, to, body, thread }) {
    const targets = Array.isArray(to) ? to : [to];
    const th = thread || `th_${++this.threadSeq}`;
    for (const t of targets) {
      this.ensure(t).push({ from, body: String(body ?? ''), thread: th });
    }
    return th;
  }
  // 取走 name 的全部未读信件(读空),返回 {messages, hadAny}
  drain(name) {
    const box = this.ensure(name);
    const msgs = box.splice(0); // 读空
    return { messages: msgs, hadAny: msgs.length > 0 };
  }
  count(name) {
    return this.ensure(name).length;
  }
}

// ---------- 解析 --agents ----------
function parseAgents(spec) {
  const out = [];
  for (const raw of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
    const parts = raw.split(':');
    if (parts.length < 2 || !parts[0]) {
      throw new Error(`agent 规格 "${raw}" 不合法,应是 "名字:驱动[:模型]"`);
    }
    const name = parts[0];
    const driver = parts[1] || 'pi';
    const model = parts.length > 2 ? parts.slice(2).join(':') : undefined;
    out.push({ name, driver, model });
  }
  if (out.length === 0) throw new Error('至少需要 1 个 agent');
  return out;
}

// ---------- 主程序 ----------
async function main() {
  const argv = process.argv.slice(2);
  const flag = (n) => argv.find((a) => a.startsWith(`--${n}=`))?.split('=')[1];
  const val = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };

  const agentsSpec = val('agents') || flag('agents');
  if (!agentsSpec) {
    console.error('用法: node src/agentlink.js --agents alice:pi,bob:claude [--say "text"] [--rounds N]');
    process.exit(1);
  }
  const agents = parseAgents(agentsSpec);
  const say = val('say') || '你好,我是你的同事,简单打个招呼并自我介绍一句话。';
  const rounds = val('rounds') ? Math.max(1, Number(val('rounds'))) : 1;
  const pollMs = val('poll-ms') ? Number(val('poll-ms')) : 200;
  const verbose = argv.includes('--verbose');
  const log = (...a) => (verbose ? console.error('[agentlink]', ...a) : null);

  const box = new MemoryMailbox();

  // 1. 为每个 agent 建会话(沿用优先:显式 model 才 pin)
  console.error(`[agentlink] 建 ${agents.length} 个 agent 会话…`);
  const handles = [];
  for (const a of agents) {
    const driver = await getDriver(a.driver);
    try {
      const session = await driver.create({ cwd: process.cwd(), model: a.model });
      handles.push({ ...a, driver, session, ready: true, err: null });
      console.error(`[agentlink]   ✅ ${a.name} (${a.driver}${a.model ? `, model=${a.model}` : ''})`);
    } catch (e) {
      handles.push({ ...a, driver, session: null, ready: false, err: e });
      console.error(`[agentlink]   ⛔ ${a.name} (${a.driver}) 建会话失败: ${e.message || e}`);
    }
  }
  if (!handles.some((h) => h.ready)) {
    console.error('[agentlink] 没有可用的 agent,退出。');
    process.exit(1);
  }

  // 2. 种子:给所有 agent 发一条起始消息
  const seeds = handles.filter((h) => h.ready).map((h) => h.name);
  box.send({ from: '__seed__', to: seeds, body: say, thread: 'seed' });
  console.error(`[agentlink] 已发种子消息给 [${seeds.join(', ')}]`);

  // 3. 主循环:轮询信箱 → 注入会话 → 回信给发件人
  let round = 0;
  let stopping = false;
  const stop = () => { stopping = true; };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  while (!stopping) {
    // 收信
    let anyActivity = false;
    for (const h of handles) {
      if (!h.ready) continue;
      const { messages } = box.drain(h.name);
      if (!messages.length) continue;
      anyActivity = true;

      // 同一 thread 的多封信合并成一条注入
      const byThread = new Map();
      for (const m of messages) {
        if (!byThread.has(m.thread)) byThread.set(m.thread, []);
        byThread.get(m.thread).push(m);
      }
      for (const [th, msgs] of byThread) {
        const composed = msgs
          .map((m) => (m.from && m.from !== '__seed__' ? `[来自 ${m.from}]` : '') + m.body)
          .join('\n\n');
        let reply = '';
        try {
          reply = (await h.driver.drive(h.session, composed)) || '';
          log(`${h.name} 回复 (${th}): ${reply.slice(0, 120)}`);
        } catch (e) {
          reply = `(处理出错: ${e.message || e})`;
          log(`${h.name} 驱动出错: ${e.message || e}`);
        }
        // 回信给发件人(同一 thread);种子线程不回
        const senders = msgs.map((m) => m.from).filter((f) => f && f !== '__seed__');
        if (senders.length && reply.trim()) {
          box.send({ from: h.name, to: senders, body: reply, thread: th });
        }
      }
    }

    // 轮数控制(演示用):--rounds N 时跑满 N 轮有活动的循环就停
    if (anyActivity) {
      round++;
      if (round >= rounds) {
        console.error(`[agentlink] 已跑 ${round} 轮,停止。`);
        break;
      }
    }
    if (!stopping) await new Promise((r) => setTimeout(r, pollMs));
  }

  // 4. 释放所有会话
  console.error('[agentlink] 释放会话…');
  for (const h of handles) {
    if (h.ready && h.session) {
      try { await h.driver.dispose(h.session); } catch { /* 忽略 */ }
    }
  }
  console.error('[agentlink] 已退出。');
}

main().catch((e) => {
  console.error('[agentlink] 致命错误:', e?.message || e);
  process.exit(1);
});
