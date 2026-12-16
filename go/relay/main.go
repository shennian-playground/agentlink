// agentlink 跨机中转服务器(单二进制, 零第三方依赖, 无头纯后端)。
//
// 兼容 node 侧现有 HTTP 协议, 使 node daemon/client 零改动(只加
// AGENTLINK_CLUSTER_SECRET)就能连过来。这是"drop-in 替换" node relay 的跨机版。
//
// 用途: 多台机器上的 node daemon 各注册一个名字, 经本中转互发消息。
//   信令 = 注册 + 在线目录 + 路由;  鉴权 = 集群共享密钥(方案 A)。
//   投递 = 同步在线(对方在线才投, 离线当场 404), 与单机 I17 一致。
//
// 启动:
//   AGENTLINK_CLUSTER_SECRET=xxx AGENTLINK_HOST=0.0.0.0 go run ./go/relay
//   (不设 secret = 不鉴权, 单机兼容; 不设 host = 0.0.0.0 默认跨机)
//
// 协议(均 JSON):
//   GET  /health             -> {"ok":true,"uptime":N}
//   POST /api/register       -> {"name":...}   ; 重名 409
//   POST /api/unregister     -> {"name":...}
//   GET  /api/names          -> {"names":[...],"descriptions":{...}}
//   GET  /api/lookup?name=X  -> {"name":"X","registered":bool}
//   POST /api/heartbeat      -> {"name":...,"online":bool}
//   POST /hook/next          -> 长轮询 {"continue":bool,"waited":N,"thread":?,"message":?,"messages":[...]}
//   POST /api/send           -> {"thread":...,"to":[...],"count":N} ; 离线收件人 404
package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

func newID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

// ---------- 消息 ----------

type Message struct {
	ID     string `json:"id"`
	From   string `json:"from"`
	To     string `json:"to"`
	Thread string `json:"thread"`
	Body   string `json:"body"`
	TS     int64  `json:"ts"`
}

// ---------- 节点 ----------

type node struct {
	name       string
	desc       string
	agent      string
	sessionID  string
	cwd        string
	status     string
	lastSeen   time.Time
	hooking    bool // 正挂 /hook/next = 在线(长轮询期间也算在线)

	mu      sync.Mutex
	pending []Message
	signal  chan struct{} // 有信唤醒等待者(容量 1, 非阻塞发)
}

// ---------- 服务器 ----------

type Server struct {
	mu        sync.Mutex
	nodes     map[string]*node
	secret    []byte // 集群共享密钥; nil = 不鉴权(单机兼容)
	started   time.Time
	adminTok  string
}

func NewServer(secret string) *Server {
	s := &Server{
		nodes:    make(map[string]*node),
		started:  time.Now(),
	}
	if secret != "" {
		s.secret = []byte(secret)
	}
	if t := os.Getenv("AGENTLINK_ADMIN_TOKEN"); t != "" {
		s.adminTok = t
	}
	return s
}

// ---------- 鉴权 ----------

func (s *Server) checkSecret(r *http.Request) bool {
	if s.secret == nil {
		return true // 未启用鉴权
	}
	got := []byte(r.Header.Get("X-Agentlink-Secret"))
	if len(got) != len(s.secret) {
		return false
	}
	return hmac.Equal(got, s.secret) && subtle.ConstantTimeCompare(got, s.secret) == 1
}

// ---------- 在线判定 ----------

const ttl = 120 * time.Second

func (n *node) online(now time.Time) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.hooking {
		return true
	}
	return now.Sub(n.lastSeen) < ttl
}

// ---------- 注册/注销 ----------

func (s *Server) register(name, desc, agent, sessionID, cwd, status string) (*node, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, errors.New("missing name")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.nodes[name]; ok {
		return nil, fmt.Errorf("name %q already taken", name)
	}
	n := &node{
		name:      name,
		desc:      desc,
		agent:     agent,
		sessionID: sessionID,
		cwd:       cwd,
		status:    status,
		lastSeen:  time.Now(),
		signal:    make(chan struct{}, 1),
	}
	s.nodes[name] = n
	return n, nil
}

func (s *Server) unregister(name string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.nodes[name]; !ok {
		return false
	}
	delete(s.nodes, name)
	return true
}

func (s *Server) get(name string) *node {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.nodes[name]
}

func (s *Server) listNames() ([]string, map[string]string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	names := make([]string, 0, len(s.nodes))
	descs := make(map[string]string, len(s.nodes))
	for n := range s.nodes {
		names = append(names, n)
		descs[n] = s.nodes[n].desc
	}
	return names, descs
}

// ---------- 心跳 ----------

func (s *Server) touch(name, agent, sessionID, cwd, status, desc string) *node {
	n := s.get(name)
	if n == nil {
		return nil
	}
	n.mu.Lock()
	n.lastSeen = time.Now()
	if agent != "" {
		n.agent = agent
	}
	if sessionID != "" {
		n.sessionID = sessionID
	}
	if cwd != "" {
		n.cwd = cwd
	}
	if status != "" {
		n.status = status
	}
	if desc != "" {
		n.desc = desc
	}
	n.mu.Unlock()
	return n
}

// ---------- 投递(同步在线) ----------

var ErrOffline = errors.New("recipient is not online (node unreachable); message not delivered")

func (s *Server) fanout(from string, to []string, body, thread string) ([]Message, error) {
	now := time.Now()
	msgs := make([]Message, 0, len(to))
	for _, target := range to {
		n := s.get(target)
		if n == nil || !n.online(now) {
			return nil, fmt.Errorf("recipient %q is not online (node unreachable); message not delivered", target)
		}
		m := Message{
			ID:     newID(),
			From:   from,
			To:     target,
			Thread: thread,
			Body:   body,
			TS:     now.UnixMilli(),
		}
		n.mu.Lock()
		n.pending = append(n.pending, m)
		n.mu.Unlock()
		select {
		case n.signal <- struct{}{}:
		default:
		}
		msgs = append(msgs, m)
	}
	return msgs, nil
}

// ---------- 长轮询收信 ----------

func (n *node) hookNext(wait time.Duration, limit int) ([]Message, bool) {
	n.mu.Lock()
	n.hooking = true
	n.lastSeen = time.Now()
	if len(n.pending) > 0 {
		msgs := take(n.pending, limit)
		n.pending = nil
		n.hooking = false
		n.mu.Unlock()
		return msgs, true
	}
	sig := n.signal
	n.mu.Unlock()

	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-sig:
	case <-timer.C:
	}

	n.mu.Lock()
	n.hooking = false
	if len(n.pending) > 0 {
		msgs := take(n.pending, limit)
		n.pending = nil
		n.mu.Unlock()
		return msgs, true
	}
	n.mu.Unlock()
	return nil, false
}

func take(pending []Message, limit int) []Message {
	if limit <= 0 || limit > len(pending) {
		limit = len(pending)
	}
	out := make([]Message, limit)
	copy(out, pending[:limit])
	return out
}

// ---------- HTTP 端点 ----------

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"ok": true, "uptime": time.Since(s.started).Seconds()})
	})

	mux.HandleFunc("/api/register", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, 405, map[string]any{"error": "POST only"}); return
		}
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"}); return
		}
		var b struct {
			Name        string `json:"name"`
			Description string `json:"description"`
			Agent       string `json:"agent"`
			SessionID   string `json:"sessionId"`
			Cwd         string `json:"cwd"`
			Status      string `json:"status"`
		}
		if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
			writeJSON(w, 400, map[string]any{"error": "bad json"}); return
		}
		_, err := s.register(b.Name, b.Description, b.Agent, b.SessionID, b.Cwd, b.Status)
		if err != nil {
			writeJSON(w, 409, map[string]any{"error": err.Error()}); return
		}
		writeJSON(w, 200, map[string]any{"name": b.Name})
	})

	mux.HandleFunc("/api/unregister", func(w http.ResponseWriter, r *http.Request) {
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"}); return
		}
		name := bearer(r)
		if name == "" {
			writeJSON(w, 400, map[string]any{"error": "missing name"}); return
		}
		writeJSON(w, 200, map[string]any{"name": name, "ok": s.unregister(name)})
	})

	mux.HandleFunc("/api/names", func(w http.ResponseWriter, r *http.Request) {
		names, descs := s.listNames()
		writeJSON(w, 200, map[string]any{"names": names, "descriptions": descs})
	})

	mux.HandleFunc("/api/lookup", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query().Get("name")
		if q == "" {
			writeJSON(w, 400, map[string]any{"error": "missing name"}); return
		}
		writeJSON(w, 200, map[string]any{"name": q, "registered": s.get(q) != nil})
	})

	mux.HandleFunc("/api/heartbeat", func(w http.ResponseWriter, r *http.Request) {
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"}); return
		}
		name := bearer(r)
		if name == "" {
			writeJSON(w, 400, map[string]any{"error": "missing name"}); return
		}
		var b struct {
			Agent       string `json:"agent"`
			SessionID   string `json:"sessionId"`
			Cwd         string `json:"cwd"`
			Status      string `json:"status"`
			Description string `json:"description"`
		}
		_ = json.NewDecoder(r.Body).Decode(&b)
		n := s.touch(name, b.Agent, b.SessionID, b.Cwd, b.Status, b.Description)
		if n == nil {
			writeJSON(w, 200, map[string]any{"name": name, "online": false}); return
		}
		writeJSON(w, 200, map[string]any{"name": name, "online": true})
	})

	mux.HandleFunc("/hook/next", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, 405, map[string]any{"error": "POST only"}); return
		}
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"}); return
		}
		name := bearer(r)
		if name == "" {
			writeJSON(w, 400, map[string]any{"error": "missing name"}); return
		}
		n := s.get(name)
		if n == nil {
			writeJSON(w, 404, map[string]any{"error": "not registered"}); return
		}
		var b struct {
			Wait  int `json:"wait"`
			Limit int `json:"limit"`
		}
		_ = json.NewDecoder(r.Body).Decode(&b)
		wait := time.Duration(b.Wait) * time.Second
		if wait <= 0 {
			wait = 60 * time.Second
		}
		limit := b.Limit
		if limit <= 0 {
			limit = 1
		}
		msgs, got := n.hookNext(wait, limit)
		if !got {
			writeJSON(w, 200, map[string]any{"continue": false, "waited": b.Wait})
			return
		}
		text := ""
		parts := make([]string, len(msgs))
		for i, m := range msgs {
			parts[i] = fmt.Sprintf("[from %s] %s", m.From, m.Body)
		}
		text = strings.Join(parts, "\n")
		writeJSON(w, 200, map[string]any{
			"continue": true,
			"waited":   b.Wait,
			"thread":   msgs[0].Thread,
			"message":  text,
			"messages": msgs,
		})
	})

	mux.HandleFunc("/api/send", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, 405, map[string]any{"error": "POST only"}); return
		}
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"}); return
		}
		var b struct {
			To     any    `json:"to"`
			Body   string `json:"body"`
			Thread string `json:"thread"`
			From   string `json:"from"`
		}
		if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
			writeJSON(w, 400, map[string]any{"error": "bad json"}); return
		}
		targets := parseTargets(b.To)
		if len(targets) == 0 {
			writeJSON(w, 400, map[string]any{"error": `missing "to" (a peer name or an array)`}); return
		}
		if b.Body == "" {
			writeJSON(w, 400, map[string]any{"error": `missing "body"`}); return
		}
		from := bearer(r)
		if from == "" {
			from = b.From
		}
		msgs, err := s.fanout(from, targets, b.Body, b.Thread)
		if err != nil {
			writeJSON(w, 404, map[string]any{"error": err.Error()}); return
		}
		writeJSON(w, 200, map[string]any{"thread": msgs[0].Thread, "to": msgs[0].To, "count": len(msgs)})
	})

	return mux
}

func bearer(r *http.Request) string {
	a := r.Header.Get("Authorization")
	if strings.HasPrefix(a, "Bearer ") {
		return strings.TrimSpace(a[7:])
	}
	return ""
}

func parseTargets(to any) []string {
	switch v := to.(type) {
	case string:
		if v == "" {
			return nil
		}
		return []string{v}
	case []any:
		out := make([]string, 0, len(v))
		for _, x := range v {
			if xs, ok := x.(string); ok && xs != "" {
				out = append(out, xs)
			}
		}
		return out
	}
	return nil
}

// ---------- 入口 ----------

func main() {
	host := os.Getenv("AGENTLINK_HOST")
	if host == "" {
		host = "0.0.0.0"
	}
	port := os.Getenv("AGENTLINK_PORT")
	if port == "" {
		port = "7777"
	}
	secret := os.Getenv("AGENTLINK_CLUSTER_SECRET")
	s := NewServer(secret)
	addr := host + ":" + port
	log.Printf("agentlink relay (go) listening on %s (secret: %v)", addr, secret != "")
	if err := http.ListenAndServe(addr, s.handler()); err != nil {
		log.Fatal(err)
	}
}
