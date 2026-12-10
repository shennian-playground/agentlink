// test/helpers/sandbox.js — 测试沙箱组件:agent 相关开发必带,隔离真数据。
//
// 为什么必带:
//   agent 驱动会读写各家会话盘(~/.pi ~/.claude ~/.codex)。测试绝不能碰真数据。
//   本组件起一个 mkdtemp 沙箱,把所有会话盘路径指进沙箱,并预置可选的假会话
//   文件(供 readSessionModel / history / 沿用测试用),after 时整目录删除。
//
// 用法:
//   import { TestSandbox } from './helpers/sandbox.js';
//   const sb = TestSandbox.create();        // 起沙箱 + 设 env + 预置
//   try { ...测试... } finally { sb.dispose(); }
//
// 环境变量(测试专用,前缀 TEST_ 避免撞生产 env):
//   AGENTLINK_PI_HOME     → 沙箱/pi
//   AGENTLINK_CLAUDE_HOME → 沙箱/claude
//   AGENTLINK_CODEX_HOME  → 沙箱/codex
//   TEST_SANDBOX_ROOT     → 沙箱根目录(断言用)

import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 起一个隔离沙箱,把三家的会话盘路径指进去。
 * @param {Object} [opts]
 * @param {boolean} [opts.seedPi] 预置一个 Pi 会话文件(含 model_change 事件)
 * @param {boolean} [opts.seedClaude] 预置一个 Claude transcript(assistant 消息带 model)
 * @param {boolean} [opts.seedCodex] 预置一个 Codex rollout(turn_context 带 model)
 * @param {{piModel?:string, claudeModel?:string, codexModel?:string}} [opts.models] 假模型名
 */
export class TestSandbox {
  static create(opts = {}) {
    const root = mkdtempSync(join(tmpdir(), 'agentlink-sbx-'));
    const prev = {
      pi: process.env.AGENTLINK_PI_HOME,
      claude: process.env.AGENTLINK_CLAUDE_HOME,
      codex: process.env.AGENTLINK_CODEX_HOME,
      sandboxRoot: process.env.TEST_SANDBOX_ROOT,
    };

    const piRoot = join(root, 'pi', 'agent', 'sessions');
    const claudeRoot = join(root, 'claude', 'projects');
    const codexRoot = join(root, 'codex', 'sessions');

    process.env.AGENTLINK_PI_HOME = join(root, 'pi');
    process.env.AGENTLINK_CLAUDE_HOME = join(root, 'claude');
    process.env.AGENTLINK_CODEX_HOME = join(root, 'codex');
    process.env.TEST_SANDBOX_ROOT = root;

    // 预置假会话文件(可选)
    const sb = new TestSandbox(root, prev);
    if (opts.seedPi) sb.seedPi(opts.piModel || 'fake-pi-model', opts.piProvider || 'fake-provider');
    if (opts.seedClaude) sb.seedClaude(opts.claudeModel || 'fake-claude-model');
    if (opts.seedCodex) sb.seedCodex(opts.codexModel || 'fake-codex-model');
    return sb;
  }

  constructor(root, prev) {
    this.root = root;
    this.prev = prev;
  }

  /** 预置一个 Pi 会话文件:首行 type=session + 一条 model_change 事件。 */
  seedPi(modelId = 'fake-pi-model', provider = 'fake-provider') {
    const cwdSlug = '--tmp--'; // 模拟 cwd=/tmp
    const dir = join(this.root, 'pi', 'agent', 'sessions', cwdSlug);
    mkdirSync(dir, { recursive: true });
    const id = 'seed-pi-session-0001';
    const lines = [
      { type: 'session', version: 3, id, timestamp: new Date().toISOString(), cwd: '/tmp' },
      { type: 'model_change', id: 'mc1', parentId: null, timestamp: new Date().toISOString(), provider, modelId },
    ];
    writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return id;
  }

  /** 预置一个 Claude transcript:一条 assistant 消息带 message.model。 */
  seedClaude(model = 'fake-claude-model', slug = '-tmp') {
    const dir = join(this.root, 'claude', 'projects', slug);
    mkdirSync(dir, { recursive: true });
    const id = 'seed-claude-session-0001';
    const lines = [
      { type: 'assistant', message: { role: 'assistant', model, content: [{ type: 'text', text: 'ok' }] }, sessionId: id },
    ];
    writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return id;
  }

  /** 预置一个 Codex rollout:turn_context payload 带 model。 */
  seedCodex(model = 'fake-codex-model') {
    const dir = join(this.root, 'codex', 'sessions');
    mkdirSync(dir, { recursive: true });
    const id = 'seed-codex-thread-0001';
    const lines = [
      { type: 'turn_context', payload: { model }, timestamp: new Date().toISOString() },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }] } },
    ];
    writeFileSync(join(dir, `rollout-${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return id;
  }

  /** 沙箱内的 pi 会话根。 */
  get piSessionsRoot() { return join(this.root, 'pi', 'agent', 'sessions'); }
  get claudeProjectsRoot() { return join(this.root, 'claude', 'projects'); }
  get codexSessionsRoot() { return join(this.root, 'codex', 'sessions'); }

  /** 销毁沙箱:恢复 env + 删目录。可重复调(幂等)。 */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    // 恢复原 env(没有就删)
    for (const [k, v] of Object.entries({
      AGENTLINK_PI_HOME: this.prev.pi,
      AGENTLINK_CLAUDE_HOME: this.prev.claude,
      AGENTLINK_CODEX_HOME: this.prev.codex,
      TEST_SANDBOX_ROOT: this.prev.sandboxRoot,
    })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(this.root, { recursive: true, force: true });
  }
}

export default TestSandbox;
