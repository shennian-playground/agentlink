// agent-sandbox.test.js — "让 agent 真干活"的测试:副作用关进目录沙箱,跑完即毁。
// 对标 agent 评测圈主流:隔离 agent 的文件/命令副作用到一次性目录。
// 本测试里 agent 的 cwd = sb.cwd(沙箱内),它写的文件/跑的命令全落沙箱,
// 绝不污染开发机;并硬断言 dispose 后:目录没了 + 子进程被回收 + 零残留。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { withSandbox, TestSandbox } from './helpers/sandbox.js';

describe('agent 真干活:副作用隔离在目录沙箱', () => {
  test('agent 在 sb.cwd 里写文件 → 副作用只在沙箱,开发机无痕迹', async () => {
    await withSandbox({ preSeed: { 'task.txt': 'do the thing' } }, async (sb) => {
      assert.ok(sb.cwd.startsWith(sb.root), 'cwd 必须在沙箱内');
      const task = await sb.readWork('task.txt');
      assert.equal(task, 'do the thing');

      // agent 干活:在工作区写产物
      const { stdout } = await sb.exec('node', [
        '-e',
        `const fs=require('fs');fs.writeFileSync('output.md','DONE: '+fs.readFileSync('task.txt','utf8'));console.log('wrote output.md')`,
      ]);
      assert.match(stdout, /wrote output\.md/);

      // 副作用落沙箱
      assert.equal(await sb.readWork('output.md'), 'DONE: do the thing');
      const files = await sb.listWork();
      assert.ok(files.includes('output.md'));
      assert.ok(files.includes('task.txt'));

      // 关键:开发机(真 cwd)绝不能出现
      assert.equal(existsSync('output.md'), false, '开发机根目录不能出现 agent 产物');
    });
  });

  test('exec 捕获 stdout/stderr/exitCode', async () => {
    await withSandbox({}, async (sb) => {
      const ok = await sb.exec('echo', ['hello-sandbox']);
      assert.equal(ok.exitCode, 0);
      assert.match(ok.stdout, /hello-sandbox/);
      assert.ok(ok.pid > 0, '应回报子进程 PID');

      const bad = await sb.exec('node', ['-e', 'process.exit(3)']);
      assert.equal(bad.exitCode, 3);

      const err = await sb.exec('node', ['-e', 'console.error("oops");process.exit(1)']);
      assert.match(err.stderr, /oops/);
    });
  });

  test('路径边界:preSeed/readWork 拒绝 .. 与绝对路径逃逸', async () => {
    await withSandbox({ preSeed: { 'a.txt': 'x' } }, async (sb) => {
      // readWork 拒绝 .. 穿越
      assert.equal(await sb.readWork('../outside.txt'), null);
      // resolveInWork 对绝对路径/.. 抛错
      assert.throws(() => sb.resolveInWork('/etc/passwd'), /逃逸/);
      assert.throws(() => sb.resolveInWork('../../etc'), /逃逸/);
    });
  });

  test('超时命令被强杀(防 agent 测试卡死)', async () => {
    await withSandbox({}, async (sb) => {
      let killed = false;
      try {
        await sb.exec('node', ['-e', 'setTimeout(()=>{},30000)'], { timeoutMs: 300 });
      } catch (e) {
        // 超时 reject;同时 dispose 时 killActions 应增加
      }
      // 用直接 TestSandbox 验证 killActions
    });
    // 换个直接验证:超时后 killActions >= 1
    const sb = await TestSandbox.create({});
    try {
      await sb.exec('node', ['-e', 'setTimeout(()=>{},30000)'], { timeoutMs: 300 });
      throw new Error('应超时 reject');
    } catch (e) {
      assert.match(e.message, /超时.*被杀/, '超时应明确报错');
    }
    assert.ok(sb.killActions >= 1, '超时应对子进程发 SIGKILL(记录到 killActions)');
    await sb.dispose();
  });
});

describe('零残留验证(destroy 后不留东西)', () => {
  test('dispose 后沙箱目录真的没了', async () => {
    const sb = await TestSandbox.create({});
    await sb.exec('node', ['-e', `require('fs').writeFileSync('artifact.log','x')`]);
    const root = sb.root;
    assert.ok(existsSync(root), 'dispose 前沙箱在');
    const r = await sb.dispose();
    assert.equal(r.dirRemoved, true, 'dispose 应删掉目录');
    assert.equal(existsSync(root), false, '目录确实没了');
  });

  test('dispose 回收 exec 过的子进程(防后台残留)', async () => {
    const sb = await TestSandbox.create({});
    // 直接 spawn 一个挂住不退的驻留子进程(模拟 agent 开了后台进程),
    // 不经 exec(exec 会等 close),手动记 PID 到 _childPids 再 dispose
    const { spawn } = await import('node:child_process');
    const bg = spawn('node', ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', detached: false });
    sb._childPids.add(bg.pid); // 模拟 agent 后台子进程
    // 给子进程一点时间真正起来(PID 分配 + 进入 set state)
    await new Promise((r) => setTimeout(r, 150));
    const r = await sb.dispose();
    assert.ok(r.killedPids >= 1, 'dispose 应对驻留子进程发 SIGKILL');
    assert.ok(sb.killActions >= 1, 'killActions 记录到回收动作');
  });

  test('dispose 幂等:重复调不崩,第二次不重复动作', async () => {
    const sb = await TestSandbox.create({});
    await sb.exec('true', []);
    const r1 = await sb.dispose();
    const r2 = await sb.dispose();
    assert.equal(r2.killedPids, 0, '第二次 dispose 不应再回收(已 disposed)');
    assert.equal(r2.dirRemoved, true);
  });
});

describe('沙箱不污染真数据(会话盘 env 隔离)', () => {
  test('agent 会话盘 env 指进沙箱,真 ~/ 不在其列', async () => {
    await withSandbox({ seedPi: true, seedClaude: true, seedCodex: true }, async (sb) => {
      assert.ok(process.env.AGENTLINK_PI_HOME.startsWith(sb.root));
      assert.ok(process.env.AGENTLINK_CLAUDE_HOME.startsWith(sb.root));
      assert.ok(process.env.AGENTLINK_CODEX_HOME.startsWith(sb.root));
      // 真数据目录(开发机)不是沙箱子路径
      assert.ok(!process.env.AGENTLINK_PI_HOME.includes('/home/'));
    });
  });

  test('withSandbox 结束后 env 恢复(没把沙箱路径漏到测试外)', async () => {
    const before = process.env.TEST_SANDBOX_ROOT; // 通常 undefined
    await withSandbox({}, async () => {
      assert.ok(process.env.TEST_SANDBOX_ROOT, '测试内 env 已设');
    });
    // 测试后:要么恢复原值,要么被删
    assert.ok(process.env.TEST_SANDBOX_ROOT === before || process.env.TEST_SANDBOX_ROOT === undefined,
      'withSandbox 结束应恢复 env,不能把沙箱路径漏出去');
  });
});
