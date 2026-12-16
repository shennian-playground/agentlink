// history-source.js — 监工读取"被监工会话历史"的两种来源。
//
// local:  直接用 Driver.history(session, n) —— 同一进程内(Pi 内存 / 各家磁盘 transcript)
// remote: 通过被监工 daemon 的本地只读端点 GET /history?n=N 拉 —— 跨进程(监管者 agent
//         在另一个 daemon 里,去读被监工 agent 的会话历史)
//
// remote 端点是**只读**的:不注入、不 fork、不留痕;被监工 daemon 用 AGENTLINK_HISTORY_PORT
// 显式开启,默认不开。

/** 同进程读历史。 */
export function localHistorySource(driver, session) {
  return async (n) => {
    if (!driver || typeof driver.history !== 'function') return [];
    const msgs = await driver.history(session, n);
    return Array.isArray(msgs) ? msgs : [];
  };
}

/**
 * 远程读历史:GET http://host:port/history?n=N
 * @param {string} base 被监工 daemon 的本地端点(如 http://127.0.0.1:8899)
 */
// FROZEN (2026-12-16): 跨进程远程历史已脱离主链(daemon /history 端口与 watch 模式已摘)。
// 函数保留仅供 test/remote/supervisor-remote.test.js 引用;主链代码禁止 import 它。
export function remoteHistorySource(base) {
  const root = String(base).replace(/\/+$/, '');
  return async (n) => {
    const url = `${root}/history?n=${encodeURIComponent(String(n))}`;
    let res;
    try {
      res = await fetch(url);
    } catch (e) {
      throw new Error(`读远程历史失败: ${e.message || e}`);
    }
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`读远程历史失败: HTTP ${res.status} ${t.slice(0, 200)}`);
    }
    const data = await res.json();
    const msgs = data?.messages;
    return Array.isArray(msgs) ? msgs : [];
  };
}
