# go/relay — 跨机中转(Go 单二进制, 零第三方依赖)

与单机插件主线**同一套语义**:名字目录 + 待送达队列 + `/plugin/next` 投递。
唯一区别是跨机地址带机器前缀:`addr = node/name`(节点内名字唯一, 同名可在不同机器共存)。
**没有在线/离线判定、没有心跳、没有 hook/next**;历史由各本机 relay 记录,
Go 中转只排队、不存历史,也不向面板推任何对话正文。

## 启动

```bash
AGENTLINK_CLUSTER_SECRET=your-secret \
AGENTLINK_HOST=0.0.0.0 AGENTLINK_PORT=7777 \
AGENTLINK_DATA_DIR=./go-data \
go run ./go/relay
```

| 环境变量 | 说明 |
|---|---|
| `AGENTLINK_CLUSTER_SECRET` | 集群共享密钥(`X-Agentlink-Secret` 传输鉴权);不设 = 不鉴权(仅本机调试) |
| `AGENTLINK_HOST` / `AGENTLINK_PORT` | 监听地址,默认 `0.0.0.0:7777` |
| `AGENTLINK_DATA_DIR` | 可选:目录 + 待送达队列落 `relay-state.json`(原子替换),重启不丢;不设则只在内存 |
| `AGENTLINK_ADMIN_TOKEN` | 登记 `role=admin` 时需要 `X-Agentlink-Admin` 等于该值 |

本机 relay 开启跨机桥:

```bash
AGENTLINK_REMOTE_URL=http://<中转机器>:7777 \
AGENTLINK_NODE=macA \
AGENTLINK_CLUSTER_SECRET=your-secret \
node src/index.js serve
```

`src/agentlink.js:attachRemoteBridge` 会为本机每个已登记名字做两件事:
- **出**:本机 `store.fanout` 遇非本地目标 `node/name` -> 经中转 `POST /api/send`, `from = node/本机名`, `to = node/name`;
- **入**:每个本地名挂起连接 `POST /plugin/next {name:"node/本机名", wait, limit}` -> 取到后 `store.addMessage`
  (`from` 保留远程完整地址,可直接回信;`to` 剥成纯本地名进本地待送达队列)。
- 退出时 `POST /api/unregister {from:"node/本机名"}` 撤销本机名字。

## 协议(均 JSON)

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | `{ok, uptime}` |
| POST | `/api/register` | `{node, name, description?, agent?, sessionId?, cwd?, status?, role?}`;重名 409;默认 role=agent |
| POST | `/api/unregister` | `{from:"callerNode/callerName", node?, name?}`;默认撤销自己;仅本人或 admin |
| GET | `/api/names` | `{nodes:[{node,name,addr,description,agent,sessionId,cwd,status,role}], names:[addr...], descriptions:{addr:...}}`;**无 online/lastSeen** |
| GET | `/api/lookup?name=addr` | `{name, registered}` |
| POST | `/api/send` | `{from:"node/name", to:"node/name"|[...], body, thread?}`;目标全部已登记才入队(任一未登记 404 零投递);不看在线 |
| POST/GET | `/plugin/next` | `{name:"node/name", wait?, limit?}` 挂起连接送达该地址的待送达消息(FIFO) |
| GET | `/api/events` | SSE: `snapshot` + `node_register` / `node_unregister` 目录变化(零对话信息) |
| GET | `/panel` | 跨机目录面板(纯目录 + 撤销,零对话信息) |
| POST | `/hook/next`、`/api/heartbeat` | 已移除 -> **410 Gone**(无在线/无 hook 订阅) |

消息字段:`id, from, to, thread, body, ts`;`from`/`to` 是跨机地址 `node/name`。
待送达队列是每个地址的 FIFO;`/plugin/next` 送达即移除,没送达就一直留着。
