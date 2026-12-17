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
	"regexp"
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

// 名字格式(与单机 store.js validName 一致): 字母数字开头, 允许 . _ -, ≤64。
var nameRE = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)

func validName(s string) bool {
	return nameRE.MatchString(s)
}

type node struct {
	nodeID    string // 节点(机器/实例)标识, 全局唯一(服务器登记, 机器持久)
	name      string // 节点内唯一
	desc      string
	agent     string
	sessionID string
	cwd       string
	status    string
	role      string // 节点级授权: admin / relay / agent(参照 EasyTier CredentialGrant)
	lastSeen  time.Time
	hooking   bool // 正挂 /hook/next = 在线(长轮询期间也算在线)

	mu      sync.Mutex
	pending []Message
	signal  chan struct{} // 有信唤醒等待者(容量 1, 非阻塞发)
}

// addr 返回完整地址 "nodeID/name"(多机显示/寻址用)。
func (n *node) addr() string {
	return nodeAddr(n.nodeID, n.name)
}

// nodeAddr 拼接完整地址 "nodeID/name"。单机退化(local/空) 无节点前缀。
func nodeAddr(nodeID, name string) string {
	if nodeID == "" || nodeID == "local" {
		return name
	}
	return nodeID + "/" + name
}

// ---------- 服务器 ----------

type Server struct {
	mu          sync.Mutex
	machines    map[string]map[string]*node // nodeID -> {name -> node}; 名字节点内唯一
	secret      []byte                      // 集群共享密钥; nil = 不鉴权(单机兼容)
	started     time.Time
	adminTok    string
	sseClients  map[chan map[string]any]struct{} // 节点状态 SSE(中心运维面板实时)
}

func NewServer(secret string) *Server {
	s := &Server{
		machines:   make(map[string]map[string]*node),
		started:    time.Now(),
		sseClients: make(map[chan map[string]any]struct{}),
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

// 在线 = 节点相对中心网关(Go)的连接活。跨机必须保活(Go↔node 心跳)。
// hooking(挂 hook 长轮询) 或 lastSeen(节点连接心跳) 未超 TTL 即在线。
// 这是网络层连接保活, 不是 agent 心跳(agent 忙闲自己排队, 中转不管)。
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

func (s *Server) register(nodeID, name, desc, agent, sessionID, cwd, status, role string) (*node, error) {
	name = strings.TrimSpace(name)
	nodeID = strings.TrimSpace(nodeID)
	if name == "" {
		return nil, errors.New("missing name")
	}
	if nodeID == "" {
		nodeID = "local" // 单机退化: 未显式给节点, 用 "local"
	}
	if !validName(name) {
		return nil, fmt.Errorf("invalid name %q (must match [a-zA-Z0-9][a-zA-Z0-9._-]{0,63})", name)
	}
	if !validName(nodeID) {
		return nil, fmt.Errorf("invalid node id %q (must match [a-zA-Z0-9][a-zA-Z0-9._-]{0,63})", nodeID)
	}
	role = strings.TrimSpace(role)
	if role == "" {
		role = "agent" // 默认 agent(普通收发)
	}
	if !validRole(role) {
		return nil, fmt.Errorf("invalid role %q (must be admin/relay/agent)", role)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	m := s.machines[nodeID]
	if m == nil {
		m = make(map[string]*node)
		s.machines[nodeID] = m
	}
	if _, ok := m[name]; ok {
		return nil, fmt.Errorf("name %q already taken on node %q", name, nodeID)
	}
	n := &node{
		nodeID:    nodeID,
		name:      name,
		desc:      desc,
		agent:     agent,
		sessionID: sessionID,
		cwd:       cwd,
		status:    status,
		role:      role,
		lastSeen:  time.Now(),
		signal:    make(chan struct{}, 1),
	}
	m[name] = n
	return n, nil
}

// validRole 校验节点级授权角色(参照 EasyTier CredentialGrant 的权限位)。
func validRole(role string) bool {
	switch role {
	case "admin", "relay", "agent":
		return true
	default:
		return false
	}
}

func (s *Server) unregister(nodeID, name string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	m := s.machines[nodeID]
	if m == nil {
		return false
	}
	if _, ok := m[name]; !ok {
		return false
	}
	delete(m, name)
	if len(m) == 0 {
		delete(s.machines, nodeID)
	}
	return true
}

// broadcast 把节点状态变化推给中心运维面板(SSE)。非阻塞, 面板挂就发。
func (s *Server) broadcast(ev map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for ch := range s.sseClients {
		select {
		case ch <- ev:
		default:
		}
	}
}

// canUnregister 鉴权分级: 请求者(身份 nid/name)是 admin 或目标节点本人, 才可注销。
func (s *Server) canUnregister(nid, name, targetNode, targetName string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	// 本人注销(Bearer 身份 = 目标) 或 admin
	if nid == targetNode && name == targetName {
		return true
	}
	if m, ok := s.machines[nid]; ok {
		if n, ok := m[name]; ok && n.role == "admin" {
			return true
		}
	}
	return false
}

// canSend 发送者必须在目录且 role 允许发信(agent/admin 可发信, relay 不冒充终端)。
func (s *Server) canSend(nid, name string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if m, ok := s.machines[nid]; ok {
		if n, ok := m[name]; ok {
			return n.role == "agent" || n.role == "admin"
		}
	}
	return false
}

// 节点摘要(SSE 事件 + 目录都用)
func nodeSummary(n *node, now time.Time) map[string]any {
	return map[string]any{
		"node":        n.nodeID,
		"name":        n.name,
		"addr":        n.addr(),
		"description": n.desc,
		"agent":       n.agent,
		"sessionId":   n.sessionID,
		"cwd":         n.cwd,
		"status":      n.status,
		"role":        n.role,
		"online":      n.online(now),
	}
}

// get 按 (nodeID,name) 取节点。
func (s *Server) get(nodeID, name string) *node {
	s.mu.Lock()
	defer s.mu.Unlock()
	m := s.machines[nodeID]
	if m == nil {
		return nil
	}
	return m[name]
}

// parseAddr 把寻址字符串解析成 (nodeID, name)。
// 含 "/" -> nodeID/name; 不含 -> (senderNode, name)(同节点寻址, 单机兼容)。
func (s *Server) parseAddr(addr, senderNode string) (string, string) {
	if i := strings.Index(addr, "/"); i >= 0 {
		return addr[:i], addr[i+1:]
	}
	return senderNode, addr
}

// listNodes 返回全部节点(带 nodeID/online 字段), 供多机目录 + 中心运维面板展示。
func (s *Server) listNodes() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]map[string]any, 0)
	now := time.Now()
	for _, m := range s.machines {
		for _, n := range m {
			out = append(out, nodeSummary(n, now))
		}
	}
	return out
}

// ---------- 心跳 ----------

func (s *Server) touch(nodeID, name, agent, sessionID, cwd, status, desc string) *node {
	n := s.get(nodeID, name)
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

// fanout 按 (nodeID,name) 寻址投递。to 数组每一项是 "nodeID/name" 或纯名字(同 senderNode)。
func (s *Server) fanout(senderNode, senderName string, to []string, body, thread string) ([]Message, error) {
	now := time.Now()
	msgs := make([]Message, 0, len(to))
	for _, target := range to {
		tNode, tName := s.parseAddr(target, senderNode)
		n := s.get(tNode, tName)
		if n == nil {
			return nil, fmt.Errorf("recipient %q is not online (node unreachable); message not delivered", target)
		}
		if !n.online(now) {
			return nil, fmt.Errorf("recipient %q is not online (node unreachable); message not delivered", n.addr())
		}
		m := Message{
			ID:     newID(),
			From:   senderName,
			To:     n.addr(),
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

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func (s *Server) handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"ok": true, "uptime": time.Since(s.started).Seconds()})
	})

	// 中心运维面板(纯节点控制+运维, 零对话信息): 静态 HTML + /api/names + /api/events
	mux.HandleFunc("/panel", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(panelHTML))
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(panelHTML))
			return
		}
		writeJSON(w, 404, map[string]any{"error": "not found"})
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
			Node        string `json:"node"`
			Description string `json:"description"`
			Agent       string `json:"agent"`
			SessionID   string `json:"sessionId"`
			Cwd         string `json:"cwd"`
			Status      string `json:"status"`
			Role        string `json:"role"`
		}
		if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
			writeJSON(w, 400, map[string]any{"error": "bad json"}); return
		}
		// 防滥用(参照 EasyTier 权限由中心签发): 节点不能自报 admin——
		// 注册 admin 角色必须带 X-Agentlink-Admin(部署者持有), 否则拒绝。
		if b.Role == "admin" {
			got := r.Header.Get("X-Agentlink-Admin")
			if s.adminTok == "" || got != s.adminTok {
				writeJSON(w, 403, map[string]any{"error": "forbidden: admin role requires AGENTLINK_ADMIN_TOKEN"}); return
			}
		}
		_, err := s.register(b.Node, b.Name, b.Description, b.Agent, b.SessionID, b.Cwd, b.Status, b.Role)
		if err != nil {
			writeJSON(w, 409, map[string]any{"error": err.Error()}); return
		}
		s.broadcast(map[string]any{"type": "node_register", "addr": nodeAddr(b.Node, b.Name)})
		writeJSON(w, 200, map[string]any{"name": b.Name, "node": b.Node})
	})

	mux.HandleFunc("/api/unregister", func(w http.ResponseWriter, r *http.Request) {
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"}); return
		}
		nid, name := identity(r)
		if name == "" {
			writeJSON(w, 400, map[string]any{"error": "missing name"}); return
		}
		// 鉴权分级(参照 EasyTier grant): 只允许 admin 注销任何节点, 或注销自己(Bearer 身份)。
		var b struct {
			Node string `json:"node"`
			Name string `json:"name"`
		}
		_ = json.NewDecoder(r.Body).Decode(&b)
		targetNode, targetName := b.Node, b.Name
		if targetNode == "" && targetName == "" {
			targetNode, targetName = nid, name
		}
		if !s.canUnregister(nid, name, targetNode, targetName) {
			writeJSON(w, 403, map[string]any{"error": "forbidden: only admin or the node itself can unregister"}); return
		}
		ok := s.unregister(targetNode, targetName)
		if ok {
			s.broadcast(map[string]any{"type": "node_unregister", "addr": nodeAddr(targetNode, targetName)})
		}
		writeJSON(w, 200, map[string]any{"name": targetName, "node": targetNode, "ok": ok})
	})

	mux.HandleFunc("/api/names", func(w http.ResponseWriter, r *http.Request) {
		nodes := s.listNodes()
		names := make([]string, 0, len(nodes))
		descriptions := map[string]string{}
		for _, n := range nodes {
			addr := n["addr"].(string)
			names = append(names, addr)
			descriptions[addr] = n["description"].(string)
		}
		// 兼容 node relay 的 /api/names(单机面板读 names/descriptions);
		// 中心运维面板读 nodes(带 node/addr/online, 多机目录)。
		writeJSON(w, 200, map[string]any{"nodes": nodes, "names": names, "descriptions": descriptions})
	})

	mux.HandleFunc("/api/lookup", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query().Get("name")
		if q == "" {
			writeJSON(w, 400, map[string]any{"error": "missing name"}); return
		}
		// q 是 "nodeID/name" 或纯名字(单机, node=local)
		nid, name := s.parseAddr(q, "local")
		n := s.get(nid, name)
		writeJSON(w, 200, map[string]any{"name": q, "registered": n != nil})
	})

	mux.HandleFunc("/api/heartbeat", func(w http.ResponseWriter, r *http.Request) {
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"}); return
		}
		nid, name := identity(r)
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
		n := s.touch(nid, name, b.Agent, b.SessionID, b.Cwd, b.Status, b.Description)
		if n == nil {
			writeJSON(w, 200, map[string]any{"name": name, "node": nid, "online": false}); return
		}
		writeJSON(w, 200, map[string]any{"name": name, "node": nid, "online": true})
	})

	// 节点状态 SSE: 中心运维面板实时看节点注册/注销/在线变化。
	// 公开读(与 node relay /api/events 一致), 但只推节点状态, 零对话信息。
	mux.HandleFunc("/api/events", func(w http.ResponseWriter, r *http.Request) {
		fl, ok := w.(http.Flusher)
		if !ok {
			writeJSON(w, 500, map[string]any{"error": "streaming unsupported"}); return
		}
		w.Header().Set("content-type", "text/event-stream")
		w.Header().Set("cache-control", "no-cache")
		ch := make(chan map[string]any, 16)
		s.mu.Lock()
		s.sseClients[ch] = struct{}{}
		s.mu.Unlock()
		defer func() {
			s.mu.Lock()
			delete(s.sseClients, ch)
			s.mu.Unlock()
		}()
		// 首帧: 当前全部节点快照(面板首次加载)
		fmt.Fprintf(w, "event: snapshot\ndata: %s\n\n", mustJSON(map[string]any{"nodes": s.listNodes()}))
		fl.Flush()
		// 心跳 25s(保活长连, 同 node relay SSE)
		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case ev := <-ch:
				fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev["type"], mustJSON(ev))
				fl.Flush()
			case <-ticker.C:
				fmt.Fprint(w, ": ping\n\n")
				fl.Flush()
			case <-r.Context().Done():
				return
			}
		}
	})

	mux.HandleFunc("/hook/next", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, 405, map[string]any{"error": "POST only"}); return
		}
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"}); return
		}
		nid, name := identity(r)
		if name == "" {
			writeJSON(w, 400, map[string]any{"error": "missing name"}); return
		}
		n := s.get(nid, name)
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
		senderNode := "local"
		if nid, _ := identity(r); nid != "" {
			senderNode = nid
		}
		// from 可能是 "nodeID/name", 剥离成纯名字(消息里只存名字)
		if i := strings.Index(from, "/"); i >= 0 {
			from = from[i+1:]
		}
		// 发送者必须在目录(防未注册节点冒用发信) + role 允许(agent/admin 可发信)
		if !s.canSend(senderNode, from) {
			writeJSON(w, 403, map[string]any{"error": "forbidden: sender not registered or role cannot send"}); return
		}
		msgs, err := s.fanout(senderNode, from, targets, b.Body, b.Thread)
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

// identity 解析 Bearer 头为 (nodeID, name)。
// 跨机 Bearer = "nodeID/name"; 单机 Bearer = "name"(node 默认 "local")。
func identity(r *http.Request) (string, string) {
	b := bearer(r)
	if b == "" {
		return "", ""
	}
	if i := strings.Index(b, "/"); i >= 0 {
		return b[:i], b[i+1:]
	}
	return "local", b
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
