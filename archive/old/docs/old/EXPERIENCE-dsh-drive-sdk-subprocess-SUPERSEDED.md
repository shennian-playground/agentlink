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

**已实测跑通（2026-12-09）：**
- ✅ **路 1 — CLI 子进程**（`dsh headless --session-id`）：多轮对话 + 上下文记忆（见 §6）
- ✅ **路 2 — stdio JSON-RPC 常驻**（`dsh --profile sdk`）：**完整跑通**（见 §7）——主攻路，像 Pi 那样常驻复用
  - `initialize` 握手 → `session/prompt` 发话 → 从 `session.event` 通知里抽助手正文
  - 已确认方法名（斜杠分隔）、通知流、助手文本字段路径（`assistant/message → content[] → type:'text'`）

**未验证：**
- ❌ 没把“dsh 版邮局 daemon”真正接到 agentlink（信箱来信念 → JSON-RPC 驱动 dsh → 回信）
- ❌ 没 demo 两 agent 经 agentlink 信箱隔 dsh 对话（需 Go relay + daemon 全链）

---

## 6. 实测跑通的配方（CLI 子进程路，2026-12-09）

**这条路已真跑通：多轮对话 + 上下文记忆。** 用 `dsh headless` 子进程 + pi-ai 适配器指 OpenAI-compatible 网关。

### 6.1 关键发现：`dsh-llm-pi-ai` 是突破口

dsh 默认走 `deepseek-official`（我们没渠道）。但它内置 `@deepseek-ai/dsh-llm-pi-ai` —— **多 provider 适配器，支持 OpenAI-compatible 网关**。写个 patch overlay 就能把它指向任意 openai 网关（如 cpa）。

### 6.2 两个必踩的坑

| 坑 | 症状 | 解法 |
|---|---|---|
| **模型本身坏** | `glm-5.3-flash` → HTTP 500 `upstream error / do_request_failed`（跟 sensenova 一个毛病，上游没渠道） | 换 **`glm-4.5-flash`**（实测能回） |
| **max_tokens 超限** | 400 `max_tokens 非法，限制[1,98304]`（dsh 默认发 128000） | provider 加 `defaultMaxTokens: 8192` |

### 6.3 overlay patch（`/tmp/glm-patch.yml`）

```yaml
# 指向 cpa 网关的 glm-4.5-flash
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      cpa:
        displayName: CPA Gateway
        apiKeyEnv: CPA_API_KEY
        api: openai-completions
        baseURL: http://192.168.31.213:3000/v1
        defaultMaxTokens: 8192          # glm-4.5-flash 上限 98304，dsh 默认发 128000 会 400
        models:
          - id: glm-4.5-flash
            name: GLM 4.5 Flash
            contextWindow: 128000

# 默认模型改成 cpa + glm-4.5-flash
- id: agent-default-model
  config:
    provider: cpa
    model: glm-4.5-flash
```

### 6.4 跑（多轮对话）

```bash
export CPA_API_KEY=123456

# 第 1 轮
CPA_API_KEY=123456 dsh --profile headless --patch /tmp/glm-patch.yml \
  "我叫小明。记住我的名字。1+1等于几？"
# → 你好小明！1+1等于2。

# 找 session id（dsh 把会话存 ~/.dsh/sessions/<cwd>/session-<uuid>/）
SID=$(ls -td ~/.dsh/sessions/--tmp--/session-* | head -1 | xargs basename)

# 第 2 轮：复用 session，验证它记得上下文
CPA_API_KEY=123456 dsh --profile headless --patch /tmp/glm-patch.yml \
  --session-id "$SID" "我叫什么名字？"
# → 小明
```

### 6.5 这对 agentlink 意味着什么

dsh 可以当 agentlink 的“被驱动 agent”（跟 Pi 平级）。区别：
- **Pi**：进程内 SDK，`session.prompt()` 同步拿回复
- **dsh（CLI 路）**：子进程 `dsh headless --session-id`，靠 session-id 续会话；每次一个进程
- **dsh（JSON-RPC 路）**：stdio 常驻，异步事件流（§3，未跑通）

CLI 路已够用（多轮 + 记上下文），只是每次起子进程、不如 Pi 那种常驻优雅。

---

## 7. 主攻路：stdio JSON-RPC 常驻（已跑通，2026-12-09）

这是**主攻路**——像 Pi 那样常驻一个 dsh 进程，多次发话复用。已完整跑通。

### 7.1 建 `sdk` profile（挂 jsonrpc-server）

`dsh-sdk-app` bundle 会挂 `sdk-jsonrpc-server`（stdout 只出 JSON-RPC 帧）。建 `~/.dsh/profiles/sdk/`：

```jsonc
// package.json — 用 dsh-sdk-app bundle
{ "name": "dsh-profile-sdk", "private": true, "dependencies": {},
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } } }
```
```yaml
# cordis.yml — 空，树由 bundle patches 组成
[]
```
```yaml
# cordis.patch.yml — 模型路由指 cpa 网关 glm-4.5-flash
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      cpa:
        apiKeyEnv: CPA_API_KEY
        api: openai-completions
        baseURL: http://192.168.31.213:3000/v1
        defaultMaxTokens: 8192   # glm-4.5-flash 上限 98304，dsh 默认发 128000 会 400
        models:
          - id: glm-4.5-flash
            contextWindow: 128000
- id: agent-default-model
  config:
    provider: cpa
    model: glm-4.5-flash
```

### 7.2 真实方法名（斜杠分隔，不是点！）

从 `dsh-sdk-jsonrpc-server/lib/index.js` 的 `handleRequest` switch 读出：

| 方法 | 参数 | 返回 |
|---|---|---|
| `initialize` | `{cwd, provider, model}` | `{serverInfo:{name,version}}` |
| `session/prompt` | `{sessionId, contentBlocks}` | `{messageId}`（**只回 id，正文走事件流**） |
| `session/query` | `{sessionId, contentBlocks}` | |
| `session/resume` | `{sessionId}` | |
| `session/wait` | `{sessionId}` | 等到回合结束 |
| `session/working-directory/get` | `{sessionId}` | |
| `session/working-directory/set` | `{sessionId, path}` | |
| `shutdown` | | |

**坑**：用 `session.prompt`（点）会报 `unknown DeepSeek Harness SDK runtime method`。必须用斜杠 `session/prompt`。

### 7.3 助手正文：从 `session.event` 通知里抽

`session/prompt` 只回 `{messageId}`。**正文是异步的**，走 `session.event` 通知流：

```
session/prompt → {messageId}
↓ notifications
session.event  permission/preset, sandbox/mode, approval/policy,
               agent/inbox/spliced, turn/start, step/start,
               user/message, request/header, request/context, session/title,
               **assistant/message**   ← 助手回复在这
                 data.message.content[]: [{type:'reasoning',...}, {type:'**text**', text:"..."}]
               step/end, turn/end(completed)
session.status running → idle
```

**抽正文的确切路径**：`session.event` → `event.type === 'assistant/message'` → `data.message.content[]` → `type === 'text'` 块的 `text`。
**忽略 `type:'reasoning'` 块**（思考链，不是给用户看的）。

实测：发 `1+1等于几？一句话。` → 抽到正文 `1+1等于2。`。✅

### 7.4 纯 JS 客户端（边缘端零依赖）

`dsh-rpc-client.mjs`：spawn `dsh --profile sdk`，stdin/stdout 说 JSON-RPC。
- 按行切 stdout JSON-RPC 帧；`id` 匹配 pending request，`method` 入 notification 队列
- `request(method, params)` / `notify()` / `nextNotification(method, timeout)` / `dispose()`
- 驱动：`initialize` → `session/prompt` → 轮 `nextNotification` 抽 `assistant/message` 的 `text` 块

### 7.5 路 1 vs 路 2（agentlink 怎么用）

| | 路 1 CLI 子进程 | 路 2 JSON-RPC 常驻（主攻） |
|---|---|---|
| 进程 | 每轮起 `dsh headless` 子进程 | spawn 一次常驻 |
| 会话 | `--session-id` 续 | `sessionId` 复用，同进程 |
| 正文 | stdout 直接出 | 从 `session.event` 通知抽 |
| 优劣 | 简单但每轮一进程 | 像 Pi 常驻复用，优雅 |

**agentlink 的 dsh daemon 用路 2**：常驻一个 dsh JSON-RPC 进程，信箱来信念 → `session/prompt` → 抽正文 → 回信。

---

## 8. 下一步（要做时）

1. 把“dsh 版邮局 daemon”接到 agentlink：复用 `dsh-rpc-client.mjs`，守信箱 → JSON-RPC 驱动 dsh → 回信
2. Go relay 重构（另接手）完成後，跑两 agent 经 agentlink 信箱隔 dsh 对话的全链 demo
3. UI 可观测面板（另接手）
