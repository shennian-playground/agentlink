# archive/ — 历史区（不参与现行链路）

这里的东西只读存档。现行入口见根 `README.md`「文件布局」。

| 路径 | 是什么 | 为什么归档 |
|---|---|---|
| `Conversation.jsx` / `Sidebar.jsx` / `Threads.jsx` | 旧深色面板三件套（节点=session 时代） | 已被 QQPanel + viewModel 取代，不再挂载 |
| `hooks/README.md` | 旧钩子唤醒方案说明 | 钩子路线已废弃（被动/有界/只能续一轮），主线改为队列 + 进程内插件 |

> 旧 SDK 直驱整套代码（drivers/supervisor/隔离/remote + 旧文档）只存在于分支
> `legacy-sdk`（标签 `v0.8.0-legacy-sdk`），主线工作区不保留。
> 取用：`git worktree add /tmp/agentlink-legacy legacy-sdk`。

恢复方法：`git log --follow -- archive/<file>` 或直接 `git mv` 回原位。不要往这里加新代码。

> 主线现行入口：根 `README.md`、`src/index.js`（仅插件模式）、`plugins/`。
> `panel/dist` 是构建产物（不进 git，缺失时回退 `src/ui/index.html`）。
