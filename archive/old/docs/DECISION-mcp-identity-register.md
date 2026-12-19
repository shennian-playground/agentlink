# 决策：MCP 身份 = 连接内 register（无 header）

> 状态：已定稿并实现（2026-12-16）
> 性质：**身份与鉴权**。决定 agent 在 MCP 上如何证明「我是我」。
> 关联：`src/server.js`（`mcpSessionNames`）、`src/mcp-protocol.js`、`DESIGN.md` I10

## 一句话

**MCP 连接自己声明身份：`initialize` 拿 session id → 在这条连接上 `register(name)` 绑定 → 之后所有调用自动是这个名字。配置里不写死任何 header。**

## 旧做法的问题

MCP 客户端的配置文件里要写：

```json
{ "url": "http://host:7777/mcp",
  "headers": { "authorization": "Bearer pi-a" } }
```

问题：

1. **名字写死在配置文件里** → 同一份配置不能给两个实例用；换名字要改文件。
2. **配置泄露 = 凭证泄露**。配置文件常进版本库、截图、日志。
3. **每家 MCP 客户端对 header 支持不一**（有的不支持自定义 header，有的只支持 env 展开）。
4. **「我是谁」被拆成两处**：配置文件里的名字（连接时用）+ 会话内部的身份（用时才知道），容易不一致。

## 新做法

```
① MCP 客户端 POST /mcp {method:"initialize"}
     → 响应头带 Mcp-Session-Id: sess_<uuid>   （后续请求都带这个头）

② 同一连接上 POST /mcp {method:"tools/call", params:{name:"register", arguments:{name:"pi-a"}}}
     → 服务端把 mcpSessionNames[sess_id] = "pi-a"

③ 同一连接上任何工具调用 → 身份自动 = "pi-a"，无需任何 header
```

- 配置里只有 URL：`{"url":"http://127.0.0.1:7777/mcp","exposure":"direct"}`
- 名字是**运行时**由会话自己起的，可以每次不同，可以按项目/角色命名
- 身份绑定在**连接**上，不是全局 token

### 防冒名

- 同一连接重复 `register` 同一名字 → 幂等（`resumed: true`）
- **新连接 claim 已被占用的名字 → 拒绝**（`name "X" is already taken`）。否则任何人都能冒名顶替一个在线 agent——这是第一版遗漏、被测试抓出来后补上的。
- 未绑定身份就调 `send_message` → JSON-RPC 错误（不是 HTTP 500）

### 旧 header 怎么办

保留为**兼容回退**：`x-agent-name` / `Bearer` 仍能识别身份，但仅在连接未 `register` 时生效。新配置一律不用 header。

## 顺带的架构收益

MCP 端点不再在传输层做鉴权拦截：

- `initialize` / `tools/list` 是协议握手，**必须在拿到身份之前就能完成**
- 身份在**工具调用层**校验（`send_message` 检查本连接是否已绑定名字）
- 读端点全公开（面板不用填 token），写端点要身份或 admin token

## 验证

```
initialize → Mcp-Session-Id: sess_xxx
register("fresh-a") on conn1 → ok
register("fresh-b") on conn2 → ok
conn1 send_message(to:"fresh-b") → 200
conn2 send_message(to:"fresh-a") → 200
全新连接 register("fresh-a") → error "already taken"
配置里零 header（~/.pi/agent/mcp.json 只有 url + exposure）
```

真实 relay + 两个 headless MCP 客户端双向跑通（2026-12-16），测试 220/220。
