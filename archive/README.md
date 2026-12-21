# archive/ — 历史区（不参与现行链路）

这里的东西只读存档，现行入口见根 `README.md`「文件布局」。

| 路径 | 是什么 | 为什么归档 |
|---|---|---|
| `Conversation.jsx` / `Sidebar.jsx` / `Threads.jsx` | 旧深色面板三件套（节点=session 时代） | 已被 QQPanel + viewModel 取代，不再挂载 |
| `hooks/` | 旧钩子唤醒说明 | 钩子路线已废弃 |

> 旧 SDK 直驱整套代码（drivers/supervisor/隔离/remote + 旧文档）已于 2026-12-21 移出主线，
> 不再放在工作区，也不进入 git 历史：见分支 `legacy-sdk`、标签 `v0.8.0-legacy-sdk`。
> 取用：`git worktree add /tmp/agentlink-legacy legacy-sdk`。这样主线不再携带那 1.3GB SDK 依赖。

> Go 重写与 `redis` 依赖已删除（2026-12-16）：主链纯 JS，Go 方案正式放弃。跨网模式见 `docs/DECISION-cross-machine-next.md`。

恢复方法：`git log --follow -- archive/<file>` 或直接 `git mv` 回原位。不要往这里加新代码。

> 主线现行入口：根 `README.md`、`src/index.js`（仅插件模式）、`plugins/`。
> `experiments/` 与 `panel/dist` 已从 git 历史移除并忽略（构建产物/一次性实验）。
