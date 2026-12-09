// node_test.go — agentd 节点联邦测试。1 relay + 2 agentd 节点，验证跨节点投递 + driver + 回信全链路。
// 这是多设备联邦（docs/DECISION-multi-device-go.md）的最小证明：两个节点连同一 relay，按 name 路由。
package node

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/shennian-playground/agentlink/go/internal/drivers"
	"github.com/shennian-playground/agentlink/go/internal/hub"
	"github.com/shennian-playground/agentlink/go/internal/store"
)

func startRelay(t *testing.T) *httptest.Server {
	t.Helper()
	st := store.New()
	h := hub.New(st, hub.Options{})
	srv := httptest.NewServer(h.Handler())
	t.Cleanup(srv.Close)
	return srv
}

// startNode 起一个 agentd 节点（echo driver），后台跑，测试结束停。
func startNode(t *testing.T, relayURL, name string) context.CancelFunc {
	t.Helper()
	n := New(Config{
		RelayURL: relayURL,
		Name:     name,
		Driver:   drivers.EchoDriver{},
		PollWait: 1,
	})
	ctx, cancel := context.WithCancel(context.Background())
	go func() { _ = n.Run(ctx) }()
	t.Cleanup(cancel)
	return cancel
}

func postJSON(t *testing.T, url, path, cred string, body any) (int, map[string]any) {
	t.Helper()
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", url+path, bytes.NewReader(b))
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
	return resp.StatusCode, m
}

func waitFor(t *testing.T, fn func() bool, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if fn() {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("waitFor 超时")
}

// TestCrossNodeDelivery 跨节点全链路：carol(外部) → relay → bob 节点(driver) → 回信 → carol 收到。
func TestCrossNodeDelivery(t *testing.T) {
	srv := startRelay(t)
	// 起两个节点：alice、bob（各自代表一台机器）
	startNode(t, srv.URL, "alice")
	startNode(t, srv.URL, "bob")
	// 外部发件人 carol 注册
	postJSON(t, srv.URL, "/api/register", "", map[string]any{"name": "carol"})

	// carol 给 bob 发信（跨到 bob 节点）
	code, _ := postJSON(t, srv.URL, "/api/send", "carol", map[string]any{"to": "bob", "body": "hello-bob"})
	if code != 200 {
		t.Fatalf("send: HTTP %d", code)
	}

	// bob 节点 driver echo 回信给 carol；carol long-poll 收到
	var got string
	waitFor(t, func() bool {
		req, _ := http.NewRequest("POST", srv.URL+"/hook/next", bytes.NewReader([]byte(`{"wait":1}`)))
		req.Header.Set("authorization", "Bearer carol")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return false
		}
		defer resp.Body.Close()
		if resp.StatusCode == 204 {
			return false
		}
		var m map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&m)
		if c, _ := m["continue"].(bool); !c {
			return false
		}
		if s, ok := m["message"].(string); ok {
			got = s
			return true
		}
		return false
	}, 10*time.Second)

	// bob 的 echo driver 回了 "echo: hello-bob"
	if !bytes.Contains([]byte(got), []byte("echo: hello-bob")) {
		t.Fatalf("carol 应收到 bob 的 echo 回信，got: %s", got)
	}
}

// TestTwoNodesIsolated 发给 n1 的信只由 n1 处理（n2 不碰）；sender 恰好收到一条 n1 回信。
func TestTwoNodesIsolated(t *testing.T) {
	srv := startRelay(t)
	startNode(t, srv.URL, "n1")
	startNode(t, srv.URL, "n2")
	postJSON(t, srv.URL, "/api/register", "", map[string]any{"name": "sender"})

	// sender 只给 n1 发信
	postJSON(t, srv.URL, "/api/send", "sender", map[string]any{"to": "n1", "body": "only-n1"})

	// sender 收到恰好一条 n1 的 echo 回信
	var first string
	waitFor(t, func() bool {
		req, _ := http.NewRequest("POST", srv.URL+"/hook/next", bytes.NewReader([]byte(`{"wait":1}`)))
		req.Header.Set("authorization", "Bearer sender")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return false
		}
		defer resp.Body.Close()
		if resp.StatusCode == 204 {
			return false
		}
		var m map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&m)
		if c, _ := m["continue"].(bool); !c {
			return false
		}
		if s, ok := m["message"].(string); ok {
			first = s
			return true
		}
		return false
	}, 10*time.Second)
	if !bytes.Contains([]byte(first), []byte("echo: only-n1")) {
		t.Fatalf("应只收到 n1 的 echo，got: %s", first)
	}

	// 再 poll -> 空（continue:false，匹配 JS；n2 没回，配对隔离）
	req, _ := http.NewRequest("POST", srv.URL+"/hook/next", bytes.NewReader([]byte(`{"wait":1}`)))
	req.Header.Set("authorization", "Bearer sender")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("final poll: %v", err)
	}
	defer resp.Body.Close()
	var m map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&m)
	if c, _ := m["continue"].(bool); c {
		t.Fatalf("n2 不应回信（配对隔离），但 poll 到第二条: %v", m["message"])
	}
}