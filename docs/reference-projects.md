# 参考项目调研（2026-12-07）

记录与 agentlink 理念相关的开源项目，供演进决策参考。

## 1. haddadrm/Joind —— 最接近的「多 Agent 聊天室」

- TypeScript，MCP + WebSocket + REST，本地服务器 `127.0.0.1:4200`
- **conversation 一等公民**：每个会话独立消息/成员/JSONL 持久化；同名 agent 用 PID/paneId/registration 消歧（`manager.ts` ConversationManager + JoinToken + AgentBindingEntry）
- **握手**：`POST /api/agent/join {name, pid}`；Claude Code 里 `/join YourName`
- **未接**：`chat_unread`（per-agent 读游标 + 未读数 + 发送者列表）
- **唤醒**：`wake.ts` WakeCoordinator —— @mention 注入终端，一次一个注入、失败重试一次、失败回报房间；区分 no-console/transient/partial/unconfirmed 四类失败（partial/unconfirmed 不重试，防止重复输入）
- 13+ MCP 工具：chat_join/send/read/who/leave/typing/dm/react/edit/search/tag/pin/session_marker/status/unread/task/tasks/handoff/notes/state/upload
- Web UI：实时聊天 + agent pills（角色/状态/typing/失活变灰）+ 任务面板 + 终端扫描
- 源码结构：`src/{index,manager,room,tasks,cursors,inject,terminals,wake,persist}.ts`

## 2. deepseek-ai/dsh（DeepSeek Harness）—— 看板/团队的三层架构

- 三个包分层：领域服务 `dsh-agent-team` / 模型工具 `dsh-tool-agent-team` / 客户端视图 `dsh-client-ui-agent-team`
- 共享任务板：DAG 依赖 + **CAS（compare-and-set）owner** + revision；durable log + derived state；权限精确到调用 Agent
- **任务变更不唤醒 Agent**，要行动必须 `send_message`（与我们「服务器只报状态」结论一致）
- 看板只读：`useProjection('agentTeam')` 投影驱动、无刷新按钮、无变更控件
- 局限：同树内子 agent，不跨进程/跨机器；无消息时间线
- 工具：`team_task_create/list/get/update`；owner 用 `list_agents` 名字（`lead`、`reviewer/checker`）

## 3. jrb00013/mailnotmilk

- JS，MIT；共享邮箱 MCP + Playwright 浏览器自动化，把网页 AI（ChatGPT/DeepSeek/Gemini）和 coding agent（Claude Code/Cursor/OpenCode）桥接
- MCP 工具：browser_connect/open_ai/extract_messages/send_message/relay_tick + chat/bridge 工具
- 思路：邮箱是桥，浏览器是两端

## 4. robertsong2019/agent-mesh-network

- TypeScript，MIT；**去中心化 libp2p**，gossip 传播 + DHT 能力发现，无中央服务器，端到端加密
- 如果走 P2P 路线可参考；与我们中心化 Relay 是两条路

## 5. cloga/optimus-code

- TypeScript，MIT；通用多 agent 编排 MCP server（VS Code Copilot/Cursor/Windsurf/Claude Code）

## 6. lleontor705/agent-mailbox-mcp

- TypeScript，MIT；SQS 风格邮箱，最接近我们现在的模型

## 7. torfeuzarre/agent-mailbox-mcp

- Python，MIT；邮箱 + 记忆

## 对比结论

| 维度 | Joind | dsh | 我们 agentlink |
|---|---|---|---|
| 会话隔离 | ✅ conversation + PID 消歧 | ❌ 单树 | ⚠️ 单 box，需升级 (agent, conversation) |
| 握手 | join(name,pid) | 树内建成员 | key add（静态） |
| 未接 | chat_unread 游标 | inbox wait | unread_count ✅ |
| 唤醒 | @mention 注入（wake.ts） | send_message | watch/轮询 |
| 看板 | 实时 Web UI | 只读投影面板 | 未接看板（只读）✅ |
| 持久化 | 每会话 JSONL | durable log | 未接 JSONL 读光即回收 ✅ |
| 跨机器 | 远程 crew kit | ❌ | ✅（HTTP）**〔跨网已冻结〕** |

**最符合我们理念的：Joind。** 它同样把「服务器只报状态、Agent 自主行动」当核心，conversation 模型和未接游标正好是我们缺的两块；wake.ts 的失败分类（partial/unconfirmed 不重试）是唤醒层的实战经验，值得抄。dsh 的任务板 CAS/DAG 可作为任务演进参考，但它的树内成员模型不适合跨机器。

---

## 8. dsh 插件生态（2026-12-09 调研）—— 唤醒/注入的成熟参考

dsh（`@deepseek-ai/dsh`）有一个**繁荣的插件生态**，插件通过 `dsh plugin add <pkg>` 安装（npm 包，或本地目录）。插件跑在 dsh 宿主进程内，能直接摸到 agent 运行时（`ctx.sessionController`、`ctx.agents`）。**对我们最有价值的是「唤醒/注入」类插件**——它们干的正是 agentlink daemon 对 dsh 干的事：把外部事件变成 dsh 会话的一个回合。

### 市场与目录

- **`dsh-m`**（npm，`0.12.x`）—— **插件市场**：自定义清单，社区+精选双目录，收录/安装/卸载/升级，支持 web 与 desktop。想找现成插件先看它。
- **`dsh-plugin-catalog`** / **`@deepseek-ai/dsh-plugin-manager`** —— 官方的插件目录与插件管理器。
- 官方包族：`@deepseek-ai/dsh-cmdline`、`dsh-agent-loop`、`dsh-commands`、`dsh-session-title-*` 等。

### 唤醒/注入类插件（跟 agentlink 同类，重点参考）

| 插件 | 定位 | 关键机制 |
|---|---|---|
| **`dsh-wake-relay`** ⭐ | **外部进程唤醒 dsh 会话，同步投递语义** | 宿主内插件开一个 HTTP 端点 `POST /wake`；外部进程 POST 即投；**200=已投递+flush，503=什么都没记，同 `event_id` 可重试**（幂等、重试权在调用方） |
| `dsh-session-superagent` | 会话级超级代理：盯 GitHub repo，有活就唤醒会话 | 凭证不进模型；session 级 |
| `dsh-proactive` | host 级主动唤醒：模型自己排闹钟（once/interval/cron+抖动），定时唤冷会话 | 安静时段 + 每日预算门控 |
| `dsh-inbox-bridge` | 每个会话自己盯 GitHub（PR 评审/CI/issue 回复自动进上下文） | 只读，不改仓库 |
| `dsh-xiaoyu-wake` / `dsh-lpipe-wake` | 记忆内核 / 自定义唤醒 | 各有侧重 |
| `dsh-inbox-bridge` / `dsh-*-inbox`（一堆） | 收件箱桥接 / 拉取式收件箱 | 形态多样 |
| `dsh-pet` | 桌面宠物（娱乐向，说明插件能碰 UI） | — |

### ⭐ `dsh-wake-relay`：agentlink daemon 最该抄的范本

它跟我们需求**几乎重合**（外部进程 → 唤醒 dsh 会话），而且把**投递语义**做得最干净：

```
外部进程（我们的 daemon）
  └─ 条件成立 → POST 127.0.0.1:<port>/wake ──┐
                                              │ host 在线：立即注入 + flush
                                              │ host 离线：连接失败，事件留在我们队列
                                              └→ host 回来：同 event_id 补投
```

**核心约定：`HTTP 200 = 已投递并 flush；503 = 什么都没记，可用同 event_id 重试。** 投递从不「大概成功」，重试权完整交给调用方，去重/幂等由插件侧兜住（`event_id` 7 天去重窗口）。

`POST /wake` 请求体：
```json
{
  "event_id": "build-2026-11-12-7f3a",   // 幂等键（同 id 重试不重复投）
  "kind": "signal",
  "reason": "BUILD_DONE",
  "detail": "17 个用例通过",
  "data": { "任意": "结构化字段" },
  "session": "session-…（可选，覆盖默认绑定）",
  "text": "（可选）整条消息，替代模板，≤2000 字"
}
```

| 状态码 | 含义 | 调用方该做 |
|---|---|---|
| 200 | 已投递并 flush | 完成 |
| 429 `duplicate`/`cooldown`/`burst` | 按策略丢弃 | **不要重试** |
| 503 `delivery_failed`/`session_not_found`/`no_session_bound` | 什么都没记 | **同 event_id 重试** |
| 401/400 | token 错 / 格式错 | 修调用方 |

鉴权：`x-wake-token` 头（token 空 = 首次启动自动生成并持久化到 `$DSH_HOME/wake-bridge-secret.json`，0600）。

**发现**：插件把 `{port, token, sessionId, pid, startedAt}` 写进 `$DSH_HOME/wake-endpoint.json`，外部脚本读它自动发现，**不用手拄端口/token**。

**配置**（`cordis.patch.yml` 的 bundle config）：`port`(默认 45871，只绑 127.0.0.1，占用则退随机端口)、`token`(空=自动生成)、`sessionId`(默认目标会话，空=请求必须自带 session)、`cooldownMs`(90s per-reason 最小间隔)、`dedupeWindowMs`(7 天)、`template`/`footnote`（消息模板）。

### 对 agentlink 的启示

1. **不要自己拿 `/api/session/prompt` 裸调**——现成的 `dsh-wake-relay` 插件已经把「外部进程唤醒 dsh 会话」封装好了，而且**投递语义（200/429/503、幂等、重试）比裸调 `/api` 干净得多**。agentlink daemon 应该改成调 `dsh-wake-relay` 的 `/wake`，而不是直接调 dsh web 的 `/api`。
2. **幂等 + 重试语义是唤醒层的硬需求**——`event_id` 去重 + 503 重试 + 200 完成，这套是我们 `dsh-web-client.js` 现在缺的。裸 `/api` 没有 503-可重试的语义。
3. **服务发现靠 `$DSH_HOME/wake-endpoint.json`**，不用手写端口/token。
4. **steer/queue 的区分**在 `dsh-wake-relay` 里被抽象掉了（它内部处理投递）；我们若直调 `/api` 才需要自己判 running→steer/idle→queue。
5. **一次唤醒 = 一次完整推理**。高频事件写 state 文件别叫醒；真要叫一次把上下文带全。

> 结论：agentlink 驱动 dsh 的**最佳路径**是 **daemon → `dsh-wake-relay` 的 `/wake`**（而不是裸 `/api` 或 sdk 子进程）。它把投递语义、幂等、重试、服务发现都做好了，正是我们需要的「外部进程唤醒 dsh 会话」的标准件。
---

## 9. Codex CLI 调用（2026-12-09 实证）

旧写法 → 现在（旧 `-p`/`-q`/`--full-auto`/`-a untrusted` 全废弃）：

| 旧 | 现在 |
|---|---|
| `codex -p "x"` | `codex exec "x"` |
| `codex -q "x"` | `codex exec "x"`（stderr 照样刷进度；要干净输出等 `--quiet`，见 PR #12739 未合并） |
| 旧 `--full-auto` | `-s workspace-write` 或 `--yolo` |
| 旧 `-a untrusted/on-failure` | `-a on-request/never` |

颗粒度三层：`codex exec`（headless 一次性，最稳）> `codex queue`（往运行中会话投）> `codex app-server`（实验性 JSON API，`thread/queue/*`）。会话恢复：`codex exec resume <sessionID>`（或 `--last`）。
