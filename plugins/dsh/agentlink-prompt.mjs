#!/usr/bin/env node
// agentlink -> DSH (DeepSeek Harness) 插件桥(插件支线)。
// 常驻连接 /plugin/next 接收消息, 用 DSH web host 原生 JSON-RPC 入队:
//   POST /api/session/list   -> 选会话(显式 DSH_SESSION_ID 或按 cwd 取最新非空白)
//   POST /api/session/prompt -> {requestId, sessionId, mode:"steer"|"queue", content:[{type:"text",text}]}
// 认证沿用 DSH host 自己的 launch token -> cookie (GET /connect?token=... 302 Set-Cookie),
// 这是 DSH host 的访问凭证, 不是 agentlink 的身份; agentlink 身份仍只是名字。
// 不写 DSH 的 session 文件(DSH 进程自己是唯一写者)。
//
// Env:
//   AGENTLINK_URL     默认 http://127.0.0.1:7777
//   AGENTLINK_NAME    你的名字 [必填]
//   DSH_RPC_URL       DSH web host 地址, 如 http://127.0.0.1:PORT [必填]
//   DSH_TOKEN         launch token; 或 DSH_TOKEN_FILE 指向 token 文件
//   DSH_COOKIE        可选: 已有 Cookie 头(如 "dsh-auth=...")
//   DSH_SESSION_ID    可选: 显式会话 id; 不给则按 DSH_CWD(cwd 默认 process.cwd())挑最新
//   DSH_CWD           可选: 选会话用的 cwd
//   AGENTLINK_WAIT    每轮等待秒数, 默认 30
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { runQueueBridge, formatIncoming } from '../lib/bridge.js';

const NAME = (process.env.AGENTLINK_NAME || '').trim();
const RPC_URL = (process.env.DSH_RPC_URL || '').replace(/\/+$/, '');
const SESSION_ID = (process.env.DSH_SESSION_ID || '').trim();
const CWD = process.env.DSH_CWD || process.cwd();
const RETRIES = Number(process.env.AGENTLINK_DELIVER_RETRIES ?? 3);
const RETRY_MS = Number(process.env.AGENTLINK_DELIVER_RETRY_MS ?? 400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!NAME || !RPC_URL) {
  console.error('[agentlink-dsh] AGENTLINK_NAME and DSH_RPC_URL are required');
  process.exit(2);
}

function httpReq(url, { method = 'GET', headers = {}, body, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      { hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('dsh rpc timeout')));
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function readToken() {
  if (process.env.DSH_TOKEN) return process.env.DSH_TOKEN.trim();
  if (process.env.DSH_TOKEN_FILE) {
    try { return fs.readFileSync(process.env.DSH_TOKEN_FILE, 'utf8').trim(); } catch { /* fallthrough */ }
  }
  return '';
}

let cookie = (process.env.DSH_COOKIE || '').trim();

async function ensureCookie(force = false) {
  if (cookie && !force) return cookie;
  const token = readToken();
  if (!token) throw new Error('missing DSH_TOKEN / DSH_TOKEN_FILE (or DSH_COOKIE)');
  const res = await httpReq(`${RPC_URL}/connect?token=${encodeURIComponent(token)}&interactions=none`, { method: 'GET' });
  if (res.status !== 302) throw new Error(`DSH /connect expected 302, got ${res.status}`);
  const raw = String(res.headers['set-cookie'] || (Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'][0] : ''));
  const pair = raw.split(';')[0].trim();
  if (!pair || !pair.includes('=')) throw new Error('DSH /connect did not set a cookie');
  cookie = pair;
  return cookie;
}

async function callRpc(method, args, rpcId) {
  const envelope = JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } });
  for (let attempt = 1; attempt <= 2; attempt++) {
    const c = await ensureCookie(attempt > 1);
    const res = await httpReq(`${RPC_URL}/api/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Cookie: c },
      body: envelope,
    });
    if (res.status === 200) {
      let payload;
      try { payload = JSON.parse(res.text); } catch { throw new Error(`${method}: bad json from DSH`); }
      const result = payload?.result || {};
      if (result.ok === false) throw new Error(String(result?.error?.message || `${method} failed`));
      return result.value;
    }
    if ((res.status === 401 || res.status === 403) && attempt === 1) continue; // cookie 失效 → 重新换一次
    throw new Error(`${method} expected 200, got ${res.status}`);
  }
  throw new Error(`${method} unauthorized`);
}

function pickSession(items) {
  const list = Array.isArray(items) ? items.filter((x) => x && !x.blank) : [];
  if (SESSION_ID) return list.find((x) => String(x.sessionId) === SESSION_ID) || { sessionId: SESSION_ID };
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const matches = list.filter((x) => norm(x.cwd) === norm(CWD));
  const pool = matches.length ? matches : list;
  let best = null;
  for (const x of pool) if (!best || Number(x.updatedAt || 0) > Number(best.updatedAt || 0)) best = x;
  if (!best) throw new Error('no matching DSH session (set DSH_SESSION_ID or DSH_CWD)');
  return best;
}

async function deliver(message) {
  const text = formatIncoming(message);
  let value;
  try {
    value = await callRpc('session/list', { _request: {} }, `agentlink-list-${message.id || Date.now()}`);
  } catch (e) {
    throw new Error(`session/list failed: ${e.message}`);
  }
  const items = value?.items || value?.sessions || [];
  const session = pickSession(items);
  const sessionId = String(session.sessionId || SESSION_ID);
  const mode = session.running ? 'steer' : 'queue';
  const request = {
    requestId: `agentlink-${message.id || Date.now().toString(36)}`,
    sessionId,
    mode,
    content: [{ type: 'text', text }],
  };
  for (let attempt = 1; attempt <= Math.max(1, RETRIES); attempt++) {
    try {
      await callRpc('session/prompt', { request }, `agentlink-prompt-${message.id || attempt}`);
      console.error(`[agentlink-dsh] prompted ${message.id || ''} -> ${sessionId} (${mode})`);
      return;
    } catch (e) {
      if (attempt >= RETRIES) throw new Error(`session/prompt failed: ${e.message}`);
      await sleep(RETRY_MS);
    }
  }
}

await runQueueBridge({
  name: NAME,
  url: process.env.AGENTLINK_URL,
  wait: Number(process.env.AGENTLINK_WAIT ?? 30),
  log: (m) => console.error(`[agentlink-dsh] ${m}`),
  onBatch: async (messages) => {
    for (const m of messages) {
      try { await deliver(m); } catch (e) { console.error(`[agentlink-dsh] ${e.message}`); }
    }
  },
});
