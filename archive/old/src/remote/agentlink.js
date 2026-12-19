// FROZEN (2026-12-16): 跨网/旁路链已脱离主链,不再维护。单机内部(main)优先;需要时再从这里恢复。
#!/usr/bin/env node
// agentlink.js — 单机多 agent 信箱(主程序入口)。
// 逻辑在 src/agentlink-cli.js 的 runAgentlink();这里只解析 CLI 参数并转调。
// 也支持 --http PORT:开只读 HTTP 端点供 React 面板对接。

import { runAgentlink } from './agentlink-cli.js';

const argv = process.argv.slice(2);
const val = (n) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

await runAgentlink({
  agents: val('agents'),
  say: val('say'),
  rounds: val('rounds') ? Number(val('rounds')) : 1,
  pollMs: val('poll-ms') ? Number(val('poll-ms')) : 200,
  verbose: argv.includes('--verbose'),
  httpPort: val('http') ? Number(val('http')) : 0,
  relayUrl: process.env.AGENTLINK_URL,
}).catch((e) => {
  console.error('[agentlink] 致命错误:', e?.message || e);
  process.exit(1);
});
