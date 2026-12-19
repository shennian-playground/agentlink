/**
 * agentlink -> Pi in-process plugin (插件支线).
 *
 * 单写者原则: 这个扩展跑在拥有该 Pi 会话的进程里。agentlink 从不打开/写入
 * sessionFile; 它只把发给本名字的消息排进自己的队列。本扩展长轮询
 * /plugin/next 取件, 用 pi.sendMessage(...) 把消息喂进本进程的会话 ——
 * 所以会话仍只有一个写者(本 Pi 进程), 不会出现 stale leaf / 时间逆转。
 *
 * 认名(谁能知道"我是哪个名字"):
 *   控制台(admin)负责把 名字 ↔ 会话(sessionId/sessionFile) 绑定好。
 *   扩展在自己的 session_start 里拿 ctx.sessionManager 的 sessionId/sessionFile,
 *   向 relay 只读接口 GET /api/sessions 对照绑定表算出自己的名字 ——
 *   不注册、不改绑定、不靠会话 id 请求头。若设了 AGENTLINK_NAME 环境变量则优先用它。
 *
 * 没打开时: 没有扩展在轮询, 消息留在 agentlink 队列(pending.json 落盘),
 * 下次 Pi 打开/重载并加载本扩展后立即补投。
 *
 * 安装: 拷到 ~/.pi/agent/extensions/agentlink.js (或 pi -e 加载)
 * 环境变量:
 *   AGENTLINK_URL   默认 http://127.0.0.1:7777
 *   AGENTLINK_NAME  可选: 显式指定名字; 不设则按控制台绑定自动认名
 *   AGENTLINK_WAIT  每轮长轮询秒数, 默认 30 (0 = 不等待, 仅取存量)
 */

const URL_ = (process.env.AGENTLINK_URL || "http://127.0.0.1:7777").replace(/\/+$/, "");
const ENV_NAME = (process.env.AGENTLINK_NAME || "").trim();
const WAIT = Number.isFinite(Number(process.env.AGENTLINK_WAIT)) ? Number(process.env.AGENTLINK_WAIT) : 30;
const RECONNECT_MS = 2000;
const RESOLVE_RETRY_MS = 2000;
const MESSAGE_TYPE = "agentlink";

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function render(name, messages, showReminder) {
  const lines = messages.map((m) => {
    const meta = `[来自 ${m.from || "?"}${m.thread ? ` thread=${m.thread}` : ""}]`;
    return `${meta}\n${m.body || ""}`;
  });
  const body = lines.join("\n\n");
  if (!showReminder) return body;
  const reminder =
    `[agentlink ${name}: 想回就自己调 send_message(from:"${name}",to,body)，不回就不用管]`;
  return `${reminder}\n${body}`;
}

async function fetchNext(name, wait, signal) {
  const res = await fetch(`${URL_}/plugin/next`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, wait, limit: 5 }),
    signal,
  });
  // 404=名字未登记/未绑定; 其它非 200 也当作暂时失败, 由循环重试。
  if (!res.ok) return null;
  const data = await res.json();
  if (!data?.continue || !Array.isArray(data.messages) || data.messages.length === 0) return null;
  return data.messages;
}

/** 按控制台绑定表认名: sessionId 优先, 其次 sessionFile。只读, 失败返回 null。 */
async function resolveName(ctx, signal) {
  if (ENV_NAME) return ENV_NAME;
  try {
    const sid = String(ctx?.sessionManager?.getSessionId?.() || "");
    const file = String(ctx?.sessionManager?.getSessionFile?.() || "");
    if (!sid && !file) return null;
    const res = await fetch(`${URL_}/api/sessions`, { signal });
    if (!res.ok) return null;
    const data = await res.json();
    const list = Array.isArray(data?.sessions) ? data.sessions : [];
    const hit =
      (sid && list.find((s) => s?.name && String(s.sessionId || "") === sid)) ||
      (file && list.find((s) => s?.name && String(s.sessionFile || "") === file)) ||
      null;
    return hit?.name ? String(hit.name) : null;
  } catch {
    return null;
  }
}

export default function agentlinkPlugin(pi) {
  let abort = null;
  let current = null;

  const idleNow = (ctx, fallback) => {
    try {
      return typeof ctx?.isIdle === "function" ? Boolean(ctx.isIdle()) : fallback;
    } catch {
      return fallback;
    }
  };

  function wake(state) {
    for (const fn of state.waiters) fn();
    state.waiters.clear();
  }

  function waitForIdle(state, signal) {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        state.waiters.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      state.waiters.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  // 只在会话空闲时调用 pi.sendMessage(triggerTurn): 空闲状态下它会立刻起一轮。
  // 忙时不把消息丢进 agent 的易失 followUp 队列, 而是留在插件内存; agent_settled
  // (Pi 彻底停止自动续跑) 后再注入。极端情况下轮询在忙切换瞬间已取回消息, 也能缓冲补投。
  function trySend(state) {
    if (!current || current !== state || !state.idle || state.hold.length === 0) return;
    if (!idleNow(state.ctx, state.idle)) {
      state.idle = false;
      return;
    }
    const batch = state.hold[0];
    try {
      pi.sendMessage(
        {
          customType: MESSAGE_TYPE,
          content: render(batch.name, batch.messages, !state.reminded),
          display: true,
          details: { messages: batch.messages },
        },
        { triggerTurn: true, deliverAs: "followUp" },
      );
      state.hold.shift();
      state.reminded = true;
      // 触发的新一轮由 agent_start/agent_settled 驱动; 这里先标忙, 防止同一 tick 发第二条。
      state.idle = false;
    } catch {
      // 发送失败: 保留 batch, 稍后重试(不丢已取出的消息)。
      setTimeout(() => {
        if (current !== state) return;
        state.idle = idleNow(state.ctx, state.idle);
        trySend(state);
        wake(state);
      }, RECONNECT_MS);
    }
  }

  async function loop(ctx, state, ctl) {
    let name = "";
    try {
      while (!ctl.signal.aborted) {
        if (!name) {
          name = await resolveName(ctx, ctl.signal);
          if (!name) {
            await sleep(RESOLVE_RETRY_MS, ctl.signal);
            continue;
          }
        }
        // 忙或还有已取回待补投的消息时, 不继续取件(队列本身持久留在 relay)。
        if (!state.idle || state.hold.length > 0) {
          await waitForIdle(state, ctl.signal);
          continue;
        }
        let messages = null;
        try {
          messages = await fetchNext(name, Math.max(0, Math.min(WAIT, 300)), ctl.signal);
          if (messages && messages.length > 0 && !ctl.signal.aborted) {
            state.hold.push({ name, messages });
            trySend(state);
          }
        } catch {
          if (ctl.signal.aborted) break;
          // relay 没起/网络抖动: 退避后重试, 不把异常抛进 Pi。
          await sleep(RECONNECT_MS, ctl.signal);
          continue;
        }
        if (WAIT <= 0) await sleep(1000, ctl.signal);
      }
    } finally {
      if (abort === ctl) abort = null;
    }
  }

  pi.on("agent_start", async () => {
    if (!current) return;
    current.idle = false;
  });

  pi.on("agent_settled", async () => {
    const state = current;
    if (!state) return;
    state.idle = true;
    trySend(state);
    wake(state);
  });

  pi.on("session_start", async (_event, ctx) => {
    abort?.abort();
    const ctl = new AbortController();
    abort = ctl;
    const state = {
      ctx,
      idle: idleNow(ctx, true),
      hold: [],
      waiters: new Set(),
      reminded: false,
    };
    current = state;
    // 让 session_start 先返回, 再开始认名/轮询/注入(避免在启动钩子里同步塞消息)。
    setTimeout(() => void loop(ctx, state, ctl), 0);
  });

  pi.on("session_shutdown", async () => {
    abort?.abort();
    abort = null;
    current = null;
  });
}
