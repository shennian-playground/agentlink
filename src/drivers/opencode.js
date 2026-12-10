// OpenCode 驱动 —— 用 OpenCode 官方进程内 SDK(@opencode/sdk)驱动 OpenCode。
//
// 进程内模型(跟 Pi 同款):OpenCode.create() 在进程内组装 server,API 调用走内存 HTTP router,
// 不开端口、无网络跳。见 docs/DECISION-official-sdk-integration.md。
// API:
//   const opencode = await OpenCode.create()
//   const session = await opencode.sessions.create({ location: { directory } })
//   const res = await opencode.sessions.prompt({ sessionID: session.id, text })
//   await opencode.close()
//
// session = { opencode, sessionID } —— 同一个 opencode host + sessionID 跨 drive 复用上下文。
// events.subscribe() 是 AsyncIterable,可用于流式;这里 drive 取 prompt 返回体的 assistant 文本。

/** 从 OpenCode prompt 返回体里抠 assistant 文本(返回体结构:message/parts/事件)。 */
import { normalizeModel } from './index.js';
export function extractText(result) {
  if (!result) return '';
  if (typeof result === 'string') return result;
  // 常见: { parts: [{type:'text', text}] } 或 { message: {...}, parts: [...] }
  const parts = result.parts ?? result.message?.parts ?? result.content;
  if (Array.isArray(parts)) {
    const texts = parts
      .filter((p) => p && (p.type === 'text' || typeof p.text === 'string'))
      .map((p) => p.text)
      .filter(Boolean);
    if (texts.length) return texts.join('\n');
  }
  if (typeof result.text === 'string') return result.text;
  if (typeof result.finalResponse === 'string') return result.finalResponse;
  return '';
}

/** @type {import('./index.js').Driver} */
export default {
  name: 'opencode',

  async create({ cwd, model } = {}) {
    const { OpenCode } = await import('@opencode/sdk');
    const opencode = await OpenCode.create();
    const session = await opencode.sessions.create({
      location: { directory: cwd || process.cwd() },
      ...(model ? { model } : {}),
    });
    return {
      opencode,
      sessionID: session.id,
      __modelSource: model ? 'pin' : 'default',
      __requestedModel: model ?? null,
    };
  },

  async drive(handle, text) {
    const { opencode, sessionID } = handle;
    const result = await opencode.sessions.prompt({ sessionID, text });
    const out = extractText(result);
    if (out) return out;
    // 兜底:读该 session 的消息,取最后一条 assistant 文本
    try {
      const msgs = await opencode.messages.list({ sessionID });
      if (Array.isArray(msgs)) {
        for (let i = msgs.length - 1; i >= 0; i--) {
          const m = msgs[i];
          if (m && (m.role === 'assistant' || m.message?.role === 'assistant')) {
            const t = extractText(m);
            if (t) return t;
          }
        }
      }
    } catch { /* messages 可选,忽略 */ }
    return '';
  },

  async history(handle, n = 20) {
    // messages.list({sessionID, limit}) —— 纯读,零留痕
    const { opencode, sessionID } = handle;
    try {
      const msgs = await opencode.messages.list({ sessionID, limit: n });
      return Array.isArray(msgs) ? msgs.slice(-n) : [];
    } catch {
      return [];
    }
  },

  async describeModel(handle) {
    // OpenCode 的会话自带 model（session.info.model = {id, providerID, variant}），
    // 且官方语义：**会话已选模型优先于配置默认** —— 不传 model 时就是沿用它。
    const { opencode, sessionID } = handle;
    try {
      const info = await opencode.sessions.get({ sessionID });
      const m = info?.model;
      if (m?.id) {
        return normalizeModel({
          provider: m.providerID ?? '',
          id: m.id,
          source: handle?.__modelSource === 'pin' ? 'pin' : 'inherited',
        });
      }
    } catch { /* 退路：用请求的 model */ }
    const req = handle?.__requestedModel;
    if (req) return normalizeModel({ id: req, source: 'pin' });
    return null;
  },

  async dispose(handle) {
    if (handle?.opencode && typeof handle.opencode.close === 'function') {
      await handle.opencode.close();
    }
  },
};