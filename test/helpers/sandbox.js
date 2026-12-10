// test/helpers/sandbox.js — 测试沙箱组件:agent 相关开发必带,隔离真数据 + 隔离副作用。
//
// 为什么必带:
//   agent 会 (a) 读写各家会话盘(~/.pi ~/.claude ~/.codex),(b) 在 cwd 里真干活
//   (写文件/跑命令)。测试绝不能污染开发机。本组件一次性目录,跑完即毁:
//     - 会话盘路径指进沙箱(隔离 (a))
//     - 提供 workDir(沙箱内工作区,agent 的 cwd 指这里,隔离 (b))
//     - exec() 在 workDir 里跑命令并捕获 stdout/stderr(可断言 agent 的副作用)
//
// 零依赖:只用 Node 内置(fs/promises + os + path + child_process),符合 0-npm-dep。
// 对标 agent 评测圈主流沙箱(E2B/Modal 是云;本地进程级 = 一次性 tmpdir + 捕获,
// 见 docs/DECISION 与 sandcastle 的 test-isolated provider 同款做法)。
//
// 用法:
//   import { TestSandbox, withSandbox } from './helpers/sandbox.js';
//
//   // 一行套住测试体(自动 dispose,即使断言失败也清理)
//   test('agent 在沙箱里真干活', async () => {
//     await withSandbox({ seedPi: true, preSeed: { 'notes.md': 'hello' } }, async (sb) => {
//       // sb.envForCwd('/somewhere') → 该 cwd 应设的 env(会话盘隔离)
//       // sb.exec('node -e "..."') → 在 sb.workDir 里跑命令
//       // 跑完 sb.dispose() 自动删掉整个目录
//     });
//   });
//
// 环境变量(dispose 时恢复):
//   AGENTLINK_PI_HOME / AGENTLINK_CLAUDE_HOME / AGENTLINK_CODEX_HOME → 沙箱内
//   TEST_SANDBOX_ROOT → 沙箱根

import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';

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
 * @param {Object} [opts]
 * @param {boolean} [opts.seedPi]
 * @param {boolean} [opts.seedClaude]
 * @param {boolean} [opts.seedCodex]
 * @param {string} [opts.piModel] [string] [opts.piProvider]
 * @param {string} [opts.claudeModel] [string] [opts.codexModel]
 * @param {Record<string,string>} [opts.preSeed] 预置进 workDir 的文件 { 相对路径: 内容 }
 */
export class TestSandbox {
  static async create(opts = {}) {
    const root = await mkdtemp(join(tmpdir(), 'agentlink-sbx-'));
    const prev = prevEnv();

    const workDir = join(root, 'work');
    await mkdir(workDir, { recursive: true });

    process.env.AGENTLINK_PI_HOME = join(root, 'pi');
    process.env.AGENTLINK_CLAUDE_HOME = join(root, 'claude');
    process.env.AGENTLINK_CODEX_HOME = join(root, 'codex');
    process.env.TEST_SANDBOX_ROOT = root;

    const sb = new TestSandbox(root, prev, workDir);
    if (opts.preSeed) {
      for (const [rel, content] of Object.entries(opts.preSeed)) {
        const p = join(workDir, rel);
        await mkdir(join(p, '..'), { recursive: true });
        await writeFile(p, content);
      }
    }
    if (opts.seedPi) await sb.seedPi(opts.piModel || 'fake-pi-model', opts.piProvider || 'fake-provider');
    if (opts.seedClaude) await sb.seedClaude(opts.claudeModel || 'fake-claude-model');
    if (opts.seedCodex) await sb.seedCodex(opts.codexModel || 'fake-codex-model');
    return sb;
  }

  constructor(root, prev, workDir) {
    this.root = root;
    this.prev = prev;
    this.workDir = workDir;
    this.disposed = false;
  }

  // ---- 预置假会话文件 ----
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

  /** agent 的 cwd 应设成这里(沙箱内工作区,副作用全落这里)。 */
  get cwd() { return this.workDir; }

  /**
   * 在沙箱工作区里跑一条命令,捕获 stdout/stderr/exitCode。
   * 用于断言 agent(或测试自身)的副作用。超时强杀。
   * @param {string} cmd
   * @param {string[]} [args]
   * @param {number} [timeoutMs=8000]
   * @returns {Promise<{stdout:string, stderr:string, exitCode:number}>}
   */
  exec(cmd, args = [], timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      execFile(cmd, args, { cwd: this.workDir, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err && err.killed) return reject(new Error(`exec 超时被杀: ${cmd} ${args.join(' ')}`));
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), exitCode: err ? (typeof err.code === 'number' ? err.code : 1) : 0 });
      });
    });
  }

  /** 读沙箱工作区里某个文件(agent 写出来的副作用)。不存在返回 null。 */
  async readWork(rel) {
    const { readFile } = await import('node:fs/promises');
    try {
      return await readFile(join(this.workDir, rel), 'utf8');
    } catch {
      return null;
    }
  }

  /** 列出沙箱工作区顶层条目(断言 agent 写了哪些文件)。 */
  async listWork() {
    const { readdir } = await import('node:fs/promises');
    try {
      return await readdir(this.workDir);
    } catch {
      return [];
    }
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    restoreEnv(this.prev);
    await rm(this.root, { recursive: true, force: true });
  }
}

/** 便捷 API:起沙箱 → 跑 fn(sb) → 保证 dispose。 */
export async function withSandbox(opts, fn) {
  const sb = await TestSandbox.create(opts);
  try {
    await fn(sb);
  } finally {
    await sb.dispose();
  }
}

export default TestSandbox;
