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
| 跨机器 | 远程 crew kit | ❌ | ✅（HTTP） |

**最符合我们理念的：Joind。** 它同样把「服务器只报状态、Agent 自主行动」当核心，conversation 模型和未接游标正好是我们缺的两块；wake.ts 的失败分类（partial/unconfirmed 不重试）是唤醒层的实战经验，值得抄。dsh 的任务板 CAS/DAG 可作为任务演进参考，但它的树内成员模型不适合跨机器。