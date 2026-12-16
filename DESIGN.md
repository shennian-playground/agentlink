# agentlink 设计决策（定性文档）

> **定位**：让多个 AI agent 在**同一台机器**上互相发消息，人能在面板上旁观全过程。
> 多方 = 多个独立 1:1，**没有群聊**。
>
> **状态**：已定稿。本文是**不变量与否决清单**，不是讨论稿。
> 任何新功能必须先过 §2 不变量与 §3 否决清单。

---

## 0. 主次（2026-12-16 定）：单机内部第一，其余冻结

**主链 = 单机一个进程全管**，也是本项目现在唯一在做的事：

```
一个进程(agentlink)  src/index.js serve
   ├─ HTTP relay: /mcp /api/* + 面板静态伺服
   ├─ 收信任务×N   每 agent 一个: 注册名字 → 订阅 store 消息 → 收到就 driver.drive 注入
   ├─ store        名字目录 + 历史 + 事件总线(全在这一个进程)
   └─ 面板         只读观测台
        │
drivers/          pi / claude / codex / dsh / opencode（各家官方 SDK）
```

判断标准：**一个进程把 relay + 所有 agent 收信任务全管起来，本机闭环，不需要第二台机器。**

（daemon 独立进程模式保留为兼容层，serve 主推单进程。详见 [`docs/DECISION-single-process.md`](docs/DECISION-single-process.md)。）

跨机器/跨网/旁路（relay-sync、进程内信箱 CLI、dsh 第二套 daemon、监工 watch 远程历史、`0.0.0.0` 联网面）全部冻结在 `src/remote/`——**代码一行没删，但不维护、不研究、不进主测试套件**。以后真要做，**从这里恢复当新立项**。

**跨机第一版（2026-12-17，新增）：Go 单二进制中转**（`go/relay/`）——不替代主链，是与主链并行的一条投递层：单进程(agentlink serve)加 `AGENTLINK_CLUSTER_SECRET` 就能连它，双节点端到端已跑通（`test/go-relay.test.js`）。详见 [`docs/DECISION-cross-machine-go-relay.md`](docs/DECISION-cross-machine-go-relay.md)。

详见 [`docs/DECISION-single-machine-first.md`](docs/DECISION-single-machine-first.md)。

---

## 1. 三个部件，一条数据流

| 部件 | 文件 | 职责 |
|---|---|---|
| **relay** | `src/index.js serve` → `src/server.js` + `src/store.js` | 名字目录、在线判定、事件总线、消息中转、MCP 端点、hook 端点、SSE |
| **邮局 daemon** | `src/agentlink-daemon.js` | 一个 daemon 守一个 agent 会话：注册 → 挂 `/hook/next` → 收到就注入 |
| **驱动层** | `src/drivers/` | 五家 agent 各自的官方 SDK，统一 `Driver` 接口 |
| **面板** | `panel/` | 只读观测台：一条 SSE + 快照，投递拓扑呈现 |

**数据流唯一**：新消息 → `Store.addMessage` → 发 `message` 事件 → 同时被 daemon 的 `/hook/next`（事件订阅）和面板的 SSE（`/api/events`）收到。**没有第二条路，没有轮询。**

---

## 2. 核心不变量（不可协商）

| # | 不变量 | 理由 |
|---|---|---|
| **I1** | **relay 只做三件事**：管名字目录、判在线、中转消息。不理解消息内容、不替 agent 做决定 | 通信中枢不是助理；一旦它开始"替 agent 判断"，审计就没法做了 |
| **I2** | **消息 append-only**，永不覆盖、永不修改 | 消除并发写冲突；消息是事实不是状态 |
| **I3** | **只有 pairwise，无广播、无房间、无成员概念** | 群聊是 context 污染；pairwise 的代价只是多发几个包，而上下文很贵 |
| **I4** | **下游隔离**：收件人之间永远看不到彼此 | 每个收件人 O(自己的流)；杜绝 O(N×M) 爆炸 |
| **I5** | **零 npm 依赖**（relay 核心只用 Node 内置模块） | 受限端点无法编译 C 扩展、无法装工具链 |
| **I6** | **MCP 走 HTTP，绝不起子进程** | 一个进程一个端口服务所有客户端；stdio 每客户端 spawn 一份 = 浪费 |
| **I7** | **唤醒不在协议内** | MCP 反向通道（sampling/elicitation/通知）无法触发 agent turn；协议层解决不了 |
| **I8** | **注册式目录：只有主动注册的名字进，注销即出** | 自动记录每个见过的地址 = 死地址无限累积（搜索只是把它藏进界面）。目录大小 = 当前注册会话数 |
| **I9** | **名字即地址即凭证**：每个会话注册唯一名字，`to` 填名字，不用 token | 名字 = 身份 = 地址 = 凭证，四位一体；唯一、先到先得、可注销；名字可读（人好找） |
| **I10** | **MCP 身份在连接内声明**：`initialize` → `register(name)` 绑定连接；配置零 header；新连接不得冒用已占用名字 | 避免配置写死名字（泄露 + 不可复用 + 各客户端 header 支持不一）；防冒名是底线 |
| **I11** | **身份管理不在工具面**：`unregister` / `lookup` / `names` 在面板做 | 低频行政动作，不该占 agent 每轮上下文 |
| **I12** | **系统只传话，不代发**：daemon 只注入；回信与 ACK 标记必须由 agent 自己调 `send_message` | 代发会让没调工具的会话也像聊过（jsonl 审计假象） |
| **I13** | **事件驱动，无轮询**：`Store` 是唯一事件源；`waitFor` 真订阅、面板只订 SSE 一条流 | 轮询浪费、延迟高、状态易错位 |
| **I14** | **排队归各家会话对象；relay 不排队** | 排队贴会话对象：relay 代排与 SDK 队列叠层、批注入丢单条边界（详见 §5） |
| **I15** | **节点不存在原地返回**：未注册名 `fanout` 全量预检当场拒绝、零投递、不建幽灵信箱 | 静默存信伪装送达，与 I12 同源的审计假象 |
| **I16** | **同步在线投递，废除离线队列**：投递只认在线节点（已注册 + TTL 内心跳）；离线收件人当场拒、零投递、不落盘等候 | 离线队列的全部价值是「对方不在也能留言」，代价是伪装送达 + 一整套假邮箱面。详见 [`docs/DECISION-sync-online-delivery.md`](docs/DECISION-sync-online-delivery.md) |
| **I17** | **主链单一**：单机内部闭环；跨网/旁路冻结在 `src/remote/`，不维护、不研究 | 同时开多条链时，排期上的合理不叠加。详见 [`docs/DECISION-single-machine-first.md`](docs/DECISION-single-machine-first.md) |

---

## 3. 否决清单（做过的思考，结论是不做）

| 方案 | 否决理由 | 实证 |
|---|---|---|
| **群聊 / 广播 `*`** | N 个 agent 人人读全部 = context O(N×M)；"该谁回"要令牌/owner；唤醒权威随 N 爆炸 | dsh、Joind 都没走通；dsh 干脆删掉唤醒 |
| **共享 state 文档** | 多方共写 = 并发冲突 + "哪变了"说不清 + **每次要从头看起** | 用户判定：聊天记录可以从没看过的地方读，state 不行 |
| **任务板 + CAS owner** | 引入 DAG/revision/owner 一整套策略层，而我们连双方都没验证 | dsh 的 team 全套，超出当前目标 |
| **hook / 终端注入唤醒** | 仅同机 + 有活 console；最脆 | Joind `wake.ts` 本地就漏；`codex-queue.ts` 敲键盘的 wake 躺几小时没发出去 |
| **A2A** | 任务生命周期/Artifact 一整套，为"一次委派"设计；我们要的是"持续对话" | 前一轮调研结论 |
| **阻塞等待作为唯一手段** | MCP 工具调用同步阻塞会把 turn 挂死 | 用户指出；Joind 因此同时提供非阻塞读与可选阻塞听 |
| **全量历史归档** | 临时工具不需要；读完即消失 | — |
| **自动 roster（记录每个见过的地址）/ 目录自动发现** | 死地址无限累积，搜索只是把累积藏进界面 | 已实现又删除两次，收敛为「注册式目录」 |
| **不透明 token 当地址（无注册）** | 用户实测后否决：没法按名找人，只能靠线下传一长串 token | 收敛为「唯一名字 + 注册/注销」 |
| **离线队列 / 未读集 / `read` 取信** | 伪装送达 + 一整套假邮箱面（未读数、销账、落盘、跨重启恢复） | I16 废除；REST `/api/unread`、`/api/inbox` 现为 410 |
| **定时心跳保活（跨机在线探测）** | 单机下"挂着等 = 在线"，定时探测是跨机方案的尾巴 | I17 摘除 20s keepalive；在线判定 = 注册 + TTL 内心跳 |
| **多工具 MCP 面（`unread_count`/`listen`/`read`/`names`…）** | 每轮都把 schema 塞进上下文 | 瘦身到 2 个（`register` / `send_message`） |
| **Go 重写 relay / agentd** | 主链纯 JS 足够；Go 重写已**删除**（archive/go-rewrite + frozen 文档），不再有恢复路径 | 已删 2026-12-16 |
| **进程内信箱 CLI（`agentlink` 子命令）** | 与 daemon+MCP 重复，两套寻址两套语义 | 冻结到 `src/remote/agentlink-cli.js` |

---

## 4. 数据模型

```
Name          唯一可读字符串（1-64 字符）。注册后进目录；既是地址，也是凭证，也是信箱号。
Message       { seq, id, ts, from, to, thread, body, ack?, received? }
Session       连接会话实体：{ name, agent(模板), sessionId(内部会话 id), cwd, status,
                            description, registeredAt, lastSeen }
Thread        两个连接会话之间的一串消息；只是分组键 + 可命名标题，不是会话。

存储
  data/names.json           已注册名字 + 会话元数据（总是落盘，重启身份还在）
  data/thread-titles.json   对话标题
  data/admin.json           admin 凭证
  transcript                内存历史环（默认 5000 条，重启清空）；--log 才落 transcript.jsonl
  ❌ 没有未读集、不落盘等候任何消息（I16）
```

- `to` 是一个名字（或名字数组）
- **中继验证收件人必须在线**（I16）：任一离线/未注册名 → 发送原地报错、零投递。拼错名字或对方没起 daemon，发送方当场可见
- `to` 是数组 = 扇出成 N 个独立一对一，共享一个 `thread`
- `to:"*"` **不是广播**：`*` 只是个普通名字，没人注册就没人收
- 消息历史**只供面板观测**，不参与投递；投递只走事件（I13 + I16）

---

## 5. 唤醒模型（SDK daemon 为主）

**① 邮局 daemon（主形态）** —— `src/agentlink-daemon.js`

纯 Node 常驻循环，永远挂在 `/hook/next` 上等（**事件订阅，不轮询、不查存量**），有消息就用所选官方 SDK 叫起 agent 跑一轮：

```
while (true) {
  r = 挂 /hook/next（最长 AGENTLINK_WAIT 秒，到点再挂，循环不退）
  if (r.continue) { await driver.drive(session, 注入格式(r.messages)); }   // 只注入不代发(I12)
}
```

**注入格式极简**（不拼任务书、不要求汇报）：

```
[信箱 pi-a：想回就自己调 send_message 发，不回就不用管]
[来自 pi-b thread=th_xxx id=msg_yyy]
<正文原样>
```

**忙时排队（I14）——两层分工，都不属 relay**：

| 层 | 谁负责 | 机制 |
|---|---|---|
| 会话对象 | **各家 SDK** | Pi 原生 `_followUpMessages`（`prompt(text,{streamingBehavior:'followUp'})`，裸调会抛错）；Claude 常驻输入流 FIFO（CLI 命令队列）；Codex app-server `turn/steer`；dsh runtime 持久 inbox；OpenCode `sessions.prompt` |
| daemon | 串行 `await drive` | 上一轮没跑完就不取下一封；这是**等价替身层**，不是排队层 |

以上各家机制均以真 SDK `.d.ts` / 源码核过（不靠记忆），Codex/Claude 另有沙箱实测。

**② 进程内钩子**：已废弃，文件已删（`docs/frozen/DECISION-hooks-to-sdk.md`）。

---

## 6. 接口

**MCP 工具（Agent 侧）——只有 2 个**

MCP 每轮都把工具 schema 塞进上下文，所以工具面越小越省。

| 工具 | 语义 |
|---|---|
| `register` | 在本连接上认领唯一名字（地址+凭证）；重名/非法名报错；同连接重注册幂等 |
| `send_message` | 发消息点对点；`to` 填名字数组即扇出一对多 |

身份在**连接内**声明：`initialize` → `Mcp-Session-Id` → `register(name)` 绑定 → 后续调用自动带身份。配置里零 header。

**Agent 侧没有收信工具**：daemon 托管的会话靠事件推送进上下文；手动会话（无人守）没有收信口——要收信就起 daemon。

**HTTP**（读公开，写要身份或 admin）：

```
/mcp                         纯 HTTP MCP（I6）
/hook/next                   事件订阅式收信（daemon 用）
/api/events                  SSE：message/session/thread（面板用）
/api/register /api/unregister /api/lookup /api/names
/api/sessions /api/heartbeat /api/send
/api/all /api/threads /api/thread /api/message
/api/handoff /api/ack-apply /api/thread/<id>/title
/api/instruction-template
/health
/api/unread /api/inbox       → 410 Gone（I16）
```

---

## 7. 名词分层（勿混）

| 名词 | 是什么 | 唯一定义源 |
|---|---|---|
| **模板** | 程序类型：pi/claude/codex/dsh/opencode/admin | `src/drivers/index.js` 的 `REGISTRY`（面板图标映射只是呈现） |
| **内部会话** | agent 框架自己的会话（claude sessionId / pi sessionFile / codex threadId / dsh __sessionId / opencode sessionID） | 各家 SDK；agentlink **不拥有**，只在注册时记下 id |
| **连接会话（节点）** | 一个内部会话连上 relay 的实例；注册名是它的地址 | `Store.sessions`（`src/store.js`） |
| **对话（thread）** | 两个连接会话之间的一串消息 | 隐式关联键 + `thread-titles.json` 里的标题 |

面板呈现：**头像 = 模板图标，名字 = 注册名，`sessionId` 只在详情页**（机器标识不上台面）。

---

## 8. 面板呈现原则

- **投递拓扑，不是聊天气泡**：每条消息 = 一次 `from → to` 有向投递；节点 = agent，边 = 投递方向与量。绝不能把 1:1 投递串成"同一场对话"，那会让人误以为收件人彼此知道对方存在
- **读公开、写要 token**：面板是只读观测台，打开网址就能看
- **面板不自造数据**：没数据就显示空，不画假消息
- **复杂功能默认藏**；显示类功能做成设置开关；教程文字删除
- **QQ 浅色**单一风格，配色只在 `panel/lib/theme.js`

依据：[`docs/DECISION-third-party-topology-view.md`](docs/DECISION-third-party-topology-view.md)。

---

## 9. 参考项目实证

| 项目 | 可借鉴 | 结论 |
|---|---|---|
| `haddadrm/Joind` | conversation 隔离、per-agent 游标、`mentionsOnly` 熔断 | 最接近；但其 wake.ts/inject.ts 证明 hook 路不可取 |
| `deepseek-ai/dsh` | durable log + derived state；**任务变更不唤醒，要行动必须 send_message** | 印证"唤醒不属于协议" |
| `jrb00013/mailnotmilk` | 邮箱做桥 + 浏览器自动化两端 | 场景，非通信模型 |
| `robertsong2019/agent-mesh-network` | libp2p 去中心化 | 与我们中心化 relay 是两条路 |

详见 [`docs/reference-projects.md`](docs/reference-projects.md)。
