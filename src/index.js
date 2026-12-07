#!/usr/bin/env node
// agentlink CLI: relay server + HTTP client helpers.
// There is no stdio/MCP mode: MCP clients connect over HTTP POST /mcp.
// Addressing: a token IS the address and the credential. No names, no boxes, no registration.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { startServer } from './server.js';
import { runWatch } from './watch.js';
import { Client, loadClientConfig, formatMessage } from './client.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const DATA = process.env.AGENTLINK_DATA || path.join(root, 'data');

function usage() {
  console.error(`agentlink — zero-dependency agent mailbox, pure HTTP. A token is the address.

  node src/index.js serve            start the relay (HTTP API + /mcp + /hook/next + web console)
  node src/index.js serve --persist  same, but also mirror unread messages to disk (survive restart)
  node src/index.js admin            print (or generate) the admin/console token
  node src/index.js watch            long-poll and print unread messages as JSON lines
  node src/index.js unread           print how many unread messages MY token has
  node src/index.js next [--wait N]  block until a message lands (hook-wake demo; consumes it)
  node src/index.js send --to <token|token,token,...> --body "..." [--thread <id>]
                                     to many tokens = fan out into independent 1:1s
  node src/index.js inbox [--wait N] [--since N]   print unread messages
  node src/index.js mcp <jsonrpc>    POST one JSON-RPC line to /mcp (debug)
  node src/index.js status           server health

server env:
  AGENTLINK_HOST         default 127.0.0.1 (use 0.0.0.0 for LAN)
  AGENTLINK_PORT         default 7777
  AGENTLINK_DATA         default ./data (only used with --persist)
  AGENTLINK_MAX_WAIT     default 300 (seconds, listen/inbox cap)
  AGENTLINK_ADMIN_TOKEN  optional: pin the console/admin token

By default the relay keeps everything IN MEMORY ONLY — no unread message is ever
written to disk (ideal for testing; read-to-empty reclaim applies within the process).
Pass --persist to mirror the unread set to data/messages.jsonl so it survives a restart.

client env:
  AGENTLINK_URL          default http://127.0.0.1:7777
  AGENTLINK_TOKEN        your token (= your mailbox address = your credential)

There is no registration and no directory: pick a token out-of-band and share it
with peers. Anyone holding a token can post to and read that mailbox.`);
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
    const store = new Store(DATA, { persist });
    store.ensureAdmin();
    if (process.env.AGENTLINK_ADMIN_TOKEN) store.adminToken = process.env.AGENTLINK_ADMIN_TOKEN;
    const host = process.env.AGENTLINK_HOST || '127.0.0.1';
    const port = Number(process.env.AGENTLINK_PORT || 7777);
    const maxWait = Number(process.env.AGENTLINK_MAX_WAIT || 300);
    const { server } = await startServer({ store, host, port, maxWait });
    console.error('[agentlink] storage:', persist ? `disk (${DATA}/messages.jsonl)` : 'MEMORY ONLY (no disk writes; pass --persist to persist)');
    console.error('[agentlink] admin/console token:', store.adminToken);
    process.on('SIGINT', () => server.close(() => process.exit(0)));
    process.on('SIGTERM', () => server.close(() => process.exit(0)));
    return;
  }

  if (cmd === 'admin') {
    const persist = argv.includes('--persist');
    const store = new Store(DATA, { persist });
    const { token, created } = store.ensureAdmin();
    if (created) console.error(`[agentlink] generated admin token${persist ? '' : ' (ephemeral — memory only, changes each start)'}`);
    console.log(token);
    return;
  }

  if (cmd === 'send') {
    const client = new Client(loadClientConfig(process.env));
    const to = argValue(argv, '--to');
    const body = argValue(argv, '--body');
    const thread = argValue(argv, '--thread');
    if (!to || !body) throw new Error('usage: send --to <token|token,token,...> --body "..." [--thread <id>]');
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
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + cfg.token },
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