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

## 四、唯一要点

**守住同一渠道。** 同 endpoint/key/model/序列化/前缀 → 命中缓存。别纠结时点——服务端一直在缓存,只要渠道一致、前缀一致就命中。

## 五、对 agentlink 的含义

- 监工**不是**一个 `Driver.drive()` 调用(那是留痕的对话主循环)。
- 监工是**旁路**:读 session context → 同渠道重放前缀 → 直发 provider → 判读。
- 这条旁路**绕过 agent SDK 的写入路径**,复用主线程缓存、零留痕。
- 落地时需要:能读到 session 的 context/历史(给统一 `Driver` 加 `history(session, n)`,或直接读各家 transcript),再有一个"同渠道直发 provider"的旁路客户端(不走 Driver)。

## 六、一句话

**监工 = 抓主线程 context,用同一渠道、原样前缀,直发模型,末尾加监工问题 → 吃缓存、零留痕、主线程不动。关键就是"同一渠道发",仅此而已。**