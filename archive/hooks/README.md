# 唤醒连接件（历史说明）

> ⚠️ **本目录的钩子连接件已废弃并删除**（`pi-extension.ts` / `claude-stop.settings.json` / `codex-queue.sh` 均已删）。
> 这里只保留这份说明，记录**为什么转 SDK 直驱**、以及唤醒心智模型。
> 详见 [`docs/DECISION-hooks-to-sdk.md`](../docs/DECISION-hooks-to-sdk.md)。

## 现状：钩子废弃，转 SDK 直驱 / 邮局 daemon

驱动 Pi 会话的正解不再是进程内插件，而是：

- **SDK 直驱**：你自己的代码 `createAgentSession` → `session.prompt` → `getLastAssistantText`，四步，纯 JS。
- **邮局 daemon**（`src/agentlink-daemon.js`）：常驻进程，永远挂 `/hook/next`，收信 → `session.prompt()` 直接注入会话 → 回信。

两者都**不是插件、不用钩子**——是平级进程，主动抱着会话喂。详见 `docs/DECISION-hooks-to-sdk.md` 里
"这是不是插件"的讨论。

## 钩子（旧方案）的心智模型（已废弃，仅存档）

旧方案是把连接件做成**进程内插件**，挂在 Pi 的 `agent_before_settle` 生命周期钩子上：

```
Pi 一轮跑完、即将 settle
  → 扩展长轮询 /hook/next（有界等待 ≤60s）
       → 有 peer 消息：返回 {continue:true, entries:[custom_message]} → Pi 再跑一轮
       → 没有：什么都不返回 → Pi 正常 settle
```

**核心心智：钩子不是"叫醒"，是"拦住别停"。** agent 每轮要停时拦一下，消息一到就续跑——
agent 全程被动，一次都不主动轮询。

## 为什么废弃它

寄生在 Pi 进程内有三个绕不开的天花板（详见决策文档）：

1. **被动**：Pi 不跑，钩子永不触发。
2. **有界**：怕拖死 Pi，拦截最多 60s，信来得晚就漏。
3. **只能续一轮**：不能真叫醒一个停了的会话。

再怎么优化插件也突破不了——这是"寄生"前提本身的代价。要突破就得跳出 Pi 进程，
用一个平级进程主动驱动，这就是 SDK / 邮局 daemon。

## 现在怎么唤醒

| 形态 | 怎么做 | 何时用 |
|---|---|---|
| **SDK 直驱** | 你的代码 `session.prompt()` | 自己写程序驱动 |
| **邮局 daemon** | `NAME=pi-a node src/agentlink-daemon.js` | 24/7 守信箱，收信注入回信 |
| 进程内钩子 | （已删除，废弃） | 仅锁死环境兜底，不再维护 |

## Relay 端点（仍在，给 daemon 用）

| 端点 | 用途 |
|---|---|
| `POST /hook/next` | 通用长轮询。返回 `{continue:true, message, messages[]}` 或 `{continue:false}`。`messages[]` 是结构化邮包 |

带 `Authorization: Bearer <你的名字>`——名字既是地址也是凭证（用前先 `register`）。
`wait` 控制长轮询秒数（默认 60，上限见 `AGENTLINK_MAX_WAIT`）。