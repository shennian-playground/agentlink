// version-binding.js — SDK 版本治理的集中清单。
//
// 单一事实源：package.json 的 `agentlink.sdk`（绑定哪个 SDK 包、期望版本）。
// 其余全是"派生绑定"，必须与单一事实源一致，否则测试红：
//   - devDependencies 的 SDK 包版本（^ 前缀剥离后比对）
//   - src/sdk-contract.js 的 BINDING（兜底）
//   - 运行时 bin（dsh）由 CI 用 DSH_BIN_JS 注入，版本单独核对
//
// 设计：所有绑定源集中在这里枚举，任何一处漂移都显式可见。
// 升级 SDK 的 SOP 见 docs/SOP-sdk-upgrade.md —— 改 package.json 的
// agentlink.sdk.expected + devDependencies，跑全量测试确认契约，再一起提交。

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// ---- 单一事实源：哪个 SDK 是"绑定对象"，期望版本记哪 ----
export const BOUND_SDK = '@earendil-works/pi-coding-agent';

/** 剥掉 ^/~/> = 等范围前缀，取裸版本号。 */
export function stripRange(v) {
  return String(v ?? '').replace(/^[\^~><=]+\s*/, '');
}

/** 读 package.json 的 agentlink.sdk 绑定；缺失时抛错（单一事实源必须存在）。 */
export function readBinding(pkgDir = projectRoot()) {
  const pkg = JSON.parse(fs.readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  const b = pkg.agentlink?.sdk;
  if (!b?.package || !b?.expected) {
    throw new Error('package.json 缺 agentlink.sdk.package/expected（单一事实源）');
  }
  return { package: b.package, expected: String(b.expected) };
}

/** 读 devDependencies 里绑定 SDK 的声明版本（带范围），没声明返回 null。 */
export function readDevDep(pkgDir = projectRoot()) {
  const pkg = JSON.parse(fs.readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  return pkg.devDependencies?.[BOUND_SDK] ?? null;
}

/** 读 dependencies 里绑定 SDK 的声明版本（带范围），没声明返回 null。 */
export function readDep(pkgDir = projectRoot()) {
  const pkg = JSON.parse(fs.readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  return pkg.dependencies?.[BOUND_SDK] ?? null;
}

/** 从 src/sdk-contract.js 的 BINDING 兜底读期望版本（避免循环 import，直接读文件）。 */
export function readBindingFallback(root = projectRoot()) {
  const src = fs.readFileSync(join(root, 'src', 'sdk-contract.js'), 'utf8');
  const m = /expectedVersion:\s*'([^']+)'/.exec(src);
  return m ? m[1] : null;
}

/**
 * 交叉核对所有绑定源。返回 { ok, mismatches[] }。
 * 检查项：
 *   1. devDependencies 裸版本 === 单一事实源 expected
 *   2. src/sdk-contract.js BINDING.expectedVersion === 单一事实源 expected
 *   3. 单一事实源声明的包 === BOUND_SDK（本模块硬编码的绑定对象）
 */
export function checkBindings(root = projectRoot()) {
  const mismatches = [];
  const b = readBinding(root);

  if (b.package !== BOUND_SDK) {
    mismatches.push(`agentlink.sdk.package=${b.package} ≠ 绑定对象 ${BOUND_SDK}（请更新 version-binding.js）`);
  }

  const dev = readDevDep(root);
  if (dev == null) {
    mismatches.push(`package.json devDependencies 缺 ${BOUND_SDK}（应声明为 ^${b.expected}）`);
  } else if (stripRange(dev) !== b.expected) {
    mismatches.push(`devDependencies ${BOUND_SDK}=${dev} 的裸版本 ${stripRange(dev)} ≠ agentlink.sdk.expected=${b.expected}`);
  }

  const fallback = readBindingFallback(root);
  if (fallback !== b.expected) {
    mismatches.push(`src/sdk-contract.js BINDING.expectedVersion=${fallback} ≠ agentlink.sdk.expected=${b.expected}`);
  }

  return { ok: mismatches.length === 0, mismatches };
}

// ---- 运行时 bin 版本（dsh 之类外部可执行文件，CI 用 DSH_BIN_JS 注入） ----
/**
 * 读运行时 bin 实际版本。dsh bin 的 package.json 在 bin 同目录；读不到返回 null。
 * 用于启动日志 + 面板状态行，让"bin 漂移"可见。
 */
export function readRuntimeBinVersion(binJsPath) {
  try {
    if (!binJsPath || !fs.existsSync(binJsPath)) return null;
    const pkgJson = join(dirname(binJsPath), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgJson, 'utf8'));
    return pkg.version ?? null;
  } catch {
    return null;
  }
}

// ---- 项目根探测（惰性，避免模块顶部 import 循环） ----
let _root;
function projectRoot() {
  if (_root) return _root;
  _root = join(dirname(fileURLToPath(import.meta.url)), '..');
  return _root;
}
