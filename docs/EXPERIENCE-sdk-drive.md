# 经验：用 SDK 直接驱动 Pi 会话（最优雅的 agent 驱动方式）

> 状态：已验证可行（2026-12-09）
> 一句话：**建 session → prompt → 拿回复 → dispose，四步驱动一个 Pi agent，纯 JS、零编译、上下文连续。**

---

## 1. 为什么这条路最优雅

驱动一个 AI agent 让它干活，我们试过一堆方案，复杂度天差地别：

| 方案 | 要部署什么 | 反馈 | 上下文 | 评价 |
|---|---|---|---|---|
| HTTP relay + MCP + 信箱 + 唤醒钩子 | relay 服务进程 + MCP 配置 + 钩子连接件 | 异步，发送方瞎 | 要自己管 | 重、绕 |
| 起子进程 spawn `pi -p` | 每次一个进程 | 拿到 stdout | 每次新/要 resume | 一次性，难连续 |
| RPC(`pi --mode rpc`) | 一个常驻子进程 + JSONL 协议 | 事件流 | 复用 | 中等，要写协议客户端 |
| **SDK（本方案）** | **无（in-process）** | **同步 `await` 拿回复** | **同一 session 自动续** | **最简** |

SDK 把"驱动 agent"塌缩成对象方法调用。**没有服务、没有协议、没有跨进程、没有 fork。**

---

## 2. 完整可用代码（真跑通，照抄即用）

```js
// 1) 导入 Pi SDK（全局安装的那份，纯 JS，见 §5）
const SDK = '/usr/local/lib/node_modules/@agegr/pi-web/node_modules/'
          + '@earendil-works/pi-coding-agent/dist/index.js';
const { createAgentSession, ModelRuntime, resolveCliModel } = await import(SDK);

// 2) 建模型运行时（读 models.json / auth.json）
const modelRuntime = await ModelRuntime.create({ allowModelNetwork: false });

// 3) 选模型（provider/model-id，来自 models.json 的自定义 provider 也行）
const resolved = resolveCliModel({
  cliProvider: 'cpa',
  cliModel: 'glm-5.3-flash',
  modelRuntime,
});
if (resolved.error || !resolved.model) throw new Error(resolved.error);

// 4) 建 session（同一 session 来回聊 => 记得上下文；默认落盘持久化）
const { session } = await createAgentSession({
  model: resolved.model,
  cwd: '/tmp',              // 工作目录（决定 session 归哪个项目）
});

// 5) 驱动：一句句喂，同步拿回复
await session.prompt('你好，你是谁？');
console.log(session.getLastAssistantText());

await session.prompt('那我们刚才聊了啥？');   // 它记得上一轮
console.log(session.getLastAssistantText());

session.dispose();
```

**就这。** 没有 relay、没有 MCP、没有钩子、没有子进程。

---

## 3. 关键 API 速查

| 步骤 | API | 说明 |
|---|---|---|
| 建模型运行时 | `ModelRuntime.create({ allowModelNetwork:false })` | 读 models.json/auth.json；`allowModelNetwork:false` 禁止它自己联网拉模型列表 |
| 字符串选模型 | `resolveCliModel({ cliProvider, cliModel, modelRuntime })` | `--provider --model` 的等价物；返回 `{ model, thinkingLevel, error }` |
| 建会话 | `createAgentSession({ model, cwd, continueSession })` | 返回 `{ session }`；`continueSession:true` 接该 cwd 最近会话 |
| 驱动一轮 | `await session.prompt(text)` | 跑完整一轮（含工具调用），resolve 即完成 |
| 拿回复 | `session.getLastAssistantText()` | 最后一轮 assistant 文本 |
| 其它 | `session.messages` / `session.isIdle` / `session.dispose()` | 读历史 / 是否空闲 / 释放 |

### 选模型的坑

- `getModel('cpa', ...)` 是 **deprecated 静态目录**，只有内置模型——**自定义 provider（如 cpa）必须走 `resolveCliModel`**
- 不要用 `createModels()` 手搓 provider——它不直接读 models.json 的自定义段，绕远
- **`resolveCliModel` 是唯一正解**：它按 models.json 解析 `provider/model-id`

---

## 3.5 复用已有会话（千万别乱建新 session）

每次 `createAgentSession({cwd})` 默认会**新建**。要接旧会话，用 `SessionManager`：

```js
// 1) 列出某 cwd 下已有会话
const sessions = await SessionManager.list(cwd);      // SessionInfo[]，含 id / sessionFile / name

// 2) 挑一个，把 sessionManager 指向它的文件
const sm = SessionManager.create(cwd);
sm.setSessionFile(sessions[0].sessionFile);           // ← 指定复用哪一个

// 3) 传进去 => 复用，不新建
const { session } = await createAgentSession({ model, cwd, sessionManager: sm });
```

**实测**：复用了一个无关项目的旧会话，Pi 一句话准确报出那个会话聊过的全部内容（跨项目、几十轮历史）。
=> SDK 能**精准加载任意历史会话的完整上下文**，不新建、不 fork。

| 想要 | 怎么做 |
|---|---|
| 接该 cwd **最近**一个 | `createAgentSession({ continueSession:true, cwd })` |
| 接**指定**某一个 | `SessionManager.create(cwd)` + `setSessionFile(file)` 传给 `sessionManager` |
| 列出有哪些 | `await SessionManager.list(cwd)` |
| 全新会话 | `createAgentSession({ cwd })`（不传 sessionManager / 不 continueSession） |

---

## 4. 实测记录

模型：`cpa/glm-5.3-flash`（网关 `192.168.31.213:3000`）

```
我  > 你好，你是谁？
Pi < 你好！我是 pi，一个运行在终端里的编程助手…底层由 GLM 大模型驱动。

我  > 我刚才说我叫什么？
Pi < 你刚才没有告诉我你的名字哦——你只问了「你好，你是谁？」…

我  > 那用一句话总结我们自己聊了啥
Pi < 一句话：你跟我打了招呼、问了我是谁，我介绍了自己…你其实还没告诉过我你的名字。
```

**第三轮它把前两轮串起来了** —— 同一 session，上下文连续，不是瞎回。

---

## 5. 纯 JS 验证（锁死环境也能跑）

完整初始化 SDK（真 `createAgentSession`）后，进程加载的 `.node` 原生模块 **= 0**：

- 唯一的 C 扩展 `node-pty` 只被 `@xterm/xterm` 用，**不在 SDK 依赖图、headless 不加载**
- `quickjs-wasi` 是 **WebAssembly**（纯 JS 加载），不是 C
- `pi-tui` 依赖 marked / get-east-asian-width，全纯 JS

→ **只要环境有一个稳定 Node、能起进程，就能跑。不能碰 C、不能编译也行。**

---

## 6. SDK vs MCP —— 什么时候还需要 MCP

SDK 这么爽，MCP 还有用吗？

| 维度 | SDK | MCP |
|---|---|---|
| 谁能连 | **只有你的 Node 进程**（你写代码驱动） | 任何 MCP 客户端（Pi/Claude/Codex/…） |
| 反馈 | **同步**，`await` 拿结果 | 异步（收信靠 daemon 事件推；I16 后离线即拒） |
| 部署 | in-process，零 | 要 relay + daemon + MCP 配置 |
| 自由度 | 最高（整个 session 对象） | 只有暴露的几个 tool |
| 适合 | **你自己写程序驱动 agent** | **让别家 agent 当工具用你的服务** |

**结论：**
- **自己写程序日夜驱动 Pi → SDK，放弃 MCP**（更简单、同步、自由度高）
- **要让外部 MCP 客户端（别家 agent）当工具调用** → 才需要 MCP

如果目标就是"我自己控制一堆 Pi agent 干活"，**MCP 可以放弃，纯 SDK 足够。**

> **在 agentlink 主链里的位置（2026-12-16）**：SDK 是**驱动层**（`src/drivers/`）——daemon 用它把信注入会话。
> relay + MCP 是**通信层**——让多个 agent 互相发信、人在面板旁观。
> 两层各司其职，不是二选一。

---

## 7. 已知限制

1. **模型必须有渠道** —— SDK 只是驱动，模型网关没渠道（如 sensenova 那台）照样挂。这是环境问题，不是 SDK 问题；换有渠道的模型即可。
2. **无进程隔离** —— SDK 同进程，Pi 崩带崩宿主。要多 agent 强隔离再考虑 RPC。
3. **绑 Pi** —— SDK API 是 Pi 专属，换 harness 要重写（只维护 Pi 则无所谓）。
4. **并发同 session 会 fork** —— 同一个 session 别两个进程同时驱动（Pi 无 session 锁）。

---

## 8. 一句话

> **驱动一个 Pi agent，最优雅的方式是 SDK：建 session → prompt → 拿回复。四步，纯 JS，零部署，上下文连续。relay/MCP/钩子那一整套，只在"要让别家 agent 当工具用"时才需要。**

---

## 补遗(2026-12-11):五家 Agent 打假供应商的坑(test/fake-drive.test.js)

目标:全五家 driver 真 `create()+drive()`,模型请求全部打到本地假供应商
(`test/helpers/fake-provider.mjs`,OpenAI/Anthropic/Codex 三协议,零真 token)。
每个家的注入点/暗坑不同:

### pi
- `auth.json` 必须是 `{ <provider>: { "type": "api_key", "key": "..." } }`(不是裸 `{apiKey}`,也不是 models.json 里写 key)。
- `models.json` 必须有 `models` 数组(id 必须在里面)+ `baseUrl` + `api:"openai-completions"`;provider 级别写 apiKey 不生效,key 走 auth.json。
- `PI_CODING_AGENT_DIR` 指向 **agentDir**(即 `<root>/agent`,models.json/auth.json 在里面),不是它的父目录。
- pi 用 **SSE 流式**打 OpenAI completions,假服务器必须支持 `stream:true` 的 SSE 分块,否则回复为空、`stopReason:"error"`。

### claude(最坑)
- **`~/.claude/settings.json` 的 `env` 块优先级高于 shell env**。本机该文件里写死了
  `ANTHROPIC_BASE_URL=http://192.168.31.213:3000` → CLI 一律打真代理,fake-key 拿 401。
  表现:hits 计数为 0,日志全是 `api_retry ... 401 authentication_failed`。
- 解法:`query()` 传 `settingSources: []`(SDK → `--setting-sources ""`,完全不加载 user/project settings)
  + 沙箱 `CLAUDE_CONFIG_DIR` + 显式 `env`。
- MCP 进程内驱动走的是 agent-sdk(`@anthropic-ai/claude-agent-sdk`),CLI 二进制随包(`claude-agent-sdk-linux-x64/claude`)。

### opencode
- 不读 `OPENAI_BASE_URL`。自定义 provider 必须写进 **cwd 下的 `opencode.json`**:
  `{"provider":{"fake":{"npm":"@ai-sdk/openai-compatible","options":{"baseURL":...,"apiKey":...},"models":{"fake-model":{}}}}}`。
- `sessions.create({ model })` 的 model 是 **`Model.Ref = { id, providerID }`**,裸字符串直接报 `Expected Model.Ref | null`。
- `sessions.prompt()` 是**异步入队(steer)**,返回的是 user inbox 消息,不是 assistant 回复!
  正确取法:`await opencode.experimental.session.wait({sessionID})` 等空闲,再 `opencode.message.list({sessionID})` 取最后一条 `type==='assistant'` 的 `content[].text`。

### codex
- 走 `CODEX_HOME/config.toml` 的 `[model_providers.<name>]` + `base_url`;codex-sdk 默认打 `/responses` 且要 SSE。

### dsh
- `DEEPSEEK_BASE_URL`(Anthropic 兼容 `/v1/messages`)+ `DSH_HOME` 隔离会话根;DeepSeek 走 **流式**,假服务器必须回 `message_start..message_stop` 完整 SSE 序列,缺 `message_stop` 会挂。

### 通用
- 每个 `drive()` 都包 30s `withTimeout`,防 agent 子进程挂死整个测试套件。
- `node --test` 默认会把 `test/` 下所有 .mjs 当测试跑 → `package.json` 里显式 `test/*.test.js`。
- 假供应商 `/v1/chat/completions` 与 `/v1/messages` 都要同时支持流式与非流式。
