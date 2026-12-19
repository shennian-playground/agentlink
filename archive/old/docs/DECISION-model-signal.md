# 决策:模型信号的归一化(谁配的 vs 原会话自带的)

> 2026-12-10。本文查证并确立 agentlink 对"模型"这个信号的处理规则。
> 核心结论:**模型有两条来源——我们配的、和原会话自带的;两者优先级必须统一,否则"这个 agent 现在用哪个模型"没人说得清。**

## 一、查证结果:各家的模型解析链(2026-12-10)

| agent | 省略 model 时 | 解析优先级链 | 我们如何覆盖 |
|---|---|---|---|
| **Pi** | **settings 默认**(我们的 `resolveCliModel` 返回 undefined = 用 settings) | 显式 model > `PI_MODEL`/`PI_PROVIDER` > settings > SDK 默认 | `AGENTLINK_MODEL` / `PI_MODEL` |
| **Claude** | **Claude Code 默认模型** | `/model` 会话内 > `--model` 启动 > `ANTHROPIC_MODEL` env > settings 的 `model` 字段 > `ANTHROPIC_DEFAULT_MODEL` > 默认 | SDK `options.model` 钉死 |
| **Codex** | **CLI 默认**(SDK 里 `model` 省略即不传 → CLI 自己解析) | thread options > `CodexOptions.config` > CLI 配置 | `ThreadOptions.model` / `config` |
| **OpenCode** | **`opencode.json` 的 `model`** → 没配则"最新的可用模型" | **会话已选模型 > 配置默认 > 最新可用** | `sessions.create({model})` / 配置文件 |
| **dsh** | **SDK 写死的默认值**:`provider` 默认 `deepseek-official`,`model` 默认 `deepseek-v4-flash` | 显式 > SDK 默认 | `DeepSeekHarness({provider, model})` |

### 关键证据

- **OpenCode 官方文档明写**:"**A model already selected for a session takes precedence over the configured default.**"
  → **会话自带的模型优先于配置默认。**
- **Claude 官方文档**:"Unless the `model` option, your settings, or your environment selects a model, **a new session** starts on Claude Code's default model."
  → 措辞限定"**new session**";恢复的会话按其自身模型走;显式传 `model` 会覆盖。
- **dsh SDK 类型定义直接写了默认值**:`provider?: string`(*default `deepseek-official`*)、`model?: string`(*default `deepseek-v4-flash`*)。

## 二、恢复旧会话时:沿用还是被覆盖?

| agent | 行为 | 归类 |
|---|---|---|
| **OpenCode** | 会话已选模型**优先于配置默认** → 不显式指定即沿用原会话 | **原会话优先** |
| **Claude** | 恢复会话沿用其自身模型;官方 resume 示例仍显式传 `model`,说明**显式传参会覆盖** | **原会话优先(可覆盖)** |
| **Codex** | `resumeThread(id, options)`,`options.model` 省略即不传 → CLI 自行解析(通常沿用原线程) | **原会话优先(可覆盖)** |
| **Pi** | `continueSession:true` 接最近会话;model 由 `resolveCliModel` 解析(settings 默认)—— **不会自动沿用原会话模型** ⚠️ | **我们配的优先** |
| **dsh** | `run(task, session_id=...)`;model 是 harness 级参数,给什么用什么 | **我们配的优先** |

**结论:两种来源都真实存在,但我们当前的行为不一致** ——
OpenCode/Claude/Codex 是"**原会话自带模型作底座,不传就沿用**";Pi/dsh 是"**我们每次建会话时解析/指定,不传就用各自默认**"。

## 三、两个真问题

### 问题 1:统一语义
单机程序要管 N 个 agent,模型可能来自:我们配置指定(全局默认 + 每 agent 覆盖)、原会话继承、或各 SDK 自己的默认。
**不统一就会出现"这个 agent 现在到底用哪个模型"没人说得清。**

### 问题 2:监工的缓存命中依赖模型一致
监工机制是"**同渠道 + 同模型 + 同前缀** → 命中 KV cache"(见 `DECISION-supervisor-zero-trace-cache-hit.md`)。
**不同模型 = 不同 KV 空间**,前缀一样也 miss。
所以监工必须知道被监工 agent 的**实际模型**(可能是原会话继承来的,不是我们配的那个)。

## 四、归一化规则(定案)

### 4.1 三层模型来源,优先级从高到低

```
1. 显式 pin(per-agent 或 per-call)      —— 用户明确指定,最高优先级
2. 原会话继承(已有会话的实际模型)        —— 与 OpenCode/Claude/Codex 语义对齐
3. 全局默认(我们的配置) → SDK 自己的默认  —— 兜底
```

**要改的地方**:Pi 现在每次都重新 `resolveCliModel`,**应优先沿用原会话模型**(与另三家对齐);dsh 保持 harness 级显式指定(它没有"继承"语义),但要能在启动时读到并上报实际模型。

### 4.2 `Driver` 增加能力:`describeModel(session)` → 实际在用的模型标识

统一返回 `{ provider, id, source }`,`source` ∈ `pin | inherited | default`。

各家取法(均已确认 SDK 暴露了该信息):

| agent | 取法 |
|---|---|
| **Pi** | `session.model` / `session.routedModel`(SDK 已暴露这两个属性) |
| **Claude** | 从 init 消息的 `model` 字段读(SDKMessage 携带) |
| **Codex** | thread 的 `model` / turn 事件里的 model |
| **OpenCode** | `session.info.model` —— schema 明确有 `{ id, providerID, variant? }` |
| **dsh** | session/run 结果里的模型元信息 |

**为什么要它**:
- 让人能回答"这个 agent 现在用哪个模型"(可观测性)。
- **监工必须用它**:同渠道 + **同模型** 才命中缓存;不一致要明确警告/拒绝,否则缓存白搭。
- 记录 `source`,才能分清"我们配的"还是"继承来的"。

### 4.3 监工的同模型校验(硬约束)

监工发起旁路请求前,必须核对:
- **同渠道**:baseUrl / apiKey 与被监工一致(已有 `SUPERVISOR_BASE_URL` 等)
- **同模型**:`describeModel()` 的结果与监工自己的模型一致
- **不一致 → 明确报错/警告,不静默降级**(否则用户以为在吃缓存,其实全价)

## 五、落地清单

- [ ] `src/drivers/*.js`:每家实现 `describeModel(session)`;`Driver` 接口加该方法(可选但五家都实现)
- [ ] `src/drivers/pi.js`:改为**优先沿用原会话模型**(不再每次无条件 `resolveCliModel`)
- [ ] 模型配置分层:全局默认(`AGENTLINK_MODEL`)→ per-agent 覆盖 → per-call pin
- [ ] `src/supervisor.js`:旁路请求前做**同模型校验**,不一致抛清晰错误
- [ ] `describeModel` 结果在监工日志/CLI(`doctor`/`status`)里可见

## 六、一句话

**模型有两条来源(我们配的 / 原会话自带的),规则定为"显式 pin > 原会话继承 > 全局默认 > SDK 默认";每家都能上报实际在用的模型(`describeModel`),而监工必须与被监工同渠道同模型,否则缓存不命中。**
