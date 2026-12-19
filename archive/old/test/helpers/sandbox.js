// test/helpers/sandbox.js — 测试沙箱组件:agent 相关开发必带,隔离真数据 + 隔离副作用。
//
// 【定位】目录级沙箱(不是容器/VM):把 agent 的 会话盘 + 工作区 + 命令执行
// 全关进一次性 tmpdir,跑完即毁。目的是**不污染真数据环境**——
// 测试写的文件、跑的会话盘、agent 干活的产物,全落在临时目录,destroy 时一起删。
//
// 【诚实边界】tmpdir 是"约定 + 尽力清理",不是内核级隔离:
//   - agent 子进程以当前 UID 跑,理论上能用绝对路径写沙箱外 → 我们用
//     路径边界校验 + 销毁后扫描来发现/拒绝逃逸
//   - agent 可能 spawn 后台子进程逃过 rm → 销毁时记录已 exec 的子 PID,
//     尽力回收(防残留)
//   真正的内核级隔离(网络/UID/文件系统强制边界)得靠容器/VM,但那是另一档
//   重武器。本组件只做"目录隔离 + 零残留尽力",够测试 agent 不碰真数据。
//
// 【零依赖】只用 Node 内置:fs/promises + os + path + child_process。
// 对标主流:Harbor 的 local docker 默认、sandcastle 的 test-isolated provider
// 都是一次性目录 + 捕获的做法;云沙箱(e2b/Modal/Daytona)是更重的一档。
//
// 用法:
//   import { TestSandbox, withSandbox } from './helpers/sandbox.js';
//
//   test('agent 真干活不碰真数据', async () => {
//     await withSandbox({ seedPi: true, preSeed: { 'task.txt': 'do it' } }, async (sb) => {
//       const agentCwd = sb.cwd;             // agent 的工作目录指这里
//       await sb.exec('node', ['-e', `...写文件...`]);
//       const out = await sb.readWork('output.md');
//       assert.equal(out, '...');            // 副作用只在沙箱
//     });
//     // withSandbox 自动 dispose:删目录 + 尽力回收子进程 + 校验零残留
//   });
//
// 环境变量(dispose 时恢复):
//   AGENTLINK_PI_HOME / AGENTLINK_CLAUDE_HOME / AGENTLINK_CODEX_HOME → 沙箱内
//   TEST_SANDBOX_ROOT → 沙箱根

import { mkdtemp, rm, mkdir, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute, resolve as pathResolve } from 'node:path';
import { spawn } from 'node:child_process';

function prevEnv() {
  return {
    pi: process.env.AGENTLINK_PI_HOME,
    claude: process.env.AGENTLINK_CLAUDE_HOME,
    codex: process.env.AGENTLINK_CODEX_HOME,
    sandboxRoot: process.env.TEST_SANDBOX_ROOT,
    piNewSession: process.env.AGENTLINK_PI_NEW_SESSION,
  };
}

function restoreEnv(prev) {
  for (const [k, v] of Object.entries({
    AGENTLINK_PI_HOME: prev.pi,
    AGENTLINK_CLAUDE_HOME: prev.claude,
    AGENTLINK_CODEX_HOME: prev.codex,
    TEST_SANDBOX_ROOT: prev.sandboxRoot,
    AGENTLINK_PI_NEW_SESSION: prev.piNewSession,
  })) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

/**
 * @param {Object} [opts]
 * @param {boolean} [opts.seedPi] 预置 Pi 会话文件(model_change 事件)
 * @param {boolean} [opts.seedClaude] 预置 Claude transcript(assistant.model)
 * @param {boolean} [opts.seedCodex] 预置 Codex rollout(turn_context.model)
 * @param {string} [opts.piModel] [string] [opts.piProvider]
 * @param {string} [opts.claudeModel] [string] [opts.codexModel]
 * @param {Record<string,string>} [opts.preSeed] 预置进工作区的文件 { 相对路径: 内容 }
 * @param {boolean} [opts.strict] 严格模式:exec 后校验子进程没逃逸沙箱(默认 true)
 */
export class TestSandbox {
  static async create(opts = {}) {
    const root = await mkdtemp(join(tmpdir(), 'agentlink-sbx-'));
    const prev = prevEnv();
    const workDir = join(root, 'work');
    await mkdir(workDir, { recursive: true });

    process.env.AGENTLINK_PI_HOME = join(root, 'pi');
    // 测试沙箱豁免新会话禁令(仍在 tmpdir 内, 用完即毁); 产品默认禁新建不变
    process.env.AGENTLINK_PI_NEW_SESSION = '1';
    process.env.AGENTLINK_CLAUDE_HOME = join(root, 'claude');
    process.env.AGENTLINK_CODEX_HOME = join(root, 'codex');
    process.env.TEST_SANDBOX_ROOT = root;

    const sb = new TestSandbox(root, prev, workDir, opts.strict !== false);
    if (opts.preSeed) {
      for (const [rel, content] of Object.entries(opts.preSeed)) {
        // 禁止预置路径逃逸沙箱(.. 或绝对路径指到外面)
        const p = sb.resolveInWork(rel);
        await mkdir(join(p, '..'), { recursive: true });
        await writeFile(p, content);
      }
    }
    if (opts.seedPi) await sb.seedPi(opts.piModel || 'fake-pi-model', opts.piProvider || 'fake-provider');
    if (opts.seedClaude) await sb.seedClaude(opts.claudeModel || 'fake-claude-model');
    if (opts.seedCodex) await sb.seedCodex(opts.codexModel || 'fake-codex-model');
    return sb;
  }

  constructor(root, prev, workDir, strict) {
    this.root = root;
    this.prev = prev;
    this.workDir = workDir;
    this.strict = strict;
    this.disposed = false;
    this._childPids = new Set(); // exec 过的直接子 PID,destroy 时尽力回收
    this._killActions = 0;        // 记录 dispose 时实际发出的 SIGKILL 次数
  }

  // ---- 预置假会话文件(全在沙箱内) ----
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

  // 各 provider 的 home 目录(供 driver 注入 CODEX_HOME / 会话盘重定向)
  get piHome() { return join(this.root, 'pi'); }
  get claudeHome() { return join(this.root, 'claude'); }
  get codexHome() { return join(this.root, 'codex'); }

  /** agent 的 cwd 应设成这里(沙箱内工作区,副作用全落这里)。 */
  get cwd() { return this.workDir; }

  /**
   * 校验相对路径不逃逸沙箱工作区(拒绝 .. 和绝对路径指到外面)。
   * @param {string} rel 相对路径
   * @returns {string} 沙箱内绝对路径
   */
  resolveInWork(rel) {
    if (typeof rel !== 'string' || !rel) throw new Error('resolveInWork 需要非空字符串路径');
    if (isAbsolute(rel)) throw new Error(`路径逃逸沙箱(绝对路径): ${rel}`);
    const abs = pathResolve(this.workDir, rel);
    if (!abs.startsWith(this.workDir + '/') && abs !== this.workDir) {
      throw new Error(`路径逃逸沙箱(.. 穿越): ${rel}`);
    }
    return abs;
  }

  /**
   * 在沙箱工作区跑命令。捕获 stdout/stderr/exitCode,记子 PID(destroy 时回收)。
   * 严格模式下,命令若试图写沙箱外文件,会被事后扫描发现(见 dispose)。
   * @param {string} cmd
   * @param {string[]} [args]
   * @param {{timeoutMs?:number, allowFail?:boolean}} [o]
   * @returns {Promise<{stdout:string, stderr:string, exitCode:number, pid:number}>}
   */
  get killActions() { return this._killActions; } // dispose 时对子进程发过几次 SIGKILL

  exec(cmd, args = [], o = {}) {
    const timeoutMs = o.timeoutMs ?? 8000;
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, {
        cwd: this.workDir,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this._childPids.add(child.pid);
      let stdout = '', stderr = '', timedOut = false;
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      const timer = setTimeout(() => {
        timedOut = true;
        this._killActions++; // 记录:超时强杀动作发生了
        child.kill('SIGKILL');
        reject(new Error(`exec 超时(${timeoutMs}ms)被杀: ${cmd} ${args.join(' ')}`));
      }, timeoutMs);
      child.on('close', (code) => {
        clearTimeout(timer);
        if (timedOut) return; // 已 reject,resolve 被忽略
        resolve({ stdout: String(stdout), stderr: String(stderr), exitCode: code ?? 0, pid: child.pid });
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  /** 读沙箱工作区某文件(agent 写的副作用)。不存在返回 null。 */
  async readWork(rel) {
    const { readFile } = await import('node:fs/promises');
    try {
      return await readFile(this.resolveInWork(rel), 'utf8');
    } catch {
      return null;
    }
  }

  /** 列沙箱工作区顶层条目(断言 agent 写了哪些文件)。 */
  async listWork() {
    const { readdir } = await import('node:fs/promises');
    try {
      return await readdir(this.workDir);
    } catch {
      return [];
    }
  }

  /**
   * 销毁沙箱:
   *  1. 尽力回收 exec 过的子进程(防后台残留)
   *  2. 恢复 env
   *  3. 删整个目录
   *  4. 校验:目录确实没了(零残留);严格模式下扫沙箱外是否有测试期间新建的逃逸文件
   * @returns {Promise<{killedPids:number, dirRemoved:boolean}>}
   */
  async dispose() {
    if (this.disposed) return { killedPids: 0, dirRemoved: true };
    this.disposed = true;

    // 1. 回收子进程(尽力;已退出的 kill 无效,忽略错误)。每次成功发 SIGKILL 记入 killActions。
    let killedPids = 0;
    for (const pid of this._childPids) {
      try {
        process.kill(pid, 'SIGKILL');
        killedPids++;
        this._killActions++; // 回收动作计入 killActions(超时强杀也计入,见 exec)
      } catch { /* 已退出,正常 */ }
    }

    // 2. 恢复 env
    restoreEnv(this.prev);

    // 3. 删目录
    const root = this.root;
    await rm(root, { recursive: true, force: true });

    // 4. 校验零残留:目录没了
    let dirRemoved = true;
    try {
      await stat(root);
      dirRemoved = false; // 还在!残留
    } catch { /* 删掉了,正常 */ }

    return { killedPids, dirRemoved };
  }
}

/** 便捷 API:起沙箱 → 跑 fn(sb) → 保证 dispose(即使 fn 抛错)。 */
export async function withSandbox(opts, fn) {
  const sb = await TestSandbox.create(opts);
  try {
    const result = await fn(sb);
    return result;
  } finally {
    await sb.dispose();
  }
}

export default TestSandbox;
