// dsh-rpc-client.mjs — 纯 JS 的 dsh stdio JSON-RPC 客户端（边缘端，零依赖）。
// spawn `dsh --profile sdk`，走 stdin/stdout 说 JSON-RPC，驱动一个 dsh 会话。
// 这是"dsh 版邮局 daemon"的核心零件：信箱来信念 → 用它驱动 dsh → 收回复。
import { spawn } from 'node:child_process';

/**
 * 跟一个 dsh stdio JSON-RPC 服务对话（spawn 一次，常驻）。
 * 模型路由由 sdk profile 的 cordis.patch.yml 决定（默认 cpa/glm-4.5-flash）。
 * @param {object} o
 * @param {string} o.dshBin       dsh 可执行（默认 /usr/local/bin/dsh）
 * @param {string} o.profile      dsh profile（默认 sdk —— 挂 jsonrpc-server）
 * @param {string} o.cwd          工作目录
 * @param {string} o.provider     模型 provider 路由名（如 cpa），用于 initialize
 * @param {string} o.model        模型 id（如 glm-4.5-flash），用于 initialize
 */
export function startDshRpc({ dshBin = '/usr/local/bin/dsh', profile = 'sdk', cwd, provider, model } = {}) {
  const proc = spawn(dshBin, ['--profile', profile], { cwd, env: process.env });
  let buf = '';
  let nextId = 1;
  const pending = new Map();   // id -> {resolve, reject}
  const notifications = [];    // 收到的 notification 队列
  const waiters = [];          // 等 notification 的 resolver

  // 读 stdout：按行切 JSON-RPC 帧
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; } // 跳过非 JSON 行
      if (msg.id !== undefined && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`RPC ${msg.id}: ${JSON.stringify(msg.error)}`));
        else p.resolve(msg.result);
      } else if (msg.method) {
        const w = waiters.shift();
        if (w) w(msg);          // 有人等 → 直接送达，不入队（避免下次重复捞到）
        else notifications.push(msg); // 没人等 → 入队暂存，等下次 nextNotification 取
      }
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => process.stderr.write(`[dsh] ${d}`));

  /** 发一个 request，返回 Promise<result> */
  function request(method, params) {
    const id = nextId++;
    const frame = { jsonrpc: '2.0', id, method, params };
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      proc.stdin.write(JSON.stringify(frame) + '\n');
    });
  }

  /** 发一个 notification（无 id，不等回复） */
  function notify(method, params) {
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  /** 等下一个 notification（可按 method 过滤），超时返回 null */
  function nextNotification(method, timeoutMs = 60000) {
    const idx = notifications.findIndex((n) => !method || n.method === method);
    if (idx !== -1) return Promise.resolve(notifications.splice(idx, 1)[0]);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const i = waiters.indexOf(wait);
        if (i !== -1) waiters.splice(i, 1);
        resolve(null);
      }, timeoutMs);
      const wait = (n) => {
        clearTimeout(timer);
        if (!method || n.method === method) resolve(n);
        else waiters.push(wait); // 不是要的，放回继续等
      };
      waiters.push(wait);
    });
  }

  function dispose() {
    try { proc.stdin.end(); } catch {}
    try { proc.kill('SIGTERM'); } catch {}
  }

  return { proc, request, notify, nextNotification, dispose };
}