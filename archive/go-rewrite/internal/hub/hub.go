// Package hub — agentlink relay 的 HTTP 层。端点 1:1 对齐现有 JS relay（src/server.js），
// 是硬约束：现有 MCP 客户端、Pi daemon、JS 测试全靠它。
//
// 关键语义（照抄 JS）：
//   - waitFor：长轮询；consume=true 时取走即销毁（hook/listen 用），false 只看不销毁（inbox 用）。
//   - /api/inbox 不消费（要单独 ack）；/hook/next、/hook/claude/stop 消费。
//   - Go 用 broadcast channel 长轮询（比 JS 的 sleep(200) 轮询高效），行为等价。
package hub

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	mcpapi "github.com/shennian-playground/agentlink/go/internal/mcp"
	"github.com/shennian-playground/agentlink/go/internal/store"
)

const maxWait = 300 // 长轮询 wait 上限（秒），照抄 JS

// Options relay 配置。
type Options struct {
	AdminToken string
	RelayToken string
	Logger     interface{ Printf(string, ...any) }
}

// Hub relay HTTP 服务。
type Hub struct {
	store *store.Store
	opts  Options
	start time.Time
}

func New(st *store.Store, opts Options) *Hub {
	return &Hub{store: st, opts: opts, start: time.Now()}
}

// --- JSON helpers ---

func writeJSON(w http.ResponseWriter, code int, body any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"error": msg})
}

func readBody(r *http.Request) map[string]any {
	var m map[string]any
	_ = json.NewDecoder(r.Body).Decode(&m)
	if m == nil {
		m = map[string]any{}
	}
	return m
}

func str(m map[string]any, key string) string {
	if v, ok := m[key]; ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}

func credential(r *http.Request) string {
	h := r.Header.Get("authorization")
	if h == "" {
		return ""
	}
	parts := strings.SplitN(h, " ", 2)
	if len(parts) == 2 && strings.EqualFold(parts[0], "bearer") {
		return strings.TrimSpace(parts[1])
	}
	return ""
}

func (h *Hub) isAdmin(cred string) bool {
	return h.opts.AdminToken != "" && cred == h.opts.AdminToken
}

// waitFor 长轮询：等 name 的新信（seq>since），最多 wait 秒。consume=true 取走即销毁。
// 返回 (messages, waited 秒)。照抄 JS waitFor 语义，但用 broadcast 而非 sleep 轮询。
func (h *Hub) waitFor(name string, since int64, wait time.Duration, limit int, consume bool) ([]store.Message, int64) {
	started := time.Now()
	if wait > maxWait*time.Second {
		wait = maxWait * time.Second
	}
	msgs := h.store.Inbox(name, since, wait, limit)
	waited := int64(time.Since(started).Seconds())
	if consume && len(msgs) > 0 {
		ids := make([]string, 0, len(msgs))
		for _, m := range msgs {
			ids = append(ids, m.ID)
		}
		h.store.Ack(name, ids)
	}
	return msgs, waited
}

// Handler 返回 relay 根 handler。
func (h *Hub) Handler() http.Handler {
	return http.HandlerFunc(h.serve)
}

func (h *Hub) serve(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path

	if r.Method == http.MethodGet && path == "/health" {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "uptime": int64(time.Since(h.start).Seconds())})
		return
	}

	// 多设备强制鉴权：设了 RelayToken 则所有 /api/* + /hook/* + /federation/* 都要 x-relay-token。
	// 不设 = 单机兜底开放（AGENTLINK_ALLOW_NO_AUTH 语义）。/health、/mcp、静态不受此门限制。
	if h.opts.RelayToken != "" && (strings.HasPrefix(path, "/api/") || strings.HasPrefix(path, "/hook/") || strings.HasPrefix(path, "/federation/")) {
		if r.Header.Get("x-relay-token") != h.opts.RelayToken {
			writeError(w, http.StatusUnauthorized, "missing or wrong x-relay-token")
			return
		}
	}

	cred := credential(r)
	isAdmin := h.isAdmin(cred)
	name := cred
	if isAdmin {
		name = ""
	}
	openPath := path == "/api/register" || path == "/api/lookup" || path == "/mcp"
	if (strings.HasPrefix(path, "/api/") || strings.HasPrefix(path, "/hook/")) && name == "" && !isAdmin && !openPath {
		writeError(w, http.StatusUnauthorized, "missing credential (register first; Authorization: Bearer <name>)")
		return
	}

	switch {
	case r.Method == http.MethodPost && path == "/api/register":
		h.handleRegister(w, r)
	case r.Method == http.MethodGet && path == "/api/lookup":
		h.handleLookup(w, r)
	case r.Method == http.MethodPost && path == "/api/unregister":
		h.store.Unregister(name)
		writeJSON(w, http.StatusOK, map[string]any{"unregistered": true})
	case r.Method == http.MethodGet && path == "/api/names":
		writeJSON(w, http.StatusOK, map[string]any{"names": h.store.Names()})
	case r.Method == http.MethodPost && path == "/api/send":
		h.handleSend(w, r, name, isAdmin)
	case r.Method == http.MethodGet && path == "/api/unread":
		if isAdmin {
			writeError(w, http.StatusForbidden, "admin has no mailbox; use /api/all")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"unread": h.store.UnreadCount(name)})
	case r.Method == http.MethodGet && path == "/api/inbox":
		if isAdmin {
			writeError(w, http.StatusForbidden, "admin has no mailbox; use /api/all")
			return
		}
		h.handleInbox(w, r, name)
	case r.Method == http.MethodGet && path == "/api/all":
		if !isAdmin {
			writeError(w, http.StatusForbidden, "admin only")
			return
		}
		limit := atoi64(r.URL.Query().Get("limit"))
		writeJSON(w, http.StatusOK, map[string]any{"messages": h.store.All(int(limit))})
	case r.Method == http.MethodGet && path == "/api/message":
		h.handleMessage(w, r, name, isAdmin)
	case r.Method == http.MethodGet && path == "/api/thread":
		h.handleThread(w, r, name, isAdmin)
	case r.Method == http.MethodPost && path == "/api/ack":
		h.handleAck(w, r, name)
	case r.Method == http.MethodPost && path == "/hook/next":
		h.handleHookNext(w, r, name)
	case r.Method == http.MethodPost && path == "/hook/claude/stop":
		h.handleClaudeStop(w, r, name)
	case path == "/mcp":
		h.handleMCP(w, r, name, isAdmin)
	default:
		writeError(w, http.StatusNotFound, "not found")
	}
}

func (h *Hub) handleRegister(w http.ResponseWriter, r *http.Request) {
	nm := str(readBody(r), "name")
	if err := h.store.Register(nm); err != nil {
		writeError(w, http.StatusConflict, "invalid or taken name (use 1-64 chars: letters, digits, . _ -; must start with a letter or digit)")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"name": nm, "registered": true})
}

func (h *Hub) handleLookup(w http.ResponseWriter, r *http.Request) {
	nm := r.URL.Query().Get("name")
	writeJSON(w, http.StatusOK, map[string]any{"name": nm, "registered": h.store.Lookup(nm)})
}

func (h *Hub) handleSend(w http.ResponseWriter, r *http.Request, name string, isAdmin bool) {
	body := readBody(r)
	toRaw, ok := body["to"]
	if !ok || toRaw == nil {
		writeError(w, http.StatusBadRequest, `missing "to" (a peer name or an array)`)
		return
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
	default:
		writeError(w, http.StatusBadRequest, `missing "to" (a peer name or an array)`)
		return
	}
	if len(targets) == 0 {
		writeError(w, http.StatusBadRequest, `missing "to" (a peer name or an array)`)
		return
	}
	text := str(body, "body")
	if text == "" {
		writeError(w, http.StatusBadRequest, `missing "body"`)
		return
	}
	from := name
	if isAdmin {
		from = "admin"
		if f := str(body, "from"); f != "" {
			from = f
		}
	}
	msgs := h.store.Send(from, targets, text, str(body, "thread"))
	toOut := make([]string, 0, len(msgs))
	for _, m := range msgs {
		toOut = append(toOut, m.To)
	}
	writeJSON(w, http.StatusOK, map[string]any{"thread": msgs[0].Thread, "to": toOut, "count": len(msgs)})
}

func (h *Hub) handleInbox(w http.ResponseWriter, r *http.Request, name string) {
	q := r.URL.Query()
	since := atoi64(q.Get("since"))
	wait := time.Duration(atoi64(q.Get("wait"))) * time.Second
	limit := atoi64(q.Get("limit"))
	msgs, _ := h.waitFor(name, since, wait, int(limit), false) // inbox 不消费
	if msgs == nil {
		msgs = []store.Message{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"messages": msgs})
}

func (h *Hub) handleMessage(w http.ResponseWriter, r *http.Request, name string, isAdmin bool) {
	m := h.store.Message(r.URL.Query().Get("id"))
	if m == nil || (!isAdmin && m.To != name) {
		writeError(w, http.StatusNotFound, "message not found or already reclaimed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"message": m})
}

func (h *Hub) handleThread(w http.ResponseWriter, r *http.Request, name string, isAdmin bool) {
	id := r.URL.Query().Get("id")
	all := h.store.Thread(id)
	out := make([]store.Message, 0, len(all))
	for _, m := range all {
		if isAdmin || m.To == name {
			out = append(out, m)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"thread": out})
}

func (h *Hub) handleAck(w http.ResponseWriter, r *http.Request, name string) {
	body := readBody(r)
	var ids []string
	if v, ok := body["ids"].([]any); ok {
		for _, e := range v {
			if s, ok := e.(string); ok {
				ids = append(ids, s)
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"acked": h.store.Ack(name, ids)})
}

func (h *Hub) handleHookNext(w http.ResponseWriter, r *http.Request, name string) {
	body := readBody(r)
	wait := f64(body["wait"], 60)
	since := f64(body["since"], 0)
	limit := f64(body["limit"], 1)
	if limit > 50 {
		limit = 50
	}
	msgs, waited := h.waitFor(name, int64(since), time.Duration(int64(wait))*time.Second, int(limit), true) // hook 消费
	if len(msgs) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"continue": false, "waited": waited})
		return
	}
	// message = 渲染文本（向后兼容）；messages = 结构化邮包
	var sb strings.Builder
	for i, m := range msgs {
		if i > 0 {
			sb.WriteString("\n")
		}
		sb.WriteString("[from ")
		sb.WriteString(m.From)
		sb.WriteString("] ")
		sb.WriteString(m.Body)
	}
	out := make([]map[string]any, 0, len(msgs))
	for _, m := range msgs {
		out = append(out, map[string]any{"id": m.ID, "from": m.From, "to": m.To, "thread": m.Thread, "body": m.Body, "ts": m.TS})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"continue": true, "waited": waited, "thread": msgs[0].Thread,
		"message": sb.String(), "messages": out,
	})
}

func (h *Hub) handleClaudeStop(w http.ResponseWriter, r *http.Request, name string) {
	msgs, _ := h.waitFor(name, 0, 60*time.Second, 5, true) // 消费
	if len(msgs) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{})
		return
	}
	var sb strings.Builder
	sb.WriteString("You have new agentlink message(s). Address them, then you may stop.\n")
	for i, m := range msgs {
		if i > 0 {
			sb.WriteString("\n")
		}
		sb.WriteString("[from ")
		sb.WriteString(m.From)
		sb.WriteString("] ")
		sb.WriteString(m.Body)
	}
	writeJSON(w, http.StatusOK, map[string]any{"decision": "block", "reason": sb.String()})
}

func (h *Hub) handleMCP(w http.ResponseWriter, r *http.Request, name string, isAdmin bool) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "POST only")
		return
	}
	body, err := io.ReadAll(r.Body)
	if err != nil {
		writeError(w, http.StatusBadRequest, "bad body")
		return
	}
	a := mcpapi.API{St: h.store, Name: name, IsAdmin: isAdmin, WaitFor: h.waitFor}
	resp, status := mcpapi.Handle(a, body)
	if resp == nil {
		w.WriteHeader(http.StatusAccepted) // 通知：无响应体
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0"}`))
		return
	}
	writeJSON(w, status, resp)
}

func atoi64(s string) int64 {
	n, _ := strconv.ParseInt(s, 10, 64)
	return n
}

func f64(v any, def float64) float64 {
	if f, ok := v.(float64); ok {
		return f
	}
	return def
}