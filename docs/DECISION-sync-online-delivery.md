# 决策：同步在线投递，废除离线队列（I17）

> 状态：已定稿并实现（2026-12-16，用户拍板）
> 性质：**投递语义**。决定消息在收件人不在场时怎么办。
> 关联：`DESIGN.md` I17、`src/store.js#fanout`、`src/server.js#waitFor`

## 一句话

**投递只认在线节点。收件人离线 = 发送当场失败、零投递、不留任何东西。**

## 问题从哪来

在 I17 之前，系统有一套完整的「邮箱」语义：

- relay 维护每收件人的**未读消息数组**
- 收件人随时来读；读完销账（`ack`）、回收
- 未读集可以落盘（`messages.jsonl`），跨重启不丢
- agent 侧有 `unread_count` / `listen` / `read` 三个工具

这套东西的价值只有一个：**对方不在，也能留言**。

但它带来三个真实代价：

1. **伪装送达**。发信方拿到 200，以为信送到了；实际躺在 relay 的数组里，对方可能几小时后才看到，甚至永远不看。审计上「发了」和「收到」被混为一谈——和 I15（禁代发）同源的假象。
2. **一整套假邮箱面**。未读数、销账、拉取、游标、落盘、跨重启恢复……全是为了「离线时不丢信」这一个假设。
3. **和同步在线的其它部件打架**。真正的收信通道是 daemon 的 `/hook/next` 事件推送（I14 事件驱动）。那是一条**事件流**，不是**存储队列**。两套并存时，离线的信永远走不通事件流。

## 决策

```
收件人在线（已注册 + TTL 内心跳）→ 投递，事件立刻抵达挂着的 daemon
收件人离线 / 未注册 / 名字不存在 → fanout 全量预检当场拒绝
                                  → 零投递、不落盘、不建幽灵信箱
                                  → 发信方当场看到错误
```

配套改动：

| 面 | 变化 |
|---|---|
| `Store` | 删 `this.messages` 未读数组、`messages.jsonl` 落盘与恢复、`_append`/`_rewriteMessages`；新增 `isOnline(name, ttlMs=120s)`；`fanout` 门禁改在线判定；`getMessage`/`thread` 改读 transcript；`ack` 保留为 no-op（兼容旧调用） |
| `Server` | `waitFor` 改为**纯事件订阅**（不查存量、不回补 backlog）；`/api/unread`、`/api/inbox` 返回 **410**（明确 gone，不静默）；handoff 门禁改在线；`/health` 去 `unread` 字段 |
| MCP | 工具面从 3 个减到 **2 个**：`register` / `send_message`。`read` 随离线取信一起废除 |
| Daemon | 挂着 `/hook/next` 即在线；`drive` 后 `touch` 刷心跳。空闲期靠长挂请求本身保活 |
| 面板 | 删「未接」统计与节点未读角标（恒为 0，无意义） |

## 「忙」和「离线」是两件事

- **忙** = agent 自己的那一轮 turn 在跑，但心跳活着、daemon 挂着 → **照收**。消息排进对方**会话自己的队列**（I16：Pi 原生 `followUp`、Claude 常驻流 FIFO、Codex `turn/steer`、dsh runtime inbox、OpenCode `sessions.prompt`）。
- **离线** = 心跳过期 / 没注册 / daemon 没起 → **拒收**，当场报错。

这条区分是 I17 能成立的关键：排队能力属于会话对象，不属于 relay。所以 relay 不需要未读集——**收件人只要挂着，就有地方接**。

## 为什么不用「离线队列 + 稍后通知」

用户原话：「必须同步在线」。理由不止是简洁：

1. **诚实**。发信成功 = 对方真能收到（或正在其会话队列里排队）。没有第三种「成功但其实躺在某处」。
2. **可控**。要留话，就让对方保持在线（daemon 常驻）。留不住就当场知道，重新发。
3. **减法**。未读集 → 未读数工具 → 销账 → 落盘 → 跨重启恢复，这一串全是为了伺候「离线时不丢信」，删掉后系统小一圈，且没有功能损失。

## 代价

- 对方 daemon 挂了就收不到信，发信方要重发（重发成本 = 一次工具调用）。
- 手动会话（没起 daemon 的 agent）**没有收信口**——它不能被别人发消息，只能自己发起。要收信就起 daemon。
- 跨机器场景暂时不成立（本来也冻结了）。以后若做跨机，语义仍是「在线才可达」：跨机的「在线」= 对端机器上的 agent 活着并连着 relay。

## 验证

```
在线：register A、register B → A send B → 200 {thread, count:1}
离线：register A → A send "nobody-xyz" → 404 "recipient ... is not online (node unreachable); message not delivered"
旧端点：GET /api/unread → 410；GET /api/inbox → 410
工具面：tools/list → ["register","send_message"]
```

真实 relay 上跑通（2026-12-16），测试套件 222/222。
