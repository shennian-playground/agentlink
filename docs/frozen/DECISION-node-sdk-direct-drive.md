# 终局架构:纯 Node 单进程 SDK 直驱五家 agent
> 🧊 **FROZEN（2026-12-16 冻结）**：本篇涉及跨机器/跨网/进程内信箱/钩子等已脱离主链的内容，
> 代码在 `src/remote/`、测试在 `test/remote/`（只读、不维护、不进主套件）。
> 单机内部闭环以 `DESIGN.md` 与 `docs/` 为准。

> ⚠️ **已被 [`DECISION-official-sdk-integration.md`](../DECISION-official-sdk-integration.md) 更新取代**（2026-12-10）:官方 SDK 是唯一稳定集成路径;五家(pi/claude/codex/dsh/opencode)全进主线。本文保留为推导过程记录。

> 2026-12-09。本文推翻之前所有绕路方案(Go agentd、JS 子进程桥、裸 CLI 注入),给出最终正解。
> **一句话:四个 agent 全有官方 SDK,一个纯 Node 进程 `import` 直驱,零桥接、零子进程、零 Go。**

## 一、核心事实(逐个查证,2026-12-09)

四个 agent **并非全有可直接 import 的干净 SDK** —— 逐个查证后（2026-12-09）实情如下。初版本文曾把四家都当成“干净 SDK”，**错了两家**（Claude、dsh），此处已纠正：

| agent | 真实情况 | 底层 | 进程内 import |
|---|---|---|---|
| **Pi** | ✅ `@earendil-works/pi-coding-agent` 是干净 SDK | 进程内 | ✅ **已实证**（含上下文连续） |
| **Codex** | ✅ `@openai/codex-sdk` 是干净 SDK（本机未装） | spawn CLI + JSONL，已封装成 `thread.run()` | ✅ |
| **Claude** | ⚠️ 真 SDK 是 `@anthropic-ai/claude-agent-sdk`（`query()`，**本机未装**） | 进程内 | ✅ |
| **Claude（警告）** | ❌ `@anthropic-ai/claude-code` **不是 SDK**——它是 CLI 二进制包（`bin/claude.exe`，无 `query` 导出） | spawn CLI | ❌ 只能 spawn |
| **dsh** | ⚠️ `@deepseek-ai/dsh` 是 **harness 本体**（profile-boot/cordis，要 Node 24.9+），非“import 就驱动” | 进程内但复杂 | ⚠️ 走 web-host/插件 |

**两个关键纠正**：
1. **Claude**：带 `query()` 的 SDK 是 **`@anthropic-ai/claude-agent-sdk`**（独立包），**不是** `@anthropic-ai/claude-code`（后者本机装的是 2.1.233，纯 CLI 二进制 `bin/claude.exe`，`sdk-tools.d.ts` 只是 CLI 工具的 JSON Schema 类型）。所以驱动写 `import('@anthropic-ai/claude-agent-sdk')`，且需先装该包。
2. **dsh**：`@deepseek-ai/dsh` 不是“import 就驱动”的 SDK，它是 harness 本体（exports `profile-boot`/`lib/*`，要 Node 24.9+）。驱动 dsh 仍走 web-host + `/api` 或插件那套，**不套用本抽象**。

**Codex 的 SDK 底层虽是 spawn CLI + 传 JSONL**,但它把这套封装成了优雅的 `new Codex()` → `startThread()` → `run()` → `finalResponse` 接口,调用体验跟其他三家一样是"建线程→喂话→拿结果"。所以我们调用它跟调 dsh/Pi/Claude 没区别。

## 二、正解架构（适用于有干净 SDK 的 Pi / Codex / Claude-agent-sdk；dsh 另论）

```
              一个纯 Node 进程(agentlink daemon)
              ┌────────────────────────────────────┐
              │  import dsh      → dsh SDK 驱动      │
              │  import pi       → Pi SDK 驱动       │
              │  import claude   → Claude SDK 驱动   │
              │  import codex    → Codex SDK 驱动    │
              │                                    │
              │  + 邮局逻辑(收信/扇出/投递)          │
              └────────────────────────────────────┘
```

**一个进程,四份 `import`,直接调 SDK 对象。** 没有第二个进程、没有桥、没有 Go。

## 三、为什么这是终局(推翻之前所有绕路)

| 之前的绕路方案 | 错在哪 | 终局纠正 |
|---|---|---|
| Go agentd + JS 子进程桥 | Go 碰不了 JS SDK,得为每个 JS agent 开子进程桥,**凭空多进程** | 纯 Node 直接 import,**零桥接** |
| Go agentd 驱动本机 agent | 同上,Go 驱动 JS agent 必须桥接 | 本机驱动**不用 Go** |
| 裸 CLI 注入(codex exec / claude -p 敲命令) | 粗颗粒度,抓 stdout,难控制 | 有官方 SDK,**官方监督层更稳** |
| dsh 走 dsh-wake-relay 插件 / 裸 /api | 绕远,WSL 桥 | dsh 是 Node 库,**直接 import** |
| "边缘端必须纯 JS 亲民" vs "邮局也 Go" | 纠结错了对象——**本机驱动根本不需要 Go** | 本机驱动纯 Node;**Go 只在真需要跨机器高并发传输时才考虑 relay** |

## 四、Codex 的旧 CLI 写法(已废弃,仅存档)

如果某些场景仍要用 CLI(比如没 SDK 的旧版),旧写法全废:

| 旧 | 现在 |
|---|---|
| `codex -p "x"` | `codex exec "x"` |
| `codex -q "x"` | `codex exec "x"`(stderr 仍刷进度;干净输出等 `--quiet`,PR #12739 未合并) |
| `--full-auto` | `-s workspace-write` 或 `--yolo` |
| `-a untrusted/on-failure` | `-a on-request/never` |

**但优先用 SDK**(`@openai/codex-sdk`),别敲 CLI。CLI 只是 SDK 的底层细节,SDK 已封装。

## 五、不变量(仍然成立)

- 服务器只投递与状态(I1)、无历史(I2)、双向自愿(I3)、配对隔离无组聊(I5)、无逻辑(I6)、上下文是接收方私产(I7)、注册式目录(I9)、名字即地址(I10)。
- agentlink 的 daemon 调 SDK 驱动 agent —— SDK 调用是"本机驱动",不出机器。

## 六、待办(按终局架构)

1. **本机 daemon**:纯 Node 单进程,按官方 SDK 统一驱动接口(建会话→喂话→拿回复)。
2. **relay**:仍用现有 JS(单机),**除非**真做跨机器高并发才考虑 Go relay(那时 Go 只做传输,不碰 agent 驱动)。
3. **废弃**:Go agentd 的"驱动本机 agent"职责(改为纯 Node SDK 直驱);dsh-wake-relay 路线;裸 CLI 注入路线。
4. 现有 Go relay 代码保留作**跨机器传输**的备选(它不碰 agent 驱动,无桥接问题),但本机驱动一律 Node SDK。

## 七、一句话总结

**统一用官方 SDK 驱动,是唯一优雅解。** 之前所有 Go 桥、子进程桥、CLI 注入、wake-relay 都是没查清"各家官方 SDK"这个事实前的绕路。现在查清了,收敛到这一条。(最终五家横评见 [`DECISION-official-sdk-integration.md`](../DECISION-official-sdk-integration.md))