# 驱动 dsh（旧）：长驻 web host + `/api` RPC 注入 —— **已废弃**
> 🧊 **FROZEN（2026-12-16 冻结）**：本篇涉及跨机器/跨网/进程内信箱/钩子等已脱离主链的内容，
> 代码在 `src/remote/`、测试在 `test/remote/`（只读、不维护、不进主套件）。
> 单机内部闭环以 `DESIGN.md` 与 `docs/` 为准。

> ⚠️ **本文档已废弃，不再采用。** agentlink 驱动 dsh 的**当前正解**是 [`dsh-wake-relay` 插件 + `/wake`](EXPERIENCE-dsh-wake-relay-drive.md)。
>
> **为何废弃裸 `/api`：** `/api/session/prompt` 入队就返回，超时是「投了还是没投」说不清，没有 200/429/503 投递语义、幂等、重试、服务发现。dsh-wake-relay 在 dsh 宿主内用**进程内方法**驱动（`resolveAgent → followup → flush`），再开 HTTP `/wake`，把投递语义做实——干净得多。详见 `docs/reference-projects.md` §8。
>
> 下文保留作为历史参考（裸 `/api` 协议本身仍有价值，但 agentlink 不再直接用它驱动）。

> 本文档曾取代 `docs/old/EXPERIENCE-dsh-drive-sdk-subprocess-SUPERSEDED.md`（sdk 子进程 + stdio JSON-RPC 路，也已废弃）。

---

## 0. 一句话

**把 dsh 当一个长驻后端服务跑（`dsh web`），通过它的 HTTP `/api` RPC 往会话里注入消息。** 不是每次 spawn 子进程。

`dsh web` **不只是个网页 UI**——它本质是一个**常驻后端**，带一整套 HTTP API（`/api/session/*`），web 界面只是它顺带的一个前端。你完全可以把它当无头后端用，程序通过 `/api` 驱动它，根本不用看网页。

---

## 1. 为什么 sdk 子进程路是错的

我之前用 `dsh --profile sdk` **每次 spawn 一个子进程 + stdio JSON-RPC** 驱动 dsh，据此得出几个错误结论。参考项目证明那些是**范式选错**导致的，不是 dsh 本身的问题：

| 我原来的错误结论 | 真相（参考项目实证） |
|---|---|
| "dsh 不能跑着插话，比 Pi 难" | **dsh 能**。用 `mode: steer` 打断正在跑的会话插话（见 §4） |
| "模型焊死在启动，启动方越权" | 模型确实是 **host 配置级**属性（不是消息级），但这是 dsh 设计，参考项目也这样。客户端**不碰模型** |
| "dsh 难在要伺候异步事件流" | 那是 sdk 子进程路的通病。**web host 路根本不用解析通知流**——`session/prompt` 把信投进会话原生收件箱即返回 |

核心区别：

- **sdk 子进程路（废弃）**：每次 spawn 一个 `dsh --profile sdk`，stdio 说 JSON-RPC，自己解析事件流抽正文。进程隔离、异步、要自己搭管道。
- **web host 路（正解）**：一个 `dsh web` 常驻不退，客户端 HTTP `POST /api/session/prompt` 把信投进会话。**入队即返回**，dsh 自己消化、自己恢复会话、自己抽正文。**零模型配合、零 tmux 依赖、零通知流解析。**

---

## 2. 架构：dsh web host 作为常驻后端

```
┌────────────────────────────────────────────────────────┐
│  dsh web host（长驻后端，模型由它 profile 决定）          │
│  · 持有所有会话（running / idle）                        │
│  · HTTP /api/*  ← 客户端从这里驱动                        │
│  · web UI（只是顺带的一个前端，可以不看）                  │
└───────────────▲────────────────────────────────────────┘
                │ HTTP POST /api/session/prompt
                │ (running=steer 打断 / idle=queue 唤醒)
        ┌───────┴───────┐
        │  客户端/daemon │  ← agentlink 在这里
        └───────────────┘
```

- host **常驻**，启动一次一直跑。所有会话活在 host 进程里。
- 客户端（agentlink daemon）通过 HTTP `/api` 往会话投信，**不 spawn dsh、不解析事件流**。
- 模型由 host 的 profile 配置（`~/.dsh/profiles/web/cordis.patch.yml` → `llm-pi-ai` + `agent-default-model`）决定，**客户端不指定模型**。

---

## 3. 鉴权：launch token → cookie

dsh web host 每次启动生成一个 **launch token**，客户端用它换一个 **cookie**，之后带 cookie 调 `/api`。

a2a-mailbox 验证过的流程（`common/dsh_inbox.py`）：

1. **抓 launch token**：host 启动日志里有 `?token=<TOKEN>`。a2a-mailbox 的 `dsh-host.sh` 起 host 时从日志 grep 出 token 存到 `~/.agents-mailbox/dsh-hosts/<agent_id>.token`。
   ```bash
   token=$(grep -oE 'token=[A-Za-z0-9_-]+' "$log_file" | head -1 | cut -d= -f2)
   ```
2. **token 换 cookie**：`GET /connect?token=<TOKEN>&interactions=none`，期望 **302**，从响应头 `Set-Cookie` 里取 `dsh-auth=<value>`。
3. **带 cookie 调 `/api`**：后续每个请求带 `Cookie: dsh-auth=<value>`。
4. cookie **约 30 天有效**，缓存复用，快过期时刷新。

> 注意：**token 随每次重启更换**。所以要么由"起 host 的脚本"负责抓 token，要么 host 长驻不重启（token/cookie 就长期有效）。

---

## 4. 核心 RPC：`session/list` + `session/prompt`

### 4.1 请求封装

每个 `/api` 调用是一个 JSON envelope（POST 到 `/api/<method>`）：

```json
{
  "type": "client-request",
  "rpcId": "<唯一id>",
  "method": "session/prompt",
  "payload": { "args": { ... } }
}
```

响应：HTTP 200，body 里 `result.value` 是返回值；`result.ok === false` 表示出错（看 `result.error.message`）。

### 4.2 `session/list` — 列会话、查状态

```json
// POST /api/session/list
{ "type":"client-request", "rpcId":"a2a-list", "method":"session/list", "payload":{"args":{"_request":{}}} }
```

返回 `result.value.items`，每项含：`sessionId`、`running`(bool)、`cwd`、`title` 等。客户端按 **cwd** 匹配挑出目标会话。

### 4.3 `session/prompt` — 投信（running=steer / idle=queue）

**关键：先看会话 `running` 状态决定 mode。**

```python
# a2a-mailbox dsh_inbox.py:166 的逻辑
mode = "steer" if session.get("running") else "queue"
request = {
    "requestId": f"a2a-{msg_id}",
    "sessionId": session_id,
    "mode": mode,
    "content": [{"type": "text", "text": wake_text}],
}
call_rpc(url, cookie, "session/prompt", {"request": request}, "a2a-prompt")
```

三种 mode（dsh-mesh 定义得最全）：

| mode | 行为 | 什么时候用 |
|---|---|---|
| `queue` | 排在当前回合**之后**，等它跑完再处理 | 会话 **idle** 时（唤醒） |
| `steer` | **打断**当前正在跑的回合，立即插话 | 会话 **running** 时（插话） |
| `branch` | **fork** 出一个继承上下文的新会话回答，原会话不动 | 想保留原会话又想基于它问新问题 |

> **这直接推翻了"dsh 不能像 Pi 那样跑着插话"的错误结论。** dsh 的 `steer` 就是 Pi 的插队/打断。前提是用 **web host 路**，不是 sdk 子进程路。

### 4.4 入队即送达（投递语义）

`session/prompt` **入队即返回**——信已经进了会话的原生收件箱，dsh 会自己消化。客户端**不需要**等回复、**不需要**解析通知流。这就是 a2a-mailbox 说的"零模型配合、零 tmux 依赖、入队即送达"。

---

## 5. 模型：host 配置决定，客户端不碰

- 模型由 **dsh web host 的 profile 配置**决定：`~/.dsh/profiles/web/cordis.patch.yml` 里的 `llm-pi-ai`（provider 路由）+ `agent-default-model`。
- `session/prompt` 请求里**没有 model/provider 字段**——客户端不指定模型。
- 想换模型 → **改 host 的 profile 配置**（然后重启 host）。

**这正是你质疑的"启动方决定模型"**——但参考项目也是这样：模型是 **host 的配置属性**，不是**消息的属性**。这是 dsh 的设计。**接受它**：host 绑定一个模型，客户端只管投信。

---

## 6. 两种注入实现（参考项目）

| 项目 | dsh 怎么跑 | 注入方式 | 位置 |
|---|---|---|---|
| **dsh-mesh** | dsh 进程内 | **进程内插件** `dsh-mesh-waker`：直接调 `ctx.sessionController.prompt({requestId,sessionId,mode,content}, signal)`，mode 支持 queue/steer/branch | 进程内（插件） |
| **a2a-mailbox** | `dsh web` 长驻 host | **HTTP `/api` RPC**：`session/list` 查 running → `session/prompt`(steer/queue) 投信 | 进程外（HTTP） |

- **进程内插件路**（dsh-mesh）：功能最全（能读会话内部状态、能 steer/branch），但要写 dsh 插件、装进 host。
- **HTTP `/api` 路**（a2a-mailbox）：**进程外、语言无关、最解耦**——agentlink 这种独立 daemon 用这条最合适（Python 写的 a2a-mailbox 都能用，Node 的 agentlink 更没问题）。

**agentlink 选 HTTP `/api` 路**：daemon 独立于 dsh 进程，通过 HTTP 驱动，跟它驱动 Pi 的 daemon 角色一致。

---

## 7. agentlink 怎么改

当前 `src/remote/dsh-daemon.js` + 当时的 `dsh-rpc-client.js`（sdk 子进程 + stdio JSON-RPC，已删）**废弃**。改成：

1. **起一个 `dsh web` 长驻 host**（一次性，模型由它 profile 定）。抓 launch token。
2. **daemon 通过 HTTP `/api` 驱动**：
   - 守 agentlink 信箱（`/hook/next`，这部分不变）
   - 收到信 → `session/list` 找目标会话（按 cwd）→ 看 `running`
   - `running` → `session/prompt(mode:steer)`；`idle` → `session/prompt(mode:queue)`
   - 投进去即返回，**不解析通知流、不等回复**
3. **删掉** `dsh-rpc-client.js`（stdio JSON-RPC 客户端）和 `test/helpers/mock-dsh*`（那是 sdk 子进程路的 mock）。
4. token/cookie 管理照 §3。

---

## 8. 实测边界与坑（参考项目踩过的）

- **token 随重启换**：host 重启 → 旧 token/cookie 失效。主路径是"起 host 的脚本负责抓 token"，host 长驻不重启。
- **共享 profile 会互染**：`cordis.patch.yml` 的 insert 段焊死 `A2A_AGENT_ID`/`A2A_RPC_INBOX_URL`，同一 profile 的其他 dsh host 会吃到同一 insert。**每个 host 实例用独立 profile/overlay** 绑定身份与端口。
- **cwd 匹配**：`session/list` 按 cwd 挑会话，会话 cwd 必须跟记录的 cwd 一致（`cwd_matches` 会规范化比对 win/linux 路径形态）。
- **steer 别滥用**：dsh-mesh 有 `maxSteerPerWindow`（默认 1 次/60s）防止发送方频繁打断同一个回合。

---

## 9. 一句话总结

**dsh web host = 常驻后端。agentlink 通过 HTTP `/api/session/prompt` 往会话投信（running=steer 插话 / idle=queue 唤醒），模型由 host profile 定，客户端不碰。这跟 Pi 的"进程内对象"是两种范式，但体验上 dsh 一样能跑着插话——前提是用对范式。**

sdk 子进程路（`dsh --profile sdk` + stdio JSON-RPC）**废弃**，见 `docs/old/`。
