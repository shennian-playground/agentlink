# DECISION: 跨机中转(Go 单二进制)第一版

**日期**: 2026-12-17
**状态**: 生效(跨机从"冻结"升级为"第一版可跑", 但仍非主链——主链仍是单机闭环)

## 一句话

跨机用 **Go 单二进制中转服务器**(`go/relay/`), node daemon 零改动(只加一个
`AGENTLINK_CLUSTER_SECRET`)就能连。双节点端到端已跑通, 全量 219/219。

## 背景: 为什么现在动跨机

单机闭环(relay + daemon + 五驱动 + 面板)已稳(215 基线)。用户定: **加速迈进新时代,
直接 Go 起中转服务器**, 模拟多节点。跨机从 `src/remote/` 冻结区(纯研究)升级为**可跑的第一版**。

## 核心设计

### 信令(节点怎么发现彼此、怎么连)

```
节点A(daemon) ──HTTP──▶ Go中转 ──HTTP──▶ 节点B(daemon)
  register(pi-a)        名字目录+在线+路由     register(pi-b)
  send→pi-b             B在线?→转发          hook/next 长轮询收到
```

- **没有节点间直连**: A/B 永远只连 Go 中转, 消息由中转转发(中心中转, 用户已定方向)
- 信令 = 注册 + 在线目录 + 在线判定 + 路由, 全在 Go 一个进程
- 在线判定 = 注册 && (hooking || lastSeen<TTL 120s); **挂 /hook/next 即在线**(与单机 I17 一致)
- 发现 = 注册进目录, 发送方查 `/api/names` 或直接 send(离线得到明确 404)

### 鉴权(方案 A: 集群共享密钥)

跨机不能用"名字即凭证"(别人能猜到名字、能连上中转)。**加一层接入密钥**:

- 一个集群 secret(`AGENTLINK_CLUSTER_SECRET`), 所有节点共享
- 所有写请求带 `X-Agentlink-Secret` header, 中转 constant-time 校验
- 谁有 secret 谁能加入; 节点之间**不互相鉴权**(都只信中转, 中转是信任锚)
- **不设 secret = 不鉴权**(单机兼容, 向后)

### 投递: 同步在线(与单机 I17 一致)

- 对方在线才投, 离线当场 404 `"recipient X is not online (node unreachable); message not delivered"`
- **不存不信**: Go 中转纯投递, **无历史窗**(与单机 relay 的 transcript 窗语义不同——
  跨机不保留历史, 这是有意的分工, 不是缺功能)
- 忙 ≠ 离线: 忙(turn 在飞但 hooking/heartbeat 活)照收, 排进会话自己队列

## 为什么 Go(不是 Node)

用户明确定: "直接 go 起中转服务器"。跨机中转是高并发网络热路径(多机器长轮询常驻),
Go 的并发/单二进制部署/零 GC 停顿在此有真实收益; 而 agent 侧仍是 Node(daemon/drivers/MCP 不动)。

## 为什么单二进制(不是服务)

用户明确定: "单二进制"。`go build` 出单文件, 部署 = 拷一个文件到一台常开机器, 零依赖、
零运行时(不需要 node), 运维最简。

## 双节点怎么模拟(测试)

`test/go-relay.test.js`: 起 Go 中转(临时端口, secret) + **两个 daemon 子进程**(mock-sdk)
各连它, 模拟两台机器上的 agent。断言用**各 daemon 自己的 mock-sdk 日志**(不依赖历史窗,
因跨机不存历史)。零真 token, 零 Docker(mkdtemp)。

## 边界(不做, 与单机决策一致)

- 离线队列: 不做(同步在线, 与 I17 一致)
- 节点间 P2P 直连: 不做(中心中转, 用户已定)
- 自动发现: 不做(手动配 AGENTLINK_URL 指向中转)
- 公网 TLS: 不在此版(内网/可信网络; 公网要套 TLS, 见 README 安全节)

## 与单机的关系

单机 relay(node `store.js`)仍是**主链**(观测面板、MCP、五驱动全在 node)。
Go 中转是**跨机投递层**, 只做信令+路由, 不碰 agent 会话、不碰面板。
将来可把面板观测接到 Go 中转(加 `/api/events`), 此版不做。

## 决策记录

1. 跨机第一版 = Go 单二进制中转, 方案 A 集群密钥, 同步在线投递
2. node daemon 只加 `AGENTLINK_CLUSTER_SECRET`, 协议零改动(drop-in)
3. 测试用双 daemon(mock-sdk)模拟双节点, 断言走 mock-sdk 日志
4. 主链仍是单机闭环; 跨机版是并行可跑的新增, 不改主链
