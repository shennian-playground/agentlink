// sdk-contract.test.js — Pi SDK 版本绑定 + API 契约测试。
//
// 两个用途：
//   1. 若本机装了真 SDK -> 探针断言 REQUIRED_API 都在；版本 ≠ 期望则提醒。
//      SDK 升级改了 API => 这条立刻红，而不是 daemon 跑一半崩。
//   2. 若没装 SDK（CI/干净环境）-> 退回对 mock-sdk 跑探针，验证探针逻辑本身正确。
//
// 契约的单一事实源是 src/sdk-contract.js 的 REQUIRED_API / REQUIRED_SESSION_API，
// 期望版本记在 package.json 的 agentlink.sdk.expected。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname, join } from 'node:path';
import {
  REQUIRED_API,
  REQUIRED_SESSION_API,
  probeSdk,
  probeSession,
  readSdkVersion,
  sdkPkgPath,
  resolveSdkPath,
  BINDING,
} from '../src/sdk-contract.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(join(root, 'package.json'), 'utf8'));
const bound = pkg.agentlink?.sdk ?? { package: BINDING.sdkPackage, expected: BINDING.expectedVersion };

describe('版本绑定（package.json agentlink.sdk）', () => {
  test('package.json 声明了绑定的 SDK 包与期望版本', () => {
    assert.equal(bound.package, BINDING.sdkPackage);
    assert.match(String(bound.expected), /^\d+\.\d+\.\d+/);
  });
  test('src/sdk-contract.js 的兜底 BINDING 与 package.json 一致', () => {
    assert.equal(BINDING.expectedVersion, bound.expected);
  });
});

describe('SDK 契约探针（真 SDK，装了才跑）', () => {
  const sdkPath = resolveSdkPath(process.env);

  test('能探测到 Pi SDK 路径（否则提示设 PI_SDK_PATH）', () => {
    // 本机应装了 SDK；若没有，这条会红提醒你配 PI_SDK_PATH
    assert.ok(sdkPath, '找不到 Pi SDK，设 PI_SDK_PATH 指向 .../pi-coding-agent/dist/index.js');
  });

  if (!sdkPath) return; // 没装 SDK 就跳过真 SDK 探针

  test('readSdkVersion 读到版本号', () => {
    const v = readSdkVersion(sdkPkgPath(sdkPath));
    assert.match(String(v), /^\d+\.\d+\.\d+/);
  });

  test('API 契约：REQUIRED_API 全部存在（SDK 升级改 API 则此条红）', async () => {
    const sdk = await import(sdkPath);
    const c = probeSdk(sdk);
    assert.deepEqual(
      c.missing,
      [],
      `SDK 缺少导出: ${c.missing.join(', ')} — SDK 可能升级了，请对齐 agentlink`
    );
  });

  test('实际 SDK 版本 = package.json 绑定的期望版本', () => {
    const actual = readSdkVersion(sdkPkgPath(sdkPath));
    assert.equal(
      actual,
      bound.expected,
      `SDK ${actual} ≠ 绑定 ${bound.expected}。升级后请跑全量测试确认契约，再更新 agentlink.sdk.expected`
    );
  });
});

describe('探针逻辑本身（用 mock 验证，不依赖真 SDK）', () => {
  test('mock-sdk 满足契约（探针应判 ok）', async () => {
    const mock = await import('./helpers/mock-sdk.mjs');
    const c = probeSdk(mock);
    assert.equal(c.ok, true);
    assert.deepEqual(c.missing, []);
    assert.deepEqual(c.has.sort(), [...REQUIRED_API].sort());
  });

  test('缺符号的对象 -> 探针判 !ok 并列出缺失', () => {
    const c = probeSdk({ createAgentSession: () => {} }); // 缺 ModelRuntime/resolveCliModel
    assert.equal(c.ok, false);
    assert.ok(c.missing.includes('ModelRuntime'));
    assert.ok(c.missing.includes('resolveCliModel'));
  });

  test('probeSession：完整 session ok；缺方法列出缺失', () => {
    const good = probeSession({ prompt() {}, getLastAssistantText() {}, dispose() {} });
    assert.equal(good.ok, true);
    const bad = probeSession({ prompt() {} });
    assert.equal(bad.ok, false);
    assert.ok(bad.missing.includes('getLastAssistantText'));
    assert.ok(bad.missing.includes('dispose'));
  });
});