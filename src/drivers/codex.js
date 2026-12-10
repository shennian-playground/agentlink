// Codex 驱动 —— 用 Codex SDK(@openai/codex-sdk)进程内驱动 Codex。
// API:new Codex() → startThread({ workingDirectory }) → thread.run(text) → result.finalResponse。
// session 复用:同一个 thread 实例连续 run() 即续上下文;跨进程可用 resumeThread(threadId)。
// 注意:@openai/codex-sdk 需先 npm install(本机当前未装);未装时 lazy import 抛清晰错误。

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

  async dispose() {
    // thread 无需显式释放;threadId 已持久化在 ~/.codex/sessions,可 resumeThread 恢复
  },
};