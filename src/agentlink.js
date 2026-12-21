// agentlink 单进程模式 — 只做 relay + 名字目录 + 待送达队列(插件支线主线)。
//
// 旧的 SDK 直驱链(进程内打开/驱动 agent 会话的 drivers/supervisor/remote 等)
// 已整体移出主线,见 legacy-sdk 分支。主线单写者原则: 一个 sessionFile 只由拥有它的
// agent 进程写; agentlink 不打开任何 sessionFile, 只把消息排进待送达队列,
// 由各 agent 进程内插件通过 /plugin/next 送达并用原生入口注入。
//
// 一个进程:
//   - 起 HTTP relay(store + server): 名字目录 / 路由 / 历史 / 面板 / MCP / 插件队列
//   - 按启动清单登记名字(不打开会话)
//   - 可选跨机: 经 Go 中转(纯投递)与其它机器互通; 历史本机记(本进程 store)
//
// 用法(serve 内置):
//   AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"}]' node src/index.js serve
// 或直接:
//   AGENTLINK_AGENTS='[...]' node src/agentlink.js
import { Store } from './store.js';
import { startServer } from './server.js';
import { Client } from './client.js';

// ---------- 跨机桥(store <-> Go 中转) ----------
//
// 单进程连 Go 中转(目录 + 待送达队列, 与单机插件主线同一套语义)。两个方向:
//   出: 本地 agent 发信给「非本地」地址 node/name -> 经 Go 中转 /api/send 入对方待送达队列
//   入: 每个本地名挂着 Go 中转 /plugin/next 常驻连接,收到消息 -> store.addMessage 进本地队列
// 本地名字登记到 Go 中转(register node/name, 集群密钥); 撤销时注销。
// 没有在线/离线判定; 历史: 各本机 store 记(Go 中转只排队, 不存历史)。
export function attachRemoteBridge({ store, remoteUrl, nodeId = 'local', clusterSecret, log = console.error }) {
  let stopping = false;
  const clients = new Map(); // name -> Client(nodeId/name), 每本地名一个 /plugin/next 挂起连接

  // 出: 包装 store.fanout, 目标非本地则经中转
  const origFanout = store.fanout.bind(store);
  store.fanout = ({ from, to, body, thread }) => {
    const targets = Array.isArray(to) ? to : [to];
    const localTargets = targets.filter((t) => store.registered.has(String(t)));
    const remoteTargets = targets.filter((t) => !store.registered.has(String(t)));
    if (remoteTargets.length === 0) return origFanout({ from, to: localTargets, body, thread });
    // 远程: 目标已含 '/' (nodeId/name) 直接用, 否则拼本机 nodeId。
    // 发送方客户端必须对应 from; 中转按显式 from=nodeId/from 校验登记与 role。
    const th = thread;
    const fromName = String(from).includes('/') ? String(from).split('/').slice(1).join('/') : String(from);
    const sender = clients.get(fromName);
    if (!sender) return Promise.reject(new Error(`no local bridge client for from="${from}"`));
    const fromAddr = `${nodeId}/${fromName}`;
    // 一次调用把远程目标数组交给 Go 中转: 中转全量预检, 任一地址未登记整批拒绝零投递。
    const remoteAddrs = remoteTargets.map((t) => (String(t).includes('/') ? String(t) : `${nodeId}/${t}`));
    return sender.send({ from: fromAddr, to: remoteAddrs, body, thread: th }).then((r) => {
      const tos = Array.isArray(r?.to) ? r.to : [r?.to];
      const all = tos.map((to) => ({ thread: r?.thread || th || '', to }));
      if (localTargets.length) all.push(...origFanout({ from, to: localTargets, body, thread: th }));
      return all;
    });
  };

  // 入: 每本地名一个中转 /plugin/next 挂起连接,收到消息 -> 本地 store 队列
  const loop = async (c) => {
    while (!stopping) {
      try {
        const r = await c.next({ wait: 60, limit: 20 });
        if (!r || !r.continue || !r.messages) continue;
        for (const m of r.messages) {
          const localTo = String(m.to || '').includes('/') ? String(m.to).split('/').slice(1).join('/') : String(m.to);
          if (store.registered.has(localTo)) {
            // from 保留远程完整地址 node/name, 本机 agent 可直接回信路由
            store.addMessage({ from: m.from, to: localTo, body: m.body, thread: m.thread, id: m.id });
          }
        }
      } catch (e) {
        log('[bridge] 中转接收消息出错, 10s 后重试:', e.message || e);
        await new Promise((r) => setTimeout(r, 10_000));
      }
    }
  };

  return {
    clients,
    async registerLocal(name) {
      const c = new Client({ url: remoteUrl, clusterSecret, node: nodeId, name });
      clients.set(name, c);
      try {
        await c.register(name);
        log(`[bridge] ${nodeId}/${name} 已注册到中转`);
      } catch (e) {
        log('[bridge] 注册到中转失败:', e.message || e);
      }
      loop(c);
    },
    async dispose() {
      stopping = true;
      await Promise.all([...clients.values()].map((c) => c.unregisterRemote().catch(() => {})));
    },
  };
}

// ---------- 单进程入口(仅插件模式) ----------
//
// 起 relay(store+server) + 登记启动清单里的名字(不打开任何 sessionFile)。
// 各 agent 进程内的插件挂着 /plugin/next 常驻连接,消息一到即注入自己。
export async function startSingle({
  agents = [],
  mode = 'plugin',
  host = '127.0.0.1',
  port = 7777,
  dataDir = './data',
  persist = false,
  logFile = false,
  maxWait = 300,
  logger = console.error,
  remoteUrl = '',
  nodeId = '',
  clusterSecret = '',
  config,
} = {}) {
  if (mode && String(mode).toLowerCase() !== 'plugin') {
    throw new Error(`SDK 直驱模式已移出主线(legacy-sdk 分支) (只支持 plugin 模式, got mode="${mode}")`);
  }
  const store = new Store(dataDir, { persist, logFile });
  store.ensureAdmin();
  // env/配置文件里的 AGENTLINK_ADMIN_TOKEN（config.server.adminToken）要生效并落盘，
  // 否则插件模式（配了 AGENTLINK_AGENTS）下 CLI/控制台的 admin 凭证对不上。
  if (config?.server?.adminToken) store.setAdminToken(config.server.adminToken);
  const { server } = await startServer({ store, host, port, maxWait, logger });

  // 跨机桥: 配了 remoteUrl(Go 中转)才启。纯投递, 历史本机记。
  let bridge = null;
  if (remoteUrl) {
    bridge = attachRemoteBridge({ store, remoteUrl, nodeId, clusterSecret, log: logger });
  }

  for (const a of agents) {
    try {
      if (!a?.name) throw new Error('missing name');
      // 插件模式: agentlink 不打开任何 sessionFile, 不跑 SDK 会话。
      // 只登记名字; 各 agent 进程内的插件通过 /plugin/next 取队列并注入自己。
      if (!store.isRegistered(a.name)) {
        store.register(a.name, a.description, {
          agent: a.driver || 'pi',
          cwd: a.cwd || process.cwd(),
          sessionFile: a.sessionFile || '',
        });
      }
      if (bridge) await bridge.registerLocal(a.name);
    } catch (e) {
      logger(`[agent:${a?.name}] 启动失败:`, e.message || e);
    }
  }

  return { store, server, agents: [], bridge, mode: 'plugin' };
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
      provider: env[`AGENTLINK_AGENT_${i}_PROVIDER`],
      baseUrl: env[`AGENTLINK_AGENT_${i}_BASE_URL`],
      apiKey: env[`AGENTLINK_AGENT_${i}_API_KEY`],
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
  console.error(`[agentlink] 插件模式: relay on http://${host}:${port}, ${agents.length} 个名字待插件接入`);
  process.on('SIGINT', () => server.close(() => process.exit(0)));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
}
