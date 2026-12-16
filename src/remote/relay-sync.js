// FROZEN (2026-12-16): 跨网/旁路链已脱离主链,不再维护。单机内部(main)优先;需要时再从这里恢复。
// 跨设备同步层:把单机多 agent 信箱接到中央 relay(可选,不在核心路径)。
//
// 单机模式(agentlink.js)零网络;只有设了 AGENTLINK_URL 才连 relay 同步。
// 复用 src/server.js 的 HTTP 长轮询协议 —— 本机 agent 的名字在 relay 注册,
// 收/发信走 relay,其他机器的 agent 也能收到。

import { Client } from '../client.js';
import { MemoryMailbox } from './memory-mailbox.js';

export function makeRelaySync({ url, names, pollMs = 3000 }) {
  const local = new MemoryMailbox();

  // —— 本地信箱推出去:把本机各名字**发出的**信,用该名字身份推到 relay ——
  async function pushOutbound() {
    for (const n of names) {
      const outbox = local.sentBy(n); // 该名字发出的信(不清空,查全部)
      if (!outbox.length) continue;
      const me = new Client({ url: url.replace(/\/+$/, ''), name: n });
      await me.register(n).catch(() => {});
      for (const m of outbox) {
        const to = Array.isArray(m.to) ? m.to : (m.to ? [m.to] : []);
        if (to.length) {
          await me.send({ to, body: m.body, thread: m.thread }).catch((e) => {
            console.error(`[relay-sync] 推 ${n} 的信给 ${to.join(',')} 失败:`, e.message || e);
          });
        }
      }
    }
  }

  // 从 relay 拉信塞进本地信箱(每个名字各自的 inbox)
  async function pullInbound() {
    for (const n of names) {
      const me = new Client({ url: url.replace(/\/+$/, ''), name: n });
      const r = await me.inbox({ limit: 50 }).catch(() => null);
      if (r && Array.isArray(r.messages) && r.messages.length) {
        for (const m of r.messages) {
          local.send({ from: m.from, to: n, body: m.body, thread: m.thread });
          await me.ack([m.id]).catch(() => {});
        }
      }
    }
  }

  async function tick() {
    await pushOutbound();
    await pullInbound();
  }

  let timer = null;
  let stopping = false;

  function start(intervalMs = pollMs) {
    stopping = false;
    const loop = async () => {
      if (stopping) return;
      try { await tick(); } catch (e) { console.error('[relay-sync]', e.message || e); }
      if (!stopping) timer = setTimeout(loop, intervalMs);
    };
    loop();
  }

  function stop() {
    stopping = true;
    if (timer) clearTimeout(timer);
  }

  return { local, tick, start, stop };
}
