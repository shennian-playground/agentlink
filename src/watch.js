// Long-poll watcher: prints one JSON line per incoming unread message.
// Useful for host "Monitor"-style wake-ups, shell pipelines, or debugging.
import { Client, loadClientConfig } from './client.js';

export async function runWatch({ box, json = true, env = process.env, logger = console.error } = {}) {
  const cfg = loadClientConfig(env);
  if (box) cfg.box = box;
  if (!cfg.key) logger('[agentlink] warning: AGENTLINK_KEY not set');
  const client = new Client(cfg);
  let lastSeq = Number(env.AGENTLINK_START_SEQ || 0);
  logger('[agentlink] watching box=' + (cfg.box || '(identity default)') + ' server=' + cfg.url);
  let stopping = false;
  process.on('SIGINT', () => { stopping = true; process.exit(0); });
  while (!stopping) {
    try {
      const { messages } = await client.inbox({ since: lastSeq, wait: 120, limit: 100 });
      for (const m of messages) {
        lastSeq = Math.max(lastSeq, m.seq);
        if (json) {
          process.stdout.write(JSON.stringify({
            seq: m.seq, id: m.id, from: m.from, to: m.to, thread: m.thread, ts: m.ts, body: m.body,
          }) + '\n');
        } else {
          process.stdout.write(`[${m.ts}] ${m.from} -> ${m.to}: ${m.body.replace(/\s+/g, ' ')}\n`);
        }
      }
    } catch (err) {
      logger('[agentlink] watch error:', err?.message || err);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}