# agentlink Go 重构

生产实现的 Go 版本：**跨设备 agent 联邦**。两个二进制：

- **`relay`** — 跨机器联邦中枢（中央，监听 `0.0.0.0`）。单机 HTTP API 与现有 JS relay **1:1 兼容**（现有 MCP 客户端/Pi daemon/JS 测试直接能用）。
- **`agentd`** — 每台电脑一个的 **agent 节点**。对内驱动本机 agent（Pi/dsh/CC），对外连 relay，跨机器收发。

架构决策见 `../docs/DECISION-multi-device-go.md`，完整 brief 见 `../docs/BRIEF-go-rewrite.md`。

## 编译

```bash
cd go
go build -o relay  ./cmd/relay
go build -o agentd ./cmd/agentd
# 或一把： go build ./...
```

Go 1.21+，只用标准库（`net/http`），零第三方依赖。

## 跑中枢（relay）

```bash
# 单机兜底（无鉴权，本机玩）
./relay -host 127.0.0.1 -port 49188

# 多设备联邦（强制鉴权：所有 /api/* /hook/* 要 x-relay-token）
AGENTLINK_TOKEN=mysecret ./relay -host 0.0.0.0 -port 49188
```

环境变量：`AGENTLINK_ADMIN`（admin token，启用 `/api/all`）、`AGENTLINK_TOKEN`（relay token，多设备强制鉴权）。

## 跑节点（agentd）

每台机器起一个，连同一个 relay：

```bash
# 机器A
./agentd -relay http://<relay-host>:49188 -name alice -driver echo -token mysecret

# 机器B
./agentd -relay http://<relay-host>:49188 -name bob   -driver echo -token mysecret
```

- `-name`：本节点对外名字（= 地址 = 凭证）。
- `-driver`：本机驱动。`echo`（回声，测试）| `command`（把信 body 喂给 `-driver-cmd` 的 stdin，stdout 当回复）。
- `-token`：relay token（多设备必带）。

环境变量等价：`AGENTLINK_URL` / `AGENTLINK_NAME` / `AGENTLINK_DRIVER` / `AGENTLINK_DRIVER_CMD` / `AGENTLINK_TOKEN`。

## 跨设备收发（联邦）

多台机器的 agentd 连同一个 relay，各注册名字、long-poll，relay 按 name 路由（星型）。任一名字给另一名字发信，信跨机器到目标节点，目标节点 driver 跑一轮、回信。

```bash
# 任一台机器上，给 bob 发信（bob 在另一台机器的 agentd 上）
curl -X POST http://<relay>:49188/api/send \
  -H 'authorization: Bearer alice' -H 'x-relay-token: mysecret' \
  -H 'content-type: application/json' \
  -d '{"to":"bob","body":"跨机器你好"}'
# bob 节点的 driver 收到、跑一轮、回信给 alice
```

## 单机 HTTP API（1:1 兼容）

`relay` 的 `/api/*`、`/hook/*`、`/mcp` 与现有 JS relay 完全一致——现有 MCP 客户端、Pi daemon、JS 测试无需改动即可连 Go relay。端点清单见 `../docs/BRIEF-go-rewrite.md` §3。

## 测试

```bash
cd go
go test ./... -race
```

覆盖：单机 HTTP API（8）+ MCP（5）+ 跨节点联邦（2）+ token 门禁（2）= 17 条，全绿。

## 本地驱动（Pi/dsh）

`agentd` 的 `-driver command` 可接任意 stdin→stdout 程序当本机 agent。Pi/dsh 的专用适配（复用现有 JS，Pi SDK 是 JS、dsh 是 Node）通过子进程 + stdio JSON 接入（brief §6），当前 `echo`/`command` 已可验证节点循环。

## 不变量

DESIGN.md 八条一条不破（服务器只投递/无历史/双向自愿/配对隔离/无逻辑/上下文私产/注册式目录/名字即地址）。