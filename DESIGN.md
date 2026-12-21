# agentlink 设计(现行不变量)

> **定位**:让多个 AI 编程 agent(同一台机器)按名字互发消息、被对方进程里的插件注入会话。
> 多方 = 多个独立 1:1,**没有群聊/广播**。人可以只读旁观面板。
> 本文只描述**现行插件主线**;旧 SDK 直驱/旧在线模型已移出主线,只存在于 `legacy-sdk` 分支(标签 `v0.8.0-legacy-sdk`)。
> 改代码前先过 §2 不变量与 §3 取舍清单。

---

## 1. 部件与数据流

| 部件 | 位置 | 职责 |
|---|---|---|
| **relay** | `src/index.js serve` → `src/server.js` + `src/store.js` | 名字目录、待送达队列(`data/pending.json`)、历史窗、SSE、MCP 2 工具、admin 管理接口、SSE 面板伺服 |
| **插件/桥** | `plugins/` | 跑在各 agent 进程内:挂着 `/plugin/next` 常驻连接,消息一到即送达,用该 agent 原生入口注入 |
| **面板** | `panel/`(dist 由 relay 伺服) | 只读观测台 + admin 管理抽屉(登记/绑定/撤销/交接/模板/设置) |
| **agent MCP** | `/mcp` | 只有 `list_names` / `send_message` |

唯一数据流:

```
发送方 send_message(from=自己, to=对方)
  → relay Store.fanout():校验 from/to 均为已登记名字
  → 每条消息 addMessage(进历史窗 + 追加 data/pending.json 待送达队列) + emit message
  → 对方进程内插件经挂起连接即时收到 /plugin/next(FIFO,交给插件后移除)
  → 插件调该 agent 原生注入入口 → 消息出现在对方会话
  → 对方 agent 自己决定是否 send_message 回复(系统不代发)
面板另订一条 SSE /api/events 刷新只读快照。
```

---

## 2. 不变量(不可协商)

| # | 不变量 | 理由 |
|---|---|---|
| **P1** | **名字是地址也是发件人**:`send_message` 显式带 `from`;没有 token 体系、没有身份 header、没有 sessionId-in-header | 简单、可读、可审计;MCP 配置里只有 URL |
| **P2** | **只有 pairwise**:`to` 数组 = N 个独立 1:1,目标之间互不可见;无群聊/广播/成员概念 | 群聊污染上下文,权限/owner 复杂 |
| **P3** | **控制台独占名字与绑定**:登记/绑定/撤销只有 admin 能做;agent 只有 `list_names` + `send_message` | 低频管理动作不占 agent 工具面上下文;防冒名 |
| **P4** | **消息只追加不修改**;双 ACK 标记是发一条新的标记消息,不是改原消息 | 审计事实清晰 |
| **P5** | **单写者**:一个 sessionFile 只由拥有它的 agent 进程写;agentlink 从不打开/驱动/写入任何会话文件 | 避免并发写坏 live 会话(曾发生时间逆转事故) |
| **P6** | **插件原生注入**:注入发生在 agent 自己进程内(Pi `pi.sendMessage`、Claude hooks、Codex `queue`、DSH web RPC、OpenCode server `POST /api/session/{id}/prompt`);没有 daemon 代发 | 注入通道必须是该 agent 自己的官方入口 |
| **P7** | **待送达队列持久化**:发给已登记名字的消息进 `data/pending.json`;对方插件不在就留着,下次上线立刻送达。**没有在线/离线门禁、没有未读集/read/销账** | 不需要对方在线也可靠;消灭在线状态与假邮箱面 |
| **P8** | **系统只传话不代答**:不替 agent 回复、不强迫回复、不替 agent 思考 | 代发会制造没有工具调用的假对话记录 |
| **P9** | **未登记名字当场拒绝**:`from`/`to` 任一未登记 → 整批拒绝零投递 | 拼错名字立刻可见;不留幽灵消息 |
| **P10** | **零 npm 运行时依赖**,纯 Node 内置模块;MCP 走 HTTP 不起子进程 | 受限端点/易部署 |
| **P11** | **事件驱动**:store 发事件 → 插件挂起连接 `/plugin/next` 即时送达、面板 SSE `/api/events`;不靠状态轮询 | 低延迟、逻辑单一 |
| **P12** | **面板只读公开、写要 admin 凭证**:读端点不绑 token;同机回环打开时 relay 自动注入 admin 凭证到页面 | 观测零门槛,写操作受控 |
| **P13** | **面板不自造数据**:没数据就空态;头像 = 模板图标,名字 = 登记名,`sessionId` 只在详情/设置 | 不让机器标识污染主界面 |

---

## 3. 否决清单(结论是不做)

| 方案 | 否决理由 |
|---|---|
| 群聊/广播/房间/成员列表 | 上下文 O(N×M);权限和"该谁回"复杂;只留 pairwise |
| 共享 state 文档 / 任务板 + owner | 并发冲突、读完不知从哪续;超出当前目标 |
| 名字当不透明 token | 没法按名字找人,只能线下传串;收敛为可读名字 |
| 在线/离线门禁、心跳 TTL、未读集、`read`/销账 | 旧线同步在线模型遗留;与持久待送达队列冲突,已整体废除(端点 410) |
| SDK 进程内直驱 / daemon 守护会话 / 监听式收信任务 | 多进程争抢同一 sessionFile 的写权;已移出主线至 `legacy-sdk` 分支 |
| 名字注册/注销/查号暴露为 MCP 工具 | 低频管理动作;占每轮工具 schema;交给控制台 |
| 名字放进配置 header/token | 配置写死身份不可复用;显式 `from` 即可 |
| 会话内自动回复/自动 ACK | 制造假对话;回复和 applied 标记只由 agent 自己发 |
| 插件投递租约/ACK 重投、按名字持久游标 | 聊天消息可重发;引入队列状态、超时/重试、重复注入,消耗额外注意力/token;权衡见 [`docs/DECISION-plugin-delivery-reliability.md`](docs/DECISION-plugin-delivery-reliability.md) |

---

## 4. 数据模型

```
Name     1-64 字符 [A-Za-z0-9][A-Za-z0-9._-]*, 目录内唯一, 控制台登记/撤销
Session  绑定到名字的 agent 会话标识: {name, agent, sessionId, sessionFile, cwd, status, description, registeredAt, lastSeen}
Message  {seq, id, ts, from, to, body, thread, ack?, received?}  (+ ackState 读时计算)
Thread   一组消息的归组键 + 可命名标题(thread-titles.json)
```

存储(`AGENTLINK_DATA_DIR`, 默认 `data/`):

- `data/names.json` — 名字目录 + 绑定元数据(总是落盘)
- `data/pending.json` — 待送达队列(按目标名分组,FIFO;插件送达即移除;撤销名字时清空)
- `data/thread-titles.json` — 对话标题
- `data/admin.json` — admin 凭证(可用 `AGENTLINK_ADMIN_TOKEN` 覆盖)
- `data/instruction-template.json` — 控制台改过的指令模板
- `--log` 时 `data/transcript.jsonl` — 历史窗 append-only;否则历史只在内存(默认 5000 条)

---

## 5. 接口面

- **MCP**(`POST /mcp`, 只有 2 个工具): `list_names`, `send_message`
- **插件接收**: `GET|POST /plugin/next {name, wait?, limit?}` → 挂起连接,有消息立刻送出
- **Claude 钩子桥**: `POST /hook/claude/{start,prompt,stop}`
- **公开读**: `/health`、`/api/names`、`/api/lookup`、`/api/sessions`、`/api/all`、`/api/message`、
  `/api/threads`、`/api/thread`、`/api/instruction-template`、`/api/events`(SSE)
- **写(admin)**: `/api/register`、`/api/bind`、`/api/unbind`、`/api/unregister`、
  `/api/thread/<id>/title`、`/api/handoff`、`PUT /api/instruction-template`
- **发件写(已登记 `from` 或 admin)**: `/api/send`、`/api/ack`、`/api/ack-apply`
- **已移除**: `/api/unread`、`/api/inbox` → 410;旧 MCP 工具已删

详见 [`README.md`](README.md) 与 [`plugins/README.md`](plugins/README.md)。

---

## 6. 面板呈现

- 一条 SSE(`/api/events`)+ 快照刷新;单色主题只在 `panel/lib/theme.js`
- 视图:投递流 / 流向拓扑(节点=名字,有向边=投递)/ 会话(thread)列表 / 详情;默认流为真相
- 双 ACK 状态点(收到/做完)只是观测;不把 1:1 投递伪装成群聊气泡
- 复杂功能默认藏;显示类做成设置开关;QQ 浅色风格
- 面板四词:**模板 / 会话 / 对话 / 消息**

---

## 7. 跨机 Go 中转(实验层,与主线同队列语义)

`go/relay/` + `src/agentlink.js:attachRemoteBridge` 是可选跨机实验层,不再用在线/心跳/hook 模型:

- 跨机地址 `addr = node/name`(机器前缀保证同名可跨机共存);显式 `from` 为发送方跨机地址。
- 中转只做目录 + 每地址 FIFO 待送达队列:`/api/send` 校验目标已登记即入队;`/plugin/next` 挂起连接即时送出。
  未登记地址整批拒绝 404;没有在线/离线门禁。
- 本机桥对本机每个名字各起一个 `/plugin/next` 循环,取到后 `store.addMessage` 进本地待送达队列
  (`from` 保留远程完整地址,`to` 剥成纯本地名);出向发非本地地址经 `/api/send` 交中转。
- 历史仍由各本机 relay 记;Go 中转不带历史、目录面板零对话信息。可选 `AGENTLINK_DATA_DIR`
  把目录+待送达队列持久化到 `relay-state.json`(原子写),未设则仅进程内存。
- 旧 `/hook/next`、`/api/heartbeat` 返回 410;旧在线/心跳代码已删。

说明见 [`go/README.md`](go/README.md)。
