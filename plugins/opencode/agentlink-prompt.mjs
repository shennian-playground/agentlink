#!/usr/bin/env node
// agentlink -> OpenCode 插件桥(插件支线)。
// 长轮询 /plugin/next 取消息, 用 OpenCode 原生 CLI API 投进运行中的会话:
//   opencode api session.prompt --param sessionID=<id> -d '{"text":"...","delivery":"queue"}'
// (OpenCode 2.x, 见 harness-summit 参考; 不写 OpenCode 的 session/db 文件)
//
// 用法:
//   AGENTLINK_NAME=oc-dev OPENCODE_SESSION_ID=ses_xxx node plugins/opencode/agentlink-prompt.mjs
// Env:
//   AGENTLINK_URL        默认 http://127.0.0.1:7777
//   AGENTLINK_NAME       你的名字(控制台已登记/绑定) [必填]
//   OPENCODE_SESSION_ID  OpenCode 会话 id [必填]
//   AGENTLINK_WAIT       每轮长轮询秒数, 默认 30
//   OPENCODE_BIN         opencode 可执行文件, 默认 opencode
import { runQueueBridge, formatIncoming, runCommand } from '../lib/bridge.js';

const NAME = (process.env.AGENTLINK_NAME || '').trim();
const SESSION_ID = (process.env.OPENCODE_SESSION_ID || '').trim();
const OPENCODE_BIN = process.env.OPENCODE_BIN || 'opencode';
const RETRIES = Number(process.env.AGENTLINK_DELIVER_RETRIES ?? 3);
const RETRY_MS = Number(process.env.AGENTLINK_DELIVER_RETRY_MS ?? 400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!NAME || !SESSION_ID) {
  console.error('[agentlink-opencode] AGENTLINK_NAME and OPENCODE_SESSION_ID are required');
  process.exit(2);
}

async function deliver(message) {
  const text = formatIncoming(message);
  const payload = JSON.stringify({ text, delivery: 'queue' });
  const args = ['api', 'session.prompt', '--param', `sessionID=${SESSION_ID}`, '-d', payload];
  let last = '';
  for (let attempt = 1; attempt <= Math.max(1, RETRIES); attempt++) {
    const r = await runCommand(OPENCODE_BIN, args, { timeoutMs: 15000 });
    if (r.code === 0) {
      console.error(`[agentlink-opencode] prompted ${message.id || ''} -> session ${SESSION_ID}`);
      return;
    }
    last = `exit=${r.code} ${r.timedOut ? 'timeout ' : ''}${(r.stderr || r.stdout || r.error?.message || '').trim().slice(0, 300)}`;
    if (attempt < RETRIES) await sleep(RETRY_MS);
  }
  throw new Error(`opencode api session.prompt failed: ${last}`);
}

await runQueueBridge({
  name: NAME,
  url: process.env.AGENTLINK_URL,
  wait: Number(process.env.AGENTLINK_WAIT ?? 30),
  log: (m) => console.error(`[agentlink-opencode] ${m}`),
  onBatch: async (messages) => {
    for (const m of messages) {
      try { await deliver(m); } catch (e) { console.error(`[agentlink-opencode] ${e.message}`); }
    }
  },
});
