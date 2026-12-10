// Pi 驱动 —— 用 Pi SDK(@earendil-works/pi-coding-agent)进程内驱动 Pi。
// API 见 docs/EXPERIENCE-sdk-drive.md:createAgentSession → session.prompt → 取最后 assistant 文本 → dispose。
import { extractLastAssistantText } from './index.js';

const PI_SDK_PATH =
  process.env.PI_SDK_PATH ||
  '/usr/local/lib/node_modules/@agegr/pi-web/node_modules/@earendil-works/pi-coding-agent/dist/index.js';

/** @type {import('./index.js').Driver} */
export default {
  name: 'pi',

  async create({ cwd, model } = {}) {
    const SDK = await import(PI_SDK_PATH);
    const { createAgentSession, ModelRuntime, resolveCliModel } = SDK;
    const workDir = cwd || process.cwd();
    // 选模型：先建 ModelRuntime，再 resolveCliModel（传对象）。默认跟 settings；PI_PROVIDER/PI_MODEL/model 覆盖。
    const modelRuntime = await ModelRuntime.create({ allowModelNetwork: false });
    const picked = resolveCliModel({
      cliProvider: process.env.PI_PROVIDER,
      cliModel: model || process.env.PI_MODEL,
      modelRuntime,
    });
    const m = picked.model; // undefined = 用 settings 默认
    // createAgentSession 返回包装对象 { session, ... }；真会话(AgentSession)在 .session。
    // continueSession:true = 接该 cwd 最近会话，上下文连续。
    const wrapper = await createAgentSession({ model: m, cwd: workDir, continueSession: true });
    return wrapper.session ?? wrapper;
  },

  async drive(session, text) {
    await session.prompt(text);
    return extractLastAssistantText(session.messages);
  },

  async history(session, n = 20) {
    // Pi 消息全在内存 session.messages 里,纯读,零留痕
    const msgs = Array.isArray(session?.messages) ? session.messages : [];
    return n > 0 ? msgs.slice(-n) : msgs.slice();
  },

  async dispose(session) {
    if (session && typeof session.dispose === 'function') {
      await session.dispose();
    }
  },
};