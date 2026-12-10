// Codex 驱动 —— 用 Codex SDK(@openai/codex-sdk)进程内驱动 Codex。
// API:new Codex() → startThread({ workingDirectory }) → thread.run(text) → result.finalResponse。
// session 复用:同一个 thread 实例连续 run() 即续上下文;跨进程可用 resumeThread(threadId)。
// 注意:@openai/codex-sdk 需先 npm install(本机当前未装);未装时 lazy import 抛清晰错误。
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

/** 读 Codex 的磁盘 rollout transcript(~/.codex/sessions 下的 rollout-*.jsonl)最后 n 条消息。纯读,零留痕。 */
async function readTranscript(threadId, n) {
  if (!threadId) return [];
  const root = join(homedir(), '.codex', 'sessions');
  // 按日期分目录,递归找含 threadId 的 rollout 文件
  const files = await (async () => {
    const out = [];
    async function walk(dir, depth) {
      if (depth > 4) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else if (e.name.endsWith('.jsonl')) out.push(p);
      }
    }
    await walk(root, 0);
    return out;
  })();
  const hit = files.find((f) => f.includes(threadId));
  if (!hit) return [];
  let raw;
  try { raw = await readFile(hit, 'utf8'); } catch { return []; }
  const msgs = [];
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let d;
    try { d = JSON.parse(s); } catch { continue; }
    if (d.type !== 'response_item') continue;
    const p = d.payload || {};
    if (p.type !== 'message') continue;
    msgs.push({ role: p.role, content: p.content, id: p.id, timestamp: d.timestamp });
  }
  return n > 0 ? msgs.slice(-n) : msgs;
}

/** @type {import('./index.js').Driver} */
export default {
  name: 'codex',

  async create({ cwd, model } = {}) {
    const { Codex } = await import('@openai/codex-sdk');
    const codex = new Codex(model ? { model } : undefined);
    const thread = codex.startThread({
      ...(cwd ? { workingDirectory: cwd } : {}),
      skipGitRepoCheck: true, // 工作目录未必是 git repo,别因此拒跑
    });
    return thread;
  },

  async drive(thread, text) {
    const result = await thread.run(text);
    return String(result?.finalResponse ?? '');
  },

  async history(thread, n = 20) {
    // 磁盘 rollout transcript,纯读,零留痕
    const threadId = thread?.threadId ?? thread?.id ?? null;
    return readTranscript(threadId, n);
  },

  async dispose() {
    // thread 无需显式释放;threadId 已持久化在 ~/.codex/sessions,可 resumeThread 恢复
  },
};