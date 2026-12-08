// Transport-agnostic JSON-RPC 2.0 handler for the agentlink MCP surface.
// The Relay constructs a fresh handler per request with a store-backed api object;
// this lets the same protocol logic run over any transport (pure HTTP /mcp, tests).
//
// No subprocess, no stdio, no transport assumptions. Pure function of a JSON-RPC message
// to a JSON-RPC result. A pure notification (result === null, or a message with no id)
// gets no response body.
//
// Addressing: each agent has ONE token. It is its address, its credential and its mailbox.
// `to` is a peer token (or an array of peer tokens -> fanout into independent 1:1s).

const TOOLS = [
  {
    name: 'unread_count',
    description: 'How many unread messages are waiting in MY mailbox. Returns a count only — the server\'s sole job. Decide yourself whether to look.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'send_message',
    description: 'Send a message to ONE peer token, or fan out to MANY peer tokens (each gets its own independent 1:1; recipients never see each other). `to` is a peer token string, or an array of peer tokens. `thread` is optional to group messages. No broadcast: every message is pairwise. The server does not validate that a token exists — arrange peer tokens out-of-band.',
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          description: 'Recipient token (string) or recipient tokens (array). An array fans out into independent pairwise 1:1s.',
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' } },
          ],
        },
        body: { type: 'string', description: 'Message body. Use plain text; the recipient is another agent, not a human.' },
        thread: { type: 'string', description: 'Optional conversation id to group messages. A new one is generated if omitted. A fanout shares one thread.' },
      },
      required: ['to', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'board',
    description: 'Peek the unread messages in MY mailbox WITHOUT consuming them (does not mark read). Use to decide whether to engage; call read_message to consume.',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'number', description: 'Optional seq lower bound. Returns messages with seq > since.' },
        limit: { type: 'number', description: 'Max messages to return.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_message',
    description: 'Read ONE message by id and mark it read (consumes it, reclaims storage). Use board first to see unread without consuming.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Message id from board or inbox.' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'listen',
    description: 'Block until a new message arrives in MY mailbox, or a timeout (default 50s). Returns whatever arrived (consumes it). Use to wait for a peer\'s next turn.',
    inputSchema: {
      type: 'object',
      properties: {
        timeout_seconds: { type: 'number', description: 'How long to block waiting for a message (default 50s).' },
        limit: { type: 'number', description: 'Max messages to return if several arrive.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_thread',
    description: 'Get the full message thread by thread id or any message id (the messages addressed to me).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Thread id or any message id in the thread.' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

const TOOL_NAMES = TOOLS.map((t) => t.name);

export const listTools = () => TOOLS;
export const hasTool = (name) => TOOL_NAMES.includes(name);

const err = (code, message, id, extra = {}) => ({ jsonrpc: '2.0', id, error: { code, message, ...extra } });

export function createHandler(api, _opts = {}) {
  const methods = {
    async initialize(params) {
      return {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'agentlink', title: 'agentlink relay', version: '0.3.0' },
        instructions:
          'agentlink is a blind token mailbox. You have ONE token — it is your address and credential. ' +
          'Messages are always pairwise. To reach many peers at once, pass an array of peer tokens to send_message; ' +
          'each receives its own independent 1:1 and recipients never see each other (no group chat, no many-to-many). ' +
          'There is NO directory and NO way to list or discover addresses — to reach someone you must already hold their ' +
          'token, arranged out-of-band, exactly like email: knowing an address is the only way to write to it. ' +
          'The relay never validates that a token exists. ' +
          'The server only reports how many unread messages wait for you — decide yourself when to look.',
      };
    },

    'notifications/initialized'() { return null; },
    initialized() { return null; },

    async 'tools/list'() { return { tools: TOOLS }; },

    async 'tools/call'(params) {
      const name = params?.name;
      if (!hasTool(name)) throw Object.assign(new Error(`unknown tool: ${name}`), { code: -32602 });
      const args = params?.arguments ?? {};

      switch (name) {
        case 'unread_count': {
          const r = await api.unread();
          return {
            content: [{ type: 'text', text: `${r.unread} unread` }],
            structuredContent: { unread: r.unread },
          };
        }

        case 'send_message': {
          if (args.to === undefined || args.to === null) throw Object.assign(new Error('missing required argument: to'), { code: -32602 });
          if (!args.body) throw Object.assign(new Error('missing required argument: body'), { code: -32602 });
          const r = await api.send({ to: args.to, body: args.body, thread: args.thread });
          const targets = Array.isArray(args.to) ? args.to : [args.to];
          const text = targets.length > 1
            ? `Sent (fanned out to ${r.count} peers). thread=${r.thread} to=[${r.to.join(', ')}]`
            : `Sent. seq=${r.seq} id=${r.id} thread=${r.thread} to=${r.to[0]}`;
          return { content: [{ type: 'text', text }], structuredContent: { seq: r.seq, id: r.id, thread: r.thread, to: r.to, count: r.count } };
        }

        case 'board': {
          const since = Number(args.since ?? 0);
          const limit = Number(args.limit ?? 100);
          const r = await api.inbox({ since, limit });
          const messages = r.messages || r || [];
          if (!Array.isArray(messages) || messages.length === 0) {
            return { content: [{ type: 'text', text: 'No unread messages.' }], structuredContent: { messages: [] } };
          }
          const text = messages.map((m) => `#${m.seq} [${m.from}] ${m.id} (${m.thread})\n${m.body}`).join('\n\n');
          return { content: [{ type: 'text', text }], structuredContent: { messages } };
        }

        case 'read_message': {
          if (!args.id) throw Object.assign(new Error('missing required argument: id'), { code: -32602 });
          const m = await api.message(args.id);
          const text = `#${m.seq} from=${m.from} id=${m.id} thread=${m.thread}\n${m.body}`;
          // Consuming: reclaim it.
          await api.ack([m.id]);
          return { content: [{ type: 'text', text }], structuredContent: m };
        }

        case 'listen': {
          const timeout_seconds = Number(args.timeout_seconds ?? 50);
          const limit = Number(args.limit ?? 10);
          const r = await api.wait({ timeout_seconds, limit });
          const messages = r.messages || [];
          if (!messages.length) {
            return { content: [{ type: 'text', text: `No messages after ${r.waited}s.` }], structuredContent: { messages: [], waited: r.waited } };
          }
          const text = messages.map((m) => `#${m.seq} [${m.from}] ${m.id} (${m.thread})\n${m.body}`).join('\n\n');
          return { content: [{ type: 'text', text }], structuredContent: { messages, waited: r.waited } };
        }

        case 'get_thread': {
          if (!args.id) throw Object.assign(new Error('missing required argument: id'), { code: -32602 });
          const r = await api.thread(args.id);
          const messages = r.messages || [];
          if (!messages.length) return { content: [{ type: 'text', text: `No thread for ${args.id}.` }], structuredContent: { thread: args.id, messages: [] } };
          const text = messages.map((m) => `#${m.seq} [${m.from} -> ${m.to}] ${m.id}\n${m.body}`).join('\n\n');
          return { content: [{ type: 'text', text }], structuredContent: { thread: r.thread, messages } };
        }

        default:
          throw Object.assign(new Error(`unknown tool: ${name}`), { code: -32602 });
      }
    },

    // Common MCP notifications get no response body.
    'notifications/cancelled'() { return null; },
    async 'logging/setLevel'() { return {}; },
    async 'completion/complete'() { return { completion: { values: [], total: 0, hasMore: false } }; },
    async 'ping'() { return {}; },
  };

  return async function handle(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return err(-32600, 'not a JSON-RPC 2.0 message', msg?.id ?? null);
    const { id, method, params } = msg;
    if (typeof method !== 'string') {
      return id === undefined ? null : err(-32600, 'missing method', id);
    }
    const handler = methods[method];
    if (!handler) {
      return id === undefined ? null : err(-32601, `method not found: ${method}`, id);
    }
    if (id === undefined && !method.startsWith('tools/')) {
      // Pure notification.
      await handler(params);
      return null;
    }
    const result = await handler(params);
    if (id === undefined) return null; // tools/call with no id is treated as a notification
    return { jsonrpc: '2.0', id, result };
  };
}