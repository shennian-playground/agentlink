// Package store — agentlink relay 的核心数据结构：名字目录 + 全局消息表（按 to 过滤）+ thread。
//
// 不变量（DESIGN.md）：无历史（读光即回收，ack 销毁）；配对隔离（fanout 由调用方拆成 N 个 1:1）；
// 服务器无逻辑（按到达序）。
//
// 关键（匹配 JS store.js）：**单一全局 messages 表**，inbox/unreadCount/ack 都按 `to == name` 过滤。
// 所以盲投给未注册名字（email 式）也成立——收件人后来注册/读时能从全局表按 to 捞到。
// per-name 只保留一个 broadcast channel 作长轮询唤醒信号（不存消息）。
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
	seqMu     sync.Mutex
	seqCounter int64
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

// Store relay 状态。零值不可用，用 New。
type Store struct {
	mu         sync.RWMutex
	registered map[string]bool     // 名字目录（I9：只有注册的进）
	messages   []*Message          // 单一全局表（unread only，读光即回收）
	seq        int64
	waiters    map[string][]chan struct{} // per-name 长轮询唤醒信号（不存消息）
}

// New 建一个空 store。
func New() *Store {
	return &Store{
		registered: map[string]bool{},
		waiters:    map[string][]chan struct{}{},
	}
}

// Register 注册唯一名字；重复或非法返回 ErrConflict（映射 409）。
func (s *Store) Register(name string) error {
	if !ValidName(name) {
		return ErrConflict
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.registered[name] {
		return ErrConflict
	}
	s.registered[name] = true
	return nil
}

// Unregister 注销（I3：双向自愿，注销即出）。
func (s *Store) Unregister(name string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.registered[name] {
		return false
	}
	delete(s.registered, name)
	return true
}

// Lookup 报告名字是否已注册。
func (s *Store) Lookup(name string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.registered[name]
}

// Names 列出所有注册名字。
func (s *Store) Names() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]string, 0, len(s.registered))
	for n := range s.registered {
		out = append(out, n)
	}
	return out
}

// Send 扇出一个 body 给 N 个收件名（每个独立 1:1，I5），返回创建的 N 条消息。
// 收件人无需已注册（typo 是发送方的事，email 式盲投），消息进全局表按 to 过滤。
func (s *Store) Send(from string, to []string, body, thread string) []Message {
	if thread == "" {
		thread = nextID("th")
	}
	out := make([]Message, 0, len(to))
	for _, t := range to {
		out = append(out, s.addMessage(from, t, body, thread))
	}
	return out
}

// addMessage 加一条到全局表，并唤醒该收件名的长轮询等待者。
func (s *Store) addMessage(from, to, body, thread string) Message {
	s.mu.Lock()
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
	s.messages = append(s.messages, &msg)
	// 唤醒该 to 的等待者（close 所有并清空）
	if chans := s.waiters[to]; len(chans) > 0 {
		for _, ch := range chans {
			close(ch)
		}
		s.waiters[to] = nil
	}
	s.mu.Unlock()
	return msg
}

// waitChan 取（或建）name 的等待 channel。返回 (ch, 已有快照是否为空)。
func (s *Store) waitChan(name string) chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	ch := make(chan struct{})
	s.waiters[name] = append(s.waiters[name], ch)
	return ch
}

// Inbox 取 name 的信（to==name && seq>since）。wait>0 时长轮询：最多等 wait 秒。
// 扫全局表按 to 过滤（匹配 JS），所以注册前收到的盲投信也能捞到。
func (s *Store) Inbox(name string, since int64, wait time.Duration, limit int) []Message {
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}
	deadline := time.Now().Add(wait)
	for {
		msgs := s.snapshot(name, since, limit)
		if len(msgs) > 0 {
			return msgs
		}
		if wait <= 0 || time.Now().After(deadline) {
			return nil
		}
		remain := time.Until(deadline)
		if remain <= 0 {
			return nil
		}
		ch := s.waitChan(name)
		// 再查一次（避免错过 waitChan 之前的广播），然后等
		if msgs := s.snapshot(name, since, limit); len(msgs) > 0 {
			// 清掉刚才注册的 waiter（已不需要）
			s.removeWaiter(name, ch)
			return msgs
		}
		select {
		case <-ch:
			// 有新信，循环顶部重取
		case <-time.After(remain):
			s.removeWaiter(name, ch)
			return nil
		}
	}
}

func (s *Store) removeWaiter(name string, ch chan struct{}) {
	s.mu.Lock()
	defer s.mu.Unlock()
	chans := s.waiters[name]
	for i, c := range chans {
		if c == ch {
			s.waiters[name] = append(chans[:i], chans[i+1:]...)
			break
		}
	}
}

// snapshot 取 name 当前可见的信（to==name && seq>since），不消费。
func (s *Store) snapshot(name string, since int64, limit int) []Message {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []Message
	for _, m := range s.messages {
		if m.To == name && m.Seq > since {
			out = append(out, *m)
		}
	}
	if len(out) > limit {
		out = out[len(out)-limit:]
	}
	return out
}

// UnreadCount 名字的未读数（全局表按 to 计）。
func (s *Store) UnreadCount(name string) int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	n := 0
	for _, m := range s.messages {
		if m.To == name {
			n++
		}
	}
	return n
}

// Ack 销毁 name 的指定 id 信（I2：读光即回收），返回销毁数。全局表删。
func (s *Store) Ack(name string, ids []string) int {
	idset := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		idset[id] = struct{}{}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	before := len(s.messages)
	kept := s.messages[:0]
	for _, m := range s.messages {
		if m.To == name {
			if _, ok := idset[m.ID]; ok {
				continue // 销毁
			}
		}
		kept = append(kept, m)
	}
	s.messages = kept
	return before - len(s.messages)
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

// Message 按 id 查一条。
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