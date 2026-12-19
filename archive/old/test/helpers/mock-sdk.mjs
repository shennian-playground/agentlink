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

export const SessionManager = {
  // 镜像真 SDK 的续会话语义：open(path) 记下路径当 sessionId，createAllowed 仅测试显式新开时用
  _byPath: new Map(),
  open(path) {
    const id = String(path).split('/').pop().replace(/\.jsonl$/, '');
    const sm = { _id: id, _file: String(path), getSessionId: () => id, getSessionFile: () => String(path) };
    SessionManager._byPath.set(String(path), sm);
    return sm;
  },
  create(cwd) {
    const id = `mock-new-${Math.random().toString(36).slice(2, 8)}`;
    return { _id: id, _file: undefined, getSessionId: () => id, getSessionFile: () => undefined };
  },
};

export async function createAgentSession({ model, cwd, sessionManager, continueSession } = {}) {
  calls.sessions += 1;
  const session = {
    __mock: true,
    model,
    cwd,
    continueSession,
    sessionManager,
    sessionId: sessionManager?.getSessionId?.() || 'mock-session',
    sessionFile: sessionManager?.getSessionFile?.(),
    messages: [],   // 新驱动用 extractLastAssistantText(session.messages) 取回复，所以维护这个数组
    _isStreaming: false,
    _queue: [],
    _pumping: false,
    get isStreaming() { return this._isStreaming; },
    async prompt(text, options) {
      // 镜像真 SDK agent-session.js prompt()/_queuePrompt 语义:
      // - streaming 且无 streamingBehavior -> 抛错(Agent is already processing...)
      // - streamingBehavior:'followUp' -> 入会话自有队列(_followUpMessages), 当前轮跑完后按序成轮
      // - 闲时 -> 立即起一轮; prompt() 的 Promise 在「本条被消费成一轮」时才 resolve
      calls.prompts.push(text);
      if (session._isStreaming && !options?.streamingBehavior) {
        throw new Error("Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.");
      }
      return new Promise((resolve) => {
        session._queue.push({ text, resolve });
        session._pump();
      });
    },
    _pump() {
      if (session._pumping) return;
      session._pumping = true;
      (async () => {
        while (session._queue.length) {
          const job = session._queue.shift();
          session._isStreaming = true;
          try {
            const holdMs = Number(process.env.MOCK_PROMPT_MS || 0);
            if (holdMs > 0) await new Promise((r) => setTimeout(r, holdMs));
            const reply = `MOCK_REPLY(${String(job.text).slice(0, 500)})`;
            calls.replies.push(reply);
            session.messages.push({ role: 'user', content: job.text });
            session.messages.push({ role: 'assistant', content: reply });
            const logPath = process.env.MOCK_SESSION_LOG;
            if (logPath) {
              const { appendFileSync } = await import('node:fs');
              appendFileSync(logPath, JSON.stringify({ prompt: job.text, reply }) + '\n');
            }
            job.resolve(reply);
          } finally { session._isStreaming = false; }
        }
        session._pumping = false;
      })();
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

export default { ModelRuntime, resolveCliModel, createAgentSession, SessionManager, reset, getCalls };