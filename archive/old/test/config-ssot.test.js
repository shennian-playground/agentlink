// config-ssot.test.js — 配置正规化: provider 注册表(SSOT) + 校验 + 原子写 + CLI。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, statSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { writeFileAtomic, writeJsonAtomic } from '../src/atomic.js';
import { validateConfig, resolveAgentConfig, defaultConfig, saveConfig } from '../src/config.js';

const CLI = new URL('../src/index.js', import.meta.url).pathname;

describe('原子写', () => {
  test('写文件成功 + 无残留 tmp', async () => {
    const d = mkdtempSync(join(tmpdir(), 'al-atomic-'));
    const f = join(d, 'x.json');
    await writeJsonAtomic(f, { a: 1 });
    assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { a: 1 });
    const { readdirSync } = await import('node:fs');
    assert.deepEqual(readdirSync(d), ['x.json']);
  });

  test('private: 权限 0600(含凭据文件)', async () => {
    const d = mkdtempSync(join(tmpdir(), 'al-atomic-'));
    const f = join(d, 'secret.json');
    await writeFileAtomic(f, '{"k":"v"}', { private: true });
    const st = statSync(f);
    assert.equal(st.mode & 0o777, 0o600, '应为 0600');
  });

  test('覆盖已有文件也是原子的(内容完整)', async () => {
    const d = mkdtempSync(join(tmpdir(), 'al-atomic-'));
    const f = join(d, 'x.txt');
    await writeFileAtomic(f, 'old');
    await writeFileAtomic(f, 'new-content');
    assert.equal(readFileSync(f, 'utf8'), 'new-content');
  });
});

describe('provider 注册表(SSOT)', () => {
  test('resolveAgentConfig: provider 默认 + agent 覆盖', () => {
    const config = defaultConfig();
    config.providers = {
      glm: { name: 'GLM', model: 'glm-4.6', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', apiKey: 'k1' },
      anthropic: { name: 'Claude', model: 'claude-sonnet-4-5', baseUrl: 'https://api.anthropic.com', apiKey: 'k2' },
    };
    const a = resolveAgentConfig({ name: 'x', driver: 'codex', provider: 'glm' }, config);
    assert.equal(a.model, 'glm-4.6');
    assert.equal(a.baseUrl, 'https://open.bigmodel.cn/api/coding/paas/v4');
    assert.equal(a.providerId, 'glm');
    // agent 覆盖 provider
    const b = resolveAgentConfig({ name: 'y', driver: 'codex', provider: 'glm', model: 'glm-4.5' }, config);
    assert.equal(b.model, 'glm-4.5');
    assert.equal(b.baseUrl, 'https://open.bigmodel.cn/api/coding/paas/v4');
    // agent 自带(不用注册表)
    const c = resolveAgentConfig({ name: 'z', model: 'm', baseUrl: 'u', apiKey: 'a' }, config);
    assert.equal(c.model, 'm');
    assert.equal(c.baseUrl, 'u');
  });

  test('校验: 未知 driver / 悬空 provider 引用 / 非法端口 报错并指出位置', () => {
    const c = defaultConfig();
    c.agents = [{ name: 'a', driver: 'nope' }, { name: 'b', provider: 'missing' }];
    c.server.port = 99999;
    let err = null;
    try { validateConfig(c); } catch (e) { err = e; }
    assert.ok(err, '应抛错');
    assert.equal(err.code, 'CONFIG_INVALID');
    const msg = err.errors.join('\n');
    assert.match(msg, /driver 未知/);
    assert.match(msg, /引用不存在的 provider/);
    assert.match(msg, /port 非法/);
  });

  test('校验通过: 正常配置', () => {
    const c = defaultConfig();
    c.providers = { glm: { model: 'm', baseUrl: 'u', apiKey: 'k' } };
    c.agents = [{ name: 'a', driver: 'codex', provider: 'glm' }];
    assert.equal(validateConfig(c), true);
  });

  test('apiKey $ENV 插值: 从环境变量取, 不进文件', () => {
    const c = defaultConfig();
    c.providers = { glm: { model: 'm', baseUrl: 'u', apiKey: '$GLM_KEY' } };
    const a = resolveAgentConfig({ name: 'x', driver: 'codex', provider: 'glm' }, c, { GLM_KEY: 'sk-secret' });
    assert.equal(a.apiKey, 'sk-secret');
    // 未设 → 原样(不炸)
    const b = resolveAgentConfig({ name: 'x', driver: 'codex', provider: 'glm' }, c, {});
    assert.equal(b.apiKey, '$GLM_KEY');
  });
});

describe('provider 投影到各家配置', () => {
  test('Claude: provider → ANTHROPIC_BASE_URL / AUTH_TOKEN / CUSTOM_HEADERS', async () => {
    const { renderClaudeProviderEnv } = await import('../src/drivers/claude.js');
    const env = renderClaudeProviderEnv({
      baseUrl: 'https://gw.example', apiKey: 'tk', headers: { 'X-Tenant': 'acme' },
    });
    assert.equal(env.ANTHROPIC_BASE_URL, 'https://gw.example');
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'tk');
    assert.match(env.ANTHROPIC_CUSTOM_HEADERS, /X-Tenant: acme/);
    // 空 → 空对象(不注入无关 env)
    assert.deepEqual(renderClaudeProviderEnv({}), {});
  });

  test('Codex: provider → config.toml(model_providers + wire_api=responses + headers)', async () => {
    const { renderCodexProvider } = await import('../src/drivers/codex.js');
    const lines = renderCodexProvider({
      provider: 'gw', baseUrl: 'https://gw.example', apiKey: 'tk', headers: { 'X-Tenant': 'acme' },
    });
    const txt = lines.join('\n');
    assert.match(txt, /model_provider = "gw"/);
    assert.match(txt, /base_url = "https:\/\/gw.example"/);
    assert.match(txt, /wire_api = "responses"/, 'Codex 官方已移除 chat, 固定 responses');
    assert.ok(!txt.includes('wire_api = "chat"'));
    assert.match(txt, /http_headers = \{ "X-Tenant" = "acme" \}/);
    // 无 provider → 空
    assert.deepEqual(renderCodexProvider({}), []);
  });

  test('Pi: provider → models.json 条目(官方 schema)', async () => {
    const { renderPiProvider } = await import('../src/drivers/pi.js');
    const p = renderPiProvider({ provider: 'gw', baseUrl: 'https://gw.example', apiKey: 'tk', api: 'openai-completions', model: 'm1', headers: { 'X-T': 'y' } });
    assert.equal(p.baseUrl, 'https://gw.example');
    assert.equal(p.apiKey, 'tk');
    assert.equal(p.api, 'openai-completions');
    assert.deepEqual(p.models, [{ id: 'm1', name: 'm1' }]);
    assert.deepEqual(p.headers, { 'X-T': 'y' });
  });

  test('OpenCode: provider → config content(provider + model 引用)', async () => {
    const { renderOpenCodeProvider } = await import('../src/drivers/opencode.js');
    const r = renderOpenCodeProvider({ provider: 'gw', baseUrl: 'https://gw.example', apiKey: 'tk', model: 'm1' });
    assert.equal(r.provider.gw.options.baseURL, 'https://gw.example');
    assert.equal(r.provider.gw.options.apiKey, 'tk');
    assert.deepEqual(r.provider.gw.models, { m1: { name: 'm1' } });
    assert.equal(r.model, 'gw/m1');
  });

  test('Codex 真实: provider 配置写进 sandbox config.toml(0600)', async () => {
    const { default: codex } = await import('../src/drivers/codex.js');
    const root = join(mkdtempSync(join(tmpdir(), 'al-prov-')), 'sb');
    const s = await codex.create({
      cwd: tmpdir(), sandbox: root, model: 'm1',
      provider: 'gw', baseUrl: 'https://gw.example', apiKey: 'tk', env: {},
    });
    s.child?.kill?.();
    const txt = readFileSync(join(root, 'codex', 'config.toml'), 'utf8');
    assert.match(txt, /wire_api = "responses"/);
    assert.equal(statSync(join(root, 'codex', 'config.toml')).mode & 0o777, 0o600);
  });
});

describe('配置 CLI', () => {
  test('config set/get/path 闭环(临时 dataDir)', () => {
    const d = mkdtempSync(join(tmpdir(), 'al-cli-'));
    const env = { ...process.env, AGENTLINK_DATA: d };
    const run = (...args) => execFileSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
    // path
    const p = run('config', 'path').trim();
    assert.equal(p, join(d, 'agentlink.json'));
    // set + get
    run('config', 'set', 'server.port', '7899');
    assert.equal(run('config', 'get', 'server.port').trim(), '7899');
    run('config', 'set', 'permissions.codex.sandboxMode', 'read-only');
    assert.match(run('config', 'get', 'permissions.codex.sandboxMode'), /read-only/);
    // 文件落盘 + 0600(含凭据可能)
    const raw = JSON.parse(readFileSync(join(d, 'agentlink.json'), 'utf8'));
    assert.equal(raw.server.port, 7899);
    assert.equal(raw.permissions.codex.sandboxMode, 'read-only');
    assert.equal(statSync(join(d, 'agentlink.json')).mode & 0o777, 0o600);
    // show 打码
    run('config', 'set', 'providers.gw.apiKey', 'super-secret');
    const shown = run('config', 'show');
    assert.ok(!shown.includes('super-secret'), 'show 不应泄露密钥');
    assert.match(shown, /\*\*\*/);
  });

  test('config set 校验失败要报错(坏配置不留盘外隐患)', () => {
    const d = mkdtempSync(join(tmpdir(), 'al-cli-'));
    const env = { ...process.env, AGENTLINK_DATA: d };
    let failed = false;
    try {
      execFileSync(process.execPath, [CLI, 'config', 'set', 'agents', '[{"name":"a","driver":"nope"}]'],
        { env, encoding: 'utf8', stdio: 'pipe' });
    } catch (e) {
      failed = true;
      assert.match(String(e.stderr || ''), /driver 未知/);
    }
    assert.ok(failed, '应失败退出');
  });
});
