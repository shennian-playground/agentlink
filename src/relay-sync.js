// 跨设备同步层:把单机多 agent 信箱接到中央 relay(可选,不在核心路径)。
//
// 单机模式(agentlink.js)零网络;只有设了 AGENTLINK_URL 才连 relay 同步。
// 复用 src/server.js 的 HTTP 长轮询协议 —— 本机 agent 的名字在 relay 注册,
// 收/发信走 relay,其他机器的 agent 也能收到。

import { Client } from './client.js';
import { MemoryMailbox } from './memory-mailbox.js';

export function makeRelaySync({ url, names, pollMs = 3000 }) {
  const client = new Client({ url, name: names[0] });
  for (const n of names.slice(1)) {
    client.register(n).catch(() => {});
  }
  const local = new MemoryMailbox();

  // 把本地信箱的信推到 relay
  async function pushOutbound() {
    for (const n of names) {
      const { messages } = local.drain(n);
      for (const m of messages) {
        if (m.from === n) {
          await client.send({ from: n, to: m.to ? [m.to] : [], body: m.body, thread: m.thread }).catch(() => {});
        }
      }
    }
  }

  // 从 relay 拉信塞进本地信箱
  async function pullInbound() {
    for (const n of names) {
      const r = await client.next({ wait: 0, limit: 50, name: n }).catch(() => null);
      if (r && Array.isArray(r.messages) && r.messages.length) {
        for (const m of r.messages) {
          local.send({ from: m.from, to: n, body: m.body, thread: m.thread });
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

  return { local, tick, start, stop, client };
}
