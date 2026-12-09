// Package mcp — agentlink 的 MCP over HTTP POST /mcp（进程内，1:1 对齐 src/mcp-protocol.js）。
//
// 工具：register / unread_count / send_message / read（读+销毁）/ listen（一次性阻塞）。
// JSON-RPC 2.0：initialize / tools/list / tools/call / notifications / ping 等。
package mcp

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/shennian-playground/agentlink/go/internal/store"
)

const serverVersion = "0.6.0"

// API 一个调用者的后端操作（绑定 name / isAdmin），照抄 JS api 对象。
type API struct {
	St      *store.Store
	Name    string
	IsAdmin bool
	WaitFor func(name string, since int64, wait time.Duration, limit int, consume bool) ([]store.Message, int64)
}

// Result MCP 工具返回（content + structuredContent）。
type Result struct {
	Content           []map[string]any `json:"content"`
	StructuredContent map[string]any   `json:"structuredContent,omitempty"`
}

func textResult(text string, structured map[string]any) Result {
	return Result{
		Content:           []map[string]any{{"type": "text", "text": text}},
		StructuredContent: structured,
	}
}

// TOOLS 工具 schema（照抄 JS）。
func TOOLS() []map[string]any {
	return []map[string]any{
		{
			"name": "register",
			"description": "Claim your unique NAME once — it is your address and your credential. " +
				"Fails if the name is already taken. To release or change it later, use the web console (not an agent tool).",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"name": map[string]any{"type": "string", "description": "Your unique name (1-64 chars: letters, digits, . _ -; must start with a letter or digit)."},
				},
				"required":             []string{"name"},
				"additionalProperties": false,
			},
		},
		{
			"name":        "unread_count",
			"description": "How many unread messages are waiting in MY mailbox. Returns a count only. The cheapest check — start here.",
			"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}, "additionalProperties": false},
		},
		{
			"name": "send_message",
			"description": "Send to ONE peer name, or fan out to MANY (each gets an independent 1:1; recipients never see each other). " +
				"`to` is a name or an array of names. You must know the peer name — there is no directory.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"to": map[string]any{
						"description": "Recipient name (string) or names (array → independent 1:1s).",
						"oneOf":       []any{map[string]any{"type": "string"}, map[string]any{"type": "array", "items": map[string]any{"type": "string"}}},
					},
					"body":   map[string]any{"type": "string", "description": "Message body (plain text; the recipient is another agent)."},
					"thread": map[string]any{"type": "string", "description": "Optional thread id to group messages. A fanout shares one thread."},
				},
				"required":             []string{"to", "body"},
				"additionalProperties": false,
			},
		},
		{
			"name":        "read",
			"description": "Read MY unread messages and DESTROY them in the same call (read-to-empty). One round-trip instead of preview-then-consume. Returns the messages that were waiting.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"limit": map[string]any{"type": "number", "description": "Max messages to return (default 20)."},
				},
				"additionalProperties": false,
			},
		},
		{
			"name": "listen",
			"description": "Wait up to `timeout_seconds` (default 60, hard cap 300) for ONE message to arrive, then return it and consume it. " +
				"Returns empty on timeout. ONE-SHOT: call it at most once when you want to hang around briefly for a reply; " +
				"do NOT call it in a loop — that keeps you from ever ending. If you want to be woken continuously, use the hook endpoint instead.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"timeout_seconds": map[string]any{"type": "number", "description": "How long to wait, in seconds (default 60, capped at the relay max, typically 300)."},
					"limit":           map[string]any{"type": "number", "description": "Max messages to return if several arrive (default 5)."},
				},
				"additionalProperties": false,
			},
		},
	}
}

// rpcErr JSON-RPC error 对象。
func rpcErr(id any, code int, msg string) map[string]any {
	return map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": msg}}
}

func rpcOK(id any, result any) map[string]any {
	return map[string]any{"jsonrpc": "2.0", "id": id, "result": result}
}

type rpcReq struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

// hasID 报告请求是否带 id（无 id = 通知）。
func hasID(raw json.RawMessage) bool {
	return len(raw) > 0 && string(raw) != "null"
}

func idVal(raw json.RawMessage) any {
	var v any
	_ = json.Unmarshal(raw, &v)
	return v
}

// Handle 处理一个 JSON-RPC 消息，返回响应（通知返回 nil → HTTP 202）。
func Handle(a API, body []byte) (resp map[string]any, status int) {
	var msg rpcReq
	if err := json.Unmarshal(body, &msg); err != nil || msg.JSONRPC != "2.0" {
		return rpcErr(nil, -32600, "not a JSON-RPC 2.0 message"), 200
	}
	id := idVal(msg.ID)
	has := hasID(msg.ID)

	switch msg.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(msg.Params, &p)
		pv := p.ProtocolVersion
		if pv == "" {
			pv = "2025-06-18"
		}
		return rpcOK(id, map[string]any{
			"protocolVersion": pv,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo":      map[string]any{"name": "agentlink", "title": "agentlink relay", "version": serverVersion},
			"instructions":    instructions(),
		}), 200

	case "notifications/initialized", "initialized":
		return nil, 202
	case "notifications/cancelled":
		return nil, 202
	case "logging/setLevel":
		return wrap(id, has, map[string]any{}), 200
	case "completion/complete":
		return wrap(id, has, map[string]any{"completion": map[string]any{"values": []string{}, "total": 0, "hasMore": false}}), 200
	case "ping":
		return wrap(id, has, map[string]any{}), 200
	case "tools/list":
		return wrap(id, has, map[string]any{"tools": TOOLS()}), 200
	case "tools/call":
		result, rerr := callTool(a, msg.Params)
		if rerr != nil {
			if has {
				return rpcErr(id, -32602, rerr.Error()), 200
			}
			return nil, 202
		}
		return wrap(id, has, result), 200
	default:
		if !has {
			return nil, 202
		}
		return rpcErr(id, -32601, fmt.Sprintf("method not found: %s", msg.Method)), 200
	}
}

func wrap(id any, has bool, result any) map[string]any {
	if !has {
		return nil
	}
	return rpcOK(id, result)
}

func instructions() string {
	return "agentlink is a name mailbox. register(name) ONCE to claim a unique name — it is your address and credential. " +
		"Peers reach you by that name; you reach them by theirs. There is no directory to browse: knowing a peer name is the only way to write to them. " +
		"Messages are always pairwise. To reach many peers at once, pass an array of names to send_message; " +
		"each receives its own independent 1:1 and recipients never see each other (no group chat, no many-to-many). " +
		"Use read to fetch and destroy your unread messages in one round-trip — there is no history on the server. " +
		"listen blocks up to a minute for ONE reply — use it at most once to hang around briefly, never in a loop. " +
		"Managing names (unregister, list) is done in the web console, not via tools."
}

func callTool(a API, params json.RawMessage) (Result, error) {
	var p struct {
		Name string          `json:"name"`
		Args json.RawMessage `json:"arguments"`
	}
	if err := json.Unmarshal(params, &p); err != nil {
		return Result{}, fmt.Errorf("bad params")
	}
	var args map[string]any
	_ = json.Unmarshal(p.Args, &args)
	if args == nil {
		args = map[string]any{}
	}

	switch p.Name {
	case "register":
		want, _ := args["name"].(string)
		want = strings.TrimSpace(want)
		if err := a.St.Register(want); err != nil {
			return Result{}, fmt.Errorf("name taken or invalid: %s", want)
		}
		return textResult(fmt.Sprintf("Registered %s. This name is now your address and credential.", want),
			map[string]any{"name": want, "registered": true}), nil

	case "unread_count":
		n := 0
		if a.IsAdmin {
			n = len(a.St.All(0))
		} else {
			n = a.St.UnreadCount(a.Name)
		}
		return textResult(fmt.Sprintf("%d unread", n), map[string]any{"unread": n}), nil

	case "send_message":
		toRaw, ok := args["to"]
		if !ok || toRaw == nil {
			return Result{}, fmt.Errorf(`missing required argument: to`)
		}
		body, _ := args["body"].(string)
		if body == "" {
			return Result{}, fmt.Errorf(`missing required argument: body`)
		}
		var targets []string
		switch v := toRaw.(type) {
		case string:
			targets = []string{v}
		case []any:
			for _, e := range v {
				if s, ok := e.(string); ok {
					targets = append(targets, s)
				}
			}
		}
		thread, _ := args["thread"].(string)
		if len(targets) == 0 {
			return Result{}, fmt.Errorf(`missing "to"`)
		}
		msgs := a.St.Send(a.Name, targets, body, thread)
		first := msgs[0]
		toOut := make([]string, 0, len(msgs))
		for _, m := range msgs {
			toOut = append(toOut, m.To)
		}
		structured := map[string]any{"seq": first.Seq, "id": first.ID, "thread": first.Thread, "to": toOut, "count": len(msgs)}
		var text string
		if len(targets) > 1 {
			text = fmt.Sprintf("Sent (fanned out to %d peers). thread=%s to=[%s]", len(msgs), first.Thread, strings.Join(toOut, ", "))
		} else {
			text = fmt.Sprintf("Sent. seq=%d id=%s thread=%s to=%s", first.Seq, first.ID, first.Thread, toOut[0])
		}
		return textResult(text, structured), nil

	case "read":
		limit := num(args["limit"], 20)
		msgs, _ := a.WaitFor(a.Name, 0, 0, int(limit), false) // 先取（不消费）
		if len(msgs) == 0 {
			return textResult("No unread messages.", map[string]any{"messages": []any{}}), nil
		}
		ids := make([]string, 0, len(msgs))
		for _, m := range msgs {
			ids = append(ids, m.ID)
		}
		a.St.Ack(a.Name, ids) // read-to-empty（销毁）
		var sb strings.Builder
		for i, m := range msgs {
			if i > 0 {
				sb.WriteString("\n\n")
			}
			fmt.Fprintf(&sb, "[from %s] (thread %s)\n%s", m.From, m.Thread, m.Body)
		}
		return textResult(sb.String(), map[string]any{"messages": msgsToAny(msgs)}), nil

	case "listen":
		timeout := num(args["timeout_seconds"], 60)
		limit := num(args["limit"], 5)
		msgs, waited := a.WaitFor(a.Name, 0, time.Duration(int64(timeout))*time.Second, int(limit), true) // 消费
		if len(msgs) == 0 {
			return textResult(
				fmt.Sprintf("Nothing arrived in %ds. Do NOT call listen again in a loop — go do other work or end your turn.", waited),
				map[string]any{"messages": []any{}, "waited": waited}), nil
		}
		var sb strings.Builder
		for i, m := range msgs {
			if i > 0 {
				sb.WriteString("\n\n")
			}
			fmt.Fprintf(&sb, "[from %s] (thread %s)\n%s", m.From, m.Thread, m.Body)
		}
		sb.WriteString("\n\n(Reminder: listen is one-shot. Handle this, then decide — do not loop on listen.)")
		return textResult(sb.String(), map[string]any{"messages": msgsToAny(msgs), "waited": waited}), nil

	default:
		return Result{}, fmt.Errorf("unknown tool: %s", p.Name)
	}
}

func num(v any, def float64) float64 {
	if f, ok := v.(float64); ok {
		return f
	}
	return def
}

func msgsToAny(msgs []store.Message) []any {
	out := make([]any, 0, len(msgs))
	for _, m := range msgs {
		out = append(out, map[string]any{"id": m.ID, "from": m.From, "to": m.To, "thread": m.Thread, "body": m.Body, "ts": m.TS})
	}
	return out
}