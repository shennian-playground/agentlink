// config.test.js — 统一配置层(插件主线): 默认 < 配置文件 < env。
// 旧 SDK 的 sandbox/permissions/providers 配置随驱动归档到 archive/old/。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, deepMerge, envOverrides, loadConfig, findConfigFile, readConfigFile, validateConfig, CONFIG_FILENAME } from '../src/config.js';

describe('配置层', () => {
  test('默认值: server + agents(插件主线不再含 sandbox/permissions/providers)', () => {
    const d = defaultConfig();
    assert.ok(d.server && Array.isArray(d.agents));
    assert.equal(d.server.host, '127.0.0.1');
    assert.equal(d.server.port, 7777);
    assert.equal(d.sandbox, undefined);
    assert.equal(d.permissions, undefined);
    assert.equal(d.providers, undefined);
  });

  test('deepMerge: 对象递归, 数组整体替换', () => {
    const m = deepMerge({ a: { b: 1, c: 2 }, arr: [1, 2] }, { a: { c: 3 }, arr: [9] });
    assert.deepEqual(m, { a: { b: 1, c: 3 }, arr: [9] });
  });

  test('envOverrides: env 覆盖(端口/启动清单)', () => {
    const ov = envOverrides({
      AGENTLINK_PORT: '9999',
      AGENTLINK_HOST: '0.0.0.0',
      AGENTLINK_AGENTS: '[{"name":"a","driver":"pi"}]',
    });
    assert.equal(ov.server.port, 9999);
    assert.equal(ov.server.host, '0.0.0.0');
    assert.deepEqual(ov.agents, [{ name: 'a', driver: 'pi' }]);
  });

  test('配置文件查找: $AGENTLINK_CONFIG > <dataDir> > cwd', () => {
    const d = mkdtempSync(join(tmpdir(), 'al-cfg-'));
    const f = join(d, CONFIG_FILENAME);
    writeFileSync(f, '{}');
    assert.equal(findConfigFile({ dataDir: d, cwd: '/nowhere', env: {} }), f);
    assert.equal(findConfigFile({ dataDir: '/nowhere', cwd: '/nowhere', env: { AGENTLINK_CONFIG: '/x/y.json' } }), '/x/y.json');
  });

  test('readConfigFile: 解析失败要报错(不静默)', () => {
    const d = mkdtempSync(join(tmpdir(), 'al-cfg-'));
    const bad = join(d, 'bad.json');
    writeFileSync(bad, '{not json');
    assert.throws(() => readConfigFile(bad), /解析失败/);
  });

  test('loadConfig: 默认 < 文件 < env 三层合并', () => {
    const d = mkdtempSync(join(tmpdir(), 'al-cfg-'));
    const f = join(d, CONFIG_FILENAME);
    writeFileSync(f, JSON.stringify({
      server: { port: 8888 },
      agents: [{ name: 'a1', driver: 'pi' }],
    }));
    const { config, file } = loadConfig({ dataDir: d, cwd: d, env: { AGENTLINK_PORT: '7777' } });
    assert.equal(file, f);
    assert.equal(config.server.port, 7777, 'env 覆盖文件');
    assert.equal(config.server.host, '127.0.0.1', '默认保留');
    assert.deepEqual(config.agents, [{ name: 'a1', driver: 'pi' }]);
  });

  test('loadConfig: 相对 dataDir 按 cwd 解析', () => {
    const d = mkdtempSync(join(tmpdir(), 'al-cfg-'));
    const f = join(d, CONFIG_FILENAME);
    writeFileSync(f, JSON.stringify({ server: { dataDir: './mydata' } }));
    const { config } = loadConfig({ dataDir: d, cwd: d, env: {} });
    assert.equal(config.server.dataDir, join(d, 'mydata'));
  });

  test('validateConfig: 重复名字/未知 driver 早失败', () => {
    assert.throws(() => validateConfig({ server: {}, agents: [{ name: 'x' }, { name: 'x' }] }), /重复/);
    assert.throws(() => validateConfig({ server: {}, agents: [{ name: 'x', driver: 'nope' }] }), /未知/);
  });
});
