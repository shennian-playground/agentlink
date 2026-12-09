// mcp_test.go — MCP over /mcp 测试。逐条对照 JS test/mcp.test.js（1:1 兼容）。
package mcp

import (
	"encoding/json"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/shennian-playground/agentlink/go/internal/store"
)

// newAPI 建一个绑定 name 的 api（waitFor 用 store.Inbox 实现，consume 由参数控制）。
func newAPI(st *store.Store, name string) API {
	return API{
		St:      st,
		Name:    name,
		IsAdmin: false,
		WaitFor: func(n string, since int64, wait time.Duration, limit int, consume bool) ([]store.Message, int64) {
			msgs := st.Inbox(n, since, wait, limit)
			waited := int64(0)
			if consume && len(msgs) > 0 {
				ids := make([]string, 0, len(msgs))
				for _, m := range msgs {
					ids = append(ids, m.ID)
				}
				st.Ack(n, ids)
			}
			return msgs, waited
		},
	}
}

// rpc 发一个 JSON-RPC 请求，返回 result / error。
func rpc(t *testing.T, a API, method string, params any, withID bool) (map[string]any, map[string]any) {
	t.Helper()
	msg := map[string]any{"jsonrpc": "2.0", "method": method, "params": params}
	if withID {
		msg["id"] = 1
	}
	b, _ := json.Marshal(msg)
	resp, status := Handle(a, b)
	if status != 200 && status != 202 {
		t.Fatalf("rpc %s status=%d", method, status)
	}
	if resp == nil {
		return nil, nil
	}
	// 重新序列化以拿到 result/error 的 map 形态
	_ = resp
	out, _ := json.Marshal(resp)
	var m map[string]any
	_ = json.Unmarshal(out, &m)
	res, _ := m["result"].(map[string]any)
	errObj, _ := m["error"].(map[string]any)
	return res, errObj
}

// toolText 从 tools/call result 里抠 text。
func toolText(t *testing.T, res map[string]any) string {
	t.Helper()
	content, _ := res["content"].([]any)
	if len(content) == 0 {
		return ""
	}
	c0, _ := content[0].(map[string]any)
	s, _ := c0["text"].(string)
	return s
}

func toolCall(t *testing.T, a API, name string, args map[string]any) (string, map[string]any) {
	t.Helper()
	res, errObj := rpc(t, a, "tools/call", map[string]any{"name": name, "arguments": args}, true)
	if errObj != nil {
		t.Fatalf("tool %s error: %v", name, errObj)
	}
	return toolText(t, res), res
}

func TestInitialize(t *testing.T) {
	a := newAPI(store.New(), "x")
	res, _ := rpc(t, a, "initialize", map[string]any{}, true)
	si, _ := res["serverInfo"].(map[string]any)
	if si["name"] != "agentlink" {
		t.Fatalf("serverInfo.name: %v", si)
	}
}

func TestToolsList(t *testing.T) {
	a := newAPI(store.New(), "x")
	res, _ := rpc(t, a, "tools/list", map[string]any{}, true)
	tools, _ := res["tools"].([]any)
	var names []string
	for _, e := range tools {
		if m, ok := e.(map[string]any); ok {
			if n, ok := m["name"].(string); ok {
				names = append(names, n)
			}
		}
	}
	sortStrings(names)
	want := []string{"listen", "read", "register", "send_message", "unread_count"}
	if len(names) != 5 {
		t.Fatalf("tools count: %v", names)
	}
	for i, w := range want {
		if names[i] != w {
			t.Fatalf("tools: got %v want %v", names, want)
		}
	}
}

func TestFullFlowRegisterSendRead(t *testing.T) {
	st := store.New()
	alice := newAPI(st, "alice")
	// alice 注册
	txt, _ := toolCall(t, alice, "register", map[string]any{"name": "alice"})
	if !match(txt, `alice`) {
		t.Fatalf("register: %s", txt)
	}
	// bob 注册（alice 给 bob 发信）
	bob := newAPI(st, "bob")
	toolCall(t, bob, "register", map[string]any{"name": "bob"})
	// alice 发信给 bob
	txt, _ = toolCall(t, alice, "send_message", map[string]any{"to": "bob", "body": "mcp hi"})
	if !match(txt, `bob|sent|ok`) {
		t.Fatalf("send: %s", txt)
	}
	// bob unread_count = 1
	txt, _ = toolCall(t, bob, "unread_count", map[string]any{})
	if !match(txt, `1`) {
		t.Fatalf("unread: %s", txt)
	}
	// bob read -> 看到 mcp hi，且 read-to-empty
	txt, _ = toolCall(t, bob, "read", map[string]any{})
	if !match(txt, `mcp hi`) {
		t.Fatalf("read: %s", txt)
	}
	txt, _ = toolCall(t, bob, "unread_count", map[string]any{})
	if !match(txt, `0`) {
		t.Fatalf("unread after read: %s", txt)
	}
}

func TestListenEmpty(t *testing.T) {
	st := store.New()
	a := newAPI(st, "lonely")
	toolCall(t, a, "register", map[string]any{"name": "lonely"})
	// listen 无信（wait 1s，别挂死）
	res, errObj := rpc(t, a, "tools/call", map[string]any{"name": "listen", "arguments": map[string]any{"timeout_seconds": 1}}, true)
	if errObj != nil {
		t.Fatalf("listen error: %v", errObj)
	}
	txt := toolText(t, res)
	if !match(txt, `Nothing arrived|one-shot`) {
		t.Fatalf("listen empty: %s", txt)
	}
}

func TestBlindSendUnregistered(t *testing.T) {
	st := store.New()
	alice := newAPI(st, "alice")
	toolCall(t, alice, "register", map[string]any{"name": "alice"})
	// 给未注册的 bob 盲投（email 式，不报错）
	txt, _ := toolCall(t, alice, "send_message", map[string]any{"to": "bob", "body": "blind"})
	if !match(txt, `Sent`) {
		t.Fatalf("blind send: %s", txt)
	}
	// alice read 自己信箱 -> 空
	txt, _ = toolCall(t, alice, "read", map[string]any{})
	if !match(txt, `No unread|empty`) {
		t.Fatalf("alice read empty: %s", txt)
	}
	// bob 来了之后 read -> 收到 blind
	bob := newAPI(st, "bob")
	toolCall(t, bob, "register", map[string]any{"name": "bob"})
	txt, _ = toolCall(t, bob, "read", map[string]any{})
	if !match(txt, `blind`) {
		t.Fatalf("bob read blind: %s", txt)
	}
}

func match(s, pattern string) bool {
	re := regexp.MustCompile(`(?i)` + pattern)
	return re.MatchString(s)
}

func sortStrings(s []string) {
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j] < s[j-1]; j-- {
			s[j], s[j-1] = s[j-1], s[j]
		}
	}
}

var _ = strings.TrimSpace