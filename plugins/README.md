# agentlink 插件（插件支线）

> 支线目标：agentlink 只做 **relay + 名字目录 + 待投队列**，不再打开任何 agent 的
> `sessionFile`。每个 agent 在自己进程里跑一个小插件，长轮询 `/plugin/next` 取走发给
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
   └─ 进对方名字的待投队列 (data/pending.json, 重启不丢)
          │
          ▼  对方进程内的插件长轮询 POST /plugin/next {name, wait, limit}
      出队并返回 messages[]
          │
          ▼  插件在拥有会话的进程里注入
   Pi:      pi.sendMessage(..., { triggerTurn: true, deliverAs: "followUp" })
   Claude:  Stop / UserPromptSubmit / SessionStart hook 返回 reason/additionalContext
   Codex:   codex queue --thread <id> --message <text>
```

- **没打开**：没有插件在取，消息留在队列里；下次会话打开/插件启动立即补投。
- **不写文件**：agentlink 不碰任何 `sessionFile`，不会出现多写者、陈旧 leaf、对话回退。
- **没有"在线"**：没有在线状态字段、没有在线门禁；只有待投队列的取出/积压。
- **回复**：收到消息的模型正常用 agentlink MCP 的 `send_message` 回复（`from` = 自己的名字）。

## 安装

### Pi（进程内扩展）
- 把 `plugins/pi/agentlink.ts` 拷到 `~/.pi/agent/extensions/agentlink/agentlink.ts`
  （或 `pi -e plugins/pi/agentlink.ts`）。
- 启动 pi 时给环境变量：
  ```bash
  AGENTLINK_NAME=<控制台登记的名字> AGENTLINK_URL=http://127.0.0.1:7777 pi
  ```
- 行为：`session_start` 启动轮询循环；收到消息调 `pi.sendMessage(..., { triggerTurn: true,
  deliverAs: "followUp" })`（空闲立即起一轮，忙时等本轮工具跑完再喂）；`session_shutdown` 停止。
- 需要 Node 20+（全局 `fetch`）。名字没设时扩展休眠、不打扰。

### Claude Code（HTTP hooks）
- 把 `plugins/claude/settings.example.json` 的内容合并进 `~/.claude/settings.json`，
  把 `<your-name>` 换成控制台登记的名字（三个 hook 都指向同一个名字）。
- 三个 hook 的分工：
  - `SessionStart` → `/hook/claude/start`：打开会话时把积压消息作为 `additionalContext` 补投
  - `UserPromptSubmit` → `/hook/claude/prompt`：每次发言前立即取走积压
  - `Stop` → `/hook/claude/stop`：长轮询（默认 60s）；有消息返回 `{decision:"block", reason}`
    让 Claude 继续跑一轮，没有就放行
- 名字也可以放在 `Authorization: Bearer <name>`，不是 token，只是名字。

### Codex（queue 桥）
- 运行 `plugins/codex/agentlink-queue.sh`（需要 `codex`、`jq`、`curl`）：
  ```bash
  AGENTLINK_NAME=codex-dev CODEX_THREAD=<codex 会话 id> plugins/codex/agentlink-queue.sh
  ```
- 它长轮询 `/plugin/next`，把每条消息 `codex queue --thread <id> --message "[来自 X] ..."`
  投进运行中的 Codex 会话。

### 其它 agent（通用 HTTP）
任何能发 HTTP 请求并往自己会话喂输入的 agent 都可以直接调：

```bash
# 长轮询取件（GET 也行）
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
| `POST/GET /plugin/next` | 取走发给 `name` 的待投消息（FIFO，claim-on-return）。`wait` 秒内无消息则长轮询等待；名字未登记 404 |
| `POST /hook/claude/stop` | Claude Stop hook：长轮询；有消息返回 `{decision:"block", reason}` |
| `POST /hook/claude/prompt` | Claude UserPromptSubmit hook：立即取积压，返回 `additionalContext` |
| `POST /hook/claude/start` | Claude SessionStart hook：立即取积压，返回 `additionalContext` |

已有端点不变：`/mcp`（`list_names` / `send_message`）、`/api/send`、`/api/*` 面板读接口、
admin 登记/绑定接口。`/api/unread`、`/api/inbox` 仍是 410（队列只给插件取件）。

## 模式切换（与主线合并）

- 本支线 `serve` 默认 **plugin 模式**：配置里的 `agents[]` 只登记名字，不起 SDK 会话。
- `serve --sdk` 或 `AGENTLINK_MODE=sdk` 回到主线的 SDK 进程内驱动（老行为，用于对照/过渡）。
- `startSingle({ mode: 'sdk' | 'plugin' })`，默认仍 `'sdk'`（保持库调用向后兼容）。

## 参考项目对照（agentlink-ref / loop 等）

| 参考 | 借的点 |
|---|---|
| `loop/agentqueue`（Pi 扩展） | 队列项 claim 后由拥有进程注入；`pi.sendMessage(..., { triggerTurn: true })`；session_start/shutdown 生命周期 |
| `loop/pi-session-mail` | 运行中记录 pid/start/idle；延迟首扫；`followUp` 不打断工具轮 |
| `loop/pi-mailbox` | Claude Code hooks 的 `UserPromptSubmit` / `Stop` / `SessionStart` 语义：turn 开始给 digest、Stop 拦停、门禁 |
| `loop/a2a-mailbox` | 按铃模型：入队=送达、注入=按铃；各家用原生通道（Pi 扩展、Codex queue、DSH rpc、OpenCode prompt），不屏幕取证 |
| `loop/harness-summit` | 各 agent 的原生投递能力对照（Codex `queue`、OpenCode `session.prompt`、Claude hook） |
| `agentlink-ref/ATalk` | 双 ACK（received/applied）与幂等思路；存储用事务/唯一约束而非依赖文件锁 |
| `agentlink-ref/aerial` | 单 daemon/唯一写者；客户端只走 broker；append-only transcript 由持有者写 |
