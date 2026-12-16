// FROZEN (2026-12-16): 跨网/旁路链已脱离主链,不再维护。单机内部(main)优先;需要时再从这里恢复。
// dsh-daemon.js — dsh 后台收信守护（边缘端，零依赖）。
//
// 范式：dsh 走 dsh-wake-relay 的 `/wake` 端点（不是裸 /api，也不是 sdk 子进程）。
// dsh-wake-relay 是跑在 dsh 宿主里的插件，用进程内方法（resolveAgent → followup → flush）
// 稳健驱动会话，再开一个本地 HTTP `/wake` 暴露给外部。agentlink daemon 调它，
// 投递语义（200=已投递+flush / 429=别重试 / 503=同 event_id 重试）由插件保证。
// 详见 docs/EXPERIENCE-dsh-web-host-drive.md、docs/reference-projects.md §8。
//
// 唤醒语义：mail 到来 → wake() 投到 dsh-wake-relay（200 即完成；503 幂等重试）。
// 投给 Pi 的语义（park/agentlink-daemon）见 agentlink-daemon.js 与 src/watch.js。
import { Client } from '../client.js';
import { createDshWake } from './dsh-wake-client.js';
import { createHash } from 'node:crypto';

const VERSION = '0.8.0';

export function createDshDaemon(opts = {}) {
  const {
    name,
    relayUrl = 'http://127.0.0.1:49188',
    dsh,          // 可选：createDshWake()（测试注入 mock；生产默认用真 wake-relay 自动发现）
    pollMs = 20_000,
    log = () => {},
  } = opts;

  if (!name) throw new Error('createDshDaemon: 必须给 name');
  // 地址用连字符（NAME_RE 不允许冒号）：dsh-<name>，如 dsh-main。发送方 to: 'dsh-main'。
  const key = `dsh-${name}`;
  const client = new Client({ url: relayUrl, name: key });
  const wakeClient = dsh || createDshWake(); // 未注入则生产用真 wake-relay（读 wake-endpoint.json）
  let running = false;
  let loop = null;

  // 一次性登记 NAME 到 RELAY（幂等：已注册会 409，忽略）。
  // I17: 注册即心跳（register 落 lastSeen=now)，守循环里每轮 tick 前再 touch 保活。
  async function enroll() {
    try {
      const look = await client.lookup(key).catch(() => null);
      if (look && look.registered) { await client.touch({}).catch(() => {}); log(`地址 ${key} 已注册`); return; }
      await client.register(key);
      log(`已登记 ${key}`);
    } catch (e) {
      if (e.status !== 409) throw e;
    }
  }

  // 取一批信（long-poll /hook/next）。没有则返回 []。
  async function nextMail() {
    try {
      const r = await client.next({ wait: 20, limit: 5 });
      const letters = Array.isArray(r.messages) && r.messages.length
        ? r.messages
        : (r.message ? [{ from: r.from || 'unknown', body: r.message }] : []);
      return letters;
    } catch (e) {
      if (e.status !== 204) log(`next 出错（relay 没起？）: ${e.message}`);
      return [];
    }
  }

  // 唤醒 dsh 会话（投信）。通过 dsh-wake-relay 的 /wake；503 时幂等重试。
  async function wake(mail, attempt = 0) {
    const text = typeof mail.body === 'string' && !mail.body.startsWith('RELAY')
      ? String(mail.body)
      : `【来自 RELAY 的邮件】from=${mail.from}\n${mail.body || ''}`;
    const reason = `MAIL_FROM_${String(mail.from || 'someone').toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
    // 幂等键：用内容 hash，503 重试带同一个 → 插件去重，不会重复投。
    const eventId = `agentlink-${createHash('sha1').update(text + (mail.id || '')).digest('hex').slice(0, 16)}`;
    const r = await wakeClient.wake({ text, reason, eventId });
    if (r.ok) {
      log(`已唤醒 dsh（HTTP ${r.status}，session=${r.sessionId || 'default'}）`);
      return r;
    }
    if (r.retryable && attempt < 2) {
      log(`投递失败（HTTP ${r.status} ${r.reason}），第 ${attempt + 1} 次重试（同 event_id 幂等）`);
      await new Promise((res) => setTimeout(res, 5000 * (attempt + 1)));
      return wake(mail, attempt + 1);
    }
    if (r.status === 429) log(`按策略丢弃（HTTP 429 ${r.reason}）——不重试`);
    else log(`投递未成功（HTTP ${r.status} ${r.reason || ''}）`);
    return r;
  }

  async function tick() {
    await client.touch({}).catch(() => {}); // I17 保活:守着就得在线
    const mails = await nextMail();
    for (const m of mails) {
      log(`收到信 from=${m.from} → 唤醒 dsh`);
      await wake(m);
    }
  }

  async function run() {
    if (running) return;
    await enroll();
    running = true;
    log(`收信循环启动（${key} @ ${relayUrl}，经 dsh-wake-relay /wake）`);
    loop = (async () => {
      while (running) {
        try { await tick(); } catch (e) { log(`tick 错误: ${e.message}`); }
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
  }

  function stop() { running = false; loop = null; }
  function status() { return { running, key }; }
  return { enroll, run, tick, wake, stop, status, key };
}