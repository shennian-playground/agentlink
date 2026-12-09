// Package node — agentd 节点核心：连中央 relay，注册本机名字，long-poll 收信，
// 投给本机 Driver 跑一轮，需要时经 relay 回信。
//
// 这是"每台电脑一个 agent"的那个 agent（docs/DECISION-multi-device-go.md）。
// 多设备联邦（基本形）：多台机器的 agentd 都连同一个 relay，各注册名字、long-poll，
// relay 按 name 路由——星型，天然跨机器。详见 docs/BRIEF-go-rewrite.md §4。
package node

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/shennian-playground/agentlink/go/internal/drivers"
)

// Config agentd 配置。
type Config struct {
	RelayURL string            // 中央 relay 地址（跨机器）
	Name     string            // 本节点对外名字（= 地址 = 凭证）
	Driver   drivers.Driver    // 本机驱动
	Token    string            // relay token（联邦鉴权；可选）
	PollWait int               // long-poll wait 秒（默认 25）
	Logger   *log.Logger
}

// Node 一个 agentd 节点。
type Node struct {
	cfg    Config
	client *http.Client
	log    *log.Logger
}

func New(cfg Config) *Node {
	if cfg.PollWait <= 0 {
		cfg.PollWait = 25
	}
	lg := cfg.Logger
	if lg == nil {
		lg = log.New(io.Discard, "", 0)
	}
	return &Node{cfg: cfg, client: &http.Client{Timeout: time.Duration(cfg.PollWait+20) * time.Second}, log: lg}
}

func (n *Node) url(path string) string { return strings.TrimRight(n.cfg.RelayURL, "/") + path }

func (n *Node) do(ctx context.Context, method, path string, body any) (int, map[string]any, error) {
	var rdr *bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = bytes.NewReader(b)
	} else {
		rdr = bytes.NewReader(nil)
	}
	req, err := http.NewRequestWithContext(ctx, method, n.url(path), rdr)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("content-type", "application/json")
	if n.cfg.Name != "" {
		req.Header.Set("authorization", "Bearer "+n.cfg.Name)
	}
	if n.cfg.Token != "" {
		req.Header.Set("x-relay-token", n.cfg.Token)
	}
	resp, err := n.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	var m map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&m)
	return resp.StatusCode, m, nil
}

// Enroll 在 relay 注册本节点名字（幂等）。
func (n *Node) Enroll(ctx context.Context) error {
	code, _, err := n.do(ctx, http.MethodPost, "/api/register", map[string]any{"name": n.cfg.Name})
	if err != nil {
		return err
	}
	if code == 200 || code == 409 { // 409 = 已注册（幂等）
		n.log.Printf("节点 %s 已就绪（relay %s）", n.cfg.Name, n.cfg.RelayURL)
		return nil
	}
	return fmt.Errorf("register %s: HTTP %d", n.cfg.Name, code)
}

// Run 主循环：long-poll /hook/next，信到 → 投给 driver → 可选回信。ctx 取消即退。
func (n *Node) Run(ctx context.Context) error {
	if err := n.Enroll(ctx); err != nil {
		return err
	}
	n.log.Printf("收信循环启动（%s @ %s，driver=%s）", n.cfg.Name, n.cfg.RelayURL, n.cfg.Driver.Name())
	for {
		select {
		case <-ctx.Done():
			n.log.Printf("节点 %s 退出", n.cfg.Name)
			return ctx.Err()
		default:
		}
		msgs, err := n.pollOnce(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			n.log.Printf("poll 出错（relay 没起？）2s 后重试: %v", err)
			sleepCtx(ctx, 2*time.Second)
			continue
		}
		for _, m := range msgs {
			n.handle(ctx, m)
		}
	}
}

// pollOnce 长轮询一次。返回信列表（空 = 超时无信）。
func (n *Node) pollOnce(ctx context.Context) ([]map[string]any, error) {
	body := map[string]any{"wait": n.cfg.PollWait, "limit": 5}
	code, resp, err := n.do(ctx, http.MethodPost, "/hook/next", body)
	if err != nil {
		return nil, err
	}
	if code == 204 {
		return nil, nil
	}
	if code != 200 {
		return nil, fmt.Errorf("hook/next HTTP %d", code)
	}
	if c, _ := resp["continue"].(bool); !c {
		return nil, nil
	}
	switch v := resp["messages"].(type) {
	case []any:
		out := make([]map[string]any, 0, len(v))
		for _, e := range v {
			if m, ok := e.(map[string]any); ok {
				out = append(out, m)
			}
		}
		return out, nil
	case map[string]any:
		return []map[string]any{v}, nil
	}
	return nil, nil
}

// handle 投一封信给本机 driver，跑一轮，把回复经 relay 回信给发件人。
func (n *Node) handle(ctx context.Context, m map[string]any) {
	from, _ := m["from"].(string)
	body, _ := m["body"].(string)
	n.log.Printf("收到信 from=%s → 投给 %s", from, n.cfg.Driver.Name())
	res, err := n.cfg.Driver.Inject(ctx, drivers.InjectRequest{From: from, Body: body})
	if err != nil {
		n.log.Printf("driver 出错: %v", err)
		return
	}
	// 回信给发件人（经 relay）。reply 空则不回。
	if strings.TrimSpace(res.Reply) != "" {
		_, _, err := n.do(ctx, http.MethodPost, "/api/send", map[string]any{"to": from, "body": res.Reply})
		if err != nil {
			n.log.Printf("回信失败: %v", err)
		} else {
			n.log.Printf("已回信给 %s", from)
		}
	}
}

func sleepCtx(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}