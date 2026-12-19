// sdk-contract.js — Pi SDK 版本绑定 + API 契约探针。
//
// agentlink 的邮局 daemon 依赖 Pi SDK 的几个符号。SDK 升级若改动这些 API，
// 我们要「装好就报警」而不是「daemon 跑一半崩」。这个模块做三件事：
//
//   1. REQUIRED_API / REQUIRED_SESSION_API —— 依赖的 SDK 符号契约（单一事实源）
//   2. readSdkVersion(pkgJsonPath)         —— 读 SDK 的版本号
//   3. probeSdk(module) / probeSession(s)  —— 断言符号/方法都在，缺哪个列出来
//
// 版本对应关系记在 package.json 的 `agentlink.sdk` 字段（BINDING 是兜底默认）。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** agentlink 依赖的 Pi SDK 顶层导出符号。SDK 升级改了这里 => 契约破裂。 */
export const REQUIRED_API = [
  'createAgentSession',   // createAgentSession({model,cwd,sessionManager}) -> {session}（禁新建:显式传 open 的 SessionManager）
  'ModelRuntime',         // ModelRuntime.create({allowModelNetwork})
  'resolveCliModel',      // resolveCliModel({cliProvider,cliModel,modelRuntime}) -> {model}
];

/** agentlink 依赖的 session 实例方法（createAgentSession 返回的 session 上）。 */
export const REQUIRED_SESSION_API = [
  'prompt',               // await session.prompt(text) 跑一轮
  'getLastAssistantText', // 拿最后一轮 assistant 文本
  'dispose',              // 释放会话
];

/**
 * 版本绑定兜底默认。单一事实源是 package.json 的 `agentlink.sdk`；
 * 升级 SDK 时：改 package.json 的 agentlink.sdk.expected，跑 npm test 确认契约没破。
 */
export const BINDING = {
  sdkPackage: '@earendil-works/pi-coding-agent',
  expectedVersion: '1.10.0',
};

/** 读 SDK package.json 的版本号；读不到返回 null。 */
export function readSdkVersion(pkgJsonPath) {
  try {
    return JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')).version ?? null;
  } catch {
    return null;
  }
}

/** 探针：断言 SDK 模块导出了 REQUIRED_API。返回 {ok, missing[], has[]}。 */
export function probeSdk(sdkModule) {
  const missing = REQUIRED_API.filter((k) => sdkModule?.[k] === undefined);
  return {
    ok: missing.length === 0,
    missing,
    has: REQUIRED_API.filter((k) => sdkModule?.[k] !== undefined),
  };
}

/** 探针：断言 session 对象有 REQUIRED_SESSION_API 方法。 */
export function probeSession(session) {
  const missing = REQUIRED_SESSION_API.filter((k) => typeof session?.[k] !== 'function');
  return { ok: missing.length === 0, missing };
}

/**
 * 探测本机 Pi SDK 的 dist/index.js 路径（与 daemon 同款逻辑，供 version/doctor 复用）。
 * 优先 PI_SDK_PATH；否则探全局安装位置。找不到返回 null。
 */
export function resolveSdkPath(env = process.env) {
  const path = _path();
  const candidates = [];
  if (env.PI_SDK_PATH) candidates.push(env.PI_SDK_PATH);
  const roots = [
    // 项目本地优先(devDependency, CI 可复现);再回退全局。两套 pi 版本脱节是坑。
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules'),
    '/usr/local/lib/node_modules/@agegr/pi-web/node_modules',
    '/usr/local/lib/node_modules',
    env.NODE_PATH,
  ].filter(Boolean);
  for (const r of roots) candidates.push(path.join(r, '@earendil-works/pi-coding-agent/dist/index.js'));
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** 从 dist/index.js 路径推 package.json 路径。 */
export function sdkPkgPath(sdkIndexPath) {
  return sdkIndexPath.replace(/dist[/\\]index\.js$/, 'package.json');
}

// 延迟拿 node:path，保持模块顶部只依赖 node:fs
let _p;
function _path() {
  if (_p) return _p;
  _p = process.getBuiltinModule ? process.getBuiltinModule('node:path') : null;
  return _p;
}