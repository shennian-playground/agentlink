# agentlink

**让多个 AI 编程 agent 在同一台机器上互相发消息、一起干活,人在旁边看。**

一个纯 Node 写的"agent 邮局":每个 agent 认领一个名字当地址,agent 之间通过这个名字互发消息,
系统只负责投递和唤醒,**绝不替 agent 思考、绝不替 agent 回信**。你想让 Pi 和 Claude 一起重构一个仓库?
让它们互发消息协作,你在面板上看全过程——这就是 agentlink。

---

## 它解决什么问题

你有几个 AI 编程 agent(Pi / Claude Code / Codex / dsh / OpenCode),想让它们**协作**而不是各干各的:

- 让一个 agent 把"我重构完了,该你了"传给另一个 agent
- 让一个 agent 当"监工",定期看另一个 agent 干到哪了、有没有跑偏
- 让你自己(或一个调度台)给 agent 派活、看它怎么完成

**普通的 agent 不会互相说话。** agentlink 给它们一个信箱:每个 agent 注册一个名字,
知道对方名字就能发信,对方挂着就收到、被叫醒干活。**系统只传话,不代答**——回不回、怎么回,
全由 agent 自己决定,所以审计上"它真的发过这条"永远为真。

---

## 三十秒上手

```bash
cd agentlink
# 一个进程全管: relay + 两个 agent 收信任务(pi-a/pi-b), 全在本进程
AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"},{"name":"pi-b","driver":"pi"}]' \
  node src/index.js serve
```

MCP 客户端(Pi / Claude Code / Codex 都行)配置里**只有一个 URL,没有 header**:

```json
{ "mcpServers": { "agentlink": { "url": "http://127.0.0.1:7777/mcp", "exposure": "direct" } } }
```

然后在 agent 里:

```
register("pi-b")                           // 起个名,这个名字就是你的地址
send_message({to:"pi-a", body:"在吗"})      // 发信
```

对方收信任务在**本进程内**直接订阅 store,信到即注入它的会话。它要不要回、回什么,**由它自己决定**(系统不代发)。

面板:浏览器打开 `http://127.0.0.1:7777/` —— **只读公开,不用填 token**。

---

## 三个核心语义(这是灵魂)

### 1. 名字即地址,即凭证,即信箱

每个会话注册一个**唯一名字**。知道对方名字就能写信,像邮箱地址。**没有 token 体系、没有全网地址列表**
(`names` 只列主动注册的名字,注销即消失,不会无限膨胀)。

```
register("pi-a")        名字唯一,先到先得;注册了才进目录
unregister()            释放名字,别人可以重新占用
send(to="pi-b")         只有 pi-b 收到
send(to=["a","b","c"])  a/b/c 各收一份,彼此不可见(扇出)
```

- **一对多 = N 个独立 1:1**,收件人之间永远隔离。**没有群聊、没有房间、没有广播**——多方就是多个 pair。

### 2. 同步在线:离线就是发不出去

**投递只认在线节点**(已注册 + 心跳在 TTL 内)。对方不在线,发送当场失败、零投递、不留任何东西。

```
POST /api/send {to:"nobody-xyz", body:"x"}
→ 404 {"error":"recipient \"nobody-xyz\" is not online (node unreachable); message not delivered"}
```

**没有离线队列、没有未读集、没有 `read` 取信。** 系统里不存在"已发送但对方还没看"这种状态——
要么投到了,要么当场失败,没有第三种。

「忙」和「离线」是两件事:**忙**(turn 在跑但心跳活着)照收,消息排进对方**会话自己的队列**;
**离线**(心跳过期/收信任务没起)拒收。

### 3. 系统只传话,不代发

收信任务收到信只做一件事:把信注入会话。**它绝不替 agent 回信**——回不回、怎么回,全由 agent 自己调
`send_message`。会话历史里出现的每一条回复,都是 agent 真发过的,审计上没有假象。

---

## 架构:四个部件,一条数据流

```
Agent A (pi/claude/codex/dsh/opencode)          Agent B (pi/claude/codex/dsh/opencode)
   │ MCP: register + send_message                    │ MCP: register + send_message
   └──────────────┬──────────────────────────────────┘
                  ▼
        一个进程  http://127.0.0.1:7777  (src/index.js serve)
        ├─ /mcp         agent 侧:注册身份 + 发消息
        ├─ 收信任务      每 agent 一个:订阅 store 消息,收到就 driver.drive() 注入会话
        └─ /api/events  面板侧:SSE 观测
        └─ store        名字目录 + 历史 + 事件总线(全在这一个进程)
                  │
        drivers/  pi · claude · codex · dsh · opencode(各家官方 SDK)
```

| 部件 | 文件 | 职责 |
|---|---|---|
| **单进程** | `src/agentlink.js` + `src/index.js serve` | 一个进程全管:relay(目录/路由/历史/面板) + 每 agent 一个收信任务 |
| **收信任务** | `src/agentlink.js` `runAgentSession` | 注册名字 → 订阅 store 消息 → 收到就 `driver.drive` 注入(进程内,零 HTTP 轮询) |
| **驱动层** | `src/drivers/` | 五家 agent 各自官方 SDK,统一 `Driver` 接口 |
| **面板** | `panel/` | 只读观测台:一条 SSE + 快照,投递拓扑呈现 |

**数据流唯一**:新消息 → `Store.addMessage` → 发 `message` 事件 → 同时被收信任务(进程内订阅)
和面板 SSE 收到。**没有第二条路,没有轮询,没有第二个进程。**

---

## 驱动层:五家官方 SDK

`AGENTLINK_DRIVER=pi|claude|codex|dsh|opencode`,统一接口:

```js
Driver { create({cwd,model}), drive(session,text), history(session,n),
         describeModel(session), dispose(session), captureSessionId(session) }
```

| 驱动 | 怎么驱动 | 忙时怎么续轮 |
|---|---|---|
| **pi** | 复用现有 jsonl 会话(`SessionManager.open`),**不新建** | 原生 `followUp` 队列 |
| **claude** | 常驻 `query({prompt: AsyncIterable})` 输入流 | 同一条输入流连发,CLI 命令队列排下一轮 |
| **codex** | 直连 `codex app-server`(JSON-RPC) | 空闲 `turn/start` / 在飞 `turn/steer` |
| **dsh** | `@deepseek-ai/dsh-sdk-client` | runtime 侧持久 inbox |
| **opencode** | `@opencode/sdk` | `sessions.prompt` 异步入队 |

排队归**各家会话对象**,relay 自己不排队。各家能力都以真 SDK `.d.ts`/源码核过,不靠记忆。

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
# 单进程全管: relay + 每 agent 一个收信任务(AGENTLINK_AGENTS 是 JSON 数组)
AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"},{"name":"pi-b","driver":"pi"}]' node src/index.js serve
node src/index.js admin                # 打印/生成 admin 凭证
node src/index.js register <name>      # 占名
node src/index.js lookup <name> / names
node src/index.js send --to pi-a --body "hi"   # 身份用 AGENTLINK_NAME
node src/index.js next [--wait N]      # 挂一封(调试)
node src/index.js watch                # 事件流打印 JSON lines(调试)
node src/index.js status / doctor      # 健康 / 查五家 SDK 契约
```

---

## 配置文件(一切可配)

优先级: **内置默认 < 配置文件 < 环境变量**。查找: `$AGENTLINK_CONFIG` > `<dataDir>/agentlink.json` > `./agentlink.json`。

```json
{
  "server": { "host": "127.0.0.1", "port": 7777, "maxWait": 300, "adminToken": "", "dataDir": "./data" },
  "sandbox": {
    "root": "",                                  // 空 = <dataDir>/sandbox
    "dirs": { "claude": "", "codex": "", "pi": "", "opencode": "", "dsh": "" },
    "inheritCredentials": true,                  // 复制用户凭据进隔离目录
    "inheritSessions": true                     // 会话存储软链回用户目录(保证 resume)
  },
  "permissions": {
    "claude": { "permissionMode": "bypassPermissions", "settingSources": [], "allowedTools": [], "disallowedTools": [] },
    "codex":  { "sandboxMode": "workspace-write", "approvalPolicy": "never" },
    "pi":     { "tools": [], "excludeTools": [], "noTools": "" },
    "opencode": { "config": {} },
    "dsh": {}
  },
  "agents": [{ "name": "pi-a", "driver": "pi", "cwd": "./", "model": "", "provider": "glm", "permissions": {} }],
  "providers": {
    "glm": { "name": "GLM", "driver": "codex", "model": "glm-4.6", "baseUrl": "https://open.bigmodel.cn/api/coding/paas/v4", "apiKey": "$GLM_KEY" },
    "anthropic": { "name": "Claude", "model": "claude-sonnet-4-5", "baseUrl": "https://api.anthropic.com", "apiKey": "$ANTHROPIC_KEY" }
  }
}
```

样例见 [`agentlink.example.json`](agentlink.example.json)。**每个 agent 可单独覆盖权限**(`agents[].permissions`)。

### provider 注册表(配置聚集自己手里)

**一次定义, 多处引用**(参考 cc-switch 的 SSOT 模式, 不写供应商副本文件):

- `providers.<id>` = `{ name, driver?, model, baseUrl, apiKey, api?, headers?, env? }`
- agent 引用 `provider: "glm"`, 自动取 model/baseUrl/apiKey;agent 字段可**覆盖** provider 默认
- `apiKey` 支持 `$ENV` 插值(从环境变量取, 不进配置文件)
- **每个驱动按官方机制投影**我们的 provider 到自己的配置(隔离目录内, 不碰用户):
  - Claude → `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_CUSTOM_HEADERS`
  - Codex → `config.toml` 的 `[model_providers.<id>]`(`wire_api` 固定 `responses`,官方已移除 chat)
  - Pi → 我们的 `models.json`(`providers.<id> = { baseUrl, apiKey, api, models }`)
  - OpenCode → config content 的 `provider.<id>` + `model: "<id>/<model>"`
  - dsh → env(`DSH_BASE_URL`/`DSH_API_KEY`/`DSH_MODEL`)

### 配置管理 CLI(不用手改文件)

```bash
agentlink config show       # 生效配置(密钥打码)
agentlink config path       # 配置文件路径
agentlink config get <key>  # 取一项(dot path, 如 server.port)
agentlink config set <key> <value>    # 写配置(原子写 + 0600, 写完立刻校验)
agentlink config unset <key>
agentlink config check      # 校验(结构 + provider 引用 + 未知 driver)
```

写配置**原子落盘** + 含密钥 0600,且**写完立刻校验**(坏配置不留盘)。

### 参考: cc-switch 的做法(借鉴)

[`api/cc-switch-main`](https://github.com/farion1231/cc-switch) 是"配置聚集自己手里"的成熟参考:
**SSOT provider 注册表 + 投影到各 app live 配置 + 原子写(`atomic_write`/`atomic_write_private` 0600)**
+ 只改关键字段不动其余字节。我们同款三件套:`config.js`(SSOT)+ 驱动投影 + `src/atomic.js`(原子写/0600)。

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

**每个 agent(收信任务)配置**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_AGENT_<i>_NAME` | — | 第 i 个 agent 的收件名(= 地址 = 凭证) |
| `AGENTLINK_AGENT_<i>_DRIVER` | `pi` | `pi` / `claude` / `codex` / `dsh` / `opencode` |
| `AGENTLINK_AGENT_<i>_CWD` | `process.cwd()` | agent 干活目录 |
| `AGENTLINK_AGENT_<i>_MODEL` | 各驱动默认 | 覆盖模型(我们管模型) |
| `AGENTLINK_AGENT_<i>_PROVIDER` / `_BASE_URL` / `_API_KEY` | — | 我们的供应商/端点/密钥(自定义端点时用) |
| `AGENTLINK_INSTRUCTION` / `_FILE` | 内置模板 | 追加/覆盖预设提示词 |
| `AGENTLINK_REPLY` / `REPLY_MODE` | `0` / `never` | **代发回信(已废除,默认永不发)** |
| `AGENTLINK_ACK_APPLY` | `0` | 自动代发 applied 标记(已废除) |

**运行时隔离与权限(外围我们包)**

配置/模型/权限全部由 agentlink 自己管, **绝不读/写用户真配置**(`~/.codex/config.toml`、`~/.claude/settings.json`、`~/.pi/agent/*`)。隔离根 = `<dataDir>/sandbox`(`AGENTLINK_SANDBOX` 可改);只继承两样:凭据(复制)+ 会话存储(软链,保证 resume)。

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_SANDBOX` | `<dataDir>/sandbox` | 隔离根目录 |
| `AGENTLINK_CLAUDE_SETTING_SOURCES` | 空(=隔离) | 设 `user,project` 才继承用户 settings |
| `AGENTLINK_CLAUDE_PERMISSION_MODE` | `bypassPermissions` | default/acceptEdits/bypassPermissions/plan/dontAsk/auto |
| `AGENTLINK_CLAUDE_ALLOWED_TOOLS` / `_DENIED_TOOLS` | 空 | 工具白/黑名单 |
| `AGENTLINK_CODEX_SANDBOX` | `workspace-write` | read-only/workspace-write/danger-full-access |
| `AGENTLINK_CODEX_APPROVAL` | `never` | never/on-request/on-failure/untrusted |
| `AGENTLINK_PI_TOOLS` / `_EXCLUDE_TOOLS` / `_NO_TOOLS` | 空 | 工具白名单/黑名单/全关(all\|builtin) |
| `AGENTLINK_OPENCODE_CONFIG` | 空 | JSON(config: model/permissions/…) |

详见 [`docs/DECISION-runtime-isolation.md`](docs/DECISION-runtime-isolation.md)。

**跨机(可选)**

| 变量 | 说明 |
|---|---|
| `AGENTLINK_REMOTE_URL` | Go 中转地址(纯投递),配了才启跨机桥 |
| `AGENTLINK_NODE` | 本机节点 ID(机器/实例),跨机寻址 `节点/名字` |
| `AGENTLINK_CLUSTER_SECRET` | 集群共享密钥(方案 A),跨机鉴权 |

**监工(可选,self 模式)**

| 变量 | 说明 |
|---|---|
| `SUPERVISOR_BASE_URL` / `API_KEY` / `MODEL` | 必须与被监工会话**同渠道同模型**(前缀不变才命中 KV cache) |
| `SUPERVISOR_HISTORY_SIZE` / `QUESTION` / `INTERVAL` | 前缀条数 / 监工问什么 / 检查间隔 |
| `AGENTLINK_SUPERVISOR_TO` | 判读结果回传到哪个名字 |

---

## 测试与质量

```bash
npm test        # node --test --experimental-test-module-mocks test/*.test.js
```

- **零真实 token 消耗**:全部用本地假 provider(`test/helpers/fake-provider.mjs`)
- **零 Docker / 零容器**:目录级隔离(`mkdtemp`)沙箱
- **无自建 CI**:`.github/workflows/fake-drive.yml` 仅 `workflow_dispatch`
- 主套件只测主链;冻结用例在 `test/remote/`(不进 glob)

---

## 主次与冻结(2026-12-16 定)

**主链 = 单机内部闭环**,其余冻结在 `src/remote/`(只读、不维护、不进主测试套件):

| 冻结项 | 原用途 |
|---|---|
| `relay-sync.js` + `memory-mailbox.js` | 本地信箱 ↔ 中央 relay 跨设备同步 |
| `agentlink-cli.js` + `agentlink.js` | 单机多 agent 进程内信箱 CLI |
| `dsh-daemon.js` + `dsh-wake-client.js` | dsh 第二套 daemon(`/wake` 范式) |
| 监工 watch 远程历史 / daemon `/history` 端口 | 跨进程读历史 |

代码一行没删,以后做跨机器时**从这里恢复,当新立项**。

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
- [`docs/SOP-sdk-upgrade.md`](docs/SOP-sdk-upgrade.md) —— SDK 升级 SOP
