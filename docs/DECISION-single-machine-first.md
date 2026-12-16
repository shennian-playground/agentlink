# 决策：主次 —— 单机内部闭环第一，跨网全部脱离

> 状态：已定稿并实现（2026-12-16，用户拍板）
> 性质：**范围与优先级**。决定什么事现在做、什么事以后再说。
> 关联：`DESIGN.md`「主次」节、`src/remote/README.md`

## 一句话

**主链 = 单机内部闭环。跨机器/跨网/旁路的东西全部冻结到 `src/remote/`，不维护、不研究、不当主线。**

## 出事过程

项目一路做下来，同时养着好几条链：

- relay + MCP + `/hook/next`（主机内）
- `relay-sync` + `MemoryMailbox`（本地信箱 ↔ 中央 relay，跨设备）
- `agentlink-cli`（单机多 agent **进程内**信箱，跟 daemon+MCP 重复）
- `dsh-daemon` + `dsh-wake-client`（第二套 daemon）
- 监工 watch 模式（跨进程拉远端 `/history`）
- Go 重写简报（跨机器联邦中枢 + agentd）
- `0.0.0.0` 监听、mDNS/发现一类的跨网设想

每一条都"有道理"，于是每一条都在消耗注意力：测试要从 `test/*.test.js` 里拆出来、文档要分叉说明、代码要在主链上留 import 和耦合点。用户直接点了：

> 别再研究跨机器了行不行，跨机器以后再维护。现在先研究内部啊，内部是第一要务，其他跨机器的全给我停下来。

**主次不分是这轮最大的浪费。**不是技术问题，是排期问题。

## 决策

### 主链（现在做、做扎实）

```
relay(store/server/mcp-protocol)
   ├─ /mcp         agent 侧：register + send_message
   ├─ /hook/next   daemon 侧：事件推送收信
   └─ /api/events  面板侧：SSE 观测
        │
agentlink-daemon  守一个会话：注册 → 挂 /hook/next → 收到就 driver.drive 注入
        │
drivers/          pi / claude / codex / dsh / opencode（各家官方 SDK）
        │
panel/            只读观测台（SSE + 快照）
```

判断标准：**这条链上每个环节都必须在本机跑通，且能在没有第二个机器的情况下演示完整闭环。**

### 冻结（现在不做）

代码保留在 `src/remote/`，文件头带 `FROZEN` 标记，测试在 `test/remote/`（不进主 glob）：

| 文件 | 原用途 |
|---|---|
| `relay-sync.js` + `memory-mailbox.js` | 本地信箱 ↔ 中央 relay 跨设备同步 |
| `agentlink-cli.js` + `agentlink.js` | 单机多 agent 进程内信箱 CLI |
| `dsh-daemon.js` + `dsh-wake-client.js` | dsh 第二套 daemon（`/wake` 范式） |

主链上被摘掉的耦合点：

1. **监工 watch 模式**：跨进程远程历史（`remoteHistorySource` + daemon `/history` 端口）→ 摘。self 模式（读自己的会话，纯读零留痕）保留。
2. **`/history` 只读端点**：daemon 侧的跨进程读历史口子 → 删。
3. **20s 定时心跳 touch**：跨机器在线探测的尾巴 → 删。在线判定回到「挂着 `/hook/next` 即在线，`drive` 后 `touch` 刷心跳」。
4. **`index.js` 的 `agentlink` 子命令**：与 daemon+MCP 重复 → 退场（提示已冻结）。
5. **`unread` / `inbox` CLI 子命令**：随 I17 未读集一起废除 → 退场（明确报错，不静默）。
6. **`watch.js`**：从查 inbox 改为挂 `/hook/next` 事件流。

### 以后怎么恢复

跨机器以后真要做时：**从 `src/remote/` 拿回来，当成一个新立项**。届时要重新决定的事：

- 「在线」的定义要不要跨机（对端机器的 agent 活着且连着 relay）
- 鉴权（名字即凭证在跨网下够不够）
- 要不要 Go（网络热路径是不是真需要）

在那之前——**不做、不研究、不写文档、不占主链注意力**。

## 为什么值得这么切

1. **主链能独立演示**。一个人、一台机器、两个 daemon，就能跑完整闭环并被面板看见。
2. **测试面收窄**。主套件只测主链，跨网用例进 `test/remote/` 不再每次跑。
3. **认知负担下降**。文档不必为每条链分叉说明，`DESIGN.md` 只描述一件真事。
4. **不损失能力**。跨网链代码一行没删，真要做时拿回来即可。

## 教训

同时开多条链时，每条都「有道理」——但**排期上的合理不叠加**。当用户说「第一要务是 X」时，正确的动作是**把非 X 的东西从主链上摘下来**，而不是「以后少做点」。
