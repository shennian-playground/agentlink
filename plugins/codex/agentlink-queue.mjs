#!/usr/bin/env node
// agentlink -> Codex 插件桥(插件支线)。
// 常驻连接 /plugin/next 接收发给本名字的消息, 用 Codex 原生 app-server 队列投递:
//   codex queue --thread <THREAD> --message <TEXT>
// 不写 Codex 的 session 文件(Codex 自己是唯一写者)。
//
// 用法:
//   AGENTLINK_NAME=codex-dev CODEX_THREAD=<线程 UUID 或精确名字> node plugins/codex/agentlink-queue.mjs
// Env:
//   AGENTLINK_URL    默认 http://127.0.0.1:7777
//   AGENTLINK_NAME   你的名字(控制台已登记/绑定) [必填]
//   CODEX_THREAD     Codex 会话 id/名字 [必填]
//   AGENTLINK_WAIT   每轮等待秒数, 默认 30
//   CODEX_BIN        codex 可执行文件, 默认 codex
import { runQueueBridge, formatIncoming, runCommand } from '../lib/bridge.js';

const NAME = (process.env.AGENTLINK_NAME || '').trim();
const THREAD = (process.env.CODEX_THREAD || '').trim();
const CODEX_BIN = process.env.CODEX_BIN || 'codex';
const RETRIES = Number(process.env.AGENTLINK_DELIVER_RETRIES ?? 3);
const RETRY_MS = Number(process.env.AGENTLINK_DELIVER_RETRY_MS ?? 400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!NAME || !THREAD) {
  console.error('[agentlink-codex] AGENTLINK_NAME and CODEX_THREAD are required');
  process.exit(2);
}

async function deliver(message) {
  const text = formatIncoming(message);
  let last = '';
  for (let attempt = 1; attempt <= Math.max(1, RETRIES); attempt++) {
    const r = await runCommand(CODEX_BIN, ['queue', '--thread', THREAD, '--message', text], { timeoutMs: 15000 });
    if (r.code === 0) {
      console.error(`[agentlink-codex] queued ${message.id || ''} -> thread ${THREAD}`);
      return;
    }
    last = `exit=${r.code} ${r.timedOut ? 'timeout ' : ''}${(r.stderr || r.stdout || r.error?.message || '').trim().slice(0, 300)}`;
    if (attempt < RETRIES) await sleep(RETRY_MS);
  }
  throw new Error(`codex queue failed: ${last}`);
}

await runQueueBridge({
  name: NAME,
  url: process.env.AGENTLINK_URL,
  wait: Number(process.env.AGENTLINK_WAIT ?? 30),
  log: (m) => console.error(`[agentlink-codex] ${m}`),
  onBatch: async (messages) => {
    for (const m of messages) {
      try { await deliver(m); } catch (e) { console.error(`[agentlink-codex] ${e.message}`); }
    }
  },
});
