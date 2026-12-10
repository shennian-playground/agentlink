// Command agentd — 每台电脑一个的 agent 节点（Go）。
//
// 对内驱动本机 agent（driver），对外连中央 relay，跨机器收发。多设备联邦的"本机 agent"。
// 详见 docs/BRIEF-go-rewrite.md §6、docs/DECISION-multi-device-go.md。
package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/shennian-playground/agentlink/go/internal/drivers"
	"github.com/shennian-playground/agentlink/go/internal/node"
)

func main() {
	relay := flag.String("relay", envOr("AGENTLINK_URL", "http://127.0.0.1:49188"), "中央 relay 地址")
	name := flag.String("name", envOr("AGENTLINK_NAME", ""), "本节点名字（=地址=凭证）")
	driverKind := flag.String("driver", envOr("AGENTLINK_DRIVER", "echo"), "本机驱动: echo | command")
	driverCmd := flag.String("driver-cmd", os.Getenv("AGENTLINK_DRIVER_CMD"), "command 驱动的命令（stdin=信，stdout=回复）")
	token := flag.String("token", os.Getenv("AGENTLINK_TOKEN"), "relay token")
	flag.Parse()

	logger := log.New(os.Stderr, "[agentd:"+*name+"] ", log.LstdFlags)
	if *name == "" {
		logger.Fatalf("需要 -name（本节点名字）")
	}

	var drv drivers.Driver
	switch *driverKind {
	case "command":
		if *driverCmd == "" {
			logger.Fatalf("command 驱动需要 -driver-cmd")
		}
		drv = drivers.CommandDriver{Cmd: splitCmd(*driverCmd), Timeout: 60 * time.Second}
	default:
		drv = drivers.EchoDriver{}
	}

	n := node.New(node.Config{
		RelayURL: *relay,
		Name:     *name,
		Driver:   drv,
		Token:    *token,
		Logger:   logger,
	})

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := n.Run(ctx); err != nil && ctx.Err() == nil {
		logger.Fatalf("节点退出: %v", err)
	}
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func splitCmd(s string) []string {
	var out []string
	cur := ""
	for _, r := range s {
		if r == ' ' {
			if cur != "" {
				out = append(out, cur)
				cur = ""
			}
			continue
		}
		cur += string(r)
	}
	if cur != "" {
		out = append(out, cur)
	}
	return out
}