# 部署方式一览

relay 零运行时依赖（只要 node >= 20），所以部署只有"怎么让它常驻"的选择。
四种方式任选一种，**不要同时用两种**（会抢同一端口/数据目录）。

| 方式 | 适合 | 入口 |
|---|---|---|
| systemd 用户单元（推荐，PC/服务器） | 开机自启、崩了自动重启、`journalctl` 看日志 | `scripts/agentlink-setup.sh` |
| setsid 起停脚本 | 容器内、Android/Termux、临时机器、没有 systemd | `scripts/agentlink-run.sh` |
| docker / compose | 隔离环境、一次起"中转 + 多节点" | `Dockerfile` / `docker-compose.yml` |
| 裸命令（前台） | 调试 | `node src/index.js serve --log` |

目录约定（脚本都按这个）：

| 用途 | 路径 |
|---|---|
| 代码 | 仓库目录（示例 `/home/a1/agentlink`） |
| 运行时数据 | `~/.local/share/agentlink/`（`names.json`/`admin.json`/`pending.json`/`transcript.jsonl`） |
| Go 中转状态 | `~/.local/share/agentlink/go/relay-state.json` |
| 密钥 | `~/.config/agentlink/env`（600） |
| Go 二进制 | `~/.local/bin/agentlink-go-relay` |
| 日志（脚本模式） | `~/.local/state/agentlink/{relay,go}.log` |

---

## 1. systemd 用户单元

```bash
./scripts/agentlink-setup.sh            # relay + 跨机桥 + Go 中转
./scripts/agentlink-setup.sh --no-go    # 只本机 relay（不装 go 也行）
./scripts/agentlink-setup.sh --uninstall
```

做的事：建数据目录 → 首次生成密钥（已存在则复用）→ 构建 Go 中转 → 写两个用户单元 →
`loginctl enable-linger`（需要 sudo，失败只警告）→ `enable --now` → 健康检查。

生成的两个单元：

```
agentlink-go.service     0.0.0.0:$AGENTLINK_GO_PORT（默认 17778）  跨机中转
agentlink-relay.service  127.0.0.1:$AGENTLINK_PORT（默认 7777）    本机 relay + 桥
```

常用：

```bash
systemctl --user status agentlink-relay agentlink-go
systemctl --user restart agentlink-relay
journalctl --user -u agentlink-relay -f
```

可调环境变量（跑脚本时）：`AGENTLINK_DATA`、`AGENTLINK_PORT`、`AGENTLINK_GO_PORT`、`AGENTLINK_NODE`。

> 有 `Requires=agentlink-go.service`，所以 `--no-go` 生成的版本不会去依赖不存在的单元。

## 2. setsid 起停脚本（无 systemd）

```bash
./scripts/agentlink-run.sh start          # relay（可选一并起 Go 中转）
./scripts/agentlink-run.sh status
./scripts/agentlink-run.sh logs 100
./scripts/agentlink-run.sh restart
./scripts/agentlink-run.sh stop
```

管理跨机中转时给二进制路径：

```bash
AGENTLINK_GO_RELAY=$HOME/.local/bin/agentlink-go-relay \
AGENTLINK_REMOTE_URL=http://127.0.0.1:17778 \
AGENTLINK_NODE=pc \
AGENTLINK_AGENTS='[{"name":"pi-a","driver":"pi"}]' \
./scripts/agentlink-run.sh start
```

- PID 记在 `~/.local/state/agentlink/{relay,go}.pid`；停止只 kill 记录的 PID，**不用 `pkill -f`**（避免误杀当前 shell）。
- 用的是 `setsid nohup ... < /dev/null &`，终端关掉/SSH 断开不影响。
- Android/Termux 用法见 `docs/DEPLOY-android-apk.md`（node 路径要换成 APK/容器自带的）。

## 3. Docker / compose

单机：

```bash
docker build -t agentlink .
docker run -d --name agentlink -p 7777:7777 \
  -v agentlink-data:/data \
  -e AGENTLINK_ADMIN_TOKEN=$(openssl rand -hex 16) \
  agentlink
curl -s localhost:7777/health
```

跨机（一个中转 + 两个节点，示意拓扑）：

```bash
AGENTLINK_CLUSTER_SECRET=$(openssl rand -hex 16) docker compose up -d
curl -s localhost:17778/api/names        # 中转目录
curl -s localhost:7777/health            # 节点 A
curl -s localhost:7778/health            # 节点 B
```

- 镜像内 `AGENTLINK_DATA=/data`（挂卷），`AGENTLINK_HOST=0.0.0.0`（容器必须）。
- 健康检查用 node 自带 fetch（alpine 镜像没有 curl）。
- `.dockerignore` 排除了 `data/`、`panel/`、`archive/`、`experiments/` 等，镜像里只有 relay + 插件。
- 容器里的 relay 只做"排队 + 目录"；**注入仍然发生在各 agent 自己的进程里**，所以容器部署后还要在
  每个 agent 进程侧装插件（`plugins/`）并指向容器暴露的 7777。

## 4. CI

`.github/workflows/ci.yml`（真跑）：

| job | 做什么 |
|---|---|
| `node-tests` | node 20/22 × `npm test`（174 用例）+ 断言"主线无运行时依赖" |
| `go-tests` | `go vet` + `go build` + `go test ./...` |
| `panel-build` | `npm ci && npm run build`，确认 `panel/dist` 能从源码重建（dist 不进 git） |

`.github/workflows/docker.yml`（模板，按 tag/手动触发）：构建两个镜像 + 起容器打 `/health` 冒烟。

> CI 里不跑真机链路；跨机测试在 `npm test` 内用临时端口 + 临时目录完成。
> 老的五家 CLI 假供应商 workflow（`fake-drive.yml`）已删：它要 `npm ci`，而主线已零依赖。

---

## 5. 资源占用（实测，node 26 / linux x64）

| 形态 | 磁盘 | 常驻内存 | 说明 |
|---|---|---|---|
| systemd 双进程（relay + Go 中转） | 代码 1.4M + Go 二进制 9M + 数据 ~150K ≈ **10.5 MB** | **~87 MB**（node 73M + go 14M） | 跨机拓扑 |
| setsid 单机（仅 node relay） | **1.4 MB** + 数据 | **~64 MB** | 单机拓扑 |
| 空 node 进程基线 | — | **~44 MB** | 跑不跑 agentlink 都要付的钱 |

拆开看：relay 逻辑本身只比空 node 多 **~20 MB**；Go 中转另算 **7～14 MB**；数据目录（名字/绑定/历史/队列）
总共 **~150 KB**。所以部署成本几乎全在 node 运行时，不在 agentlink 代码。

> `systemd` 的 `MemoryCurrent` 略低于 RSS（67M vs 73M），做容量评估以 RSS 为准更保守。

## 6. 部署后检查清单

```bash
curl -s localhost:7777/health                 # {"ok":true}
curl -s localhost:7777/api/names              # 名字目录
node src/index.js names                       # 同上（CLI）
node src/index.js add-name pi-a --agent pi    # 登记
node src/index.js bind pi-a --session <id>    # 绑会话
node src/index.js send --from pi-a --to pi-a --body ping   # 自测
curl -s 'localhost:7777/api/all?limit=5'      # 应有刚才那条
```

注入要等目标 agent 空闲；没看到注入先看 `docs/README.md` 里的排错与 skill
`.agents/skills/deploy-agentlink/SKILL.md`。
