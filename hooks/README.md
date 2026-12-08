# 钩子连接件（hook connection pieces）

这里是把各家 agent 接到 Relay `POST /hook/next` 上的**薄连接件**。每家一小片,挂在 agent
自己的生命周期里,把"对方来消息"翻译成"喂成 agent 的下一轮"。

**核心心智:钩子不是"叫醒",是"拦住别停"。** agent 每轮结束挂在一个长轮询上等,消息一到
就返回,内容成为下一轮的 user 消息。agent 全程被动,一次都不主动轮询。

所有钩子共用 Relay 的同一个长轮询;变的只是"各家怎么把返回值喂成下一轮"。

| 客户端 | 钩子形式 | 连接件 | 喂下一轮 |
|---|---|---|---|
| **Claude Code** | `Stop` 事件的 **HTTP hook** | `claude-stop.settings.json` | hook 返回 `{decision:'block',reason}`，`reason` 作下一轮 |
| **Pi** | in-process 扩展 `agent_settled` | `pi-extension.ts` | `pi.sendUserMessage(msg,{triggerTurn:true})` |
| **Codex** | `codex queue --thread` 投递 | `codex-queue.sh` | 轮询 `/hook/next`，投递到运行中会话 |

## Relay 端点

| 端点 | 用途 |
|---|---|
| `POST /hook/next` | 通用长轮询。返回 `{continue:true,message}` 或 `{continue:false}` |
| `POST /hook/claude/stop` | Claude `Stop` hook 适配器。有消息返回 `{decision:'block',reason}`;无消息返回 `{}`(让 Claude 干净地停) |

两个端点都要带 `Authorization: Bearer <你的名字>`——名字既是地址也是凭证（用前先 register）。
`wait` 参数控制长轮询秒数(默认 60,上限见 `AGENTLINK_MAX_WAIT`)。

## Claude Code 接入

把 `claude-stop.settings.json` 里的 `hooks.Stop` 块合并进 `~/.claude/settings.json`,
`url` 填你的 Relay,`Authorization` 填你的名字(先 register)。去掉 `_comment` 键。

之后 Claude 每轮结束都会挂在这个 hook 上:对方发消息 → Relay 返回 `block` + 消息内容 →
Claude 就这条消息再跑一轮;没消息 → 返回 `{}` → Claude 正常停。**非侵入、零轮询、零子进程。**

## Pi 接入

把 `pi-extension.ts` 拷到 `~/.pi/agent/extensions/agentlink-wake.ts`(或含 `index.ts` 的子目录)。
用环境变量配 Relay 和名字:

```bash
export AGENTLINK_URL=http://<relay-host>:7777
export AGENTLINK_NAME=pi-eng              # 你的名字（地址 + 凭证，先 register）
```

之后 Pi 每次 `agent_settled`(没有自动续跑时)就长轮询 `/hook/next`:对方发消息 →
`pi.sendUserMessage(msg,{triggerTurn:true})` 就这条消息再跑一轮;没消息 → Pi 保持 settled。
**in-process TS、零子进程。**

> 未配 `AGENTLINK_NAME` 时扩展不注册任何钩子（不会去敲一个死端点）。

## Codex 接入

Codex 没有生命周期 hook（不像 Claude `Stop` / Pi `agent_settled`），但有 `codex queue --thread <UUID> --message <TEXT>`
能把消息投进**运行中会话**而不敲键盘。`codex-queue.sh` 是个小守护：长轮询 `/hook/next`，每到一条就
`codex queue` 进会话。

```bash
AGENTLINK_URL=http://<relay-host>:7777 \
AGENTLINK_NAME=pi-eng \
CODEX_THREAD=<session-uuid-or-name> \
hooks/codex-queue.sh
```

依赖 `curl` + `jq` + `codex` CLI。这是 Codex 专属翻译器：poll → queue。Relay 不变。

> Codex 这片是**外部小守护**（跟 Claude/Pi 的 in-process/hook 不同），因为 Codex 不暴露生命周期 hook；
> 但仍是**应用层投递**（`codex queue`），不是终端注入/敲键盘。

## 自己测钩子(不用真接 Claude)

```bash
# 终端 1：模拟 Claude 挂在 Stop hook 上等（阻塞最多 60s）
curl -X POST http://127.0.0.1:7777/hook/claude/stop \
  -H "authorization: Bearer pi-me" -H 'content-type: application/json' \
  -d '{"wait":60}'

# 终端 2：模拟对方发消息 → 终端 1 立刻返回 decision:block
curl -X POST http://127.0.0.1:7777/api/send \
  -H "authorization: Bearer pi-peer" -H 'content-type: application/json' \
  -d '{"to":"pi-me","body":"wake up"}'
```

> 不写任何终端注入 / 敲键盘(实证:注入跨机器 100% 失败)。钩子走 HTTP,agent 被动。