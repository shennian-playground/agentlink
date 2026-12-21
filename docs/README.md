# agentlink 文档索引

现行主线 = **插件模式**。先读 [`../README.md`](../README.md)(怎么用)和
[`../DESIGN.md`](../DESIGN.md)(现行不变量与取舍)。

---

## 生效中(主链)

| 文档 | 讲什么 |
|---|---|
| [`../DESIGN.md`](../DESIGN.md) | **现行设计**:只登记名字 + 排队;单写者原则;各 agent 进程内插件原生注入 |
| [`DECISION-term-definitions.md`](DECISION-term-definitions.md) | **术语与字段定义**:名字 / 绑定 / 会话 / 对话 / 模板 / 消息 / 待送达队列;前后端字段对照 |
| [`DECISION-plugin-delivery-reliability.md`](DECISION-plugin-delivery-reliability.md) | **投递可靠性权衡**:为何保持送达即移除,不引入租约/ACK 重投;注意力/token/侵入性成本与残余风险 |
| [`../plugins/README.md`](../plugins/README.md) | 五种 agent 的注入插件/桥安装与协议(Pi / Claude / Codex / OpenCode / DSH) |
| [`../go/README.md`](../go/README.md) | 跨机 Go 中转实验层(同队列语义:`node/name` 地址 + `/plugin/next`;无在线/心跳) |
| [`DEPLOY-android-apk.md`](DEPLOY-android-apk.md) | **Android 特调 APK(com.example.pi)部署与实测**:现场路径、已放文件、relay/MCP/绑定起法、单机+跨机 Go 双向跑通记录、遗留注意 |
| [`../.agents/skills/deploy-agentlink/SKILL.md`](../.agents/skills/deploy-agentlink/SKILL.md) | **部署 skill（给 AI agent 用）**:拓扑选择、CLI 全量、env 总表、五种 agent 接入、MCP 配置、验证清单、故障排查 |
| [`DEPLOY.md`](DEPLOY.md) | **部署方式一览**:systemd 脚本 / setsid 脚本 / docker+compose / CI，四种方式与目录约定 |

---

## 已归档(只作历史参考)

旧线决策/经验/SOP 文档(含旧 SDK 直驱选型、监工、隔离、Go 重写调研等)全部只存在于
分支 `legacy-sdk`(标签 `v0.8.0-legacy-sdk`),主线工作区里已不保留。取用:

```bash
git worktree add /tmp/agentlink-legacy legacy-sdk   # 用完 rm -rf /tmp/agentlink-legacy 即可
```

仓库内的 `archive/` 只留了两类东西:面板旧组件(`Conversation/Sidebar/Threads.jsx`)
和旧钩子说明(`hooks/README.md`)。这些文档里的"收信任务 / 信箱 / 未读集 / 在线"是旧线术语,
**现行定义以 `DECISION-term-definitions.md` 为准**。
