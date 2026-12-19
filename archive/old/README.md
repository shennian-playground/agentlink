# archive/old/ — 旧线 SDK 直驱代码（已从主线撤下）

2026-12-19 插件模式成为主线后，旧线「relay 进程内直接打开/驱动 agent 会话（官方 SDK）」
整套代码原样撤到这里存档。主线只保留：HTTP relay + 名字目录/绑定 + 待投队列 + 各 agent
进程内插件（`plugins/`）原生注入。**单写者原则**：sessionFile 只由拥有它的 agent 进程写，
agentlink 不再打开/驱动任何会话。

## 这里有什么

| 路径 | 原位置 | 说明 |
|---|---|---|
| `src/drivers/` | `src/drivers/` | 五家官方 SDK 驱动（pi / claude / codex / dsh / opencode，统一 Driver 契约） |
| `src/driver-contracts.js` / `src/sdk-contract.js` / `src/version-binding.js` | 同名 | SDK 契约探测、版本绑定/治理、`doctor` / `version` 命令依赖 |
| `src/supervisor.js` / `src/supervisor-channel.js` / `src/history-source.js` | 同名 | 旧「零留痕监工」（旁路读历史 + 同渠道判读） |
| `src/isolation.js` | `src/isolation.js` | SDK 驱动的配置目录/凭据/会话沙箱隔离 |
| `src/remote/` | `src/remote/` | 更早冻结的单机旧链路（MemoryMailbox / dsh-wake / relay-sync） |
| `src/agentlink.js` / `src/index.js` / `src/config.js` | 同名快照 | 撤下 SDK 前一刻的旧文件全文（含 `runAgentSession`、`--sdk`、sandbox/permissions/providers 配置） |
| `test/` | `test/` | 旧 SDK 驱动/监工/隔离/单进程/远程等测试与 helpers（已不在 `npm test` 里） |
| `package.json` | 根 `package.json` 快照 | 旧 SDK 依赖（claude-agent-sdk、codex-sdk、opencode/sdk、dsh-sdk-client、pi-coding-agent 等） |
| `docs/` | `docs/` | 旧线决策/经验/SOP/参考调研文档全文(同步在线、SDK 直驱、跨机 Go、旧拓扑呈现、refs 等;含 `frozen/`、`old/`) |
| `DESIGN.md` | 根 `DESIGN.md` | 归档前旧设计文档快照 |

## 说明

- 归档文件不参与现行构建/测试，也不要在现行 `src/` 里 import 它们。
- 旧测试原样保留相对导入（`../src/...`、`./helpers/...`），是历史快照；要重新启用需按原位置
  还原源码 + 依赖（参考 `package.json`）并从 git 历史恢复配合改动。
- 旧线决策/经验文档已全部移到本目录 `docs/`（现行文档见根 `docs/README.md`）。
