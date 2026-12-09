// hub_test.go — relay HTTP 端点测试。逐条对照 JS test/server.test.js 的断言（1:1 兼容硬约束）。
package hub

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sort"
	"testing"

	"github.com/shennian-playground/agentlink/go/internal/store"
)

func newTestServer(t *testing.T, admin string) *httptest.Server {
	t.Helper()
	st := store.New()
	h := New(st, Options{AdminToken: admin})
	return httptest.NewServer(h.Handler())
}

func post(t *testing.T, srv *httptest.Server, path string, body any, cred string) (int, map[string]any) {
	t.Helper()
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", srv.URL+path, bytes.NewReader(b))
	req.Header.Set("content-type", "application/json")
	if cred != "" {
		req.Header.Set("authorization", "Bearer "+cred)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("post %s: %v", path, err)
	}
	defer resp.Body.Close()
	var m map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&m)
	if m == nil {
		m = map[string]any{}
	}
	return resp.StatusCode, m
}

func get(t *testing.T, srv *httptest.Server, path string, cred string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest("GET", srv.URL+path, nil)
	if cred != "" {
		req.Header.Set("authorization", "Bearer "+cred)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("get %s: %v", path, err)
	}
	defer resp.Body.Close()
	var m map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&m)
	if m == nil {
		m = map[string]any{}
	}
	return resp.StatusCode, m
}

func TestRegisterLookupNames(t *testing.T) {
	srv := newTestServer(t, "")
	defer srv.Close()

	// 注册 -> 200 {name, registered:true}
	code, j := post(t, srv, "/api/register", map[string]any{"name": "pi-a"}, "")
	if code != 200 || j["registered"] != true {
		t.Fatalf("register: code=%d j=%v", code, j)
	}
	// 重复注册 -> 409
	code, _ = post(t, srv, "/api/register", map[string]any{"name": "pi-a"}, "")
	if code != 409 {
		t.Fatalf("dup register: code=%d", code)
	}
	// 非法名 -> 409（含冒号；NAME_RE 不允许）
	code, j = post(t, srv, "/api/register", map[string]any{"name": "bad:name"}, "")
	if code != 409 {
		t.Fatalf("invalid name: code=%d", code)
	}
	if s, _ := j["error"].(string); !contains(s, "invalid") && !contains(s, "taken") {
		t.Fatalf("invalid name error msg: %v", j["error"])
	}
	// lookup GET -> {name, registered}
	_, j = get(t, srv, "/api/lookup?name=pi-a", "")
	if j["registered"] != true {
		t.Fatalf("lookup hit: %v", j)
	}
	_, j = get(t, srv, "/api/lookup?name=pi-b", "")
	if j["registered"] != false {
		t.Fatalf("lookup miss: %v", j)
	}
	// names 只列已注册（/api/names 需凭证，照 JS get('/api/names','pi-a')）
	post(t, srv, "/api/register", map[string]any{"name": "pi-b"}, "")
	_, j = get(t, srv, "/api/names", "pi-a")
	names := toStrings(j["names"])
	sort.Strings(names)
	if len(names) != 2 || names[0] != "pi-a" || names[1] != "pi-b" {
		t.Fatalf("names: %v", names)
	}
}

func TestAuthRequired(t *testing.T) {
	srv := newTestServer(t, "")
	defer srv.Close()
	// 缺凭证 -> 401
	code, _ := get(t, srv, "/api/inbox", "")
	if code != 401 {
		t.Fatalf("no-cred inbox: code=%d", code)
	}
	code, _ = post(t, srv, "/hook/next", map[string]any{"wait": 0}, "")
	if code != 401 {
		t.Fatalf("no-cred hook/next: code=%d", code)
	}
}

func TestSendUnread(t *testing.T) {
	srv := newTestServer(t, "")
	defer srv.Close()
	post(t, srv, "/api/register", map[string]any{"name": "pi-a"}, "")
	post(t, srv, "/api/register", map[string]any{"name": "pi-b"}, "")
	// 一对一发送 -> 未读计数
	code, _ := post(t, srv, "/api/send", map[string]any{"to": "pi-b", "body": "hello"}, "pi-a")
	if code != 200 {
		t.Fatalf("send: code=%d", code)
	}
	_, j := get(t, srv, "/api/unread", "pi-b")
	if j["unread"].(float64) != 1 {
		t.Fatalf("unread: %v", j)
	}
	// 扇出 -> 每人 unread=1
	post(t, srv, "/api/register", map[string]any{"name": "c1"}, "")
	post(t, srv, "/api/register", map[string]any{"name": "c2"}, "")
	post(t, srv, "/api/send", map[string]any{"to": []string{"c1", "c2"}, "body": "fan"}, "pi-a")
	for _, n := range []string{"c1", "c2"} {
		_, j = get(t, srv, "/api/unread", n)
		if j["unread"].(float64) != 1 {
			t.Fatalf("fanout unread %s: %v", n, j)
		}
	}
}

func TestInboxAckReadToEmpty(t *testing.T) {
	srv := newTestServer(t, "")
	defer srv.Close()
	post(t, srv, "/api/register", map[string]any{"name": "c3"}, "")
	post(t, srv, "/api/send", map[string]any{"to": "c3", "body": "consume-me"}, "pi-a")
	// inbox -> {messages}
	_, j := get(t, srv, "/api/inbox", "c3")
	msgs := j["messages"].([]any)
	if len(msgs) != 1 {
		t.Fatalf("inbox len: %v", j)
	}
	first := msgs[0].(map[string]any)
	id := first["id"].(string)
	// ack -> read-to-empty
	code, j := post(t, srv, "/api/ack", map[string]any{"ids": []string{id}}, "c3")
	if code != 200 || j["acked"].(float64) < 1 {
		t.Fatalf("ack: %v", j)
	}
	_, j = get(t, srv, "/api/inbox", "c3")
	msgs = j["messages"].([]any)
	if len(msgs) != 0 {
		t.Fatalf("after ack inbox: %v", j)
	}
}

func TestHookNextStructured(t *testing.T) {
	srv := newTestServer(t, "")
	defer srv.Close()
	post(t, srv, "/api/register", map[string]any{"name": "hook-in"}, "")
	post(t, srv, "/api/send", map[string]any{"to": "hook-in", "body": "邮件正文"}, "pi-a")
	// 有信 -> continue:true + messages[] + message（渲染）
	code, j := post(t, srv, "/hook/next", map[string]any{"wait": 0}, "hook-in")
	if code != 200 || j["continue"] != true {
		t.Fatalf("hook/next: code=%d j=%v", code, j)
	}
	msgs := j["messages"].([]any)
	m0 := msgs[0].(map[string]any)
	if m0["from"] != "pi-a" || m0["body"] != "邮件正文" {
		t.Fatalf("hook message: %v", m0)
	}
	if m0["id"] == "" || m0["thread"] == "" {
		t.Fatalf("hook message id/thread: %v", m0)
	}
	if s, _ := j["message"].(string); !contains(s, "[from pi-a]") {
		t.Fatalf("hook rendered message: %v", j["message"])
	}
	// hook 默认 consume -> 信取走后再 poll 为空
	_, j = post(t, srv, "/hook/next", map[string]any{"wait": 0}, "hook-in")
	if j["continue"] != false {
		t.Fatalf("hook consume: %v", j)
	}
}

func TestAdminAll(t *testing.T) {
	srv := newTestServer(t, "adminsecret")
	defer srv.Close()
	post(t, srv, "/api/register", map[string]any{"name": "pi-a"}, "")
	// 非 admin /api/all -> 403
	code, _ := get(t, srv, "/api/all", "pi-a")
	if code != 403 {
		t.Fatalf("non-admin /api/all: code=%d", code)
	}
	// admin /api/all -> 200
	code, j := get(t, srv, "/api/all", "adminsecret")
	if code != 200 || j["messages"] == nil {
		t.Fatalf("admin /api/all: code=%d j=%v", code, j)
	}
	// admin /api/unread -> 403
	code, _ = get(t, srv, "/api/unread", "adminsecret")
	if code != 403 {
		t.Fatalf("admin unread: code=%d", code)
	}
}

func TestMessageAndThread(t *testing.T) {
	srv := newTestServer(t, "")
	defer srv.Close()
	post(t, srv, "/api/register", map[string]any{"name": "pi-a"}, "")
	post(t, srv, "/api/register", map[string]any{"name": "pi-b"}, "")
	_, j := post(t, srv, "/api/send", map[string]any{"to": "pi-b", "body": "hi"}, "pi-a")
	thread := j["thread"].(string)
	// message by id
	_, ij := get(t, srv, "/api/inbox", "pi-b")
	id := ij["messages"].([]any)[0].(map[string]any)["id"].(string)
	code, mj := get(t, srv, "/api/message?id="+id, "pi-b")
	if code != 200 || mj["message"] == nil {
		t.Fatalf("message: code=%d", code)
	}
	// thread
	code, tj := get(t, srv, "/api/thread?id="+thread, "pi-b")
	if code != 200 {
		t.Fatalf("thread: code=%d", code)
	}
	if tl, ok := tj["thread"].([]any); !ok || len(tl) != 1 {
		t.Fatalf("thread len: %v", tj)
	}
	// 不存在的 message -> 404
	code, _ = get(t, srv, "/api/message?id=nope", "pi-b")
	if code != 404 {
		t.Fatalf("message 404: code=%d", code)
	}
}

func TestHealth(t *testing.T) {
	srv := newTestServer(t, "")
	defer srv.Close()
	code, j := get(t, srv, "/health", "")
	if code != 200 || j["ok"] != true {
		t.Fatalf("health: code=%d j=%v", code, j)
	}
}

func contains(s, sub string) bool {
	return len(s) >= len(sub) && (func() bool {
		for i := 0; i+len(sub) <= len(s); i++ {
			if s[i:i+len(sub)] == sub {
				return true
			}
		}
		return false
	})()
}

func toStrings(v any) []string {
	arr, _ := v.([]any)
	out := make([]string, 0, len(arr))
	for _, e := range arr {
		if s, ok := e.(string); ok {
			out = append(out, s)
		}
	}
	return out
}
func TestRelayTokenGate(t *testing.T) {
	// 设了 RelayToken -> 所有 /api/* /hook/* 都要 x-relay-token
	st := store.New()
	h := New(st, Options{RelayToken: "sekret"})
	srv := httptest.NewServer(h.Handler())
	defer srv.Close()

	// 无 token -> 401（即使 register 也拦）
	code, _ := post(t, srv, "/api/register", map[string]any{"name": "a"}, "")
	if code != 401 {
		t.Fatalf("no relay token register: code=%d", code)
	}
	// 带对 token -> 200
	req, _ := http.NewRequest("POST", srv.URL+"/api/register", bytes.NewReader([]byte(`{"name":"a"}`)))
	req.Header.Set("content-type", "application/json")
	req.Header.Set("x-relay-token", "sekret")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("with relay token register: code=%d", resp.StatusCode)
	}
	// /health 不受门禁（公开）
	code, j := get(t, srv, "/health", "")
	if code != 200 || j["ok"] != true {
		t.Fatalf("health behind token: code=%d", code)
	}
}

func TestNoRelayTokenOpen(t *testing.T) {
	// 不设 RelayToken -> 单机兜底开放（register 无需 token）
	srv := newTestServer(t, "")
	defer srv.Close()
	code, _ := post(t, srv, "/api/register", map[string]any{"name": "a"}, "")
	if code != 200 {
		t.Fatalf("no-token-mode register: code=%d", code)
	}
}
