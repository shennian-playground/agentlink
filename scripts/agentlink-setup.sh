#!/usr/bin/env bash
# agentlink-setup.sh — 一次性部署：数据目录 + 密钥 + systemd 用户单元 + 开机自启。
# 用法:
#   ./scripts/agentlink-setup.sh              # PC 节点(relay + 跨机桥 + Go 中转)
#   ./scripts/agentlink-setup.sh --no-go      # 只本机 relay, 不起 Go 中转
#   ./scripts/agentlink-setup.sh --uninstall  # 停服务 + 删单元(数据保留)
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="${AGENTLINK_DATA:-$HOME/.local/share/agentlink}"
CONF="$HOME/.config/agentlink"
UNIT="$HOME/.config/systemd/user"
NODE_BIN="$(command -v node || true)"
NODE_PORT="${AGENTLINK_PORT:-7777}"
GO_PORT="${AGENTLINK_GO_PORT:-17778}"
NODE_ID="${AGENTLINK_NODE:-pc}"

say() { printf '\033[36m[agentlink]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[agentlink] %s\033[0m\n' "$*" >&2; exit 1; }

# ---------- uninstall ----------
if [[ "${1:-}" == "--uninstall" ]]; then
  say "停止并移除服务(数据保留在 $DATA)"
  systemctl --user disable --now agentlink-relay.service agentlink-go.service 2>/dev/null || true
  rm -f "$UNIT/agentlink-relay.service" "$UNIT/agentlink-go.service"
  systemctl --user daemon-reload || true
  say "已移除。删除数据: rm -rf $DATA $CONF"
  exit 0
fi

WANT_GO=1
[[ "${1:-}" == "--no-go" ]] && WANT_GO=0

[[ -n "$NODE_BIN" ]] || die "找不到 node(需要 >= 20)"
"$NODE_BIN" -e 'const v=+process.versions.node.split(".")[0]; if(v<20) { console.error("node >= 20 需要, 当前 " + process.versions.node); process.exit(1); }'
[[ -f "$REPO/src/index.js" ]] || die "不在仓库里: $REPO/src/index.js 不存在"

# ---------- 数据目录 ----------
say "数据目录: $DATA"
mkdir -p "$DATA" "$CONF" "$UNIT"
chmod 700 "$DATA" "$CONF"

# 密钥只生成一次, 不覆盖已有
ENV_FILE="$CONF/env"
if [[ ! -f "$ENV_FILE" ]]; then
  umask 077
  cat > "$ENV_FILE" <<EOF
# agentlink 运行时密钥(600)。改完重启服务生效。
AGENTLINK_CLUSTER_SECRET=$(head -c 32 /dev/urandom | base64 | tr -d '/+=' | head -c 40)
AGENTLINK_ADMIN_TOKEN=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 32)
EOF
  chmod 600 "$ENV_FILE"
  say "已生成密钥: $ENV_FILE"
else
  say "复用已有密钥: $ENV_FILE"
fi
# shellcheck disable=SC1090
source "$ENV_FILE"

# ---------- Go 中转 ----------
if [[ "$WANT_GO" == 1 ]]; then
  if ! command -v go >/dev/null 2>&1; then
    say "没装 go, 跳过 Go 中转(单机模式足够)"
    WANT_GO=0
  else
    say "构建 Go 中转 → $HOME/.local/bin/agentlink-go-relay"
    mkdir -p "$HOME/.local/bin"
    ( cd "$REPO/go" && go build -o "$HOME/.local/bin/agentlink-go-relay" ./relay )
  fi
fi

# ---------- systemd 用户单元 ----------
if [[ "$WANT_GO" == 1 ]]; then
  cat > "$UNIT/agentlink-go.service" <<EOF
[Unit]
Description=agentlink Go relay (cross-machine hub, addr = node/name)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=$ENV_FILE
Environment=AGENTLINK_HOST=0.0.0.0
Environment=AGENTLINK_PORT=$GO_PORT
Environment=AGENTLINK_DATA_DIR=$DATA/go
ExecStart=$HOME/.local/bin/agentlink-go-relay
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF
  mkdir -p "$DATA/go"
fi

cat > "$UNIT/agentlink-relay.service" <<EOF
[Unit]
Description=agentlink relay (plugin mode$( [[ "$WANT_GO" == 1 ]] && echo ' + cross-machine bridge' ))
After=network-online.target$( [[ "$WANT_GO" == 1 ]] && echo ' agentlink-go.service' )
Wants=network-online.target
$( [[ "$WANT_GO" == 1 ]] && echo 'Requires=agentlink-go.service' )

[Service]
Type=simple
EnvironmentFile=$ENV_FILE
Environment=AGENTLINK_DATA=$DATA
Environment=AGENTLINK_HOST=127.0.0.1
Environment=AGENTLINK_PORT=$NODE_PORT
$( [[ "$WANT_GO" == 1 ]] && printf 'Environment=AGENTLINK_NODE=%s\nEnvironment=AGENTLINK_REMOTE_URL=http://127.0.0.1:%s\n' "$NODE_ID" "$GO_PORT" )
WorkingDirectory=$REPO
ExecStart=$NODE_BIN src/index.js serve --log
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF

chmod 644 "$UNIT"/agentlink-*.service
systemctl --user daemon-reload

# linger: 没登录也常驻(需要 sudo, 不可用时退化为手动)
if ! loginctl show-user "$USER" 2>/dev/null | grep -q 'Linger=yes'; then
  say "开启 linger(未登录也常驻; 需要 sudo)"
  sudo loginctl enable-linger "$USER" 2>/dev/null || say "❗ linger 未开启, 注销后会停; 手动: sudo loginctl enable-linger $USER"
fi

systemctl --user enable --now agentlink-relay.service
[[ "$WANT_GO" == 1 ]] && systemctl --user enable --now agentlink-go.service
sleep 2

# ---------- 验证 ----------
say "健康检查"
ok=1
curl -sf -m 3 "http://127.0.0.1:$NODE_PORT/health" >/dev/null && echo "  relay  :$NODE_PORT  ok" || { echo "  relay  :$NODE_PORT  FAIL"; ok=0; }
if [[ "$WANT_GO" == 1 ]]; then
  curl -sf -m 3 "http://127.0.0.1:$GO_PORT/health" >/dev/null && echo "  go     :$GO_PORT  ok" || { echo "  go     :$GO_PORT  FAIL"; ok=0; }
fi

echo
say "数据: $DATA"
say "密钥: $ENV_FILE"
say "日志: journalctl --user -u agentlink-relay -f"
say "下一个: 登记名字 → $NODE_BIN src/index.js add-name <名字> --agent pi"
[[ "$ok" == 1 ]] || die "有服务没起来, 看 journalctl --user -u agentlink-relay"
say "完成 ✅"
