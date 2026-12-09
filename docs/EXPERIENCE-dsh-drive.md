# 经验：用 JSON-RPC 驱动 dsh 会话（进程外 SDK）

> 状态：协议已映射（2026-12-09），**未发任何 API / 未跑模型**（纯静态检查类型定义 + 协议）
> 一句话：**dsh 跟 Pi 平级，但驱动模型完全不同——dsh 没有 Pi 那种进程内 `session.prompt()`，只能走 stdio JSON-RPC 异步事件流。**

---

## 0. 先纠正一个误解（重要）

我一开始把 `dsh-mesh`（参考项目里的一个 **hub 服务**）当成了 dsh，给它建了个"外部邮件对接桥"——**完全错了，已撤回**。

**dsh 是一个 agent，跟 Pi 平级**：`@deepseek-ai/dsh`，DeepSeek 的 coding agent，能跑会话干活。不是 hub、不是服务、不是平台。

| | Pi | dsh |
|---|---|---|
| 包 | `@earendil-works/pi-coding-agent` | `@deepseek-ai/dsh` |
| 本质 | coding agent | coding agent（平级） |
| 驱动方式 | 进程内 SDK | **stdio JSON-RPC**（进程外） |

---

## 1. dsh 在哪、什么版本

- 可执行：`/usr/local/bin/dsh`
- 包：`/usr/local/lib/node_modules/@deepseek-ai/dsh/`
- 我们装的版本：**`0.2.2-rc.5`** = 官方 `latest` 稳定版（`dist-tags.latest`）
- 模式（对应 Pi）：

| dsh | Pi 对应 |
|---|---|
| `dsh headless "task"` | `pi -p "task"`（一次性） |
| `dsh headless --session-id X` | `pi -p --continue`（复用会话） |
| `dsh tui` | `pi`（TUI） |
| **内置 `dsh-sdk-jsonrpc-server`** | `pi --mode rpc`（进程外 SDK） |

---

## 2. 关键：dsh 的 SDK 跟 Pi 不是一回事

**Pi**：进程内 SDK。`createAgentSession()` 返回 session 对象，直接 `await session.prompt()` 同步拿回复文本。简单。

**dsh**：**没有进程内 SDK**。它的 `sessionController.prompt()` / `agents.resume()` 是 **cordis 插件注入的服务，只在 dsh 进程内部可用**（给 dsh 自己的插件用）。进程外驱动只有 stdio JSON-RPC。

**SDK 是内置的、版本精确配套的**——不用额外装：
`dsh/node_modules/@deepseek-ai/` 里有 `dsh-sdk-minimal` / `dsh-sdk-app` / `dsh-sdk-protocol` / `dsh-sdk-jsonrpc-server`，**全是 `0.2.2-rc.5`**，跟 dsh 本体锁同一版本号。100% 配套，零兼容风险。

> 注意：`dsh-sdk-minimal` / `dsh-sdk-app` 是 **cordis 补丁配置包**（"无运行时接口"，实质是 `cordis.patch.yml`），不是可 import 的函数库。真正有接口的是 `dsh-sdk-jsonrpc-server` + `dsh-sdk-protocol`。

---

## 3. 驱动协议（stdio JSON-RPC）

来源：`dsh/node_modules/@deepseek-ai/dsh-sdk-protocol/lib/types/types.d.ts`（`0.2.2-rc.5`）

### 3.1 生命周期

```
起 dsh（加载 sdk-jsonrpc-server 插件，stdio 上跑 JSON-RPC）
  → initialize({cwd, provider, model})        握手，指定工作目录 + 模型路由
  → session.prompt({sessionId, contentBlocks}) 发一轮 → {messageId}（入队回执）
  → （异步）收 notification：session.event / session.status / subagent.* 
  → session.wait({sessionId})                  等这一轮跑完
  → session.resume({sessionId})                恢复持久会话（不发音）
  → shutdown                                   关闭，进程退 0
```

### 3.2 主要方法（JSON-RPC request）

| 方法 | 参数 | 返回 | 对应 Pi |
|---|---|---|---|
| `initialize` | `{cwd, provider, model, reasoningEffort?, maxTokens?, approvalRequests?, capabilities?}` | `{serverInfo:{name,version}}` | 选模型 + 建会话 |
| `session.prompt` | `{sessionId, contentBlocks}` | `{messageId}` | `session.prompt()` |
| `session.resume` | `{sessionId}` | — | `continueSession:true` |
| `session.wait` | `{sessionId}` | — | 等 idle |
| `session.query` | `{sessionId, contentBlocks}` | `{kind:'prompt',messageId}` 或 `{kind:'command',...}` | 斜杠命令入口 |
| `session/workingDirectory` | `{sessionId}` | `{...}` | cwd 读写 |

### 3.3 关键字段

**`initialize`**（握手）：
- `cwd` —— 工作目录，记在每个 SDK 会话头上
- `provider` + `model` —— 每个 SDK 会话跑的模型路由（**必填**，对应 Pi 的 `resolveCliModel`）
- `approvalRequests` —— 是否启用服务端→客户端的审批/提问回调
- `maxTokens` —— 输出 token 上限

**`session.prompt`**：
- `sessionId` —— SDK 侧会话 id；**未知 id 会惰性创建 agent+session 对**
- `contentBlocks` —— 提示内容块数组（`SdkPromptContentBlock` = 普通 block + 内联图片）
- 返回 `{messageId}` —— **只是入队回执，不代表跑完了**

**`SdkPromptContentBlock`**：`ContentBlock | {type:'image', data:base64, mimeType, name?}`

### 3.4 异步事件（notification）—— 拿回复靠这个

**这是跟 Pi 最大的区别**：`session.prompt` 只返回 `messageId`（入队），**真正的回复/状态靠 notification 推**：

| notification | 内容 |
|---|---|
| `session.event` | 会话事件流 |
| `session.status` | 会话状态（跑/停） |
| `subagent.started` / `subagent.finished` | 子 agent 生命周期 |
| `user-question/ask`（host request） | 会话反问用户，等客户端答 |

→ **要写一个 JSON-RPC 客户端**：握手 → 发 `session.prompt` → 监听 notification 流 → 收集助手文本 → `session.wait` 等完成。**比 Pi 的同步 `await` 复杂，但完全可行。**

---

## 4. 跟 Pi 驱动的对比（一句话）

> **Pi**：进程内抱 session，`await session.prompt()` 同步拿文本，四步搞定。
> **dsh**：stdio JSON-RPC 异步事件流，握手→发话→监听 notification→等完成，要写 JSON-RPC 客户端。自由度高但复杂。

---

## 5. 已验证 vs 未验证（诚实）

**已验证（纯静态，零请求）：**
- ✅ dsh 是 `@deepseek-ai/dsh`，跟 Pi 平级的 agent
- ✅ 我们在最新 stable `0.2.2-rc.5`（= `dist-tags.latest`）
- ✅ SDK 内置、版本精确配套（全 `0.2.2-rc.5`）
- ✅ JSON-RPC 协议完整（握手/发话/等/恢复/事件，一整套），从 `.d.ts` 读出

**未验证（需要连模型网关，会发请求，按指示没碰）：**
- ❌ 没真正 boot 一次 dsh JSON-RPC 服务
- ❌ 没跑通一轮 `initialize → session.prompt → 收 notification`
- ❌ 没确认 notification 里助手文本的确切字段路径

---

## 6. 下一步（要做时）

1. 起 dsh 加载 `sdk-jsonrpc-server`（stdio），发 `initialize` 握手——**这一步会连模型网关**
2. 发一轮 `session.prompt`，抓 notification 流，确认助手文本字段
3. 把"dsh 版邮局 daemon"接到 agentlink（像 Pi daemon 那样，但用 JSON-RPC 客户端驱动）

**这些都得发请求，等你点头再做。**
