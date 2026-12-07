// MCP protocol handler. Transport-agnostic: it receives one JSON-RPC message
// and returns the result object. The HTTP transport is the only supported
// transport (see src/server.js POST /mcp); no stdio, no subprocess.
import { formatMessage } from './client.js';

const PROTOCOL_FALLBACK = '2025-06-18';

export const TOOLS = [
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
    name: 'board',
    description: 'Your board: unread messages (sender, time, thread, body). Opening the board does NOT consume; call read_message to consume one.',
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
    description: 'Read one message by id and mark it read for you. The server reclaims it once its recipient has read it.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Message id, e.g. msg_xxx.' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'listen',
    description: 'Block until an unread message arrives for you, then return it and consume it. Times out quietly (that is normal — just call it again). For long-lived agents; use unread_count + read_message if you never want to block.',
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

/**
 * `api` is the mailbox side-effect surface. Only the process that owns the
 * store implements it directly; a remote CLI does the same things over HTTP.
 *
 * @param {{whoami:()=>any, agents:()=>any, send:(o)=>Promise<any>,
 *          unread:()=>any, inbox:(o)=>any, message:(id)=>any,
 *          thread:(id)=>any, ack:(ids)=>any, wait:(o)=>any}} api
 */
export function createHandler(api, { logger = () => {} } = {}) {
  async function callTool(name, args = {}) {
    switch (name) {
      case 'whoami':
        return textResult(JSON.stringify(api.whoami(), null, 2));
      case 'list_agents':
        return textResult((api.agents().agents || []).map((a) => `${a.name}\tlastSeen=${a.lastSeen ?? 'never'}`).join('\n') || 'no agents');
      case 'unread_count':
        return textResult(String(api.unread().unread));
      case 'send_message': {
        const msg = await api.send({ to: args.to, body: args.body, thread: args.thread });
        return textResult(`sent #${msg.seq} id=${msg.id} thread=${msg.thread} to=${msg.to}`);
      }
      case 'board': {
        const { messages } = api.inbox({ since: Number(args.since ?? 0), wait: 0, limit: Number(args.limit ?? 20) });
        return textResult(renderList(messages));
      }
      case 'listen': {
        const res = await api.wait({ timeout_seconds: Number(args.timeout_seconds ?? 50), limit: Number(args.limit ?? 10) });
        if (!res.messages || res.messages.length === 0) {
          return textResult(`(no new messages within ${res.waited}s)`);
        }
        return textResult(renderList(res.messages));
      }
      case 'read_message': {
        const msg = api.message(args.id);
        api.ack([msg.id]);
        return textResult(formatMessage(msg));
      }
      case 'get_thread': {
        const { messages } = api.thread(args.id);
        return textResult(messages.map(formatMessage).join('\n\n---\n\n') || 'empty thread');
      }
      default:
        throw new Error('unknown tool: ' + name);
    }
  }

  return async function handle(msg) {
    const { method, params } = msg;
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: params?.protocolVersion || PROTOCOL_FALLBACK,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'agentlink', version: '0.3.0' },
        };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: TOOLS };
      case 'tools/call': {
        try {
          return await callTool(params?.name, params?.arguments || {});
        } catch (err) {
          logger('[mcp] tool error:', err?.message || err);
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
  };
}