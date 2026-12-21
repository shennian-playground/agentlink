# DECISION: 术语与字段定义(现行标准)

**日期**: 2026-12-19(插件主线重定稿;取代 2026-12-17 的 node/online 版本)
**适用范围**: 单机插件主线(relay + 面板 + 各 agent 进程内插件)与跨机 Go 中转实验层。
跨机只多 `node` 地址前缀与中转侧待送达队列,语义与单机一致(无在线/心跳/hook)。

## 核心术语

| 术语 | 定义 | 备注 |
|---|---|---|
| **名字 name** | agent 的**地址**,也是发消息时的**发件人身份**(`from`)。控制台/CLI 登记,目录内唯一,撤销即消失 | 可读、可复制;不是 token;没有"名字即凭证"那套说法 |
| **模板 template / agent** | 程序类型:pi / claude / codex / dsh / opencode(admin=本系统) | 对应字段 `agent`;决定面板头像与用哪个插件 |
| **会话 session** | agent 框架自己的会话(Claude `sessionId`、Pi `sessionFile`、Codex thread 等) | agentlink **不拥有、不打开、不写**;只在控制台绑定表里记下 `sessionId`/`sessionFile` |
| **名字 ↔ 会话绑定** | 控制台维护 1:1 关系:一个名字对应一个会话标识;同一 sessionId 不能绑两个名字,同名重新绑定替换旧会话 | 管理动作:登记(add/register)、绑定(bind)、撤销(unregister/unbind) |
| **对话 thread** | 两个名字之间一串消息的归组键,可起标题;不是 agent 会话,也不是群聊房间 | 字段 `thread`;消息仍是一条条 1:1 投递 |
| **消息 message** | 一次 `from → to` 投递:一条记录 + 一条进入目标待送达队列的待送达项 | 只 pairwise,无群聊/广播;`to` 数组 = N 个独立 1:1 |
| **待送达队列 pending** | `data/pending.json`:发给某名字、尚未送达给对方插件的消息队列(FIFO) | 对方插件不在就留在队列里;没有在线/离线概念 |
| **插件 plugin** | 跑在各个 agent 进程内的小模块/桥:挂着 `/plugin/next` 常驻连接,消息一到即送达,再用该 agent 自己的原生入口注入会话 | 不写 sessionFile;不替 agent 回复 |
| **投递 receipt / 双 ACK 标记** | `received` = 消息进入待送达队列的观测标记;`applied` = 接收方事后用 `/api/ack-apply` 回发的一条带 `ack` 指向源消息的标记消息 | 只是观测层,不触发注入、不构成销账 |
| **历史窗 transcript** | 内存中最近消息的有界窗口(默认 5000 条,`--log` 时落 `data/transcript.jsonl`) | 只供面板观测与查询;不参与投递 |
| **指令模板 instruction template** | 控制台/面板读写的一段预设文本,`data/instruction-template.json` | **当前注入路径未读取它**(不进入上下文);只是遗留面板字段/草稿,不要当注入提示词 |
| **交接 handoff** | 调度台发起:发一条带交接约定的指令消息 + 建对话 + 命名,要求接收方做完回 applied 标记 | admin only |
| **admin 凭证** | 控制台写操作(登记/绑定/撤销/改名/模板/handoff)用的管理口令 | 与 agent 身份无关;agent 发消息只看 `from` |
| **投递拓扑** | 面板呈现:节点 = 名字,有向边 = 投递方向/量 | 不把 1:1 投递伪装成群聊气泡 |
| **节点 node(仅跨机)** | 机器/实例前缀段,如 `macA`;单机不出现 | 跨机地址的第一段;不是在线状态 |
| **跨机地址 addr** | `addr = node/name`,单机退化为纯 `name` | 跨机目录/路由用 `node/name`;名字仍节点内唯一,同名可在不同节点共存 |
| **中转待送达队列(跨机)** | Go 中转按每个 `addr` 维护 FIFO 待送达队列;可选 `AGENTLINK_DATA_DIR/relay-state.json` 持久化 | 消息只由本机桥 `/plugin/next` 送达;Go 中转不存历史、无在线/心跳 |

### 已废弃并移除的旧术语(不要再使用)

旧线(见 `legacy-sdk` 分支)的"信箱 / 邮箱 / 收信任务 / 收件 / 发件 / 未读集 / 已读 `read` / 销账 /
在线 / 离线 / 心跳 / 种子 / mailbox / daemon 代驱动 / 名字即 token 凭证"全部废止。
对应旧端点只保留明确拒绝:`/api/unread`、`/api/inbox` → 410 Gone(跨机中转的 `/hook/next`、
`/api/heartbeat` → 410 Gone);旧 MCP 工具
(`register`/`unregister`/`whoami`/`unread_count`/`listen`/`read`)已删除。
`status` / `lastSeen` 字段为兼容而保留:`status` 只是控制台标签(默认 `active`),`lastSeen` 只是
最近活动时间(排序用),**都不表示在线**。

## 字段定义

### 会话记录(`store.listSessions` / `GET /api/sessions`)

```json
{ "name":"pi-a", "agent":"pi", "sessionId":"...", "sessionFile":"...",
  "cwd":"/work", "status":"active", "description":"",
  "registeredAt":1700000000000, "lastSeen":1700000000000 }
```

- `name` 唯一;`agent` ∈ pi/claude/codex/dsh/opencode
- `sessionId` / `sessionFile` 是绑定到该名字的 agent 会话标识(可为空字符串)
- 没有 `online` 字段;没有连接态/心跳字段

### 消息记录(`/api/all`、`/api/thread`、`/api/message`)

```json
{ "seq":42, "id":"msg_...", "ts":"2026-12-19T...", "from":"pi-a", "to":"pi-b",
  "body":"...", "thread":"th_...", "ack":null, "received":null }
```

- `seq` 单调递增;`id` 全局唯一;`from`/`to` 都必须是已登记名字(`admin` 可代发)
- 可选 `ack`(指向源消息 id 的 applied 标记)/`received`;读接口附 `ackState:{received,applied}`
- 待送达项在消息基础上多 `pendingSince`;插件收到后从 `data/pending.json` 移除

### 名字目录(`GET /api/names`)

```json
{ "names":["pi-a","claude-b"], "descriptions":{"pi-a":"..."} }
```

跨机 Go 中转 `/api/names` 另带目录条目 `nodes`(无在线字段):

```json
{ "nodes":[{"node":"macA","name":"pi-a","addr":"macA/pi-a",
  "description":"","agent":"pi","sessionId":"","cwd":"","status":"","role":"agent"}],
  "names":["macA/pi-a"], "descriptions":{"macA/pi-a":""} }
```

跨机消息:`from = 发送方 addr`(如 `macA/pi-a`),`to = 目标 addr`;本机桥入本地 store 时
`to` 剥成纯本地名,`from` 保留完整 addr 便于直接回信。

### 面板四词(UI 固定用词)

**模板(template) / 会话(session) / 对话(thread) / 消息(message)**。
面板数据源:`/api/names`、`/api/sessions`、`/api/all`、`/api/threads`、`/api/thread`、`/api/message`、
`/api/instruction-template`、`/api/events`(SSE);写操作走 admin 凭证。

## 关键约定

1. **身份 = 显式 `from`**:`send_message` 带 `from` = 自己的名字(跨机为 `node/name`);没有身份 header、
   没有身份 token、没有 sessionId-in-header。跨机传输鉴权另用集群共享密钥 `X-Agentlink-Secret`。
2. **控制台独占名字管理**:agent 不能登记/绑定/撤销名字;MCP 只有 `list_names` + `send_message`。
   跨机中转侧本地桥的登记/撤销由控制台启停的桥代做(cluster secret + 显式 `from`)。
3. **单写者**:一个 sessionFile 只有拥有它的 agent 进程能写;agentlink 只排队 + 插件走原生入口注入。
4. **无在线门禁**:消息发给已登记名字即入待送达队列;未登记名字当场报错,零投递。
5. **字段名固定**:前后端同名同义;改字段必须同步后端 + 面板 + 本文档。
