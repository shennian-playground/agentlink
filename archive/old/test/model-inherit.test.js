// model-inherit.test.js — Pi 沿用模型: 用 sessionFile 读 model_change 继承
// 复现生产 bug: 种子 agent 只带 sessionFile(没 cwd) + 无 model →
//   绝不能用 cwd 最近文件读错会话的模型(会把 Qwen3.8-27B 之类别的模型继承过来)。
//
// 全程 mock SDK + TestSandbox(零真 token):
//   - AGENTLINK_PI_HOME 指向沙箱, piSessionsRoot() 指向沙箱
//   - 沙箱内预置 2 个会话文件: 真实的(sessionFile) + 错误的(cwd 最近文件)
//   - 断言: 会话拿到的是 sessionFile 的模型, 不是 cwd 最近文件的

import { fileURLToPath } from 'node:url';
process.env.PI_SDK_PATH = fileURLToPath(new URL('./helpers/mock-sdk.mjs', import.meta.url));

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { withSandbox } from './helpers/sandbox.js';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const REPO = process.cwd();
const PI_MATRIX = [
  { model: 'cpa-test-model', provider: 'sensenova-test' },
  { model: 'fake-pi-model', provider: 'fake-provider' },
  { model: 'glm-9.9-fake', provider: 'fake-cpa' },
  { model: 'gpt-fake-42', provider: 'fake-openai' },
  { model: 'qwen-fake-3b', provider: 'fake-local' },
];

describe('Pi: 用 sessionFile 继承模型(不用 cwd 最近文件)', () => {
  for (const { model, provider } of PI_MATRIX) {
    test(`sessionFile 显式指定 + 无 model → 继承 sessionFile 的 model_change (${provider}/${model})`, async () => {
      await withSandbox({ seedPi: true, piModel: model, piProvider: provider }, async (sb) => {
        // 错误会话(cwd 最近文件): 同一个 --tmp-- 目录里再写一个不同模型的文件,
        // 记录错误的 cwd 推断逻辑会读什么(真 bug 的镜像: cwd 目录最近文件 ≠ sessionFile)
        const wrongPath = join(sb.piSessionsRoot, '--tmp--', 'zzz-wrong-model.jsonl');
        const wrongLines = [
          { type: 'session', version: 3, id: 'wrong-session', timestamp: new Date().toISOString(), cwd: '/tmp' },
          { type: 'model_change', id: 'wrong-mc', parentId: null, timestamp: new Date().toISOString(), provider: 'wrong-provider', modelId: 'wrong-model' },
        ];
        writeFileSync(wrongPath, wrongLines.map((l) => JSON.stringify(l)).join('\n') + '\n');

        // 错误 cwd 的最近文件(生产 bug 的镜像: cwd=process.cwd() 找 --<cwd>-- 最近文件)
        // 模拟 findRecentSessionFile(process.cwd()) 命中一个错误会话:
        // 写一个 decoy 文件到 cwd 派生目录, 验证 sessionFile 不再被 cwd 覆盖
        const decoyDir = join(sb.piSessionsRoot, `--${REPO.replace(/^\//, '').replace(/[/]/g, '-')}--`);
        mkdirSync(decoyDir, { recursive: true });
        const decoyPath = join(decoyDir, 'decoy.jsonl');
        writeFileSync(decoyPath, [
          { type: 'session', version: 3, id: 'decoy', timestamp: new Date().toISOString(), cwd: REPO },
          { type: 'model_change', id: 'decoy-mc', parentId: null, timestamp: new Date().toISOString(), provider: 'wrong-provider', modelId: 'wrong-qwen-default' },
        ].map((l) => JSON.stringify(l)).join('\n') + '\n');

        // 环境隔离: piSessionsRoot 指向沙箱
        process.env.AGENTLINK_PI_HOME = sb.root;
        try {
          const PiDriver = (await import('../src/drivers/pi.js')).default;
          const sessionFile = sb.piSessionsRoot + '/--tmp--/seed-pi-session-0001.jsonl';

          // cwd 故意 undefined(与生产种子 agent 相同: 没 cwd, process.cwd() 是 repo)
          // sessionFile 显式指定: 继承必须读 sessionFile, 不是 cwd 最近的 decoy
          const session = await PiDriver.create({ sessionFile });

          assert.equal(session.model?.id, model, `模型 id 应继承 sessionFile 的 model_change (${model}), 实际 ${session.model?.id}`);
          assert.equal(session.model?.provider, provider, `provider 应继承 sessionFile 的 model_change (${provider}), 实际 ${session.model?.provider}`);
        } finally {
          delete process.env.AGENTLINK_PI_HOME;
        }
      });
    });
  }

  test('宿主 shell 的 PI_MODEL/PI_PROVIDER 泄漏 → 不得覆盖 sessionFile 继承', async () => {
    await withSandbox({ seedPi: true, piModel: 'inherited-fake-model', piProvider: 'inherited-fake-provider' }, async (sb) => {
      process.env.AGENTLINK_PI_HOME = sb.root;
      // 镜像生产事故: 启动 agentlink 的 shell 是 Pi 会话, 带着宿主模型的 env
      const oldModel = process.env.PI_MODEL;
      const oldProv = process.env.PI_PROVIDER;
      process.env.PI_MODEL = 'host-shell-model';
      process.env.PI_PROVIDER = 'host-shell-provider';
      try {
        const PiDriver = (await import('../src/drivers/pi.js')).default;
        const sessionFile = sb.piSessionsRoot + '/--tmp--/seed-pi-session-0001.jsonl';
        const session = await PiDriver.create({ sessionFile });
        assert.equal(session.model?.id, 'inherited-fake-model', `不得读宿主 PI_MODEL, 实际 ${session.model?.id}`);
        assert.equal(session.model?.provider, 'inherited-fake-provider');
      } finally {
        if (oldModel === undefined) delete process.env.PI_MODEL; else process.env.PI_MODEL = oldModel;
        if (oldProv === undefined) delete process.env.PI_PROVIDER; else process.env.PI_PROVIDER = oldProv;
        delete process.env.AGENTLINK_PI_HOME;
      }
    });
  });

  test('显式 model 参数(agent 配置 pin)优先于 sessionFile 继承, provider 用参数不用 env', async () => {
    await withSandbox({ seedPi: true, piModel: 'inherited-fake-model', piProvider: 'inherited-fake-provider' }, async (sb) => {
      process.env.AGENTLINK_PI_HOME = sb.root;
      const oldProv = process.env.PI_PROVIDER;
      process.env.PI_PROVIDER = 'host-shell-provider';
      try {
        const PiDriver = (await import('../src/drivers/pi.js')).default;
        const sessionFile = sb.piSessionsRoot + '/--tmp--/seed-pi-session-0001.jsonl';
        const session = await PiDriver.create({ sessionFile, model: 'pinned-fake-model', provider: 'pinned-fake-provider' });
        assert.equal(session.model?.id, 'pinned-fake-model');
        assert.equal(session.model?.provider, 'pinned-fake-provider', 'provider 应来自参数, 不读宿主 PI_PROVIDER');
      } finally {
        if (oldProv === undefined) delete process.env.PI_PROVIDER; else process.env.PI_PROVIDER = oldProv;
        delete process.env.AGENTLINK_PI_HOME;
      }
    });
  });

  test('sessionFile 文件不存在 → 继承为 null(不读别的文件兜底)', async () => {
    await withSandbox({}, async (sb) => {
      process.env.AGENTLINK_PI_HOME = sb.root;
      try {
        const PiDriver = (await import('../src/drivers/pi.js')).default;
        // 不存在的显式 sessionFile: 继承时必须为 null(不读 cwd 最近文件兜底)
        const sessionFile = sb.root + '/nonexistent/x.jsonl';
        const session = await PiDriver.create({ sessionFile });
        // 没 inherit → m=undefined → mock 的 resolveCliModel 回传 default mock-model
        // (这证明继承没被误用; 关键是不崩、不继承错误模型)
        assert.ok(session.model, '会话必须创建成功');
        assert.notEqual(session.model?.id, 'wrong-qwen-default', '绝不继承 cwd 最近文件的模型');
      } finally {
        delete process.env.AGENTLINK_PI_HOME;
      }
    });
  });
});
