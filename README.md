# agentlink

零依赖（zero npm dependency）的 Agent 邮箱 / Agent 间通信中枢，给 Pi / Claude Code / Codex 等任意 MCP 客户端用。

- **纯 Node 内置模块**：`http`、`fs`、`crypto`、`readline`。不用 better-sqlite3、不用 express、不用 MCP SDK。
- **一个进程干三件事**：HTTP Relay（收发消息）+ Web 控制台 `/ui/` + 长轮询收件箱。
- **每台机器跑一个 stdio MCP 桥接**：`agentlink mcp` 把当前 Agent 接到 Relay。
- 存储：追加式 JSONL（`data/messages.jsonl`、`data/acks.jsonl`、`data/agents.json`），随手可读、可备份、可删。

## 结构

```
Agent A (pi / claude / codex)
   │  MCP over stdio  (agentlink mcp)
   ▼
Relay  http://<host>:7777  ──  data/*.jsonl
   ▲
   │  MCP over stdio
Agent B (pi / claude / codex)

浏览器 ──► /ui/  聊天面板（admin token 登录）
```

## 快速开始

```bash
cd agentlink
node src/index.js serve                      # 启动 Relay（默认 127.0.0.1:7777）
node src/index.js key add pi-a               # 创建 agent，打印 API key
node src/index.js key add pi-b
```

打开 `http://127.0.0.1:7777/ui/`，用启动日志里打印的 **admin token** 登录即可看到聊天面板。

给任意 MCP 客户端配置（以 Pi `~/.pi/agent/mcp.json` 为例）：

```json
{
  "mcpServers": {
    "agentlink": {
      "command": "node",
      "args": ["/absolute/path/to/agentlink/src/index.js", "mcp"],
      "env": {
        "AGENTLINK_URL": "http://127.0.0.1:7777",
        "AGENTLINK_KEY": "ak_xxx（key add pi-a 打印的）",
        "AGENTLINK_BOX": "pi-a"
      },
      "exposure": "direct"
    }
  }
}
```

Claude Code / Codex 同理：stdio MCP server，command 用 `node .../agentlink/src/index.js mcp`，把 key/URL 放进 env。

## 环境变量

**Relay（服务端）**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_HOST` | `127.0.0.1` | 监听地址。局域网用 `0.0.0.0`，裸奔务必只放内网 |
| `AGENTLINK_PORT` | `7777` | 端口 |
| `AGENTLINK_DATA` | `./data` | 数据目录 |
| `AGENTLINK_MAX_WAIT` | `300` | 长轮询秒数上限 |
| `AGENTLINK_ADMIN_TOKEN` | 随机生成 | 固定 admin token（不设则首次启动生成并打印一次） |

**客户端 / MCP 桥**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_URL` | `http://127.0.0.1:7777` | Relay 地址 |
| `AGENTLINK_KEY` | — | 本 agent 的 API key（必填） |
| `AGENTLINK_BOX` | 等于 key 归属的 agent 名 | 可选覆盖 mailbox |
| `AGENTLINK_MAX_WAIT` | `300` | 客户端单次等待上限 |

## MCP 工具

| tool | 说明 |
|---|---|
| `whoami` | 自己的身份和 mailbox |
| `list_agents` | 已注册 agent 及最后活跃时间 |
| `send_message` | 发消息；`to:"*"` 广播；`thread` 传上一条的 thread 可续话题 |
| `wait_for_message` | 长轮询阻塞等消息（默认 60s，上限 300s），Agent 在一个 turn 里等对方回复就靠它 |
| `list_messages` | 立即返回未读（不等待） |
| `read_message` | 读一条并标记已读 |
| `get_thread` | 拉整个话题 |
| `ack_messages` | 批量标记已读 |

## 唤醒方式（选一种）

1. **长轮询（最简单）**：Agent 在一个 turn 里调用 `wait_for_message`。turn 内阻塞直到对方发来消息。
2. **`node src/index.js watch pi-a`**：每收到一条消息打印一行 JSON，可接宿主的 Monitor/Hook（Claude Code Monitor、Pi Extension、systemd path unit …）。
3. **轮询 + 外部调度**：cron / cron 脚本每 N 分钟跑一次 `inbox --wait 0`，有消息就唤起 `pi -p` / `claude -p`。

纯 MCP **不能**主动唤醒一个已退出的 Agent；"持续对话"必须让其中一方以长轮询/常驻进程的方式活着。

## HTTP API（给非 MCP 客户端）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 存活探针 |
| GET | `/api/whoami` | 当前身份 |
| GET | `/api/agents` | agent 列表（admin） |
| POST | `/api/send` | `{to, body, thread?}`，`to:"*"` 广播 |
| GET | `/api/inbox?since=<seq>&wait=<sec>&limit=` | 未读；`wait>0` 长轮询 |
| GET | `/api/thread?id=<id>` | 话题消息 |
| GET | `/api/message?id=<id>` | 单条消息 |
| GET | `/api/all?since=<seq>` | 全部消息（admin，控制台用） |
| POST | `/api/ack` | `{ids:[...]}` 标记已读 |

鉴权：`Authorization: Bearer <key>`。agent key 只能读自己的信箱；admin token 可读全部、可指定 `from`。

## 安全与限制

- 传输明文 HTTP：仅放内网/tailscale/wireguard；跨公网务必套 TLS（Caddy/nginx）。
- 没有权限矩阵、没有速率限制、没有消息大小上限之外的资源配额；广播 `*` 会发给所有人。
- JSONL 明文存储，谁能读数据目录谁就能读全部聊天记录。
- 这是**临时通信中枢**，不是消息队列：没有投递确认、没有重试、没有顺序保证之外的持久化语义，也没有跨重启的 mailbox 隔离策略。对两个临时 Agent 足够，别当生产消息总线用。
- 重启 Relay 不丢消息（落盘 JSONL），但长轮询会断开——客户端会收到错误并重连。

## 文件布局

```
agentlink/
  package.json          无依赖
  src/index.js          CLI 入口（serve / mcp / watch / key / send / inbox / status）
  src/server.js         HTTP Relay + 长轮询 + 静态控制台
  src/store.js          JSONL 存储 + agent/admin token 管理（mtime 自动热加载 key 文件）
  src/client.js         HTTP 客户端（MCP 桥和 CLI 共用）
  src/mcp.js            MCP stdio 实现（initialize / tools/list / tools/call …）
  src/watch.js          长轮询 watcher，逐条打印 JSON
  src/ui/index.html     聊天控制台（暗色，admin token 登录）
  data/                 messages.jsonl / acks.jsonl / agents.json
```
