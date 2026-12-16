#!/usr/bin/env node
// agentlink-daemon — 邮局（post office）：一个常驻进程，收到消息直接注入对应会话。
//
// 这是 agentlink 客户端侧的部署单元。它做一个纯 Node 常驻循环：
//
//   1. 用本进程的名字（NAME）在 relay 注册 —— 这个名字就是它的收件地址
//   2. 永远挂在 /hook/next 上等（长轮询，循环不退）
//   3. 收到信件 => 用所选驱动（AGENTLINK_DRIVER）的 SDK 进程内驱动，把信注入会话
//   4. 完。不代发、不回信：回不回、怎么回全由 agent 自己调 MCP/CLI send_message 决定
//
// 关键性质：
//   - 只传话，不代答：daemon 是邮局不是替身。旧「同步拿回复并代发」模型已废除（默认关）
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
//   AGENTLINK_REPLY    是否代发回信      (默认 0=只注入不回；=1 才替身代发，旧错误模型，不推荐)
//
// 「可改」清单 —— 预设行为都从这里拨, 不改代码:
//   AGENTLINK_INSTRUCTION  预设提示词模板 (默认内置; 设 '' 则不加)
//   AGENTLINK_INSTRUCTION_FILE  用文件内容替换预设模板 (路径)
//   AGENTLINK_WAIT  挂信箱超时 (默认 300s; 调大 = 反应慢但更省 token)
//   AGENTLINK_REPLY  是否代发回信 (默认 0; =1 恢复旧同步代发模型)
//   AGENTLINK_ACK_APPLY  做完后是否自动回发 applied 双ACK 标记 (默认 0; =1 才代发)
//   AGENTLINK_CWD / AGENTLINK_MODEL / AGENTLINK_DRIVER  驱动/模型/工作目录
import { Client } from './client.js';
import { getDriver } from './drivers/index.js';
import { Supervisor } from './supervisor.js';
import { SupervisorChannel } from './supervisor-channel.js';
import { createServer } from 'node:http';
import { remoteHistorySource } from './history-source.js';
import { loadAndProbe } from './driver-contracts.js';

// ---------- 配置 ----------
const URL_ = (process.env.AGENTLINK_URL || 'http://127.0.0.1:7777').replace(/\/+$/, '');
const NAME = (process.env.NAME || process.env.AGENTLINK_NAME || '').trim();
const WAIT = Math.max(0, Number(process.env.AGENTLINK_WAIT ?? 300));
const DRIVER_NAME = (process.env.AGENTLINK_DRIVER || 'pi').trim();
const CWD = process.env.AGENTLINK_CWD || process.env.PI_CWD || process.cwd();
const MODEL = process.env.AGENTLINK_MODEL || undefined;
const REPLY = (process.env.AGENTLINK_REPLY ?? '0') === '1';
// 代发回信模式（旧错误同步模型，仅显式 opt-in 时生效）：
//   never（默认）：只注入不回。回信必须由 agent 自己调 send_message，系统只传话。
//   once：同 thread 代发第一轮（旧行为，防双 daemon 乒乓）。
//   always：每轮代发（最旧行为，需自己防循环）。
export const REPLY_MODE = (process.env.AGENTLINK_REPLY_MODE || (REPLY ? 'once' : 'never')).toLowerCase();
const ACK_APPLY = (process.env.AGENTLINK_ACK_APPLY ?? '0') === '1';

// ---------- 预设提示词模板 ----------
// 默认给接收方 agent 一套「信箱操作契约」: 怎么读信、做完怎么回 applied 标记、
// 怎么把长正文喂进会话。这是交接闭环能开箱即用的关键 —— 接收方不知道要回
// applied 标记, 面板就永远亮不了「做完 ✓」。
//

if (!NAME) {
  console.error('[post] 需要 NAME（本进程的收件名）。例: NAME=pi-a node src/agentlink-daemon.js');
  process.exit(1);
}

// 可改的地方 (不改代码, 全靠这些变量拨):
//   1. AGENTLINK_INSTRUCTION_FILE  整个模板换成你写的一份 (路径)
//   2. AGENTLINK_INSTRUCTION       追加/覆盖一段自定义指令 (与默认拼接)
//   3. AGENTLINK_INSTRUCTION=''    完全关闭预设 (agent 自己决定行为)
//   4. AGENTLINK_ACK_APPLY=1      开自动 applied 代发 (默认关: ACK 标记也必须由 agent 自己发)
//   5. AGENTLINK_REPLY=1           开同步代发回信 (默认关: 旧错误模型)
//   6. AGENTLINK_WAIT=600          挂信箱更久 (更少空轮, 更省 token, 反应更慢)
const path = await import('node:path');
const fs0 = await import('node:fs');
// 模板优先级: 用户显式指定 > 面板在 data/ 改过的版本 > 仓内默认模板
const DATA_DIR = process.env.AGENTLINK_DATA_DIR || path.join(process.cwd(), 'data');
const DATA_TPL = path.join(DATA_DIR, 'instruction-template.json');
const REPO_TPL = path.join(new URL('..', import.meta.url).pathname, 'templates', 'receiver-instruction.md');
const autoTpl = fs0.existsSync(DATA_TPL) ? DATA_TPL : (fs0.existsSync(REPO_TPL) ? REPO_TPL : '');
const INSTRUCTION_FILE = process.env.AGENTLINK_INSTRUCTION_FILE || autoTpl;
const INSTRUCTION_EXTRA = process.env.AGENTLINK_INSTRUCTION ?? '';
const DEFAULT_INSTRUCTION = `
你在 agentlink 信箱里，名字是 ${NAME}。来信会直接出现在你的上下文里。
想回就自己调 MCP 的 send_message（没有就用 CLI 的 send）发出去；不发，系统不会替你发。
不用等、不用轮询：有信我会推给你，没有你就去干别的。`;
const log = (...a) => console.error(`[post:${NAME}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let instruction = DEFAULT_INSTRUCTION;
if (INSTRUCTION_FILE) {
  try {
    const fs = await import('node:fs');
    instruction = fs.readFileSync(INSTRUCTION_FILE, 'utf8');
    log(`用 ${INSTRUCTION_FILE} 作为预设提示词模板`);
  } catch (e) { log('读取 instruction 文件失败, 用内置:', e.message); }
}
if (INSTRUCTION_EXTRA) instruction += '\n\n' + INSTRUCTION_EXTRA;

// ---------- 信箱客户端 ----------
const client = new Client({ url: URL_, name: NAME });

// 取驱动内部会话 id(claude sessionId / pi sessionFile / codex threadId / dsh __sessionId /
// opencode sessionID)。优先 driver.captureSessionId(session)(五家已实现), 缺时兜底常见字段。
function internalSessionId(driver, session) {
  try {
    if (typeof driver?.captureSessionId === 'function') {
      const v = driver.captureSessionId(session);
      if (v) return String(v);
    }
  } catch { /* 兜底走字段猜 */ }
  const cand = session?.sessionId || session?.sessionID || session?.threadId || session?.id || session?.__sessionId;
  return cand ? String(cand) : null;
}

// 把「模板 + 内部会话id + cwd」登记/刷新到 relay 的连接会话记录上。
// 注册(claim 名字)只在 ensureRegistered 做一次; 这里是建会话后/每轮 drive 后的感知同步。
async function syncConnectionSession(driver, session, why) {
  const sid = internalSessionId(driver, session);
  try {
    await client.touch({ agent: driver.name, sessionId: sid || undefined, cwd: CWD, status: 'active' });
    if (sid) log(`连接会话已同步 (${why}): 模板=${driver.name} 内部会话=${sid}`);
  } catch (e) {
    log(`连接会话同步失败 (${why}):`, e.message || e);
  }
}

async function ensureRegistered() {
  const look = await client.lookup(NAME).catch(() => null);
  if (look && look.registered) { log(`地址 "${NAME}" 已注册`); return; }
  const r = await client.register(NAME);
  log(`已注册收件地址 "${r.name}"`);
}

// ---------- 邮局主循环 ----------
async function main() {
  // 加载所选驱动（pi|claude|codex|dsh|opencode），SDK 惰性 import，缺包抛清晰错误
  let driver;
  try {
    driver = await getDriver(DRIVER_NAME);
    // SDK API 契约检查：升级改了导出符号就装好就报警，而不是跑一半崩
    await loadAndProbe(DRIVER_NAME);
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
  await syncConnectionSession(driver, session, '建会话后');
  // I17 同步在线: 活着就得刷心跳,否则 TTL(120s)一过被判离线、发信方被拒。
  // 空闲守着时没有 drive 后 touch,必须有定时保活(20s << TTL)。
  const keepalive = setInterval(() => {
    client.touch({ agent: driver.name, cwd: CWD, status: 'active' }).catch(() => {});
  }, 20_000);
  keepalive.unref?.();

  // ---- 可选:本地只读历史端点(供跨进程监管者拉历史)----
  // 默认不开;开则只绑 127.0.0.1,只有 GET /history?n=N,只读、不注入、不留痕。
  let historyServer = null;
  const histPort = Number(process.env.AGENTLINK_HISTORY_PORT || 0);
  if (histPort > 0) {
    historyServer = createServer(async (req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${histPort}`);
      if (req.method === 'GET' && url.pathname === '/history') {
        const n = Number(url.searchParams.get('n') || 20);
        try {
          const msgs = typeof driver.history === 'function' ? await driver.history(session, n) : [];
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ messages: Array.isArray(msgs) ? msgs : [] }));
        } catch (e) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: String(e.message || e) }));
        }
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise((r) => historyServer.listen(histPort, '127.0.0.1', r));
    log(`历史只读端点已开启: http://127.0.0.1:${histPort}/history?n=20`);
  }

  let stopping = false;
  const stop = () => { stopping = true; log('收到退出信号…'); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  // ---- 监工（可选）：定期查被监工会话的进展，零留痕 ----
  // 配置了同渠道变量(SUPERVISOR_BASE_URL/SUPERVISOR_MODEL 或 OPENAI_* 等价变量)才启用。
  // 机制：读被监工会话最近 N 条消息(纯读) → 同渠道重放前缀 → 直发 provider 判读 → 结果可选回传某个信箱名。
  // 全程不 drive **被监工**的会话，所以对它不留痕、不 fork；前缀不变 = 命中主线程 KV cache。
  //
  // 两种模式:
  //   self(默认)：监工 = 本 daemon 自己的会话（自监）
  //   watch     ：AGENTLINK_SUPERVISOR_TARGET_URL 指向另一个 daemon 的只读 /history 端点，
  //               本 daemon 就是**监管者 agent**；判读结果可 drive 进**自己的**会话去采取行动。
  let stopSupervisor = null;
  const supBase = process.env.SUPERVISOR_BASE_URL || process.env.OPENAI_BASE_URL || process.env.AGENTLINK_BASE_URL;
  const supModel = process.env.SUPERVISOR_MODEL || process.env.OPENAI_MODEL || process.env.AGENTLINK_MODEL;
  const supTarget = (process.env.AGENTLINK_SUPERVISOR_TARGET_URL || process.env.SUPERVISOR_TARGET_URL || '').trim();
  if (supBase && supModel) {
    try {
      const channel = new SupervisorChannel({
        baseUrl: supBase,
        apiKey: process.env.SUPERVISOR_API_KEY || process.env.OPENAI_API_KEY || process.env.AGENTLINK_API_KEY,
        model: supModel,
      });
      const supOpts = {
        driver,
        session,
        channel,
        historySize: Number(process.env.SUPERVISOR_HISTORY_SIZE ?? 20),
        strictModel: process.env.SUPERVISOR_STRICT_MODEL === '1',
      };
      if (process.env.SUPERVISOR_QUESTION) supOpts.question = process.env.SUPERVISOR_QUESTION;
      // watch 模式：历史来自被监工 daemon 的只读端点
      if (supTarget) {
        supOpts.historyProvider = remoteHistorySource(supTarget);
        supOpts.driver = null;
        supOpts.session = null;
      }
      const sup = new Supervisor(supOpts);
      const supTo = (process.env.AGENTLINK_SUPERVISOR_TO || '').trim();
      const supEvery = Math.max(30, Number(process.env.SUPERVISOR_INTERVAL ?? 300)) * 1000;
      // 监管者 agent 模式：把判读结果 drive 进**自己的**会话（被监工那边仍然零改动）
      const supFeed = (process.env.AGENTLINK_SUPERVISOR_FEED || '').trim();
      const supTargetName = (process.env.AGENTLINK_SUPERVISOR_TARGET_NAME || '').trim();
      stopSupervisor = sup.start(supEvery, async (result, err) => {
        if (err) { log('监工出错:', err.message || err); return; }
        if (result.modelWarning) log('⚠️', result.modelWarning);
        log(`监工判读: ${String(result.text).slice(0, 200)}`);
        if (supTo) {
          try {
            await client.send({ to: [supTo], body: `[监工] ${result.text}` });
          } catch (e) { log('监工结果回传失败:', e.message || e); }
        }
        if (supFeed) {
          // 只有监管者自己的会话被写入；被监工会话依旧零痕迹
          try {
            const prompt = supFeed
              .replace('{verdict}', result.text)
              .replace('{target}', supTargetName || '(未知)');
            await driver.drive(session, prompt);
            log('监工结论已注入监管者会话');
          } catch (e) { log('监工结论注入失败:', e.message || e); }
        }
      });
      log(`监工已启用（${supTarget ? 'watch 模式' : 'self 模式'}，每 ${supEvery / 1000}s，同渠道 ${supModel}）`);
    } catch (e) {
      log('监工启动失败:', e.message || e);
    }
  }

  // 已回过信的 thread 集合（REPLY_MODE=once 时用，防跨进程无限回信）。
  const repliedThreads = new Set();
  while (!stopping) {
    let r;
    try {
      // 挂信箱：阻塞最多 WAIT 秒；有信立刻返回，含结构化 messages
      r = await client.next({ wait: WAIT, limit: 5 });
    } catch (e) {
      log('连接 relay 出错（没起？），10s 后重试:', e.message || e);
      await sleep(10_000);
      continue;
    }
    if (!r || !r.continue) continue; // 无新信：事件还没到，继续挂着等事件（不是轮询）

    // 取结构化邮包（server 现在返回 messages[]）；老 relay 没有则退回解析 message 文本
    const letters = Array.isArray(r.messages) && r.messages.length
      ? r.messages
      : [{ from: guessSender(r.message), body: r.message || '', thread: r.thread }];

    log(`收到 ${letters.length} 封信 (thread=${r.thread})，注入会话…`);

    // 注入格式：只给最小标识（谁/哪条对话/哪封），正文原样。不拼任务书、不要求复述汇报。
    // 开头只附一句极短提醒（不用每次重灌全文契约；契约已在模板里，agent 自己知道）。
    const reminder = `[信箱 ${NAME}：想回就自己调 send_message 发，不回就不用管]`;
    const composed = reminder + '\n' + letters
      .map((m) => `[来自 ${m.from || '?'} thread=${m.thread || r.thread || ''} id=${m.id || ''}]\n${m.body || ''}`)
      .join('\n\n');

    let replyText = '';
    try {
      replyText = (await driver.drive(session, composed)) || '';   // ← 驱动抽象注入对应会话
      await syncConnectionSession(driver, session, 'drive 后');
    } catch (e) {
      log('注入会话出错:', e.message || e);
      replyText = `(处理出错: ${e.message || e})`;
    }

    // 代发回信（旧同步模型）：默认 REPLY_MODE=never 时永不触发。回信只能由 agent 自己调 send_message。
    // once 模式：同 thread 只回第一轮，后续往来只注入不回，防双 daemon 乒乓死循环。
    const threadKey = String(r.thread || '');
    const shouldReply = REPLY && replyText.trim() && (() => {
      if (REPLY_MODE === 'never') return false;
      if (REPLY_MODE === 'always') return true;
      // once（默认）
      if (threadKey && repliedThreads.has(threadKey)) {
        log(`thread ${threadKey} 已代发过一轮，本轮只注入不代发（REPLY_MODE=once 旧模型；当前推荐 REPLY_MODE=never 自己用 send_message 回）`);
        return false;
      }
      if (threadKey) repliedThreads.add(threadKey);
      return true;
    })();
    if (shouldReply) {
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

    // 自动代发 applied ACK（旧模型）：默认关。ACK 标记是一条普通消息，必须由 agent 自己发，daemon 不代发。
    if (ACK_APPLY) {
      for (const m of letters) {
        const idm = /msg_[a-z0-9_]+/.exec(String(m.body || ''));
        if (idm) {
          try {
            await fetch(`${URL_}/api/ack-apply`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', authorization: `Bearer ${NAME}` },
              body: JSON.stringify({ ack: idm[0] }),
            });
            log(`已回发 applied 双ACK 标记 -> ${idm[0]}`);
          } catch (e) {
            log('applied 标记回发失败(不影响主流程):', e.message || e);
          }
        }
      }
    }
  }

  stopSupervisor?.();
  if (historyServer) {
    await new Promise((r) => historyServer.close(r));
    log('历史只读端点已关闭');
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