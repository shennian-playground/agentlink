# DECISION: 单进程全管(relay + agent 收信任务合一)

**日期**: 2026-12-17
**状态**: 用户设计定稿 + 已实现
**作者**: 用户(设计); 本文件忠实记录

## 一句话

**单机一个进程全管**。不再分 relay + daemon 两个进程。

> 用户原文: "本地直接一个进程不就行了吗 全部管不就行了吗 你分两个何意味"

## 为什么分两个是错误设计

- relay(server/store): 名字目录 + 路由 + 历史 + 面板
- daemon: 替 agent 挂信收信注入
- 两者同机、共享同一份状态(名字/消息/历史), **分进程 = 多一个进程 + 一层 HTTP + 一份状态同步, 零收益**

## 单进程形态

```
一个进程(agentlink):
  ├─ HTTP relay: /api/names /api/send /api/all /api/events /mcp + 面板静态伺服
  ├─ 每 agent 一个「收信任务」: 注册名字 -> 订阅 store 消息事件 -> 收到就 driver.drive 注入
  ├─ 历史: 本进程 store 记(transcript 环)
  └─ 面板: 本进程伺服
```

**核心收益**: 收信任务与 relay **同进程**, 直接订阅 `store` 的 `message` 事件,
**零 HTTP、零轮询**(不是 client.next 长轮询, 是进程内事件订阅)。

## 实现

- `src/agentlink.js`: `startSingle({agents})` 起 store+server(relay) + 每 agent 跑 `runAgentSession`
- `runAgentSession`: `store.register(name)` -> `driver.create()` -> `store.on('message', 过滤 to===name)` -> `driver.drive`
- `index.js serve`: 设 `AGENTLINK_AGENTS`(JSON)时走单进程; 未设 = 纯 relay(兼容旧用法)
- agent 配置: `AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"},...]'` 或 `AGENTLINK_AGENT_<i>_NAME/DRIVER/CWD/MODEL`
- daemon 文件保留(独立进程模式仍可用, 测试兼容), serve 主推单进程
- **daemon 独立进程模式已彻底删除**(2026-12-17): src/agentlink-daemon.js 已删,
  其收信注入/代发回信/监工/touch 能力全部并入 runAgentSession。单进程是唯一形态。

## 跨机时

```
机器A: 一个进程(管本机所有agent+历史+面板) ──Go中转(纯投递)── 机器B: 一个进程
```

- Go 中转纯投递, 不存历史(见 DECISION-cross-machine-go-relay)
- 历史各本机进程记(用户: "go肯定纯投递啊 历史是本机 跑那个记")
- 收信任务角色固定(挂信收信注入), 不因单机/跨机变
- **单进程桥接**(src/agentlink.js attachRemoteBridge): 本机 store <-> Go 中转。
  出: 本地发信给非本地名字 -> 经中转 send(nodeId/name); 入: 挂中转 hook ->
  收到远程信 -> store.addMessage(注入本地收信任务)。历史本机记, 中转纯投递。
  server /api/send 与 MCP send 已支持 await fanout(桥接异步投递)。

## 验证

- 单进程测试(test/single-process.test.js): 两 mock agent(pi) 同进程注册,
  外部发信 pi-b->pi-a -> 收信任务注入(mock 日志), 历史本进程记(/api/all),
  离线 404, 重名 409 — 5/5
- 全量 225/225(原 220 + 单进程 5)
