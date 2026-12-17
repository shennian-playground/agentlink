// config.test.js — 统一配置层(一切可配): 默认 < 配置文件 < env。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, deepMerge, envOverrides, loadConfig, findConfigFile, readConfigFile, CONFIG_FILENAME } from '../src/config.js';

describe('配置层', () => {
  test('默认值齐全(可配项都在)', () => {
    const d = defaultConfig();
    assert.ok(d.server && d.sandbox && d.permissions && Array.isArray(d.agents));
    for (const v of ['claude', 'codex', 'pi', 'opencode', 'dsh']) {
      assert.ok(d.permissions[v], `permissions.${v} 应存在`);
    }
    assert.deepEqual(Object.keys(d.sandbox.dirs).sort(), ['claude', 'codex', 'dsh', 'opencode', 'pi']);
  });

  test('deepMerge: 对象递归, 数组整体替换', () => {
    const m = deepMerge({ a: { b: 1, c: 2 }, arr: [1, 2] }, { a: { c: 3 }, arr: [9] });
    assert.deepEqual(m, { a: { b: 1, c: 3 }, arr: [9] });
  });

  test('envOverrides: env 覆盖(端口/权限/隔离根)', () => {
    const ov = envOverrides({
      AGENTLINK_PORT: '9999',
      AGENTLINK_SANDBOX: '/tmp/sb',
      AGENTLINK_CLAUDE_PERMISSION_MODE: 'acceptEdits',
      AGENTLINK_CLAUDE_ALLOWED_TOOLS: 'read, grep',
      AGENTLINK_CODEX_SANDBOX: 'read-only',
      AGENTLINK_CODEX_APPROVAL: 'on-request',
      AGENTLINK_PI_TOOLS: 'read',
      AGENTLINK_PI_NO_TOOLS: 'builtin',
    });
    assert.equal(ov.server.port, 9999);
    assert.equal(ov.sandbox.root, '/tmp/sb');
    assert.equal(ov.permissions.claude.permissionMode, 'acceptEdits');
    assert.deepEqual(ov.permissions.claude.allowedTools, ['read', 'grep']);
    assert.equal(ov.permissions.codex.sandboxMode, 'read-only');
    assert.equal(ov.permissions.codex.approvalPolicy, 'on-request');
    assert.deepEqual(ov.permissions.pi.tools, ['read']);
    assert.equal(ov.permissions.pi.noTools, 'builtin');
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
      sandbox: { root: '/tmp/file-root', dirs: { codex: '/tmp/codex-x' } },
      permissions: { codex: { sandboxMode: 'read-only' } },
      agents: [{ name: 'a1', driver: 'pi' }],
    }));
    const { config, file } = loadConfig({ dataDir: d, cwd: d, env: { AGENTLINK_PORT: '7777' } });
    assert.equal(file, f);
    assert.equal(config.server.port, 7777, 'env 覆盖文件');
    assert.equal(config.server.host, '127.0.0.1', '默认保留');
    assert.equal(config.sandbox.root, '/tmp/file-root');
    assert.equal(config.sandbox.dirs.codex, '/tmp/codex-x', '每厂商目录可配');
    assert.equal(config.permissions.codex.sandboxMode, 'read-only');
    assert.equal(config.permissions.codex.approvalPolicy, 'never', '默认保留');
    assert.deepEqual(config.agents, [{ name: 'a1', driver: 'pi' }]);
  });

  test('loadConfig: 相对路径按 cwd 解析', () => {
    const d = mkdtempSync(join(tmpdir(), 'al-cfg-'));
    const f = join(d, CONFIG_FILENAME);
    writeFileSync(f, JSON.stringify({ server: { dataDir: './mydata' }, sandbox: { root: './sb' } }));
    const { config } = loadConfig({ dataDir: d, cwd: d, env: {} });
    assert.equal(config.server.dataDir, join(d, 'mydata'));
    assert.equal(config.sandbox.root, join(d, 'sb'));
  });
});

describe('配置贯通到驱动', () => {
  test('Codex: 配置文件里的权限/目录生效(不写用户目录)', async () => {
    const { default: codex } = await import('../src/drivers/codex.js');
    const root = join(mkdtempSync(join(tmpdir(), 'al-cfg-')), 'sb');
    const codexDir = join(root, 'codex-custom');
    const s = await codex.create({
      cwd: tmpdir(), sandbox: root,
      sandboxOpts: { dir: codexDir },
      permissions: { sandboxMode: 'read-only', approvalPolicy: 'on-failure' },
      env: {},
    });
    s.child?.kill?.();
    const txt = (await import('node:fs')).readFileSync(join(codexDir, 'config.toml'), 'utf8');
    assert.match(txt, /sandbox_mode = "read-only"/);
    assert.match(txt, /approval_policy = "on-failure"/);
  });

  test('Claude: 配置文件里的权限生效', async () => {
    const { default: claude } = await import('../src/drivers/claude.js');
    const root = join(mkdtempSync(join(tmpdir(), 'al-cfg-')), 'sb');
    const s = await claude.create({
      cwd: tmpdir(), sandbox: root,
      permissions: { permissionMode: 'acceptEdits', allowedTools: ['read'], disallowedTools: ['bash'] },
    });
    assert.equal(s.permissionMode, 'acceptEdits');
    assert.deepEqual(s.allowedTools, ['read']);
    assert.deepEqual(s.disallowedTools, ['bash']);
  });
});
