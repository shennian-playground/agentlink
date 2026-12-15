// Codex 驱动 —— 用 Codex SDK(@openai/codex-sdk)进程内驱动 Codex。
// API:new Codex() → startThread({ workingDirectory }) → thread.run(text) → result.finalResponse。
// session 复用:同一个 thread 实例连续 run() 即续上下文;跨进程可用 resumeThread(threadId)。
// 注意:@openai/codex-sdk 需先 npm install(本机当前未装);未装时 lazy import 抛清晰错误。
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { normalizeModel } from './index.js';

// Codex rollout 根目录:默认 ~/.codex/sessions;设 AGENTLINK_CODEX_HOME 隔离(测试用)。
function codexSessionsRoot() {
  return process.env.AGENTLINK_CODEX_HOME
    ? join(process.env.AGENTLINK_CODEX_HOME, 'sessions')
    : join(homedir(), '.codex', 'sessions');
}

/** 读 Codex 的磁盘 rollout transcript(~/.codex/sessions 下的 rollout-*.jsonl)最后 n 条消息。纯读,零留痕。 */
async function readTranscript(threadId, n) {
  if (!threadId) return [];
  const root = codexSessionsRoot();
  // 按日期分目录，递归找含 threadId 的 rollout 文件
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

/**
 * 读 Codex 会话里实际在用的模型（turn_context payload 里的 model 字段）。
 * 这是"原会话自带的模型"的权威来源。
 * @param {string|undefined} threadId
 */
async function readSessionModel(threadId) {
  if (!threadId) return null;
  const root = codexSessionsRoot();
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
  try { raw = await readFile(hit, 'utf8'); } catch { return null; }
  let found = null;
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let d;
    try { d = JSON.parse(s); } catch { continue; }
    const p = d.payload || {};
    if (d.type === 'turn_context' && p.model) found = { provider: 'openai', id: p.model };
  }
  return found;
}

/** @type {import('./index.js').Driver} */
export default {
  name: 'codex',

  async create({ cwd, model, baseUrl, apiKey, provider, env } = {}) {
    const { Codex } = await import('@openai/codex-sdk');
    // 假供应商/自定义 endpoint：
    //   传 provider(自定义 provider 名)+ baseUrl 时，往 CODEX_HOME/config.toml 写 [model_providers.<provider>]，
    //   让 codex CLI 真正走这个 base_url（--config openai_base_url 只能覆盖 openai provider，对自定义 provider 无效）。
    //   只传 baseUrl（不传 provider）则退回 openai provider 的 --config 覆盖。
    let codex;
    if (provider && baseUrl) {
      const codexHome = env?.CODEX_HOME || process.env.CODEX_HOME;
      if (codexHome) {
        await mkdir(codexHome, { recursive: true });
        const codexCfg = join(codexHome, 'config.toml');
        await writeFile(codexCfg, [
          `model_provider = "${provider}"`,
          ...(model ? [`model = "${model}"`] : []),
          `[model_providers.${provider}]`,
          `name = "${provider}"`,
          `base_url = "${baseUrl}"`,
          `wire_api = "responses"`,
          `requires_openai_auth = false`,
          ...(apiKey ? [`experimental_bearer_token = "${apiKey}"`] : []),
        ].join('\n') + '\n', 'utf8');
        // CODEX_HOME 是 codex CLI 认的 home 重定向,写死进 spawn env
        env = { ...(env || {}), CODEX_HOME: codexHome };
      }
      codex = new Codex({ ...(model ? { model } : {}), env: { ...(env || {}) } } || undefined);
    } else {
      codex = new Codex({
        ...(model ? { model } : {}),
        ...(baseUrl ? { config: { openai_base_url: baseUrl } } : {}),
        ...(env ? { env: { ...env } } : {}),
      } || undefined);
    }
    const thread = codex.startThread({
      ...(cwd ? { workingDirectory: cwd } : {}),
      ...(model ? { model } : {}),
      skipGitRepoCheck: true, // 工作目录未必是 git repo，别因此拒跑
    });
    thread.__modelSource = model ? 'pin' : 'default';
    thread.__requestedModel = model ?? null;
    return thread;
  },

  // 取内部会话 id(codex threadId; create 时 thread 已有 id, run 结果里也有)。
  captureSessionId(thread) { return thread?.threadId ?? thread?.id ?? null; },

  async drive(thread, text) {
    const result = await thread.run(text);
    if (result?.threadId) thread.threadId = result.threadId;
    return String(result?.finalResponse ?? '');
  },

  async history(thread, n = 20) {
    // 磁盘 rollout transcript,纯读,零留痕
    const threadId = thread?.threadId ?? thread?.id ?? null;
    return readTranscript(threadId, n);
  },

  async describeModel(thread) {
    // 实际在用的模型：thread 的 model；否则从 rollout 的 turn_context 读（沿用原会话）
    const live = thread?.model ?? thread?.__requestedModel;
    if (live) {
      return normalizeModel({ provider: 'openai', id: live, source: thread?.__modelSource ?? 'default' });
    }
    const inherited = await readSessionModel(thread?.id ?? thread?.threadId ?? null);
    if (inherited) return normalizeModel({ ...inherited, source: 'inherited' });
    return null;
  },

  async dispose() {
    // thread 无需显式释放;threadId 已持久化在 ~/.codex/sessions,可 resumeThread 恢复
  },
};