#!/usr/bin/env node
// agentlink CLI: relay server + HTTP client helpers.
// There is no stdio/MCP mode: MCP clients connect over HTTP POST /mcp.
// Addressing: a NAME IS the address. The console binds name ↔ session and you tell
// each agent its own name; sends carry `from: <name>` explicitly.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { startServer } from './server.js';
import { startSingle, agentsFromEnv } from './agentlink.js';
import { loadConfig } from './config.js';
import { Client, loadClientConfig, formatMessage } from './client.js';
import { REQUIRED_API, REQUIRED_SESSION_API, probeSdk, readSdkVersion, sdkPkgPath, resolveSdkPath, BINDING } from './sdk-contract.js';
import { probeAllDrivers } from './driver-contracts.js';
import { getDriver } from './drivers/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const DATA = process.env.AGENTLINK_DATA || path.join(root, 'data');

function usage() {
  console.error(`agentlink — zero-dependency agent connector, pure HTTP. Names are addresses; console binds name ↔ session.

  node src/index.js serve            start the relay (HTTP API + /mcp + web console)
  node src/index.js serve --log      also append history to data/transcript.jsonl
  node src/index.js admin            print (or generate) the admin/console credential
  (名字登记/绑定/撤销只在控制台/CLI，需 admin token：AGENTLINK_ADMIN_TOKEN 或 data/admin.json)
  node src/index.js add-name <name> [--desc "..."] [--agent pi] [--session-file path] [--cwd dir]
                                     登记名字
  node src/index.js bind <name> [--session <sessionId>] [--agent pi] [--desc "..."] [--session-file path] [--cwd dir]
                                     控制台手写绑定：名字 ↔ 会话（同名改绑替换旧会话）
  node src/index.js unbind <name>    撤销名字（同时清启动项）
  node src/index.js remove-name <name>  同 unbind
  node src/index.js lookup <name>    查名字是否已登记/在线
  node src/index.js names           列出已登记的名字（目录）
  node src/index.js send --from <name> --to <name|name,...> --body "..." [--thread <id>]
                                     发消息（from = 自己的名字；默认读 $AGENTLINK_NAME）
  node src/index.js mcp <jsonrpc>    POST one JSON-RPC line to /mcp (debug)
  node src/index.js doctor           check all five driver SDKs (installed? API contract ok?)
  (单机旧链路已冻结到 src/remote/，主链不再提供 agentlink 子命令)
  node src/index.js status           server health
  node src/index.js config show      打印生效配置(密钥打码)
  node src/index.js config path      配置文件路径
  node src/index.js config get <key> 取一个配置项(dot path, 如 server.port)
  node src/index.js config set <key> <value>  写配置(原子写, 落盘 agentlink.json)
  node src/index.js config unset <key>        删一个配置项
  node src/index.js config check     校验配置(结构 + provider 引用)

server env:
  AGENTLINK_HOST         default 127.0.0.1 (0.0.0.0 = 跨网,已冻结方向)
  AGENTLINK_PORT         default 7777
  AGENTLINK_DATA         default ./data
  AGENTLINK_MAX_WAIT     default 300 (seconds, /hook/next 的等待上限；事件推送不靠它)
  AGENTLINK_ADMIN_TOKEN  optional: pin the console/admin credential

The directory (registered names) is mirrored to disk so names survive a restart.
Message HISTORY is in-memory only by default (ring buffer); pass --log to also
append it to data/transcript.jsonl.
Messages are pushed into subscribed agent sessions; the transcript is memory-only
unless --log is passed.

client env:
  AGENTLINK_URL          default http://127.0.0.1:7777
  AGENTLINK_NAME         your name (the console bound it to your session; others reach you by it)

A name is unique and registered by the console; everyone who knows your name
can write to you. Agents pass from:<name> explicitly on each send — no header.`);
}

function argValue(argv, flag) {
  const i = argv.indexOf(flag);
  return i === -1 ? undefined : argv[i + 1];
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];

  if (cmd === '-h' || cmd === '--help' || cmd === 'help') return usage();

  if (cmd === 'config') {
    const { loadConfig, saveConfig, CONFIG_FILENAME, deepMerge } = await import('./config.js');
    const sub = argv[1];
    const { config, file } = loadConfig({ dataDir: DATA, cwd: process.cwd(), env: process.env });
    config.server.dataDir = DATA;                 // 与 serve 同源
    const target = file || path.join(DATA, CONFIG_FILENAME);

    if (sub === 'path') {
      console.log(target);
      return;
    }
    if (sub === 'show') {
      const masked = JSON.parse(JSON.stringify(config));
      const mask = (o) => {
        if (!o || typeof o !== 'object') return;
        for (const [k, v] of Object.entries(o)) {
          if (typeof v === 'string' && /key|token|secret|password/i.test(k) && v) o[k] = '***';
          else mask(v);
        }
      };
      mask(masked);
      console.log(JSON.stringify(masked, null, 2));
      return;
    }
    if (sub === 'check') {
      console.log(`配置 OK: ${target}`);
      return;
    }
    if (sub === 'get') {
      const key = argv[2];
      if (!key) { console.error('用法: agentlink config get <key>'); process.exit(1); }
      const val = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), config);
      if (val === undefined) { console.error(`未找到: ${key}`); process.exit(1); }
      console.log(typeof val === 'object' ? JSON.stringify(val, null, 2) : String(val));
      return;
    }
    if (sub === 'set' || sub === 'unset') {
      const key = argv[2];
      if (!key) { console.error(`用法: agentlink config ${sub} <key> [value]`); process.exit(1); }
      const parts = key.split('.');
      // 从"磁盘上的文件内容"改(不含 env 覆盖), 否则 env 会污染落盘配置
      let fileObj = {};
      try { fileObj = JSON.parse(fs.readFileSync(target, 'utf8')); } catch { /* 新建 */ }
      if (sub === 'set') {
        const raw = argv[3] ?? '';
        let val = raw;
        if (raw === 'true' || raw === 'false') val = raw === 'true';
        else if (raw !== '' && !Number.isNaN(Number(raw))) val = Number(raw);
        else if (/^[\[{]/.test(raw)) { try { val = JSON.parse(raw); } catch { /* 保持字符串 */ } }
        let cur = fileObj;
        for (let i = 0; i < parts.length - 1; i++) {
          if (typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = val;
      } else {
        let cur = fileObj;
        for (let i = 0; i < parts.length - 1; i++) {
          if (typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) break;
          cur = cur[parts[i]];
        }
        if (cur && typeof cur === 'object') delete cur[parts[parts.length - 1]];
      }
      await saveConfig(target, fileObj);
      console.log(`${sub === 'set' ? '已设置' : '已删除'} ${key} → ${target}`);
      // 校验(写完立刻验, 不让坏配置留在盘上)
      try {
        const { config: c2 } = loadConfig({ dataDir: DATA, cwd: process.cwd(), env: {} });
        void c2;
        console.log('配置校验通过');
      } catch (e) {
        console.error('配置校验失败:', e.message);
        process.exit(1);
      }
      return;
    }
    console.error('用法: agentlink config show|path|get|set|unset|check');
    process.exit(1);
  }

  if (cmd === 'serve' || cmd === '--server') {
    const persist = argv.includes('--persist');
    const logFile = argv.includes('--log');
    // 统一配置层: 默认 < 配置文件(agentlink.json) < env。
    const { config, file: configFile } = loadConfig({ dataDir: DATA, cwd: process.cwd(), env: process.env });
    // 数据目录与配置文件同源(单一事实): store / 配置 / 隔离根 都认 DATA。
    config.server.dataDir = DATA;
    if (configFile) console.error('[agentlink] 配置文件:', configFile);
    const store = new Store(config.server.dataDir, { persist, logFile });
    store.ensureAdmin();
    if (config.server.adminToken) store.adminToken = config.server.adminToken;
    const host = config.server.host;
    const port = config.server.port;
    const maxWait = config.server.maxWait;

    // 单进程模式(用户设计): 配置了 agents 时, 一个进程全管
    // (relay + 每 agent 一个agent 任务, 进程内直接订阅 store, 零 HTTP 轮询)。
    // 未配置 agents = 纯 relay(兼容旧用法, 面板/观测照常)。
    const agents = config.agents?.length ? config.agents : agentsFromEnv(process.env);
    // 插件支线默认 plugin 模式: relay 只登记名字 + 排队; agent 进程内的插件(/plugin/next)自取注入。
    // 想回到 SDK 进程内驱动: 加 --sdk 或 AGENTLINK_MODE=sdk (支线保留, 方便与主线合并/对照)。
    const mode = String(process.env.AGENTLINK_MODE || (argv.includes('--sdk') ? 'sdk' : 'plugin')).toLowerCase() === 'sdk' ? 'sdk' : 'plugin';
    if (agents.length > 0) {
      const { server } = await startSingle({
        agents, mode, host, port, dataDir: config.server.dataDir, persist, logFile, maxWait,
        remoteUrl: process.env.AGENTLINK_REMOTE_URL || '',
        nodeId: process.env.AGENTLINK_NODE || '',
        clusterSecret: process.env.AGENTLINK_CLUSTER_SECRET || '',
        config,
      });
      if (mode === 'plugin') {
        console.error('[agentlink] 插件模式: relay + 队列, 不打开任何 sessionFile; ' + agents.length + ' 个名字待插件接入');
        for (const a of agents) console.error(`  - ${a.name} (plugin, driver=${a.driver || 'pi'})`);
      } else {
        console.error('[agentlink] 单进程模式: relay + ' + agents.length + ' 个 agent agent 任务(一个进程全管)');
        for (const a of agents) console.error(`  - ${a.name} (driver=${a.driver || 'pi'})`);
      }
      process.on('SIGINT', () => server.close(() => process.exit(0)));
      process.on('SIGTERM', () => server.close(() => process.exit(0)));
      return;
    }

    const { server } = await startServer({ store, host, port, maxWait });
    console.error('[agentlink] names dir:', `${DATA}/names.json (always on disk)`);
    console.error('[agentlink] storage:', [
      'messages are pushed into subscribed agent sessions; transcript memory-only by default',
      logFile ? `transcript log ON (${DATA}/transcript.jsonl)` : 'transcript memory-only (pass --log to persist history to disk)',
    ].join('; '));
    console.error('[agentlink] admin/console credential:', store.adminToken);
    process.on('SIGINT', () => server.close(() => process.exit(0)));
    process.on('SIGTERM', () => server.close(() => process.exit(0)));
    return;
  }

  if (cmd === 'admin') {
    const persist = argv.includes('--persist');
    const store = new Store(DATA, { persist });
    const { token, created } = store.ensureAdmin();
    if (created) console.error(`[agentlink] generated admin credential`);
    console.log(token);
    return;
  }

  // 控制台管理：登记/绑定/撤销名字，需 admin token：AGENTLINK_ADMIN_TOKEN 或 data/admin.json
  const adminToken = () => {
    if (process.env.AGENTLINK_ADMIN_TOKEN) return process.env.AGENTLINK_ADMIN_TOKEN;
    try { return JSON.parse(fs.readFileSync(path.join(DATA, 'admin.json'), 'utf8')).admin || ''; } catch { return ''; }
  };

  if (cmd === 'add-name' || cmd === 'register') {
    const client = new Client({ ...loadClientConfig(process.env), admin: adminToken() });
    const name = argv[1];
    if (!name) throw new Error('usage: add-name <name> [--desc "..."] [--agent pi] [--session-file path] [--cwd dir]');
    console.log(JSON.stringify(await client.issueName(name, {
      description: argValue(argv, '--desc'),
      agent: argValue(argv, '--agent'),
      sessionFile: argValue(argv, '--session-file'),
      cwd: argValue(argv, '--cwd'),
    })));
    return;
  }

  if (cmd === 'bind') {
    const client = new Client({ ...loadClientConfig(process.env), admin: adminToken() });
    const name = argv[1];
    if (!name) throw new Error('usage: bind <name> [--session <sessionId>] [--agent pi] [--desc "..."] [--session-file path] [--cwd dir]');
    const r = await client.bindName({
      name,
      sessionId: argValue(argv, '--session') || process.env.AGENTLINK_SESSION || '',
      agent: argValue(argv, '--agent'),
      description: argValue(argv, '--desc'),
      sessionFile: argValue(argv, '--session-file'),
      cwd: argValue(argv, '--cwd'),
    });
    console.log(JSON.stringify(r));
    return;
  }

  if (cmd === 'unbind') {
    const client = new Client({ ...loadClientConfig(process.env), admin: adminToken() });
    const name = argv[1];
    if (!name) throw new Error('usage: unbind <name>');
    console.log(JSON.stringify(await client.unbindName(name)));
    return;
  }

  if (cmd === 'remove-name' || cmd === 'unregister') {
    const client = new Client({ ...loadClientConfig(process.env), admin: adminToken() });
    const name = argv[1];
    if (!name) throw new Error('usage: remove-name <name>');
    console.log(JSON.stringify(await client.revokeName(name)));
    return;
  }

  if (cmd === 'lookup') {
    const client = new Client(loadClientConfig(process.env));
    const name = argv[1];
    if (!name) throw new Error('usage: lookup <name>');
    console.log(JSON.stringify(await client.lookup(name)));
    return;
  }

  if (cmd === 'names') {
    const client = new Client(loadClientConfig(process.env));
    console.log(JSON.stringify(await client.names()));
    return;
  }

  if (cmd === 'send') {
    const client = new Client(loadClientConfig(process.env));
    const to = argValue(argv, '--to');
    const body = argValue(argv, '--body');
    const thread = argValue(argv, '--thread');
    const from = argValue(argv, '--from') || client.name;
    if (!to || !body || !from) throw new Error('usage: send --from <your name> --to <name|name,name,...> --body "..." [--thread <id>]');
    // A comma-separated --to fans out into independent pairwise 1:1s.
    const targets = to.includes(',') ? to.split(',').map((s) => s.trim()).filter(Boolean) : to;
    const msg = await client.send({ from, to: targets, body, thread });
    console.log(JSON.stringify(msg));
    return;
  }

  if (cmd === 'unread' || cmd === 'inbox') {
    console.error('已废除(I17 同步在线): 没有未读集。接收消息靠 daemon 挂 /hook/next；调试用 watch/next。');
    process.exit(2);
  }

  if (cmd === 'next') {
    const client = new Client(loadClientConfig(process.env));
    const wait = Number(argValue(argv, '--wait') || 60);
    const r = await client.next({ wait });
    if (!r.continue) {
      console.log(JSON.stringify({ continue: false, waited: r.waited }));
      return;
    }
    console.log(JSON.stringify(r, null, 2));
    return;
  }



  if (cmd === 'mcp') {
    // Debug: pipe one JSON-RPC line to the HTTP MCP endpoint.
    const line = argv[1] || (await new Promise((resolve) => {
      let buf = '';
      process.stdin.on('data', (d) => (buf += d));
      process.stdin.on('end', () => resolve(buf.trim()));
    }));
    const cfg = loadClientConfig(process.env);
    const res = await fetch(cfg.url.replace(/\/+$/, '') + '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + cfg.name },
      body: line,
    });
    console.log(await res.text());
    return;
  }

  if (cmd === 'status' || cmd === 'health') {
    const client = new Client(loadClientConfig(process.env));
    console.log(JSON.stringify(await client.health(), null, 2));
    return;
  }

  // ---- version: agentlink 版本 ↔ 绑定的 Pi SDK 版本 ----
  if (cmd === 'version' || cmd === '-v' || cmd === '--version') {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const bound = pkg.agentlink?.sdk ?? { package: BINDING.sdkPackage, expected: BINDING.expectedVersion };
    // 探测实际装的 SDK（用 sdk-contract 同款解析，不碰 daemon）
    let actual = null;
    let sdkPath = null;
    try {
      sdkPath = resolveSdkPath(process.env);
      if (sdkPath) actual = readSdkVersion(sdkPkgPath(sdkPath));
    } catch { /* ignore */ }
    const match = actual === bound.expected;
    console.log(`agentlink   ${pkg.version}`);
    console.log(`pi-sdk 绑定  ${bound.package} ${bound.expected}`);
    console.log(`pi-sdk 实装  ${actual ?? '未找到'}`);
    console.log(`匹配        ${actual == null ? '?' : match ? '✅ 是' : '⚠️  否（跑 npm test 确认 API 契约）'}`);
    if (sdkPath) console.log(`sdk 路径    ${sdkPath}`);
    return;
  }

  // ---- doctor: 诊断 SDK 契约（API 符号是否都在）----
  if (cmd === 'doctor') {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    console.log(`agentlink   ${pkg.version}`);
    console.log('');
    console.log('驱动 SDK 状态（五家官方 SDK）：');
    const rows = await probeAllDrivers();
    for (const r of rows) {
      const mark = r.installed ? (r.ok ? '✅' : '⛔') : '—';
      console.log(`  ${mark} ${r.name.padEnd(9)} ${r.pkg}`);
      if (!r.ok && r.installed) console.log(`      ${r.missing.join('; ')}`);
      if (!r.installed) console.log(`      未安装（npm install ${r.pkg}）`);
    }
    console.log('');

    // 模型信号:各驱动的实际模型解析结果(沿用优先)
    console.log('模型信号(沿用 > pin > 默认,见 DECISION-model-signal.md):');
    for (const name of ['pi', 'claude', 'codex', 'dsh', 'opencode']) {
      try {
        const drv = await getDriver(name);
        // 不实际建会话(太重),只打印该驱动的模型策略
        console.log(`  ${name.padEnd(9)} 沿用原会话模型,显式 pin 才覆盖;描述方式: ${typeof drv.describeModel === 'function' ? '✅' : '—'}`);
      } catch (e) {
        console.log(`  ${name.padEnd(9)} ⚠️ ${e.message || e}`);
      }
    }
    console.log('');
    const bound = pkg.agentlink?.sdk ?? { package: BINDING.sdkPackage, expected: BINDING.expectedVersion };
    const sdkPath = resolveSdkPath(process.env);
    if (sdkPath) {
      const sdk = await import(sdkPath);
      const c = probeSdk(sdk);
      const actual = readSdkVersion(sdkPkgPath(sdkPath));
      console.log(`pi-sdk      ${actual ?? '?'}（期望 ${bound.expected}）`);
      console.log(`路径        ${sdkPath}`);
      console.log(`API 契约    ${c.ok ? '✅ 完整' : '⛔ 破裂'}`);
      console.log(`  需要符号  ${REQUIRED_API.join(', ')}`);
      console.log(`  session   ${REQUIRED_SESSION_API.join(', ')}`);
      if (!c.ok) {
        console.error(`  缺少      ${c.missing.join(', ')}`);
        console.error('⛔ SDK 与本 agentlink 不兼容。降级 SDK 或升级 agentlink。');
        process.exit(1);
      }
    } else {
      console.log('pi-sdk      找不到（可选；用 AGENTLINK_DRIVER 选其他驱动）');
    }
    console.log('');
    console.log('✅ 检查完成。');
    return;
  }

  // ---- agentlink 单机多 agent 子命令已冻结(src/remote/agentlink-cli.js),主链不再提供 ----
  if (cmd === 'agentlink') {
    console.error('已冻结: 单机旧链路在 src/remote/（跨设备/旁路链，非主链）');
    process.exit(2);
  }


  usage();
}

main().catch((err) => {
  console.error('agentlink error:', err?.message || err);
  process.exit(1);
});