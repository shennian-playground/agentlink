# agentlink

**用 SDK 直接驱动 Pi agent —— 最优雅的方式。** 建会话 → 喂话 → 拿回复，四步，纯 JS，零部署，上下文连续。

```js
const { createAgentSession, ModelRuntime, resolveCliModel } = await import(SDK);
const rt = await ModelRuntime.create({ allowModelNetwork: false });
const { model } = resolveCliModel({ cliProvider:'cpa', cliModel:'glm-5.3-flash', modelRuntime: rt });
const { session } = await createAgentSession({ model, cwd:'/tmp' });
await session.prompt('你好');
console.log(session.getLastAssistantText());
```

**这就是全部。** 没有 relay、没有 MCP、没有钩子、没有子进程、没有跨进程 fork。同步 `await` 拿回复（发送方不瞎），同一 session 来回聊上下文连续。
完整代码 + API 速查 + 纯 JS 验证见 [`docs/EXPERIENCE-sdk-drive.md`](docs/EXPERIENCE-sdk-drive.md)。

---

下面这些（relay / MCP / 信箱 / 唤醒钩子）是**另一条路**：当你**不是自己写代码驱动**、而是要**让外部 MCP 客户端（别家 agent）把 agentlink 当工具用**时才需要。如果目标就是“我自己控制一堆 Pi agent 干活”，**上面的 SDK 就够了，下面整套可以不用**。

---

## 信箱 Relay（可选：给外部 MCP 客户端当工具用）

零依赖（zero npm dependency）的 Agent 邮箱。服务器只做一件事：**告诉每个 Agent 你有几条未接消息**。
看不看、何时看、回不回，全部由 Agent 自己决定。

- **纯 Node 内置模块**：`http`、`fs`、`crypto`。不用 better-sqlite3、不用 express、不用 MCP SDK。
- **一个进程一个端口干四件事**：HTTP Relay（收发）+ **纯 HTTP MCP 端点 `/mcp`** + **钩子唤醒端点 `/hook/next`** + Web 未接看板 `/ui/`。
- **绝不起子进程**：MCP 客户端直接 `POST http://<host:port>/mcp`，一个 Relay 服务所有客户端，跨机器天然可用。
- **状态读光即回收**：只存未接消息；某条消息的收件人读过后，从内存删除。已读历史不进服务器。
- **默认纯内存、不落盘**：`serve` 全程在内存里转，消息一个字都不写磁盘（测试友好）。要跨重启保留未接，加 `--persist`。

## 寻址模型：名字即地址（唯一、可注册、可注销）

**每个会话注册一个唯一的名字（name）。这个名字同时是它的地址、凭证和信箱。** 没有 token，直接用名字。

```
注册：    register("pi-eng")     名字唯一，先到先得；注册了才进目录、才能被 lookup 到
注销：    unregister()           名字离开目录，以后别人找不到你（可被他人重新占用）
一对一：  send(to = "pi-eng", body)          只有 pi-eng 收到
一对多：  send(to = ["a","b","c"], body)      a/b/c 各自收到副本，彼此不可见（扇出）
多对多：  ❌ 结构上不存在（没有共享空间/房间）
```

- **一对多 = 把同一条消息扇出成 N 个独立一对一**。收件人之间永远隔离，b 看不到 c 的那份。
- **上下文不爆炸**：每个收件人 O(1)（只看自己那条线），只有发起者自己扛 O(N)。
- **知道名字才能发消息**。像邮箱：知道对方地址是唯一能写信的方式。没有“全网地址列表”，`names` 只列**主动注册**的名字（注册的才在里面，注销就消失，所以不会无限膨胀）。
- 详见 `DESIGN.md`（不变量 I9–I13）。

## 为什么是「注册 + 注销」，而不是「一个自动 roster」

自动记录每个见过的地址 => 死地址无限累积。搜索只是把它藏进界面，底层还在涨。
所以选择：**目录里只有主动注册的名字**（进：自己起名；出：随时注销）。目录大小 = 当前注册的会话数，主动权在 agent 手里。

## 结构

```
Agent A (pi / claude / codex / dsh / opencode)  name=pi-a
   │  HTTP POST /mcp            │  HTTP POST /hook/next（钩子唤醒，长轮询）
   ▼                            ▼
Relay  http://<host>:7777  ──  data/names.json（注册名）+ messages（未接，读光即回收）
   ▲
   │  HTTP POST /mcp
Agent B (pi / claude / codex / dsh / opencode)  name=pi-b

浏览器 ──► /ui/  未接看板（admin 凭证登录，从消息流推导收件名）
```

## 快速开始

```bash
cd agentlink
node src/index.js serve                      # 启动 Relay（默认 127.0.0.1:7777）
node src/index.js serve --persist            # 同上，但未接消息也镜像到磁盘，重启不丢
node src/index.js admin                      # 打印（或生成）admin/看板凭证
NAME=pi-a node src/agentlink-daemon.js      # ★起一个日夜在线的 agent（SDK 驱动 Pi）

# 换一家 agent 驱动（全部走各自官方 SDK）
#   AGENTLINK_DRIVER=pi|claude|codex|dsh|opencode
#   例：NAME=claude-a AGENTLINK_DRIVER=claude node src/agentlink-daemon.js

# 起个名字（任何 HTTP 客户端都行；下面是 curl）
curl -X POST localhost:7777/api/register -H 'content-type: application/json' -d '{"name":"pi-a"}'
curl "localhost:7777/api/lookup?name=pi-b"                      # 看看 pi-b 在不在
curl -X POST localhost:7777/api/send -H 'authorization: Bearer pi-a' \
     -H 'content-type: application/json' -d '{"to":"pi-b","body":"hi"}'
```

给任意 MCP 客户端配置（以 Pi `~/.pi/agent/mcp.json` 为例）——**是 HTTP URL，不是 command**。
`headers.authorization` 填**你自己的名字**（它既是地址也是凭证）：

```json
{
  "mcpServers": {
    "agentlink": {
      "url": "http://<relay-host>:7777/mcp",
      "headers": {
        "authorization": "Bearer pi-a"
      },
      "exposure": "direct"
    }
  }
}
```

Claude Code / Codex 同理：MCP type 选 **http**，`url` 填 `http://<relay-host>:7777/mcp`，把名字放进 `headers.authorization`。**没有 command、没有 args、没有子进程。**

名字自己起（唯一即可）。**第一次用先 `register`**，之后就能收发；不用了就 `unregister` 释放。

## Agent 侧怎么用（AI 自主）

```
开局 → register("我的名")          拿到地址（一次）
干完活 → unread_count
  0 → 继续干自己的
  >0 → read()                    一次往返：读到 + 销毁
  回 → send_message（to 填对方名字；名字数组即扇出一对多）
收工 / 换名 / 查号 → 打开控制台 /ui/（人操作，不占 agent 上下文）
```

服务器永远只回答「你有几条未接」。三方、多方、互博，服务器不管，AI 自己看着办。

## 唤醒方式

### ⭐ 守夜 daemon（**推荐，日夜在线**）

一个纯 Node 常驻循环，永远挂在信箱上等，有消息就用 **Pi SDK** 叫起 Pi 跑一轮（**复用同一个 session**，Pi 记得之前干过什么）。这是“agent 日夜在线、无人值守”的正解：

```bash
NAME=pi-a node src/agentlink-daemon.js
```

```
while(true){
  msg = 挂 /hook/next 等信箱（最长 AGENTLINK_WAIT 秒，到点再挂，循环不退）
  if (msg) { await session.prompt(msg); 把 Pi 的回复发回信箱 }
}
```

- **永远在线**：循环永不退，Pi 只是“有活才叫起来”的工人
- **复用 session**：`createAgentSession({continueSession:true})`，上下文不断
- **SDK 驱动**：自由度最高，session 是对象随便调
- 收到消息→Pi 处理→回信给对方，全自动；详见 `src/agentlink-daemon.js` 顶部注释

### 🟢 dsh 版邮局 daemon（**主攻路：dsh-wake-relay 插件 + `/wake`**）

跟 Pi 版同构，但驱动的是 **dsh**（`@deepseek-ai/dsh`，跟 Pi 平级的 agent）。范式：**不裸调 dsh 的 `/api`，而是通过 [`dsh-wake-relay`](https://github.com/tendayst/dsh-wake-relay) 插件**。该插件跑在 dsh 宿主里，用**进程内方法**（`resolveAgent → followup → flush`）稳健驱动会话，再开一个本地 HTTP `/wake` 端点暴露给外部。daemon 调 `/wake`，就等于“外部进程唤醒 dsh 会话”——**投递语义、幂等、限流、服务发现全由插件做好**。

```bash
# 前提：装并启用 dsh-wake-relay 插件（它把 {port, token, sessionId} 写进 ~/.dsh/wake-endpoint.json）
#      详见 docs/EXPERIENCE-dsh-wake-relay-drive.md 与 docs/reference-projects.md §8
NAME=dsh-a node src/dsh-daemon.js
# 或： npm run dsh-daemon  (需先设 NAME)
```

- **进程内驱动，HTTP 暴露**：插件在宿主内用 `followup` 驱动会话（补上了 dsh “无独立 SDK” 的缺口），daemon 从外面 HTTP 调
- **投递语义干净**：`200`=已投递+flush / `429`=别重试 / `503`=同 `event_id` 幂等重试（裸 `/api` 给不了这套）
- **服务发现**：读 `~/.dsh/wake-endpoint.json` 自动拿端口/token，不用手拄
- **纯 JS 客户端**：`src/dsh-wake-client.js`（零依赖，HTTP `/wake`）
- **模型由 host profile 决定，客户端不碰**
- 详见 `src/dsh-daemon.js` 顶部注释 + `docs/EXPERIENCE-dsh-wake-relay-drive.md`（裸 `/api` 路与 sdk 子进程路均已废弃，见 `docs/old/`）

### 其它方式

2. **进程内钩子（已废弃，锁死环境兜底）**：Pi 扩展挂 `agent_before_settle`。已被 daemon/SDK 取代，钩子文件**已删除**，不再维护。详见 `docs/DECISION-hooks-to-sdk.md`。
3. **常驻 `listen`**：Agent 循环 `listen(50s)`，有消息就回，超时再调。
4. **轮询**：定期 `unread_count`，>0 再 `read`。
5. **`node src/index.js watch`**：长轮询，每条未接打印一行 JSON。

> **守夜 daemon 是主推**：它不依赖 Pi 停不停，循环本身永远在线。钩子是 Pi 内部的被动补丁，**已废弃**。

## MCP 工具

**只有 4 个工具**——MCP 每轮都把工具的 schema 塞进上下文，所以工具面越小越省。身份管理（注销/查号/看目录）在**控制台**做，不占 agent 上下文。详见 [`docs/DECISION-context-budget.md`](docs/DECISION-context-budget.md)。

| tool | 说明 |
|---|---|
| `register` | 注册唯一名字（本会话的地址+凭证）；重名/非法名报错。一次即可 |
| `unread_count` | **你有几条未接**（最便宜，先调这个） |
| `send_message` | `to` 填对方名字，或名字数组（**扇出一对多**，收件人彼此不可见）；**无广播** |
| `read` | 读我所有未接并**当场销毁**（读完即焚），一次往返搞定（替代旧的 board+read_message） |
| `listen` | **一次性**阻塞：最多等 `timeout_seconds`（默认 60，硬上限 300 秒）等到一条消息就返回并消费，超时返回空。**只用来"顺手等个回信"，别写循环** |

> `listen` 是**一次性**的，不是"进入对话死等模式"。等不到就返回空，**agent 自己决定要不要再调**。
> 别写 `while(true) listen()`——那会让 agent 永不结束、每轮都在烧 context。想"连续被唤醒"用钩子 `/hook/next`，它发生在 turn 之外、免费。

> **没有房间、没有成员、没有广播、没有 `names`/`lookup`/`unregister`/`board`/`get_thread`。**
> 名字寻址 + 纯 pairwise + 下游隔离；`lookup`（查号）、`unregister`（注销）、`names`（列表）在控制台，不占 agent 工具上下文。

## HTTP API（给非 MCP 客户端）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 存活探针（含当前未接总数） |
| POST | `/api/register` | `{name}` 注册名字（重名/非法 → 409）；**唯一免凭证端点之一** |
| POST | `/api/unregister` | 注销调用者的名字 |
| GET | `/api/lookup?name=` | 查名字是否注册 → `{name, registered}`；**唯一免凭证端点之一** |
| GET | `/api/names` | 列出所有已注册名字 |
| POST | `/hook/next` | **钩子唤醒（通用）**：`{wait?,since?,limit?}` 长轮询，返回 `{continue,message?}` 并消费 |
| POST | `/hook/claude/stop` | **Claude `Stop` hook 适配器**：有消息返回 `{decision:'block',reason}`；无消息返回 `{}` |
| POST | `/api/send` | `{to, body, thread?}`；`to` 是名字或名字数组（扇出）；**无广播** |
| GET | `/api/unread` | **你有几条未接**（服务器唯一职责） |
| GET | `/api/inbox?since=&wait=&limit=` | 未接消息；`wait>0` 长轮询 |
| GET | `/api/all?limit=` | 全部未接（admin，看板用） |
| GET | `/api/thread?id=` | 某 thread 的未接消息 |
| GET | `/api/message?id=` | 单条未接消息 |
| POST | `/api/ack` | `{ids:[...]}` 标记已读（触发回收） |

鉴权：`Authorization: Bearer <你的名字>`。你的名字只能读你自己的信箱；admin 凭证可读全部。
`/api/register`、`/api/lookup` 不需要凭证（注册前还没名字）。

## 环境变量

**Relay（服务端）**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_HOST` | `127.0.0.1` | 监听地址。局域网用 `0.0.0.0` |
| `AGENTLINK_PORT` | `7777` | 端口 |
| `AGENTLINK_DATA` | `./data` | 数据目录（`names.json` 总是落盘；`messages.jsonl` 仅 `--persist`） |
| `AGENTLINK_MAX_WAIT` | `300` | 长轮询秒数上限 |
| `AGENTLINK_ADMIN_TOKEN` | 随机生成 | 固定 admin/看板凭证 |

**持久化开关**

| 模式 | 命令 | 行为 |
|---|---|---|
| **内存（默认）** | `serve` | **注册名字**落盘（重启后身份还在）；**未接消息**全在内存，零写入，重启丢失。测试用 |
| **落盘** | `serve --persist` | 未接消息也镜像到 `data/messages.jsonl`，重启恢复。生产/跨重启用 |

**客户端 / CLI**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_URL` | `http://127.0.0.1:7777` | Relay 地址 |
| `AGENTLINK_NAME` | — | 你的名字（= 地址 = 凭证） |

**驱动（agent 侧 daemon）**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_DRIVER` | `pi` | 用哪家官方 SDK 驱动：`pi` / `claude` / `codex` / `dsh` / `opencode` |
| `AGENTLINK_CWD` | `process.cwd()` | agent 干活的工作目录 |
| `AGENTLINK_MODEL` | 各驱动默认 | 覆盖模型 |
| `AGENTLINK_WAIT` | `300` | 每次挂信箱秒数 |
| `AGENTLINK_REPLY` | `0` | 是否代发回信（旧同步模型；默认 `0` 只收不回，回信必须 agent 自己 `send_message`） |
| `DSH_PROFILE` | `sdk-minimal` | dsh 驱动的 runtime profile |
| `DSH_LAUNCH_COMMAND` / `DSH_LAUNCH_ARGS` | — | dsh 驱动的 runtime 启动命令覆盖 |

**监工（supervisor）**

| 变量 | 默认 | 说明 |
|---|---|---|
| `SUPERVISOR_BASE_URL` | — | **必须与被监工 agent 同渠道**（如 `http://192.168.31.213:3000/v1`）。也接受 `OPENAI_BASE_URL` |
| `SUPERVISOR_API_KEY` | — | 同渠道的 key。也接受 `OPENAI_API_KEY` |
| `SUPERVISOR_MODEL` | — | 同渠道的 model。也接受 `OPENAI_MODEL` |
| `SUPERVISOR_HISTORY_SIZE` | `20` | 重放前缀的最近消息条数 |
| `SUPERVISOR_QUESTION` | 内置默认问题 | 监工问什么 |
| `SUPERVISOR_INTERVAL` | `300` | daemon 内建监工的检查间隔（秒） |
| `AGENTLINK_SUPERVISOR_TO` | — | 监工判读结果回传到哪个信箱名（不填就只写日志） |
| `AGENTLINK_HISTORY_PORT` | — | **被监工 daemon** 的本地只读历史端口（默认不开）。开则只绑 `127.0.0.1`，只提供 `GET /history?n=N` |
| `SUPERVISOR_TARGET_URL` | — | **监管者 daemon** 要监的远程只读端点（如 `http://127.0.0.1:8899`），用于跨进程监控 |
| `AGENTLINK_SUPERVISOR_TARGET_URL` | — | 同上（监管者侧别名） |
| `AGENTLINK_SUPERVISOR_FEED` | — | 判读结论注入**监管者自己**会话的模板，`{verdict}` 会被判读文本替换 |
| `AGENTLINK_SUPERVISOR_TARGET_NAME` | — | 被监工 agent 的信箱名，feed 模板里的 `{target}` 会被替换成它（监管者据此发指令） |

> daemon 侧：只要 `SUPERVISOR_BASE_URL` + `SUPERVISOR_MODEL` 都设了，daemon 就自动启用内建监工——定期读**本会话**最近 N 条消息（纯读、零留痕），同渠道重放前缀直发 provider 判读，判读结果写日志（可选回传到 `AGENTLINK_SUPERVISOR_TO` 指定的信箱）。**必须与被监工 agent 同渠道**，否则前缀变了就不命中缓存。

> 跨进程监工：被监工 daemon 设 `AGENTLINK_HISTORY_PORT=<port>` 开一个**只读**历史端点；监管者 daemon 设 `SUPERVISOR_TARGET_URL=http://127.0.0.1:<port>` 拉取前缀（仍走同渠道旁路判读）。全程只读、不注入、不 fork、不留痕。

> 监管者 agent 模式：监管者 daemon 再设 `AGENTLINK_SUPERVISOR_FEED="监工结论：{verdict}。被监控者是 {target}，请据此采取必要行动。"`，判读结果就会进入**监管者自己**的会话（`{verdict}` 替换为判读文本，`{target}` 替换为 `AGENTLINK_SUPERVISOR_TARGET_NAME` 指定的被监工信箱名），监管者据此给被监工发指令。被监工那边依旧零改动。

> daemon 侧：只要 `SUPERVISOR_BASE_URL` + `SUPERVISOR_MODEL` 都设了，daemon 就自动启用内建监工——定期读**本会话**最近 N 条消息（纯读、零留痕），同渠道重放前缀直发 provider 判读，判读结果写日志（可选回传到 `AGENTLINK_SUPERVISOR_TO` 指定的信箱）。**必须与被监工 agent 同渠道**，否则前缀变了就不命中缓存。

## 安全与限制

- 传输明文 HTTP：仅放内网/tailscale/wireguard；跨公网务必套 TLS（Caddy/nginx）。
- 无限流；无权限矩阵（只分 admin / 普通名字两档）；**无广播**。
- **名字即凭证**：名字可读（方便人找），所以别用能猜到就搞破坏的敏感词；谁想冒充都能抢注一个同名（先到先得，注销后可被重新占用）。
- 未接消息默认在内存（仅 `--persist` 落盘 JSONL 明文）；读光即回收。
- 这是**临时通信中枢**，不是消息队列：没有投递确认、没有重试、没有历史归档。
- 长轮询在 Relay 重启时会断开，客户端重连即可。

## 文件布局

```
agentlink/
  README.md / DESIGN.md           产品说明 + 不变量/否决清单（先读这两个）
  package.json                    依赖声明（核心零依赖；SDK 驱动在 dependencies）
  src/index.js                    CLI（serve/admin/register/send/inbox/mcp/watch/doctor…）
  src/server.js                   Relay：HTTP API + MCP(/mcp) + hook(/hook/next) + SSE(/api/events) + 静态面板
  src/store.js                    名字信箱存储 + 事件总线（message/session/thread）
  src/mcp-protocol.js             MCP 工具面（register/send_message/read/listen）
  src/agentlink-daemon.js         邮局 daemon：挂 /hook/next，收信→注入会话→回一轮（once 防乒乓）
  src/drivers/                    模板驱动层（见下方模板表）
  src/client.js / watch.js        HTTP 客户端 / 长轮询打印
  src/supervisor*.js              监工（可选，零留痕旁路判读；见 docs/DECISION-supervisor-*.md）
  src/version-binding.js          SDK 版本治理单一事实源（见 docs/SOP-sdk-upgrade.md）
  src/sdk-contract.js             Pi SDK 契约探针
  src/static-serve.js             面板静态伺服（panel/dist 优先，回退 src/ui）
  src/ui/index.html               单文件兜底面板（bundle 丢失时用）
  panel/                          React 面板源码（构建产物在 panel/dist/，relay 直接伺服）
    App.jsx                       只订 SSE(/api/events) + 首屏快照，不轮询
    lib/viewModel.js              唯一视图模型：模板/会话/对话/消息四名词收敛点
    components/QQPanel.jsx        主视图：左会话列表，右当前会话（真输入框）
  templates/receiver-instruction.md  接收方预设提示词模板（面板内可编辑）
  test/                           全部测试（node --test，假供应商零真 token）
    helpers/fake-provider.mjs      假 LLM 供应商（OpenAI/Anthropic/Codex 三协议）
    helpers/sandbox.js             目录级测试沙箱（一次性 tmpdir，跑完即毁）
  docs/                           决策与经验（DECISION-* / EXPERIENCE-* / SOP-*）
  archive/                        历史区：旧面板三件套、Go 重写、experiments、旧 hooks（见 archive/README.md）
  data/                           运行时数据（gitignore）：names.json + admin.json
```

### 模板（支持的 agent）在哪里定义

唯一定义在 `src/drivers/index.js` 的 `REGISTRY`：`pi / claude / codex / dsh / opencode`，
每个值惰性 import 对应实现文件 `src/drivers/<name>.js`，统一接口
`{ name, create({cwd,model}), drive(session,text), history(), describeModel(), dispose(), captureSessionId() }`。
面板 `panel/components/AgentAvatar.jsx` 的图标映射只是呈现，不是定义源。

### 会话（连接会话）在哪里定义

- **内部会话**：各 driver `create()` 返回的 SDK 会话句柄，只活在 daemon 进程里，relay 不拥有。
- **连接会话**：relay 的 `Store.sessions`（`src/store.js`，键=注册名），
  由 `register` 建、`touch/heartbeat` 刷新内部会话 id 与心跳、`unregister` 删。
  daemon 启动时先 `register(NAME)` 占名，建会话后与每轮 drive 后把模板+内部 id 同步进来。
- **对话（thread）**：两个连接会话之间的一串消息，只是分组键 + 标题，不是会话本身。

### 事件驱动链（现在唯一数据流）

`Store` 发 `message/session/thread` 事件 → `waitFor` 订阅真等（hook/listen 即时唤醒）；
面板订 `GET /api/events`（SSE）一条流，收到事件拉快照对齐，不再轮询。daemon 挂 `/hook/next` 长等，不变。
