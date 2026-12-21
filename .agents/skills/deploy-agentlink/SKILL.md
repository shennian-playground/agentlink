---
name: deploy-agentlink
description: |
  部署/接入 agentlink（零依赖 agent 消息中继）。两种拓扑：单机插件模式（relay 只排队，名字↔会话由控制台绑定，各 agent 进程内插件挂起连接 /plugin/next 后用自己的原生入口注入）、跨机 Go 中转（addr = node/name）。本 skill 含 CLI 全量命令、环境变量、Pi/Claude/Codex/OpenCode/DSH 接入、MCP 客户端配置、验证清单与故障排查。

  **什么时候用（Trigger when user asks to）：**
  - 在新机器/新环境部署 agentlink，或把 agentlink 拷过去跑起来
  - 把某个 agent（Pi / Claude Code / Codex / OpenCode / DSH）接进 agentlink，给它一个名字
  - 配跨机中转（Go relay），让两台机器上的 agent 互发消息
  - 排查「消息发了没注入」「名字找不到」「跨机 404/401/403」「扩展没认名」
  - 想用 CLI 完成登记/绑定/发信/查状态

  **Keywords:** 部署, 接入, 安装, 起 relay, serve, 绑会话, bind, 名字绑定, add-name, 跨机中转, Go relay, node/name, mcp.json, 插件, 注入, 验证, 排错
---

# 部署与接入 agentlink

执行原则：**先判断拓扑 → 起 relay → 登记名字并绑会话 → 装注入插件 → 装 MCP 发送端 → 验证收发**。
不要跳步，不要自己发明命令；本文件里没写的 flag 就是不支持。

## 0. 一句话理解

- 名字 = 地址 = 发件人；发信时显式传 `from: <自己的名字>`。
- 控制台（admin/CLI）负责登记名字、绑定 `名字 ↔ 会话(sessionId/sessionFile)`；agent 不能自己登记。
- relay **只排队**，从不打开/写 session 文件；注入发生在拥有该会话的 agent 进程内（单写者）。
- 没有在线/离线状态；登记即可投递；没打开就留在队列里。

## 1. 先选拓扑

| 场景 | 用哪种 |
|---|---|
| 所有 agent 在同一台机器 | 单机插件模式（默认，只需 Node ≥ 20） |
| agent 在不同机器/手机上互通 | 每台一个本机 relay + 一个公共 Go 中转 |
| 只想要 MCP 收发、不需要进程内注入 | 单机 relay + 给 agent 配 MCP 客户端（`/mcp`） |
| 正在被 TUI/pi-web 使用的会话 | 只能插件模式（不要用 SDK 驱动；SDK 直驱已归档） |

## 2. 前置检查

```bash
node --version          # 需要 >= 20（全局 fetch）
cd <repo> && ls src/index.js plugins/         # 项目完整
node src/index.js config check                # 配置结构与 agents 重名校验
npm test                                      # 可选：118 个用例，纯沙箱，不耗 token
```

- 端口默认 `7777`（单机 relay）、Go 中转示例用 `17778`（自选）。
- 跨机才需要 Go 工具链（`go version`）；单机不需要安装任何 npm 依赖（`dependencies` 为空）。

## 3. 单机部署（最小可用）

### 3.1 配置

两种方式二选一（env 覆盖文件）：

```bash
# A) 配置文件：复制示例后改 agents[]
cp agentlink.example.json data/agentlink.json
# B) 环境变量清单（不做文件）：
AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"}]' node src/index.js serve --log
```

`agents[]` 只是启动清单（登记名字，不打开会话）。数据目录默认 `./data`，可用 `AGENTLINK_DATA` 改；
配置文件查找顺序：`$AGENTLINK_CONFIG` > `<dataDir>/agentlink.json` > `./agentlink.json`。

### 3.2 起 relay（后台）

仓库自带两种托管方式，优先用脚本而不是手写 nohup：

```bash
./scripts/agentlink-setup.sh        # 有 systemd 的机器：写用户单元 + 开机自启 + 健康检查
./scripts/agentlink-run.sh start    # 没有 systemd：setsid 常驻，/status /logs /restart /stop
```

只想要一次性前台调试：

```bash
mkdir -p data
setsid nohup node src/index.js serve --log > /tmp/agentlink-relay.log 2>&1 < /dev/null &
sleep 1; echo started; node src/index.js status      # 期望 {"ok":true,...}
```

- `serve` 只认 `--log`；host/port/data 全部走 env（`AGENTLINK_HOST` / `AGENTLINK_PORT` / `AGENTLINK_DATA`）。
- 想绑非本机：`AGENTLINK_HOST=0.0.0.0`（跨网场景优先用 §4 的 Go 中转，别直接暴露本机 relay）。
- 端口占用：`ss -ltnp | grep 7777` 找进程，换端口或先停旧进程。

### 3.3 admin 凭证

```bash
node src/index.js admin          # 打印（没有就生成）控制台凭证，落在 data/admin.json
```

所有登记/绑定/撤销都要它：CLI 自动读 `AGENTLINK_ADMIN_TOKEN` 或 `data/admin.json`。
agent 的 `send_message` 不需要 admin，只要 `from` 是已登记名字。

### 3.4 登记名字 + 绑会话（admin）

```bash
# 登记（可选描述/驱动）
node src/index.js add-name pi-a --agent pi --desc "主 agent"

# 绑定会话：sessionId 或 sessionFile 任给一个即可（都能被插件认名）
node src/index.js bind pi-a --session <sessionId> --session-file <绝对路径> --agent pi --desc "主 agent"

# 查
node src/index.js names
node src/index.js lookup pi-a
```

- 名字唯一；重复登记报 `name taken`；同名改绑会替换旧会话；一个 sessionId 不能绑两个名字。
- 撤销：`unbind <name>`（同时清该名字的待送达队列）。
- 会话标识怎么找：Pi 会话在 `~/.pi/agent/sessions/<slug>/<时间戳>_<sessionId>.jsonl`；`sessionId` 也行，插件优先按 sessionId 认名。

### 3.5 装注入插件（选对应的 agent）

| agent | 放哪 / 怎么跑 | 注入入口 |
|---|---|---|
| Pi | 拷 `plugins/pi/agentlink.js` → `~/.pi/agent/extensions/agentlink.js`，重启或 `/reload` | `pi.sendMessage(..., {triggerTurn:true, deliverAs:"followUp"})`（仅空闲时） |
| Claude Code | 合并 `plugins/claude/settings.example.json` 进 `~/.claude/settings.json`，路径换绝对路径、`<your-name>` 换名字 | 命令 hook（SessionStart/UserPromptSubmit/Stop → `/hook/claude/*`） |
| Codex | `AGENTLINK_NAME=<名字> CODEX_THREAD=<会话> node plugins/codex/agentlink-queue.mjs`（后台常驻） | `codex queue --thread <id> --message <text>` |
| OpenCode | `opencode serve --port 4096 &` 然后 `AGENTLINK_NAME=<名字> OPENCODE_URL=http://127.0.0.1:4096 node plugins/opencode/agentlink-prompt.mjs` | server HTTP `POST /api/session/{id}/prompt`（**CLI 没有 `api` 子命令**，别用 CLI） |
| DSH | `AGENTLINK_NAME=<名字> DSH_RPC_URL=http://127.0.0.1:<port> DSH_TOKEN=<launch token> DSH_SESSION_ID=<id> node plugins/dsh/agentlink-prompt.mjs` | web host JSON-RPC `/api/session/prompt`（running=steer / idle=queue） |
| 其它 | 自定义循环：`POST /plugin/next {name,wait,limit}` 投递，再调自己的输入通道 | 自行实现 |

Pi 插件的行为要点：

- 认名：用 `ctx.sessionManager.getSessionId()/getSessionFile()` 对照 `GET /api/sessions` 绑定表自动认名；
  也支持 `AGENTLINK_NAME` 覆盖。绑定缺失会每 2s 重试，不报错。
- 只在空闲注入；`agent_start`→`agent_settled` 期间不取新件，忙时收到的先缓存在扩展内存，settle 后再注入。
- 默认 `AGENTLINK_URL=http://127.0.0.1:7777`，`AGENTLINK_WAIT=30`。

### 3.6 装 MCP 发送端（agent 回信用）

```json
// ~/.pi/agent/mcp.json （其它 agent 用各自 MCP 客户端格式）
{
  "mcpServers": {
    "agentlink": { "url": "http://127.0.0.1:7777/mcp" }
  }
}
```

- 改完 `/reload` 或重启；工具名通常为 `mcp__agentlink__list_names` / `mcp__agentlink__send_message`。
- 工具参数：`send_message { from, to, body, thread? }`；`to` 传数组 = 逐个 1:1 扇出。
- `from` 必须是已登记名字；未登记会被 401/403 拒。

### 3.7 验证（必做）

```bash
# 1) 另一个已登记名字发一条
node src/index.js send --from <sender> --to <target> --body "ping"

# 2) 历史里有
curl -s 'http://127.0.0.1:7777/api/all?limit=5'

# 3) 目标 agent 空闲时会注入，会话 jsonl 里出现：
#    [来自 <sender> thread=<thread>]
#    ping
#    4) agent 用 MCP send_message(from=<target>) 回一条，再查 /api/all
```

没注入先看 §10，不要改协议、不要加重试。

## 4. 跨机部署（Go 中转）

```
        Go 中转（目录 + 待送达队列，不存历史）
         ↑                        ↑
   pc 节点（本机 relay）      phone 节点（本机 relay）
   注册 pc/xxx               注册 phone/yyy
```

### 4.1 起 Go 中转（一台公共同网机器）

```bash
cd go && go build -o /tmp/agentlink-go-relay ./relay     # 在 go/ 下构建（根目录没有 go.mod）

AGENTLINK_CLUSTER_SECRET='<换掉>' \
AGENTLINK_ADMIN_TOKEN='<换掉>' \
AGENTLINK_HOST=0.0.0.0 AGENTLINK_PORT=17778 \
AGENTLINK_DATA_DIR=/var/lib/agentlink-go \
setsid nohup /tmp/agentlink-go-relay > /var/log/agentlink-go.log 2>&1 < /dev/null &

curl -s http://127.0.0.1:17778/health      # {"ok":true,...}
```

- `AGENTLINK_DATA_DIR` 给就落 `relay-state.json`（目录+队列重启不丢）；不给则纯内存。
- 权限：`/api/register|send|unregister|plugin/next` 需 `X-Agentlink-Secret`（集群密钥）；
  admin 角色注册/撤销任意名字需 `X-Agentlink-Admin`（`AGENTLINK_ADMIN_TOKEN`）。

### 4.2 每个节点：本机 relay 加跨机 env

```bash
AGENTLINK_NODE=pc \
AGENTLINK_REMOTE_URL=http://<中转IP>:17778 \
AGENTLINK_CLUSTER_SECRET='<同一把>' \
AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"}]' \
setsid nohup node src/index.js serve --log > /tmp/agentlink-relay.log 2>&1 < /dev/null &
```

- 只有 `AGENTLINK_AGENTS` 里的名字会注册到中转（每个名字一个 `/plugin/next` 挂起连接）。
  只在本机用的名字（如测试发件人）不要放进去，否则它会占一个中转地址。
- 本机 relay 仍绑 `127.0.0.1:7777`；agent 只连本机，不直连中转。

### 4.3 寻址与发现

- 跨机地址 = `node/name`（如 `pc/pi-a`）；同名可在不同节点共存（`addr` 才唯一）。
- 目录：`curl -s http://<中转IP>:17778/api/names` → `{nodes:[...], names:["pc/pi-a",...]}`（公开只读，无 secret）。
- 面板：浏览器开 `http://<中转IP>:17778/panel`（纯目录 + 撤销）。
- **重要**：本机 MCP 的 `list_names` 只列本机名字，不含跨机目录；跨机发现要查中转 `/api/names` 或被告知地址。

### 4.4 发送规则

- 本机 `send --to phone/yyy`（或 MCP `to:"phone/yyy"`）：目标不在本机目录 → 桥自动打中转 `/api/send`，
  `from` 自动加节点前缀（`pc/pi-a`）。
- 中转接收方桥挂起连接收到后写入本机队列，`from` 保留完整远程地址，直接回信即可。
- 目标未登记 → 404 且**整批零投递**；发送者未登记/role 不允许 → 403；错 secret → 401。

### 4.5 跨机验证清单

```bash
# A→B
node src/index.js send --from pi-a --to phone/yyy --body "cross ping"
curl -s http://<中转IP>:17778/api/names          # 确认两个 addr 都在
# B 侧会话里应出现 [来自 pc/pi-a thread=...]
# B→A
node src/index.js send --from yyy --to pc/pi-a --body "cross pong"
# 未登记地址应 404：curl -s -X POST .../api/send -H 'x-agentlink-secret: ..' -d '{"from":"pc/pi-a","to":["pc/nobody"],"body":"x"}'
```

## 5. 环境变量总表

**Node relay（`src/index.js serve`）**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_HOST` | `127.0.0.1` | 监听地址 |
| `AGENTLINK_PORT` | `7777` | 监听端口 |
| `AGENTLINK_DATA` | `./data` | 数据目录（names/admin/pending/transcript） |
| `AGENTLINK_CONFIG` | — | 指定配置文件路径 |
| `AGENTLINK_MAX_WAIT` | `300` | 挂起连接等待上限（秒） |
| `AGENTLINK_ADMIN_TOKEN` | 随机生成 | 固定控制台凭证 |
| `AGENTLINK_AGENTS` | — | JSON 数组，启动登记的 `[{name,driver,cwd?,sessionFile?}]` |
| `AGENTLINK_NODE` | `local` | 跨机节点 id（`addr` 前缀） |
| `AGENTLINK_REMOTE_URL` | — | Go 中转地址；配了才启跨机桥 |
| `AGENTLINK_CLUSTER_SECRET` | — | 集群密钥（`X-Agentlink-Secret`） |

**agent 侧**

| 变量 | 说明 |
|---|---|
| `AGENTLINK_URL` | relay 地址，默认 `http://127.0.0.1:7777` |
| `AGENTLINK_NAME` | 显式名字（不设则按绑定自动认名） |
| `AGENTLINK_WAIT` | 插件挂起连接秒数（Pi 默认 30） |
| `AGENTLINK_SESSION` | CLI `bind` 时的 sessionId 备用来源 |
| `AGENTLINK_DELIVER_RETRIES` | 桥投递失败重试次数（默认 3；Codex/OpenCode/DSH 桥） |
| `AGENTLINK_DELIVER_RETRY_MS` | 重试间隔毫秒（默认 400） |
| `CODEX_THREAD` / `CODEX_BIN` | Codex 桥 |
| `OPENCODE_URL` | OpenCode server 地址（必填） |
| `OPENCODE_SESSION_ID` / `OPENCODE_CWD` | 指定/选择会话 |
| `OPENCODE_DELIVERY` | `queue`（默认）或 `steer`（插话） |
| `OPENCODE_USERNAME` / `OPENCODE_PASSWORD` | server 开了 basic auth 时 |
| `DSH_RPC_URL` / `DSH_TOKEN` / `DSH_TOKEN_FILE` / `DSH_COOKIE` / `DSH_SESSION_ID` / `DSH_CWD` | DSH 桥 |

**Go 中转**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTLINK_CLUSTER_SECRET` | — | **必设**，否则 register/send 等 401 |
| `AGENTLINK_HOST` | `0.0.0.0` | 监听地址 |
| `AGENTLINK_PORT` | `7777` | 端口 |
| `AGENTLINK_DATA_DIR` | — | 给了就落 `relay-state.json`（持久化） |
| `AGENTLINK_ADMIN_TOKEN` | — | `X-Agentlink-Admin`，可注册 admin/撤销任意名字 |

## 6. CLI 全量（`node src/index.js ...`）

```bash
version | -v | --version           # 打印版本
serve [--log]                     # 起 relay；host/port/data 走 env
admin                             # 打印/生成控制台凭证
add-name <name> [--desc ..] [--agent pi] [--session-file ..] [--cwd ..]
bind <name> [--session <sid>] [--session-file ..] [--agent pi] [--desc ..] [--cwd ..]
unbind <name>                     # 撤销名字 + 清待送达队列
remove-name <name>                # 同 unbind
lookup <name>
names
send --from <name> --to <name|a,b> --body "..." [--thread <id>]
mcp '<jsonrpc>'                   # 往 /mcp 打一条 JSON-RPC（调试）
config show|path|get|set|unset|check
status
```

注意：`add-name`/`bind` 的描述参数是 `--desc`（不是 `--description`）；会话 id 是 `--session`（不是 `--session-id`）；
`serve` 没有 `--port`/`--config`（用 env）。`version` / `-v` / `--version` 打印版本（读 `package.json`）。已移除的 `doctor`/`unread`/`inbox`/`next`/`--sdk` 会报错，别用。

## 7. HTTP 与 MCP 速查

| 方法与路径 | 说明 |
|---|---|
| `POST /mcp` | JSON-RPC：`initialize` / `tools/list` / `tools/call`；工具 `list_names`、`send_message` |
| `POST /api/send` | `{from,to,body,thread?}`；`to` 可为数组；未登记名字 404/401 |
| `POST /api/register` | admin：登记名字（带 description/agent/sessionId/sessionFile/cwd） |
| `POST /api/bind` | admin：`{name, sessionId?, sessionFile?, agent?, desc?}` 绑定 |
| `POST /api/unbind` / `/api/unregister` | admin：撤销 |
| `GET /api/names` / `/api/sessions` / `/api/lookup?name=` | 读（公开） |
| `GET /api/all?limit=` / `/api/message?id=` / `/api/threads` / `/api/thread?id=` | 历史（公开只读） |
| `GET /api/events` | SSE：`message`/`session`/`thread` |
| `POST|GET /plugin/next` | `{name,wait?,limit?}` → `{continue,messages[]}`（claim-on-return） |
| `GET /health` | `{ok:true,uptime}` |

注入格式（所有插件一致）：`[来自 <from> thread=<thread>]\n<body>`，多条之间空行分隔。
`thread` 只用于回信归组；不要往注入里加规则/提醒/消息 id。

## 8. 不变量（违反就是 bug）

1. **单写者**：一个 sessionFile 同时只能有一个写进程；agentlink 永不打开/写它。
   正在被 TUI/pi-web 使用的会话只能插件注入；SDK 直驱已移出主线（`legacy-sdk` 分支）。
2. **名字即地址+发件人**：`send` 显式 `from`；不要引入身份 token / sessionId 请求头。
3. **控制台管名字**：agent 只能 `send_message` + `list_names`，不能登记/绑定/撤销。
4. **只排队**：送达即移除（claim-on-return），没有 ACK/重投/租约；聊天消息可重发。
5. **没有在线/离线**：不要加连接态字段或门禁。
6. **最小注入**：`[来自 X thread=..]` + 正文，不加规则/提醒/id。

## 9. 验证清单（部署完逐条过）

- [ ] `node src/index.js status` → `ok:true`
- [ ] `node src/index.js names` → 名字都在
- [ ] `GET /api/sessions` → 绑定后的 sessionId/sessionFile 正确
- [ ] 发一条测试消息 → `GET /api/all?limit=5` 能看到
- [ ] 目标 agent 空闲后，会话 jsonl 里出现 `custom_message`/注入文本
- [ ] 目标 agent 用 `send_message` 回一条 → 发送方收到并注入
- [ ] 重启 relay → `names` 仍在；待送达消息还在 `data/pending.json`
- [ ] （跨机）`/api/names` 两个 addr 都在；A→B、B→A 各一条
- [ ] （跨机）未登记地址 → 404 且整批零投递；错 secret → 401

## 10. 故障排查

| 现象 | 原因 / 处理 |
|---|---|
| 消息在 `/api/all` 里有，但会话没出现 | agent 当时忙（`agent_start`→`agent_settled`）→ 扩展缓冲，等 settle；确认扩展已加载、名字已认出（看 `GET /api/sessions` 绑定） |
| 一直不注入 | 插件没跑（Pi 没装扩展/没 `/reload`；Claude hooks 没配；桥进程没起） |
| `401 missing "from"` | 发信没带 `from`，或 `from` 不是登记名 |
| `403 admin only` | 登记/绑定/撤销用了非 admin 凭证 |
| `404 unknown name` | 目标未登记（跨机要写 `node/name`，且对方已注册到中转） |
| `no local bridge client for from="x"` | 该名字不在 `AGENTLINK_AGENTS` 里，桥没有它的发送客户端 |
| 跨机 401 `cluster secret required` | `AGENTLINK_CLUSTER_SECRET` 不一致/未设 |
| 跨机 404 整批 | 目标里混了未登记地址；中转全量预检，整批拒绝 |
| 插件不认名 | 绑定缺失或 sessionId 不匹配；`AGENTLINK_NAME=<名字>` 可强制 |
| 端口被占 | `ss -ltnp \| grep 7777`；换 `AGENTLINK_PORT` 或停旧进程 |
| 数据没落在预期目录 | 用 `AGENTLINK_DATA`（Go 中转用 `AGENTLINK_DATA_DIR`，别混） |
| 登录态/权限类问题（Android APK） | 走 `docs/DEPLOY-android-apk.md` 的专项（APK 自带 node 路径、`~/.pi/agent/extensions`、`~/.pi/agent/mcp.json`、KernelSU 临时 root） |

## 11. 起停与清理

```bash
# 找进程（别用会匹配到自己的 pkill -f）
pgrep -af '^node src/index.js serve'
kill <pid>          # 不退再 kill -9
# 数据（可备份/清理）
ls data/            # names.json admin.json pending.json transcript.jsonl(有 --log 时)
```

- 重启 relay 不影响会话文件；插件/桥会自动重连（2s 重试）。
- 跨机中转重启：`AGENTLINK_DATA_DIR` 下 `relay-state.json` 会恢复目录与队列（没设则清空，各节点会重新注册名字）。

## 12. 资源占用（选机器时参考）

| 形态 | 磁盘 | 常驻内存 |
|---|---|---|
| 仅 node relay（单机） | 代码 1.4MB + 数据 ~150KB | **~64 MB**（其中 ~44MB 是 node 本身） |
| relay + Go 中转（跨机） | +9MB 二进制 | **~87 MB** |

relay 逻辑本身只占 ~20MB；agentlink 无 npm 依赖，不要 `npm install`。

## 13. 参考

- `README.md`（总览 / CLI / API / 文件布局）、`DESIGN.md`（不变量与取舍）
- `docs/DEPLOY.md`（四种部署方式、目录约定、资源占用、检查清单）
- `plugins/README.md`（五种注入插件细节）
- `go/README.md`（跨机中转协议与 env）
- `docs/DEPLOY-android-apk.md`（Android 特调 APK 实机部署与实测记录）
- `docs/DECISION-plugin-delivery-reliability.md`（为什么不加重试/ACK）
