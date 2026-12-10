// supervisor-sandbox.test.js — 监工链路在沙箱里:读(隔离)会话盘 → 同渠道旁路 → 判读。
// 全假:假 provider + 假模型 + 沙箱会话盘。验证"缓存命中前提=同渠道同模型"端到端。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Supervisor } from '../src/supervisor.js';
import { SupervisorChannel } from '../src/supervisor-channel.js';
import { normalizeModel } from '../src/drivers/index.js';
import { withSandbox } from './helpers/sandbox.js';

function startFakeProvider() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const j = JSON.parse(body || '{}');
        const msgs = Array.isArray(j.messages) ? j.messages : [];
        seen.push({ n: msgs.length, model: j.model, last: msgs[msgs.length - 1]?.content?.slice(0, 50) });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: `VERDICT(${msgs.length})` } }] }));
      });
      return;
    }
    res.writeHead(404); res.end('{}');
  });
  const started = new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return started.then(() => ({
    srv, port: srv.address().port,
    baseUrl: `http://127.0.0.1:${srv.address().port}/v1`,
    seen,
    stop: () => new Promise((r) => srv.close(r)),
  }));
}

function fakeDriver({ model, historySize = 3 }) {
  const hist = [
    { role: 'user', content: '任务:重构 store' },
    { role: 'assistant', content: '已重构' },
    { role: 'user', content: '再测一遍' },
  ];
  return {
    name: 'fake-supervised',
    history: async () => hist,
    describeModel: async () => normalizeModel(model),
  };
}

describe('监工 + 沙箱 + 假 provider:同渠道同模型命中', () => {
  test('同模型:check 成功,假 provider 收到完整前缀 + 同模型', async () => {
    const provider = await startFakeProvider();
    try {
      await withSandbox({ seedPi: true }, async (sb) => {
        const channel = new SupervisorChannel({ baseUrl: provider.baseUrl, apiKey: 'fake', model: 'fake-model' });
        const d = fakeDriver({ model: { provider: 'fake', id: 'fake-model', source: 'inherited' } });
        const session = { sessionFile: sb.piSessionsRoot + '/--tmp--/seed-pi-session-0001.jsonl' };
        const sup = new Supervisor({ driver: d, session, channel, strictModel: true });
        const res = await sup.check();
        assert.match(res.text, /VERDICT/);
        assert.equal(res.modelWarning, null, '同模型无警告');
        const last = provider.seen[provider.seen.length - 1];
        assert.equal(last.model, 'fake-model', '旁路请求应与监工渠道同模型');
        assert.ok(last.n >= 3, '前缀应含会话历史');
      });
    } finally {
      await provider.stop();
    }
  });

  test('模型不一致 + strict:拒绝(缓存会全 miss)', async () => {
    const provider = await startFakeProvider();
    try {
      const channel = new SupervisorChannel({ baseUrl: provider.baseUrl, apiKey: 'fake', model: 'fake-model' });
      const d = fakeDriver({ model: { provider: 'fake', id: 'DIFFERENT-MODEL', source: 'inherited' } });
      const sup = new Supervisor({ driver: d, session: {}, channel, strictModel: true });
      await assert.rejects(() => sup.check(), /模型不一致/);
    } finally {
      await provider.stop();
    }
  });

  test('非 strict:不拒绝但带警告(用户应知情缓存白搭)', async () => {
    const provider = await startFakeProvider();
    try {
      const channel = new SupervisorChannel({ baseUrl: provider.baseUrl, apiKey: 'fake', model: 'fake-model' });
      const d = fakeDriver({ model: { provider: 'fake', id: 'OTHER', source: 'inherited' } });
      const sup = new Supervisor({ driver: d, session: {}, channel, strictModel: false });
      const res = await sup.check();
      assert.ok(res.modelWarning, '非 strict 应带 modelWarning');
      assert.match(res.modelWarning, /OTHER/);
    } finally {
      await provider.stop();
    }
  });
});
