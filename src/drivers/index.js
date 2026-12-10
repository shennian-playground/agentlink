// 统一 agent 驱动抽象 —— 把各家 SDK 收成一个接口,daemon 用同一套代码驱动任意 agent。
//
// 终局架构(docs/DECISION-node-sdk-direct-drive.md):纯 Node 单进程,import 各家 SDK 直驱。
// 四家里 dsh/Pi/Claude/Codex 都有 SDK;但 dsh 是 harness 本体(profile-boot/cordis,
// 要 Node 24.9+),不是"import 就驱动"的干净 SDK,单独走 web-host/插件那套(见 drivers/dsh.js)。
// 这里统一定义 Driver 接口,Pi/Claude/Codex 三家干净 SDK 各一个实现。
//
// SDK 全部 lazy load(用到才 import),缺哪个不崩 —— 装了才能驱动对应 agent。
//
// Driver 接口(每个驱动一个 session,复用上下文):
//   name                      驱动名("pi"|"claude"|"codex")
//   create({ cwd, model }) → session   建会话(复用上下文的基础)
//   drive(session, text)  → reply      喂一轮,拿最终回复(string)
//   dispose(session)                释放会话
//
// session 是各家 SDK 的会话对象/thread,对 daemon 不透明。

/**
 * @typedef {Object} Driver
 * @property {string} name
 * @property {({cwd?:string, model?:string}) => Promise<any>} create
 * @property {(session:any, text:string) => Promise<string>} drive
 * @property {(session:any) => Promise<void>} dispose
 */

/** 驱动注册表:名字 → 惰性加载函数(返回 Driver)。 */
const REGISTRY = {
  pi: () => import('./pi.js'),
  claude: () => import('./claude.js'),
  codex: () => import('./codex.js'),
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