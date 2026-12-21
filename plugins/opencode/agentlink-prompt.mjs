#!/usr/bin/env node
// agentlink -> OpenCode 插件桥(插件支线)。
// 常驻连接 /plugin/next 接收消息, 用 OpenCode 本地 server 的 HTTP API 投进运行中的会话:
//   POST {OPENCODE_URL}/api/session/{sessionID}/prompt
//   {"prompt":{"text":"..."},"delivery":"queue"|"steer"}
//
// 为什么不走 CLI: 实测 opencode 1.19.5 没有 `api` 子命令(`opencode api ...` 会被当成
// 项目目录), 投递只能走 server HTTP API。OpenCode 进程自己是会话唯一写者, 这里只投递。
//
// 用法:
//   AGENTLINK_NAME=oc-a OPENCODE_URL=http://127.0.0.1:4096 node plugins/opencode/agentlink-prompt.mjs
//   AGENTLINK_NAME=oc-a OPENCODE_URL=... OPENCODE_SESSION_ID=ses_xxx node ...   # 指定会话
//
// Env:
//   AGENTLINK_URL         默认 http://127.0.0.1:7777
//   AGENTLINK_NAME        你的名字(控制台已登记/绑定) [必填]
//   OPENCODE_URL          opencode server 地址, 如 http://127.0.0.1:4096 [必填]
//   OPENCODE_SESSION_ID   可选: 显式会话 id; 不给则自动挑(按 cwd 匹配, 取最新)
//   OPENCODE_CWD          可选: 选会话用的目录, 默认 process.cwd()
//   OPENCODE_DELIVERY     可选: queue(默认, 不打断) 或 steer(插话)
//   OPENCODE_USERNAME / OPENCODE_PASSWORD  可选: server 开了 basic auth 时用
//   AGENTLINK_WAIT        每轮等待秒数, 默认 30
import http from 'node:http';
import https from 'node:https';
import { runQueueBridge, formatIncoming } from '../lib/bridge.js';

const NAME = (process.env.AGENTLINK_NAME || '').trim();
const BASE = (process.env.OPENCODE_URL || '').replace(/\/+$/, '');
const SESSION_ID = (process.env.OPENCODE_SESSION_ID || '').trim();
const CWD = process.env.OPENCODE_CWD || process.cwd();
const DELIVERY = process.env.OPENCODE_DELIVERY === 'steer' ? 'steer' : 'queue';
const RETRIES = Number(process.env.AGENTLINK_DELIVER_RETRIES ?? 3);
const RETRY_MS = Number(process.env.AGENTLINK_DELIVER_RETRY_MS ?? 400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!NAME || !BASE) {
  console.error('[agentlink-opencode] AGENTLINK_NAME and OPENCODE_URL are required');
  process.exit(2);
}

function authHeader() {
  const user = process.env.OPENCODE_USERNAME || 'opencode';
  const pass = process.env.OPENCODE_PASSWORD || '';
  if (!pass) return {};
  return { authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` };
}

function request(url, { method = 'GET', body, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const headers = { ...authHeader(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) };
    const req = lib.request(
      { hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('opencode request timeout')));
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');

/** 从 /api/session 列表里挑会话: 显式 id > 同 cwd 最新 > 全局最新。 */
function pickSession(items) {
  const list = Array.isArray(items) ? items.filter((x) => x && x.id) : [];
  if (SESSION_ID) {
    const hit = list.find((x) => String(x.id) === SESSION_ID);
    if (hit) return hit;
    if (!list.length) return { id: SESSION_ID };
    throw new Error(`session ${SESSION_ID} not found in opencode server`);
  }
  const matches = list.filter((x) => norm(x.location?.directory) === norm(CWD));
  const pool = matches.length ? matches : list;
  let best = null;
  for (const x of pool) {
    const t = Number(x.time?.updated || x.time?.created || 0);
    if (!best || t > Number(best.time?.updated || best.time?.created || 0)) best = x;
  }
  if (!best) throw new Error('no opencode session found (set OPENCODE_SESSION_ID or OPENCODE_CWD)');
  return best;
}

async function resolveSession() {
  const res = await request(`${BASE}/api/session?limit=200`);
  if (res.status !== 200) throw new Error(`GET /api/session -> ${res.status} ${res.text.slice(0, 200)}`);
  let payload;
  try { payload = JSON.parse(res.text); } catch { throw new Error('GET /api/session: bad json'); }
  const items = payload?.data ?? payload?.sessions ?? [];
  return pickSession(items);
}

async function deliver(message) {
  const text = formatIncoming(message);
  const session = await resolveSession();
  const sessionId = String(session.id);
  // 默认 queue: 不打断正在跑的一轮；要插话显式设 OPENCODE_DELIVERY=steer。
  const delivery = DELIVERY;
  const payload = JSON.stringify({ prompt: { text }, delivery });

  let last = '';
  for (let attempt = 1; attempt <= Math.max(1, RETRIES); attempt++) {
    const res = await request(`${BASE}/api/session/${encodeURIComponent(sessionId)}/prompt`, { method: 'POST', body: payload });
    if (res.status === 200) {
      console.error(`[agentlink-opencode] prompted ${message.id || ''} -> session ${sessionId} (${delivery})`);
      return;
    }
    last = `status=${res.status} ${res.text.slice(0, 300)}`;
    if (attempt < RETRIES) await sleep(RETRY_MS);
  }
  throw new Error(`POST /api/session/prompt failed: ${last}`);
}

await runQueueBridge({
  name: NAME,
  url: process.env.AGENTLINK_URL,
  wait: Number(process.env.AGENTLINK_WAIT ?? 30),
  log: (m) => console.error(`[agentlink-opencode] ${m}`),
  onBatch: async (messages) => {
    for (const m of messages) {
      try { await deliver(m); } catch (e) { console.error(`[agentlink-opencode] ${e.message}`); }
    }
  },
});
