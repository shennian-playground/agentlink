#!/usr/bin/env bash
# agentlink-run.sh — 不用 systemd 的起停脚本(setsid nohup 后台常驻)。
# 适合: 容器内、Android/Termux、CI、临时机器、不想写 systemd 的场景。
#
# 用法:
#   ./scripts/agentlink-run.sh start [--log]
#   ./scripts/agentlink-run.sh stop
#   ./scripts/agentlink-run.sh restart
#   ./scripts/agentlink-run.sh status
#   ./scripts/agentlink-run.sh logs
#
# 环境变量(都可选):
#   AGENTLINK_DATA        数据目录        (默认 ~/.local/share/agentlink)
#   AGENTLINK_PORT        relay 端口      (默认 7777)
#   AGENTLINK_HOST        监听地址        (默认 127.0.0.1)
#   AGENTLINK_ADMIN_TOKEN 固定 admin 凭证 (默认读 $AGENTLINK_DATA/admin.json)
#   AGENTLINK_NODE        本节点 id       (配了 REMOTE_URL 才有意义)
#   AGENTLINK_REMOTE_URL  Go 中转地址     (给了才启跨机桥)
#   AGENTLINK_CLUSTER_SECRET 集群密钥     (跨机必须与中转一致)
#   AGENTLINK_AGENTS      启动登记的名字  (JSON 数组, 跨机只注册这些)
#   AGENTLINK_GO_RELAY    Go 中转二进制   (给了就一并管起来)
#   AGENTLINK_GO_PORT     Go 中转端口     (默认 17778)
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="${AGENTLINK_DATA:-$HOME/.local/share/agentlink}"
STATE="${AGENTLINK_STATE_DIR:-$HOME/.local/state/agentlink}"
PORT="${AGENTLINK_PORT:-7777}"
HOST="${AGENTLINK_HOST:-127.0.0.1}"
GO_PORT="${AGENTLINK_GO_PORT:-17778}"
GO_BIN="${AGENTLINK_GO_RELAY:-}"
NODE_BIN="$(command -v node || true)"

mkdir -p "$DATA" "$STATE"
PID_RELAY="$STATE/relay.pid"
PID_GO="$STATE/go.pid"
LOG_RELAY="$STATE/relay.log"
LOG_GO="$STATE/go.log"

say() { printf '\033[36m[agentlink]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[agentlink] %s\033[0m\n' "$*" >&2; exit 1; }

alive() { [[ -f "$1" ]] && kill -0 "$(cat "$1")" 2>/dev/null; }

start_go() {
  [[ -z "$GO_BIN" ]] && return 0
  [[ -x "$GO_BIN" ]] || die "Go 中转二进制不可执行: $GO_BIN"
  if alive "$PID_GO"; then say "go 已在跑 (pid $(cat "$PID_GO"))"; return 0; fi
  say "启动 Go 中转 :$GO_PORT → $LOG_GO"
  AGENTLINK_HOST=0.0.0.0 AGENTLINK_PORT="$GO_PORT" AGENTLINK_DATA_DIR="$DATA/go" \
    setsid nohup "$GO_BIN" > "$LOG_GO" 2>&1 < /dev/null &
  echo $! > "$PID_GO"
  sleep 0.6
}

start_relay() {
  [[ -n "$NODE_BIN" ]] || die "找不到 node(需要 >= 20)"
  if alive "$PID_RELAY"; then say "relay 已在跑 (pid $(cat "$PID_RELAY"))"; return 0; fi
  say "启动 relay :$PORT → $LOG_RELAY"
  ( cd "$REPO" || exit 1
    AGENTLINK_DATA="$DATA" AGENTLINK_HOST="$HOST" AGENTLINK_PORT="$PORT" \
      setsid nohup "$NODE_BIN" src/index.js serve --log >> "$LOG_RELAY" 2>&1 < /dev/null &
    echo $! > "$PID_RELAY"
  )
  sleep 1
}

stop_one() {
  local pidfile="$1" name="$2"
  if ! alive "$pidfile"; then rm -f "$pidfile"; say "$name 未在跑"; return 0; fi
  local pid; pid="$(cat "$pidfile")"
  say "停止 $name (pid $pid)"
  # 只杀自己记录的 PID(不用 pkill -f, 避免误杀当前 shell)
  kill "$pid" 2>/dev/null
  for _ in $(seq 1 20); do alive "$pidfile" || { rm -f "$pidfile"; return 0; }; sleep 0.1; done
  kill -9 "$pid" 2>/dev/null
  rm -f "$pidfile"
}

case "${1:-start}" in
  start)
    start_go
    start_relay
    echo
    curl -sf -m 2 "http://127.0.0.1:$PORT/health" >/dev/null && say "relay ok" || say "❗ relay 没响应, 看 $LOG_RELAY"
    if [[ -n "$GO_BIN" ]]; then
      curl -sf -m 2 "http://127.0.0.1:$GO_PORT/health" >/dev/null && say "go ok" || say "❗ go 没响应, 看 $LOG_GO"
    fi
    ;;
  stop)
    stop_one "$PID_RELAY" relay
    stop_one "$PID_GO" "go relay"
    ;;
  restart)
    "$0" stop
    sleep 0.5
    "$0" start
    ;;
  status)
    if alive "$PID_RELAY"; then say "relay  running (pid $(cat "$PID_RELAY")) :$PORT"; else say "relay  stopped"; fi
    if [[ -n "$GO_BIN" ]]; then
      if alive "$PID_GO"; then say "go     running (pid $(cat "$PID_GO")) :$GO_PORT"; else say "go     stopped"; fi
    fi
    curl -sf -m 2 "http://127.0.0.1:$PORT/health" && echo || echo "  (health 不响应)"
    ;;
  logs)
    tail -n "${2:-50}" "$LOG_RELAY" 2>/dev/null
    [[ -n "$GO_BIN" ]] && { echo '--- go ---'; tail -n "${2:-20}" "$LOG_GO" 2>/dev/null; }
    ;;
  *)
    echo "用法: $0 {start [--log]|stop|restart|status|logs [n]}" >&2
    exit 1
    ;;
esac
