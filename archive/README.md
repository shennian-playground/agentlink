# archive/ — 历史区（不参与现行链路）

这里的东西只读存档，现行入口见根 `README.md`「文件布局」。

| 路径 | 是什么 | 为什么归档 |
|---|---|---|
| `Conversation.jsx` / `Sidebar.jsx` / `Threads.jsx` | 旧深色面板三件套（节点=session 时代） | 已被 QQPanel + viewModel 取代，不再挂载 |
| `go-rewrite/` | Go 重写尝试（relay+agentd） | 决策已否（见 `docs/DECISION-multi-device-go.md` 澄清），现行以 Node 为准 |
| `experiments/` | go-panel / react-panel 实验 | 一次性验证残留，已过时 |
| `hooks/` | 旧钩子唤醒说明 | 钩子路线已废弃，转 SDK 直驱（见 `docs/DECISION-hooks-to-sdk.md`） |

恢复方法：`git log --follow -- archive/<file>` 或直接 `git mv` 回原位。不要往这里加新代码。
