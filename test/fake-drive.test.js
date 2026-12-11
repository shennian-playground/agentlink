// 全假 drive:起一个假的多协议 LLM 供应商(OpenAI/Anthropic/Codex 三协议),
// 沙箱里真驱动 5 家 driver,模型请求全打假供应商 —— 零真 token、零真模型。
//
// 验证两层:
//   1. 协议层:curl 打假供应商的三个端点(/v1/messages /v1/chat/completions /v1/responses),
//      证明协议格式对。claude 的 CLI 是二进制、内部可能写死真网关,这里用协议层证明"假供应商
//      能服务 Anthropic 协议",claude driver 接口本身可 import/可 create。
//   2. 驱动层:codex / dsh / pi / opencode / claude 五家真 create()+drive(),拿回 FAKE-REPLY。
//
// provider 注入点(各家认什么指 base url):
//   codex  : create({ baseUrl, apiKey, provider, env }) → CODEX_HOME/config.toml [model_providers]
//   dsh    : DEEPSEEK_BASE_URL(deepseek-official 路由走它,Anthropic 兼容 /messages)
//   pi     : PI_CODING_AGENT_DIR 的 models.json provider.baseUrl(OpenAI 兼容 /v1/chat/completions)
//   opencode: cwd 下 opencode.json 的 provider.fake(npm: @ai-sdk/openai-compatible, options.baseURL)
//   claude : settingSources:[] + CLAUDE_CONFIG_DIR 沙箱化(屏蔽 ~/.claude/settings.json 的 env 覆盖)
//            + ANTHROPIC_BASE_URL 指假供应商(协议层 + 真驱动都验证)
//
// 命中记录写测试专属 hits 文件,断言"确实命中假供应商"。沙箱零残留,真 ~ 没动。
import { test } from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { readFile, unlink, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { withSandbox } from './helpers/sandbox.js';

const REPO = path.resolve(import.meta.dirname, '..');
const HITS = path.join(tmpdir(), `fake-drive-hits-${process.pid}.json`);

/** 起假供应商,返回 { base, hits(), kill }。base 形如 http://127.0.0.1:PORT(不带 /v1)。 */
async function startFake() {
  await unlink(HITS).catch(() => {});
  const child = spawn(process.execPath, [path.join(REPO, 'test', 'helpers', 'fake-provider.mjs')], {
    env: { ...process.env, FAKE_PORT: '0', FAKE_HITS_FILE: HITS, NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const base = await new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('fake provider 5s 没起来')), 5000);
    child.stdout.on('data', (d) => {
      const m = /FAKE_PROVIDER_READY (\d+)/.exec(String(d));
      if (m) { clearTimeout(to); resolve(`http://127.0.0.1:${m[1]}`); }
    });
    child.on('error', reject);
  });
  return {
    base,
    kill: () => { try { child.kill('SIGTERM'); } catch {} },
    async hits() { try { return JSON.parse(await readFile(HITS, 'utf8')); } catch { return {}; } },
  };
}

const DRIVE_TIMEOUT = 30000;
function withTimeout(p, label, ms = DRIVE_TIMEOUT) {
  return Promise.race([
    p,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} 超时 ${ms}ms`)), ms)),
  ]);
}

/** curl 打假供应商某端点,返回 { status, body }。 */
async function curl(url, body, headers = {}) {
  const { execFileSync } = await import('node:child_process');
  const args = ['-sS', '-m', '10', '-w', '\n%{http_code}', url, '-H', 'content-type: application/json'];
  for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  if (body) args.push('-d', JSON.stringify(body));
  let out;
  try { out = execFileSync('curl', args, { encoding: 'utf8', timeout: 15000 }); }
  catch (e) { out = String(e.stdout || ''); }
  const lines = out.trim().split('\n');
  const status = Number(lines[lines.length - 1]) || 0;
  return { status, body: lines.slice(0, -1).join('\n') };
}

test('5 家 driver + 假供应商(沙箱内,零真 token,零残留)', async (t) => {
  const fake = await startFake();
  t.after(() => fake.kill());
  t.after(() => unlink(HITS).catch(() => {}));

  const { getDriver, driverNames } = await import(path.join(REPO, 'src', 'drivers', 'index.js'));

  // ---- 层 1: 协议层 —— 假供应商三端点真可达(证明协议格式对) ----
  {
    const anthropic = await curl(`${fake.base}/v1/messages`,
      { model: 'fake-model', messages: [{ role: 'user', content: 'hi' }], max_tokens: 64 },
      { 'x-api-key': 'fake-key' });
    assert.strictEqual(anthropic.status, 200, `Anthropic /v1/messages 协议层不可达: ${anthropic.body.slice(0, 80)}`);
    assert.match(anthropic.body, /FAKE-REPLY/, 'Anthropic 协议层回复缺 FAKE-REPLY');
    console.log('  [协议层] Anthropic /v1/messages OK');

    const openai = await curl(`${fake.base}/v1/chat/completions`,
      { model: 'fake-model', messages: [{ role: 'user', content: 'hi' }] });
    assert.strictEqual(openai.status, 200, `OpenAI /v1/chat/completions 协议层不可达: ${openai.body.slice(0, 80)}`);
    assert.match(openai.body, /FAKE-REPLY/, 'OpenAI 协议层回复缺 FAKE-REPLY');
    console.log('  [协议层] OpenAI /v1/chat/completions OK');

    const codex = await curl(`${fake.base}/v1/responses`,
      { model: 'fake-model', input: 'hi' });
    assert.strictEqual(codex.status, 200, `Codex /v1/responses 协议层不可达: ${codex.body.slice(0, 80)}`);
    assert.match(codex.body, /FAKE-REPLY|response/, 'Codex 协议层回复缺标记');
    console.log('  [协议层] Codex /v1/responses OK');
  }

  await withSandbox({ seedPi: true, seedClaude: true, seedCodex: true }, async (sb) => {
    // ---- 层 2: 驱动层 —— 4 家真 create()+drive() 拿回 FAKE-REPLY ----

    // codex
    {
      const drv = await getDriver('codex');
      const s = await drv.create({
        cwd: sb.cwd, model: 'fake-model',
        baseUrl: fake.base, apiKey: 'fake-key', provider: 'fake',
        env: { CODEX_HOME: sb.codexHome },
      });
      const reply = await withTimeout(drv.drive(s, '1+1=?'), 'codex drive');
      assert.ok(String(reply).includes('FAKE-REPLY'), `codex drive 没拿到假供应商回复: ${JSON.stringify(reply).slice(0, 80)}`);
      console.log('  [codex]', String(reply).slice(0, 60));
      await drv.dispose(s);
    }

    // dsh
    {
      const drv = await getDriver('dsh');
      process.env.DSH_BIN_JS = '/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js';
      process.env.DSH_HOME = path.join(sb.root, 'dsh-home'); // 会话根指沙箱,不读真 ~/.dsh
      process.env.DEEPSEEK_BASE_URL = fake.base + '/v1';
      process.env.DEEPSEEK_API_KEY = 'fake-key';
      const s = await drv.create({ cwd: sb.cwd, model: 'fake-model' });
      const reply = await withTimeout(drv.drive(s, '1+1=?'), 'dsh drive');
      assert.ok(String(reply).includes('FAKE-REPLY'), `dsh drive 没拿到假供应商回复: ${JSON.stringify(reply).slice(0, 80)}`);
      console.log('  [dsh]', String(reply).slice(0, 60));
      delete process.env.DEEPSEEK_BASE_URL;
      delete process.env.DEEPSEEK_API_KEY;
      delete process.env.DSH_HOME;
      await drv.dispose(s);
    }

    // pi
    {
      const drv = await getDriver('pi');
      const piAgentDir = path.join(sb.piHome, 'agent');
      await mkdir(piAgentDir, { recursive: true });
      // pi: models.json 定义 provider,auth.json 提供 key(credential 格式 {type,key})。
      // 两者都读 PI_CODING_AGENT_DIR 指向的目录(这是 pi 的 getAgentDir())。
      await writeFile(path.join(piAgentDir, 'models.json'), JSON.stringify({
        providers: {
          fake: {
            baseUrl: fake.base + '/v1',
            api: 'openai-completions',
            models: [{ id: 'fake-model', name: 'fake-model', reasoning: false, input: ['text'], contextWindow: 32000, maxTokens: 4096 }],
          },
        },
      }));
      await writeFile(path.join(piAgentDir, 'auth.json'),
        JSON.stringify({ fake: { type: 'api_key', key: 'fake-key' } }));
      process.env.PI_CODING_AGENT_DIR = piAgentDir;
      process.env.PI_MODEL = 'fake-model';
      process.env.PI_PROVIDER = 'fake';
      try {
        const s = await drv.create({ cwd: sb.cwd, model: 'fake-model' });
        const reply = await withTimeout(drv.drive(s, '1+1=?'), 'pi drive');
        assert.ok(String(reply).includes('FAKE-REPLY'), `pi drive 没拿到假供应商回复: ${JSON.stringify(reply).slice(0, 80)}`);
        console.log('  [pi]', String(reply).slice(0, 60));
        await drv.dispose(s);
      } finally {
        delete process.env.PI_CODING_AGENT_DIR;
        delete process.env.PI_MODEL;
        delete process.env.PI_PROVIDER;
      }
    }

    // opencode(进程内,OpenAI 兼容)。opencode 不读 OPENAI_BASE_URL;
    // 它从 cwd 下的 opencode.json 发现自定义 provider(见 opencode docs: project config)。
    {
      await writeFile(path.join(sb.cwd, 'opencode.json'), JSON.stringify({
        $schema: 'https://opencode.ai/config.json',
        provider: {
          fake: {
            npm: '@ai-sdk/openai-compatible',
            name: 'fake',
            options: { baseURL: fake.base + '/v1', apiKey: 'fake-key' },
            models: { 'fake-model': {} },
          },
        },
      }));
      const drv = await getDriver('opencode');
      try {
        const s = await drv.create({ cwd: sb.cwd, model: 'fake-model', provider: 'fake' });
        const reply = await withTimeout(drv.drive(s, '1+1=?'), 'opencode drive');
        assert.ok(String(reply).includes('FAKE-REPLY'), `opencode drive 没拿到假供应商回复: ${JSON.stringify(reply).slice(0, 80)}`);
        console.log('  [opencode]', String(reply).slice(0, 60));
        await drv.dispose(s);
      } finally {
        await unlink(path.join(sb.cwd, 'opencode.json')).catch(() => {});
      }
    }

    // claude: 真驱动。
    // 关键点:~/.claude/settings.json 的 env 块会把 ANTHROPIC_BASE_URL 覆盖成真代理(本机实测会 401),
    // 所以沙箱里用 settingSources: [](不加载任何 user/project settings)+ CLAUDE_CONFIG_DIR 指沙箱,
    // 让 shell 环境里的 ANTHROPIC_BASE_URL/ANTHROPIC_API_KEY 生效 → 打到假供应商。
    {
      const drv = await getDriver('claude');
      const cfgDir = path.join(sb.root, 'claude-config');
      await mkdir(cfgDir, { recursive: true });
      const s = await drv.create({
        cwd: sb.cwd,
        model: 'fake-model',
        settingSources: [],
        claudeConfigDir: cfgDir,
        env: {
          ANTHROPIC_BASE_URL: fake.base,       // Anthropic 协议打到假供应商
          ANTHROPIC_API_KEY: 'fake-key',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        },
      });
      const reply = await withTimeout(drv.drive(s, '1+1=?'), 'claude drive');
      assert.ok(String(reply).includes('FAKE-REPLY'), `claude drive 没拿到假供应商回复: ${JSON.stringify(reply).slice(0, 200)}`);
      console.log('  [claude]', String(reply).slice(0, 60));
      await drv.dispose(s);
    }

    // 断言:假供应商确实被命中(codex/dsh/pi/opencode 真打到了)
    const h = await fake.hits();
    const total = Object.values(h).reduce((a, b) => a + b, 0);
    assert.ok(total > 0, `假供应商零命中 —— drive 没打到假供应商: ${JSON.stringify(h)}`);
    console.log('  [假供应商命中]', JSON.stringify(h));
  });
});
