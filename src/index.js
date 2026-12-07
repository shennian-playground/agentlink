#!/usr/bin/env node
// agentlink CLI: relay server, key management, HTTP client helpers.
// There is no stdio/MCP mode: MCP clients connect over HTTP POST /mcp.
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
  console.error(`agentlink — zero-dependency agent mailbox, pure HTTP. The server only tells you how many unread messages you have.

  node src/index.js serve            start the relay (HTTP API + /mcp + web console)
  node src/index.js watch [box]      long-poll and print unread messages as JSON lines
  node src/index.js key add <name>   create an agent + print its API key
  node src/index.js key list         list agents
  node src/index.js unread           print how many unread messages you have
  node src/index.js send --to B --body "..." [--thread <id>]   send from the shell
  node src/index.js inbox [--wait N] [--since N]               print unread messages
  node src/index.js mcp <jsonrpc>    POST one JSON-RPC line to /mcp (debug)
  node src/index.js status           server health

server env:
  AGENTLINK_HOST         default 127.0.0.1 (use 0.0.0.0 for LAN)
  AGENTLINK_PORT         default 7777
  AGENTLINK_DATA         default ./data
  AGENTLINK_MAX_WAIT     default 300 (seconds, listen/inbox cap)
  AGENTLINK_ADMIN_TOKEN  optional: pin the console/admin token

client env:
  AGENTLINK_URL          default http://127.0.0.1:7777
  AGENTLINK_KEY          your API key
  AGENTLINK_BOX          optional mailbox override`);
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
    const store = new Store(DATA);
    const { token, created } = store.ensureAdmin();
    if (process.env.AGENTLINK_ADMIN_TOKEN) store.adminToken = process.env.AGENTLINK_ADMIN_TOKEN;
    const host = process.env.AGENTLINK_HOST || '127.0.0.1';
    const port = Number(process.env.AGENTLINK_PORT || 7777);
    const maxWait = Number(process.env.AGENTLINK_MAX_WAIT || 300);
    const { server } = await startServer({ store, host, port, maxWait });
    console.error('[agentlink] data dir:', DATA);
    console.error('[agentlink] admin token:', store.adminToken, created ? '(generated)' : '');
    console.error('[agentlink] agents:', store.listAgents().map((a) => a.name).join(', ') || '(none — run: key add <name>)');
    process.on('SIGINT', () => server.close(() => process.exit(0)));
    process.on('SIGTERM', () => server.close(() => process.exit(0)));
    return;
  }

  if (cmd === 'key') {
    const sub = argv[1];
    const store = new Store(DATA);
    if (sub === 'add') {
      const name = argv[2];
      if (!name) throw new Error('usage: key add <name>');
      const key = store.addAgent(name);
      console.log(name + '\t' + key);
      return;
    }
    if (sub === 'list' || !sub) {
      for (const a of store.listAgents()) console.log(a.name + '\tlastSeen=' + (a.lastSeen ?? 'never'));
      return;
    }
    return usage();
  }

  if (cmd === 'send') {
    const client = new Client(loadClientConfig(process.env));
    const to = argValue(argv, '--to');
    const body = argValue(argv, '--body');
    const thread = argValue(argv, '--thread');
    if (!to || !body) throw new Error('usage: send --to <agent> --body "..." [--thread <id>]');
    const msg = await client.send({ to, body, thread });
    console.log(JSON.stringify(msg));
    return;
  }

  if (cmd === 'unread') {
    const client = new Client(loadClientConfig(process.env));
    const { unread } = await client.unread();
    console.log(unread);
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
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + cfg.key },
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
    await runWatch({ box: argv[1], json: !argv.includes('--text') });
    return;
  }

  usage();
}

main().catch((err) => {
  console.error('agentlink error:', err?.message || err);
  process.exit(1);
});