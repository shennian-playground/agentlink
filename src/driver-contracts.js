// driver-contracts.js — 五家驱动的 SDK API 契约探针。
//
// 为什么要:各家 SDK 升级若改了导出符号，我们要在「装好就报警」而不是「daemon 跑一半崩」。
// sdk-contract.js 是 Pi 专用旧版；这里是通用版：每个驱动声明它依赖的 SDK 符号，
// daemon 启动时按需校验，缺哪个直接报清楚。
//
// 每条契约形如 { pkg, exports: ['Codex'], members: { thread: ['run'] } }：
//   exports —— SDK 顶层必须有的导出
//   members —— 用到对象上的方法（如 Codex 实例的 startThread 返回的 thread 有 run）
import { getDriver } from './drivers/index.js';

/** 各家驱动的 SDK 契约（单一事实源）。 */
export const DRIVER_CONTRACTS = {
  pi: {
    pkg: '@earendil-works/pi-coding-agent',
    exports: ['createAgentSession', 'ModelRuntime', 'resolveCliModel', 'SessionManager'],
    members: { session: ['prompt', 'dispose'] },
  },
  claude: {
    pkg: '@anthropic-ai/claude-agent-sdk',
    exports: ['query'],
    members: {},
  },
  codex: {
    pkg: '@openai/codex-sdk',
    exports: ['Codex'],
    members: { thread: ['run'] },
  },
  dsh: {
    pkg: '@deepseek-ai/dsh-sdk-client',
    exports: ['DeepSeekHarness'],
    members: { harness: ['run'] },
  },
  opencode: {
    pkg: '@opencode/sdk',
    exports: ['OpenCode'],
    members: { host: ['close'] },
  },
};

/**
 * 校验某家驱动的 SDK 契约。
 * @param {string} name 驱动名
 * @param {object} mod SDK 模块
 * @returns {{ok:boolean, missing:string[], has:string[], pkg:string}}
 */
export function probeDriverSdk(name, mod) {
  const contract = DRIVER_CONTRACTS[name];
  if (!contract) {
    return { ok: false, missing: [`未知驱动 ${name}`], has: [], pkg: '' };
  }
  const missing = contract.exports.filter((k) => mod?.[k] === undefined);
  return {
    ok: missing.length === 0,
    missing: missing.map((k) => `${contract.pkg} 缺少导出 ${k}`),
    has: contract.exports.filter((k) => mod?.[k] !== undefined),
    pkg: contract.pkg,
  };
}

/**
 * 校验驱动 session/句柄上必需的方法。
 * @param {string} name 驱动名
 * @param {any} handle create() 返回的句柄
 */
export function probeDriverHandle(name, handle) {
  const contract = DRIVER_CONTRACTS[name];
  if (!contract) return { ok: false, missing: [`未知驱动 ${name}`] };
  const missing = [];
  for (const [key, methods] of Object.entries(contract.members || {})) {
    // handle 本身就是该对象（pi/claude/codex），或是包含它的容器（dsh/opencode）
    const target = handle?.[key] ?? (key in (handle || {}) ? handle : null) ?? handle;
    for (const m of methods) {
      if (typeof target?.[m] !== 'function') {
        missing.push(`${contract.pkg} 句柄缺少方法 ${key}.${m}`);
      }
    }
  }
  return { ok: missing.length === 0, missing };
}

/**
 * 加载并校验某家驱动的 SDK（惰性 import + 契约检查）。
 * 契约不满足时抛清晰错误。
 * @param {string} name
 */
export async function loadAndProbe(name) {
  const contract = DRIVER_CONTRACTS[name];
  if (!contract) throw new Error(`未知驱动 "${name}"`);
  let mod;
  if (name === 'pi') {
    // Pi SDK 可能全局安装，路径由 resolveSdkPath 解析（尊重 PI_SDK_PATH）
    const { resolveSdkPath, probeSdk } = await import('./sdk-contract.js');
    const p = resolveSdkPath(process.env);
    if (!p) {
      throw new Error(`加载 ${contract.pkg} 失败：找不到 Pi SDK（设 PI_SDK_PATH 或全局安装）`);
    }
    mod = await import(p);
    const res = probeSdk(mod);
    if (!res.ok) {
      throw new Error(`SDK API 契约破裂！${res.missing.join('; ')}`);
    }
    return mod;
  }
  try {
    mod = await import(contract.pkg);
  } catch (e) {
    throw new Error(`加载 ${contract.pkg} 失败: ${e.message || e}（请先 npm install ${contract.pkg}）`);
  }
  const res = probeDriverSdk(name, mod);
  if (!res.ok) {
    throw new Error(`SDK API 契约破裂！${res.missing.join('; ')}`);
  }
  return mod;
}

/** 供 CLI/doctor 用：列出所有驱动的契约状态。 */
export async function probeAllDrivers() {
  const out = [];
  for (const name of Object.keys(DRIVER_CONTRACTS)) {
    const contract = DRIVER_CONTRACTS[name];
    try {
      const mod = await import(contract.pkg);
      const res = probeDriverSdk(name, mod);
      out.push({ name, pkg: contract.pkg, installed: true, ok: res.ok, missing: res.missing });
    } catch (e) {
      // Pi SDK 常常是全局安装（不在项目 node_modules），走 resolveSdkPath 找
      if (name === 'pi') {
        const { resolveSdkPath, probeSdk } = await import('./sdk-contract.js');
        const p = resolveSdkPath(process.env);
        if (p) {
          try {
            const sdk = await import(p);
            const res = probeSdk(sdk);
            out.push({
              name,
              pkg: `${contract.pkg}（全局：${p}）`,
              installed: true,
              ok: res.ok,
              missing: res.missing,
            });
            continue;
          } catch { /* 落到下面的未安装 */ }
        }
      }
      out.push({ name, pkg: contract.pkg, installed: false, ok: false, missing: [e.message] });
    }
  }
  return out;
}

export { getDriver };
