# 部署说明：Android 特调 APK（com.example.pi）里的 agentlink

> 状态：**只放文件，未部署**（没启动 relay、没加载扩展、没登记名字）。以下是给接手人看的现场与步骤。

## 1. 现场（2026-12-19 实测）

- 设备：Redmi `23049RAD8C`，Android 13，KernelSU 临时 root。
- 连接：`adb connect 192.168.31.124:5555`；`adb shell su` 即 uid=0。
- Pi APK：`com.example.pi`，数据目录 `/data/data/com.example.pi`（约 992MB，自带 musl 运行时与 node/python）。
  - APK 里跑的 pi/pi-web：`HOME=/data/user/0/com.example.pi/files/home`
  - 已有 Pi 会话（4 个，项目名「测试」，cwd `/data/user/0/com.example.pi/files/home/pi-cwd/20261121`）：
    - `01a1f9e2-3bcb-719b-b84b-df1690dac155`「测试Android沙箱环境并查询手机功耗」
    - `01a1f9f1-e90c-723e-9039-5ae73bb6c88d`（无标题）
    - `01a24710-446b-7046-b635-b73640e8f3ea`「安卓沙箱musl环境C工具链搭建」
    - `01a24955-acb8-75be-9adc-8e3b04d27412`（无标题）
  - 模型 provider：`cpa` → `http://192.168.31.213:3000/v1`（agnes-3.0-flash / auto / sensenova-6.8-flash / sensenova-6.8-flash-lite）
- Debian 容器（Termux proot-distro）：
  `/data/user/0/com.termux/files/usr/var/lib/proot-distro/containers/debian/rootfs/`
  node 在 `<rootfs>/opt/node-v26.13.1-linux-arm64/bin/node`（另有 /usr/local/bin/dsh 等，dsh web 在 3080）。

## 2. 已经放进去的东西

| 放哪 | 内容 |
|---|---|
| `/data/data/com.example.pi/files/home/.pi/agent/extensions/agentlink.js` | Pi 扩展（= 仓库 `plugins/pi/agentlink.js`，属主 u0_a327） |
| `/data/data/com.example.pi/files/home/pi-cwd/20261121/agentlink/` | 整个项目（排除 `.git`、`node_modules`、`panel/node_modules`、`data/`，含本说明） |
| Debian `<rootfs>/root/agentlink/` | 同一份整个项目 |

`data/` 没放：那是本机真绑定，别带过去。第一次跑会在新 `data/` 里自动生成 `admin.json` 等。

## 3. 部署步骤（接手人做）

### A. 起 relay（纯 JS 零依赖，需 node >= 20）

- 容器内（必须经 proot 进容器再跑，容器里的 node 依赖容器自己的 ld-linux）：
  `cd /root/agentlink && /opt/node-v26.13.1-linux-arm64/bin/node src/index.js serve --log`
  （默认 `127.0.0.1:7777`；proot 与 App 共享网络命名空间，App 进程访问 `127.0.0.1:7777` 可达。）
- 或直接用 APK 自带运行时（Android shell 里可直接执行，实测 v26.13.1）：
  `/data/data/com.example.pi/files/runtime/bin/node src/index.js serve --log`
  （从 `files/home/pi-cwd/20261121/agentlink` 目录起；日志/数据落在该目录的 data/。）
- 或局域网另一台机器起 relay，之后给 Pi 进程设 `AGENTLINK_URL=http://<host>:7777`。
- 控制台/CLI 首次运行生成 `data/admin.json`（admin 凭证）；也可 `AGENTLINK_ADMIN_TOKEN` 固定。

### B. 控制台登记名字 + 绑会话

- 面板 `http://<host>:7777/ui/`（或 `node src/index.js add-name <名字> --session-file <path>` / `bind`）。
- 绑定用上述 sessionId 或 sessionFile（App 视角路径）：
  `/data/user/0/com.example.pi/files/home/.pi/agent/sessions/--data-user-0-com.example.pi-files-home-pi-cwd-20261121--/<文件名>.jsonl`
- 名字↔会话 1:1；同名改绑替换；一个会话不能绑两个名字。

### C. 让 Pi 加载扩展

- 扩展已放到 `$HOME/.pi/agent/extensions/agentlink.js`；重启 Pi/pi-web 或 `/reload` 生效。
- 认名：默认拿 `ctx.sessionManager.getSessionId()/getSessionFile()` 对 `GET /api/sessions` 绑定表自动认名；
  也可给进程设 `AGENTLINK_NAME=<名字>` 覆盖。
- 默认 `AGENTLINK_URL=http://127.0.0.1:7777`、`AGENTLINK_WAIT=30`。给 App 进程加环境变量需要其启动器支持（或让 relay 就在本机）。
- 行为：空闲才 `pi.sendMessage` 注入；`agent_start`→`agent_settled` 期间不取新件，忙时取回的先缓存在扩展内存到 settle 再注入。

### D. 验证

- 控制台能看到登记的名字；MCP 端点 `POST /mcp`（`list_names`/`send_message`）。
- 发一条消息 → 对应会话应出现注入文本 `[来自 <from> thread=<thread>]\n<body>`；会话正常续写（同一写者）。

## 4. 红线（别踩）

- **单写者**：别用旧 SDK 模式（`archive/old/`）去驱动 App 正在跑的会话；只许该会话所属进程内的扩展注入。
- 不要复制/并发打开 session jsonl。
- 注入 prompt 保持最小：`[来自 <from> thread=<thread>]\n<body>`，不加规则/提醒/id。
