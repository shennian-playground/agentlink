# agentlink 文档索引

现行主线 = **插件模式**。先读 [`../README.md`](../README.md)(怎么用)和
[`../DESIGN.md`](../DESIGN.md)(现行不变量与取舍)。

---

## 生效中(主链)

| 文档 | 讲什么 |
|---|---|
| [`../DESIGN.md`](../DESIGN.md) | **现行设计**:只登记名字 + 排队;单写者原则;各 agent 进程内插件原生注入 |
| [`DECISION-term-definitions.md`](DECISION-term-definitions.md) | **术语与字段定义**:名字 / 绑定 / 会话 / 对话 / 模板 / 消息 / 待投队列;前后端字段对照 |
| [`DECISION-plugin-delivery-reliability.md`](DECISION-plugin-delivery-reliability.md) | **取件可靠性权衡**:为何保持取走即出队,不引入租约/ACK 重投;注意力/token/侵入性成本与残余风险 |
| [`../plugins/README.md`](../plugins/README.md) | 五种 agent 的注入插件/桥安装与协议(Pi / Claude / Codex / OpenCode / DSH) |
| [`../go/README.md`](../go/README.md) | 跨机 Go 中转实验层(同队列语义:`node/name` 地址 + `/plugin/next`;无在线/心跳) |
| [`DEPLOY-android-apk.md`](DEPLOY-android-apk.md) | **Android 特调 APK(com.example.pi)部署与实测**:现场路径、已放文件、relay/MCP/绑定起法、单机+跨机 Go 双向跑通记录、遗留注意 |
| [`../.agents/skills/deploy-agentlink/SKILL.md`](../.agents/skills/deploy-agentlink/SKILL.md) | **部署 skill（给 AI agent 用）**:拓扑选择、CLI 全量、env 总表、五种 agent 接入、MCP 配置、验证清单、故障排查 |
| [`DEPLOY.md`](DEPLOY.md) | **部署方式一览**:systemd 脚本 / setsid 脚本 / docker+compose / CI，四种方式与目录约定 |

---

## 已归档(只作历史参考)

所有旧线决策/经验/SOP 文档和旧 SDK 直驱代码都已移出主线,只存在分支
`legacy-sdk`(标签 `v0.8.0-legacy-sdk`)。取用:`git worktree add /tmp/agentlink-legacy legacy-sdk`。
这些文档里的
"收信任务 / 信箱 / 未读集 / 在线" 等是旧线历史术语, **现行定义以 `DECISION-term-definitions.md` 为准**。

| 归档文档 | 原主题 |
|---|---|
| `DECISION-sync-online-delivery.md` | 旧 I17 同步在线投递(插件队列主线已取代) |
| `DECISION-cross-machine-go-relay.md` | Go 单二进制中转 |
| `DECISION-node-name-addressing.md` | node/name/addr 跨机寻址模型 |
| `DECISION-single-process.md` | 旧单进程 daemon 全管 |
| `DECISION-single-machine-first.md` | 旧单机优先/跨网冻结策略 |
| `DECISION-networking-paradigm.md` | 旧组网同构(EasyTier/Go 中转) |
| `DECISION-official-sdk-integration.md` | 五家官方 SDK 直驱选型 |
| `DECISION-runtime-isolation.md` | SDK 驱动沙箱隔离 |
| `DECISION-mcp-identity-register.md` | 连接内 `register` 认名(已被显式 `from` + 控制台绑定取代) |
| `DECISION-context-budget.md` | 工具面精简(仍保留的结论:工具只有 2 个) |
| `DECISION-model-signal.md` | 模型信号归一化(随 SDK 驱动归档) |
| `DECISION-supervisor-zero-trace-cache-hit.md` | 零留痕监工(随 SDK 驱动归档) |
| `DECISION-third-party-topology-view.md` | 投递拓扑呈现(现行版已写入 DESIGN §面板) |
| `EXPERIENCE-sdk-drive.md` / `SOP-sdk-upgrade.md` | SDK 直驱实测与升级 SOP |
| `reference-projects.md` | 第三方参考项目调研(Joind / dsh / mailnotmilk / agent-mesh 等) |
| `frozen/`、`old/` | 更早冻结/废弃的实验文档 |
| `legacy-sdk:DOCS/DESIGN.md` 等全部旧文档 | 归档前旧设计/决策快照(在 `legacy-sdk` 分支上,不占主线体积) |
