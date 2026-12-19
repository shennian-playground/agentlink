// daemon.test.js — 收信任务端到端(单进程模式, 取代 daemon 独立进程)。
// 起: startSingle(单进程全管: relay + pi-post 收信任务, PI_SDK_PATH=mock-sdk)。
// 测: 发信给 pi-post -> 收信任务注入(mock 记录) -> 显式 REPLY_MODE=always 代发回信
//     -> 发件人收到。与旧 daemon 子进程测同语义, 但进程内(零 HTTP 轮询)。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSingle } from '../src/agentlink.js';

const ROOT = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const MOCK_SDK = join(ROOT, 'test', 'helpers', 'mock-sdk.mjs');

let dir, base, logFile, server, store;

const post = (path, body, name) =>
  fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(name ? { authorization: `Bearer ${name}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

const get = (path, name) =>
  fetch(base + path, { headers: name ? { authorization: `Bearer ${name}` } : {} })
    .then(async (r) => ({ status: r.status, json: await r.json() }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 等发件人收到回信(I17: 查历史窗, 不再有 inbox)
async function waitForReply(sender, maxMs = 15000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const all = await get('/api/all');
    const mine = (all.json.messages || []).filter((m) => m.to === sender);
    if (mine.length > 0) return mine;
    await sleep(300);
  }
  return [];
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agentlink-dmn-'));
  logFile = join(dir, 'session-log.jsonl');
  process.env.PI_SDK_PATH = MOCK_SDK;
  process.env.AGENTLINK_PI_NEW_SESSION = '1';
  process.env.AGENTLINK_REPLY = '1';
  process.env.AGENTLINK_REPLY_MODE = 'always';
  process.env.MOCK_SESSION_LOG = logFile;
  const port = 17000 + Math.floor(Math.random() * 1000);
  const r = await startSingle({
    agents: [{ name: 'pi-post', driver: 'pi', cwd: dir }],
    host: '127.0.0.1', port, dataDir: dir, logger: () => {},
  });
  server = r.server;
  store = r.store;
  base = `http://127.0.0.1:${port}`;
});

after(() => { if (server) server.close(); });

describe('收信任务端到端(单进程): 收信→注入会话→代发回信', () => {
  test('收信任务注册 + 守 + 回信', async () => {
    let registered = false;
    for (let i = 0; i < 40; i++) {
      const lk = await get('/api/lookup?name=pi-post');
      if (lk.json.registered) { registered = true; break; }
      await sleep(200);
    }
    assert.ok(registered, '收信任务应注册 pi-post');

    // 控制台登记名字 alice；发送显式带 from:<名字>
    store.register('alice');
    const sent = await post('/api/send', { from: 'alice', to: 'pi-post', body: '你好邮局' });
    assert.equal(sent.status, 200);

    const replies = await waitForReply('alice');
    assert.ok(replies.length > 0, 'alice 应收到回信');
    assert.equal(replies[0].from, 'pi-post');
    assert.match(replies[0].body, /MOCK_REPLY/);
    assert.match(replies[0].body, /你好邮局/, '回信应回显注入的 prompt 内容');
  });

  test('mock session 确实被注入了结构化拼好的信件', async () => {
    for (let i = 0; i < 20 && !existsSync(logFile); i++) await sleep(200);
    assert.ok(existsSync(logFile), 'mock session 应记录 prompt 日志');
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const injected = lines.map((l) => l.prompt).join('\n');
    assert.match(injected, /来自 alice/, '注入文本应含结构化 [来自 发件人] 前缀');
    assert.match(injected, /你好邮局/, '注入文本应含邮件正文');
  });
});
