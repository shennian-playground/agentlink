// FROZEN (2026-12-16): 跨网/旁路链已脱离主链,不再维护。单机内部(main)优先;需要时再从这里恢复。
// dsh-wake-client.js — 通过 dsh-wake-relay 插件的 `/wake` 端点唤醒 dsh 会话（边缘端，零依赖）。
//
// 范式：dsh-wake-relay 是一个跑在 dsh 宿主里的插件，它用**进程内方法**（resolveAgent →
// followup → flush）稳健驱动会话，再开一个本地 HTTP `/wake` 端点暴露给外部进程。
// agentlink daemon 调这个 `/wake`，就等于"外部进程唤醒 dsh 会话"——投递语义、幂等、
// 限流、服务发现全由插件做好。详见 docs/EXPERIENCE-dsh-web-host-drive.md 与
// docs/reference-projects.md §8。
//
// 服务发现：插件把 {port, token, sessionId, ...} 写进 `$DSH_HOME/wake-endpoint.json`，
//           客户端读它自动发现，不用手抄端口/token。
//
// 投递语义（这是它比裸 /api 干净的地方）：
//   200 = 已投递并 flush（完成）
//   429 = duplicate/cooldown/burst，按策略丢弃（**不要重试**）
//   503 = 什么都没记录（**同 event_id 可重试**，幂等，7 天去重窗口）
//   401/400 = token 错 / 格式错（修调用方）
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const dshHome = () => process.env.DSH_HOME || join(homedir(), '.dsh');

/**
 * 从 `$DSH_HOME/wake-endpoint.json` 读服务发现信息（{port, token, sessionId, ...}）。
 * @param {string} [home] DSH_HOME（默认 ~/.dsh）
 * @returns {{port:number, token:string, sessionId:string}}
 */
export function readWakeEndpoint(home = dshHome()) {
  const p = join(home, 'wake-endpoint.json');
  if (!existsSync(p)) {
    const e = new Error(`wake-endpoint.json 不存在（dsh-wake-relay 插件没装或 host 没起）: ${p}`);
    e.code = 'no_endpoint';
    throw e;
  }
  const raw = JSON.parse(readFileSync(p, 'utf8'));
  if (!raw || !raw.port) {
    const e = new Error('wake-endpoint.json 没有有效 port（host 没起或插件没加载）');
    e.code = 'no_endpoint';
    throw e;
  }
  return raw;
}

/**
 * @param {object} o
 * @param {string} [o.host]       dsh-wake-relay 地址（默认按 wake-endpoint.json 自动发现）
 * @param {number} [o.port]       显式端口（覆盖 wake-endpoint.json）
 * @param {string} [o.token]      显式 token（覆盖 wake-endpoint.json）
 * @param {string} [o.sessionId]  默认目标会话（请求不带 session 时用；也可每次带）
 * @param {number} [o.timeoutMs]  单次投递超时（默认 15000）
 */
export function createDshWake({ host, port, token, sessionId, timeoutMs = 15_000 } = {}) {
  // host 未显式给就从 wake-endpoint.json 发现（端口/token 同理）
  let ep = null;
  if (host || port || token) {
    ep = { port: port ?? (host ? new URL(host).port || 80 : undefined), token: token ?? '', sessionId: sessionId ?? '' };
    if (host && !port) ep.port = new URL(host).port || 80;
  }

  /** 确保有 endpoint（显式给了就用，否则从 wake-endpoint.json 发现） */
  function ensureEndpoint() {
    if (ep && ep.port) return ep;
    const discovered = readWakeEndpoint();
    ep = {
      port: port ?? discovered.port,
      token: token ?? discovered.token ?? '',
      sessionId: sessionId ?? discovered.sessionId ?? '',
    };
    return ep;
  }

  /** POST 一个 wake 事件。返回 {status, ok, retryable, body}。 */
  async function postWake(event) {
    const endpoint = ensureEndpoint();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`http://127.0.0.1:${endpoint.port}/wake`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'x-wake-token': endpoint.token,
        },
        body: JSON.stringify(event),
        signal: controller.signal,
      });
      const body = await res.json().catch(() => ({}));
      return { status: res.status, ok: res.status === 200, retryable: res.status === 503, body };
    } catch (e) {
      const reason = e?.name === 'AbortError' ? 'timeout' : 'unreachable';
      return { status: 0, ok: false, retryable: true, body: { reason } };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 唤醒 dsh 会话（agentlink daemon 投信的主入口）。
   * @param {object} o
   * @param {string} o.text     注入的文本（整条消息，替代模板，≤2000 字）
   * @param {string} [o.reason] 触发原因（如 MAIL_FROM_ALICE；per-reason 冷却用它）
   * @param {string} [o.session]目标会话 id（不填用 endpoint 默认绑定）
   * @param {string} [o.eventId]幂等键（不填自动生成；503 重试要带同一个）
   * @returns {Promise<{ok:boolean, retryable:boolean, status:number, sessionId?:string, reason?:string}>}
   */
  async function wake({ text, reason = 'MAIL', session, eventId } = {}) {
    const endpoint = ensureEndpoint();
    const event = {
      event_id: eventId || `agentlink-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      kind: 'mail',
      reason,
      text: String(text ?? ''),
    };
    const sid = session || endpoint.sessionId;
    if (sid) event.session = sid;
    const r = await postWake(event);
    return {
      ok: r.ok,
      retryable: r.retryable,
      status: r.status,
      sessionId: r.body?.sessionId,
      reason: r.body?.reason,
    };
  }

  /** 健康检查（公开，无 token）。返回 {ok, sessionId, inflight, seen, lastWakeAt} */
  async function health() {
    const endpoint = ensureEndpoint();
    const res = await fetch(`http://127.0.0.1:${endpoint.port}/health`);
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }

  return { wake, health, _endpoint: ensureEndpoint };
}