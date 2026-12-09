// Package drivers — agentd 的本地驱动接口 + 基础实现。
//
// 每台机器的 agentd 对内驱动本机 agent（Pi/dsh/CC）。本包定义 Driver 接口；Pi/dsh 适配
// 保留 JS（Pi SDK 是 JS、dsh 是 Node），通过子进程 + stdio JSON 行协议被 Go 调用（见 js.go）。
// 这里先给 echo / command 两个纯 Go 驱动，用于验证节点循环（不依赖 JS）。
package drivers

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

// InjectRequest 一次投递请求。
type InjectRequest struct {
	From string `json:"from"`
	Body string `json:"body"`
}

// InjectResult 一次投递结果。
type InjectResult struct {
	Reply string `json:"reply"`
}

// Driver 一个本机 agent 驱动：把信投给它跑一轮，拿回复。
type Driver interface {
	// Name 驱动名（"echo" | "command" | "pi" | "dsh" | ...）。
	Name() string
	// Inject 投一轮。ctx 超时由调用方控。
	Inject(ctx context.Context, req InjectRequest) (InjectResult, error)
}

// EchoDriver 回声驱动（测试/演示用）：回复 "echo: <body>"。
type EchoDriver struct{}

func (EchoDriver) Name() string { return "echo" }
func (EchoDriver) Inject(_ context.Context, req InjectRequest) (InjectResult, error) {
	return InjectResult{Reply: fmt.Sprintf("echo: %s", req.Body)}, nil
}

// CommandDriver 命令驱动：把信 body 作为 stdin 喂给一个命令，stdout 当回复。
// 灵活：任何能读 stdin 写 stdout 的程序都能当一个 agent 驱动。
type CommandDriver struct {
	Cmd      []string      // 命令 + 参数
	Timeout  time.Duration // 单次超时（默认 60s）
}

func (c CommandDriver) Name() string {
	if len(c.Cmd) > 0 {
		return "command:" + c.Cmd[0]
	}
	return "command"
}

func (c CommandDriver) Inject(ctx context.Context, req InjectRequest) (InjectResult, error) {
	if len(c.Cmd) == 0 {
		return InjectResult{}, fmt.Errorf("command driver: no cmd configured")
	}
	timeout := c.Timeout
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.Cmd[0], c.Cmd[1:]...)
	cmd.Stdin = strings.NewReader(req.Body)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	if err := cmd.Run(); err != nil {
		return InjectResult{}, fmt.Errorf("command %s failed: %v (out: %s)", c.Cmd[0], err, out.String())
	}
	return InjectResult{Reply: strings.TrimSpace(out.String())}, nil
}