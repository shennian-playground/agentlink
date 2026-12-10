// agentlink-cli.js — 把 src/agentlink.js 的主逻辑抽成可复用函数,供 index.js 的 agentlink 子命令调用。
// 同时支持 --http PORT:开一个只读 HTTP 端点,供 React 面板对接(和 relay 的 /api/* 同形状)。

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDriver } from './drivers/index.js';
import { MemoryMailbox } from './memory-mailbox.js';
import { makeRelaySync } from './relay-sync.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
// 前端:优先用编译产物 panel/dist;没有就回退到 src/ui/index.html(单文件)
const PANEL_DIST = path.join(root, 'panel', 'dist');
const UI_DIR = fs.existsSync(PANEL_DIST) ? PANEL_DIST : path.join(here, 'ui');
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function serveStatic(res, pathname) {
  return serveStaticFrom(res, pathname, UI_DIR);
}

// 可注入 uiRoot 的静态伺服(测试用)
function serveStaticFrom(res, pathname, uiRoot) {
  // 只伺服 uiRoot 内的文件;路径穿越拒绝
  let rel;
  if (pathname === '/' || pathname === '/ui' || pathname === '/ui/') {
    // SPA: / 与 /ui 都回 index.html
    rel = '/index.html';
  } else if (pathname.startsWith('/ui/')) {
    rel = pathname.replace(/^\/ui\//, '/');
  } else {
    rel = pathname;
  }
  const file = path.normalize(path.join(uiRoot, rel));
  if (!file.startsWith(uiRoot)) { res.writeHead(403); res.end('forbidden'); return true; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return false;
  res.writeHead(200, { 'content-type': CONTENT_TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(fs.readFileSync(file));
  return true;
}

function parseAgents(spec) {
  const out = [];
  for (const raw of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
    const parts = raw.split(':');
    if (parts.length < 2 || !parts[0]) {
      throw new Error(`agent 规格 "${raw}" 不合法,应是 "名字:驱动[:模型]"`);
    }
    const name = parts[0];
    const driver = parts[1] || 'pi';
    const model = parts.length > 2 ? parts.slice(2).join(':') : undefined;
    out.push({ name, driver, model });
  }
  if (out.length === 0) throw new Error('至少需要 1 个 agent');
  return out;
}

/**
 * 运行单机多 agent 信箱。
 * @param {Object} opts
 * @param {string} opts.agents "名字:驱动[:模型],..."
 * @param {string} [opts.say] 种子消息
 * @param {number} [opts.rounds] 演示轮数
 * @param {number} [opts.pollMs] 轮询间隔
 * @param {boolean} [opts.verbose]
 * @param {number} [opts.httpPort] 开只读 HTTP 端点(供面板)
 * @param {string} [opts.relayUrl] 设了就连中央 relay(跨设备同步)
 */
export async function runAgentlink(opts) {
  const { agents: agentsSpec, say = '你好,我是你的同事,简单打个招呼并自我介绍一句话。' } = opts;
  if (!agentsSpec) throw new Error('需要 --agents 参数');
  const agents = parseAgents(agentsSpec);
  const rounds = Math.max(1, Number(opts.rounds ?? 1));
  const pollMs = Number(opts.pollMs ?? 200);
  const verbose = Boolean(opts.verbose);
  const log = (...a) => (verbose ? console.error('[agentlink]', ...a) : null);

  const box = new MemoryMailbox();

  // 1. 建会话
  console.error(`[agentlink] 建 ${agents.length} 个 agent 会话…`);
  const handles = [];
  for (const a of agents) {
    const driver = await getDriver(a.driver);
    try {
      const session = await driver.create({ cwd: process.cwd(), model: a.model });
      handles.push({ ...a, driver, session, ready: true, err: null });
      console.error(`[agentlink]   ✅ ${a.name} (${a.driver}${a.model ? `, model=${a.model}` : ''})`);
    } catch (e) {
      handles.push({ ...a, driver, session: null, ready: false, err: e });
      console.error(`[agentlink]   ⛔ ${a.name} (${a.driver}) 建会话失败: ${e.message || e}`);
    }
  }
  if (!handles.some((h) => h.ready)) {
    console.error('[agentlink] 没有可用的 agent,退出。');
    process.exit(1);
  }

  // 2. 种子消息
  const seed = handles.filter((h) => h.ready).map((h) => h.name);
  box.send({ from: '__seed__', to: seed, body: say, thread: 'seed' });
  console.error(`[agentlink] 已发种子消息给 [${seed.join(', ')}]`);

  // 3. 跨设备同步(可选)
  const relayUrl = opts.relayUrl;
  let relay = null;
  if (relayUrl) {
    relay = makeRelaySync({
      url: relayUrl.replace(/\/+$/, ''),
      names: handles.map((h) => h.name),
      pollMs,
    });
    relay.start(pollMs);
    console.error(`[agentlink] 已连中央 relay ${relayUrl},跨设备同步已启用`);
  }

  // 4. 只读 HTTP 端点(供 React 面板)—— 和 relay 的 /api/* 同形状
  let httpServer = null;
  const httpPort = Number(opts.httpPort ?? 0);
  if (httpPort > 0) {
    httpServer = createReadOnlyHttp(box, handles, httpPort);
    console.error(`[agentlink] 只读 HTTP 端点: http://127.0.0.1:${httpPort}/api/all`);
  }

  // 5. 主循环
  let round = 0;
  let stopping = false;
  const stop = () => { stopping = true; };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  while (!stopping) {
    let anyActivity = false;
    for (const h of handles) {
      if (!h.ready) continue;
      const { messages } = box.drain(h.name);
      if (!messages.length) continue;
      anyActivity = true;

      const byThread = new Map();
      for (const m of messages) {
        if (!byThread.has(m.thread)) byThread.set(m.thread, []);
        byThread.get(m.thread).push(m);
      }
      for (const [th, msgs] of byThread) {
        const composed = msgs
          .map((m) => (m.from && m.from !== '__seed__' ? `[来自 ${m.from}]` : '') + m.body)
          .join('\n\n');
        let reply = '';
        try {
          reply = (await h.driver.drive(h.session, composed)) || '';
          log(`${h.name} 回复 (${th}): ${reply.slice(0, 120)}`);
        } catch (e) {
          reply = `(处理出错: ${e.message || e})`;
          log(`${h.name} 驱动出错: ${e.message || e}`);
        }
        const senders = msgs.map((m) => m.from).filter((f) => f && f !== '__seed__');
        if (senders.length && reply.trim()) {
          box.send({ from: h.name, to: senders, body: reply, thread: th });
        }
      }
    }

    if (relay && anyActivity) {
      try { await relay.tick(); } catch (e) { log('relay 同步出错:', e.message || e); }
    }

    if (anyActivity) {
      round++;
      if (round >= rounds) {
        console.error(`[agentlink] 已跑 ${round} 轮,停止。`);
        break;
      }
    }
    if (!stopping) await new Promise((r) => setTimeout(r, pollMs));
  }

  // 6. 释放
  console.error('[agentlink] 释放会话…');
  for (const h of handles) {
    if (h.ready && h.session) {
      try { await h.driver.dispose(h.session); } catch { /* 忽略 */ }
    }
  }
  if (relay) relay.stop();
  if (httpServer) await new Promise((r) => httpServer.close(r));
  console.error('[agentlink] 已退出。');
}

/**
 * 只读 HTTP 端点:和 relay 的 /api/* 同形状,供 React 面板对接。
 * 不写信箱,只读。
 */
/**
 * 嵌入后端:一个 HTTP server,只读 API + 前端静态资源。一个端口,禁两个。
 * 前端永远嵌入:浏览器开 http://host:PORT/ 就是面板;API 走 /api/*、/health。
 */
/**
 * 嵌入后端:一个 HTTP server,只读 API + 前端静态资源。一个端口,禁两个。
 * 前端永远嵌入:浏览器开 http://host:PORT/ 就是面板;API 走 /api/*、/health。
 * @export 导出供测试(用假 dist 验证伺服逻辑)
 */
export async function createReadOnlyHttp(box, handles, port, uiDir) {
  // uiDir 可注入(测试用假 dist);默认走 PANEL_DIST(真编译产物)
  const uiRoot = uiDir || UI_DIR;
  const history = []; // 记 /api/all 返回过的消息,供后续轮次查
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const j = (obj, code = 200) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };

    // —— 静态资源优先(前端嵌入)—— 用注入的 uiRoot
    if (req.method === 'GET') {
      if (serveStaticFrom(res, url.pathname, uiRoot)) return;
    }

    // —— 只读 API(和 relay 的 /api/* 同形状,供面板对接)——
    if (req.method === 'GET' && url.pathname === '/health') {
      return j({ ok: true, agents: handles.map((h) => h.name), unread: handles.reduce((s, h) => s + box.count(h.name), 0) });
    }
    if (req.method === 'GET' && url.pathname === '/api/names') {
      return j({ names: handles.map((h) => h.name) });
    }
    if (req.method === 'GET' && url.pathname === '/api/all') {
      const limit = Number(url.searchParams.get('limit') || 500);
      // 内存信箱读空了;这里返回当前未读,同时记到 history 供后续轮次查
      const msgs = [];
      for (const h of handles) {
        const { messages } = box.drain(h.name);
        for (const m of messages) {
          const rec = { from: h.name, ...m };
          msgs.push(rec);
          history.push(rec); // 记到 history 供后续 /api/all 查
        }
      }
      history.length = Math.min(history.length, 1000); // 限 1000 条
      return j({ messages: msgs.slice(-limit) });
    }
    if (req.method === 'GET' && url.pathname === '/api/thread') {
      const id = url.searchParams.get('id');
      // 从 history 里找同 thread 的
      const msgs = history.filter((m) => m.thread === id);
      return j({ thread: id, messages: msgs });
    }
    j({ error: 'not found' }, 404);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
