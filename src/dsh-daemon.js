#!/usr/bin/env node
// dsh-daemon — dsh 版邮局（post office）：一个常驻进程，收到消息驱动一个常驻 dsh 会话。
//
// 跟 agentlink-daemon.js（Pi 版）同构，区别只在驱动方式：
//   - Pi 版：进程内 SDK，session.prompt() 同步拿回复
//   - dsh 版：spawn `dsh --profile sdk` 常驻子进程，走 stdio JSON-RPC，正文从
//     session.event 通知流里抽（session/prompt 只回 messageId）
//
// 纯 Node 常驻循环：
//   1. 用本进程的名字（NAME）在 relay 注册 —— 这个名字就是它的收件地址
//   2. spawn 一个常驻 dsh（JSON-RPC 服务模式），initialize 握手
//   3. 永远挂在 /hook/next 上等（长轮询，循环不退）
//   4. 收到信件 => session/prompt 注入 dsh 会话，等 assistant/message 通知，抽正文
//   5. 把回复作为信件发回给发件人（同一 thread）
//
// 用法：
//   NAME=dsh-a node src/dsh-daemon.js
// 环境变量：
//   AGENTLINK_URL    relay 地址        (默认 http://127.0.0.1:7777)
//   NAME             本进程的收件名    (必填，= 地址 = 凭证)
//   AGENTLINK_WAIT   每次挂信箱秒数    (默认 300)
//   DSH_BIN          dsh 可执行        (默认 /usr/local/bin/dsh)
//   DSH_PROFILE      dsh profile       (默认 sdk —— 挂 jsonrpc-server 那个)
//   DSH_CWD          dsh 干活的工作目录 (默认 process.cwd())
//   DSH_PROVIDER     模型 provider 路由名 (默认 cpa)
//   DSH_MODEL        模型 id           (默认 glm-4.5-flash)
//   DSH_TURN_MS      等一轮回复的超时  (默认 120000ms)
//   AGENTLINK_REPLY  是否回信          (默认 1)
import { Client } from './client.js';
import { startDshRpc } from './dsh-rpc-client.js';

// ---------- 配置 ----------
const URL_ = (process.env.AGENTLINK_URL || 'http://127.0.0.1:7777').replace(/\/+$/, '');
const NAME = (process.env.NAME || process.env.AGENTLINK_NAME || '').trim();
const WAIT = Math.max(0, Number(process.env.AGENTLINK_WAIT ?? 300));
const DSH_BIN = process.env.DSH_BIN || '/usr/local/bin/dsh';
const DSH_PROFILE = process.env.DSH_PROFILE || 'sdk';
const DSH_CWD = process.env.DSH_CWD || process.cwd();
const DSH_PROVIDER = process.env.DSH_PROVIDER || 'cpa';
const DSH_MODEL = process.env.DSH_MODEL || 'glm-4.5-flash';
const DSH_TURN_MS = Math.max(1000, Number(process.env.DSH_TURN_MS ?? 120000));
const REPLY = (process.env.AGENTLINK_REPLY ?? '1') === '1';

if (!NAME) {
  console.error('[dsh-post] 需要 NAME（本进程的收件名）。例: NAME=dsh-a node src/dsh-daemon.js');
  process.exit(1);
}

const log = (...a) => console.error(`[dsh-post:${NAME}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 信箱客户端 ----------
const client = new Client({ url: URL_, name: NAME });

async function ensureRegistered() {
  const look = await client.lookup(NAME).catch(() => null);
  if (look && look.registered) { log(`地址 "${NAME}" 已注册`); return; }
  const r = await client.register(NAME);
  log(`已注册收件地址 "${r.name}"`);
}

// ---------- 驱动一轮 dsh：prompt → 抽 assistant/message 正文 ----------
// session/prompt 只回 {messageId}；正文走 session.event 通知，抽 type:'text' 块。
// 注：daemon 启动时 session/resume(NAME) 已接上 persisted session，之后终身复用同一个
//     in-memory session，不再重复 create。绝不删 session.lock——那是内核 flock，删了会破坏排他。
async function promptDsh(dsh, sessionId, text) {
  return await dsh.request('session/prompt', {
    sessionId,
    contentBlocks: [{ type: 'text', text }],
  });
}

async function driveTurn(dsh, sessionId, text) {
  await promptDsh(dsh, sessionId, text);
  let assistant = '';
  const deadline = Date.now() + DSH_TURN_MS;
  while (Date.now() < deadline) {
    const n = await dsh.nextNotification(undefined, Math.min(30_000, deadline - Date.now()));
    if (!n) break; // 超时
    if (n.method === 'session.event' && n.params?.event?.type === 'assistant/message') {
      const content = n.params.event.data?.message?.content ?? [];
      for (const block of content) {
        if (block.type === 'text' && block.text) assistant += block.text; // 只取正文，忽略 reasoning
      }
    }
    // 回合结束（completed/refused/...）就收工
    if (n.method === 'session.event' && n.params?.event?.type === 'turn/end') break;
  }
  return assistant.trim();
}

// ---------- 邮局主循环 ----------
async function main() {
  await ensureRegistered();

  // spawn 一个常驻 dsh（JSON-RPC 服务模式），initialize 握手
  // 用 --patch 指到 cpa 网关（glm-4.5-flash）；patch 由环境/默认给出
  const dsh = startDshRpc({
    dshBin: DSH_BIN,
    profile: DSH_PROFILE,
    cwd: DSH_CWD,
    provider: DSH_PROVIDER,
    model: DSH_MODEL,
  });
  dsh.proc.on('exit', (code, sig) => log(`dsh 进程退出 code=${code} sig=${sig}`));

  const init = await dsh.request('initialize', {
    cwd: DSH_CWD, provider: DSH_PROVIDER, model: DSH_MODEL,
  });
  log('dsh 就绪:', init?.serverInfo?.name ?? '(unknown)',
      `(${DSH_PROVIDER}/${DSH_MODEL}, cwd=${DSH_CWD})`);

  // 接上已有会话（sessionId=NAME）。若磁盘上已有同名 session（上轮残留/重启），
  // 直接 prompt 会报 "already exists"；先 resume 接上，接不上（新名字）也不碍事——
  // 后续 session/prompt 会创建。这保证 daemon 重启后上下文连续。
  try {
    await dsh.request('session/resume', { sessionId: NAME });
    log(`已接上会话 ${NAME}（若有历史则上下文连续）`);
  } catch (e) {
    log(`会话 ${NAME} 尚不存在（首次启动，将由首次 prompt 创建）`);
  }
  log(`开始守邮局：挂 ${URL_}/hook/next，每轮最多 ${WAIT}s`);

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

    // 同一 thread 的连续来信拼成一条喂给 dsh
    const composed = letters
      .map((m) => (m.from ? `[来自 ${m.from}]` : '') + (m.body || ''))
      .join('\n\n');

    let replyText = '';
    let failed = false;
    try {
      replyText = await driveTurn(dsh, NAME, composed); // sessionId 用 NAME（一 daemon 一会话）
    } catch (e) {
      // 内部出错只记日志，**绝不**把错误文本当回信发出去（否则污染发件人信箱）。
      log('注入 dsh 出错（不回信）:', e.message || e);
      failed = true;
    }

    if (REPLY && !failed && replyText) {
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

  dsh.dispose();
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