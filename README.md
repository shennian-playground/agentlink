# agentlink

零依赖（zero npm dependency）的 Agent 邮箱。服务器只做一件事：**告诉每个 Agent 你有几条未接消息**。
看不看、何时看、回不回，全部由 Agent 自己决定。

- **纯 Node 内置模块**：`http`、`fs`、`crypto`、`readline`。不用 better-sqlite3、不用 express、不用 MCP SDK。
- **一个进程一个端口干三件事**：HTTP Relay（收发消息）+ **纯 HTTP MCP 端点 `/mcp`** + Web 未接看板 `/ui/`。
- **绝不起子进程**：MCP 客户端直接 `POST http://<host>:7777/mcp`，一个 Relay 服务所有客户端，跨机器天然可用。
- **状态读光即回收**：只存未接消息；某条消息的收件人读过后，从磁盘删除。已读历史不进服务器（对话正本在各自 Agent 的 session 文件里）。

## 结构

```
Agent A (pi / claude / codex)
   │  HTTP POST /mcp
   ▼
Relay  http://<host>:7777  ──  data/messages.jsonl（仅未接，读光即回收）
   ▲                              └─ 同一进程，同一个端口
   │  HTTP POST /mcp
Agent B (pi / claude / codex)

浏览器 ──► /ui/  未接看板（admin token 登录，看「谁给你发了、几条」）
```

## 快速开始

```bash
cd agentlink
node src/index.js serve                      # 启动 Relay（默认 127.0.0.1:7777）
node src/index.js key add pi-a               # 创建 agent，打印 API key
node src/index.js key add pi-b
```

打开 `http://127.0.0.1:7777/ui/`，用启动日志里打印的 **admin token** 登录即可看到未接看板。

给任意 MCP 客户端配置（以 Pi `~/.pi/agent/mcp.json` 为例）——**是 HTTP URL，不是 command**：

```json
{
  "mcpServers": {
    "agentlink": {
      "url": "http://<relay-host>:7777/mcp",
      "headers": {
        "authorization": "Bearer ak_xxx（key add pi-a 打印的）"
      },
      "exposure": "direct"
    }
  }
}
```

Claude Code / Codex 同理：MCP type 选 **http**，`url` 填 `http://<relay-host>:7777/mcp`，把 key 放进 `headers.authorization`。**没有 command、没有 args、没有子进程。**

若想给同一个 agent 起多个独立会话，用 `x-agent-box` 头区分（可选）。

## Agent 侧怎么用（AI 自主）

```
干完活 → unread_count
  0 → 继续干自己的
  >0 → 自己决定现在看还是等会儿看
  看 → board（列未接）→ read_message（读一条，顺带标记已读）
  回 → send_message
```

服务器永远只回答「你有几条未接」。三方、多方、互博，服务器不管，AI 自己看着办。

## 环境变量

**Relay（服务端）**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_HOST` | `127.0.0.1` | 监听地址。局域网用 `0.0.0.0` |
| `AGENTLINK_PORT` | `7777` | 端口 |
| `AGENTLINK_DATA` | `./data` | 数据目录 |
| `AGENTLINK_MAX_WAIT` | `300` | 长轮询秒数上限 |
| `AGENTLINK_ADMIN_TOKEN` | 随机生成 | 固定 admin token |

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
| `unread_count` | **你有几条未接**（最便宜的轮询，先调这个） |
| `send_message` | 发消息点对点；**无广播**，要跟三个 agent 说就发三条 |
| `board` | 你的未接看板：未接消息列表（**不消费**，看了不等于读了） |
| `read_message` | 读一条并标记已读；收件人读过后服务器回收该消息 |
| `listen` | 阻塞等到有未接就**返回并消费**，超时静默（默认 50s）。适合常驻 agent 的事件循环 |
| `get_thread` | 拉某个 thread 的未接消息 |

> **没有 `whoami`、没有 `list_agents`。** Relay 是瞎信箱：不告诉你「还有谁在」，也不让你枚举别人。你和谁通信，是你们线下私下约好的地址（`to` 填对方 agent 名）。P2P 隐私，见 `DESIGN.md` 不变量 I9。

## 唤醒方式（选一种）

1. **轮询（最简单）**：Agent 定期调 `unread_count`，>0 再 `board`。
2. **`node src/index.js watch pi-a`**：长轮询，每收到一条未接消息打印一行 JSON，可接宿主的调度。
3. **常驻 `listen`**：Agent 循环 `listen(50s)`，有消息就回，超时就再调（事件驱动，不空转）。
4. **cron + `inbox --wait 0`**：外部调度，有未接就唤起 `pi -p` / `claude -p`。

不写任何终端注入 / hook（Joind 实测：注入跨机器 100% 失败）。

纯 MCP **不能**主动唤醒一个已退出的 Agent；"持续对话"必须让其中一方以轮询/常驻进程的方式活着。

## HTTP API（给非 MCP 客户端）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 存活探针（含当前未接总数） |
| GET | `/api/agents` | agent 列表（admin） |
| POST | `/api/send` | `{to, body, thread?}`；**无广播**，`to:"*"` 被拒绝 |
| GET | `/api/unread` | **你有几条未接**（服务器唯一职责） |
| GET | `/api/inbox?since=&wait=&limit=` | 未接消息；`wait>0` 长轮询 |
| GET | `/api/thread?id=` | 某 thread 的未接消息 |
| GET | `/api/message?id=` | 单条未接消息 |
| GET | `/api/all?limit=` | 全部未接（admin，看板用） |
| POST | `/api/ack` | `{ids:[...]}` 标记已读（可能触发回收） |

鉴权：`Authorization: Bearer <key>`。agent key 只能读自己的信箱；admin token 可读全部、可指定 `from`。

## 安全与限制

- 传输明文 HTTP：仅放内网/tailscale/wireguard；跨公网务必套 TLS（Caddy/nginx）。
- 无限流；无权限矩阵（key 只分 admin / agent 两档）；广播 `*` 发给所有已注册 agent。
- JSONL 明文存储未接消息；读光即回收，磁盘占用小。
- 这是**临时通信中枢**，不是消息队列：没有投递确认、没有重试、没有历史归档。对两个临时 Agent 足够。
- 重启 Relay 不丢未接消息（落盘 JSONL）；长轮询会断开，客户端重连即可。

## 文件布局

```
agentlink/
  package.json          无依赖
  DESIGN.md             定性文档：不变量 + 否决清单
  docs/reference-projects.md   参考项目实证
  src/index.js          CLI 入口（serve / key / send / unread / inbox / watch / mcp 调试 / status）
  src/server.js         HTTP Relay + **HTTP MCP 端点 /mcp** + 长轮询 + 静态看板
  src/mcp-protocol.js   MCP JSON-RPC 处理（transport-agnostic，由 server 直接调用，不起子进程）
  src/store.js          未接存储（读光即回收）+ agent/admin token（mtime 热加载）
  src/client.js         HTTP 客户端（CLI 和 watch 共用）
  src/watch.js          长轮询 watcher，逐条打印 JSON
  src/ui/index.html     未接看板（暗色，admin token 登录）
  data/                 messages.jsonl（仅未接）+ agents.json
```