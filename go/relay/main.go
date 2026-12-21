// agentlink 跨机中转服务器(单二进制, 零第三方依赖, 无头纯后端)。
//
// 与单机插件主线同一套语义: 名字目录 + 待送达队列 + /plugin/next 投递。
// 区别只是跨机地址带机器前缀: addr = node/name(节点内名字唯一)。
//
//	信令 = 目录登记 + 路由; 鉴权 = 集群共享密钥;
//	投递 = 发给已登记地址即入该地址待送达队列, 对方插件挂起连接送达;
//	没有在线/离线判定、没有心跳、没有 hook/next。
//	历史仍由各本机 relay 记(Go 中转只排队, 不存放历史/不推消息正文给面板)。
//
// 启动:
//
//	AGENTLINK_CLUSTER_SECRET=xxx AGENTLINK_HOST=0.0.0.0 go run ./go/relay
//	(不设 secret = 不鉴权, 单机兼容; 不设 host = 0.0.0.0 默认跨机)
//
// 协议(均 JSON):
//
//	GET  /health             -> {"ok":true,"uptime":N}
//	POST /api/register       -> {"name":...}   ; 重名 409
//	POST /api/unregister     -> {"name":...}
//	GET  /api/names          -> {"nodes":[...],"names":[...],"descriptions":{...}}
//	GET  /api/lookup?name=X  -> {"name":"X","registered":bool}
//	POST /plugin/next        -> 挂起连接 {"continue":bool,"waited":N,"messages":[...]}
//	POST /api/send           -> {"thread":...,"to":[...],"count":N} ; 未登记地址 404
//	(旧 /hook/next、/api/heartbeat 已移除 -> 410 Gone)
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
	"path/filepath"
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
	nodeID    string // 机器/实例前缀(跨机地址 node/name 的 node 段)
	name      string // 节点内唯一
	desc      string
	agent     string
	sessionID string
	cwd       string
	status    string
	role      string // 节点级授权: admin / relay / agent(参照 EasyTier CredentialGrant)

	mu      sync.Mutex
	pending []Message
	signal  chan struct{} // 有新待送达消息时唤醒等待中的 /plugin/next(容量 1, 非阻塞发)
}

// addr 返回跨机地址 "nodeID/name"(目录显示/寻址用)。
func (n *node) addr() string {
	return nodeAddr(n.nodeID, n.name)
}

// nodeAddr 拼接跨机地址 "nodeID/name"。单机退化(local/空) 无节点前缀。
func nodeAddr(nodeID, name string) string {
	if nodeID == "" || nodeID == "local" {
		return name
	}
	return nodeID + "/" + name
}

// ---------- 服务器 ----------

type Server struct {
	mu         sync.Mutex
	machines   map[string]map[string]*node // nodeID -> {name -> node}; 名字节点内唯一
	secret     []byte                      // 集群共享密钥; nil = 不鉴权(单机兼容)
	started    time.Time
	adminTok   string
	sseClients map[chan map[string]any]struct{} // 目录变化 SSE(跨机中转面板实时)
	statePath  string                           // 可选持久化: AGENTLINK_DATA_DIR/relay-state.json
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
	// 待送达队列持久化(可选): 设 AGENTLINK_DATA_DIR 时目录+队列存 relay-state.json, 重启不丢;
	// 不设则只在进程内存(测试/临时中转)。
	if dir := strings.TrimSpace(os.Getenv("AGENTLINK_DATA_DIR")); dir != "" {
		s.statePath = filepath.Join(dir, "relay-state.json")
		s.loadState()
	}
	return s
}

// ---------- 可选持久化(目录 + 待送达队列) ----------

type diskNode struct {
	Description string    `json:"description,omitempty"`
	Agent       string    `json:"agent,omitempty"`
	SessionID   string    `json:"sessionId,omitempty"`
	Cwd         string    `json:"cwd,omitempty"`
	Status      string    `json:"status,omitempty"`
	Role        string    `json:"role,omitempty"`
	Pending     []Message `json:"pending,omitempty"`
}

type diskState struct {
	Nodes map[string]map[string]diskNode `json:"nodes"`
}

func (s *Server) loadState() {
	b, err := os.ReadFile(s.statePath)
	if err != nil {
		return
	}
	var st diskState
	if err := json.Unmarshal(b, &st); err != nil {
		log.Printf("relay state load failed: %v", err)
		return
	}
	for nid, m := range st.Nodes {
		if s.machines[nid] == nil {
			s.machines[nid] = make(map[string]*node)
		}
		for name, dn := range m {
			role := dn.Role
			if role == "" {
				role = "agent"
			}
			s.machines[nid][name] = &node{
				nodeID: nid, name: name, desc: dn.Description, agent: dn.Agent,
				sessionID: dn.SessionID, cwd: dn.Cwd, status: dn.Status, role: role,
				pending: append([]Message(nil), dn.Pending...),
				signal:  make(chan struct{}, 1),
			}
		}
	}
}

// saveLocked 在持有 s.mu 时调用; 先写临时文件再 rename(原子替换)。
func (s *Server) saveLocked() {
	if s.statePath == "" {
		return
	}
	st := diskState{Nodes: make(map[string]map[string]diskNode)}
	for nid, m := range s.machines {
		st.Nodes[nid] = make(map[string]diskNode)
		for name, n := range m {
			n.mu.Lock()
			pending := append([]Message(nil), n.pending...)
			n.mu.Unlock()
			st.Nodes[nid][name] = diskNode{
				Description: n.desc, Agent: n.agent, SessionID: n.sessionID,
				Cwd: n.cwd, Status: n.status, Role: n.role, Pending: pending,
			}
		}
	}
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		log.Printf("relay state encode failed: %v", err)
		return
	}
	if err := os.MkdirAll(filepath.Dir(s.statePath), 0o755); err != nil {
		log.Printf("relay state mkdir failed: %v", err)
		return
	}
	tmp := s.statePath + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		log.Printf("relay state write failed: %v", err)
		return
	}
	if err := os.Rename(tmp, s.statePath); err != nil {
		log.Printf("relay state rename failed: %v", err)
	}
}

func (s *Server) persist() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.saveLocked()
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
		signal:    make(chan struct{}, 1),
	}
	m[name] = n
	s.saveLocked()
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
	s.saveLocked()
	return true
}

// broadcast 把目录变化推给跨机目录面板(SSE)。非阻塞, 面板挂就发。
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

// canUnregister 鉴权分级: 调用方(显式 from 解析出的 nid/name)是 admin 或目标本人, 才可撤销。
func (s *Server) canUnregister(nid, name, targetNode, targetName string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	// 本人撤销(from = 目标) 或 admin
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

// 目录条目摘要(SSE 事件 + /api/names 都用; 不含在线字段, 零在线概念)
func nodeSummary(n *node) map[string]any {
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

// listNodes 返回全部目录条目(跨机地址目录 + 中转面板展示; 无在线字段)。
func (s *Server) listNodes() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]map[string]any, 0)
	for _, m := range s.machines {
		for _, n := range m {
			out = append(out, nodeSummary(n))
		}
	}
	return out
}

// ---------- 投递(待送达队列) ----------

// fanout 按跨机地址 (nodeID/name) 寻址: 先全量校验目标均已登记(任一未登记整批拒绝零投递),
// 然后把消息追加到每个目标地址的待送达队列(FIFO); 对方插件不在时消息留在队列里等送达。
// From 保留发送方完整跨机地址(node/name), 便于接收方直接回信路由。
func (s *Server) fanout(senderNode, senderName string, to []string, body, thread string) ([]Message, error) {
	now := time.Now()
	type resolved struct {
		target string
		n      *node
	}
	rs := make([]resolved, 0, len(to))
	for _, target := range to {
		tNode, tName := s.parseAddr(target, senderNode)
		n := s.get(tNode, tName)
		if n == nil {
			return nil, fmt.Errorf("unknown address %q (not registered); message not delivered", target)
		}
		rs = append(rs, resolved{target: target, n: n})
	}
	fromAddr := nodeAddr(senderNode, senderName)
	msgs := make([]Message, 0, len(rs))
	for _, r := range rs {
		m := Message{
			ID:     newID(),
			From:   fromAddr,
			To:     r.n.addr(),
			Thread: thread,
			Body:   body,
			TS:     now.UnixMilli(),
		}
		r.n.mu.Lock()
		r.n.pending = append(r.n.pending, m)
		r.n.mu.Unlock()
		select {
		case r.n.signal <- struct{}{}:
		default:
		}
		msgs = append(msgs, m)
	}
	s.persist()
	return msgs, nil
}

// ---------- /plugin/next 挂起连接投递 ----------

func (s *Server) pluginNext(n *node, wait time.Duration, limit int) ([]Message, bool) {
	n.mu.Lock()
	if len(n.pending) > 0 {
		msgs := take(n.pending, limit)
		n.pending = n.pending[len(msgs):]
		n.mu.Unlock()
		s.persist()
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
	if len(n.pending) > 0 {
		msgs := take(n.pending, limit)
		n.pending = n.pending[len(msgs):]
		n.mu.Unlock()
		s.persist()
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

	// 跨机目录面板(纯目录+撤销, 零对话信息): 静态 HTML + /api/names + /api/events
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
			writeJSON(w, 405, map[string]any{"error": "POST only"})
			return
		}
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"})
			return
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
			writeJSON(w, 400, map[string]any{"error": "bad json"})
			return
		}
		// 防滥用(参照 EasyTier 权限由中心签发): 节点不能自报 admin——
		// 注册 admin 角色必须带 X-Agentlink-Admin(部署者持有), 否则拒绝。
		if b.Role == "admin" {
			got := r.Header.Get("X-Agentlink-Admin")
			if s.adminTok == "" || got != s.adminTok {
				writeJSON(w, 403, map[string]any{"error": "forbidden: admin role requires AGENTLINK_ADMIN_TOKEN"})
				return
			}
		}
		_, err := s.register(b.Node, b.Name, b.Description, b.Agent, b.SessionID, b.Cwd, b.Status, b.Role)
		if err != nil {
			writeJSON(w, 409, map[string]any{"error": err.Error()})
			return
		}
		s.broadcast(map[string]any{"type": "node_register", "addr": nodeAddr(b.Node, b.Name)})
		writeJSON(w, 200, map[string]any{"name": b.Name, "node": b.Node})
	})

	mux.HandleFunc("/api/unregister", func(w http.ResponseWriter, r *http.Request) {
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"})
			return
		}
		// 撤销名字: 显式 from = 调用方跨机地址(node/name); 默认撤销自己, 或 admin 撤销任意。
		var b struct {
			From string `json:"from"`
			Node string `json:"node"`
			Name string `json:"name"`
		}
		_ = json.NewDecoder(r.Body).Decode(&b)
		if strings.TrimSpace(b.From) == "" {
			writeJSON(w, 400, map[string]any{"error": `missing "from" (caller addr node/name)`})
			return
		}
		nid, name := s.parseAddr(strings.TrimSpace(b.From), "local")
		targetNode, targetName := b.Node, b.Name
		if targetNode == "" && targetName == "" {
			targetNode, targetName = nid, name
		}
		if targetName == "" {
			writeJSON(w, 400, map[string]any{"error": "missing name"})
			return
		}
		if !s.canUnregister(nid, name, targetNode, targetName) {
			writeJSON(w, 403, map[string]any{"error": "forbidden: only admin or the node itself can unregister"})
			return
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
		// 跨机目录: nodes 带 node/name/addr/...; names/descriptions 兼容单机面板(聚合 addr)。
		// 没有 online/连接态字段。
		writeJSON(w, 200, map[string]any{"nodes": nodes, "names": names, "descriptions": descriptions})
	})

	mux.HandleFunc("/api/lookup", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query().Get("name")
		if q == "" {
			writeJSON(w, 400, map[string]any{"error": "missing name"})
			return
		}
		// q 是 "nodeID/name" 或纯名字(单机, node=local)
		nid, name := s.parseAddr(q, "local")
		n := s.get(nid, name)
		writeJSON(w, 200, map[string]any{"name": q, "registered": n != nil})
	})

	// 旧心跳/连接态端点已移除: 没有在线判定。
	mux.HandleFunc("/api/heartbeat", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 410, map[string]any{"error": "gone: no online/heartbeat concept; names stay registered until withdrawn"})
	})

	// 目录变化 SSE: 跨机中转面板实时看名字登记/撤销。
	// 公开读(与 node relay /api/events 一致), 但只推节点状态, 零对话信息。
	mux.HandleFunc("/api/events", func(w http.ResponseWriter, r *http.Request) {
		fl, ok := w.(http.Flusher)
		if !ok {
			writeJSON(w, 500, map[string]any{"error": "streaming unsupported"})
			return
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

	// 旧 hook/next 已移除: 跨机桥与单机插件一致, 走 /plugin/next 取待送达队列。
	mux.HandleFunc("/hook/next", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 410, map[string]any{"error": "gone: use /plugin/next (queue pull); no online/hook subscription"})
	})

	mux.HandleFunc("/plugin/next", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost && r.Method != http.MethodGet {
			writeJSON(w, 405, map[string]any{"error": "GET or POST only"})
			return
		}
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"})
			return
		}
		var b struct {
			Name  string `json:"name"`
			Wait  int    `json:"wait"`
			Limit int    `json:"limit"`
		}
		if r.Method == http.MethodPost {
			_ = json.NewDecoder(r.Body).Decode(&b)
		} else {
			b.Name = r.URL.Query().Get("name")
			if v := r.URL.Query().Get("wait"); v != "" {
				_, _ = fmt.Sscanf(v, "%d", &b.Wait)
			}
			if v := r.URL.Query().Get("limit"); v != "" {
				_, _ = fmt.Sscanf(v, "%d", &b.Limit)
			}
		}
		// 显式 name = 要投递的跨机地址(node/name); 纯名字退化到 local。
		addr := strings.TrimSpace(b.Name)
		if addr == "" {
			writeJSON(w, 400, map[string]any{"error": `missing "name" (addr node/name)`})
			return
		}
		nid, name := s.parseAddr(addr, "local")
		n := s.get(nid, name)
		if n == nil {
			writeJSON(w, 404, map[string]any{"error": "unknown address (not registered)"})
			return
		}
		wait := time.Duration(b.Wait) * time.Second
		if wait <= 0 {
			wait = 60 * time.Second
		}
		limit := b.Limit
		if limit <= 0 {
			limit = 10
		}
		msgs, got := s.pluginNext(n, wait, limit)
		if !got {
			writeJSON(w, 200, map[string]any{"continue": false, "waited": b.Wait})
			return
		}
		writeJSON(w, 200, map[string]any{
			"continue": true,
			"waited":   b.Wait,
			"messages": msgs,
		})
	})

	mux.HandleFunc("/api/send", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, 405, map[string]any{"error": "POST only"})
			return
		}
		if !s.checkSecret(r) {
			writeJSON(w, 401, map[string]any{"error": "cluster secret required"})
			return
		}
		var b struct {
			From   string `json:"from"`
			To     any    `json:"to"`
			Body   string `json:"body"`
			Thread string `json:"thread"`
		}
		if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
			writeJSON(w, 400, map[string]any{"error": "bad json"})
			return
		}
		if strings.TrimSpace(b.From) == "" {
			writeJSON(w, 400, map[string]any{"error": `missing "from" (your addr node/name)`})
			return
		}
		targets := parseTargets(b.To)
		if len(targets) == 0 {
			writeJSON(w, 400, map[string]any{"error": `missing "to" (a peer name or an array)`})
			return
		}
		if b.Body == "" {
			writeJSON(w, 400, map[string]any{"error": `missing "body"`})
			return
		}
		// 身份 = 显式 from(跨机地址 node/name); 集群密钥另走 X-Agentlink-Secret 传输鉴权。
		from := strings.TrimSpace(b.From)
		senderNode, fromName := s.parseAddr(from, "local")
		// 发送者必须在目录(防未注册节点冒用发信) + role 允许(agent/admin 可发信)
		// 目标未登记整批拒绝零投递; 已登记即入对方待送达队列(不看在线)。
		if !s.canSend(senderNode, fromName) {
			writeJSON(w, 403, map[string]any{"error": "forbidden: sender not registered or role cannot send"})
			return
		}
		msgs, err := s.fanout(senderNode, fromName, targets, b.Body, b.Thread)
		if err != nil {
			writeJSON(w, 404, map[string]any{"error": err.Error()})
			return
		}
		tos := make([]string, len(msgs))
		for i, m := range msgs {
			tos[i] = m.To
		}
		writeJSON(w, 200, map[string]any{"thread": msgs[0].Thread, "to": tos, "count": len(msgs)})
	})

	return mux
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
	log.Printf("agentlink relay (go) listening on %s (secret: %v, state: %s)", addr, secret != "", s.statePath)
	if err := http.ListenAndServe(addr, s.handler()); err != nil {
		log.Fatal(err)
	}
}
