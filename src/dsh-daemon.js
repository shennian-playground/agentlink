#!/usr/bin/env node
// dsh-daemon — dsh 版邮局（post office）：一个常驻进程，收到消息注入 dsh web host 的会话。
//
// 范式：dsh web 是一个**常驻后端**（模型由它 profile 决定）。本 daemon 不 spawn dsh、
// 不解析事件流——通过 HTTP `/api/session/prompt` 把信投进会话（running=steer 打断 /
// idle=queue 唤醒），入队即返回。这是参考项目（a2a-mailbox、dsh-mesh）验证过的正解路。
// 详见 docs/EXPERIENCE-dsh-web-host-drive.md。
//
// 纯 Node 常驻循环：
//   1. 用本进程的名字（NAME）在 relay 注册 —— 这个名字就是它的收件地址
//   2. 永远挂在 /hook/next 上等（长轮询，循环不退）
//   3. 收到信件 => 通过 dsh web host 的 /api 注入会话（running=steer / idle=queue）
//   4. 入队即送达，不等回复（dsh 自己消化；要回信由 dsh 侧的 mesh 类插件负责）
//
// 用法：
//   NAME=dsh-a DSH_WEB_HOST=http://127.0.0.1:3080 DSH_TOKEN=<launch-token> node src/dsh-daemon.js
// 环境变量：
//   AGENTLINK_URL    relay 地址        (默认 http://127.0.0.1:7777)
//   NAME             本进程的收件名    (必填，= 地址 = 凭证)
//   AGENTLINK_WAIT   每次挂信箱秒数    (默认 300)
//   DSH_WEB_HOST     dsh web host 地址 (默认 http://127.0.0.1:3080)
//   DSH_TOKEN        launch token      (host 启动日志里的 ?token=...；有 DSH_COOKIE 可不填)
//   DSH_COOKIE       已缓存的 cookie   (可选；有就跳过换 cookie)
//   DSH_CWD          目标会话的 cwd    (默认 process.cwd()；按它匹配会话)
//   AGENTLINK_REPLY  是否回信          (默认 0；web host 路通常不回信——入队即送达)
import { Client } from './client.js';
import { createDshWeb } from './dsh-web-client.js';

// ---------- 配置 ----------
const URL_ = (process.env.AGENTLINK_URL || 'http://127.0.0.1:7777').replace(/\/+$/, '');
const NAME = (process.env.NAME || process.env.AGENTLINK_NAME || '').trim();
const WAIT = Math.max(0, Number(process.env.AGENTLINK_WAIT ?? 300));
const DSH_WEB_HOST = process.env.DSH_WEB_HOST || 'http://127.0.0.1:3080';
const DSH_TOKEN = process.env.DSH_TOKEN || '';
const DSH_COOKIE = process.env.DSH_COOKIE || '';
const DSH_CWD = process.env.DSH_CWD || process.cwd();
const REPLY = (process.env.AGENTLINK_REPLY ?? '0') === '1';

if (!NAME) {
  console.error('[dsh-post] 需要 NAME（本进程的收件名）。例: NAME=dsh-a node src/dsh-daemon.js');
  process.exit(1);
}

const log = (...a) => console.error(`[dsh-post:${NAME}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 信箱客户端 ----------
const client = new Client({ url: URL_, name: NAME });

// ---------- dsh web host 客户端 ----------
const dsh = createDshWeb({ host: DSH_WEB_HOST, token: DSH_TOKEN, cookie: DSH_COOKIE });

async function ensureRegistered() {
  const look = await client.lookup(NAME).catch(() => null);
  if (look && look.registered) { log(`地址 "${NAME}" 已注册`); return; }
  const r = await client.register(NAME);
  log(`已注册收件地址 "${r.name}"`);
}

// ---------- 邮局主循环 ----------
async function main() {
  await ensureRegistered();

  // 验证能连上 dsh web host（列一次会话，顺便换 cookie）
  try {
    const items = await dsh.listSessions();
    log(`已连上 dsh web host ${DSH_WEB_HOST}，可见 ${items.length} 个会话`);
  } catch (e) {
    log(`⚠️  连 dsh web host 失败（host 没起？token 过期？）: ${e.message}`);
    log('   将继续守信箱，投信时再重试。');
  }
  log(`开始守邮局：挂 ${URL_}/hook/next，每轮最多 ${WAIT}s（目标 cwd=${DSH_CWD}）`);

  let stopping = false;
  const stop = () => { stopping = true; log('收到退出信号…'); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  while (!stopping) {
    let r;
    try {
      r = await client.next({ wait: WAIT, limit: 5 }); // 阻塞最多 WAIT 秒
    } catch (e) {
      log('挂信箱出错（relay 没起？），10s 后重试:', e.message || e);
      await sleep(10_000);
      continue;
    }
    if (!r || !r.continue) continue; // 超时空转，回头再挂

    const letters = Array.isArray(r.messages) && r.messages.length
      ? r.messages
      : [{ from: guessSender(r.message), body: r.message || '', thread: r.thread }];

    log(`收到 ${letters.length} 封信 (thread=${r.thread})，注入 dsh 会话…`);

    // 同一 thread 的连续来信拼成一条注入
    const composed = letters
      .map((m) => (m.from ? `[来自 ${m.from}]` : '') + (m.body || ''))
      .join('\n\n');

    // 通过 dsh web host 的 /api 注入（running=steer 打断 / idle=queue 唤醒），入队即返回
    let injected = false;
    try {
      const out = await dsh.inject(composed, { cwd: DSH_CWD });
      if (out.ok) {
        log(`已注入会话 ${out.sessionId} (mode=${out.mode})`);
        injected = true;
      } else {
        log(`注入失败（不回信）: ${out.reason}`);
      }
    } catch (e) {
      // 内部出错只记日志，**绝不**把错误文本当回信发出去（否则污染发件人信箱）
      log('注入 dsh 出错（不回信）:', e.message || e);
    }

    // web host 路通常不回信（入队即送达，dsh 侧自己处理）。要回信需显式开 AGENTLINK_REPLY=1，
    // 且此时没有 dsh 的回复文本可发——只能发一个"已投递"回执。
    if (REPLY && injected) {
      const to = letters.map((m) => m.from).filter(Boolean);
      if (to.length) {
        try {
          await client.send({ to, body: `(已投递到 ${NAME} 的 dsh 会话)`, thread: r.thread });
          log(`已发投递回执给 [${to.join(', ')}]`);
        } catch (e) {
          log('回信失败:', e.message || e);
        }
      }
    }
  }

  log('邮局已关闭');
}

// 兼容老 relay：从渲染文本 "[from X] ..." 抠发送者
function guessSender(rendered) {
  const m = /\[from ([^\]]+)\]/.exec(rendered || '');
  return m ? m[1] : '';
}

main().catch((e) => {
  console.error('[dsh-post] 致命错误:', e?.message || e);
  process.exit(1);
});