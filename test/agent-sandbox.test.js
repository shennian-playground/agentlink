// agent-sandbox.test.js — "让 agent 真干活"的测试:副作用关进沙箱,跑完即毁。
// 对标 agent 评测圈主流:隔离 agent 的文件/命令副作用到一次性目录。
// 本测试里 agent 的 cwd = sb.cwd(沙箱内),它写的文件/跑的命令全落沙箱,
// 绝不污染开发机;并断言沙箱销毁后工作区也一起没了。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { withSandbox, TestSandbox } from './helpers/sandbox.js';

describe('agent 真干活:副作用隔离在沙箱', () => {
  test('agent 在 sb.cwd 里写文件 → 副作用只在沙箱,开发机无痕迹', async () => {
    await withSandbox({ preSeed: { 'task.txt': 'do the thing' } }, async (sb) => {
      // agent 的工作目录 = 沙箱内 workDir
      assert.ok(sb.cwd.startsWith(sb.root), 'cwd 必须在沙箱内');
      // agent 读预置任务(它真能读到,不是空的)
      const task = await sb.readWork('task.txt');
      assert.equal(task, 'do the thing');

      // agent 干活:在工作区写一个产物文件(模拟 agent 产出)
      const { stdout } = await sb.exec('node', [
        '-e',
        `const fs=require('fs');fs.writeFileSync('output.md','DONE: '+fs.readFileSync('task.txt','utf8'));console.log('wrote output.md')`,
      ]);
      assert.match(stdout, /wrote output\.md/);

      // 断言副作用落在沙箱工作区
      const out = await sb.readWork('output.md');
      assert.equal(out, 'DONE: do the thing', 'agent 产物在沙箱工作区');

      const files = await sb.listWork();
      assert.ok(files.includes('output.md'));
      assert.ok(files.includes('task.txt'));

      // 关键:开发机(真 cwd)绝不能出现这些文件
      assert.equal(existsSync('output.md'), false, '开发机根目录不能出现 agent 产物');
    });
    // withSandbox 已 dispose:沙箱目录被删
  });

  test('agent 跑命令:exec 捕获 stdout/stderr/exitCode', async () => {
    await withSandbox({}, async (sb) => {
      const ok = await sb.exec('echo', ['hello-sandbox']);
      assert.equal(ok.exitCode, 0);
      assert.match(ok.stdout, /hello-sandbox/);

      const bad = await sb.exec('node', ['-e', 'process.exit(3)']);
      assert.equal(bad.exitCode, 3, '非 0 退出码被如实捕获');

      const err = await sb.exec('node', ['-e', 'console.error("oops");process.exit(1)']);
      assert.match(err.stderr, /oops/);
    });
  });

  test('agent 干活的副作用随沙箱销毁:dispose 后工作区没了', async () => {
    const sb = await TestSandbox.create({});
    await sb.exec('node', ['-e', `require('fs').writeFileSync('artifact.log','x')`]);
    const wd = sb.cwd;
    assert.ok(existsSync(wd), 'dispose 前工作区在');
    await sb.dispose();
    assert.equal(existsSync(wd), false, 'dispose 后整个沙箱(含工作区)被删');
  });

  test('超时命令被强杀(防 agent 测试卡死)', async () => {
    await withSandbox({}, async (sb) => {
      await assert.rejects(
        () => sb.exec('node', ['-e', 'setTimeout(()=>{},30000)'], 300), // 300ms 超时
        /超时被杀/,
      );
    });
  });
});

describe('沙箱不污染真数据(agent 会话盘隔离)', () => {
  test('agent 会话盘 env 指进沙箱,真 ~/ 目录不在其列', async () => {
    await withSandbox({ seedPi: true, seedClaude: true, seedCodex: true }, async (sb) => {
      // driver 读盘时用的路径(env)全在沙箱内
      assert.ok(process.env.AGENTLINK_PI_HOME.startsWith(sb.root));
      assert.ok(process.env.AGENTLINK_CLAUDE_HOME.startsWith(sb.root));
      assert.ok(process.env.AGENTLINK_CODEX_HOME.startsWith(sb.root));
      // 真数据目录(开发机)不受影响 —— 它们不是沙箱的子路径
      assert.ok(!process.env.AGENTLINK_PI_HOME.includes('/home/'));
    });
  });
});
