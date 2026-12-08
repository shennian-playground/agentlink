#!/usr/bin/env node
// agentlink-daemon — 一个"日夜在线"的 agent 守夜进程。
//
// 这是 agentlink 唤醒的【主动形态】(区别于 Pi 内部的 agent_before_settle 被动钩子):
// 一个纯 Node 常驻循环,永远挂在信箱上等,有消息就叫起 Pi 跑一轮(复用同一个 session)。
//
//   while (true) {
//     msg = 等信箱(/hook/next，最长 AGENTLINK_WAIT 秒)
//     if (msg) { await session.prompt(msg); 收集 Pi 的回复 }
//   }
//
// 为什么用 SDK:session 是个对象,prompt/messages/dispose 全暴露,自由度最高;
// 复用同一个 session => Pi 记得之前干过什么(像人接着聊)。
//
// 依赖:@earendil-works/pi-coding-agent(SDK)。它不在 agentlink 本地 node_modules 里,
// 而是 Pi 全局安装的那份 —— 通过 PI_SDK_PATH 或常见路径自动解析(见 resolveSdk())。
//
// 用法:
//   NAME=pi-a node src/agentlink-daemon.js
// 环境变量:
//   AGENTLINK_URL    relay 地址   (默认 http://127.0.0.1:7777)
//   NAME             本 agent 的名字(=地址=凭证,必填)
//   AGENTLINK_WAIT   每次挂信箱最长秒数(默认 300;到点没消息就再挂,循环不退)
//   PI_SDK_PATH      Pi SDK 的 index.js 绝对路径(不填则自动探测)
//   PI_CWD           Pi 干活的工作目录(默认 process.cwd())
import path from 'node:path';
import fs from 'node:fs';
import { Client } from './client.js';

// ---------- 配置 ----------
const URL_ = (process.env.AGENTLINK_URL || 'http://127.0.0.1:7777').replace(/\/+$/, '');
const NAME = (process.env.NAME || process.env.AGENTLINK_NAME || '').trim();
const WAIT = Math.max(0, Number(process.env.AGENTLINK_WAIT ?? 300));
const PI_CWD = process.env.PI_CWD || process.cwd();
const REPLY = (process.env.AGENTLINK_REPLY ?? '1') === '1'; // 收到消息后是否把 Pi 的回复发回给对方

if (!NAME) {
  console.error('[daemon] 需要 NAME(本 agent 的名字)。例: NAME=pi-a node src/agentlink-daemon.js');
  process.exit(1);
}

const log = (...a) => console.error(`[daemon:${NAME}]`, ...a);

// ---------- 解析 Pi SDK ----------
function resolveSdk() {
  const candidates = [];
  if (process.env.PI_SDK_PATH) candidates.push(process.env.PI_SDK_PATH);
  // Pi 全局安装的常见位置
  const roots = [
    '/usr/local/lib/node_modules/@agegr/pi-web/node_modules',
    '/usr/local/lib/node_modules',
    process.env.NODE_PATH,
  ].filter(Boolean);
  for (const r of roots) {
    candidates.push(path.join(r, '@earendil-works/pi-coding-agent/dist/index.js'));
  }
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  return null;
}

// ---------- 信箱客户端 ----------
const client = new Client({ url: URL_, name: NAME });

async function ensureRegistered() {
  const look = await client.lookup(NAME).catch(() => null);
  if (look && look.registered) {
    log(`名字 "${NAME}" 已注册,直接用`);
    return;
  }
  const r = await client.register(NAME);
  log(`已注册名字 "${r.name}"`);
}

// ---------- 主循环 ----------
async function main() {
  const sdkPath = resolveSdk();
  if (!sdkPath) {
    console.error('[daemon] 找不到 Pi SDK。设 PI_SDK_PATH 指向 .../pi-coding-agent/dist/index.js');
    process.exit(1);
  }
  log('加载 Pi SDK:', sdkPath);
  const { createAgentSession } = await import(sdkPath);

  await ensureRegistered();

  // 建一个 session 并【接上次】—— 复用上下文,Pi 记得之前干过什么
  const { session } = await createAgentSession({
    cwd: PI_CWD,
    continueSession: true,
  });
  log(`Pi session 就绪 (cwd=${PI_CWD})`);

  let stopping = false;
  const stop = () => { stopping = true; log('收到退出信号…'); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  log(`开始守夜:挂 ${URL_}/hook/next,每轮最多 ${WAIT}s。Ctrl+C 退出。`);

  while (!stopping) {
    let r;
    try {
      // 挂信箱:阻塞最多 WAIT 秒,有消息立刻返回 {continue:true,message}
      r = await client.next({ wait: WAIT });
    } catch (e) {
      log('挂信箱出错( relay 没起?),10s 后重试:', e.message || e);
      await sleep(10_000);
      continue;
    }

    if (!r || !r.continue || !r.message) continue; // 超时空转,回头再挂

    log(`收到消息 (thread=${r.thread}),交给 Pi 处理…`);
    let replyText = '';
    try {
      await session.prompt(r.message);          // ← 喂给 Pi,复用同一 session
      replyText = session.getLastAssistantText() || '';
    } catch (e) {
      log('Pi 处理出错:', e.message || e);
      replyText = `(Pi 处理出错: ${e.message || e})`;
    }

    // 可选:把 Pi 的回复发回信箱(thread 内回复,对方能收到)
    if (REPLY && replyText.trim()) {
      try {
        await client.send({ to: extractSender(r.message), body: replyText, thread: r.thread });
        log('已回信');
      } catch (e) {
        log('回信失败:', e.message || e);
      }
    }
  }

  session.dispose();
  log('已退出');
}

// 从 /hook/next 渲染的消息里提取发送者名字(格式: "[from pi-b] ...")
function extractSender(rendered) {
  const m = /\[from ([^\]]+)\]/.exec(rendered || '');
  return m ? m[1] : '';
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

main().catch((e) => {
  console.error('[daemon] 致命错误:', e?.message || e);
  process.exit(1);
});