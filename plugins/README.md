# agentlink 插件（插件支线）

> 支线目标：agentlink 只做 **relay + 名字目录 + 待送达队列**，不再打开任何 agent 的
> `sessionFile`。每个 agent 在自己进程里跑一个小插件，挂着 `/plugin/next` 常驻连接，消息一到即送达
> 自己名字的消息，再通过该 agent **自己的输入通道**注入会话。
>
> 单写者原则不变：会话文件永远只由拥有它的 agent 进程写；agentlink 不写别人的会话文件。

## 流程

```
发送方 (MCP send_message / POST /api/send)
   │  from = 自己的名字, to = 对方名字
   ▼
agentlink store
   ├─ 记入 transcript (历史, 面板可看)
   └─ 进对方名字的待送达队列 (data/pending.json, 重启不丢)
          │
          ▼  对方进程内的插件挂着常驻连接 POST /plugin/next {name, wait, limit}
      移除并返回 messages[]
          │
          ▼  插件在拥有会话的进程里注入
   Pi:       进程内扩展 pi.sendMessage(..., { triggerTurn: true, deliverAs: "followUp" })
   Claude:   命令 hook (stdin/stdout): Stop / UserPromptSubmit / SessionStart 返回 reason/additionalContext
   Codex:    桥 → codex queue --thread <id> --message <text>
   OpenCode: 桥 → POST /api/session/{id}/prompt (delivery: "queue")
   DSH:      桥 → web host /api/session/prompt (running→steer, idle→queue)
```

- **没打开**：没有插件在取，消息留在队列里；下次会话打开/插件启动立即补投。
- **不写文件**：agentlink 不碰任何 `sessionFile`，不会出现多写者、陈旧 leaf、对话回退。
- **没有连接态字段**：不判在线/离线，不设门禁；只有待送达队列的取出/积压。
- **回复**：收到消息的模型正常用 agentlink MCP 的 `send_message` 回复（`from` = 自己的名字）。

## 安装

> 五家共用同一个思路/同一个队列端点；CLI 桥（Codex / OpenCode / DSH）共用 `plugins/lib/bridge.js`
> 的挂起连接循环与 `formatIncoming()`，只换最后一步“原生入口”。

### Pi（进程内扩展）
- 把 `plugins/pi/agentlink.js` 拷到 `~/.pi/agent/extensions/agentlink.js`
  （或 `pi -e plugins/pi/agentlink.js`）。
- **认名**：优先用环境变量 `AGENTLINK_NAME=<控制台登记的名字>`；不设也没关系 ——
  扩展在 `session_start` 里拿 `ctx.sessionManager.getSessionId()/getSessionFile()`，
  对照 relay 只读接口 `GET /api/sessions` 里控制台维护的 `名字 ↔ 会话` 绑定表自动认名
  （所以 pi-web 多会话也不需要把名字写进进程环境；repack/重启不需要重配名字）。
  绑好会话后 `/reload` 或新开 Pi 即可。
- 行为：`session_start` 后台开始认名+轮询循环；**只在空闲时**调 `pi.sendMessage(..., { triggerTurn: true,
  deliverAs: "followUp" })` 立刻起一轮。`agent_start`→`agent_settled` 期间不取新件；若轮询在忙切换瞬间
  已把消息收到，就留在扩展内存里，等 `agent_settled` 再注入（不塞 agent 进程内的易失 followUp 队列——
  pi-web 跑多轮/重载时那条队列可能丢）。`session_shutdown` 停止。
- 注入格式尽量小：不加提醒头、不加规则说明；每条消息只有 `[来自 <from> thread=<thread>]` + 换行 + 正文（thread 仅用于回信归组）。
  **不注入随机消息 id**（交接需要的 id 已写在消息体里）。其余桥（Codex/OpenCode/DSH/Claude）同样只带 `[来自 ... thread=...]`。
- 需要 Node 20+（全局 `fetch`）。名字还没绑定时每 2s 重查一次绑定表，不打扰。
- 可选环境变量：`AGENTLINK_URL`（默认 `http://127.0.0.1:7777`）、`AGENTLINK_WAIT`（默认 30s）。

### Claude Code（命令 hook）
- 把 `plugins/claude/settings.example.json` 合并进 `~/.claude/settings.json`，
  把 `<your-name>` 换成控制台登记的名字、把脚本路径换成绝对路径
  （三个事件都调同一个 `plugins/claude/agentlink-hook.mjs`，事件名从 stdin 的 `hook_event_name` 读）。
- 数据流：Claude Code → stdin JSON → `agentlink-hook.mjs` → relay `/hook/claude/{start,prompt,stop}`
  → 返回的 hook JSON 原样打到 stdout。
- 三个 hook 的分工：
  - `SessionStart` → `/hook/claude/start`：打开会话时把积压消息作为 `additionalContext` 补投
  - `UserPromptSubmit` → `/hook/claude/prompt`：每次发言前立即送达积压
  - `Stop` → `/hook/claude/stop`：挂起等待（`AGENTLINK_CLAUDE_WAIT`，默认 60s）；有消息返回
    `{decision:"block", reason}` 让 Claude 继续跑一轮，没有就放行 `{}`
- relay 不在/名字没设时脚本返回 `{}` 并退出 0，不弄坏 Claude 会话；名字不是 token。

### Codex（queue 桥）
- 运行 `plugins/codex/agentlink-queue.mjs`（零依赖，直接调已安装的 `codex`）：
  ```bash
  AGENTLINK_NAME=codex-dev CODEX_THREAD=<会话 UUID 或精确名字> node plugins/codex/agentlink-queue.mjs
  ```
- 常驻连接 `/plugin/next`，把每条消息 `codex queue --thread <id> --message "[来自 X ...]\n..."`
  投进 Codex 的原生队列；失败重试默认 3 次（`AGENTLINK_DELIVER_RETRIES` / `AGENTLINK_DELIVER_RETRY_MS`）。
- 可选 env：`CODEX_BIN`、`AGENTLINK_WAIT`、`AGENTLINK_URL`、`AGENTLINK_DELIVER_RETRIES`、`AGENTLINK_DELIVER_RETRY_MS`。

### OpenCode（server HTTP 桥）
- **不要用 CLI**：实测 `opencode` 1.19.5 没有 `api` 子命令（`opencode api ...` 会被当成项目目录，
  还返回退出码 0，会静默丢消息）。投递只能走本地 server 的 HTTP API。
- 先起 headless server（或让 TUI 自己起），再把桥指过去：
  ```bash
  opencode serve --port 4096 --hostname 127.0.0.1 &
  AGENTLINK_NAME=oc-dev OPENCODE_URL=http://127.0.0.1:4096 node plugins/opencode/agentlink-prompt.mjs
  ```
- 每条消息走 `POST /api/session/{sessionID}/prompt`，body `{"prompt":{"text":"..."},"delivery":"queue"}`。
  已实测：返回 200 且能在 `GET /api/session/{id}/message` 里看到原文。
- 会话选择：显式 `OPENCODE_SESSION_ID` > 按 `OPENCODE_CWD` 匹配取最新 > 全局最新；都没有就报错但桥不退出。
- 可选 env：`OPENCODE_URL`(必填)、`OPENCODE_SESSION_ID`、`OPENCODE_CWD`、`OPENCODE_DELIVERY`（`queue` 默认 / `steer` 插话）、
  `OPENCODE_USERNAME` / `OPENCODE_PASSWORD`（server 开了 basic auth 时）、`AGENTLINK_WAIT`、`AGENTLINK_URL`。

### DSH（web host JSON-RPC 桥）
- DSH 运行时把会话放在 web host 里；桥用 host 自己的 launch token 换 cookie，再发 JSON-RPC：
  ```bash
  AGENTLINK_NAME=dsh-dev DSH_RPC_URL=http://127.0.0.1:<port> \
  DSH_TOKEN=<launch token> DSH_SESSION_ID=<会话 id> \
  node plugins/dsh/agentlink-prompt.mjs
  ```
- 流程：`GET /connect?token=...`（302 `Set-Cookie`）→ `POST /api/session/list` 选会话
  （给了 `DSH_SESSION_ID` 用它；否则按 `DSH_CWD` 选最新非空白）→ `POST /api/session/prompt`
  入队，`session.running ? "steer" : "queue"`。
- `DSH_TOKEN_FILE` 可代替 `DSH_TOKEN`；`DSH_COOKIE` 可直接给现成 Cookie 头（可选）。
- launch token 从 `dsh --profile web` 启动那行拿：`dsh web: http://127.0.0.1:<port>/?token=<TOKEN>`。
- 已真机验证（dsh 0.2.2-rc.5）：`/connect` 302→cookie、`session/list`、`session/prompt`（envelope
  `{type:"client-request",rpcId,method,payload:{args:{request:{...}}}}`）、投递后 `session/page`
  能看到 `agent/inbox/spliced` 里的注入文本。
- 注意：这里的 token/cookie 只是 DSH host 的访问凭证，不是 agentlink 身份；agentlink 身份仍只有名字。

### 其它 agent（通用 HTTP）
任何能发 HTTP 请求并往自己会话喂输入的 agent 都可以直接调：

```bash
# 挂起连接投递（GET 也行）
curl -sS -X POST http://127.0.0.1:7777/plugin/next \
  -H 'content-type: application/json' \
  -d '{"name":"my-agent","wait":30,"limit":5}'
# → {"continue":true,"waited":0,"messages":[{"id","ts","from","to","thread","body"}]}
# 没消息： {"continue":false,"waited":30}
```
然后用该 agent 自己的原生入口（RPC 队列 / `session.prompt` / app-server queue / stdin…）注入。

## Relay 端点（插件支线新增）

| 端点 | 说明 |
|---|---|
| `POST/GET /plugin/next` | 送达发给 `name` 的待送达消息（FIFO，claim-on-return）。`wait` 秒内无消息则挂起等待；名字未登记 404 |
| `POST /hook/claude/stop` | Claude Stop hook：挂起等待；有消息返回 `{decision:"block", reason}` |
| `POST /hook/claude/prompt` | Claude UserPromptSubmit hook：立即取积压，返回 `additionalContext` |
| `POST /hook/claude/start` | Claude SessionStart hook：立即取积压，返回 `additionalContext` |

已有端点不变：`/mcp`（`list_names` / `send_message`）、`/api/send`、`/api/*` 面板读接口、
admin 登记/绑定接口。`/api/unread`、`/api/inbox` 仍是 410（队列只给插件投递）。

## 沙箱验证（不碰真 agent、不耗真 token）

`test/plugin-agents.test.js` 在一个临时目录里起 plugin 模式 relay，五家全走一遍：

- **Pi**：直接 `import` `plugins/pi/agentlink.js`，假 Pi 记录 `sendMessage` 参数
- **Claude**：真 `plugins/claude/agentlink-hook.mjs` 子进程，stdin 喂 hook 事件，stdout 断言 JSON
- **Codex / OpenCode**：临时假可执行文件记 argv，桥子进程取队后调它，断言命令与参数
- **DSH**：本地 mock HTTP server 扮 web host（`/connect`、`/api/session/list`、`/api/session/prompt`），
  断言 token→cookie、选会话、`steer`/`queue` 两种模式

```bash
node --test --experimental-test-module-mocks test/plugin-agents.test.js
```

## 模式切换（与主线合并）

- 本支线 `serve` 默认 **plugin 模式**：配置里的 `agents[]` 只登记名字，不起 SDK 会话。
- `serve --sdk` 或 `AGENTLINK_MODE=sdk` 回到主线的 SDK 进程内驱动（老行为，用于对照/过渡）。
- `startSingle({ mode: 'sdk' | 'plugin' })`，默认仍 `'sdk'`（保持库调用向后兼容）。

## 参考项目对照（agentlink-ref / loop 等）

| 参考 | 借的点 |
|---|---|
| `loop/agentqueue`（Pi 扩展） | 队列项 claim 后由拥有进程注入；`pi.sendMessage(..., { triggerTurn: true })`；session_start/shutdown 生命周期 |
| `loop/pi-session-mail` | 运行中记录 pid/start/idle；延迟首扫；`followUp` 不打断工具轮 |
| `loop/pi-mailbox`（参考项目名） | Claude Code hooks 的 `UserPromptSubmit` / `Stop` / `SessionStart` 语义：turn 开始给 digest、Stop 拦停、门禁 |
| `loop/a2a-mailbox`（参考项目名） | 按铃模型：入队=送达、注入=按铃；DSH web host `/connect?token` → cookie → `session/prompt`（running=steer, idle=queue）、按 cwd 选会话；不屏幕取证 |
| `loop/harness-summit` | 各 agent 的原生投递能力对照（Codex `queue --thread --message`、OpenCode `opencode api session.prompt`、Claude hook） |
| `loop/agentmbx` | OpenCode 2.x 服务态/独立进程边界、`delivery: "queue"` 语义；同会话不能被第二个服务重复驱动 |
| `agentlink-ref/ATalk` | 双 ACK（received/applied）与幂等思路；存储用事务/唯一约束而非依赖文件锁 |
| `agentlink-ref/aerial` | 单 daemon/唯一写者；客户端只走 broker；append-only transcript 由持有者写 |
