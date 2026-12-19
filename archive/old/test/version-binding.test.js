// version-binding.test.js — SDK 版本治理的交叉核对。
//
// 核心断言：package.json 的 agentlink.sdk（单一事实源）与所有派生绑定一致：
//   - devDependencies 的 SDK 包裸版本
//   - src/sdk-contract.js 的 BINDING 兜底
// 任一处漂移（比如只改了 package.json 忘了改 devDependencies）=> 这条立刻红。
// 升级 SDK 的 SOP 见 docs/SOP-sdk-upgrade.md。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  BOUND_SDK,
  readBinding,
  readDevDep,
  readBindingFallback,
  checkBindings,
  stripRange,
  readRuntimeBinVersion,
} from '../src/version-binding.js';

describe('SDK 版本治理：单一事实源与派生绑定一致', () => {
  test('package.json 声明了 agentlink.sdk（单一事实源）', () => {
    const b = readBinding();
    assert.equal(b.package, BOUND_SDK);
    assert.match(b.expected, /^\d+\.\d+\.\d+/);
  });

  test('devDependencies 的 SDK 裸版本 === agentlink.sdk.expected（升级 SDK 必须同步改两处）', () => {
    const b = readBinding();
    const dev = readDevDep();
    assert.ok(dev, `package.json devDependencies 缺 ${BOUND_SDK}`);
    assert.equal(
      stripRange(dev),
      b.expected,
      `devDependencies ${BOUND_SDK}=${dev} 裸版本 ${stripRange(dev)} ≠ 单一事实源 expected=${b.expected}。` +
      '升级 SDK 时 package.json 的 agentlink.sdk 和 devDependencies 必须一起改'
    );
  });

  test('src/sdk-contract.js 的 BINDING 兜底 === agentlink.sdk.expected', () => {
    const b = readBinding();
    assert.equal(
      readBindingFallback(),
      b.expected,
      'src/sdk-contract.js BINDING.expectedVersion 与 package.json agentlink.sdk.expected 不一致（兜底漂移）'
    );
  });

  test('checkBindings() 全绿（集中核对入口）', () => {
    const r = checkBindings();
    assert.ok(r.ok, `版本绑定漂移: ${r.mismatches.join('; ')}`);
    assert.deepEqual(r.mismatches, []);
  });
});

describe('stripRange 辅助', () => {
  test('剥 ^ ~ > = 前缀', () => {
    assert.equal(stripRange('^1.10.0'), '1.10.0');
    assert.equal(stripRange('~0.3.337'), '0.3.337');
    assert.equal(stripRange('>=2.5.1'), '2.5.1');
    assert.equal(stripRange('1.4.0'), '1.4.0');
  });
});

describe('运行时 bin 版本探测（dsh 等外部可执行）', () => {
  test('读不到路径返回 null（不抛）', () => {
    assert.equal(readRuntimeBinVersion(null), null);
    assert.equal(readRuntimeBinVersion('/no/such/bin.js'), null);
  });
});
