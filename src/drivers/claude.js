// Claude 驱动 —— 用 Claude Agent SDK(@anthropic-ai/claude-agent-sdk)的 query() 进程内驱动 Claude。
//
// ⚠️ 包名纠正：带 query() 的 SDK 是 @anthropic-ai/claude-agent-sdk，**不是** @anthropic-ai/claude-code。
//   @anthropic-ai/claude-code 是 CLI 二进制包(bin/claude.exe, spawn 用)，无 query 导出。
//   （本机装的是 claude-code 2.1.233，纯 CLI；agent-sdk 未装。）
// query() 是异步生成器：每次调用产出一串 SDKMessage，最后一条 result 带最终文本。
// session 复用：query 支持 options.resume = sessionId，所以"会话"就是缓存的 sessionId。
import { extractLastAssistantText, normalizeModel } from './index.js';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

// Claude transcript 根目录:默认 ~/.claude/projects;设 AGENTLINK_CLAUDE_HOME 隔离(测试用)。
function claudeProjectsRoot() {
  return process.env.AGENTLINK_CLAUDE_HOME
    ? join(process.env.AGENTLINK_CLAUDE_HOME, 'projects')
    : join(homedir(), '.claude', 'projects');
}

/** 读 Claude 的磁盘 transcript(JSONL)最后 n 条 user/assistant 消息。纯读,零留痕。 */
async function readTranscript(sessionId, n) {
  if (!sessionId) return [];
  const root = claudeProjectsRoot();
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const p = join(root, dir.name, `${sessionId}.jsonl`);
    let raw;
    try { raw = await readFile(p, 'utf8'); } catch { continue; }
    const msgs = [];
    for (const line of raw.split('\n')) {
      const s = line.trim();
      if (!s) continue;
      let d;
      try { d = JSON.parse(s); } catch { continue; }
      const t = d.type;
      if (t !== 'user' && t !== 'assistant') continue;
      const m = d.message || {};
      msgs.push({ role: m.role || t, content: m.content, uuid: d.uuid, timestamp: d.timestamp });
    }
    return n > 0 ? msgs.slice(-n) : msgs;
  }
  return [];
}

/**
 * 读 Claude 会话里实际在用的模型（assistant 消息的 message.model 字段）。
 * 这是"原会话自带的模型"的权威来源。
 * @param {string|undefined} sessionId
 */
async function readSessionModel(sessionId) {
  if (!sessionId) return null;
  const root = claudeProjectsRoot();
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const p = join(root, dir.name, `${sessionId}.jsonl`);
    let raw;
    try { raw = await readFile(p, 'utf8'); } catch { continue; }
    let found = null;
    for (const line of raw.split('\n')) {
      const s = line.trim();
      if (!s) continue;
      let d;
      try { d = JSON.parse(s); } catch { continue; }
      const m = d.message || {};
      if (m.model) found = { provider: 'anthropic', id: m.model };
    }
    if (found) return found;
  }
  return null;
}

/**
 * @type {import('./index.js').Driver}
 * session = { cwd, model, sessionId } —— sessionId 首轮从 init 消息拿，后续 resume 它。
 *
 * 沙箱化(测试用):
 *   cfg.settingSources —— 透传给 SDK(如 []:完全不加载用户/项目 settings,
 *                        避免 ~/.claude/settings.json 的 env 块覆盖 ANTHROPIC_BASE_URL)
 *   cfg.claudeConfigDir —— 设置 CLAUDE_CONFIG_DIR(CLI 的配置目录,默认读 ~/.claude)
 *   cfg.env             —— 额外 env 透传给 CLI 子进程(合并在 process.env 之上)
 */
export default {
  name: 'claude',

  async create({ cwd, model, settingSources, claudeConfigDir, env } = {}) {
    return {
      cwd: cwd || process.cwd(),
      model: model || undefined,
      sessionId: null,
      settingSources,
      claudeConfigDir,
      extraEnv: env,
      __modelSource: model ? 'pin' : 'default',
    };
  },

  async drive(session, text) {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const options = {
      cwd: session.cwd,
      ...(session.model ? { model: session.model } : {}),
      ...(session.sessionId ? { resume: session.sessionId } : {}),
      ...(session.settingSources !== undefined ? { settingSources: session.settingSources } : {}),
      ...(session.extraEnv || session.claudeConfigDir
        ? { env: {
            ...process.env,
            ...(session.claudeConfigDir ? { CLAUDE_CONFIG_DIR: session.claudeConfigDir } : {}),
            ...(session.extraEnv ?? {}),
          } }
        : {}),
    };
    let resultText = '';
    const messages = [];
    for await (const msg of query({ prompt: text, options })) {
      messages.push(msg);
      // init 消息带 session_id,缓存供下轮 resume
      if (msg && msg.type === 'system' && msg.subtype === 'init' && msg.session_id) {
        session.sessionId = msg.session_id;
      }
      // init 消息也可能带 model（实际在用的模型）
      if (msg && msg.model) session.__liveModel = { provider: 'anthropic', id: msg.model };
      // result 消息带最终文本
      if (msg && msg.type === 'result' && typeof msg.result === 'string') {
        resultText = msg.result;
      }
    }
    if (resultText) return resultText;
    // 兜底:从 assistant 消息抠
    return extractLastAssistantText(messages);
  },

  async history(session, n = 20) {
    // 磁盘 JSONL transcript,纯读,零留痕
    return readTranscript(session?.sessionId, n);
  },

  async describeModel(session) {
    // 实际在用的模型：init 消息里的 model；没有则从 transcript 的 assistant 消息读
    const live = session?.__liveModel;
    if (live) return normalizeModel({ ...live, source: session?.__modelSource ?? 'default' });
    const inherited = await readSessionModel(session?.sessionId);
    if (inherited) return normalizeModel({ ...inherited, source: session?.sessionId ? 'inherited' : 'default' });
    if (session?.model) return normalizeModel({ provider: 'anthropic', id: session.model, source: 'pin' });
    return null;
  },

  // 取内部会话 id(claude 框架的 sessionId, 首轮 init 后才有)。
  captureSessionId(session) { return session?.sessionId || null; },

  async dispose() {
    // query() 每轮独立,无持久句柄要释放(sessionId 已缓存在 session 对象)
  },
};