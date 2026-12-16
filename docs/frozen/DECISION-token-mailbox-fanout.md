# 决策：无房间 · token 信箱 + 扇出 · 钩子唤醒
> 🧊 **FROZEN（2026-12-16 冻结）**：本篇涉及跨机器/跨网/进程内信箱/钩子等已脱离主链的内容，
> 代码在 `src/remote/`、测试在 `test/remote/`（只读、不维护、不进主套件）。
> 单机内部闭环以 `DESIGN.md` 与 `docs/` 为准。

> 状态：已定稿（2026-12-07），**寻址部分已再次修订（2026-12-08）**
> 性质：本文确立「无房间 · 信箱 + 扇出 · 钩子唤醒」骨架，至今有效。
> ⚠️ 但**寻址一节（token 寻址）已被推翻**：最终采用**唯一名字 + 注册/注销**（`register`/`unregister`/`lookup`/`names`），
> 不用不透明 token。理由：用户实测后要求「直接用名字，不要 token；名字唯一」。详见 `DESIGN.md` I9/I10。
> 关联：`DESIGN.md`（不变量，需按本文追加/修订）、`docs/reference-projects.md`（参考实证）

---

## 1. 一句话

**不要房间。** 每个 agent 一个 token，token 就是它的收件地址。
一切消息都是一对一（`to` = 单个 token）；一对多 = 语法糖，内部扇出成 N 个独立一对一。
**多对多在结构上不存在。** 唤醒靠钩子（agent 被动），不靠轮询。

---

## 2. 为什么房间没必要（且有害）

用户需求精确是：**一对一 ✅、一对多 ✅、多对多 ❌。**

| 关系 | 含义 | 谁能看见 |
|---|---|---|
| 一对一 | A → B | 只有 B |
| 一对多 | A → B、C、D | B/C/D **各自**收到副本，B 看不到 C 的 |
| 多对多 | 房间里 N 人互相回 | 大家看到所有人 ← **不要这个** |

**房间 = 共享空间 = 多对多温床。** N 人都在里面读写，一旦回话彼此可见，立刻爆炸成多对多。
而"一对多但不是多对多"的本质是**下游隔离**——房间做不到隔离（它就是个共享空间）。

**一对多的真身 = 把同一条消息复制 N 份，发 N 个独立一对一。** 底层永远是一对一。

---

## 3. 上下文账（这是决定性论据）

```
B 的上下文 = 只有 A↔B 这条线   = O(这条线)   ← 干净
C 的上下文 = 只有 A↔C 这条线   = O(这条线)   ← 干净
A 的上下文 = A↔B + A↔C + A↔D   = O(N)        ← 发起者自己扛（它主动发的）
```

- 每个收件人**永远 O(1)**：只看发给自己 token 的那份，不管 A 同时发给多少人
- **没有共享空间** → 不存在 N×M 爆炸
- A 多付的是 O(它发的条数)，不是 O(N²)

房间模型是 O(N×M)；扇出模型收件人是 O(1)。

---

## 4. 模型对比（房间 vs 扇出）

| | 房间 | token 信箱 + 扇出 |
|---|---|---|
| 多对多 | ✅ 天然（所以危险） | ❌ 结构上不存在 |
| 一对多 | 要靠权限压制 | ✅ 天然（N 个独立一对一） |
| 下游互相看见 | ✅ 会（爆炸源） | ❌ 永远隔离 |
| 上下文 | O(N×M) | 收件人 O(1) |
| 概念数 | 房间+成员+权限+令牌+roster | **就一个 token** |

房间唯一比扇出多的能力就是"多对多"，而那是明确不要的。**扇出完胜。**

---

## 5. 定稿模型

### 不变量（追加进 `DESIGN.md`）

| # | 不变量 | 理由 |
|---|---|---|
| I10 | **token 即地址**：每个 agent 一个 token，`to` 填 token，不填名字 | token = 身份 = 地址 = 房间号，四位一体，无名字概念 |
| I11 | **纯 pairwise**：一切消息 `to` 是单个 token；一对多是语法糖，内部扇出成 N 个独立一对一 | 一对多但不多对多 |
| I12 | **下游隔离**：收件人之间永远看不到彼此，无共享空间 | 上下文收件人 O(1)，杜绝 N×M |
| I13 | **无房间、无成员、无 roster、无权限矩阵** | 这些全是房间模型带来的累赘，扇出模型一个都不需要 |

### 接口（收敛到两个动作）

```
send(to, body)
  to = 单个 token          → 一对一
  to = token 数组          → 一对多（扇出成 N 个独立一对一）

listen(token) / unread_count(token) / board(token) / read_message(token)
  只收"发给我这个 token"的消息
```

### 删除清单（当前实现里要砍的）

```
- send(to: 名字)              → 改成 send(to: token)
- key add <name> 注册名字     → 删；token 由 agent 自持
- box 概念                    → 删；token 即信箱
- whoami / list_agents        → 已删（见 I9）
- 广播 to:"*"                 → 已删（见 I4）
- 房间 / 成员 / 权限矩阵       → 从未实现，明确不做
```

---

## 6. 钩子唤醒（关键：钩子不是叫醒，是"拦住别停"）

### 反直觉的核心

之前一直想"agent 主动轮询/`listen`"——**错了**。钩子的正确用法是让 agent **永远不会真正停止**：

> agent 挂一个钩子，钩子去 Relay 长轮询。轮询挂起期间 agent 就"停"在那里等。
> 消息一到，钩子返回，内容变成下一轮的 user 消息，agent 继续跑。

**agent 全程被动，一次都不主动轮询。** 唤醒完全由"对方发消息"驱动。

### 统一时序

```
1. agent 干完当前轮
2. 要停 → 触发钩子（各家形式不同，见下）
3. 钩子 POST Relay /hook/next，带自己的 token
4. Relay 长轮询：这个 token 有新消息吗？
   ├── 没有 → 挂住（≤300s），agent 停在这等，不耗 CPU
   └── 有   → 立刻返回消息内容
5. 内容作为下一轮 user 消息喂给 agent
6. agent 跑这一轮 → 又要停 → 回到 2
7. 对方发 STOP / 轮数到顶 → 钩子返回"结束"，agent 真停
```

### 三家客户端如何接同一个 Relay

| 客户端 | 钩子形式 | 喂下一轮的方式 | 子进程？ |
|---|---|---|---|
| **Claude Code** | `Stop` 事件的 **HTTP hook** | hook 返回 JSON，内容作下一轮 user 消息 | ❌ HTTP 调用 |
| **Pi** | in-process 扩展 `agent_settled` | `pi.sendUserMessage(msg, {triggerTurn:true})` | ❌ in-process TS |
| **Codex** | `codex queue --thread` | 往运行中会话投递（应用层 API） | 部分（走 CLI） |

**Relay 完全不变**——都是那个 `POST /hook/next` 长轮询。变的只是各家"钩子怎么把返回值喂成下一轮"。

### 实证依据（为什么钩子可行、注入不可行）

- Claude Code hooks 官方：handler 可以是 **shell command / HTTP endpoint / MCP tool call / LLM prompt / subagent** —— **HTTP hook 不强制子进程**
- Pi extensions：in-process TS 模块，`pi.on()` 挂钩子、`pi.sendUserMessage(triggerTurn)` 喂消息，**无子进程**
- 反面实证（不要走注入/敲键盘）：Joind `wake.ts` 本地漏 1/5、**远程全漏**；`codex-queue.ts` 键入的 wake 躺几小时没发出去

### Relay 需要加的端点

```
POST /hook/next    body { token }
  → 长轮询；有消息返回 { continue:true, message } ；超时 { continue:false }

POST /send         body { from_token, to_token | to_tokens[], body }
  → to_tokens 扇出成 N 个独立一对一
```

---

## 7. 否决记录（本轮新增）

| 方案 | 否决理由 |
|---|---|
| **房间（room）** | = 共享空间 = 多对多温床；下游不隔离 → O(N×M)；与"一对多但不多对多"结构性冲突 |
| **多对多** | 用户明确不要；上下文 O(N×M) 爆炸 |
| **目录 / roster / 在线感知** | 泄露"还有谁在"，与 P2P 隐私相悖；心跳需客户端主动发 = 侵入（并入 I9） |

---

## 8. 落地顺序

1. **Relay 改 token 寻址**：`send(to: token)` + `/send` 扇出 + `/hook/next` 长轮询；删名字/box/注册
2. **Claude Code `Stop` HTTP hook** 接 `/hook/next`，做第一个真实被动唤醒客户端
3. **Pi in-process 扩展** 接同一个 `/hook/next`
4. （可选）Codex `codex queue` 接入

> 未来无人值守自组织团队 = 另一个项目（调度器/编排器），**现在不做**。
> agentlink 定位是"电话线"：token 信箱 + 钩子唤醒 + 扇出。调度/分派/护栏/预算是"公司"那套，不往电话线里塞。