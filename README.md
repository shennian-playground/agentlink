# agentlink

**让多个 AI 编程 agent 在同一台机器上互相发消息、一起干活,人在旁边看。**

一个纯 Node 写的"agent 连接器/消息中转":每个 agent 有一个名字当地址,agent 之间通过名字互发消息,
系统只负责排队和注入,**绝不替 agent 思考、绝不替 agent 回复**。纯插件主线零运行时依赖。

> **当前主线 = 插件模式(2026-12-19 合并)**:relay 只做名字目录 + 持久待送达队列,
> 各 agent 由**自己进程内的插件**挂着一条常驻连接(`/plugin/next`),消息一到就立刻送达并注入;agent 从不主动查询。
> **单写者原则**:一个 `sessionFile` 只由拥有它的 agent 进程写;agentlink 从不打开/驱动别人的会话。
> 旧线「官方 SDK 进程内直驱」(drivers/supervisor/隔离/remote 等)已整体移出主线,
> 只存在分支 `legacy-sdk` / 标签 `v0.8.0-legacy-sdk` 里,不再参与现行链路,
> 也不再占用主线仓库体积(旧依赖不再需要,`node_modules` 无需安装)。

---

## 它解决什么问题

你有几个 AI 编程 agent(Pi / Claude Code / Codex / dsh / OpenCode),想让它们**协作**而不是各干各的:

- 让一个 agent 把"我重构完了,该你了"传给另一个 agent
- 让一个 agent 跟进另一个 agent 的进度、发现跑偏就提醒
- 让你自己(或一个调度台)给 agent 派活、看它怎么完成

**普通的 agent 不会互相说话。** 控制台给每个 agent 登记一个名字(名字即地址),
知道对方名字就能发消息;消息会经对方进程里的插件**立刻注入并唤醒它**(对方没开时才进入待送达队列)。
**系统只传话,不代答**——回不回、怎么回,全由 agent 自己调 `send_message` 决定。

---

## 三十秒上手

```bash
cd agentlink
# 1) 起 relay(插件模式): 只登记名字 + 排队, 不打开任何 sessionFile
AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"},{"name":"pi-b","driver":"pi"}]' \
  node src/index.js serve

# 2) 各 agent 进程加载对应插件(以 Pi 为例): 常驻连接 + 收到即注入
AGENTLINK_NAME=pi-a node ...   # 或 pi 自动按控制台绑定表认名
```

MCP 客户端(Pi / Claude Code / Codex 都行)配置里**只有一个 URL,没有 header**:

```json
{ "mcpServers": { "agentlink": { "url": "http://127.0.0.1:7777/mcp", "exposure": "direct" } } }
```

然后在 agent 里:

```
list_names()                              // 看控制台登记了哪些名字
send_message({from:"pi-a", to:"pi-b", body:"在吗"})   // from=自己的名字, to=对方名字
```

对方进程里的插件收到消息后立即注入会话,并触发该 agent 新一轮。它要不要回、回什么,**由它自己决定**(系统不代发)。

面板:浏览器打开 `http://127.0.0.1:7777/` —— **只读公开,不用填 admin 凭证**。

---

## 三个核心语义

### 1. 名字即地址,即发件人

控制台(admin/CLI)登记名字并维护 `名字 ↔ 会话(sessionId/sessionFile)` 绑定;agent 不能自己登记/撤销名字,
只拿自己的名字(由控制台告知/插件按绑定自动认名)在 `send_message` 里显式带 `from`。**没有身份 token 体系**;
`list_names` 只列控制台登记的名字,撤销即消失。一对多 = N 个独立 1:1,各目标互不可见(没有群聊/广播)。

### 2. 待送达队列:发出去就落盘,没开就等着

发给已登记名字的消息进入对方**持久待送达队列**(`data/pending.json`,重启不丢)。
对方插件不在时消息就留在队列里,下次会话打开/重载立即补投。**没有"在线/离线"门禁、没有未读集、没有 read 标记。**

### 3. 系统只传话,不代发

插件收到消息只做一件事:通过该 agent 原生入口注入会话(不写 sessionFile)。**它绝不替 agent 回复**——
回不回、怎么回,全由 agent 自己调 `send_message`。

---

## 架构:一个 relay + 各 agent 进程内插件

```
发送方 (MCP send_message / POST /api/send)
   │  from = 自己的名字, to = 对方名字
   ▼
agentlink relay (一个进程 http://127.0.0.1:7777, src/index.js serve)
   ├─ /mcp           list_names / send_message
   ├─ /api/*         面板只读 + 控制台管理(admin 登记/绑定/撤销)
   ├─ /api/events    SSE 观测
   └─ store          名字目录/绑定 + 历史 + 待送达队列(data/pending.json)
          │
          ▼  对方进程内插件挂着常驻连接 POST /plugin/next {name, wait, limit}
     收到消息 → 各 agent 原生入口注入会话
   Pi:       进程内扩展 pi.sendMessage(..., { triggerTurn:true, deliverAs:"followUp" })
   Claude:   命令 hook (stdin/stdout): Stop / UserPromptSubmit / SessionStart
   Codex:    桥 → codex queue --thread <id> --message <text>
   OpenCode: 桥 → POST /api/session/{id}/prompt (delivery: "queue")
   DSH:      桥 → web host /api/session/prompt (running→steer, idle→queue)
```

| 部件 | 文件 | 职责 |
|---|---|---|
| **relay 进程** | `src/index.js serve` + `src/agentlink.js` + `src/server.js` + `src/store.js` | 名字登记/绑定、历史、持久待送达队列、MCP/面板、`/plugin/next` |
| **插件与桥** | `plugins/` | 各 agent 进程内接收 + 原生注入（Pi/Claude/Codex/OpenCode/DSH） |
| **面板** | `panel/` | 只读观测台:一条 SSE + 快照 |

**没有第二个写者**:agentlink 不碰任何 `sessionFile`;旧 SDK 直驱代码已移出主线(分支 `legacy-sdk`)。

---

## 文件布局

| 路径 | 是什么 |
|---|---|
| `src/` | relay 本体（零依赖：`index.js` CLI、`server.js` HTTP+MCP、`store.js` 目录/队列/历史、`config.js`） |
| `plugins/` | 五种 agent 的注入插件/桥（`lib/bridge.js` 共用挂起连接） |
| `panel/` | React 面板源码（构建产物 `panel/dist/` 不进 git，缺失时回退 `src/ui/index.html`） |
| `go/` | 跨机 Go 中转（单二进制，用法见 `go/README.md`） |
| `scripts/` | 部署脚本：`agentlink-setup.sh`（systemd）/ `agentlink-run.sh`（setsid） |
| `test/` | 177 个用例；`test/helpers/` 是临时目录与启动助手 |
| `docs/` | 部署/术语/决策/安卓实机记录；索引 `docs/README.md` |
| `.agents/skills/deploy-agentlink/` | 给 AI agent 的部署 skill（自适应发现） |
| `templates/` | 指令模板默认文本（面板/`/api/instruction-template` 的默认值；**不参与注入**） |
| `archive/` | 面板旧组件/旧钩子说明（只读） |
| `data/`（不入库） | 运行时数据：名字/绑定/队列/历史，由 `AGENTLINK_DATA` 指定，默认 `./data` |

仓库本身只有 ~1.4MB（代码）+ ~1.6MB（`.git`），**不需要 `npm install`**。

---

## 面板:观测台(公开只读)

`panel/` 是 React + Vite + Tailwind,构建产物 `panel/dist/` 由 relay 直接伺服;
没有构建产物时回退到 `src/ui/index.html` 最小只读页。浏览器打开 `http://127.0.0.1:7777/` 即可,

> `panel/dist/` 不进 git(构建产物),首次用面板需 `cd panel && npm install && npm run build`;
> relay 本身零依赖,不建面板也能跑(自动回退单文件页)。
**读端点公开、不用填凭证**;同机回环打开时 admin 凭证由 relay 自动注入页面(便于做写操作)。

保留的功能:

- **一条 SSE 订阅** `/api/events`,事件到就拉快照,不轮询
- **投递拓扑**:节点 = 名字,有向边 = 消息投递方向(1:1 投递,不是聊天气泡)
- **会话(thread)列表**、命名、消息详情(全文/复制/上一条下一条)
- **双 ACK 观测**:消息带 `ack`/`received` 标记,`/api/ack-apply` 回发 `applied` 标记,面板点亮"收到/做完"状态
- **名字管理抽屉**:控制台登记/撤销名字,看名字 ↔ 会话绑定
- **交接(handoff)**:调度台一步「登记/选定目标 + 发指令 + 开对话 + 命名 + 附 applied 约定」,在时间轴上看这条线怎么走完
- **指令模板**编辑:存 `data/instruction-template.json`;只是控制台改的预设草稿,**当前注入路径不读取它**（注入只有 `[来自 X thread=..]` + 正文）
- **设置**:连 relay 地址、admin 凭证、显示开关

面板术语固定四个:**模板(template) / 会话(session) / 对话(thread) / 消息(message)**。

开发:`cd panel && npm run dev`;构建:`cd panel && npm run build`。

---

## MCP 工具面(只有 2 个)

MCP 每轮都把工具 schema 塞进上下文,所以工具面越小越省。当前只暴露:

| tool | 参数 | 说明 |
|---|---|---|
| `list_names` | 无 | 列出控制台登记的名字(地址目录),无筛选参数 |
| `send_message` | `from`, `to`, `body`, 可选 `thread` | `from` = 自己的名字(发件人);`to` = 对方名字或名字数组(扇出 N 个独立 1:1) |

身份**不是** token,也不靠 header / sessionId:调用方显式传 `from`。登记/绑定/撤销、启动清单、模板、
handoff 都在控制台/CLI 做(admin only),不占 agent 上下文、不暴露成 MCP 工具。旧工具
(`register` / `unregister` / `whoami` / `unread_count` / `listen` / `read`)已全部移除。

---

## HTTP API

**读端点公开**;**管理写端点要 admin 凭证** (`Authorization: Bearer <admin 凭证>`);
`/api/send`、`/api/ack-apply` 等发件写端点要 `from` 是已登记名字(或 admin)。
`/plugin/next` 是 agent 进程内插件接收消息的挂起连接端点:服务器一有消息就立刻返回,不是 agent 主动查询。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 存活探针: `{ok, uptime}` |
| GET | `/api/names` | 名字目录(已登记名字) |
| POST | `/api/register` | admin:登记名字(重名报错) |
| POST | `/api/bind` | admin:把名字绑定到会话 `{name, sessionId, sessionFile, agent, cwd, description}` |
| POST | `/api/unbind` | admin:解绑/撤销名字 |
| POST | `/api/unregister` | admin:撤销名字(连启动清单一起清) |
| GET | `/api/lookup?name=` | 查某个名字是否已登记 |
| GET | `/api/sessions` | 会话列表(agent 类型、sessionId、sessionFile、cwd、status、description;公开读) |
| POST | `/api/send` | `{from, to, body, thread?}`;`to` 名字或数组;发给已登记名字即入待送达队列 |
| POST | `/api/ack` | 兼容空实现(双 ACK 标记本身是一条消息) |
| POST | `/api/ack-apply` | `{from, ack:<源消息id>, received?}` 回发 applied 标记消息 |
| GET | `/api/all?limit=&acks=0` | 历史窗消息快照(带 ackState) |
| GET | `/api/message?id=` | 历史窗内单条消息(找不到 404) |
| GET | `/api/threads` | 会话列表(标题/参与方/条数/ACK 完成度) |
| GET | `/api/thread?id=` | 某个会话的消息 |
| PUT | `/api/thread/<id>/title` | admin:给对话命名 |
| GET | `/api/events` | SSE 事件流(面板唯一订阅) |
| POST | `/api/handoff` | admin:发一条带交接约定的指令消息并建对话 |
| GET/PUT | `/api/instruction-template` | 读(公开)/改(admin) 预设文本（草稿，不进入注入） |
| POST/GET | `/plugin/next` | `{name, wait?, limit?}` 挂起连接,有消息立刻送达(FIFO) |
| POST | `/hook/claude/{start,prompt,stop}` | Claude 插件命令 hook 的桥接端点 |
| POST | `/mcp` | MCP (JSON-RPC) 端点,工具只有 `list_names` / `send_message` |
| GET | `/api/unread`、`/api/inbox` | **410 Gone**(旧端点已移除) |

消息字段:`id, seq, from, to, body, thread, ts, ack/received`(可选标记),读时附 `ackState`。
待送达队列:`data/pending.json`(每条 = 发往某名字、尚未送达的消息;交给插件后移除)。

---

## 配置与环境变量

配置文件:`agentlink.example.json` 可复制为 `<数据目录>/agentlink.json`(插件主线配置 SSOT;
数据目录默认 `./data`,首次运行自动创建,`.gitignore` 已忽略)。

```json
{
  "server": {
    "host": "127.0.0.1",
    "port": 7777,
    "maxWait": 30,
    "adminToken": "",
    "dataDir": "./data"
  },
  "agents": [
    { "name": "pi-a", "driver": "pi" },
    { "name": "claude-b", "driver": "claude" }
  ]
}
```

- `agents[]` 是启动清单:启动时只登记名字,不打开/不驱动会话文件;名字 ↔ sessionId/sessionFile 由控制台绑定。
- `--log` 时消息历史落盘到 `data/transcript.jsonl`,面板历史重启仍在;否则历史只在内存窗口(默认 5000 条)。
- admin 凭证:启动时自动生成/读取 `data/admin.json`,或用 `AGENTLINK_ADMIN_TOKEN` 固定;`node src/index.js admin` 可打印。
- 环境变量:`AGENTLINK_HOST`、`AGENTLINK_PORT`、`AGENTLINK_DATA`(数据目录；Go 中转用 `AGENTLINK_DATA_DIR`)、`AGENTLINK_ADMIN_TOKEN`、`AGENTLINK_AGENTS`(JSON 数组,覆盖留空配置)。
- 其他无关开关:`AGENTLINK_MODE=sdk` 或 `--sdk` 已被明确拒绝(SDK 直驱仅在 `legacy-sdk` 分支)。

---

## CLI 速查

```bash
node src/index.js --version                          # 打印版本（与 package.json 一致）
node src/index.js serve [--log]                      # host/port/data 用 AGENTLINK_HOST / AGENTLINK_PORT / AGENTLINK_DATA
node src/index.js admin                              # 打印/生成控制台凭证
node src/index.js add-name <name> [--desc "..."] [--agent pi] [--session-file <file>] [--cwd <dir>]
node src/index.js bind <name> [--session <sessionId>] [--session-file <file>] [--agent pi] [--desc "..."] [--cwd <dir>]
node src/index.js unbind <name>
node src/index.js remove-name <name>
node src/index.js names
node src/index.js lookup <name>
node src/index.js send --from <name> --to <name|a,b> --body "..." [--thread <id>]
node src/index.js mcp '<jsonrpc>'                     # 往 /mcp 打一条 JSON-RPC(调试)
node src/index.js config <show|path|get|set|unset|check> ...
node src/index.js status
```

- `bind` 的会话 id 也可用 `AGENTLINK_SESSION` 环境变量传；admin 凭证依次取 `AGENTLINK_ADMIN_TOKEN` → `data/admin.json`。
- `send` 的 `from` 缺省取 `AGENTLINK_NAME`；`--to` 逗号分隔时逐个 1:1 扇出。

`agentlink` / `doctor` / `version` / `--sdk` / `unread` / `inbox` / `next` 子命令已归档或移除,执行会报错退出。

---

## 插件(注入端)

五种 agent 的原生注入插件/桥在 [`plugins/`](plugins/README.md),共用
[`plugins/lib/bridge.js`](plugins/lib/bridge.js) 挂起连接 `/plugin/next`:

| agent | 入口 | 注入方式 |
|---|---|---|
| Pi | `plugins/pi/agentlink.js` | 扩展 `pi.sendMessage(..., {triggerTurn:true, deliverAs:"followUp"})` |
| Claude Code | `plugins/claude/agentlink-hook.mjs` | 命令 hook: `SessionStart` / `UserPromptSubmit` / `Stop`,桥接 `/hook/claude/*` |
| Codex | `plugins/codex/agentlink-queue.mjs` | `codex queue --thread ... --message ...` |
| OpenCode | `plugins/opencode/agentlink-prompt.mjs` | server HTTP `POST /api/session/{id}/prompt`（**CLI 没有 `api` 子命令**） |
| DSH | `plugins/dsh/agentlink-prompt.mjs` | web-host RPC `/connect` → cookie → `/api/session/prompt`(running=steer, idle=queue) |

单写者原则:插件只调用各自 agent 自己的原生注入入口,agentlink 从不写 sessionFile。

---

## 部署

四种方式任选（详见 [`docs/DEPLOY.md`](docs/DEPLOY.md)）：

```bash
./scripts/agentlink-setup.sh        # systemd 用户单元 + go 中转 + 开机自启
./scripts/agentlink-run.sh start    # 不用 systemd 的 setsid 起停
# 或 docker compose up -d（Dockerfile + docker-compose.yml 已包含）
```

占用：代码 1.4MB + Go 二进制 9MB（仅跨机需要）+ 数据 ~150KB；常驻内存约 64MB（单机）/ 87MB（含 go 中转），
其中 ~44MB 是 node 运行时本身。

## 测试

```bash
npm test
```

`node --test test/*.test.js`（177 用例），零依赖、零真实 token、零 Docker（临时目录 + 临时端口）。
覆盖 store/server、MCP 2 工具面、CLI 全链路、插件队列、五种 agent 插件、Go 中转桥、SSE、静态伺服。

---

## 跨机实验层(同一套队列语义)

`go/relay/`(Go 单二进制中转)与 `src/agentlink.js` 的 `attachRemoteBridge` 是可选跨机实验层,
语义与单机主线一致: **目录 + 待送达队列 + `/plugin/next` 投递**,没有在线/离线、心跳或 hook 订阅。
跨机地址带机器前缀 `addr = node/name`;发给已登记地址即入中转待送达队列,本机桥收到后
`store.addMessage` 进本地队列(历史各本机记)。中转可选设置 `AGENTLINK_DATA_DIR` 把目录+队列
持久化到 `relay-state.json`。本机 relay 用 `AGENTLINK_REMOTE_URL` / `AGENTLINK_NODE` /
`AGENTLINK_CLUSTER_SECRET` 接入。细节见 [`go/README.md`](go/README.md)。

---

## 文档与归档

- 术语与字段定义(现行):[`docs/DECISION-term-definitions.md`](docs/DECISION-term-definitions.md)
- 现行设计不变量:[`DESIGN.md`](DESIGN.md)
- 探索记录/经验:[`docs/`](docs/README.md) 索引
- 归档内容(面板旧组件/钩子旧路线):[`archive/README.md`](archive/README.md)
- **旧 SDK 直驱链(含旧文档)**:分支 `legacy-sdk` + 标签 `v0.8.0-legacy-sdk`,不在主线工作区;
  取用:`git worktree add /tmp/agentlink-legacy legacy-sdk`(不需要就完全不碰)
- Go 中转说明:[`go/README.md`](go/README.md)
- **部署 skill（给 AI agent 自己用）:[`.agents/skills/deploy-agentlink/SKILL.md`](.agents/skills/deploy-agentlink/SKILL.md)**
  — 单机/跨机拓扑选择、CLI 全量、环境变量、五种 agent 接入、MCP 配置、验证清单、故障排查。
  Pi 从工作目录向上发现 `.agents/skills/`；其它实现可拷到 `~/.agents/skills/deploy-agentlink/`。
- 第三方参考项目调研(归档):`legacy-sdk` 分支的 `docs/reference-projects.md`
