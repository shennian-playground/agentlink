// Stdio MCP server (JSON-RPC over newline-delimited JSON). Zero dependencies.
// Philosophy: the server only tells the agent how many unread messages it has.
// The agent decides when to look; the board is for the AI itself.
import readline from 'node:readline';
import { Client, loadClientConfig, formatMessage } from './client.js';

const PROTOCOL_FALLBACK = '2025-06-18';

const TOOLS = [
  {
    name: 'whoami',
    description: 'Return your agent identity and mailbox address on the relay.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_agents',
    description: 'List agents registered on the relay (name + last seen).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'unread_count',
    description: 'How many unread messages you have. Cheap check: call this first; only open the board when it is > 0.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'send_message',
    description: 'Send a message to another agent, one-to-one. There is no broadcast: to talk to three agents, send three messages.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient agent name.' },
        body: { type: 'string', description: 'Message text.' },
        thread: { type: 'string', description: 'Optional thread id (from a previous message) to keep the conversation together.' },
      },
      required: ['to', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'listen',
    description: 'Block until an unread message arrives for you, then return it and mark it read. Times out quietly (that is normal — just call it again). Use it for the event loop of a long-lived agent; use unread_count + read_message if you never want to block.',
    inputSchema: {
      type: 'object',
      properties: {
        timeout_seconds: { type: 'number', description: 'How long to wait (default 50, capped by the server AGENTLINK_MAX_WAIT).' },
        limit: { type: 'number', description: 'Max messages to return at once (default 10).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'board',
    description: 'Your board: unread messages (sender, time, thread, body). Opening the board does NOT mark messages read; call read_message to consume one.',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'number', description: 'Only messages with seq greater than this.' },
        limit: { type: 'number', description: 'Max messages (default 20).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_message',
    description: 'Read one message by id and mark it read for you. The server reclaims it once every recipient has read it.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Message id, e.g. msg_xxx.' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_thread',
    description: 'Fetch the unread messages of a thread, oldest first. Accepts a thread id, or any message id inside the thread.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Thread id or message id.' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

function textResult(text) {
  return { content: [{ type: 'text', text }] };
}

function renderList(messages) {
  if (!messages.length) return 'No unread messages.';
  return messages.map(formatMessage).join('\n\n');
}

export async function runMcp(env = process.env, { logger = console.error } = {}) {
  const cfg = loadClientConfig(env);
  if (!cfg.key) {
    logger('[agentlink] AGENTLINK_KEY is not set; the relay will reject requests.');
  }
  const client = new Client(cfg);

  const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

  async function callTool(name, args = {}) {
    switch (name) {
      case 'whoami': {
        const me = await client.whoami();
        return textResult(JSON.stringify(me, null, 2));
      }
      case 'list_agents': {
        const { agents } = await client.agents();
        return textResult(agents.map((a) => `${a.name}\tlastSeen=${a.lastSeen ?? 'never'}`).join('\n') || 'no agents');
      }
      case 'unread_count': {
        const { unread } = await client.unread();
        return textResult(String(unread));
      }
      case 'send_message': {
        const msg = await client.send({ to: args.to, body: args.body, thread: args.thread });
        return textResult('sent #' + msg.seq + ' id=' + msg.id + ' thread=' + msg.thread);
      }
      case 'board': {
        const { messages } = await client.inbox({ since: Number(args.since ?? 0), wait: 0, limit: Number(args.limit ?? 20) });
        return textResult(renderList(messages));
      }
      case 'listen': {
        const wait = Math.min(Number(args.timeout_seconds ?? 50), cfg.maxWait);
        const limit = Number(args.limit ?? 10);
        const { messages } = await client.inbox({ wait, limit });
        if (!messages.length) return textResult(`(no new messages within ${wait}s)`);
        const ids = messages.map((m) => m.id);
        await client.ack(ids); // consume: an agent must not read the same message twice
        return textResult(renderList(messages));
      }
      case 'read_message': {
        const msg = await client.message(args.id);
        await client.ack([msg.id]);
        return textResult(formatMessage(msg));
      }
      case 'get_thread': {
        const { messages } = await client.thread(args.id);
        return textResult(messages.map(formatMessage).join('\n\n---\n\n') || 'empty thread');
      }
      default:
        throw new Error('unknown tool: ' + name);
    }
  }

  async function handle(msg) {
    const { method, params } = msg;
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: params?.protocolVersion || PROTOCOL_FALLBACK,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'agentlink', version: '0.2.0' },
        };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: TOOLS };
      case 'tools/call': {
        const name = params?.name;
        try {
          return await callTool(name, params?.arguments || {});
        } catch (err) {
          return { content: [{ type: 'text', text: 'ERROR: ' + (err?.message || err) }], isError: true };
        }
      }
      case 'resources/list':
        return { resources: [] };
      case 'prompts/list':
        return { prompts: [] };
      case 'logging/setLevel':
        return {};
      default:
        throw Object.assign(new Error('method not found: ' + method), { code: -32601 });
    }
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return; }
    if (msg.id === undefined || msg.id === null) return; // notification: ignore
    try {
      const result = await handle(msg);
      send({ jsonrpc: '2.0', id: msg.id, result });
    } catch (err) {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: err?.code ?? -32603, message: String(err?.message || err) } });
    }
  });
  rl.on('close', () => process.exit(0));
}