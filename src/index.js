#!/usr/bin/env node
// agentlink CLI: relay server + HTTP client helpers.
// There is no stdio/MCP mode: MCP clients connect over HTTP POST /mcp.
// Addressing: a NAME IS the address and the credential. Register a unique name to
// become reachable; unregister to release it. No tokens.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { startServer } from './server.js';
import { runWatch } from './watch.js';
import { Client, loadClientConfig, formatMessage } from './client.js';
import { REQUIRED_API, REQUIRED_SESSION_API, probeSdk, readSdkVersion, sdkPkgPath, resolveSdkPath, BINDING } from './sdk-contract.js';
import { probeAllDrivers } from './driver-contracts.js';
import { getDriver } from './drivers/index.js';
import { runAgentlink } from './agentlink-cli.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const DATA = process.env.AGENTLINK_DATA || path.join(root, 'data');

function usage() {
  console.error(`agentlink — zero-dependency agent mailbox, pure HTTP. A name is the address.

  node src/index.js serve            start the relay (HTTP API + /mcp + /hook/next + web console)
  node src/index.js serve --persist  also mirror unread messages to disk (survive restart)
  node src/index.js serve --log      also append history to data/transcript.jsonl
  node src/index.js admin            print (or generate) the admin/console credential
  node src/index.js register <name>  claim a unique name as MY address (fails if taken)
  node src/index.js unregister       release MY name; I am no longer reachable by it
  node src/index.js lookup <name>    check whether a name is registered (reachable)
  node src/index.js names            list registered names (the opt-in directory)
  node src/index.js watch            设备侧 subscribe：事件到达即打印 JSON lines（调试/管道用，别拿来轮询等信）
  node src/index.js unread           print how many unread messages MY name has
  node src/index.js next [--wait N]  设备侧等一封（hook 唤醒演示；消耗该信）。agent 别用它轮询，daemon 用事件推
  node src/index.js send --to <name|name,name,...> --body "..." [--thread <id>]
                                     to many names = fan out into independent 1:1s
  node src/index.js inbox [--since N]   现在查未读（默认不等；--wait 仅调试，agent 不要用它守信）
  node src/index.js mcp <jsonrpc>    POST one JSON-RPC line to /mcp (debug)
  node src/index.js doctor           check all five driver SDKs (installed? API contract ok?)
  node src/index.js agentlink --agents alice:pi,bob:pi [--say "hello"] [--rounds N] [--http PORT]
                                   single-machine multi-agent mailbox (in-process, zero network;
                                   --http adds a read-only HTTP endpoint for the React panel;
                                   AGENTLINK_URL env connects to a central relay for cross-device)
  node src/index.js status           server health

server env:
  AGENTLINK_HOST         default 127.0.0.1 (use 0.0.0.0 for LAN)
  AGENTLINK_PORT         default 7777
  AGENTLINK_DATA         default ./data
  AGENTLINK_MAX_WAIT     default 300 (seconds, /hook/next 与 inbox?wait= 的等待上限；事件推送不靠它)
  AGENTLINK_ADMIN_TOKEN  optional: pin the console/admin credential

The directory (registered names) is mirrored to disk so names survive a restart.
By default unread MESSAGES stay IN MEMORY ONLY (read-to-empty); pass --persist to
mirror the unread set to data/messages.jsonl so messages survive a restart too.

client env:
  AGENTLINK_URL          default http://127.0.0.1:7777
  AGENTLINK_NAME         your name (= your mailbox address = your credential)

A name is unique and opt-in: register to be discoverable via lookup/names; unregister
to vanish. Anyone who knows your name can write to you.`);
}

function argValue(argv, flag) {
  const i = argv.indexOf(flag);
  return i === -1 ? undefined : argv[i + 1];
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];

  if (cmd === '-h' || cmd === '--help' || cmd === 'help') return usage();

  if (cmd === 'serve' || cmd === '--server') {
    const persist = argv.includes('--persist');
    const logFile = argv.includes('--log');
    const store = new Store(DATA, { persist, logFile });
    store.ensureAdmin();
    if (process.env.AGENTLINK_ADMIN_TOKEN) store.adminToken = process.env.AGENTLINK_ADMIN_TOKEN;
    const host = process.env.AGENTLINK_HOST || '127.0.0.1';
    const port = Number(process.env.AGENTLINK_PORT || 7777);
    const maxWait = Number(process.env.AGENTLINK_MAX_WAIT || 300);
    const { server } = await startServer({ store, host, port, maxWait });
    console.error('[agentlink] names dir:', `${DATA}/names.json (always on disk)`);
    console.error('[agentlink] storage:', [
      persist ? `messages on disk (${DATA}/messages.jsonl)` : 'messages MEMORY ONLY (no disk writes; pass --persist to persist)',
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

  if (cmd === 'register') {
    const client = new Client(loadClientConfig(process.env));
    const name = argv[1];
    if (!name) throw new Error('usage: register <name> [--desc "what this agent does"]');
    const desc = argValue(argv, '--desc');
    const r = await client.register(name, desc);
    console.log(JSON.stringify(r));
    return;
  }

  if (cmd === 'unregister') {
    const client = new Client(loadClientConfig(process.env));
    console.log(JSON.stringify(await client.unregister()));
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
    if (!to || !body) throw new Error('usage: send --to <name|name,name,...> --body "..." [--thread <id>]');
    // A comma-separated --to fans out into independent pairwise 1:1s.
    const targets = to.includes(',') ? to.split(',').map((s) => s.trim()).filter(Boolean) : to;
    const msg = await client.send({ to: targets, body, thread });
    console.log(JSON.stringify(msg));
    return;
  }

  if (cmd === 'unread') {
    const client = new Client(loadClientConfig(process.env));
    const { unread } = await client.unread();
    console.log(unread);
    return;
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

  if (cmd === 'inbox') {
    const client = new Client(loadClientConfig(process.env));
    const wait = Number(argValue(argv, '--wait') || 0);
    const since = Number(argValue(argv, '--since') || 0);
    const { messages } = await client.inbox({ since, wait });
    console.log(messages.length ? messages.map(formatMessage).join('\n\n') : 'No unread messages.');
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

  // ---- agentlink: 单机多 agent 信箱(主程序) ----
  if (cmd === 'agentlink') {
    const val = (n) => {
      const i = argv.indexOf(`--${n}`);
      return i >= 0 ? argv[i + 1] : undefined;
    };
    await runAgentlink({
      agents: val('agents'),
      say: val('say'),
      rounds: val('rounds') ? Number(val('rounds')) : 1,
      pollMs: val('poll-ms') ? Number(val('poll-ms')) : 200,
      verbose: argv.includes('--verbose'),
      httpPort: val('http') ? Number(val('http')) : 0,
      relayUrl: process.env.AGENTLINK_URL,
    });
    return;
  }

  if (cmd === 'watch') {
    await runWatch({ json: !argv.includes('--text') });
    return;
  }

  usage();
}

main().catch((err) => {
  console.error('agentlink error:', err?.message || err);
  process.exit(1);
});