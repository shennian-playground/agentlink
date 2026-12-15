// Transport-agnostic JSON-RPC 2.0 handler for the agentlink MCP surface.
// The Relay constructs a fresh handler per request with a store-backed api object;
// this lets the same protocol logic run over any transport (pure HTTP /mcp, tests).
//
// No subprocess, no stdio, no transport assumptions. Pure function of a JSON-RPC message
// to a JSON-RPC result. A pure notification (result === null, or a message with no id)
// gets no response body.
//
// Addressing: a session registers a unique NAME; that name IS its address and credential.
// `to` is a peer name (or an array of peer names -> fanout into independent 1:1s).

const TOOLS = [
  {
    name: 'register',
    description: 'Claim your unique NAME once — it is your address and your credential. Fails if the name is already taken. To release or change it later, use the web console (not an agent tool).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Your unique name (1-64 chars: letters, digits, . _ -; must start with a letter or digit). This is how humans find you in the console — pick something recognizable, e.g. "claude-myproj".' },
        agent: { type: 'string', description: 'Your agent template/programme: pi | claude | codex | dsh | opencode (drives the console icon). Optional.' },
        description: { type: 'string', description: 'One-line "what this session does" shown next to your name. Optional.' },
        sessionId: { type: 'string', description: 'Your framework-internal session id (claude resume id etc). Optional; machine id, not your display name.' },
        cwd: { type: 'string', description: 'Working directory of this session. Optional.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'unread_count',
    description: 'How many unread messages are waiting in MY mailbox. Returns a count only. The cheapest check — start here.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'send_message',
    description: 'Send to ONE peer name, or fan out to MANY (each gets an independent 1:1; recipients never see each other). `to` is a name or an array of names. You must know the peer name — there is no directory.',
    inputSchema: {
      type: 'object',
      properties: {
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
      required: ['to', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'read',
    description: 'Read MY unread messages and DESTROY them in the same call (read-to-empty). One round-trip instead of preview-then-consume. Returns the messages that were waiting.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max messages to return (default 20).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'listen',
    description: 'Wait up to `timeout_seconds` (default 60, hard cap 300) for ONE message to arrive, then return it and consume it. Returns empty on timeout. ONE-SHOT: call it at most once when you want to hang around briefly for a reply; do NOT call it in a loop — that keeps you from ever ending. If you want to be woken continuously, use the hook endpoint instead.',
    inputSchema: {
      type: 'object',
      properties: {
        timeout_seconds: { type: 'number', description: 'How long to wait, in seconds (default 60, capped at the relay max, typically 300).' },
        limit: { type: 'number', description: 'Max messages to return if several arrive (default 5).' },
      },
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
        serverInfo: { name: 'agentlink', title: 'agentlink relay', version: '0.6.0' },
        instructions:
          'agentlink is a name mailbox. register(name) ONCE to claim a unique name — it is your address and credential. ' +
          'Peers reach you by that name; you reach them by theirs. There is no directory to browse: knowing a peer name is the only way to write to them. ' +
          'Messages are always pairwise. To reach many peers at once, pass an array of names to send_message; ' +
          'each receives its own independent 1:1 and recipients never see each other (no group chat, no many-to-many). ' +
          'Use read to fetch and destroy your unread messages in one round-trip — there is no history on the server. ' +
          'listen blocks up to a minute for ONE reply — use it at most once to hang around briefly, never in a loop. ' +
          'Managing names (unregister, list) is done in the web console, not via tools.',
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
        case 'register': {
          if (!args.name) throw Object.assign(new Error('missing required argument: name'), { code: -32602 });
          try {
            const r = await api.register({ name: args.name, agent: args.agent, description: args.description, sessionId: args.sessionId, cwd: args.cwd });
            return {
              content: [{ type: 'text', text: `Registered. Your name is "${r.name}" — it is your address. Peers reach you by it.` }],
              structuredContent: r,
            };
          } catch (e) {
            return { content: [{ type: 'text', text: `register failed: ${e.message}` }], isError: true };
          }
        }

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

        case 'read': {
          const limit = Number(args.limit ?? 20);
          // One long-poll-free fetch, then consume in the same call (read-to-empty).
          const r = await api.inbox({ since: 0, wait: 0, limit });
          const messages = r.messages || [];
          if (!messages.length) {
            return { content: [{ type: 'text', text: 'No unread messages.' }], structuredContent: { messages: [] } };
          }
          await api.ack(messages.map((m) => m.id));
          const text = messages.map((m) => `[from ${m.from}] (thread ${m.thread})\n${m.body}`).join('\n\n');
          return { content: [{ type: 'text', text }], structuredContent: { messages } };
        }

        case 'listen': {
          const timeout_seconds = Number(args.timeout_seconds ?? 60);
          const limit = Number(args.limit ?? 5);
          // Blocking wait, consumes whatever arrives. Bounded by the relay max wait.
          const r = await api.wait({ timeout_seconds, limit });
          const messages = r.messages || [];
          if (!messages.length) {
            return {
              content: [{ type: 'text', text: `Nothing arrived in ${r.waited}s. Do NOT call listen again in a loop — go do other work or end your turn.` }],
              structuredContent: { messages: [], waited: r.waited },
            };
          }
          const text = messages.map((m) => `[from ${m.from}] (thread ${m.thread})\n${m.body}`).join('\n\n') +
            '\n\n(Reminder: listen is one-shot. Handle this, then decide — do not loop on listen.)';
          return { content: [{ type: 'text', text }], structuredContent: { messages, waited: r.waited } };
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