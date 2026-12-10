// 统一 agent 驱动抽象 —— 把各家 SDK 收成一个接口,daemon 用同一套代码驱动任意 agent。
//
// 终局架构(docs/DECISION-official-sdk-integration.md):四家全用**官方 SDK** 进主线。
// Claude/Codex/dsh 的官方 SDK 底层都是 spawn 子进程 + stdio(厂商维护的监督层,最稳);
// Pi 是唯一真进程内 SDK。统一 Driver 接口,四家各一个实现,惰性 import(缺包不崩)。
//
// Driver 接口(每个驱动一个 session,复用上下文):
//   name                      驱动名("pi"|"claude"|"codex"|"dsh"|"opencode")
//   create({ cwd, model }) → session   建会话(复用上下文的基础)
//   drive(session, text)  → reply      喂一轮,拿最终回复(string)
//   history(session, n)    → messages   读该会话最近 n 条消息(供监工旁路用;默认实现返回 [])
//   describeModel(session) → model      报告该会话**实际在用**的模型(供监工同模型校验)
//   dispose(session)                释放会话
//
// session 是各家 SDK 的会话对象/thread,对 daemon 不透明。
//
// history(): 监工(supervisor)机制需要“读最近消息但不动会话”——见
// docs/DECISION-supervisor-zero-trace-cache-hit.md。读历史是纯读,零留痕。
//
// describeModel(): 模型有两条来源——我们配的 vs 原会话自带的。见
// docs/DECISION-model-signal.md。统一返回 {provider, id, source}，source ∈
// pin | inherited | default。监工靠它保证“同渠道 + 同模型”才能命中 KV cache。

/**
 * @typedef {Object} Driver
 * @property {string} name
 * @property {({cwd?:string, model?:string}) => Promise<any>} create
 * @property {(session:any, text:string) => Promise<string>} drive
 * @property {(session:any, n?:number) => Promise<Array<any>>} [history]
 * @property {(session:any) => ({provider?:string, id?:string, source?:string}|null)} [describeModel]
 * @property {(session:any) => Promise<void>} dispose
 */

/** 驱动注册表:名字 → 惰性加载函数(返回 Driver)。四家全进主线。 */
const REGISTRY = {
  pi: () => import('./pi.js'),
  claude: () => import('./claude.js'),
  codex: () => import('./codex.js'),
  dsh: () => import('./dsh.js'),
  opencode: () => import('./opencode.js'),
};

/**
 * 拿一个驱动(惰性 import,缺包则抛清晰错误)。
 * @param {string} name
 * @returns {Promise<Driver>}
 */
export async function getDriver(name) {
  const load = REGISTRY[name];
  if (!load) {
    throw new Error(`未知驱动 "${name}"(可用: ${Object.keys(REGISTRY).join(', ')})`);
  }
  const mod = await load();
  return mod.default;
}

/** 列出可用驱动名。 */
export function driverNames() {
  return Object.keys(REGISTRY);
}

/**
 * 归一化模型标识:各家返回形状不一,统一成 {provider, id, source}。
 * @param {{provider?:string, id?:string, model?:string, source?:string}} raw
 * @returns {{provider:string, id:string, source:string}|null}
 */
export function normalizeModel(raw) {
  if (!raw) return null;
  const id = raw.id ?? raw.model ?? raw.modelId ?? '';
  if (!id) return null;
  return {
    provider: raw.provider ?? '',
    id: String(id),
    source: raw.source ?? 'default',
  };
}

/** 两个模型标识是否同一个（比较 provider+id，provider 空则只比 id）。 */
export function sameModel(a, b) {
  if (!a || !b) return false;
  if (a.id !== b.id) return false;
  if (a.provider && b.provider) return a.provider === b.provider;
  return true;
}

/**
 * 从文本里抠出最终回复(各家 SDK 返回结构不同,统一成 string)。
 * 优先取最后一条 assistant 文本;兜底 JSON.stringify。
 * @param {Array<any>} messages 会话消息数组
 * @returns {string}
 */
export function extractLastAssistantText(messages) {
  if (!Array.isArray(messages)) return String(messages ?? '');
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== 'assistant') continue;
    const content = m.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      const texts = content
        .filter((b) => b && (b.type === 'text' || typeof b.text === 'string'))
        .map((b) => b.text)
        .filter(Boolean);
      if (texts.length) return texts.join('\n');
    }
  }
  return '';
}