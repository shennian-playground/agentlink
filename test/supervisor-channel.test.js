// supervisor-channel.test.js — 监工旁路客户端的纯逻辑测试。
//
// 覆盖:消息转换(各家历史 → OpenAI messages 前缀)、渠道构造校验。
// 不发真实请求(不碰 provider);网络路径用假 fetch 替换。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  SupervisorChannel,
  supervisorChannelFromEnv,
  toChatMessages,
} from '../src/supervisor-channel.js';

describe('toChatMessages(历史 → 前缀)', () => {
  test('保留 user/assistant 顺序', () => {
    const out = toChatMessages([
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'q2' },
    ]);
    assert.deepEqual(out, [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'q2' },
    ]);
  });

  test('Claude blocks 形态也能抽文本', () => {
    const out = toChatMessages([
      { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
    ]);
    assert.equal(out[0].content, 'hello');
  });

  test('OpenAI parts 形态也能抽文本', () => {
    const out = toChatMessages([
      { role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] },
    ]);
    assert.equal(out[0].content, 'hi');
  });

  test('跳过 tool/system 等非对话角色(只留主线程对话前缀)', () => {
    const out = toChatMessages([
      { role: 'user', content: 'q' },
      { role: 'tool', content: 'tool result' },
      { role: 'system', content: 'sys' },
      { role: 'assistant', content: 'a' },
    ]);
    assert.deepEqual(out.map((m) => m.role), ['user', 'assistant']);
  });

  test('空内容的消息被丢弃', () => {
    const out = toChatMessages([{ role: 'user', content: '' }, { role: 'user', content: 'x' }]);
    assert.equal(out.length, 1);
  });

  test('非数组输入返回空数组', () => {
    assert.deepEqual(toChatMessages(null), []);
    assert.deepEqual(toChatMessages(undefined), []);
  });
});

describe('SupervisorChannel 渠道约束', () => {
  test('必须给 baseUrl 与 model(同渠道前提)', () => {
    assert.throws(() => new SupervisorChannel({ model: 'm' }), /baseUrl/);
    assert.throws(() => new SupervisorChannel({ baseUrl: 'http://x/v1' }), /model/);
  });

  test('baseUrl 末尾斜杠被去掉', () => {
    const c = new SupervisorChannel({ baseUrl: 'http://x/v1//', model: 'm' });
    assert.equal(c.baseUrl, 'http://x/v1');
  });

  test('env 构造:缺配置报清晰错误', () => {
    assert.throws(() => supervisorChannelFromEnv({}), /SUPERVISOR_BASE_URL/);
  });

  test('env 构造:支持 OPENAI_* 等价变量', () => {
    const c = supervisorChannelFromEnv({
      OPENAI_BASE_URL: 'http://x/v1',
      OPENAI_API_KEY: 'k',
      OPENAI_MODEL: 'm',
    });
    assert.equal(c.baseUrl, 'http://x/v1');
    assert.equal(c.apiKey, 'k');
    assert.equal(c.model, 'm');
  });
});

describe('SupervisorChannel.ask(同渠道重放前缀)', () => {
  test('前缀原样 + 末尾追加监工问题,并发到 /chat/completions', async (t) => {
    const calls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: '监工判读结果' } }], usage: { total_tokens: 42 } }),
      };
    };
    t.after(() => { globalThis.fetch = origFetch; });

    const c = new SupervisorChannel({ baseUrl: 'http://gw/v1', apiKey: 'key1', model: 'model1' });
    const res = await c.ask(
      [{ role: 'user', content: 'q1' }, { role: 'assistant', content: 'a1' }],
      '这个 agent 在干什么?',
    );

    assert.equal(res.text, '监工判读结果');
    assert.equal(res.usage.total_tokens, 42);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://gw/v1/chat/completions');
    // 同渠道:authorization + model 都跟主线程一致
    assert.equal(calls[0].headers.authorization, 'Bearer key1');
    assert.equal(calls[0].body.model, 'model1');
    // 前缀原样 + 末尾监工问题
    assert.deepEqual(calls[0].body.messages, [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: '这个 agent 在干什么?' },
    ]);
  });

  test('HTTP 错误抛异常(带状态码)', async (t) => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: false, status: 429, text: async () => 'rate limited' });
    t.after(() => { globalThis.fetch = origFetch; });

    const c = new SupervisorChannel({ baseUrl: 'http://gw/v1', model: 'm' });
    await assert.rejects(() => c.ask([], 'q'), /HTTP 429/);
  });
});
