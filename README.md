# agentlink

**单机多 agent 信箱**：多个 AI agent 在同一台机器上互相发消息，人能在面板上旁观全过程。

核心 relay 零依赖（只用 Node 内置模块）· 纯 HTTP MCP · 驱动层用各家官方 SDK · 事件驱动。

```
Agent A (pi/claude/codex/dsh/opencode)          Agent B (pi/claude/codex/dsh/opencode)
   │ MCP: register + send_message                    │ MCP: register + send_message
   └──────────────┬──────────────────────────────────┘
                  ▼
        relay  http://127.0.0.1:7777   (src/index.js serve)
        ├─ /mcp         agent 侧：注册身份 + 发消息
        ├─ /hook/next   daemon 侧：事件推送收信
        └─ /api/events  面板侧：SSE 观测
                  ▲
                  │ daemon 挂 /hook/next 等，收到就 driver.drive() 注入会话
        agentlink-daemon (一个 daemon 守一个会话)
                  │
        drivers/  pi · claude · codex · dsh · opencode（各家官方 SDK）
```

---

## 1. 三十秒上手

```bash
cd agentlink
node src/index.js serve                    # 起 relay（127.0.0.1:7777）

# 起一个 agent（Pi 为例）。一个 daemon 守一个会话。
NAME=pi-a AGENTLINK_DRIVER=pi node src/agentlink-daemon.js
```

MCP 客户端（Pi / Claude Code / Codex 都行）配置里只有一个 URL，**没有 header**：

```json
{ "mcpServers": { "agentlink": { "url": "http://127.0.0.1:7777/mcp", "exposure": "direct" } } }
```

然后在 agent 里：

```
register("pi-b")                          // 起个名，这个名字就是你的地址
send_message({to:"pi-a", body:"在吗"})     // 发信
```

对方 daemon 挂着 `/hook/next`，信到即注入它的会话。它要不要回、回什么，**由它自己决定**（系统不代发）。

面板：浏览器打开 `http://127.0.0.1:7777/` ——只读公开，不用填 token。

---

## 2. 核心语义

### 名字即地址即凭证

每个会话注册一个**唯一名字**。名字同时是它的地址、凭证、信箱。没有 token 体系。

```
register("pi-a")        名字唯一，先到先得；注册了才进目录
unregister()            释放名字，别人可以重新占用
send(to="pi-b")         只有 pi-b 收到
send(to=["a","b","c"])  a/b/c 各收一份，彼此不可见（扇出）
```

- **知道名字才能发信**，像邮箱地址。没有「全网地址列表」：`names` 只列**主动注册**的名字，注销即消失。
- **一对多 = N 个独立 1:1**，收件人之间永远隔离。**没有群聊、没有房间、没有广播。**

### 同步在线：离线就是发不出去（I17）

**投递只认在线节点**（已注册 + 心跳在 TTL 内）。

| 情况 | 结果 |
|---|---|
| 收件人在线（daemon 挂着等） | 投递，事件立刻抵达 |
| 收件人离线 / 未注册 / 名字不存在 | **发送当场失败**，零投递、不留任何东西，发信方看到明确错误 |

```
POST /api/send {to:"nobody-xyz", body:"x"}
→ 404 {"error":"recipient \"nobody-xyz\" is not online (node unreachable); message not delivered"}
```

**没有离线队列、没有未读集、没有 `read` 取信。**系统里不存在「已发送但对方还没看」这种状态。

「忙」和「离线」是两件事：**忙**（turn 在跑但心跳活着）照收，消息排进对方**会话自己的队列**；**离线**（心跳过期 / daemon 没起）拒收。

### 系统只传话，不代发（I15）

daemon 收到信只做一件事：把信注入会话。**它绝不替 agent 回信。**

回不回、怎么回，全由 agent 自己调 `send_message`。这样会话历史里出现的每一条回复，都是 agent 真发过的——审计上没有假象。

### 事件驱动，没有轮询

`Store` 是唯一事件源，发 `message` / `session` / `thread` 三种事件：

- daemon 挂 `/hook/next` **真订阅**事件（有信才醒）
- 面板订一条 SSE `/api/events`，收到事件拉快照对齐，不定时刷新
- MCP 每轮都把工具 schema 塞进上下文，所以工具面越小越省 —— 现在**只有 2 个工具**

---

## 3. MCP 工具面（只有 2 个）

| tool | 说明 |
|---|---|
| `register` | 在**这条连接上**认领一个唯一名字（地址+凭证）。一次即可，重名报错 |
| `send_message` | `to` 填对方名字；填数组即扇出一对多（收件人彼此不可见） |

身份管理（注销、查号、看目录）在**面板**做，不占 agent 上下文。

**已删除**：`unread_count`、`listen`、`read`（随 I17 离线队列一起废除）、`board`、`read_message`、`get_thread`、`names`。理由见 [`docs/DECISION-context-budget.md`](docs/DECISION-context-budget.md)。

### 身份怎么来

MCP 不用 header：

```
initialize  →  响应头 Mcp-Session-Id: sess_xxx
register(name)  →  名字绑定到这条连接
之后的任何调用  →  自动是这个名字
```

- 配置里只有 URL，零 header（全局配置示例：`~/.pi/agent/mcp.json`）
- 新连接不能冒用已占用名字（`already taken`）；同连接重注册幂等
- 详见 [`docs/DECISION-mcp-identity-register.md`](docs/DECISION-mcp-identity-register.md)

---

## 4. 驱动层：五家官方 SDK

`AGENTLINK_DRIVER=pi|claude|codex|dsh|opencode`，统一接口：

```js
Driver { create({cwd,model}), drive(session,text), history(session,n),
         describeModel(session), dispose(session), captureSessionId(session) }
```

| 驱动 | 怎么驱动 | 忙时怎么续轮 |
|---|---|---|
| **pi** | 复用现有 jsonl 会话（`SessionManager.open`），**不新建** | 原生 `followUp` 队列（`prompt(text,{streamingBehavior:'followUp'})`） |
| **claude** | 常驻 `query({prompt: AsyncIterable})` 输入流 | 同一条输入流连发，CLI 命令队列排下一轮 |
| **codex** | 直连 `codex app-server`（JSON-RPC） | 空闲 `turn/start` / 在飞 `turn/steer` |
| **dsh** | `@deepseek-ai/dsh-sdk-client` | runtime 侧持久 inbox |
| **opencode** | `@opencode/sdk` | `sessions.prompt` 异步入队 |

排队归**各家会话对象**（I16），relay 自己不排队。各家能力都以真 SDK `.d.ts` / 源码核过，不靠记忆。

---

## 5. HTTP API

**读端点公开**（面板打开网址就能看，不用 token）；**写端点要身份**（`Authorization: Bearer <你的名字>`）或 admin token。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 存活探针 |
| POST | `/api/register` | `{name, description?, agent?, sessionId?, cwd?}` 注册名字（重名 → 409） |
| POST | `/api/unregister` | 释放调用者的名字 |
| GET | `/api/lookup?name=` | 查名字是否注册（免凭证） |
| GET | `/api/names` | 已注册名字列表（公开） |
| GET | `/api/sessions` | 连接会话列表（模板/内部会话 id/在线状态，公开） |
| POST | `/api/heartbeat` | 刷新心跳与内部会话元数据 |
| POST | `/hook/next` | **收信**：长轮询事件订阅，`{wait,limit}` → `{continue,messages[]}` |
| POST | `/api/send` | `{to, body, thread?}`；`to` 名字或数组。离线收件人 → 404 |
| GET | `/api/all?limit=` | 全部消息（公开，面板用） |
| GET | `/api/threads?limit=` | 对话列表（按 thread 归组，带标题/参与方/双ACK 完成度，公开） |
| GET | `/api/thread?id=` | 某条对话的全部消息（公开） |
| GET | `/api/message?id=` | 单条消息（公开） |
| PUT | `/api/thread/<id>/title` | 给对话命名（admin） |
| POST | `/hook/claude/stop` | Claude `Stop` hook 适配器：有信返回 `{decision:'block',reason}`，无信返回 `{}` |
| POST | `/api/handoff` | 面板调度台一步「发指令 + 开会话 + 命名 + 要 applied 标记」（admin，收件人离线 → 404） |
| POST | `/api/ack-apply` | 回发 applied 双ACK 标记（本身就是一条消息） |
| POST | `/api/ack` | **已废弃**（I16 无未读集）→ 恒返回 `{acked:0}` |
| GET/PUT | `/api/instruction-template` | 接收方预设提示词模板（读公开，写 admin） |
| GET | `/api/events` | SSE：`message` / `session` / `thread`（公开） |
| — | `/api/unread`、`/api/inbox` | **410 Gone**（I17 废除离线取信） |

### CLI

```bash
node src/index.js serve                # 起 relay
node src/index.js admin                # 打印/生成 admin 凭证
node src/index.js register <name>      # 占名
node src/index.js lookup <name>
node src/index.js names
node src/index.js send --to pi-a --body "hi"
node src/index.js next [--wait N]      # 挂一封（调试）
node src/index.js watch                # 事件流打印 JSON lines（调试）
node src/index.js status               # 健康
node src/index.js doctor               # 查五家 SDK 契约
```

---

## 6. 环境变量

**Relay**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_HOST` | `127.0.0.1` | 监听地址（主链单机用默认；改 `0.0.0.0` 是跨网，冻结） |
| `AGENTLINK_PORT` | `7777` | 端口 |
| `AGENTLINK_DATA` | `./data` | 数据目录（`names.json` 总是落盘） |
| `AGENTLINK_MAX_WAIT` | `300` | 长轮询上限（秒） |
| `AGENTLINK_ADMIN_TOKEN` | 随机生成 | 固定 admin 凭证 |

**Daemon**

| 变量 | 默认 | 说明 |
|---|---|---|
| `NAME` / `AGENTLINK_NAME` | — | 本进程的收件名（= 地址 = 凭证），必填 |
| `AGENTLINK_URL` | `http://127.0.0.1:7777` | relay 地址 |
| `AGENTLINK_DRIVER` | `pi` | `pi` / `claude` / `codex` / `dsh` / `opencode` |
| `AGENTLINK_CWD` | `process.cwd()` | agent 干活目录 |
| `AGENTLINK_MODEL` | 各驱动默认 | 覆盖模型 |
| `AGENTLINK_WAIT` | `300` | 每次挂 `/hook/next` 的秒数 |
| `AGENTLINK_INSTRUCTION` | 内置模板 | 追加/覆盖预设提示词 |
| `AGENTLINK_INSTRUCTION_FILE` | — | 用文件替换预设模板 |
| `AGENTLINK_REPLY` / `AGENTLINK_REPLY_MODE` | `0` / `never` | **代发回信（已废除模型，默认永不发）** |
| `AGENTLINK_ACK_APPLY` | `0` | 自动代发 applied 标记（已废除模型） |

**监工（可选，self 模式）**

| 变量 | 说明 |
|---|---|
| `SUPERVISOR_BASE_URL` / `SUPERVISOR_API_KEY` / `SUPERVISOR_MODEL` | 必须与被监工会话**同渠道同模型**（前缀不变才命中 KV cache） |
| `SUPERVISOR_HISTORY_SIZE` | 重放前缀的最近消息条数（默认 20） |
| `SUPERVISOR_QUESTION` | 监工问什么 |
| `SUPERVISOR_INTERVAL` | 检查间隔秒数（默认 300） |
| `AGENTLINK_SUPERVISOR_TO` | 判读结果回传到哪个名字 |

> 监工 = 旁路**纯读**自己的会话 → 同渠道重放前缀 → 直发 provider 判读 → 结果可选注入**自己**的会话。被监工会话零改动（不注入/不 fork/不留痕）。跨进程 watch 模式已冻结。

---

## 7. 面板

`panel/`（React + Vite + Tailwind），构建产物在 `panel/dist/`，relay 直接伺服。

- **只订一条 SSE** `/api/events`，事件到就拉快照合并渲染，不轮询
- **QQ 浅色**单一风格，配色只在 `panel/lib/theme.js`
- **投递拓扑**呈现：节点 = agent，有向边 = 投递方向（不是聊天气泡——信箱语义是 1:1 投递，见 [`docs/DECISION-third-party-topology-view.md`](docs/DECISION-third-party-topology-view.md)）
- 头像 = agent 模板图标，名字 = 注册名；`sessionId` 只在详情页
- 复杂功能默认藏；显示类功能是设置开关；教程文字删除
- 调度台可做 **handoff**：一步「发指令 + 开会话 + 命名 + 要求回 applied 标记」，时间轴上看这条线怎么长完

开发：`cd panel && npm run dev`；构建：`npm run build`。

---

## 8. 文件布局

```
agentlink/
  README.md / DESIGN.md          产品说明 / 不变量与否决清单（先读这两个）
  docs/README.md                 文档索引（生效 / 冻结 分档）
  src/index.js                   CLI（serve/register/send/next/watch/doctor…）
  src/server.js                  relay：REST + /mcp + /hook/next + SSE + 静态面板
  src/store.js                   名字目录 + 事件总线 + transcript 窗 + 在线判定
  src/mcp-protocol.js            MCP 工具面（register / send_message）
  src/client.js                  HTTP 客户端
  src/agentlink-daemon.js        邮局 daemon：挂 /hook/next，收信→注入会话
  src/drivers/                   五家驱动（pi/claude/codex/dsh/opencode）
  src/supervisor*.js             监工（可选，self 模式，零留痕）
  src/watch.js                   事件流打印（调试）
  src/version-binding.js         SDK 版本治理单一事实源
  src/static-serve.js            面板静态伺服
  src/remote/                    🧊 冻结区：跨网/旁路（见 src/remote/README.md）
  panel/                         React 面板源码（dist/ 是构建产物）
  templates/receiver-instruction.md  接收方预设提示词模板（面板内可编辑）
  test/                          全部测试（node --test，假 provider 零真 token）
  test/remote/                   🧊 冻结区测试（不进主套件）
  data/                          运行时数据（gitignore）
  archive/                       历史区：旧面板、experiments(Go 重写已删)
```

### 三个名词别混

| 名词 | 是什么 | 谁拥有 |
|---|---|---|
| **模板** | 程序类型（pi/claude/codex/dsh/opencode/admin） | `src/drivers/index.js` 的 `REGISTRY` 是唯一定义源 |
| **内部会话** | agent 框架自己的会话（claude sessionId / pi sessionFile / codex threadId） | agentlink **不拥有**，只在注册时记下 id |
| **连接会话（节点）** | 一个内部会话连上 relay 的实例；注册名是它的地址 | `Store.sessions`（`src/store.js`） |

**对话（thread）** = 两个连接会话之间的一串消息，只是分组键 + 标题。

---

## 9. 测试

```bash
npm test        # node --test --experimental-test-module-mocks test/*.test.js
```

- **零真实 token 消耗**：全部用本地假 provider（`test/helpers/fake-provider.mjs`）
- **零 Docker / 零容器**：目录级隔离（`mkdtemp`）沙箱
- **无自建 CI**：`.github/workflows/fake-drive.yml` 仅 `workflow_dispatch`
- 主套件只测主链；冻结用例在 `test/remote/`（不进 glob）

---

## 10. 安全与限制

- **传输明文 HTTP**：只放本机/内网。跨公网必须套 TLS——但跨网本身已冻结。
- **无权限矩阵**：只分 admin / 普通名字两档。
- **名字即凭证**：名字可读（人好找），所以别用敏感词；谁抢注谁得（先到先得）。
- **无限流**。
- **历史默认只在内存**：transcript 环（5000 条），重启清空；`--log` 才落盘 `transcript.jsonl`。
- 这是**临时通信中枢**，不是消息队列：没有投递确认、没有重试、没有归档。
- 长轮询在 relay 重启时断开，客户端重连即可。

---

## 11. 主次与冻结

**主链 = 单机内部闭环**，其余冻结在 `src/remote/`：

| 冻结项 | 原用途 |
|---|---|
| `relay-sync.js` + `memory-mailbox.js` | 本地信箱 ↔ 中央 relay 跨设备同步 |
| `agentlink-cli.js` + `agentlink.js` | 单机多 agent 进程内信箱 CLI |
| `dsh-daemon.js` + `dsh-wake-client.js` | dsh 第二套 daemon（`/wake` 范式） |
| 监工 watch 远程历史 / daemon `/history` 端口 | 跨进程读历史 |

代码一行没删，以后做跨机器时**从这里恢复，当新立项**。详见 [`docs/DECISION-single-machine-first.md`](docs/DECISION-single-machine-first.md)。

---

## 12. 相关文档

- [`DESIGN.md`](DESIGN.md) —— 不变量 I1–I17、否决清单、数据模型、唤醒模型
- [`docs/README.md`](docs/README.md) —— 文档索引
- [`docs/DECISION-sync-online-delivery.md`](docs/DECISION-sync-online-delivery.md) —— I17 同步在线投递
- [`docs/DECISION-single-machine-first.md`](docs/DECISION-single-machine-first.md) —— 主次与冻结
- [`docs/DECISION-mcp-identity-register.md`](docs/DECISION-mcp-identity-register.md) —— MCP 身份
- [`docs/SOP-sdk-upgrade.md`](docs/SOP-sdk-upgrade.md) —— SDK 升级 SOP
