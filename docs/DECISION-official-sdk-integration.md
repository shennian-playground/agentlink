# 终局:官方 SDK 是唯一稳定集成路径(四家控制面横评)

> 2026-12-10。本文档回答一个核心问题:**程序化驱动 coding agent,哪种集成方法最稳,各家控制面如何。**
> 结论先给:**用各家官方 SDK(它们底层都是 spawn 子进程 + stdio 协议,厂商替你监督)是唯一稳的路;自己裸 spawn CLI 抓 stdout 是脆的。**

## 一、最稳方法 = 官方 SDK(查证)

别自己 spawn CLI 解析 stdout。官方 SDK 是**厂商维护的子进程监督层**,替你扛住崩溃/协议版本/会话管理。三家官方 SDK 底层**全是 spawn 子进程 + stdio**:

- **Claude Agent SDK**(`@anthropic-ai/claude-agent-sdk`):官方文档 "When your code calls `query()`, the SDK **spawns a separate `claude` CLI process and talks to it over stdio**."
- **Codex SDK**(`@openai/codex-sdk`):官方 README "It **spawns the CLI and exchanges JSONL events over stdin/stdout**."
- **dsh SDK**(`@deepseek-ai/dsh-sdk-client` / Python `deepseek-harness-sdk`):"driving a DeepSeek Harness runtime **as a subprocess over stdio JSON-RPC**."

**所以不存在"真进程内驱动 Claude/Codex/dsh"。SDK = 官方封装的 spawn+stdio 监督层,这就是最稳方法。** Pi 是唯一真进程内 SDK(`createAgentSession`)。

## 二、四家官方 SDK 一览

| agent | 官方 SDK | 语言 | 底层 | 本机 |
|---|---|---|---|---|
| **Pi** | `@earendil-works/pi-coding-agent` | Node | **进程内** `createAgentSession` | ✅ 已装,**已实证**(含上下文连续) |
| **Claude** | `@anthropic-ai/claude-agent-sdk` | Node | spawn `claude` CLI + stdio | ✅ 已装 |
| **Codex** | `@openai/codex-sdk` | Node | spawn `codex` CLI + JSONL | ✅ 已装 |
| **dsh** | `@deepseek-ai/dsh-sdk-client` | **Node/TS** | spawn runtime + stdio JSON-RPC | ❌ 未装(0.0.1-rc.1,极早期) |

⚠️ **包名警告**:
- Claude 真 SDK = **`claude-agent-sdk`**,**不是** `@anthropic-ai/claude-code`(后者是 CLI 二进制包 `bin/claude.exe`,无 `query` 导出)。
- dsh 官方 npm SDK = `@deepseek-ai/dsh-sdk-client`(TS,spawn runtime + stdio JSON-RPC,API 最全但 0.0.1-rc.1 极早期、零社区验证)。

## 三、控制面横评(核心决策依据)

| 控制点 | **Pi** | dsh sdk-client | Claude | Codex |
|---|---|---|---|---|
| 发送方式 | **4 种**:`prompt`/`sendUserMessage`/`steer`/`followUp` | `prompt`(异步 id) | `query` | `thread.run` |
| 中断 | **abort + 4 细粒度**(compaction/branchSummary/retry/bash) | close 阶梯(EOF→SIGTERM→SIGKILL) | interrupt | 弱 |
| steer 中途转向 | ✅ | ✅ | ✅ | 弱 |
| 上下文/压缩 | **手动 `compact()` + abortCompaction** | compaction 插件 | 自动 | 自动 |
| 工具白名单 | ✅ `setActiveToolsByName` | 插件 | ✅ tools/hooks | 弱 |
| thinkingLevel | ✅ | — | ✅ | — |
| 事件订阅 | `subscribe(listener)` | **events+notifications+sessionTree(最强)** | SDKMessage 流 | items |
| 子 agent 谱系 | 弱 | ✅ 最强 | 弱 | 弱 |
| 图片输入 | ✅ ImageContent | — | ✅ | ✅ |
| 状态可观测 | isIdle/isStreaming/aborted/steering/followUp | wire 事件 | SDKMessage | items |
| typed 协议错误 | —(进程内不需要) | ✅ 全(4 类) | 部分 | 部分 |
| **进程模型** | **进程内**(最快、直连对象) | spawn+stdio | spawn+stdio | spawn+stdio |

## 四、选型结论

- **单 agent 细粒度控制 + 速度 + 成熟度:Pi 最优**。4 种发送、5 种中断、手动压缩、工具白名单、thinkingLevel、图片;进程内直连最快;1.4.0 已实证。短板:进程内无隔离(Pi 崩带崩 daemon)、子 agent 编排弱。
- **多 agent / 子 agent 谱系编排:dsh sdk-client 最强**(sessionTree + subagent 谱系),但 spawn+stdio 更重、0.0.1-rc.1 极早期、零社区验证。社区评测(GH #2450)实锤 Python SDK 有并发竞态 + 静默吞错。
- **Claude 居中**(steer/interrupt + SDKMessage 流 + tools/hooks),官方成熟。
- **Codex 控制最少但最简**(`thread.run`→`finalResponse`),官方成熟。

**agentlink 主线**:daemon 通过 `AGENTLINK_DRIVER=pi|claude|codex|dsh` 切官方 SDK;四家全进主线。前三者是 spawn+stdio(Pi 进程内)的官方监督层,dsh 用官方 npm SDK `@deepseek-ai/dsh-sdk-client`(spawn runtime + stdio JSON-RPC,同款模型)。dsh 虽 0.0.1-rc.1 较早,但**集成方法与其他三家同构(官方 SDK),照样进主线**;启动命令 env 可配(`DSH_LAUNCH_COMMAND`/`DSH_BIN_JS`/`DSH_PROFILE`)。

## 五、agentlink 已落地

- `src/drivers/`:统一 `Driver` 接口 `{name, create, drive, dispose}`,惰性 import 各家 SDK,缺包不崩。**四家全注册:pi / claude / codex / dsh。**
- `src/agentlink-daemon.js`:接驱动抽象,`AGENTLINK_DRIVER` 切换,49/49 测试绿,Pi 真实端到端通过。
- dsh 驱动:`new DeepSeekHarness({launch, cwd, model})` → `run()`→`finalResponse` → `close()`;默认 spawn 全局 `dsh` 的 `bin.js --profile sdk-minimal`,env 可覆盖。