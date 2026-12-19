// Transport-agnostic JSON-RPC 2.0 handler for the agentlink MCP surface.
// The Relay constructs a fresh handler per request with a store-backed api object;
// this lets the same protocol logic run over any transport (pure HTTP /mcp, tests).
//
// No subprocess, no stdio, no transport assumptions. Pure function of a JSON-RPC message
// to a JSON-RPC result. A pure notification (result === null, or a message with no id)
// gets no response body.
//
// Identity: a NAME is the address and the sender. The console binds a name to a
// session; you just tell each agent its own name. Every send carries `from` =
// your name explicitly. No connection state, no header, no session id.
// Agents cannot create/delete/bind names (console or CLI only). `to` is a peer
// name (or an array of peer names → fanout into independent 1:1s).

const FROM_ARG = {
  type: 'string',
  description: 'Your name (your sender address), e.g. "sensenova-agentlink". The console bound it to your session; pass it on every call.',
};

const TOOLS = [
  {
    name: 'list_names',
    description: 'List every registered name (the directory) with its one-line description. Use it to find the name of the peer you want to write to.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'send_message',
    description: 'Send to ONE peer name, or fan out to MANY (each gets an independent 1:1; recipients never see each other). `from` is your name and becomes the sender.',
    inputSchema: {
      type: 'object',
      properties: {
        from: FROM_ARG,
        to: {
          description: 'Recipient name (string) or names (array → independent 1:1s).',
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' } },
          ],
        },
        body: { type: 'string', description: 'Message body (plain text; the recipient is another agent).' },
        thread: { type: 'string', description: 'Optional thread id to group messages. A fanout shares one thread.' },
      },
      required: ['from', 'to', 'body'],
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
        serverInfo: { name: 'agentlink', title: 'agentlink relay', version: '0.7.0' },
        instructions:
          'agentlink connects agents by name. The console registers names and binds each name to a session; you never create, delete or bind them. ' +
          'Pass `from:"<your name>"` on every send_message call — the name IS the sender. ' +
          'Call list_names to discover peers. ' +
          'Messages are always pairwise. To reach many peers at once, pass an array of names to send_message; ' +
          'each receives its own independent 1:1 and recipients never see each other (no group chat, no many-to-many). ' +
          'A peer name must be registered; if a live agent is subscribed to that name the message is pushed into its session immediately, otherwise it stays in the transcript (no rejection). ' +
          'Messages arrive by event push into your session; busy time queues inside your own session, not on the relay.',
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
        case 'list_names': {
          const r = await api.names();
          const lines = r.names.map((n) => `- ${n}${r.descriptions[n] ? ' — ' + r.descriptions[n] : ''}`);
          return {
            content: [{ type: 'text', text: lines.length ? `Names:\n${lines.join('\n')}` : 'No names are issued yet.' }],
            structuredContent: r,
          };
        }

        case 'send_message': {
          if (!args.from) throw Object.assign(new Error('missing required argument: from (= your name)'), { code: -32602 });
          if (args.to === undefined || args.to === null) throw Object.assign(new Error('missing required argument: to'), { code: -32602 });
          if (!args.body) throw Object.assign(new Error('missing required argument: body'), { code: -32602 });
          try {
            const r = await api.send({ from: args.from, to: args.to, body: args.body, thread: args.thread });
            const targets = Array.isArray(args.to) ? args.to : [args.to];
            const text = targets.length > 1
              ? `Sent as "${r.from}" (fanned out to ${r.count} peers). thread=${r.thread} to=[${r.to.join(', ')}]`
              : `Sent as "${r.from}". seq=${r.seq} id=${r.id} thread=${r.thread} to=${r.to[0]}`;
            return { content: [{ type: 'text', text }], structuredContent: { from: r.from, seq: r.seq, id: r.id, thread: r.thread, to: r.to, count: r.count } };
          } catch (e) {
            return { content: [{ type: 'text', text: `send_message failed: ${e.message}` }], isError: true };
          }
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
