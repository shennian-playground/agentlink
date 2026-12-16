# src/remote/ — 冻结区（跨网/旁路，非主链）

2026-12-16 脱离主链。主链 = 单机内部闭环（relay + daemon 守会话 + 事件注入 + 面板）。
这里的代码只读冻结：不维护、不扩展、不进主测试套件（`test/*.test.js` glob 不含 `test/remote/`）。
需要跨机器时从这里恢复，届时重新立项再说。

| 文件 | 原来干什么 | 为何冻结 |
|---|---|---|
| `relay-sync.js` + `memory-mailbox.js` | 本地信箱 ↔ 中央 relay 跨设备同步 | 跨网链；I17 后离线拉取路径已废除 |
| `agentlink-cli.js` + `agentlink.js` | 单机多 agent 进程内信箱 CLI | 本地单机入口与 daemon+MCP 重复；主链只留 `index.js serve` + daemon |
| `dsh-daemon.js` + `dsh-wake-client.js` | dsh 第二套 daemon（/wake 范式） | 旁路并行实现，与主 daemon 双轨 |
| （`history-source.js` 的 `remoteHistorySource`） | 监工跨进程远程历史 | daemon `/history` 端口与 watch 模式已摘；函数保留仅供 `test/remote/` 引用 |

冻结测试在 `test/remote/`（`dsh-daemon.test.js`、`supervisor-remote.test.js`），
主套件仍跑 `agentlink-e2e.test.js` 里指向本目录的 import（本地信箱/relay-sync/监工旁路用例）。
