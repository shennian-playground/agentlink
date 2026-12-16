# 监工(supervisor)机制:同渠道重放前缀 = 吃缓存 + 零留痕

> 2026-12-10。本文档记录"一个监管者定期监工某个 agent 会话"的正确实现机制。
> 核心结论:**别走 agent SDK 的写入路径(会留痕),旁路直发 provider、守住同一渠道、重放主线程前缀。**

## 一、目标

一个**监工**定期检查某个 agent 会话:看它在干嘛、判断它行不行。要求:
- **主线程继续跑,一动不动**(不注入、不 fork、不改它的上下文)。
- **零留痕**——监工的查询不出现在被监工会话的历史里。
- **吃缓存**——复用主线程已产生的 KV/prompt cache,省 token。

## 二、关键认知(纠错过程)

### ❌ 错误思路 1:走 agent SDK 的 drive()
`drive(session, text)` = 把监工问题写进被监工 session 的 history = **留痕**。Pi 还可能 fork。这条路天生有痕,不满足。

### ❌ 错误思路 2:纠结"时点 / cache 是不是可复用对象"
一开始以为要挑主线程 idle、以为 provider cache 是"不能随手复用的内部对象"——**都错了**。

### ✅ 正确认知
- **服务端任意时刻都在缓存**(KV/prompt cache 按 context prefix 命中)。
- **命中的关键不是时点,是"同一渠道"**:同 endpoint、同 key、同 model、同序列化、同前缀 → 命中;换渠道(不同 base_url/key/model)才 miss。
- **不需要引用任何 agent SDK**——拿到确定的 context 后,**直接往模型那边发**就行。

## 三、正确机制

1. **抓主线程 context**(确定的 message history / transcript)——从 session 拿历史(Pi `session.messages`、dsh `events`、Claude/Codex 磁盘 JSONL)。
2. **用与主线程完全相同的渠道**直发 provider API(不走 agent SDK):
   - 同 endpoint(agentlink 用 cpa `http://192.168.31.213:3000/v1`)
   - 同 API key、同 model、同消息序列化
3. **前缀 = 主线程 context(原样不变)**,末尾追加监工问题。
4. → **前缀不变 = 命中主线程 KV cache**,只有末尾监工问题是新 token。
5. → 结果只回给监工,**不写回 session**。

**结果:主线程零改动、零 fork、零留痕,且吃了主线程缓存。**

## 四、方案对比(为什么选“同渠道重放前缀”)

| 方案 | 零留痕 | 吃主线程缓存 | 主线程不动 | 不 fork | 成本 | 结论 |
|---|---|---|---|---|---|---|
| **A. SDK `drive()` 问它** | ❌ 写进它 history | — | ❌ 被注入 | ❌ 可能 fork | 高 | 有痕，排除 |
| **B. fork 子 agent 去查** | ❌ 被监工知道 | ❌ | ❌ | ❌ 本身就是 fork | 高 | 有痕+贵，排除 |
| **C. 读 transcript + 独立 LLM(全价)** | ✅ 体外判读 | ❌ 不吃缓存 | ✅ | ✅ | 中(transcript 全价) | 无痕但不吃缓存 |
| **D. 同渠道重放前缀 + 直发 provider** | ✅ 不写回 session | ✅ 前缀不变命中 | ✅ | ✅ | **低**(只新加问题计费) | **✅ 全中，选它** |

**为什么 D 胜出**——唯一同时满⻆四个硬条件的：
- **零留痕**：结果不写回 session，被监工根本不知道被看。
- **吃缓存**：同渠道 + 前缀不变 → 命中主线程已产生的 KV cache，只有末尾监工问题计新 token。
- **主线程不动**：不注入、不改上下文、主线程继续跑。
- **不 fork**：旁路一次直发，不拉新会话/子 agent。

C 也能用（无痕），但 transcript 全价、不吃缓存——**监工低频时无所谓，但 D 更优且实现难度相当（都是读 context 发请求），直接上 D。** A/B 有痕，直接排除。

## 五、唯一要点

**守住同一渠道。** 同 endpoint/key/model/序列化/前缀 → 命中缓存。别纠结时点——服务端一直在缓存,只要渠道一致、前缀一致就命中。

## 六、对 agentlink 的含义

- 监工**不是**一个 `Driver.drive()` 调用(那是留痕的对话主循环)。
- 监工是**旁路**:读 session context → 同渠道重放前缀 → 直发 provider → 判读。
- 这条旁路**绕过 agent SDK 的写入路径**,复用主线程缓存、零留痕。
- 落地时需要:能读到 session 的 context/历史(给统一 `Driver` 加 `history(session, n)`,或直接读各家 transcript),再有一个"同渠道直发 provider"的旁路客户端(不走 Driver)。

### 已落地(代码位置)

| 组件 | 文件 | 作用 |
|---|---|---|
| `Driver.history(session, n)` | `src/drivers/*.js` | 纯读最近 N 条消息(五家各自实现:Pi 内存 / OpenCode `messages.list` / Claude·Codex 磁盘 JSONL / dsh 事件流) |
| `SupervisorChannel` | `src/supervisor-channel.js` | 同渠道(baseUrl/key/model)直发 provider;`toChatMessages` 把各家历史转成不变前缀;零依赖 fetch |
| `Supervisor` | `src/supervisor.js` | `check()` = 读历史 → 重放前缀 → 旁路判读;`start(interval)` 定期查。**全程不调 `drive()`**(零留痕不变式) |
| `history-source.js` | `src/history-source.js` | `localHistorySource`(同进程 driver.history)。`remoteHistorySource` 属跨进程 watch，**已冻结**（见下） |

用法:先拿到被监工 agent 的 `driver` + `session`,再 `supervisorFromEnv({driver, session})`(需 `SUPERVISOR_BASE_URL`/`SUPERVISOR_MODEL`,或 `OPENAI_*` 等价变量,必须与主线程同渠道)。

**跨进程监工（watch）已冻结**（2026-12-16）：daemon 的只读 `/history` 端点与 `SUPERVISOR_TARGET_URL` 分支已从主链摘除，代码保留在 `src/history-source.js`（`remoteHistorySource`）+ `test/remote/supervisor-remote.test.js`，只供冻结测试引用。**主链只保留 self 模式**（读自己的会话）。理由见 [`DECISION-single-machine-first.md`](DECISION-single-machine-first.md)。

**监管者 agent 模式**(完整闭环):监管者 daemon 再设 `AGENTLINK_SUPERVISOR_FEED="监工结论：{verdict}。请据此采取必要行动。"`——判读结论会被 drive 进**监管者自己**的会话,监管者据此行动(比如发指令给被监工)。**被监工那边依旧零改动**:读历史是旁路,写入只发生在监管者自己的 transcript 里。

### 三种模式一览

| 模式 | 触发条件 | 读谁的历史 | 判读结果去哪 |
|---|---|---|---|
| **self** | 只设 `SUPERVISOR_BASE_URL` + `SUPERVISOR_MODEL` | 本 daemon 自己的会话 | 日志(可选回传信箱 / 可选 feed 自己) |
| ~~**watch**~~ | ~~`AGENTLINK_SUPERVISOR_TARGET_URL`~~ | ~~远程 daemon 的只读 `/history`~~ | **已冻结**（跨进程链） |
| **监管者 agent** | 再设 `AGENTLINK_SUPERVISOR_FEED` | 本 daemon 自己的会话 | **注入自己的会话**,由它行动 |

不变式:任何模式下,**被监工会话都不被写入**(不注入、不 fork、不留痕);只有监管者自己的会话可能被写入。

## 七、一句话

**监工 = 抓主线程 context,用同一渠道、原样前缀,直发模型,末尾加监工问题 → 吃缓存、零留痕、主线程不动。关键就是"同一渠道发",仅此而已。**