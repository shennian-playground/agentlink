# 用 dsh-wake-relay 驱动 dsh（★ 权威 · 当前采用）
> 🧊 **FROZEN（2026-12-16 冻结）**：本篇涉及跨机器/跨网/进程内信箱/钩子等已脱离主链的内容，
> 代码在 `src/remote/`、测试在 `test/remote/`（只读、不维护、不进主套件）。
> 单机内部闭环以 `DESIGN.md` 与 `docs/` 为准。

> **状态：当前采用**。这是 agentlink 驱动 dsh 的正解。
> 已废弃：裸 `/api/session/prompt`（`docs/EXPERIENCE-dsh-web-host-drive.md`）与 sdk 子进程（`docs/old/`）。
> 参考项目调研见 `docs/reference-projects.md` §8。

## 一句话

**dsh 没有可 import 的独立 SDK，但有进程内驱动能力——它打包成「插件」而非「SDK」。**
[`dsh-wake-relay`](https://github.com/tendayst/dsh-wake-relay) 是一个现成的 dsh 插件：它在 dsh 宿主内用**进程内方法**驱动会话，再开一个本地 HTTP `/wake` 端点暴露给外部。agentlink daemon 调 `/wake`，就等于"外部进程唤醒 dsh 会话"，且投递语义/幂等/限流/服务发现全由插件做好。

## 为什么这条路最优雅

dsh 的进程内驱动（等价于 Pi SDK 的 `session.prompt()`）长这样（dsh-wake-relay `index.js:279-289`）：

```js
export const inject = ["sessionController", "sessions"];   // 插件注入宿主的 agent 运行时
const resolved = await ctx.sessionController.resolveAgent(sessionId);
resolved.agent.followup(message);                          // ← 等价 Pi 的 session.prompt()
await ctx.sessions.flush(resolved.agent.session);          // ← flush 落盘才算投递成功
```

这是**进程内**驱动，跟 Pi SDK 同一种东西。但 dsh 把它包装成"插件"（跑在宿主里），不是"你能 `npm install` + `import` 的 SDK"。你要进程内驱动 dsh，要么**自己写插件**，要么**用一个现成插件暴露的 HTTP 入口**。dsh-wake-relay 就是那个现成插件——它替你把"进程内驱动"包好，再开 HTTP 给外面。

## 投递语义（比裸 `/api` 干净的关键）

裸 `/api/session/prompt` 入队就返回，超时是"投了还是没投"说不清。dsh-wake-relay 的 `/wake` 给出**确定性三态**：

| HTTP | 含义 | 调用方该做 |
|---|---|---|
| **200** | 已投递并 flush（持久化确认） | 完成 |
| **429** | `duplicate`/`cooldown`/`burst`，按策略丢弃 | **不要重试** |
| **503** | 什么都没记录（`delivery_failed`/`session_not_found`/`no_session_bound`） | **同 `event_id` 重试**（幂等，7 天去重窗口） |
| 401/400 | token 错 / 格式错 | 修调用方 |

**核心约定：投递从不"大概成功"。** 200 = 真投了 + flush 了；503 = 什么都没记，可原样重试。这一个性质就让外部进程能自己拥有重试循环，不必猜超时是投了还是没投。

## 协议

`POST /wake`（鉴权 `x-wake-token` 头）：
```json
{
  "event_id": "agentlink-abc123",   // 幂等键（同 id 重试不重复投）
  "kind": "mail",
  "reason": "MAIL_FROM_ALICE",       // per-reason 冷却用它
  "text": "注入的整条消息（≤2000 字）",
  "session": "session-…（可选，不填用 endpoint 默认绑定）"
}
```

`agentlink` 客户端：`src/remote/dsh-wake-client.js`（零依赖）。核心：
```js
import { createDshWake } from './dsh-wake-client.js';
const dsh = createDshWake();                       // 默认从 ~/.dsh/wake-endpoint.json 发现
const r = await dsh.wake({ text, reason, eventId });
if (r.ok) { /* 200 完成 */ }
else if (r.retryable) { /* 503 同 eventId 重试 */ }
else { /* 429 别重试 */ }
```

## 服务发现

插件把 `{port, token, sessionId, pid, startedAt}` 写进 `$DSH_HOME/wake-endpoint.json`（默认 `~/.dsh/wake-endpoint.json`）。客户端读它自动拿端口/token，**不用手抄**。host 没起或插件没加载 → 文件不存在/无 port → 客户端报 `no_endpoint`。

## 安装

```bash
dsh plugin add dsh-wake-relay          # web 等非 Electron profile
# 桌面版 desktop profile 由 Electron 独占，命令行装不了，需在应用内装
```

装完即时生效（`plugin_manager` 动态 apply）。判断装没装上：`$DSH_HOME/wake-endpoint.json` 有没有 port、`wake-bridge.log` 有没有 `listening` 行。

配置（`cordis.patch.yml` bundle 的 config 段）：`port`(45871，只绑 127.0.0.1，占用退随机端口)、`token`(空=首次自动生成并持久化到 `wake-bridge-secret.json` 0600)、`sessionId`(默认绑定，空=请求必须自带)、`cooldownMs`(90s per-reason)、`dedupeWindowMs`(7 天)。

## 陷阱（来自 dsh-wake-relay README + 源码）

- **entry id 必须全局唯一**：启用/禁用状态按 entry id 持久化在 profile 的 `cordis.patch.yml`。跟别的 bundle 撞 id 且那条被 disabled → 本插件被**静默吞掉**（不报错）。唯一可靠判据是看运行时产物（`wake-endpoint.json`/`wake-bridge.log`）。
- **别同时装第二个唤醒插件**：都写同一个 `wake-endpoint.json`，会抢端口。
- **`sessionId` 留空合法但每次请求要带 `session`**，否则 `503 no_session_bound`。
- **一次唤醒 = 一次完整推理 + 一条永久消息**。高频事件写 state 文件别叫醒；真要叫一次把上下文带全。
- **token 是明文**（`wake-endpoint.json`），只绑 127.0.0.1，别端口转发。

## agentlink 集成

- `src/remote/dsh-wake-client.js`：HTTP `/wake` 客户端（服务发现 + 200/429/503 语义）。
- `src/remote/dsh-daemon.js`：邮局 daemon，复用 `Client`（`/api/register`+`/hook/next` 收信），`wake()` 投给 dsh-wake-relay，503 幂等重试。
- **地址用连字符**：daemon 注册名是 `dsh-<name>`（如 `dsh-main`），**不是** `dsh:<name>`——relay 的 `NAME_RE` 不允许冒号。发送方 `to: 'dsh-main'`。
- e2e 测试：`test/dsh-daemon.test.js`（idle→投递 / 503→幂等重试 / 429→不重复）。

## 不变量

- **daemon 不裸调 dsh `/api`、不 spawn dsh**——一律经 dsh-wake-relay `/wake`。
- **200 才算投递成功**；503 幂等重试；429 不重试。
- **投递用内容 hash 做 `event_id`**，重试带同一个 → 插件去重，不重复投。
- **模型由 dsh host profile 决定**，agentlink 客户端从不发模型/provider。
- **daemon 注册名用连字符**（`dsh-<name>`），因 relay 名字不含冒号。