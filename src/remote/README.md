# src/remote/ — 冻结区（跨网/旁路，非主链）

2026-12-16 脱离主链。**主链 = 单机内部闭环**：relay(`/mcp` + `/hook/next`) → daemon 守会话 → 事件注入 → 会话自有队列 → 面板。

这里的代码**只读冻结**：不维护、不扩展、不进主测试套件（`test/*.test.js` glob 不含 `test/remote/`）。
需要跨机器时**从这里恢复，当新立项**——届时要重新决定「在线」的定义、鉴权、要不要 Go。

依据：[`../../docs/DECISION-single-machine-first.md`](../../docs/DECISION-single-machine-first.md)、`../../DESIGN.md` I17。

| 文件 | 原来干什么 | 为何冻结 |
|---|---|---|
| `relay-sync.js` + `memory-mailbox.js` | 本地信箱 ↔ 中央 relay 跨设备同步 | 跨网链；I16 后离线拉取路径已废除 |
| `agentlink-cli.js` + `agentlink.js` | 单机多 agent 进程内信箱 CLI | 与 daemon+MCP 重复；主链只留 `index.js serve` + daemon |
| `dsh-daemon.js` + `dsh-wake-client.js` | dsh 第二套 daemon（`/wake` 范式） | 旁路并行实现，与主 daemon 双轨 |

主链上被摘掉的耦合点：

1. **监工 watch 远程分支**（`SUPERVISOR_TARGET_URL` / `AGENTLINK_SUPERVISOR_TARGET_URL`）——self 模式保留。
2. **daemon 只读 `/history` 端口**（`AGENTLINK_HISTORY_PORT`）——已删。
   `src/history-source.js` 的 `remoteHistorySource` 保留，但**主链禁止 import**，只供冻结测试引用。
3. **20s 定时心跳 touch**——在线判定回到「挂着 `/hook/next` 即在线，`drive` 后 `touch` 刷心跳」。
4. **`index.js` 的 `agentlink` 子命令**——与 daemon+MCP 重复，退场。
5. **`unread` / `inbox` CLI 子命令**——随 I16 未读集一起废除，明确报错不静默。

冻结测试在 `test/remote/`：

| 文件 | 测什么 |
|---|---|
| `dsh-daemon.test.js` | dsh 第二套 daemon 的 `/wake` 投递 |
| `supervisor-remote.test.js` | 监工 watch 跨进程拉远程历史 |

主套件仍跑 `test/agentlink-e2e.test.js` 中 import 本目录的用例（本地信箱 / relay-sync / 监工旁路），这些用例验证的是**冻结代码自身仍可运行**，不代表主链依赖它们。
