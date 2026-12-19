// isolation.test.js — 运行时外围完全隔离(用户设计 2026-12-17)。
// 「agent 只提供会话文件和运行时, 其他外围我们包」:
//   - 配置目录用我们自己的 sandbox, 绝不写/读用户真配置
//   - 凭据可继承(必须), 会话存储归 agent 自己
//   - 权限/模型由我们配(各家官方机制)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sandboxRoot, vendorDir, copyIfExists, linkDirIfExists, readJson, envList, claudeSandbox, codexSandbox, piSandbox, opencodeSandbox, dshSandbox } from '../src/isolation.js';

describe('isolation 基础', () => {
  test('sandboxRoot: AGENTLINK_SANDBOX 优先, 否则 <dataDir>/sandbox', () => {
    assert.equal(sandboxRoot('/tmp/x', { AGENTLINK_SANDBOX: '/tmp/custom' }), '/tmp/custom');
    assert.equal(sandboxRoot('/tmp/x', {}), '/tmp/x/sandbox');
  });

  test('vendorDir 自动建目录', () => {
    const d = mkdtempSync(join(tmpdir(), 'al-iso-'));
    const v = vendorDir(join(d, 'sb'), 'codex');
    assert.ok(existsSync(v));
    assert.ok(v.endsWith('/sb/codex'));
  });

  test('copyIfExists / linkDirIfExists / readJson / envList', () => {
    const d = mkdtempSync(join(tmpdir(), 'al-iso-'));
    const src = join(d, 'a.json');
    writeFileSync(src, '{"x":1}');
    assert.equal(copyIfExists(src, join(d, 'sub', 'a.json')), true);
    assert.equal(readJson(join(d, 'sub', 'a.json')).x, 1);
    assert.equal(copyIfExists(join(d, 'missing.json'), join(d, 'b.json')), false);
    // 软链
    const dir = join(d, 'projects'); mkdirSync(dir, { recursive: true });
    assert.equal(linkDirIfExists(dir, join(d, 'link')), true);
    assert.ok(existsSync(join(d, 'link')));
    assert.equal(linkDirIfExists(dir, join(d, 'link')), false, '已存在不重复链');
    // envList
    assert.deepEqual(envList('a, b ,,c'), ['a', 'b', 'c']);
    assert.equal(envList(''), null);
  });

  test('各厂商隔离布局: 目录互不相同且在 sandbox 内', () => {
    const root = join(mkdtempSync(join(tmpdir(), 'al-iso-')), 'sb');
    const c = claudeSandbox(root);
    const x = codexSandbox(root);
    const p = piSandbox(root);
    const o = opencodeSandbox(root);
    const d = dshSandbox(root);
    assert.ok(c.startsWith(root) && x.startsWith(root) && p.startsWith(root) && o.startsWith(root) && d.dir.startsWith(root));
    assert.notEqual(c, x);
  });
});

describe('驱动隔离行为(不碰用户真配置)', () => {
  test('Codex: 配置写到我们的 sandbox, 不写用户 ~/.codex/config.toml', async () => {
    const { default: codex } = await import('../src/drivers/codex.js');
    const root = join(mkdtempSync(join(tmpdir(), 'al-iso-')), 'sb');
    const userCodexHome = join(tmpdir(), 'fake-user-codex');
    const prev = process.env.CODEX_HOME;
    process.env.CODEX_HOME = userCodexHome;
    try {
      const s = await codex.create({ cwd: tmpdir(), model: 'm1', sandbox: root, env: {} });
      s.child?.kill?.();
      const cfg = join(root, 'codex', 'config.toml');
      assert.ok(existsSync(cfg), '配置应写在我们的 sandbox');
      const txt = readFileSync(cfg, 'utf8');
      assert.match(txt, /model = "m1"/);
      // 权限可配(默认 workspace-write + never, 不再写死 danger-full-access)
      assert.match(txt, /sandbox_mode = "workspace-write"/);
      assert.match(txt, /approval_policy = "never"/);
      assert.ok(!txt.includes('danger-full-access'), '不再默认最危险档');
      // 用户目录不该被创建/写
      assert.ok(!existsSync(join(userCodexHome, 'config.toml')), '绝不写用户真配置');
    } finally {
      if (prev === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = prev;
    }
  });

  test('Codex: 权限可用 env 配(自己配)', async () => {
    const { default: codex } = await import('../src/drivers/codex.js');
    const root = join(mkdtempSync(join(tmpdir(), 'al-iso-')), 'sb');
    const prevS = process.env.AGENTLINK_CODEX_SANDBOX;
    const prevA = process.env.AGENTLINK_CODEX_APPROVAL;
    process.env.AGENTLINK_CODEX_SANDBOX = 'read-only';
    process.env.AGENTLINK_CODEX_APPROVAL = 'on-request';
    try {
      const s = await codex.create({ cwd: tmpdir(), sandbox: root, env: {} });
      s.child?.kill?.();
      const txt = readFileSync(join(root, 'codex', 'config.toml'), 'utf8');
      assert.match(txt, /sandbox_mode = "read-only"/);
      assert.match(txt, /approval_policy = "on-request"/);
    } finally {
      if (prevS === undefined) delete process.env.AGENTLINK_CODEX_SANDBOX; else process.env.AGENTLINK_CODEX_SANDBOX = prevS;
      if (prevA === undefined) delete process.env.AGENTLINK_CODEX_APPROVAL; else process.env.AGENTLINK_CODEX_APPROVAL = prevA;
    }
  });

  test('Claude: settingSources 默认隔离([]) + 我们的配置目录 + 权限可配', async () => {
    const { default: claude } = await import('../src/drivers/claude.js');
    const root = join(mkdtempSync(join(tmpdir(), 'al-iso-')), 'sb');
    const s = await claude.create({ cwd: tmpdir(), sandbox: root });
    assert.deepEqual(s.settingSources, [], '默认不读用户 settings(SDK isolation mode)');
    assert.ok(s.claudeConfigDir.startsWith(root), '配置目录在我们的 sandbox');
    assert.equal(s.permissionMode, 'bypassPermissions', '默认放行(可 env 收紧)');
    // 权限可配
    const prev = process.env.AGENTLINK_CLAUDE_PERMISSION_MODE;
    process.env.AGENTLINK_CLAUDE_PERMISSION_MODE = 'acceptEdits';
    try {
      const s2 = await claude.create({ cwd: tmpdir(), sandbox: root });
      assert.equal(s2.permissionMode, 'acceptEdits');
    } finally {
      if (prev === undefined) delete process.env.AGENTLINK_CLAUDE_PERMISSION_MODE; else process.env.AGENTLINK_CLAUDE_PERMISSION_MODE = prev;
    }
  });

  test('Claude: AGENTLINK_CLAUDE_SETTING_SOURCES 可显式继承用户 sources', async () => {
    const { default: claude } = await import('../src/drivers/claude.js');
    const root = join(mkdtempSync(join(tmpdir(), 'al-iso-')), 'sb');
    const prev = process.env.AGENTLINK_CLAUDE_SETTING_SOURCES;
    process.env.AGENTLINK_CLAUDE_SETTING_SOURCES = 'user,project';
    try {
      const s = await claude.create({ cwd: tmpdir(), sandbox: root });
      assert.deepEqual(s.settingSources, ['user', 'project']);
    } finally {
      if (prev === undefined) delete process.env.AGENTLINK_CLAUDE_SETTING_SOURCES; else process.env.AGENTLINK_CLAUDE_SETTING_SOURCES = prev;
    }
  });
});
