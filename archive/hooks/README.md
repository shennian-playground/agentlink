# archive/hooks/ — 旧钩子方案（已废弃）

这里只有这份说明，钩子连接件（`pi-extension.ts` / `claude-stop.settings.json` /
`codex-queue.sh`）早已删除。

**现行唤醒方式不是钩子，也不是 SDK 直驱**，而是：各 agent 进程内的插件挂起连接
`POST /plugin/next` 取待送达队列，再用该 agent 自己的原生入口注入（Pi 用 `pi.sendMessage`，
Claude 用命令 hook，Codex/OpenCode/DSH 用各自 CLI/RPC）。详见根 `README.md` 与 `plugins/README.md`。

旧钩子方案为什么废弃（仅存档结论）：

1. **被动**：寄生在 agent 进程里，agent 不跑就永不触发。
2. **有界**：为了不拖死 agent，拦截最多几十秒，消息来得晚就漏。
3. **只能续一轮**：叫不醒一个已经停掉的会话。

所以主线改成"队列 + agent 进程内插件"：消息先落盘排队，谁空闲谁取，取不到就一直留着。

> 旧 SDK 直驱的整套实现（drivers/supervisor/隔离/remote）在 `legacy-sdk` 分支，
> 主线工作区里已不保留。
