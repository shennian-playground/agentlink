// test/helpers/sandbox.js — 测试沙箱组件:agent 相关开发必带,隔离真数据。
//
// 为什么必带:
//   agent 驱动会读写各家会话盘(~/.pi ~/.claude ~/.codex)。测试绝不能碰真数据。
//   本组件起一个 mkdtemp 沙箱,把所有会话盘路径指进沙箱,并预置可选的假会话
//   文件(供 readSessionModel / history / 沿用测试用),after 时整目录删除。
//
// 零依赖:只用 Node 内置(fs/promises + os + path),符合项目 0-npm-dep 核心原则。
//
// 用法:
//   import { TestSandbox, withSandbox } from './helpers/sandbox.js';
//
//   // 方式一:手动生命周期
//   const sb = TestSandbox.create({ seedPi: true });
//   try { ...测试... } finally { sb.dispose(); }
//
//   // 方式二:测试钩子(t.test 里用)
//   test('xxx', async () => {
//     await withSandbox({ seedPi: true }, async (sb) => {
//       // sb 自动在测试结束后 dispose
//     });
//   });
//
// 环境变量(测试专用,值指进沙箱;dispose 时恢复):
//   AGENTLINK_PI_HOME     → <沙箱>/pi
//   AGENTLINK_CLAUDE_HOME → <沙箱>/claude
//   AGENTLINK_CODEX_HOME  → <沙箱>/codex
//   TEST_SANDBOX_ROOT     → <沙箱根>

import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function prevEnv() {
  return {
    pi: process.env.AGENTLINK_PI_HOME,
    claude: process.env.AGENTLINK_CLAUDE_HOME,
    codex: process.env.AGENTLINK_CODEX_HOME,
    sandboxRoot: process.env.TEST_SANDBOX_ROOT,
  };
}

function restoreEnv(prev) {
  for (const [k, v] of Object.entries({
    AGENTLINK_PI_HOME: prev.pi,
    AGENTLINK_CLAUDE_HOME: prev.claude,
    AGENTLINK_CODEX_HOME: prev.codex,
    TEST_SANDBOX_ROOT: prev.sandboxRoot,
  })) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

/**
 * 起一个隔离沙箱,把三家的会话盘路径指进去。
 * @param {Object} [opts]
 * @param {boolean} [opts.seedPi] 预置 Pi 会话文件(含 model_change 事件)
 * @param {boolean} [opts.seedClaude] 预置 Claude transcript(assistant 消息带 model)
 * @param {boolean} [opts.seedCodex] 预置 Codex rollout(turn_context 带 model)
 * @param {{piModel?:string, piProvider?:string, claudeModel?:string, codexModel?:string}} [opts.models] 假模型名
 */
export class TestSandbox {
  static async create(opts = {}) {
    const root = await mkdtemp(join(tmpdir(), 'agentlink-sbx-'));
    const prev = prevEnv();

    process.env.AGENTLINK_PI_HOME = join(root, 'pi');
    process.env.AGENTLINK_CLAUDE_HOME = join(root, 'claude');
    process.env.AGENTLINK_CODEX_HOME = join(root, 'codex');
    process.env.TEST_SANDBOX_ROOT = root;

    const sb = new TestSandbox(root, prev);
    if (opts.seedPi) await sb.seedPi(opts.piModel || 'fake-pi-model', opts.piProvider || 'fake-provider');
    if (opts.seedClaude) await sb.seedClaude(opts.claudeModel || 'fake-claude-model');
    if (opts.seedCodex) await sb.seedCodex(opts.codexModel || 'fake-codex-model');
    return sb;
  }

  constructor(root, prev) {
    this.root = root;
    this.prev = prev;
    this.disposed = false;
  }

  /** 预置一个 Pi 会话文件:首行 type=session + 一条 model_change 事件。 */
  async seedPi(modelId = 'fake-pi-model', provider = 'fake-provider') {
    const dir = join(this.root, 'pi', 'agent', 'sessions', '--tmp--');
    await mkdir(dir, { recursive: true });
    const id = 'seed-pi-session-0001';
    const lines = [
      { type: 'session', version: 3, id, timestamp: new Date().toISOString(), cwd: '/tmp' },
      { type: 'model_change', id: 'mc1', parentId: null, timestamp: new Date().toISOString(), provider, modelId },
    ];
    await writeFile(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return id;
  }

  /** 预置一个 Claude transcript:一条 assistant 消息带 message.model。 */
  async seedClaude(model = 'fake-claude-model', slug = '-tmp') {
    const dir = join(this.root, 'claude', 'projects', slug);
    await mkdir(dir, { recursive: true });
    const id = 'seed-claude-session-0001';
    const lines = [
      { type: 'assistant', message: { role: 'assistant', model, content: [{ type: 'text', text: 'ok' }] }, sessionId: id },
    ];
    await writeFile(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return id;
  }

  /** 预置一个 Codex rollout:turn_context payload 带 model。 */
  async seedCodex(model = 'fake-codex-model') {
    const dir = join(this.root, 'codex', 'sessions');
    await mkdir(dir, { recursive: true });
    const id = 'seed-codex-thread-0001';
    const lines = [
      { type: 'turn_context', payload: { model }, timestamp: new Date().toISOString() },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }] } },
    ];
    await writeFile(join(dir, `rollout-${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return id;
  }

  get piSessionsRoot() { return join(this.root, 'pi', 'agent', 'sessions'); }
  get claudeProjectsRoot() { return join(this.root, 'claude', 'projects'); }
  get codexSessionsRoot() { return join(this.root, 'codex', 'sessions'); }

  /** 销毁沙箱:恢复 env + 删目录。幂等。 */
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    restoreEnv(this.prev);
    await rm(this.root, { recursive: true, force: true });
  }
}

/**
 * 便捷 API:起沙箱 → 跑 fn(sb) → 保证 dispose(即使 fn 抛错)。
 * 适合 t.test 里一行套住整个测试体。
 * @param {Object} [opts] 同 TestSandbox.create
 * @param {(sb:TestSandbox) => Promise<void> | void} fn
 */
export async function withSandbox(opts, fn) {
  const sb = await TestSandbox.create(opts);
  try {
    await fn(sb);
  } finally {
    await sb.dispose();
  }
}

export default TestSandbox;
