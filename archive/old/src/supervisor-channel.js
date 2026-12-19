// supervisor-channel.js — 监工旁路客户端:同渠道重放前缀,直发 provider。
//
// 机制(见 docs/DECISION-supervisor-zero-trace-cache-hit.md):
//   1. 从被监工会话读 context(Driver.history)——纯读,零留痕
//   2. 用与主线程**完全相同的渠道**(同 baseUrl / apiKey / model / 序列化)直发 provider
//   3. 前缀 = 主线程 context 原样不变,末尾追加监工问题
//   4. 前缀不变 → 命中主线程已有的 KV cache;只有末尾监工问题是新 token
//   5. 结果只回给监工,不写回被监工会话
//
// 关键:**守住同一渠道**。同 endpoint/key/model/前缀 → 命中缓存;换渠道才 miss。
//
// 这是纯 Node fetch 实现(零依赖),OpenAI-compatible /v1/chat/completions 协议。

/** 从各家消息结构里抽出文本(兼容 OpenAI parts、Claude blocks、纯字符串)。 */
function textOf(msg) {
  if (!msg) return '';
  if (typeof msg === 'string') return msg;
  const content = msg.content ?? msg.parts ?? msg.text;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => p && (typeof p.text === 'string' || p.type === 'text' || p.type === 'input_text' || p.type === 'output_text'))
      .map((p) => (typeof p.text === 'string' ? p.text : p.text?.value ?? ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

/**
 * 把被监工会话的历史消息转成 OpenAI-compatible messages 数组(保持原顺序与角色)。
 * @param {Array<any>} history
 * @returns {Array<{role:string, content:string}>}
 */
export function toChatMessages(history) {
  const out = [];
  for (const m of Array.isArray(history) ? history : []) {
    const role = m?.role === 'assistant' ? 'assistant' : m?.role === 'user' ? 'user' : null;
    if (!role) continue; // 跳过 tool/system 等,只保留主线程的对话前缀
    const text = textOf(m);
    if (!text) continue;
    out.push({ role, content: text });
  }
  return out;
}

/**
 * 监工旁路客户端 —— 同渠道直发 provider。
 */
export class SupervisorChannel {
  /**
   * @param {Object} opts
   * @param {string} opts.baseUrl   与主线程相同的 endpoint(如 http://127.0.0.1:3000/v1)
   * @param {string} opts.apiKey    与主线程相同的 key
   * @param {string} opts.model     与主线程相同的 model
   */
  constructor({ baseUrl, apiKey, model }) {
    if (!baseUrl) throw new Error('SupervisorChannel 需要 baseUrl(必须与主线程同渠道)');
    if (!model) throw new Error('SupervisorChannel 需要 model(必须与主线程同渠道)');
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.apiKey = apiKey || '';
    this.model = model;
  }

  /**
   * 用主线程 context 作前缀,末尾追加监工问题,直发 provider。
   * @param {Array<any>} history 被监工会话的消息历史(前缀,原样)
   * @param {string} question 监工的问题(追加在末尾)
   * @param {Object} [opts] { temperature, maxTokens, signal }
   * @returns {Promise<{text:string, usage:object|null, raw:any}>}
   */
  async ask(history, question, opts = {}) {
    const prefix = toChatMessages(history);
    const messages = [...prefix, { role: 'user', content: String(question ?? '') }];

    const body = {
      model: this.model,
      messages,
      ...(opts.temperature != null ? { temperature: opts.temperature } : {}),
      ...(opts.maxTokens != null ? { max_tokens: opts.maxTokens } : {}),
      ...(opts.stream ? { stream: true } : {}),
    };

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`监工旁路请求失败: HTTP ${res.status} ${errText.slice(0, 300)}`);
    }

    const raw = await res.json();
    const choice = raw?.choices?.[0];
    const text = String(choice?.message?.content ?? choice?.text ?? '');
    return { text, usage: raw?.usage ?? null, raw };
  }
}

/** 从环境变量构造旁路客户端(必须与主线程同渠道)。 */
export function supervisorChannelFromEnv(env = process.env) {
  const baseUrl = env.SUPERVISOR_BASE_URL || env.OPENAI_BASE_URL || env.AGENTLINK_BASE_URL;
  const apiKey = env.SUPERVISOR_API_KEY || env.OPENAI_API_KEY || env.AGENTLINK_API_KEY;
  const model = env.SUPERVISOR_MODEL || env.OPENAI_MODEL || env.AGENTLINK_MODEL;
  if (!baseUrl || !model) {
    throw new Error(
      '监工旁路需要同渠道配置:SUPERVISOR_BASE_URL / SUPERVISOR_MODEL(或 OPENAI_* 等价变量)',
    );
  }
  return new SupervisorChannel({ baseUrl, apiKey, model });
}
