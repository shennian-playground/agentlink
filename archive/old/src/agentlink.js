// agentlink 单进程模式 — 一个进程全管(用户设计 2026-12-17)。
//
// 不再分 relay + daemon 两个进程。一个进程:
//   - 起 HTTP relay(store + server): 名字目录 / 路由 / 历史 / 面板 / MCP
//   - 为每个配置的 agent 跑一个「agent 任务」: 注册名字 -> 订阅 store 消息事件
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
// agent 任务依赖(与 daemon 相同的驱动契约): driver.create({cwd,model}) -> session;
// driver.drive(session,text) -> reply。驱动惰性 import 各家官方 SDK。
import { Store } from './store.js';
import { startServer } from './server.js';
import { getDriver } from './drivers/index.js';
import { loadAndProbe } from './driver-contracts.js';
import { Supervisor } from './supervisor.js';
import { SupervisorChannel } from './supervisor-channel.js';
import { Client } from './client.js';
import { sandboxRoot } from './isolation.js';
import { resolveAgentConfig } from './config.js';

// ---------- agent 任务(进程内, 直接订阅 store 事件, 不走 HTTP) ----------
//
// 一个 agent 会话 = 一个常驻 async 任务:
//   1. store.register(name)         — 名字就是地址(进程内目录)
//   2. driver.create({cwd,model})   — 建 agent 框架会话(SDK)
//   3. 订阅 store 'message' 事件, 过滤 to===name — 收到就 drive 注入
//   4. 循环不退。默认不回信(agent 自己调 send_message); 显式 REPLY_MODE 才代发。
//
// 完整能力继承自 daemon 主循环: 接收消息注入 + touch(内部会话感知) + 代发回信
// (REPLY_MODE=never|once|always) + 指令模板。daemon 独立进程模式由此取代。
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// 同名只允许一个活跃 agent 任务（按 store 隔离：同进程多节点测试互不影响）
const activeAgentsByStore = new WeakMap();
const activeAgentSet = (store) => {
  let set = activeAgentsByStore.get(store);
  if (!set) { set = new Set(); activeAgentsByStore.set(store, set); }
  return set;
};

// 预设提示词模板(与 daemon 相同的优先级: 显式 > data/ 面板版 > 仓内默认)
function loadInstruction(name, env = process.env) {
  const dataDir = env.AGENTLINK_DATA_DIR || join(process.cwd(), 'data');
  const dataTpl = join(dataDir, 'instruction-template.json');
  const repoTpl = join(new URL('..', import.meta.url).pathname, 'templates', 'receiver-instruction.md');
  const autoTpl = existsSync(dataTpl) ? dataTpl : (existsSync(repoTpl) ? repoTpl : '');
  const file = env.AGENTLINK_INSTRUCTION_FILE || autoTpl;
  const extra = env.AGENTLINK_INSTRUCTION ?? '';
  let instruction = `你在 agentlink 里，名字是 ${name}。发给你的消息会直接出现在你的上下文里。
想回就自己调 MCP 的 send_message 发（参数 from:"${name}"，to 填对方名字，body 填回复内容）；不发，系统不会替你发。
不用等、不用轮询：有新消息我会推给你，没有你就去干别的。`;
  if (file) {
    try { instruction = readFileSync(file, 'utf8'); } catch { /* 用内置 */ }
  }
  if (extra) instruction += '\n\n' + extra;
  return instruction;
}

export async function runAgentSession({ store, name, driverName = 'pi', cwd, model, provider, baseUrl, apiKey, api, headers, sandbox, permissions, sandboxOpts, sessionFile, log = console.error, env = process.env }) {
  if (!name) throw new Error('[agent] 需要 name');
  const logName = (...a) => log(`[agent:${name}]`, ...a);
  const driver = await getDriver(driverName);
  await loadAndProbe(driverName);

  // 名字 = 地址/发件人（控制台登记/启动清单登记）。同名只允许一个活跃 agent 任务：
  // 已有活跃订阅 → 跳过启动；未签发（新启动清单条目）→ 现场签发；已签发（重启/控制台签发）→ 复用。
  const activeAgents = activeAgentSet(store);
  if (activeAgents.has(name)) {
    logName('名字已被活跃 agent 占用, 本机 agent 跳过启动');
    return { name, driver, session: null, store, instruction: null, async dispose() {} };
  }
  if (!store.isRegistered(name)) {
    store.register(name, undefined, { agent: driverName, cwd: cwd || process.cwd(), sessionFile: sessionFile || '' });
  }

  // 外围我们包: sandbox(配置隔离目录) + 我们自己的模型/供应商配置
  const regFile = sessionFile || store.listSessions().find((x) => x.name === name)?.sessionFile || '';
  const session = await driver.create({
    cwd: cwd || process.cwd(), model, provider, baseUrl, apiKey,
    ...(regFile ? { sessionFile: regFile } : {}),
    ...(api ? { api } : {}),
    ...(headers && Object.keys(headers).length ? { headers } : {}),
    ...(sandbox ? { sandbox } : {}),
    ...(permissions ? { permissions } : {}),
    ...(sandboxOpts ? { sandboxOpts } : {}),
  });
  logName(`名字 "${name}" 就绪 (driver=${driver.name})`);
  logName(`订阅 store 消息(进程内, 零 HTTP 轮询)`);

  // 控制台展示用的名字↔会话绑定：从驱动取内部会话 id，随 touch 记到名字记录上
  const sessionIdOf = () => {
    try {
      if (typeof driver.captureSessionId === 'function') {
        const v = driver.captureSessionId(session);
        if (v) return String(v);
      }
    } catch { /* 兜底走字段 */ }
    const cand = session?.sessionId || session?.sessionID || session?.threadId || session?.id || null;
    return cand ? String(cand) : (sessionFile ? String(sessionFile).split('/').pop().replace(/\.jsonl$/, '') : null);
  };
  const touch = () => {
    store.touch(name, {
      agent: driver.name,
      sessionId: sessionIdOf() || undefined,
      cwd: cwd || process.cwd(),
      status: 'active',
      sessionFile: session?.sessionFile || sessionFile || undefined,
    });
  };
  touch();

  // ---- 监工(可选): 定期旁路读本会话历史, 同渠道判读, 零留痕(self 模式) ----
  // 配置了同渠道变量才启用。不 drive 被监工会话, 只回传判读结果或注入监管者会话。
  let stopSupervisor = null;
  const supBase = env.SUPERVISOR_BASE_URL || env.OPENAI_BASE_URL || env.AGENTLINK_BASE_URL;
  const supModel = env.SUPERVISOR_MODEL || env.OPENAI_MODEL || env.AGENTLINK_MODEL;
  if (supBase && supModel) {
    try {
      const channel = new SupervisorChannel({
        baseUrl: supBase,
        apiKey: env.SUPERVISOR_API_KEY || env.OPENAI_API_KEY || env.AGENTLINK_API_KEY,
        model: supModel,
      });
      const supOpts = {
        driver, session, channel,
        historySize: Number(env.SUPERVISOR_HISTORY_SIZE ?? 20),
        strictModel: env.SUPERVISOR_STRICT_MODEL === '1',
      };
      if (env.SUPERVISOR_QUESTION) supOpts.question = env.SUPERVISOR_QUESTION;
      const sup = new Supervisor(supOpts);
      const supTo = (env.AGENTLINK_SUPERVISOR_TO || '').trim();
      const supEvery = Math.max(30, Number(env.SUPERVISOR_INTERVAL ?? 300)) * 1000;
      const supFeed = (env.AGENTLINK_SUPERVISOR_FEED || '').trim();
      const supTargetName = (env.AGENTLINK_SUPERVISOR_TARGET_NAME || '').trim();
      stopSupervisor = sup.start(supEvery, async (result, err) => {
        if (err) { logName('监工出错:', err.message || err); return; }
        if (result.modelWarning) logName('⚠️', result.modelWarning);
        logName(`监工判读: ${String(result.text).slice(0, 200)}`);
        if (supTo) {
          try {
            store.fanout({ from: name, to: [supTo], body: `[监工] ${result.text}` });
          } catch (e) { logName('监工结果回传失败:', e.message || e); }
        }
        if (supFeed) {
          try {
            const prompt = supFeed.replace('{verdict}', result.text).replace('{target}', supTargetName || '(未知)');
            await driver.drive(session, prompt);
            logName('监工结论已注入监管者会话');
          } catch (e) { logName('监工结论注入失败:', e.message || e); }
        }
      });
      logName(`监工已启用(self 模式, 每 ${supEvery / 1000}s, 同渠道 ${supModel})`);
    } catch (e) {
      logName('监工启动失败:', e.message || e);
    }
  }

  // 代发回信模式(默认 never = 不代发, agent 自己回)
  const reply = (env.AGENTLINK_REPLY ?? '0') === '1';
  const replyMode = (env.AGENTLINK_REPLY_MODE || (reply ? 'once' : 'never')).toLowerCase();
  const repliedThreads = new Set();

  // 指令模板(预设提示词, 与 daemon 同)
  const instruction = loadInstruction(name, env);
  if (env.AGENTLINK_INSTRUCTION_FILE || env.AGENTLINK_INSTRUCTION || env.AGENTLINK_DATA_DIR) {
    logName(`指令模板: ${env.AGENTLINK_INSTRUCTION_FILE ? '文件' : '默认'}`);
  }

  // 订阅发给本名字的消息
  const onMessage = async ({ message }) => {
    if (!message || message.to !== name) return;
    const reminder = `[agentlink ${name}: 想回就自己调 send_message 发（from:"${name}"，to 填对方名字，body 填回复内容），不回就不用管]`;
    const composed = reminder + '\n' +
      `[来自 ${message.from || '?'} thread=${message.thread || ''} id=${message.id || ''}]\n${message.body || ''}`;
    let replyText = '';
    try {
      replyText = (await driver.drive(session, composed)) || '';
      logName(`已注入消息 (from=${message.from})`);
      touch();
    } catch (e) {
      logName(`注入会话出错:`, e.message || e);
      replyText = `(处理出错: ${e.message || e})`;
    }
    // 代发回信(旧同步模型): 默认 never 永不触发。回信只能由 agent 自己调 send_message。
    const threadKey = String(message.thread || '');
    const shouldReply = replyText.trim() && (() => {
      if (replyMode === 'never') return false;
      if (replyMode === 'always') return true;
      if (threadKey && repliedThreads.has(threadKey)) return false;
      if (threadKey) repliedThreads.add(threadKey);
      return true;
    })();
    if (shouldReply && message.from) {
      try {
        store.fanout({ from: name, to: [message.from], body: replyText, thread: message.thread });
        logName(`已代发回信给 ${message.from} (REPLY_MODE=${replyMode})`);
      } catch (e) {
        logName(`代发回信失败:`, e.message || e);
      }
    }
  };
  store.on('message', onMessage);
  activeAgents.add(name);

  // 返回句柄: 任务生命周期
  return {
    name,
    driver,
    session,
    store,
    instruction,
    async dispose() {
      activeAgents.delete(name);
      if (stopSupervisor) { try { stopSupervisor(); } catch { /* 忽略 */ } }
      store.off('message', onMessage);
      try { await driver.dispose?.(session); } catch { /* 忽略 */ }
    },
  };
}

// ---------- 跨机桥(store <-> Go 中转) ----------
//
// 单进程连 Go 中转(纯投递)。两个方向:
//   出: 本地 agent 发信给「非本地」名字 -> 经 Go 中转 send(nodeId/name)
//   入: 挂 Go 中转 hook/next -> 收到远程消息 -> store.addMessage(注入本地agent 任务)
// 本地名字注册到 Go 中转(register node/name, 集群密钥)。
// 历史: 各本机 store 记(Go 中转纯投递不存)。
export function attachRemoteBridge({ store, remoteUrl, nodeId = 'local', clusterSecret, log = console.error }) {
  let stopping = false;
  const clients = new Map(); // name -> Client(nodeId/name), 每本地名一个 hook 循环

  // 出: 包装 store.fanout, 目标非本地则经中转
  const origFanout = store.fanout.bind(store);
  store.fanout = ({ from, to, body, thread }) => {
    const targets = Array.isArray(to) ? to : [to];
    const localTargets = targets.filter((t) => store.registered.has(String(t)));
    const remoteTargets = targets.filter((t) => !store.registered.has(String(t)));
    if (remoteTargets.length === 0) return origFanout({ from, to: localTargets, body, thread });
    // 远程: 目标已含 '/' (nodeId/name) 直接用, 否则拼本机 nodeId
    const th = thread;
    const promises = remoteTargets.map(async (t) => {
      const target = String(t).includes('/') ? String(t) : `${nodeId}/${t}`;
      const sender = clients.get(String(t)) || clients.values().next().value;
      return sender.send({ to: target, body, thread: th });
    });
    return Promise.all(promises).then((rs) => {
      const all = [...rs];
      if (localTargets.length) all.push(...origFanout({ from, to: localTargets, body, thread: th }));
      return all;
    });
  };

  // 入: 每本地名一个中转 hook 循环, 收远程信 -> 本地 store
  const loop = async (c, name) => {
    while (!stopping) {
      try {
        const r = await c.next({ wait: 60, limit: 20 });
        if (!r || !r.continue || !r.messages) continue;
        for (const m of r.messages) {
          const localTo = String(m.to || '').includes('/') ? String(m.to).split('/').slice(1).join('/') : String(m.to);
          if (store.registered.has(localTo)) {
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
      loop(c, name);
    },
    async dispose() { stopping = true; },
  };
}

// ---------- 单进程入口 ----------
//
// 起 relay(store+server) + 为每个配置 agent 跑agent 任务。一个进程全管。
export async function startSingle({
  agents = [],
  mode = 'sdk',            // 'sdk' = 进程内驱动会话; 'plugin' = 只起 relay+排队, 各 agent 由插件自取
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
  config = null,           // 统一配置层(来自 config.js); 给了就用文件/env 里的全量配置
} = {}) {
  const store = new Store(dataDir, { persist, logFile });
  store.ensureAdmin();
  // 配置隔离根(用户设计 2026-12-17): 运行时外围全 ours, 不吃用户真配置。
  const sandboxCfg = config?.sandbox || {};
  const sandbox = sandboxCfg.root || sandboxRoot(dataDir);
  const sandboxOptsFor = (vendor) => ({
    dir: sandboxCfg.dirs?.[vendor] || '',
    inheritCredentials: sandboxCfg.inheritCredentials,
    inheritSessions: sandboxCfg.inheritSessions,
  });
  const { server } = await startServer({ store, host, port, maxWait, logger });

  // 跨机桥: 配了 remoteUrl(Go 中转)才启。纯投递, 历史本机记。
  let bridge = null;
  if (remoteUrl) {
    bridge = attachRemoteBridge({ store, remoteUrl, nodeId, clusterSecret, log: logger });
  }

  const handles = [];
  for (const a of agents) {
    try {
      // provider 注册表解析(SSOT): provider 默认 + agent 覆盖
      const resolved = resolveAgentConfig(a, config || { providers: {} });
      if (mode === 'plugin') {
        // 插件模式: agentlink 不打开任何 sessionFile, 不跑 SDK 会话。
        // 只登记名字; 各 agent 进程内的插件通过 /plugin/next 取队列并注入自己。
        if (!store.isRegistered(a.name)) {
          store.register(a.name, a.description, {
            agent: resolved.driver,
            cwd: a.cwd || process.cwd(),
            sessionFile: a.sessionFile || '',
          });
        }
        if (bridge) await bridge.registerLocal(a.name);
        continue;
      }
      const h = await runAgentSession({
        store,
        name: a.name,
        driverName: resolved.driver,
        cwd: a.cwd,
        sessionFile: a.sessionFile,
        model: resolved.model,
        provider: resolved.providerId,
        baseUrl: resolved.baseUrl,
        apiKey: resolved.apiKey,
        api: resolved.api,
        headers: resolved.headers,
        sandbox,
        permissions: { ...(config?.permissions?.[resolved.driver] || {}), ...(a.permissions || {}) },
        sandboxOpts: sandboxOptsFor(resolved.driver),
        log: logger,
        env: a.env || process.env,
      });
      handles.push(h);
      // 把本地名字也注册到 Go 中转(跨机寻址 nodeId/name)
      if (bridge) await bridge.registerLocal(a.name);
    } catch (e) {
      logger(`[agent:${a?.name}] 启动失败:`, e.message || e);
    }
  }

  return { store, server, agents: handles, bridge, mode };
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
  console.error(`[agentlink] 单进程模式: relay on http://${host}:${port}, agents=${agents.length}`);
  process.on('SIGINT', () => server.close(() => process.exit(0)));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
}
