# agentlink

**让多个 AI 编程 agent 在同一台机器上互相发消息、一起干活,人在旁边看。**

一个纯 Node 写的"agent 邮局":每个 agent 有一个名字当地址,agent 之间通过名字互发消息,
系统只负责投递和唤醒,**绝不替 agent 思考、绝不替 agent 回信**。纯插件主线零运行时依赖。

> **当前主线 = 插件模式(2026-12-19 合并)**:relay 只做名字目录 + 持久待投队列,
> 各 agent 由**自己进程内的插件**通过 `/plugin/next` 长轮询取信,再走该 agent 原生入口注入。
> **单写者原则**:一个 `sessionFile` 只由拥有它的 agent 进程写;agentlink 从不打开/驱动别人的会话。
> 旧线「官方 SDK 进程内直驱」(drivers/supervisor/隔离/remote 等)已整体撤到
> [`archive/old/`](archive/old/README.md) 存档,不再参与现行链路。

---

## 它解决什么问题

你有几个 AI 编程 agent(Pi / Claude Code / Codex / dsh / OpenCode),想让它们**协作**而不是各干各的:

- 让一个 agent 把"我重构完了,该你了"传给另一个 agent
- 让一个 agent 当"监工",定期看另一个 agent 干到哪了、有没有跑偏
- 让你自己(或一个调度台)给 agent 派活、看它怎么完成

**普通的 agent 不会互相说话。** 控制台给每个 agent 登记一个名字(名字即地址),
知道对方名字就能发消息;消息进对方待投队列,对方进程里的插件取走后注入会话并唤醒它。
**系统只传话,不代答**——回不回、怎么回,全由 agent 自己调 `send_message` 决定。

---

## 三十秒上手

```bash
cd agentlink
# 1) 起 relay(插件模式): 只登记名字 + 排队, 不打开任何 sessionFile
AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"},{"name":"pi-b","driver":"pi"}]' \
  node src/index.js serve

# 2) 各 agent 进程加载对应插件(以 Pi 为例): 进程内扩展长轮询 + pi.sendMessage 注入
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

对方进程里的插件长轮询取到消息后注入会话。它要不要回、回什么,**由它自己决定**(系统不代发)。

面板:浏览器打开 `http://127.0.0.1:7777/` —— **只读公开,不用填 token**。

---

## 三个核心语义

### 1. 名字即地址,即发件人

控制台(admin/CLI)登记名字并维护 `名字 ↔ 会话(sessionId/sessionFile)` 绑定;agent 不能自己登记/撤销名字,
只拿自己的名字(由控制台告知/插件按绑定自动认名)在 `send_message` 里显式带 `from`。**没有 token 体系**;
`list_names` 只列控制台登记的名字,注销即消失。一对多 = N 个独立 1:1,收件人互不可见(没有群聊/广播)。

### 2. 待投队列:发出去就落盘,没开就等着

发给已登记名字的消息进入对方**持久待投队列**(`data/pending.json`,重启不丢)。
对方插件不在时消息就留在队列里,下次会话打开/重载立即补投。**没有"在线/离线"门禁、没有未读集、没有 read 取信。**

### 3. 系统只传话,不代发

插件收到消息只做一件事:通过该 agent 原生入口注入会话(不写 sessionFile)。**它绝不替 agent 回信**——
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
   └─ store          名字目录/绑定 + 历史 + 待投队列(data/pending.json)
          │
          ▼  对方进程内插件长轮询 POST /plugin/next {name, wait, limit}
     取走消息 → 各 agent 原生入口注入会话
   Pi:       进程内扩展 pi.sendMessage(..., { triggerTurn:true, deliverAs:"followUp" })
   Claude:   命令 hook (stdin/stdout): Stop / UserPromptSubmit / SessionStart
   Codex:    桥 → codex queue --thread <id> --message <text>
   OpenCode: 桥 → opencode api session.prompt (delivery: "queue")
   DSH:      桥 → web host /api/session/prompt (running→steer, idle→queue)
```

| 部件 | 文件 | 职责 |
|---|---|---|
| **relay 进程** | `src/index.js serve` + `src/agentlink.js` + `src/server.js` + `src/store.js` | 名字登记/绑定、历史、持久待投队列、MCP/面板、`/plugin/next` |
| **插件与桥** | `plugins/` | 各 agent 进程内取件 + 原生注入（Pi/Claude/Codex/OpenCode/DSH） |
| **面板** | `panel/` | 只读观测台:一条 SSE + 快照 |

**没有第二个写者**:agentlink 不碰任何 `sessionFile`;旧 SDK 直驱代码在 `archive/old/`。

---

## 面板:第三方的眼睛

`panel/`(React + Vite + Tailwind),构建产物 `panel/dist/`,relay 直接伺服。

- **只订一条 SSE** `/api/events`,事件到就拉快照合并渲染,**不轮询**
- **投递拓扑**呈现:节点 = agent,有向边 = 投递方向——信箱是 1:1 投递,不是聊天气泡
- **QQ 浅色**单一风格,配色只在 `panel/lib/theme.js`
- 头像 = agent 模板图标,名字 = 注册名;`sessionId` 只在详情页
- 复杂功能默认藏;显示类功能是设置开关
- 调度台可 **handoff**:一步「发指令 + 开会话 + 命名 + 要求回 applied 标记」,看这条线怎么长完

开发:`cd panel && npm run dev`;构建:`npm run build`。

---

## MCP 工具面(只有 2 个)

MCP 每轮都把工具 schema 塞进上下文,所以工具面越小越省。

| tool | 说明 |
|---|---|
| `register` | 在**这条连接上**认领唯一名字(地址+凭证)。一次即可,重名报错 |
| `send_message` | `to` 填对方名字;填数组即扇出一对多(收件人彼此不可见) |

身份管理(注销/查号/看目录)在**面板**做,不占 agent 上下文。

**身份怎么来**:MCP 不用 header——`initialize` 拿 `Mcp-Session-Id`,然后 `register(name)` 把名字绑到这条连接,
之后的调用自动是这个名字。新连接不能冒用已占用名字(防冒名)。配置里只有 URL。

---

## HTTP API

**读端点公开**(面板打开网址就能看);**写端点要身份**(`Authorization: Bearer <你的名字>`)或 admin token。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 存活探针 |
| POST | `/api/register` | 注册名字(重名 → 409) |
| POST | `/api/unregister` | 释放调用者的名字 |
| GET | `/api/lookup?name=` | 查名字是否注册(免凭证) |
| GET | `/api/names` | 已注册名字列表(公开) |
| GET | `/api/sessions` | 连接会话列表(模板/内部会话 id/在线状态,公开) |
| POST | `/api/heartbeat` | 刷新心跳与内部会话元数据 |
| POST | `/hook/next` | **收信**:长轮询事件订阅,`{wait,limit}` → `{continue,messages[]}` |
| POST | `/api/send` | `{to, body, thread?}`;`to` 名字或数组。离线收件人 → 404 |
| GET | `/api/all?limit=` | 全部消息(公开,面板用) |
| GET | `/api/threads?limit=` | 对话列表(按 thread 归组,带标题/参与方/双ACK,公开) |
| GET | `/api/thread?id=` | 某条对话的全部消息(公开) |
| GET | `/api/message?id=` | 单条消息(公开) |
| PUT | `/api/thread/<id>/title` | 给对话命名(admin) |
| POST | `/hook/claude/stop` | Claude `Stop` hook 适配器 |
| POST | `/api/handoff` | 面板调度台一步「发指令 + 开会话 + 命名 + 要 applied 标记」(admin) |
| POST | `/api/ack-apply` | 回发 applied 双ACK 标记(本身就是一条消息) |
| POST | `/api/ack` | **已废弃** → 恒返回 `{acked:0}` |
| GET/PUT | `/api/instruction-template` | 接收方预设提示词模板(读公开,写 admin) |
| GET | `/api/events` | SSE:`message` / `session` / `thread`(公开) |
| — | `/api/unread`、`/api/inbox` | **410 Gone**(离线取信已废除) |

### CLI

```bash
# 插件主线: relay 只登记名字 + 排队(AGENTLINK_AGENTS 是 JSON 数组)
AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"},{"name":"pi-b","driver":"pi"}]' node src/index.js serve
node src/index.js admin                # 打印/生成 admin 凭证
node src/index.js add-name <name> / bind <name> --session <sid> / unbind <name>
node src/index.js lookup <name> / names
node src/index.js send --from pi-a --to pi-b --body "hi"   # from = 自己的名字
node src/index.js status               # 健康检查
```

---

## 配置文件(插件主线)

优先级: **内置默认 < 配置文件 < 环境变量**。查找: `$AGENTLINK_CONFIG` > `<dataDir>/agentlink.json` > `./agentlink.json`。
旧 SDK 的 `sandbox` / `permissions` / `providers` 配置已随驱动归档到 `archive/old/`。

```json
{
  "server": { "host": "127.0.0.1", "port": 7777, "maxWait": 300, "adminToken": "", "dataDir": "./data" },
  "agents": [
    { "name": "pi-a", "driver": "pi", "cwd": "./", "sessionFile": "", "description": "" }
  ]
}
```

样例见 [`agentlink.example.json`](agentlink.example.json)。`agents` 是启动清单:`serve` 启动时按它登记名字(只登记,不打开会话文件)。

### 配置管理 CLI(不用手改文件)

```bash
agentlink config show       # 生效配置(密钥打码)
agentlink config path       # 配置文件路径
agentlink config get <key>  # 取一项(dot path, 如 server.port)
agentlink config set <key> <value>    # 写配置(原子写 + 0600, 写完立刻校验)
agentlink config unset <key>
agentlink config check      # 校验(结构 + agents 重名/未知 driver)
```

写配置**原子落盘** + 含密钥 0600,且**写完立刻校验**(坏配置不留盘)。

## 环境变量

**单进程(agentlink serve)**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_AGENTS` | — | agent 配置 JSON 数组: `[{"name":"pi-a","driver":"pi"},...]` |
| `AGENTLINK_HOST` | `127.0.0.1` | 监听地址(主链单机用默认;`0.0.0.0` 是跨网,冻结) |
| `AGENTLINK_PORT` | `7777` | 端口 |
| `AGENTLINK_DATA` | `./data` | 数据目录(`names.json` 总是落盘) |
| `AGENTLINK_MAX_WAIT` | `300` | 长轮询上限(秒) |
| `AGENTLINK_ADMIN_TOKEN` | 随机生成 | 固定 admin 凭证 |

**每个 agent(插件进程 / 桥)配置**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_AGENT_<i>_NAME` / `_DRIVER` / `_CWD` | — / `pi` / cwd | 启动清单的 env 简写形式(同 `AGENTLINK_AGENTS`) |
| `AGENTLINK_URL` | `http://127.0.0.1:7777` | 插件/桥连的 relay 地址 |
| `AGENTLINK_NAME` | 绑定表自动认名 | Pi 插件优先用 env；不设则按控制台 `名字 ↔ 会话` 绑定自动认名 |
| `AGENTLINK_WAIT` | `30` | 插件长轮询每轮秒数 |

各 agent 桥的专用变量见 [`plugins/README.md`](plugins/README.md)(`CODEX_THREAD`、`OPENCODE_SESSION_ID`、`DSH_RPC_URL`/`DSH_TOKEN` 等)。

**跨机(可选)**

| 变量 | 说明 |
|---|---|
| `AGENTLINK_REMOTE_URL` | Go 中转地址(纯投递),配了才启跨机桥 |
| `AGENTLINK_NODE` | 本机节点 ID(机器/实例),跨机寻址 `节点/名字` |
| `AGENTLINK_CLUSTER_SECRET` | 集群共享密钥(方案 A),跨机鉴权 |

## 测试与质量

```bash
npm test        # node --test --experimental-test-module-mocks test/*.test.js
```

- **零真实 token 消耗 / 零真 agent**:插件端到端用 mock Pi/假 CLI/mock HTTP host 在 `mkdtemp` 沙箱里跑(`test/plugin-agents.test.js`)
- **零 Docker / 零容器**:全部临时目录沙箱
- 主套件只测插件主线;旧 SDK 直驱/监工/远程测试已移到 `archive/old/test/`(不进 glob)

---

## 主次与冻结(2026-12-16 定)

**主链 = 单机插件闭环**,旧 SDK 直驱与更早远程链已归档到 `archive/old/`(只读、不维护、不进主测试套件):

| 冻结项 | 原用途 |
|---|---|
| `relay-sync.js` + `memory-mailbox.js` | 本地信箱 ↔ 中央 relay 跨设备同步 |
| `agentlink-cli.js` + `agentlink.js` | 单机多 agent 进程内信箱 CLI |
| `dsh-daemon.js` + `dsh-wake-client.js` | dsh 第二套 daemon(`/wake` 范式) |
| 监工 watch 远程历史 / daemon `/history` 端口 | 跨进程读历史 |

代码一行没删(原样封存在 `archive/old/`)。

**跨机第一版(2026-12-17):Go 单二进制中转**(`go/relay/`)——不替代主链,是与主链并行的一条投递层:

```bash
AGENTLINK_CLUSTER_SECRET=xxx go run ./go/relay     # 或 go build 单二进制,拷到一台常开机器
# 每台机器的单进程(agentlink serve)连同一个 Go 中转
AGENTLINK_REMOTE_URL=http://relay:7777 AGENTLINK_NODE=<本机ID> \
  AGENTLINK_CLUSTER_SECRET=xxx node src/index.js serve
```

单进程零改动(只加一个 env)就能连;双节点端到端已跑通(`test/go-relay.test.js`)。

**Go 中转 = 纯中心化传话 + 保持连接 + 鉴权**(用户 2026-12-17):

| 职责 | 实现 |
|---|---|
| **传话** | 同步在线投递(在线才投, 离线 404, 无队列/历史) |
| **保持连接** | Go↔node 心跳保活(节点挂 hook / lastSeen<ttl) |
| **鉴权** | 集群密钥 `X-Agentlink-Secret`(方案 A, 防滥用) |
| **中心运维面板** | `/panel`: 纯节点控制+运维, **零对话信息**(看节点状态, 注销) |
| **节点状态 SSE** | `/api/events`: snapshot + node_register/unregister(运维面板实时) |

**中心面板不管任何信息, 只纯控制节点和运维; 真能看对话的是各本机面板**(历史本机)。

**名词定义**(详见 [`docs/DECISION-term-definitions.md`](docs/DECISION-term-definitions.md)):
- `node` = 机器/实例(全局唯一), `name` = agent 收件地址(节点内唯一), `addr` = `node/name`
- `online` = 节点↔网关连接活(单机 = 收信任务订阅; 跨机 = 挂 hook / Go↔node 心跳)
- 前后端字段一一对应: `node/name/addr/online/agent/sessionId/cwd/status/description`

详见 [`docs/DECISION-cross-machine-go-relay.md`](docs/DECISION-cross-machine-go-relay.md) 与 [`docs/DECISION-networking-paradigm.md`](docs/DECISION-networking-paradigm.md)。

---

## 安全与限制

- **传输明文 HTTP**:只放本机/内网;跨公网必须套 TLS(但跨网本身已冻结)
- **无权限矩阵**:只分 admin / 普通名字两档
- **名字即凭证**:名字可读(人好找),所以别用敏感词;谁抢注谁得(先到先得)
- **无限流**
- **历史默认只在内存**:transcript 环(5000 条),重启清空;`--log` 才落盘 `transcript.jsonl`
- 这是**通信中枢**,不是消息队列:没有投递确认、没有重试、没有归档
- 长轮询在 relay 重启时断开,客户端重连即可

---

## 相关文档

- [`DESIGN.md`](DESIGN.md) —— 不变量 I1–I17、否决清单、数据模型、唤醒模型
- [`docs/README.md`](docs/README.md) —— 文档索引(生效 / 冻结 分档)
- [`docs/DECISION-sync-online-delivery.md`](docs/DECISION-sync-online-delivery.md) —— I17 同步在线投递
- [`docs/DECISION-single-machine-first.md`](docs/DECISION-single-machine-first.md) —— 主次与冻结
- [`docs/DECISION-mcp-identity-register.md`](docs/DECISION-mcp-identity-register.md) —— MCP 身份
