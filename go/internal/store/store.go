// Package store — agentlink relay 的核心数据结构：名字目录 + 邮箱 + thread。
//
// 不变量（DESIGN.md）：无历史（读光即回收是调用方职责，store 只按 seq 过滤）；
// 配对隔离（fanout 由调用方拆成 N 个 1:1，store 只存 to=单个名字）；服务器无逻辑（按到达序）。
//
// 并发：每名字一个 mailbox，长轮询用 broadcast channel + select/timeout（禁 busy-wait）。
package store

import (
	"errors"
	"regexp"
	"sync"
	"time"
)

// ErrConflict 对应 JS relay 的 409（重复注册 / 非法名）。
var ErrConflict = errors.New("name conflict")

// NAME_RE 照抄 JS：^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$ —— 不允许冒号。
var nameRE = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)

// ValidName 报告 name 是否合法。
func ValidName(name string) bool { return nameRE.MatchString(name) }

// Message 一封信。to 是单个收件名（配对隔离）。
type Message struct {
	Seq    int64  `json:"seq"`
	ID     string `json:"id"`
	TS     string `json:"ts"`
	From   string `json:"from"`
	To     string `json:"to"`
	Thread string `json:"thread"`
	Body   string `json:"body"`
}

var (
	seqCounter int64
	seqMu      sync.Mutex
	idCounter  int64
)

func nextSeq() int64 {
	seqMu.Lock()
	defer seqMu.Unlock()
	seqCounter++
	return seqCounter
}

func nextID(prefix string) string {
	seqMu.Lock()
	defer seqMu.Unlock()
	idCounter++
	return prefix + time.Now().UTC().Format("060102150405") + "-" + itoa(idCounter)
}

func itoa(n int64) string {
	if n == 0 {
		return "0"
	}
	var buf [24]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}

func nowIso() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

// mailbox 一个名字的信箱 + 长轮询广播。
type mailbox struct {
	mu       sync.Mutex
	messages []Message
	changed  chan struct{} // 新信到达时 close 并换新，唤醒所有等待者
}

func newMailbox() *mailbox {
	return &mailbox{changed: make(chan struct{})}
}

// broadcast 唤醒所有长轮询等待者。
func (mb *mailbox) broadcast() {
	close(mb.changed)
	mb.changed = make(chan struct{})
}

// waitChanged 返回当前的 changed channel（等待者 select 它）。
func (mb *mailbox) waitChanged() chan struct{} {
	mb.mu.Lock()
	defer mb.mu.Unlock()
	return mb.changed
}

// Store relay 状态。零值不可用，用 New。
type Store struct {
	mu       sync.RWMutex
	names    map[string]*mailbox // 注册的名字 -> 信箱
	messages []*Message          // 全量（用于 /api/all / message / thread；调用方读光回收）
	seq      int64
}

// New 建一个空 store。
func New() *Store {
	return &Store{names: map[string]*mailbox{}}
}

// Register 注册唯一名字；重复或非法返回 ErrConflict（映射 409）。
func (s *Store) Register(name string) error {
	if !ValidName(name) {
		return ErrConflict
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.names[name]; ok {
		return ErrConflict
	}
	s.names[name] = newMailbox()
	return nil
}

// Unregister 注销（I3：双向自愿，注销即出）。
func (s *Store) Unregister(name string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.names[name]; !ok {
		return false
	}
	delete(s.names, name)
	return true
}

// Lookup 报告名字是否已注册（I9：只有注册的进目录）。
func (s *Store) Lookup(name string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	_, ok := s.names[name]
	return ok
}

// Names 列出所有注册名字。
func (s *Store) Names() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]string, 0, len(s.names))
	for n := range s.names {
		out = append(out, n)
	}
	return out
}

// Send 扇出一个 body 给 N 个收件名（每个独立 1:1，I5），返回创建的 N 条消息。
// 收件人无需已注册（typo 是发送方的事，I9），但只有注册名字可被 lookup。
func (s *Store) Send(from string, to []string, body, thread string) []Message {
	if thread == "" {
		thread = nextID("th")
	}
	out := make([]Message, 0, len(to))
	for _, t := range to {
		msg := s.addMessage(from, t, body, thread)
		out = append(out, msg)
	}
	return out
}

// addMessage 加一条到单个收件名，并唤醒该名字的长轮询等待者。
func (s *Store) addMessage(from, to, body, thread string) Message {
	s.mu.Lock()
	mb := s.names[to]
	s.seq++
	seq := s.seq
	msg := Message{
		Seq:    seq,
		ID:     nextID("msg"),
		TS:     nowIso(),
		From:   from,
		To:     to,
		Thread: thread,
		Body:   body,
	}
	// 存进全量（供 message/thread/all 查）
	s.messages = append(s.messages, &msg)
	s.mu.Unlock()

	// 若收件人已注册，投进信箱并广播
	if mb != nil {
		mb.mu.Lock()
		mb.messages = append(mb.messages, msg)
		mb.broadcast()
		mb.mu.Unlock()
	}
	return msg
}

// Inbox 取 name 的信（seq > since）。wait>0 时长轮询：最多等 wait 秒，有新信立即返回。
func (s *Store) Inbox(name string, since int64, wait time.Duration, limit int) []Message {
	if limit <= 0 {
		limit = 100
	}
	deadline := time.Now().Add(wait)
	for {
		s.mu.RLock()
		mb := s.names[name]
		s.mu.RUnlock()
		if mb != nil {
			mb.mu.Lock()
			msgs := filterAfter(mb.messages, since, limit)
			mb.mu.Unlock()
			if len(msgs) > 0 {
				return msgs
			}
		}
		if wait <= 0 || time.Now().After(deadline) {
			return nil
		}
		// 长轮询：等广播或超时
		if mb == nil {
			// 未注册的名字没信箱，睡一小段避免 busy-wait
			time.Sleep(50 * time.Millisecond)
			continue
		}
		ch := mb.waitChanged()
		remain := time.Until(deadline)
		if remain <= 0 {
			return nil
		}
		select {
		case <-ch:
			// 有新信，循环顶部重取
		case <-time.After(remain):
			return nil
		}
	}
}

// Next 是 /hook/next 的语义：等最多 wait 秒，返回第一批新信；超时无信返回 nil（映射 204）。
func (s *Store) Next(name string, wait time.Duration, since int64, limit int) []Message {
	return s.Inbox(name, since, wait, limit)
}

func filterAfter(messages []Message, since int64, limit int) []Message {
	var out []Message
	for _, m := range messages {
		if m.Seq > since {
			out = append(out, m)
		}
	}
	if len(out) > limit {
		out = out[len(out)-limit:]
	}
	return out
}

// UnreadCount 名字的未读数。
func (s *Store) UnreadCount(name string) int {
	s.mu.RLock()
	mb := s.names[name]
	s.mu.RUnlock()
	if mb == nil {
		return 0
	}
	mb.mu.Lock()
	defer mb.mu.Unlock()
	return len(mb.messages)
}

// Ack 销毁 name 信箱里指定 id 的信（I2：读光即回收），返回销毁数。
func (s *Store) Ack(name string, ids []string) int {
	s.mu.RLock()
	mb := s.names[name]
	s.mu.RUnlock()
	if mb == nil {
		return 0
	}
	idset := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		idset[id] = struct{}{}
	}
	mb.mu.Lock()
	defer mb.mu.Unlock()
	kept := mb.messages[:0]
	n := 0
	for _, m := range mb.messages {
		if _, ok := idset[m.ID]; ok {
			n++
			continue
		}
		kept = append(kept, m)
	}
	mb.messages = kept
	return n
}

// All 全量消息（admin /api/all）。limit<=0 默认 500。
func (s *Store) All(limit int) []Message {
	if limit <= 0 {
		limit = 500
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	msgs := s.messages
	if len(msgs) > limit {
		msgs = msgs[len(msgs)-limit:]
	}
	out := make([]Message, 0, len(msgs))
	for _, m := range msgs {
		out = append(out, *m)
	}
	return out
}

// Message 按 id 查一条（全量里查，不限于信箱）。
func (s *Store) Message(id string) *Message {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, m := range s.messages {
		if m.ID == id {
			cp := *m
			return &cp
		}
	}
	return nil
}

// Thread 按 thread id（或任一消息 id）查整条 thread。
func (s *Store) Thread(idOrMsg string) []Message {
	s.mu.RLock()
	defer s.mu.RUnlock()
	tid := idOrMsg
	for _, m := range s.messages {
		if m.ID == idOrMsg {
			tid = m.Thread
			break
		}
	}
	var out []Message
	for _, m := range s.messages {
		if m.Thread == tid {
			out = append(out, *m)
		}
	}
	return out
}