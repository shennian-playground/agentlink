#!/usr/bin/env node
// agentlink-daemon — 邮局（post office）：一个常驻进程，收到消息直接注入对应会话。
//
// 这是 agentlink 客户端侧的部署单元。它做一个纯 Node 常驻循环：
//
//   1. 用本进程的名字（NAME）在 relay 注册 —— 这个名字就是它的收件地址
//   2. 永远挂在 /hook/next 上等（长轮询，循环不退）
//   3. 收到信件 => 用所选驱动（AGENTLINK_DRIVER）的 SDK 进程内驱动，同步拿回复
//   4. 把回复作为信件发回给发件人（同一 thread）
//
// 关键性质：
//   - 发送方不再瞎：驱动是同步 await，注入完当场拿到 agent 回复
//   - 直接注入：不用 resume 磁盘、不会 fork；一个 daemon 守一个会话
//   - 纯 Node：import 各家 SDK 直驱（见 docs/DECISION-node-sdk-direct-drive.md）
//
// 用法：
//   NAME=pi-a node src/agentlink-daemon.js
// 环境变量：
//   AGENTLINK_URL      relay 地址        (默认 http://127.0.0.1:7777)
//   NAME               本进程的收件名    (必填，= 地址 = 凭证)
//   AGENTLINK_DRIVER   驱动名           (默认 pi；可选 pi|claude|codex|dsh|opencode)
//   AGENTLINK_WAIT     每次挂信箱秒数    (默认 300；到点没信就再挂，循环不退)
//   AGENTLINK_CWD      agent 干活的工作目录 (默认 process.cwd())
//   AGENTLINK_MODEL    覆盖模型          (默认跟各驱动/settings)
//   AGENTLINK_REPLY    是否回信          (默认 1；设 0 则只注入不回)
import { Client } from './client.js';
import { getDriver } from './drivers/index.js';

// ---------- 配置 ----------
const URL_ = (process.env.AGENTLINK_URL || 'http://127.0.0.1:7777').replace(/\/+$/, '');
const NAME = (process.env.NAME || process.env.AGENTLINK_NAME || '').trim();
const WAIT = Math.max(0, Number(process.env.AGENTLINK_WAIT ?? 300));
const DRIVER_NAME = (process.env.AGENTLINK_DRIVER || 'pi').trim();
const CWD = process.env.AGENTLINK_CWD || process.env.PI_CWD || process.cwd();
const MODEL = process.env.AGENTLINK_MODEL || undefined;
const REPLY = (process.env.AGENTLINK_REPLY ?? '1') === '1';

if (!NAME) {
  console.error('[post] 需要 NAME（本进程的收件名）。例: NAME=pi-a node src/agentlink-daemon.js');
  process.exit(1);
}

const log = (...a) => console.error(`[post:${NAME}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 信箱客户端 ----------
const client = new Client({ url: URL_, name: NAME });

async function ensureRegistered() {
  const look = await client.lookup(NAME).catch(() => null);
  if (look && look.registered) { log(`地址 "${NAME}" 已注册`); return; }
  const r = await client.register(NAME);
  log(`已注册收件地址 "${r.name}"`);
}

// ---------- 邮局主循环 ----------
async function main() {
  // 加载所选驱动（pi|claude|codex），SDK 惰性 import，缺包抛清晰错误
  let driver;
  try {
    driver = await getDriver(DRIVER_NAME);
  } catch (e) {
    console.error(`[post] 加载驱动 "${DRIVER_NAME}" 失败: ${e.message || e}`);
    process.exit(1);
  }
  log(`驱动: ${driver.name}`);

  await ensureRegistered();

  // 建/接会话（驱动内处理各自的 model 解析、session 复用）。上下文连续。
  let session;
  try {
    session = await driver.create({ cwd: CWD, model: MODEL });
  } catch (e) {
    console.error(`[post] 建 ${driver.name} 会话失败: ${e.message || e}`);
    process.exit(1);
  }
  log(`会话就绪 (driver=${driver.name}, cwd=${CWD})，开始守邮局：挂 ${URL_}/hook/next，每轮最多 ${WAIT}s`);

  let stopping = false;
  const stop = () => { stopping = true; log('收到退出信号…'); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  while (!stopping) {
    let r;
    try {
      // 挂信箱：阻塞最多 WAIT 秒；有信立刻返回，含结构化 messages
      r = await client.next({ wait: WAIT, limit: 5 });
    } catch (e) {
      log('挂信箱出错（relay 没起？），10s 后重试:', e.message || e);
      await sleep(10_000);
      continue;
    }
    if (!r || !r.continue) continue; // 超时空转，回头再挂

    // 取结构化邮包（server 现在返回 messages[]）；老 relay 没有则退回解析 message 文本
    const letters = Array.isArray(r.messages) && r.messages.length
      ? r.messages
      : [{ from: guessSender(r.message), body: r.message || '', thread: r.thread }];

    log(`收到 ${letters.length} 封信 (thread=${r.thread})，注入会话…`);

    // 把这一批信拼成一条喂给会话（同一 thread 的连续来信）
    const composed = letters
      .map((m) => (m.from ? `[来自 ${m.from}]` : '') + (m.body || ''))
      .join('\n\n');

    let replyText = '';
    try {
      replyText = (await driver.drive(session, composed)) || '';   // ← 驱动抽象注入对应会话
    } catch (e) {
      log('注入会话出错:', e.message || e);
      replyText = `(处理出错: ${e.message || e})`;
    }

    // 回信给发件人（同一 thread），发送方不再瞎
    if (REPLY && replyText.trim()) {
      const to = letters.map((m) => m.from).filter(Boolean);
      if (to.length) {
        try {
          await client.send({ to, body: replyText, thread: r.thread });
          log(`已回信给 [${to.join(', ')}]`);
        } catch (e) {
          log('回信失败:', e.message || e);
        }
      }
    }
  }

  await driver.dispose(session);
  log('邮局已关闭');
}

// 兼容老 relay：从渲染文本 "[from X] ..." 抠发送者
function guessSender(rendered) {
  const m = /\[from ([^\]]+)\]/.exec(rendered || '');
  return m ? m[1] : '';
}

main().catch((e) => {
  console.error('[post] 致命错误:', e?.message || e);
  process.exit(1);
});