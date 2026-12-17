# DECISION: 术语与字段定义(前后端标准)

**日期**: 2026-12-17
**状态**: 用户要求「名词定义标准了没, 前端对应好定义了吗」——前后端字段/术语统一

## 核心概念(术语)

| 术语 | 定义 | 单机(自洽) | 跨机 |
|---|---|---|---|
| **node** | 节点 = 一台机器/一个实例, 服务器认领, 全局唯一 | `local`(退化, 无前缀) | `macA`/`macB`... |
| **name** | 名字 = agent 收件地址 = 凭证, **节点内唯一** | 纯名 `pi-a` | `pi-a`(节点内唯一) |
| **addr** | 完整地址 = `node/name`(多机显示/寻址) | `pi-a`(无节点前缀) | `macA/pi-a` |
| **online** | 在线 = 节点↔网关连接活 | 收信任务订阅 store | 挂 hook / Go↔node 心跳 |
| **agent** | 驱动类型: pi/claude/codex/dsh/opencode | 同 | 同 |

## 字段定义(前后端一一对应)

### 单机 store `listSessions` / `/api/sessions`

```json
{ "name":"pi-a", "agent":"pi", "sessionId":"s1", "cwd":"/tmp", "status":"",
  "description":"", "online":true, "registeredAt":..., "lastSeen":... }
```

### Go 中转 `nodeSummary`(node + addr + online) / `/api/names.nodes`

```json
{ "node":"macA", "name":"pi-a", "addr":"macA/pi-a", "description":"",
  "agent":"pi", "sessionId":"s1", "cwd":"/tmp", "status":"", "online":true }
```

### `/api/names`(Go 统一格式)

```json
{ "nodes":[{node,name,addr,description,agent,sessionId,cwd,status,online}],
  "names":["macA/pi-a", ...],
  "descriptions":{"macA/pi-a":"", ...} }
```

- `nodes`: 中心运维面板(多机目录, 带 node/addr/online)
- `names`/`descriptions`: 兼容 node relay 单机面板(聚合 addr)

## 前端对应

| 面板 | 数据源 | 字段 |
|---|---|---|
| **单机面板**(本机) | `/api/names` + `/api/sessions` | `name/agent/sessionId/cwd/status/online/description` |
| **中心运维面板**(Go) | `/api/names.nodes` + `/api/events` | `node/name/addr/online/agent/sessionId/cwd/status` |

**字段名前后端完全一致**(node/name/addr/online/agent/sessionId/cwd/status/description)。
单机面板读纯 `name`, 中心面板读 `addr`(node/name)——按单机/跨机语境, 同字段不同粒度。

## 关键约定

1. **online 定义唯一**: 单机 = activeSubscribers(收信任务订阅), 跨机 = 挂 hook / Go↔node 心跳。
   `listSessions` 与 `isOnline` 必须同源(不能用旧心跳 TTL)。
2. **name 节点内唯一**, addr 全局唯一(跨机用 addr 寻址, 单机用 name)。
3. **零对话信息**: 中心面板/`/api/names`/`/api/events` 不含消息正文/历史(对话各本机)。
4. **字段名固定**, 前端不加前缀改语义; 改字段要同步后端+前端+文档。
