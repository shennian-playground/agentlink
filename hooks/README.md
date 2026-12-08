# 唤醒连接件（把信箱接到会话上）

> **当前只维护 Pi。** Claude Code 与 Codex 的连接件**已冻结**（文件保留，不再维护、不保证可用）。

客户端侧要部署一个**像邮局一样的常驻进程**：挂在信箱上等，收到消息**直接注入对应会话**。
两种形态，按部署环境选：

## ⭐ 邮局 daemon（主形态，`src/agentlink-daemon.js`）

一个纯 Node 常驻循环，永远挂在 `/hook/next` 上等。收到信（现在是**结构化邮包** `messages[]`，
含 from/to/body/thread，不再正则抠）后，用 **Pi SDK `session.prompt()` 直接注入会话**，
同步拿到回复，再回信给发件人。

```
while(true){
  { messages } = 挂 /hook/next          // 结构化邮包
  await session.prompt(拼好的信件)        // 直接注入对应会话
  reply = session.getLastAssistantText()
  client.send({ to: 发件人, body: reply })  // 回信，发送方不再瞎
}
```

- **永远在线**（循环不退）· **直接注入**（不 resume/fork）· **同步回信**（发送方不再瞎）
- **纯 JS**（已验证不加载 .node）→ 锁死环境也能跑
- 详见 `src/agentlink-daemon.js` 顶部注释

## 进程内钩子（锁死环境基线）

不能起常驻进程时，把连接件做成 **Pi 进程内的扩展**，挂在 `agent_before_settle`：
agent 每轮要停时拦住最多 60s，有信就 `continue:true` 续跑。**零新进程、零部署**（寄生 harness），
但被动、有界。

**核心心智：钩子不是“叫醒”，是“拦住别停”；邮局 daemon 才是真“收信→注入→回信”。**

所有形态共用 Relay 的同一个 `/hook/next`；变的只是“怎么把返回值喂成会话的下一轮”。

| 客户端 | 钩子形式 | 连接件 | 喂下一轮 | 状态 |
|---|---|---|---|---|
| **Pi** 🟢 | in-process 扩展 `agent_before_settle` | `pi-extension.ts` | 返回 `{continue:true, entries:[custom_message]}` → Pi 再跑一轮 | **维护中** |
| **Claude Code** 🔒 | `Stop` 事件的 HTTP hook | `claude-stop.settings.json` | hook 返回 `{decision:'block',reason}` → `reason` 作下一轮 | 冻结 |
| **Codex** 🔒 | `codex queue --thread` 投递 | `codex-queue.sh` | 轮询 `/hook/next`，投递到运行中会话 | 冻结 |

## Relay 端点

| 端点 | 用途 |
|---|---|
| `POST /hook/next` | 通用长轮询。返回 `{continue:true,message}` 或 `{continue:false}` |
| `POST /hook/claude/stop` | Claude `Stop` hook 适配器。有消息返 `{decision:'block',reason}`；无消息返 `{}`（让 Claude 干净停） |

两个端点都要带 `Authorization: Bearer <你的名字>`——名字既是地址也是凭证（用前先 `register`）。
`wait` 参数控制长轮询秒数（默认 60，上限见 `AGENTLINK_MAX_WAIT`）。

---

## Pi 接入（唯一维护中的）

把 `pi-extension.ts` 拷到 `~/.pi/agent/extensions/agentlink-wake.ts`（已自动安装）。用环境变量配 Relay 和名字：

```bash
export AGENTLINK_URL=http://<relay-host>:7777
export AGENTLINK_NAME=pi-a              # 你的名字（地址 + 凭证，先 register）
export AGENTLINK_WAIT=60                # 每次 settle 最多挂多久（秒），0 = 关闭
```

**用的是 `agent_before_settle`，不是 `agent_settled`。**

| 事件 | 能否续跑 | 用途 |
|---|---|---|
| `agent_before_settle` | ✅ 返回 `{continue:true, entries}` = 再跑一轮 | **我们用这个** |
| `agent_settled` | ❌ 纯通知（已彻底停下） | 只能观察，不能续跑 |

流程：

```
Pi 一轮跑完、即将 settle
  → 扩展长轮询 /hook/next（有界等待）
       → 有 peer 消息：返回 {continue:true, entries:[custom_message]} → Pi 再跑一轮
       → 没有：什么都不返回 → Pi 正常 settle
```

细节：
- 上一轮 `outcome` 是 `aborted`（Esc）/`error` 时不挂，直接 settle；
- `canContinue === false` 时不挂（挂了也续不了）；
- 等待期间按 Esc 仍然生效（Pi 内部标记后照样 settle）；
- 附赠 `/agentlink` 命令：显示 `name / relay / unread`，方便确认接好了。

**in-process TS、零子进程、不起 socket（只在 settle 里做一次 fetch）。**

> 未配 `AGENTLINK_NAME` 时扩展不注册任何钩子（不会去敲一个死端点）。

---

## Claude Code（冻结）

把 `claude-stop.settings.json` 里的 `hooks.Stop` 块合并进 `~/.claude/settings.json`，
`url` 填你的 Relay，`Authorization` 填你的名字（先 register）。去掉 `_comment` 键。

之后 Claude 每轮结束都会挂在这个 hook 上：对方发消息 → Relay 返回 `block` + 消息内容 →
Cl claude 就这条消息再跑一轮；没消息 → 返 `{}` → 正常停。

## Codex（冻结）

Codex 没有生命周期 hook，但有 `codex queue --thread <UUID> --message <TEXT>` 能投进**运行中会话**。
`codex-queue.sh` 是个小守护：长轮询 `/hook/next`，每到一条就 `codex queue` 进会话。

```bash
AGENTLINK_URL=http://<relay-host>:7777 \
AGENTLINK_NAME=pi-a \
CODEX_THREAD=<session-uuid-or-name> \
hooks/codex-queue.sh
```

依赖 `curl` + `jq` + `codex` CLI。

---

## 自己测钩子（不用真接 Claude）

```bash
# 终端 1：模拟 agent 挂在 hook 上等（阻塞最多 60s）
curl -X POST http://127.0.0.1:7777/hook/next \
  -H "authorization: Bearer pi-me" -H 'content-type: application/json' \
  -d '{"wait":60}'

# 终端 2：模拟对方发消息 → 终端 1 立刻返回 {continue:true, message}
curl -X POST http://127.0.0.1:7777/api/send \
  -H "authorization: Bearer pi-peer" -H 'content-type: application/json' \
  -d '{"to":"pi-me","body":"wake up"}'
```

> 不写任何终端注入 / 敲键盘（实证：注入跨机器 100% 失败）。钩子走 HTTP，agent 被动。
