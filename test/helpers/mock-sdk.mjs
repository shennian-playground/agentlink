// mock-sdk.mjs — 假 Pi SDK，用于测 daemon 的邮局循环。
//
// 替身三件套（跟真 Pi SDK 同名导出）：
//   ModelRuntime.create  -> 返回假 runtime
//   resolveCliModel      -> 返回假 model
//   createAgentSession   -> 返回 { session }，session.prompt 记录调用并产确定性回复
//
// 设计要点：
//   - session.prompt 把收到的文本追加写到 MOCK_SESSION_LOG（若设置），测试可直接断言"注入了什么"
//   - getLastAssistantText 返回确定性回复（回显 prompt），daemon 会把它回信给发件人
//   - 暴露 reset() 让测试间清状态
const calls = { prompts: [], replies: [], disposed: 0, sessions: 0 };

export function reset() {
  calls.prompts.length = 0;
  calls.replies.length = 0;
  calls.disposed = 0;
  calls.sessions = 0;
}

export function getCalls() {
  return calls;
}

export const ModelRuntime = {
  async create(_opts) {
    return { __mock: 'runtime' };
  },
};

export function resolveCliModel({ cliProvider, cliModel, modelRuntime } = {}) {
  return {
    model: {
      provider: cliProvider || 'mock',
      id: cliModel || 'mock-model',
      __mock: true,
    },
    thinkingLevel: 'off',
  };
}

export async function createAgentSession({ model, cwd, continueSession } = {}) {
  calls.sessions += 1;
  const session = {
    __mock: true,
    model,
    cwd,
    continueSession,
    messages: [],   // 新驱动用 extractLastAssistantText(session.messages) 取回复，所以维护这个数组
    async prompt(text) {
      calls.prompts.push(text);
      const reply = `MOCK_REPLY(${String(text).slice(0, 80)})`;
      calls.replies.push(reply);
      session.messages.push({ role: 'user', content: text });
      session.messages.push({ role: 'assistant', content: reply });
      const logPath = process.env.MOCK_SESSION_LOG;
      if (logPath) {
        const { appendFileSync } = await import('node:fs');
        appendFileSync(logPath, JSON.stringify({ prompt: text, reply }) + '\n');
      }
      return reply;
    },
    getLastAssistantText() {
      return calls.replies[calls.replies.length - 1] ?? '';
    },
    dispose() {
      calls.disposed += 1;
    },
    get isIdle() {
      return true;
    },
  };
  return { session };
}

export default { ModelRuntime, resolveCliModel, createAgentSession, reset, getCalls };