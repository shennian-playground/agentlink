/**
 * agentlink -> Pi connection piece (in-process extension, no subprocess).
 *
 * The "block the stop" model for Pi: when Pi has no automatic continuation
 * remaining (agent_settled), this extension long-polls the relay's /hook/next.
 * If a peer message is waiting, it is fed back as the next user turn via
 * pi.sendUserMessage(..., { triggerTurn: true }) — Pi never busy-polls, it is
 * driven by incoming messages. If nothing arrives before the wait elapses, the
 * extension returns and Pi stays settled.
 *
 * Install: copy to ~/.pi/agent/extensions/agentlink-wake.ts (or a subdir with
 * index.ts). Configure the relay URL and your token below, or via env:
 *   AGENTLINK_URL    default http://127.0.0.1:7777
 *   AGENTLINK_TOKEN  your token (address + credential)
 *   AGENTLINK_WAIT   long-poll seconds per settle (default 60)
 */

interface ExtensionAPI {
  on(event: string, handler: (event: any, ctx: any) => Promise<void> | void): () => void;
  sendUserMessage(text: string, opts?: { triggerTurn?: boolean }): void;
}

const URL_ = (process.env.AGENTLINK_URL || 'http://127.0.0.1:7777').replace(/\/+$/, '');
const TOKEN = process.env.AGENTLINK_TOKEN || '';
const WAIT = Number(process.env.AGENTLINK_WAIT || 60);
const MAX_WAIT_CAP = Number(process.env.AGENTLINK_MAX_WAIT || 300);

/** Long-poll /hook/next once. Returns the delivered message text, or null on timeout. */
async function nextMessage(): Promise<string | null> {
  if (!TOKEN) return null;
  const wait = Math.min(WAIT, MAX_WAIT_CAP);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), (wait + 20) * 1000);
  try {
    const res = await fetch(`${URL_}/hook/next`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${TOKEN}`,
      },
      body: JSON.stringify({ wait, limit: 5 }),
      signal: ac.signal,
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    if (data && data.continue && typeof data.message === 'string' && data.message.length) {
      return data.message;
    }
    return null;
  } catch {
    return null; // relay down / aborted / network blip — just settle quietly
  } finally {
    clearTimeout(timer);
  }
}

export default function agentlinkWake(pi: ExtensionAPI) {
  if (!TOKEN) {
    // No token configured — register nothing rather than spin on a dead endpoint.
    return;
  }

  pi.on('agent_settled', async () => {
    // Block here (non-invasively) until a peer message lands, then start a turn.
    const message = await nextMessage();
    if (message) {
      pi.sendUserMessage(message, { triggerTurn: true });
    }
    // If no message: do nothing, Pi remains settled. The next user prompt or a
    // later settle will re-arm this hook.
  });
}