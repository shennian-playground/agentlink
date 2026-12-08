/* ⚠️ 已废弃（DEPRECATED）—— 不要再往这个钩子上加功能。
 *   驱动 Pi 会话的正解是 SDK 直驱 / 邮局 daemon（src/agentlink-daemon.js）。
 *   本插件是进程内、被动、有界（≤60s）的锁死环境兜底，仅保留作参考，不再维护。
 *   详见 docs/DECISION-hooks-to-sdk.md */

/**
 * agentlink -> Pi extension (in-process, no subprocess).
 *
 * ⚠️ DEPRECATED: this is only the locked-down-environment fallback. The canonical way
 * to drive a Pi session is the post-office daemon / SDK direct drive — a PEER process
 * that actively owns the session, not a plugin parasitic on Pi's lifecycle.
 *
 * The "block the stop" model for Pi, done through the ONE hook Pi exposes for it:
 * `agent_before_settle`. That boundary is explicitly designed to "append entries and
 * request one final continuation" — which is exactly what a peer message needs to do.
 *
 * Flow:
 *   Pi finishes a run and is about to settle
 *     -> this handler long-polls the relay's /hook/next (bounded wait)
 *          -> a peer message arrived: return { continue: true, entries: [...] }
 *             Pi runs one more turn with that message in the transcript
 *          -> nothing arrived: return nothing, Pi settles cleanly
 *
 * Why not `agent_settled`: that event is notification-only (fires AFTER Pi has no
 * continuation left), so it cannot start a turn. Why not `sendUserMessage`: it takes
 * no triggerTurn option, and starting a run from a settled state flashes idle first.
 *
 * Escape still works: if the user aborts during the wait, Pi sets an internal flag and
 * settles anyway; we also short-circuit when the previous outcome was "aborted".
 *
 * Install: copy to ~/.pi/agent/extensions/agentlink-wake.ts
 *
 * Config (env):
 *   AGENTLINK_URL   default http://127.0.0.1:7777
 *   AGENTLINK_NAME  your name (address + credential). Unset = extension stays dormant.
 *   AGENTLINK_WAIT  seconds to hold the settle open per turn (default 60, 0 = disabled)
 *   AGENTLINK_MAX_WAIT  hard cap in seconds (default 300)
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const URL_ = (process.env.AGENTLINK_URL || "http://127.0.0.1:7777").replace(/\/+$/, "");
const NAME = (process.env.AGENTLINK_NAME || "").trim();
const WAIT = Number(process.env.AGENTLINK_WAIT ?? 60);
const MAX_WAIT = Number(process.env.AGENTLINK_MAX_WAIT ?? 300);

const auth = () => ({ "content-type": "application/json", authorization: `Bearer ${NAME}` });

/** Fetch unread without consuming (used by nothing critical; handy for the status command). */
async function unreadCount(): Promise<number | null> {
  if (!NAME) return null;
  try {
    const res = await fetch(`${URL_}/api/unread`, { headers: auth() });
    if (!res.ok) return null;
    const data = (await res.json()) as { unread?: number };
    return typeof data.unread === "number" ? data.unread : null;
  } catch {
    return null;
  }
}

/**
 * Long-poll /hook/next once and CONSUME whatever arrives.
 * Returns the letter text to inject, or null on timeout / relay failure.
 * Prefers the structured `messages[]` postbag (from/to/body) — falls back to
 * the rendered `message` text on older relays.
 */
async function waitForMessage(
  waitSeconds: number
): Promise<string | null> {
  const wait = Math.max(0, Math.min(waitSeconds, MAX_WAIT));
  if (wait <= 0) return null;
  const ac = new AbortController();
  // Give the relay a little slack past its own deadline before we abort.
  const timer = setTimeout(() => ac.abort(), (wait + 20) * 1000);
  try {
    const res = await fetch(`${URL_}/hook/next`, {
      method: "POST",
      headers: auth(),
      body: JSON.stringify({ wait, limit: 5 }),
      signal: ac.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      continue?: boolean;
      message?: string;
      messages?: Array<{ from?: string; body?: string }>;
    };
    if (!data || !data.continue) return null;
    // Structured postbag first: compose each letter as `[来自 X] body`.
    if (Array.isArray(data.messages) && data.messages.length > 0) {
      const composed = data.messages
        .map((m) => (m.from ? `[来自 ${m.from}]` : "") + (m.body ?? ""))
        .join("\n\n");
      return composed.length > 0 ? composed : null;
    }
    // Fallback: rendered message text.
    return typeof data.message === "string" && data.message.length > 0
      ? data.message
      : null;
  } catch {
    // relay down / aborted / network blip — settle quietly, never throw into Pi
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export default function agentlinkWake(pi: ExtensionAPI) {
  if (!NAME) return; // dormant unless configured

  pi.on("agent_before_settle", async (event) => {
    // User hit Escape / the run errored: don't hold the settle open.
    if (event.outcome === "aborted" || event.outcome === "error") return;
    // Don't block a boundary that cannot continue anyway.
    if (event.context && event.context.canContinue === false) return;

    const message = await waitForMessage(WAIT);
    if (!message) return; // nothing waiting -> settle cleanly

    // One more turn, with the peer message as a visible custom message in the transcript.
    return {
      continue: true,
      entries: [
        {
          type: "custom_message" as const,
          customType: "agentlink",
          content: message,
          display: true,
        },
      ],
    };
  });

  // Small manual probe so you can verify wiring without waiting for a settle.
  pi.registerCommand("agentlink", {
    description: "Show agentlink status (name, relay, unread) and probe for mail",
    handler: async (_args, ctx) => {
      if (!NAME) {
        ctx.ui.notify("agentlink: AGENTLINK_NAME is not set — extension is dormant.", "warning");
        return;
      }
      const unread = await unreadCount();
      const summary =
        unread === null
          ? `agentlink: relay unreachable at ${URL_} (name=${NAME})`
          : `agentlink: name=${NAME} relay=${URL_} unread=${unread} wait=${WAIT}s`;
      ctx.ui.notify(summary, unread ? "info" : "info");
    },
  });
}
