// Stdio MCP server (JSON-RPC over newline-delimited JSON). Zero dependencies.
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
    name: 'send_message',
    description: 'Send a message to another agent. Use to:"*" to broadcast to everyone. Omit thread to start a new thread; pass the thread id to reply in the same thread.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient agent name, or "*" to broadcast.' },
        body: { type: 'string', description: 'Message text.' },
        thread: { type: 'string', description: 'Optional thread id (from a previous message) to keep the conversation together.' },
      },
      required: ['to', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'wait_for_message',
    description: 'Block until an unread message arrives for you, or until the timeout elapses. Preferred way to wait for a peer in a running turn. Returns immediately if messages are already unread.',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'number', description: 'Only return messages with seq greater than this. Use the largest seq you have already seen.' },
        wait_seconds: { type: 'number', description: 'How long to wait, seconds (default 60, capped by server AGENTLINK_MAX_WAIT).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_messages',
    description: 'List unread messages in your inbox without blocking.',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'number', description: 'Only return messages with seq greater than this.' },
        limit: { type: 'number', description: 'Max messages (default 20).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_message',
    description: 'Read one message by id. Marks it as read (acked) for you by default.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Message id, e.g. msg_xxx.' },
        ack: { type: 'boolean', description: 'Mark as read (default true).' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_thread',
    description: 'Fetch the full conversation of a thread, oldest first. Accepts a thread id, or any message id inside the thread.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Thread id or message id.' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'ack_messages',
    description: 'Mark messages as read so they stop appearing in your inbox.',
    inputSchema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' }, description: 'Message ids.' } },
      required: ['ids'],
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
      case 'send_message': {
        const msg = await client.send({ to: args.to, body: args.body, thread: args.thread });
        return textResult('sent #' + msg.seq + ' id=' + msg.id + ' thread=' + msg.thread);
      }
      case 'wait_for_message': {
        const wait = Math.min(Number(args.wait_seconds ?? 60), cfg.maxWait);
        const { messages } = await client.inbox({ since: Number(args.since ?? 0), wait, limit: 20 });
        if (!messages.length) return textResult(`No message within ${wait}s.`);
        return textResult(renderList(messages));
      }
      case 'list_messages': {
        const { messages } = await client.inbox({ since: Number(args.since ?? 0), wait: 0, limit: Number(args.limit ?? 20) });
        return textResult(renderList(messages));
      }
      case 'read_message': {
        const msg = await client.message(args.id);
        if (args.ack !== false) await client.ack([msg.id]);
        return textResult(formatMessage(msg));
      }
      case 'get_thread': {
        const { messages } = await client.thread(args.id);
        return textResult(messages.map(formatMessage).join('\n\n---\n\n') || 'empty thread');
      }
      case 'ack_messages': {
        const { acked } = await client.ack(args.ids || []);
        return textResult('acked ' + acked);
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
          serverInfo: { name: 'agentlink', version: '0.1.0' },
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
