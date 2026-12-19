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

function render(name, messages) {
  const reminder =
    `[agentlink ${name}: 想回就自己调 send_message 发（from:"${name}"，to 填对方名字，body 填回复内容），不回就不用管]`;
  const lines = messages.map((m) => {
    const meta = `[来自 ${m.from || "?"}${m.thread ? ` thread=${m.thread}` : ""}${m.id ? ` id=${m.id}` : ""}]`;
    return `${meta}\n${m.body || ""}`;
  });
  return `${reminder}\n${lines.join("\n\n")}`;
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

  async function loop(ctx, ctl) {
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
        let messages = null;
        try {
          messages = await fetchNext(name, Math.max(0, Math.min(WAIT, 300)), ctl.signal);
          if (messages && messages.length > 0 && !ctl.signal.aborted) {
            const content = render(name, messages);
            // 空闲 → triggerTurn 立刻起一轮; 正在跑 → followUp 等本轮工具跑完再喂。
            // 不写 session 文件, 只是往本进程自己的会话上下文里加一条消息。
            pi.sendMessage(
              {
                customType: MESSAGE_TYPE,
                content,
                display: true,
                details: { messages },
              },
              { triggerTurn: true, deliverAs: "followUp" },
            );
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

  pi.on("session_start", async (_event, ctx) => {
    abort?.abort();
    const ctl = new AbortController();
    abort = ctl;
    // 让 session_start 先返回, 再开始认名/轮询/注入(避免在启动钩子里同步塞消息)。
    setTimeout(() => void loop(ctx, ctl), 0);
  });

  pi.on("session_shutdown", async () => {
    abort?.abort();
    abort = null;
  });
}
