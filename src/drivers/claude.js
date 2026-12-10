// Claude 驱动 —— 用 Claude Agent SDK(@anthropic-ai/claude-agent-sdk)的 query() 进程内驱动 Claude。
//
// ⚠️ 包名纠正：带 query() 的 SDK 是 @anthropic-ai/claude-agent-sdk，**不是** @anthropic-ai/claude-code。
//   @anthropic-ai/claude-code 是 CLI 二进制包(bin/claude.exe, spawn 用)，无 query 导出。
//   （本机装的是 claude-code 2.1.233，纯 CLI；agent-sdk 未装。）
// query() 是异步生成器：每次调用产出一串 SDKMessage，最后一条 result 带最终文本。
// session 复用：query 支持 options.resume = sessionId，所以"会话"就是缓存的 sessionId。
import { extractLastAssistantText } from './index.js';

/**
 * @type {import('./index.js').Driver}
 * session = { cwd, model, sessionId } —— sessionId 首轮从 init 消息拿，后续 resume 它。
 */
export default {
  name: 'claude',

  async create({ cwd, model } = {}) {
    return {
      cwd: cwd || process.cwd(),
      model: model || undefined,
      sessionId: null,
    };
  },

  async drive(session, text) {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const options = {
      cwd: session.cwd,
      ...(session.model ? { model: session.model } : {}),
      ...(session.sessionId ? { resume: session.sessionId } : {}),
    };
    let resultText = '';
    const messages = [];
    for await (const msg of query({ prompt: text, options })) {
      messages.push(msg);
      // init 消息带 session_id,缓存供下轮 resume
      if (msg && msg.type === 'system' && msg.subtype === 'init' && msg.session_id) {
        session.sessionId = msg.session_id;
      }
      // result 消息带最终文本
      if (msg && msg.type === 'result' && typeof msg.result === 'string') {
        resultText = msg.result;
      }
    }
    if (resultText) return resultText;
    // 兜底:从 assistant 消息抠
    return extractLastAssistantText(messages);
  },

  async dispose() {
    // query() 每轮独立,无持久句柄要释放(sessionId 已缓存在 session 对象)
  },
};