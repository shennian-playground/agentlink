// agentlink 单进程模式 — 一个进程全管(用户设计 2026-12-17)。
//
// 不再分 relay + daemon 两个进程。一个进程:
//   - 起 HTTP relay(store + server): 名字目录 / 路由 / 历史 / 面板 / MCP
//   - 为每个配置的 agent 跑一个「收信任务」: 注册名字 -> 订阅 store 消息事件
//     -> 收到就 driver.drive 注入会话(进程内, 零 HTTP, 零轮询)
//
// 这是 agentlink 的主要部署形态: 一个项目一个进程, 打开就是它, 全管。
// 跨机时本进程经 Go 中转(纯投递)与其它机器互通; 历史本机记(本进程 store)。
//
// 用法(serve 内置):
//   AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"},{"name":"claude-b","driver":"claude"}]' \
//   node src/index.js serve
// 或直接:
//   AGENTLINK_AGENTS='[...]' node src/agentlink.js
//
// 收信任务依赖(与 daemon 相同的驱动契约): driver.create({cwd,model}) -> session;
// driver.drive(session,text) -> reply。驱动惰性 import 各家官方 SDK。
import { Store } from './store.js';
import { startServer } from './server.js';
import { getDriver } from './drivers/index.js';
import { loadAndProbe } from './driver-contracts.js';

// ---------- 收信任务(进程内, 直接订阅 store 事件, 不走 HTTP) ----------
//
// 一个 agent 会话 = 一个常驻 async 任务:
//   1. store.register(name)         — 名字就是地址(进程内目录)
//   2. driver.create({cwd,model})   — 建 agent 框架会话(SDK)
//   3. 订阅 store 'message' 事件, 过滤 to===name — 收到就 drive 注入
//   4. 循环不退。不发信、不回信: agent 自己调 store.fanout(或 MCP send_message)
export async function runAgentSession({ store, name, driverName = 'pi', cwd, model, log = console.error }) {
  if (!name) throw new Error('[agent] 需要 name');
  const logName = (...a) => log(`[agent:${name}]`, ...a);
  const driver = await getDriver(driverName);
  await loadAndProbe(driverName);

  // 进程内注册(直接操作 store, 不走 HTTP)
  store.register(name, undefined, { agent: driverName, cwd: cwd || process.cwd() });
  logName(`已注册收件地址 "${name}" (driver=${driver.name})`);

  const session = await driver.create({ cwd: cwd || process.cwd(), model });
  logName(`会话就绪, 订阅 store 消息(进程内, 零 HTTP 轮询)`);

  // 订阅发给本名字的消息
  const onMessage = async ({ message }) => {
    if (!message || message.to !== name) return;
    const reminder = `[信箱 ${name}: 想回就自己调 send_message 发, 不回就不用管]`;
    const composed = reminder + '\n' +
      `[来自 ${message.from || '?'} thread=${message.thread || ''} id=${message.id || ''}]\n${message.body || ''}`;
    try {
      await driver.drive(session, composed);
      logName(`已注入来信 (from=${message.from})`);
    } catch (e) {
      logName(`注入会话出错:`, e.message || e);
    }
  };
  store.on('message', onMessage);

  // 返回句柄: 任务生命周期
  return {
    name,
    driver,
    session,
    store,
    async dispose() {
      store.off('message', onMessage);
      try { await driver.dispose?.(session); } catch { /* 忽略 */ }
    },
  };
}

// ---------- 单进程入口 ----------
//
// 起 relay(store+server) + 为每个配置 agent 跑收信任务。一个进程全管。
export async function startSingle({
  agents = [],
  host = '127.0.0.1',
  port = 7777,
  dataDir = './data',
  persist = false,
  logFile = false,
  maxWait = 300,
  logger = console.error,
} = {}) {
  const store = new Store(dataDir, { persist, logFile });
  store.ensureAdmin();
  const { server } = await startServer({ store, host, port, maxWait, logger });

  const handles = [];
  for (const a of agents) {
    try {
      const h = await runAgentSession({
        store,
        name: a.name,
        driverName: a.driver || 'pi',
        cwd: a.cwd,
        model: a.model,
        log: logger,
      });
      handles.push(h);
    } catch (e) {
      logger(`[agent:${a?.name}] 启动失败:`, e.message || e);
    }
  }

  return { store, server, agents: handles };
}

// 从 env 解析 agent 配置列表。
//   AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"},...]'
// 也接受重复的简单形式(兼容): AGENTLINK_AGENT_0_NAME / AGENTLINK_AGENT_0_DRIVER 等。
export function agentsFromEnv(env = process.env) {
  if (env.AGENTLINK_AGENTS) {
    try {
      const arr = JSON.parse(env.AGENTLINK_AGENTS);
      if (Array.isArray(arr)) return arr;
    } catch { /* 无效 JSON, 回落 */ }
  }
  // 兼容: AGENTLINK_AGENT_<i>_NAME / _DRIVER / _CWD / _MODEL
  const out = [];
  for (let i = 0; ; i++) {
    const name = env[`AGENTLINK_AGENT_${i}_NAME`];
    if (!name) break;
    out.push({
      name,
      driver: env[`AGENTLINK_AGENT_${i}_DRIVER`] || 'pi',
      cwd: env[`AGENTLINK_AGENT_${i}_CWD`],
      model: env[`AGENTLINK_AGENT_${i}_MODEL`],
    });
  }
  return out;
}

// 直接命令行启动: node src/agentlink.js
if (process.argv[1] && process.argv[1].endsWith('agentlink.js')) {
  const agents = agentsFromEnv();
  const host = process.env.AGENTLINK_HOST || '127.0.0.1';
  const port = Number(process.env.AGENTLINK_PORT || 7777);
  const dataDir = process.env.AGENTLINK_DATA || './data';
  const { server } = await startSingle({ agents, host, port, dataDir });
  console.error(`[agentlink] 单进程模式: relay on http://${host}:${port}, agents=${agents.length}`);
  process.on('SIGINT', () => server.close(() => process.exit(0)));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
}
