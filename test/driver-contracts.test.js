// driver-contracts.test.js — 五家驱动 SDK 契约探针的测试。
//
// 用假模块验证探针逻辑(缺符号要报出来、完整要通过),并对真装的 SDK 做一次实际校验
// (没装的只报"未安装",不算失败)。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DRIVER_CONTRACTS,
  probeDriverSdk,
  probeDriverHandle,
  loadAndProbe,
  probeAllDrivers,
} from '../src/driver-contracts.js';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));

describe('probeDriverSdk(顶层导出契约)', () => {
  test('符号齐全 => ok', () => {
    const res = probeDriverSdk('codex', { Codex: class {} });
    assert.equal(res.ok, true);
    assert.deepEqual(res.missing, []);
    assert.equal(res.pkg, '@openai/codex-sdk');
  });

  test('缺符号 => 报清楚缺哪个', () => {
    const res = probeDriverSdk('codex', {});
    assert.equal(res.ok, false);
    assert.equal(res.missing.length, 1);
    assert.match(res.missing[0], /codex-sdk/);
    assert.match(res.missing[0], /Codex/);
  });

  test('未知驱动 => 报未知驱动', () => {
    const res = probeDriverSdk('nope', {});
    assert.equal(res.ok, false);
    assert.match(res.missing[0], /未知驱动/);
  });

  test('每家契约都列了包名与导出', () => {
    for (const [name, c] of Object.entries(DRIVER_CONTRACTS)) {
      assert.ok(c.pkg.startsWith('@'), `${name} 应有包名`);
      assert.ok(Array.isArray(c.exports) && c.exports.length > 0, `${name} 应声明导出`);
    }
  });
});

describe('probeDriverHandle(句柄方法契约)', () => {
  test('方法齐全 => ok', () => {
    const res = probeDriverHandle('codex', { run: () => {} });
    assert.equal(res.ok, true);
  });

  test('缺方法 => 报清楚', () => {
    const res = probeDriverHandle('codex', {});
    assert.equal(res.ok, false);
    assert.match(res.missing[0], /run/);
  });

  test('容器型句柄(dsh: harness.run)', () => {
    const res = probeDriverHandle('dsh', { run: () => {} });
    assert.equal(res.ok, true);
  });
});

describe('loadAndProbe(真实 SDK)', () => {
  test('每家要么加载通过、要么报清晰错误（不崩溃）', async () => {
    for (const name of Object.keys(DRIVER_CONTRACTS)) {
      let mod = null;
      let err = null;
      try {
        mod = await loadAndProbe(name);
      } catch (e) {
        err = e;
      }
      if (mod) {
        assert.ok(mod, `${name} 的 SDK 应能加载`);
      } else {
        assert.ok(err instanceof Error, `${name} 失败应抛 Error`);
        assert.match(
          err.message,
          /加载|契约|找不到|npm install/,
          `${name} 的错误信息应说清原因：${err.message}`,
        );
      }
    }
  });

  test('Pi 走 resolveSdkPath（尊重 PI_SDK_PATH）', async () => {
    const prev = process.env.PI_SDK_PATH;
    try {
      process.env.PI_SDK_PATH = join(ROOT, 'test', 'helpers', 'mock-sdk.mjs');
      const mod = await loadAndProbe('pi');
      assert.ok(mod, 'mock SDK 应能作为 Pi SDK 通过契约');
    } finally {
      if (prev === undefined) delete process.env.PI_SDK_PATH;
      else process.env.PI_SDK_PATH = prev;
    }
  });
});

describe('probeAllDrivers(全驱动状态)', () => {
  test('返回每家的安装/契约状态', async () => {
    const all = await probeAllDrivers();
    assert.equal(all.length, Object.keys(DRIVER_CONTRACTS).length);
    for (const row of all) {
      assert.ok('name' in row && 'pkg' in row && 'installed' in row && 'ok' in row);
    }
  });
});
