// Command relay — agentlink 跨机器联邦中枢（Go）。
//
// 单机 HTTP API 1:1 兼容现有 JS relay（src/server.js）；多设备联邦（节点注册/跨机器
// 投递/鉴权）在此基础上扩展。详见 docs/BRIEF-go-rewrite.md。
package main

import (
	"flag"
	"log"
	"net/http"
	"os"

	"github.com/shennian-playground/agentlink/go/internal/hub"
	"github.com/shennian-playground/agentlink/go/internal/store"
)

func main() {
	host := flag.String("host", "0.0.0.0", "监听地址（多设备联邦默认 0.0.0.0）")
	port := flag.String("port", "49188", "监听端口")
	admin := flag.String("admin", os.Getenv("AGENTLINK_ADMIN"), "admin token（启用 /api/all 等）")
	relayToken := flag.String("token", os.Getenv("AGENTLINK_TOKEN"), "relay token（节点/联邦鉴权；多设备默认要求）")
	flag.Parse()

	logger := log.New(os.Stderr, "[relay] ", log.LstdFlags)
	st := store.New()
	h := hub.New(st, hub.Options{
		AdminToken: *admin,
		RelayToken: *relayToken,
		Logger:     logger,
	})

	addr := *host + ":" + *port
	logger.Printf("agentlink relay (Go) 监听 %s", addr)
	srv := &http.Server{Addr: addr, Handler: h.Handler()}
	if err := srv.ListenAndServe(); err != nil {
		logger.Fatalf("relay 退出: %v", err)
	}
}