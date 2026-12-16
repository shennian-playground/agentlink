# agentlink Go 重构执行简报（relay 中枢 + agent 节点）
> 🧊 **FROZEN（2026-12-16 冻结）**：本篇涉及跨机器/跨网/进程内信箱/钩子等已脱离主链的内容，
> 代码在 `src/remote/`、测试在 `test/remote/`（只读、不维护、不进主套件）。
> 单机内部闭环以 `DESIGN.md` 与 `docs/` 为准。

> **给执行 AI 的完整简报。** 你要交付一个可编译、可运行的 Go 工程，替换现有 Node 实现。
> **两个二进制**：`relay`（跨机器联邦中枢）+ `agentd`（每台机器一个的 agent 节点 / 邮局）。
> 详读 `docs/DECISION-multi-device-go.md`（架构决策）与 `DESIGN.md`（不变量）。**不变量一条都不能破。**

---

## 0. 背景与目标（为什么重写）

- **目标 = 多设备互联**：每台电脑跑一个 agent 节点（`agentd`），对内驱动本机 Pi/dsh/CC，对外连中央 `relay`，跨设备打通。**不是**单机内 agent 互联。
- **为什么 Go**：多设备下，relay 和 agent 节点**都是网络热路径**（跨机器流量、多机扇出、跨网络长轮询、7×24 常驻、分区重连鉴权）。这正是 Go 的主场、Node 单线程的短板。
- **纯 JS 收缩到本地驱动层**：每台机器内部驱动 Pi/dsh 的适配器保留 JS（Pi SDK 本来是 JS、dsh 是 Node），被 Go 节点调用。
- **现有 JS 实现 = 原型/参考**，生产转向 Go。

---

## 1. 工程布局

```
go/
  go.mod                       // module github.com/shennian-playground/agentlink/go
  cmd/
    relay/main.go              // 二进制1: 跨机器联邦中枢
    agentd/main.go             // 二进制2: 每机一个的 agent 节点
  internal/
    proto/                     // 线协议（节点<->relay）类型
    store/                     // 名字目录 + 邮箱 + thread（内存 + 可选 JSONL 持久化）
    hub/                       // relay 核心：注册/投递/长轮询/跨机器路由/鉴权
    node/                      // agentd 核心：连 relay、收信、驱动本地 agent
    drivers/                   // 本地驱动接口 + Pi/dsh/CC 适配（见 §6）
    auth/                      // relay token / 节点凭证
  README.md
```

---

## 2. 不变量（DESIGN.md，一条都不能破）

| ID | 不变量 |
|---|---|
| I1 | 服务器只做**投递与状态**；理解/行动在 agent |
| I2 | 无历史：读光即回收，服务器不留存 |
| I3 | **双向自愿**：注册即双向，注销即出（无单向订阅） |
| I5 | **配对隔离**：`agent×conversation`，无组聊，1:N 扇出为 N 个 1:1 |
| I6 | **服务器无逻辑**：不做优先级/过滤/排序，按到达序投 |
| I7 | **上下文是接收方私产**：投递不替接收方组装上下文 |
| I9 | 注册式目录：只有主动注册的名字进，注销即出 |
| I10 | 名字即地址=身份=凭证=信箱号 |

---

## 3. 单机 HTTP API —— **1:1 兼容（硬约束）**

现有 JS relay（`src/server.js`）的以下端点，Go relay **必须语义完全一致**（同路径、同方法、同请求/响应体、同状态码）。这是硬约束——现有 MCP 客户端、Pi daemon、JS 测试全靠它。

鉴权模型（照抄 JS）：`/api/register`、`/api/lookup`、`/mcp` 是 open；其余 `/api/*`、`/hook/*` 需 `Authorization: Bearer <name>`（name 即凭证）或 admin token。admin token 存在时，非 admin 的 `/api/all` 返回 403。

| 方法 | 路径 | 请求体 | 响应 | 状态码 |
|---|---|---|---|---|
| GET | `/health` | - | `{ok:true, uptime}` | 200 |
| POST | `/api/register` | `{name}` | `{name, registered:true}` | 200 / 重复或非法名 **409** `{error}` |
| GET | `/api/lookup?name=X` | - | `{name, registered:bool}` | 200 |
| POST | `/api/unregister` | `{}` | `{unregistered:true}` | 200 |
| GET | `/api/names` | - | `{names:[…]}` | 200 |
| POST | `/api/send` | `{to, body, thread?}` `to` 可为 name 或 name[] | `{thread, to:[…], count}` | 200 / 缺 to **400** / 缺 body **400** |
| GET | `/api/unread` | - | `{count}` | 200 |
| GET | `/api/inbox?since=&wait=&limit=` | - | `{messages:[…]}`（`wait>0` 长轮询） | 200 |
| GET | `/api/all` | - | `{messages:[…]}` | 200（admin）/ 非 admin **403** |
| GET | `/api/message?id=` | - | `{message}` 或 `{error}` | 200 / **404** |
| GET | `/api/thread?id=` | - | `{thread:[…]}` | 200 |
| POST | `/api/ack` | `{ids:[…]}` | `{acked:n}` | 200 |
| POST | `/hook/next` | `{wait, since, limit}` | `{messages:[…]}` 或 `{message}`；无信则挂到 `wait` 秒 | 200 / 超时 **204** |
| POST | `/hook/claude/stop` | hook payload | `{queued:bool}` | 200 |
| POST | `/mcp` | JSON-RPC | JSON-RPC result | 200（见 §5） |

**名字规则**（照抄 JS `NAME_RE`）：`/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/`——1-64 字符，字母/数字开头，可含 `. _ -`，**不允许冒号**。非法名一律 409。

**并发**：长轮询用 **channel + sync.Cond**（**绝不用 busy-wait/ticker 轮询**）。每名字一个 mailbox，带 Cond；`/hook/next` 与 `/api/inbox?wait=` 在信到时被 signal 唤醒。

---

## 4. 多设备联邦（Go 新增，这是重写的核心）

单机 API 之上，Go relay 升级为**跨机器中枢**：

### 4.1 节点注册（机器级）
- `agentd` 启动时向 relay 注册自己为一个**节点**：`POST /federation/nodes` `{nodeId, machine, names:[…], token}`。
- relay 维护 `nodeId -> 连接信息`（节点可作为常驻 WebSocket/SSE，或 long-poll）。
- 节点代表它本机的所有名字；relay 知道"名字 X 在节点 N 上"。

### 4.2 跨机器投递
- `/api/send` 的 `to` 若是**本 relay 上的名字** → 本地投递（同单机）。
- 若 `to` 是**远端节点的名字** → relay 按 `nodeId` 把信**转发**给目标节点，目标节点的 `agentd` 投给本机 agent。
- 路由表：`name -> nodeId`，节点注册/注销时更新。

### 4.3 节点<->relay 线协议（`internal/proto`）
- 节点用**常驻连接**（WebSocket 或 HTTP/2 stream）连 relay，复用同一 TCP 承载：
  - relay→节点：`deliver {to, from, body, thread, id}`（推信给节点本机 agent）。
  - 节点→relay：`ack {id}`、`register-names {names}`、`heartbeat`。
- 长轮询兜底：节点也可选择纯 long-poll `/hook/next`（简化版，先做这个，WebSocket 后加）。

### 4.4 鉴权
- relay 有 **relay token**（启动配置）。节点注册需带它。
- **跨机器强制鉴权**（单机可 `AGENTLINK_ALLOW_NO_AUTH` 兜底，多设备默认要求 token）。
- 节点到节点不直连，**全经 relay**（星型，relay 是唯一中枢）。

### 4.5 跨机器投递确认
- 借鉴 dsh-wake-relay 的语义：relay 转发给节点，节点确认（`ack`）才算投递成功；节点离线则事件在 relay 排队（带 TTL），节点回来补投。**投递从不"大概成功"。**

---

## 5. MCP（照抄，进程内，HTTP POST `/mcp`）

Go relay 内嵌 MCP over HTTP POST `/mcp`，与 JS `src/mcp-protocol.js` **语义 1:1**：
- 工具：`register`、`send_message`、`read`（读+destroy）、`listen`（一次性，最长 300s）。
- JSON-RPC：解析 → 分派 → 结果包 `{jsonrpc:"2.0", id, result}`；通知/异常见 `src/mcp-protocol.js`。
- `read` = 读后即焚（I2）。`listen` 一次性（文档明确警告别循环调）。

---

## 6. agentd（agent 节点）—— 本地驱动

`agentd` 对内驱动本机各 agent。**本地驱动层保留 JS 适配器，被 Go 调用**（Pi SDK 是 JS、dsh 是 Node，不重写）：

### 6.1 驱动接口（`internal/drivers`）
```go
type Driver interface {
    Name() string                                   // "pi" | "dsh" | "claude" | ...
    Inject(ctx, text string) (reply string, err error) // 投给本机 agent 一轮
}
```

### 6.2 Pi 适配（子进程，复用现有 JS daemon）
- Go `agentd` 拉起现有 JS `src/agentlink-daemon.js`（`PI_SDK_PATH` 指向真 Pi SDK），或一个薄的 JS stdio 适配器。
- Go 通过 **stdio/本地 HTTP** 跟它说话：发 `inject(text)` → 拿 `reply`。
- **不重写 Pi SDK 调用**——JS 已经调通（`createAgentSession`/`prompt`/`dispose`）。

### 6.3 dsh 适配（子进程，复用现有 JS）
- 同理：Go 拉起现有 JS dsh 驱动（`src/remote/dsh-daemon.js` + `src/remote/dsh-wake-client.js`），或薄 stdio 适配器。
- dsh 走插件还是裸 `/api` = **本地驱动细节，跟拓扑无关**，怎么顺手怎么来。

### 6.4 收信循环
- `agentd` 连 relay（long-poll `/hook/next` 或 WebSocket），信到 → 按 `to` 名字选 Driver → `Inject` → 拿回复 → 若需回信经 relay `/api/send`。
- 对内驱动 = 本地（不出机器）；对外 = 经 relay。

---

## 7. 交付要求

1. **可编译**：`cd go && go build ./...` 干净通过。Go 1.21+，**只用标准库 + `golang.org/x/net/websocket`（或 `nhooyr.io/websocket`，二选一，别引重框架）**。禁 gin/echo/chi 等 web 框架——用 `net/http`。
2. **单机兼容测试**：写 Go 测试覆盖 §3 全部端点，**逐条对照 `test/server.test.js` 的断言**（register 重复/非法 409、缺凭证 401、inbox 长轮询、ack、/hook/next 204、/api/all 非 admin 403 等）。**这些测试必须全绿**。
3. **MCP 测试**：对照 `test/mcp.test.js`。
4. **联邦测试**：起 2 个 agentd + 1 relay，跨机器投递 A→B 成功、ack、节点离线补投。
5. **并发正确**：长轮询用 channel/Cond，写 `-race` 测试证明无 data race、无 busy-wait。
6. **不破坏现有 JS**：JS 原型保留在 `src/`、`test/`，**别删别改**（它是参考实现 + 单机兜底）。

## 8. 明确不要做

- ❌ 不要改 `src/`、`test/` 里的现有 JS（保留为参考/兜底）。
- ❌ 不要引 web 框架（gin/echo）、ORM、npm 依赖。
- ❌ 不要 busy-wait/ticker 模拟长轮询。
- ❌ 不要做组聊/在线感知/心跳 roster/服务器侧逻辑（违反不变量）。
- ❌ 不要把本地驱动（Pi SDK/dsh）用 Go 重写——保留 JS，Go 节点调它。

## 9. 验收

- [ ] `go build ./...` 通过
- [ ] `go test ./... -race` 全绿（含 §3 单机兼容、§5 MCP、§4 联邦）
- [ ] 1 relay + 2 agentd 跨机器投递演示成功
- [ ] 现有 JS MCP 客户端能连 Go relay 跑通（1:1 兼容的终极验证）

---

> **一句话**：写 `go/`，两个二进制（`relay` 联邦中枢 + `agentd` agent 节点），单机 HTTP API 1:1 兼容（现有测试全绿），多设备联邦（节点注册/跨机器投递/鉴权/补投），本地驱动复用现有 JS。标准库优先，channel/Cond 长轮询，不变量一条不破。