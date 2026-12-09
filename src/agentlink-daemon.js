#!/usr/bin/env node
// agentlink-daemon — 邮局（post office）：一个常驻进程，收到消息直接注入对应会话。
//
// 这是 agentlink 客户端侧的部署单元。它做一个纯 Node 常驻循环：
//
//   1. 用本进程的名字（NAME）在 relay 注册 —— 这个名字就是它的收件地址
//   2. 永远挂在 /hook/next 上等（长轮询，循环不退）
//   3. 收到信件 => 用 Pi SDK 注入对应会话（session.prompt），同步拿回复
//   4. 把回复作为信件发回给发件人（同一 thread）
//
// 关键性质：
//   - 发送方不再瞎：session.prompt 是同步 await，注入完当场拿到 Pi 的回复
//   - 直接注入：不用 resume 磁盘、不会 fork；一个 daemon 守一个会话
//   - 纯 JS：Pi SDK 完整初始化后不加载任何 .node 原生模块（已验证），锁死环境也能跑
//
// 用法：
//   NAME=pi-a node src/agentlink-daemon.js
// 环境变量：
//   AGENTLINK_URL    relay 地址        (默认 http://127.0.0.1:7777)
//   NAME             本进程的收件名    (必填，= 地址 = 凭证)
//   AGENTLINK_WAIT   每次挂信箱秒数    (默认 300；到点没信就再挂，循环不退)
//   PI_SDK_PATH      Pi SDK index.js   (不填则自动探测全局安装位置)
//   PI_CWD           Pi 干活的工作目录 (默认 process.cwd())
//   AGENTLINK_REPLY  是否回信          (默认 1；设 0 则只注入不回)
import { Client } from './client.js';
import { probeSdk, readSdkVersion, sdkPkgPath, resolveSdkPath, BINDING } from './sdk-contract.js';

// ---------- 配置 ----------
const URL_ = (process.env.AGENTLINK_URL || 'http://127.0.0.1:7777').replace(/\/+$/, '');
const NAME = (process.env.NAME || process.env.AGENTLINK_NAME || '').trim();
const WAIT = Math.max(0, Number(process.env.AGENTLINK_WAIT ?? 300));
const PI_CWD = process.env.PI_CWD || process.cwd();
const REPLY = (process.env.AGENTLINK_REPLY ?? '1') === '1';

if (!NAME) {
  console.error('[post] 需要 NAME（本进程的收件名）。例: NAME=pi-a node src/agentlink-daemon.js');
  process.exit(1);
}

const log = (...a) => console.error(`[post:${NAME}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 解析 Pi SDK（纯 JS，无原生模块）----------
// SDK 路径解析已提到 sdk-contract.js（resolveSdkPath），version/doctor 复用同一份。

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
  const sdkPath = resolveSdkPath(process.env);
  if (!sdkPath) {
    console.error('[post] 找不到 Pi SDK。设 PI_SDK_PATH 指向 .../pi-coding-agent/dist/index.js');
    process.exit(1);
  }
  log('加载 Pi SDK:', sdkPath);
  const sdk = await import(sdkPath);

  // ---- SDK 契约探针：版本 + API 符号，不匹配就报警退出（避免跑一半崩）----
  const contract = probeSdk(sdk);
  const actualVer = readSdkVersion(sdkPkgPath(sdkPath));
  const expectedVer = process.env.AGENTLINK_SDK_EXPECTED || BINDING.expectedVersion;
  log(`Pi SDK 版本: ${actualVer ?? '未知'}（agentlink 绑定期望 ${expectedVer}）`);
  if (!contract.ok) {
    console.error(`[post] ⛔ SDK API 契约破裂！缺少导出: ${contract.missing.join(', ')}`);
    console.error(`        当前 SDK ${actualVer ?? '?'} 可能与本 agentlink 不兼容（期望 ${expectedVer}）。`);
    console.error(`        降级 SDK 或升级 agentlink；或设 AGENTLINK_SDK_SKIP_CONTRACT=1 强行跑。`);
    if (process.env.AGENTLINK_SDK_SKIP_CONTRACT !== '1') process.exit(1);
  } else if (actualVer && expectedVer && actualVer !== expectedVer) {
    log(`⚠️  SDK 版本 ${actualVer} ≠ 期望 ${expectedVer}（API 契约仍匹配，继续；升级后请跑 npm test 确认）`);
  } else {
    log('✅ SDK API 契约匹配');
  }

  const { createAgentSession, ModelRuntime, resolveCliModel } = sdk;

  await ensureRegistered();

  // 选模型（默认跟 settings；可用 PI_PROVIDER / PI_MODEL 覆盖）
  const modelRuntime = await ModelRuntime.create({ allowModelNetwork: false });
  const picked = resolveCliModel({
    cliProvider: process.env.PI_PROVIDER,
    cliModel: process.env.PI_MODEL,
    modelRuntime,
  });
  const model = picked.model; // undefined = 用 settings 默认
  log('模型:', model ? `${model.provider}/${model.id}` : '(settings 默认)');

  // 建/接会话。continueSession:true => 接该 cwd 最近会话，上下文连续
  const { session } = await createAgentSession({ model, cwd: PI_CWD, continueSession: true });
  log(`会话就绪 (cwd=${PI_CWD})，开始守邮局：挂 ${URL_}/hook/next，每轮最多 ${WAIT}s`);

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
      await session.prompt(composed);              // ← 直接注入对应会话
      replyText = session.getLastAssistantText() || '';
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

  session.dispose();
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