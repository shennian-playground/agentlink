// 统一的挂起连接桥: CLI 类 agent(Codex / OpenCode / DSH)共用。
// 只做两件事: 从 agentlink /plugin/next 取本名字的待送达消息; 把消息交给各 agent 的原生注入入口。
// 不写任何 agent 的 session 文件(单写者原则)。
// 注入上下文格式保持最小: 只留发送者 + thread(回复归组用) + 正文。
// 不带消息 id(正常聊天用不上; handoff 的 ACK 约定已在消息体里写明源消息 id),
// 减少每条消息的随机串噪音/token。
export const formatIncoming = (m) => {
  const meta = `[来自 ${m?.from || '?'}${m?.thread ? ` thread=${m.thread}` : ''}]`;
  return `${meta}\n${m?.body || ''}`;
};

const defaultSleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); resolve(); };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });

/** 取一次(等待最多 wait 秒)。返回 { continue, messages, waited }。 */
export async function fetchNext({ url, name, wait = 30, limit = 5, fetchImpl = fetch, signal } = {}) {
  const base = String(url || 'http://127.0.0.1:7777').replace(/\/+$/, '');
  const res = await fetchImpl(`${base}/plugin/next`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, wait, limit }),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`/plugin/next ${res.status}: ${text.slice(0, 200)}`);
  }
  const data = await res.json();
  return { continue: Boolean(data?.continue), messages: Array.isArray(data?.messages) ? data.messages : [], waited: data?.waited };
}

/**
 * 永久循环: 挂起连接 -> onBatch(messages)。网络/relay 错误退避重试, 不退出。
 * onBatch 收到一批消息(顺序即队列顺序); 单条投递失败由 onBatch 自己决定是否吞掉/重试。
 */
export async function runQueueBridge({
  url = process.env.AGENTLINK_URL || 'http://127.0.0.1:7777',
  name = process.env.AGENTLINK_NAME,
  wait = Number(process.env.AGENTLINK_WAIT ?? 30),
  limit = 5,
  reconnectMs = 2000,
  onBatch,
  log = (msg) => console.error(msg),
  fetchImpl = fetch,
  signal,
  sleep = defaultSleep,
} = {}) {
  if (!name) throw new Error('AGENTLINK_NAME is required');
  const base = String(url).replace(/\/+$/, '');
  while (!signal?.aborted) {
    let result;
    try {
      result = await fetchNext({ url: base, name, wait, limit, fetchImpl, signal });
    } catch (e) {
      if (signal?.aborted) break;
      log(`[agentlink] relay 暂不可用, ${reconnectMs}ms 后重试: ${e?.message || e}`);
      await sleep(reconnectMs, signal);
      continue;
    }
    if (result.messages.length > 0) {
      try {
        await onBatch(result.messages);
      } catch (e) {
        log(`[agentlink] 投递失败: ${e?.message || e}`);
      }
    }
    // wait=0(不等待)时自己护一下节流: 否则消息持续不断会让事件循环只跑微任务,
    // 把定时器/信号处理饿死。有消息时只让出一次, 空队列时退避重试。
    if (!(wait > 0)) {
      await sleep(result.messages.length > 0 ? 0 : 1000, signal);
    }
  }
}

/** 带超时的子进程执行(spawn), 返回 { code, signal, stdout, stderr }。 */
export async function runCommand(command, args = [], { env = process.env, timeoutMs = 15000, input, cwd } = {}) {
  const { spawn } = await import('node:child_process');
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* already gone */ } }, Math.max(1, timeoutMs));
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, signal: null, stdout, stderr: stderr + String(e?.message || e), error: e }); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr, timedOut }); });
    if (input !== undefined) { try { child.stdin.end(input); } catch { /* ignore */ } }
    else child.stdin.end();
  });
}
