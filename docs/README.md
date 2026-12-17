# agentlink 文档索引

主链 = 单机内部闭环。**先读 [`../DESIGN.md`](../DESIGN.md)（不变量与否决清单）和 [`../README.md`](../README.md)（怎么用）。**

---

## 生效中（主链）

| 文档 | 讲什么 |
|---|---|
| [`DECISION-sync-online-delivery.md`](DECISION-sync-online-delivery.md) | **I17 同步在线投递**：离线 = 当场拒、零投递；未读集/`read` 全废。最新、最该先读 |
| [`DECISION-cross-machine-go-relay.md`](DECISION-cross-machine-go-relay.md) | **跨机第一版**：Go 单二进制中转 + 方案 A 集群密钥 + 同步在线（双节点已跑通） |
| [`DECISION-node-name-addressing.md`](DECISION-node-name-addressing.md) | **节点+名字 寻址模型**（用户设计）：寻址=(节点,名字)，名字节点内唯一，节点 ID 持久 |
| [`DECISION-single-process.md`](DECISION-single-process.md) | **单进程全管**（用户设计）：relay + 收信任务合一，一个进程，零 HTTP 轮询 |
| [`DECISION-networking-paradigm.md`](DECISION-networking-paradigm.md) | **组网同构**：EasyTier 组 IP 网 / Go 中转组 agent 消息网，三层分工，中心面板纯节点运维 |
| [`DECISION-runtime-isolation.md`](DECISION-runtime-isolation.md) | **运行时外围完全隔离**：配置/模型/权限我们包，绝不碰用户真配置（各家官方注入点） |
| [`DECISION-term-definitions.md`](DECISION-term-definitions.md) | **术语与字段定义**：node/name/addr/online 前后端一一对应，单机与跨机同字段不同粒度 |
| [`DECISION-single-machine-first.md`](DECISION-single-machine-first.md) | **主次**：单机内部第一，跨网全部脱离到 `src/remote/` |
| [`DECISION-mcp-identity-register.md`](DECISION-mcp-identity-register.md) | **MCP 身份**：连接内 `register`，配置零 header，防冒名 |
| [`DECISION-official-sdk-integration.md`](DECISION-official-sdk-integration.md) | 五家 agent 全走**官方 SDK**（唯一稳定集成路径）；横评 |
| [`DECISION-context-budget.md`](DECISION-context-budget.md) | 工具面精简与上下文预算（工具面现在只有 2 个） |
| [`DECISION-model-signal.md`](DECISION-model-signal.md) | 「模型」信号的归一化：谁配的 vs 原会话自带的 |
| [`DECISION-supervisor-zero-trace-cache-hit.md`](DECISION-supervisor-zero-trace-cache-hit.md) | 监工：旁路读历史 + 同渠道重放前缀 = 零留痕 + 吃缓存（self 模式） |
| [`DECISION-third-party-topology-view.md`](DECISION-third-party-topology-view.md) | 面板呈现：投递拓扑（流向图），不是聊天气泡 |
| [`EXPERIENCE-sdk-drive.md`](EXPERIENCE-sdk-drive.md) | 实测：SDK 直驱 Pi 的完整 API 与纯 JS 验证 |
| [`reference-projects.md`](reference-projects.md) | 参考项目实证（Joind / dsh / mailnotmilk / agent-mesh…） |
| [`SOP-sdk-upgrade.md`](SOP-sdk-upgrade.md) | SDK 版本升级 SOP（版本治理单一事实源） |

## 冻结（跨网/旁路，不维护）

代码在 `src/remote/`，测试在 `test/remote/`（不进主套件）。以后做跨机器时**从这里恢复，当新立项**。

| 文档 | 原用途 |
|---|---|
| [`frozen/DECISION-local-self-contained-topology.md`](frozen/DECISION-local-self-contained-topology.md) | 局部自洽拓扑（进程内闭环 vs 中心 relay） |
| [`frozen/DECISION-token-mailbox-fanout.md`](frozen/DECISION-token-mailbox-fanout.md) | 无房间 · token 信箱 + 扇出（寻址部分已被名字制推翻） |
| [`frozen/DECISION-hooks-to-sdk.md`](frozen/DECISION-hooks-to-sdk.md) | 钩子废弃、转 SDK 直驱（结论已进主线） |
| [`frozen/DECISION-node-sdk-direct-drive.md`](frozen/DECISION-node-sdk-direct-drive.md) | 纯 Node 单进程 SDK 直驱（已被官方 SDK 决策更新） |
| [`frozen/EXPERIENCE-dsh-wake-relay-drive.md`](frozen/EXPERIENCE-dsh-wake-relay-drive.md) | dsh 走 `dsh-wake-relay` 的 `/wake`（第二套 daemon） |
| [`frozen/EXPERIENCE-dsh-web-host-drive.md`](frozen/EXPERIENCE-dsh-web-host-drive.md) | dsh 裸 `/api` 注入（已废弃） |
| [`old/`](old/) | 更早的废弃实验 |

## 其它

- [`../LEGACY.md`](../LEGACY.md)：仓库沿革（最早的 Claude Guardian）
- [`../archive/`](../archive/)：旧面板、Go 重写、experiments（旧 hooks）
