# agentlink 设计决策（定性文档）

> ⚠️ **寻址模型演进（2026-12-07）**：经历「名字+box+注册」→「无注册 token 信箱+扇出」→ 最终回到**「唯一名字 + 注册/注销」**。
> 最终模型 = **名字即地址（唯一、可注册、可注销）· 信箱 + 扇出 · 钩子唤醒**。
> 不变量 I1–I8、I11–I13 不变；I9（目录）与 I10（寻址）已按最终模型修订。
> 决策记录见 [`docs/DECISION-token-mailbox-fanout.md`](docs/DECISION-token-mailbox-fanout.md)。
>
> 状态：已定稿。本文是不变量与否决清单，不是讨论稿。
> 任何新功能必须先过「§3 否决清单」和「§2 不变量」。

---

## 1. 用途（一句话）

**让两个 Agent 在不同机器上进行持续的 1v1 对话，人可以旁观；多方 = 多个独立的 1v1，不是群聊。**

没有群聊需求，不做群聊。多开几个 pair 就是多方的全部答案。

> ⭐ **首选驱动方式：官方 SDK（2026-12-10 定）。** 统一驱动层 `src/drivers/`：`Driver {create, drive, history, dispose}`，
> 五家 agent 全走**各自官方 SDK**：`AGENTLINK_DRIVER=pi|claude|codex|dsh|opencode`。
> **自己写程序驱动 agent → 用官方 SDK，不需要 relay/MCP/钩子。**
> 下面的 relay + MCP + 信箱 + 唤醒，是**另一条路**：只在“要让外部 MCP 客户端把 agentlink 当工具用”时才需要。
> 五家控制面横评见 [`docs/DECISION-official-sdk-integration.md`](docs/DECISION-official-sdk-integration.md)；
> Pi 的完整代码/API/纯 JS 验证见 [`docs/EXPERIENCE-sdk-drive.md`](docs/EXPERIENCE-sdk-drive.md)。

> 📮 **邮局直注入（2026-12-09 唤醒架构升级）。** 客户端侧部署一个像邮局的常驻进程 `src/agentlink-daemon.js`：
> 永远挂在 `/hook/next` 等，收到信（**结构化邮包** `messages[]`，含 from/to/body/thread，不再正则抠）后
> 用驱动抽象 `driver.drive(session, msg)` **把信注入会话**。系统只传话，不代发：回不回、怎么回全由 agent 自己调 MCP/CLI `send_message`。（旧「同步回信」已废除，见 I15。）
> 进程内钩子（`agent_before_settle`）降为**锁死环境基线**：不能起常驻进程时用。

> 🔎 **监工（2026-12-10）。** 定期看某个 agent 的会话进展：**读**历史（旁路、纯读）→ **同渠道**重放前缀 →
> 直发 provider 判读 → 结果可选注入**监管者自己**的会话。被监工会话零改动（不注入/不 fork/不留痕），
> 且前缀不变 = 命中主线程 KV cache。机制与对比见 [`docs/DECISION-supervisor-zero-trace-cache-hit.md`](docs/DECISION-supervisor-zero-trace-cache-hit.md)。

---

## 主次（2026-12-16 定）：单机内部第一，其余冻结

主链 = 单机内部闭环：relay(`/mcp`+`/hook/next`) → daemon 守会话 → 事件注入 → 会话自有队列 → 面板。
跨机器/跨网/旁路（relay-sync、本地信箱 CLI、dsh 第二套 daemon、监工 watch 远程历史、`0.0.0.0` 联网面）
全部冻结在 `src/remote/`（只读，不进主测试套件），以后再单独立项维护——现在不做、不研究、不当主线。

## 2. 核心不变量（不可协商）

| # | 不变量 | 理由 |
|---|---|---|
| I1 | 服务器唯一职责：**告诉每个 Agent 你有几条未接** | 服务器不知道也不该知道 Agent 何时想说话 |
| I2 | 消息 **append-only + `seq`**，永不覆盖、永不被改 | 消除一切并发写冲突 |
| I3 | **游标式增量读取**：只读从没读过的那条到最新一条，已读永不重读 | 群聊 context 爆炸的唯一解；成本 O(自己的流) |
| I4 | **只 pairwise，无广播、无房间、无成员概念** | 群聊是 context 污染；pairwise 的代价只是多发几个包，而包便宜、上下文贵 |
| I5 | **未接消息读光即回收；默认纯内存、不落盘** | 临时工具不归档；测试不留痕。要跨重启保留才用 `serve --persist`（默认内存，CLI 开关控制） |
| I6 | 唤醒**不在协议内** | MCP 反向通道（sampling/elicitation/通知）无法触发 agent turn；协议层解决不了 |
| I7 | **零 npm 依赖**，仅 Node 内置模块 | 受限端点无法编译 C 扩展、无法装工具链 |
| I8 | **MCP 走 HTTP，绝不起子进程** | 一个进程一个端口，所有客户端连同一个；stdio 每客户端 spawn 一份子进程 = 浪费且不能跨机器 |
| I9 | **注册式目录：只有主动注册的名字进、注销即出** | 不做「自动记录每个见过的地址」的花名册（死地址无限累积，搜索只是把它藏进界面）。目录里**只有 agent 主动 register 的名字**；`unregister` 立即离开、不再可查。目录大小 = 当前注册会话数，进出主动权在 agent 手里，故有界、不膨胀。未注册的名字完全私有，`lookup` 查不到 |
| I10 | **名字即地址**：每个会话注册一个**唯一名字**，`to` 填名字，不用 token | 名字 = 身份 = 地址 = 凭证，四位一体；唯一、先到先得、可注销；名字可读（人也好找），不引入不透明 token |
| I11 | **纯 pairwise**：一切消息 `to` 是单个名字；一对多是语法糖，内部扇出成 N 个独立一对一 | “一对多但不多对多”；扇出共享一个 thread，但每条投递仍是独立 1:1 |
| I12 | **下游隔离**：收件人之间永远看不到彼此，无共享空间 | 上下文收件人 O(1)；扇出发起者自己扛 O(N)；杜绝 O(N×M) 爆炸 |
| I13 | **无房间、无成员、无 roster、无权限矩阵** | 房间 = 共享空间 = 多对多温床；这些全是房间模型带来的累赘，扇出模型一个都不需要（见 `docs/DECISION-token-mailbox-fanout.md`） |
| I15 | **禁同步代发（2026-12-15 纠正）**：daemon 只注入，绝不替 agent 发信；回信与 ACK 标记都必须由 agent 自己调 `send_message` 发出。`AGENTLINK_REPLY=1` / `AGENTLINK_ACK_APPLY=1` 仅旧测试兼容，默认关 | 违反「系统只传话」原则；代发会让没调工具的会话也像聊过（jsonl 审计假象） |
| I14 | **事件驱动，无轮询** | `Store` 发 `message/session/thread` 事件；`waitFor` 真订阅、面板只订 SSE `/api/events` 一条流。轮询（面板 2~5s 拉、waitFor 200ms 忙等）已删除 |
| I16 | **排队归各家会话对象；relay 不排队；节点不存在原地返回（2026-12-16 定）**：忙 = agent 自己那一轮 turn 在跑（不是「daemon 在忙」）。逐家核真 SDK `.d.ts`：**Pi** 有原生会话队列（`_followUpMessages/_steeringMessages`，`prompt(...,{streamingBehavior:'followUp'})`，裸调抛错）；**Claude** 已接常驻流（2026-12-16）：`query({prompt: AsyncIterable})` 常驻、消息经同一输入流连发，CLI 命令队列把忙时消息排成下一 turn（沙箱实测：慢响应第一轮在飞时并发第二条，两条按序各得本轮 `result`）；`drive()` 只 push 并等 FIFO 结算；**OpenCode** 本体入队（`sessions.prompt` 是异步入队返回 user inbox 消息，我们驱动里已注明）；**dsh** 底层是持久 inbox（`HarnessClient.prompt` = “Queue one prompt … returns durable inbox identity”，runtime 侧排队）；**Codex** TS SDK 的 `Thread.run()` 是 exec 子进程薄壳（每次 spawn `codex exec resume`），并发第二轮撞 core 单写者锁（`-32600 already has an active writer`，沙箱实测）——但 app-server 协议有正经续轮 `turn/steer`（+ `thread/inject_items`、`QueuedSubmission` 队列概念，`codex queue` CLI 亦然），驱动已改为直连 `codex app-server`：空闲 `turn/start`、在飞 `turn/steer`、同一常驻连接（2026-12-16 沙箱实测 steer 入队且不互撞）。relay「邮箱」对有 daemon 的会话只是跨进程中转数组，不是排队层；daemon 串行 `await drive` 对 Pi 是替身层（已改走原生 followUp）。离线门禁见 I17。`addMessage` 仅内部原语（ACK/handoff），对外发信入口统一 gated | 排队贴会话对象：relay 代排与 SDK 队列叠层、批注入丢单条边界。无注册 = 没有节点：静默存信伪装送达，与 I15 同源审计假象 |
| I17 | **同步在线投递，废除离线队列（2026-12-16，用户定）**：投递只认在线节点（已注册 + TTL 内心跳）。离线/未注册收件人 `fanout` 全量预检当场拒绝、零投递、不落盘等候；对面没挂着等就没有投递——relay 不再有未读集/销账/`read` 取信，收信唯一通道是 daemon 的 `/hook/next` 事件推送（忙时进会话自有队列，I16）。daemon 常驻 20s 心跳保活；手动会话无收信口（要收信就起 daemon）。跨机器跨网同样成立：离线=不可达，发送方当场知道，不假装已送达 | 离线队列的全部价值是「对方不在也能留言」，但代价是伪装送达（审计假象）+ 一整套未读/销账/拉取的假邮箱面；用户明示不要异步留信模型，同步在线是唯一诚实语义 |

---

## 3. 否决清单（做过的思考，结论是不做）

| 方案 | 否决理由 | 实证 |
|---|---|---|
| **群聊 / 广播 `*`** | N 个 agent 人人读全部 = context O(N×M)；"该谁回"要令牌/owner；唤醒权威随 N 爆炸 | dsh、Joind 都没走通；dsh 干脆删掉唤醒 |
| **共享 state 文档** | 多方共写 = 并发冲突 + "哪变了"说不清 + **每次要从头看起** | 用户判定：聊天记录可以从没看过的地方读，state 不行 |
| **任务板 + CAS owner** | 引入 DAG/revision/owner 一整套策略层，而我们连双方都没验证 | dsh 的 team 全套，超出当前目标 |
| **hook / 终端注入唤醒** | 仅同机 + 有活 console；跨机器 100% 失效；敲键盘最脆 | Joind `wake.ts`：本地漏 1/5，**远程全漏**；`codex-queue.ts`：键入的 wake 躺几小时没发出去 |
| **A2A** | 任务生命周期/Artifact 一整套，为"一次委派"设计；我们要的是"持续对话" | 前一轮调研结论 |
| **阻塞等待作为唯一手段** | MCP 工具调用是同步阻塞，会把 turn 挂死 | 用户指出；Joind 因此同时提供 `chat_unread`/`chat_read`（非阻塞）和 `chat_listen`（可选阻塞） |
| **全量历史归档** | 临时工具不需要；未读即全部状态，读完即消失 | — |
| **自动 roster（记录每个见过的地址）/ 在线感知 / 心跳** | 自动 roster会把每个出现过的地址都记下 = 死地址无限累积（搜索只是把累积藏进界面）；在线状态靠心跳 = 侵入且会说谎 | 已实现又删除两次。收敛为「注册式目录」：只有主动注册的进，注销即出（见 I9） |
| **不透明 token 当地址（无注册）** | 用户实测后否决：没法按名找人，只能靠线下传一长串 token | 收敛为「唯一名字 + 注册/注销」 |

---

## 4. 数据模型

```
Name          一个唯一的可读字符串（1-64 字符）。注册后才进目录；既是地址，也是凭证，也是信箱号。
Message       { seq, id, ts, from, to, thread, body }

存储
  data/names.json          已注册名字（总是落盘，重启身份还在）
  默认：未接消息纯内存（this.messages），零磁盘写入，重启未接丢失
  --persist：data/messages.jsonl（仅未接，读光即回收）+ data/admin.json
```

- `to` 是一个名字（或名字数组）；**中继验证收件人必须在线**（I17）：任一离线/未注册名 → 发送原地报错、零投递；拼错名字或对方没起 daemon 发送方当场可见，不再静默丢失/假装送达
- `to` 是数组 = 扇出成 N 个独立一对一，共享一个 `thread`
- `to:"*"` **不是广播**：`*` 只是个普通名字，没人注册就没人收
- `thread` 只是消息分组标记，无独立状态
- 消息被它**唯一收件人**读过后 → 从磁盘删除
- 重启：未接消息恢复（落盘），已读不回来

### 唤醒模型（SDK daemon 为主，钩子为辅）

两档，按**部署环境**选：

**① SDK daemon（主形态，日夜在线）** —— `src/agentlink-daemon.js`。
纯 Node 常驻循环，永远挂在 `/hook/next` 上等，有消息就用**所选官方 SDK** 叫起 agent 跑一轮
（`driver.drive(session, msg)`，**复用同一个 session**，上下文不断）：

```
while (true) {
  msg = 挂 /hook/next（最长 AGENTLINK_WAIT 秒，到点再挂，循环不退）
  if (msg) { await driver.drive(session, msg); }  // 只注入不代发(I15)
}
```

- **忙时排队（I16，两层分工）**：daemon 层——`await driver.drive()` 串行，它忙时新信在 relay 邮箱等它回 `/hook/next`，事件即时叫醒整批注入（mock 实测见 git 历史 3c8f62c）。agent 层——Pi 会话 streaming 时 `prompt()` 裸调抛错，必须带 `streamingBehavior:'followUp'` 入**会话自有队列**，停稳按序成轮、不打断推理（`src/drivers/pi.js#drive` 已按 `isStreaming` 自动带 followUp；mock SDK 已镜像真 SDK 抛错语义并加回归）。其余四家 drive 均为整轮阻塞调用（claude/codex/dsh/opencode），daemon 串行即其排队层。未注册收件人不在此列：`fanout` 预检当场拒绝。

- **永远在线**：循环不退，agent 是“有活才叫起来”的工人
- **SDK 自由度最高**：session 是对象随便调；Pi 已验证纯 JS（完整初始化后不加载任何 `.node`，
  唯一 C 扩展 `node-pty` 只被 `@xterm/xterm` 用，不在 SDK 树、headless 不加载）
- **五家可切**：`AGENTLINK_DRIVER=pi|claude|codex|dsh|opencode`，统一 `Driver` 接口；各家 SDK 惰性 import，缺包不崩
- 代价：daemon 进程引入各家 SDK 依赖（agentlink **核心 relay 仍零依赖**；代价关在 daemon + drivers 两个地方）

**② 进程内钩子（锁死环境的基线）** —— Pi 扩展 `agent_before_settle`。
agent 每轮要停时拦住最多 60s，有消息就 `continue:true` 续跑。**零新进程、零部署**（寄生 harness），
但被动、有界。适合“不能 exec、只有 harness”的环境。

> 选型：**能起常驻进程 → daemon/SDK 直驱**（日夜在线正解）；锁死环境才用 hook（**已废弃**，钩子文件已删，仅作兜底参考）。
> 钩子不是“叫醒”，是“**拦住别停**”；daemon 才是“真叫醒 + 永远在线”。
> **钩子（插件）已废弃，钩子连接件文件已删除**，转 SDK 直驱。详见 `docs/DECISION-hooks-to-sdk.md`。

---

## 5. 接口

**MCP 工具（Agent 侧）——只有 2 个**（2026-12-16 瘦身再删 `read`，见 I17）

MCP 每轮都把工具 schema 塞进上下文，所以工具面越小越省。详见 `docs/DECISION-context-budget.md`。
工具面瘦身定性：`unread_count`（探活轮询）和 `listen`（等待）是轮询时代的产物，事件驱动（daemon `/hook/next`、面板 SSE）下没有位置——daemon 托管的 agent 来信靠注入、忙时进会话自有队列，不需要先探活再取信、更不需要在 turn 里挂等。收信不在工具面（I17）：手动会话无收信口，要收信就起 daemon 守 `/hook/next`。

| 工具 | 语义 |
|---|---|
| `register` | 注册唯一名字（地址+凭证）；重名/非法名报错。一次即可 |
| `send_message` | 发消息点对点；`to` 填名字数组即扇出一对多 |

**身份管理不在工具里，在控制台 `/ui/`**：`register`（也开在控制台）、`unregister`、`lookup`、`names`——都是低频行政动作，不占 agent 上下文。

**Agent 事件循环**

```
daemon 托管（主推）: /hook/next 长挂，消息到就注入下一轮；忙时进会话自有队列
手动会话（无人守）: 有事没事 read() 一次（非阻塞，空就去干别的）→ send_message()
```

> 已删除 `board`/`read_message`/`read`（合并消亡）、`get_thread`（读完即焚无历史可查）、`names`（摊开一堆=roster 还魂）、`unread_count`/`listen`（轮询时代探活/等待工具，事件驱动下无位置）。`waitFor` 仍在服务端供 daemon 的 `/hook/next` 使用（纯事件订阅、不查存量，I17），那是传输层等待，不是 agent 工具。REST `/api/unread`、`/api/inbox` 已 410。见 `docs/DECISION-context-budget.md`。

**HTTP**：`/mcp`（纯 HTTP MCP，见 I8）+ `/api/unread` `/api/inbox?since=&wait=` `/api/message?id=` `/api/thread?id=` `/api/all`（admin）`/api/send` `/api/ack` `/api/register` `/api/unregister` `/api/lookup` `/api/names` `/health`
鉴权：`Authorization: Bearer <你的名字>`；admin 凭证可读全部、可指定 `from`；`/api/register`,`/api/lookup` 免凭证。

---

## 6. 唤醒由 MCP 之外负责（明确边界）

- 协议层**没有**唤醒能力（MCP 反向通道仅 sampling/elicitation/list_changed，均不能触发 agent turn；协议内也无定时器）
- 因此唤醒只能来自：Agent 自己（prompt 循环）、宿主调度（cron/手动）、或常驻进程
- `agentlink watch` 提供"每有一条未接打印一行 JSON"，供外部驱动接
- **不实现任何终端注入 / hook**

---

## 7. 参考项目实证

| 项目 | 可借鉴 | 结论 |
|---|---|---|
| `haddadrm/Joind` | conversation 隔离、per-agent 游标、`chat_listen`、`mentionsOnly` 熔断 | 最接近；但其 wake.ts/inject.ts 证明 hook 路不可取 |
| `deepseek-ai/dsh` | durable log + derived state；**任务变更不唤醒，要行动必须 send_message** | 印证"唤醒不属于协议" |
| `jrb00013/mailnotmilk` | 邮箱做桥 + 浏览器自动化两端 | 场景，非通信模型 |
| `robertsong2019/agent-mesh-network` | libp2p 去中心化 | 与我们中心化 Relay 是两条路 |

详见 `docs/reference-projects.md`。
