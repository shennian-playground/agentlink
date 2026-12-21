#!/usr/bin/env node
// agentlink -> Claude Code 命令 hook(插件支线)。
// Claude Code 把 hook 事件 JSON 从 stdin 喂进来; 本脚本把事件转给 agentlink 的
// /hook/claude/{stop,prompt,start}, 把返回的 hook 输出 JSON 原样打到 stdout。
// Claude 进程自己是会话唯一写者; 本脚本只通过 hook 机制把队列消息喂成 Claude 输入。
//
// 安装(三个事件都用同一条命令, 事件名从 stdin 的 hook_event_name 读):
//   SessionStart / UserPromptSubmit / Stop:
//     AGENTLINK_URL=http://127.0.0.1:7777 AGENTLINK_NAME=<你的名字> node /path/plugins/claude/agentlink-hook.mjs
// Env:
//   AGENTLINK_URL           默认 http://127.0.0.1:7777
//   AGENTLINK_NAME          你的名字(控制台已登记/绑定); 不设 = 放行 {}
//   AGENTLINK_CLAUDE_WAIT   Stop 挂起等待秒数, 默认 60

const URL_ = (process.env.AGENTLINK_URL || 'http://127.0.0.1:7777').replace(/\/+$/, '');
const NAME = (process.env.AGENTLINK_NAME || '').trim();
const STOP_WAIT = Number(process.env.AGENTLINK_CLAUDE_WAIT ?? 60);

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

const MAP = {
  Stop: 'stop',
  stop: 'stop',
  UserPromptSubmit: 'prompt',
  prompt: 'prompt',
  SessionStart: 'start',
  start: 'start',
};

let out = {};
try {
  const raw = await readStdin();
  let input = {};
  try { input = raw.trim() ? JSON.parse(raw) : {}; } catch { input = {}; }
  const ev = String(input.hook_event_name || process.argv[2] || '');
  const endpoint = MAP[ev];
  if (NAME && endpoint) {
    const body = { ...input, name: NAME };
    if (endpoint === 'stop') body.wait = STOP_WAIT;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), endpoint === 'stop' ? (STOP_WAIT + 20) * 1000 : 15000);
    try {
      const res = await fetch(`${URL_}/hook/claude/${endpoint}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (res.ok) out = await res.json();
    } catch { /* relay 不在 → 放行 {} */ } finally { clearTimeout(timer); }
  }
} catch { out = {}; }
process.stdout.write(JSON.stringify(out ?? {}) + '\n');
process.exit(0);
