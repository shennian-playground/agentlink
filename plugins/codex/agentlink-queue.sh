#!/usr/bin/env bash
# agentlink -> Codex 插件桥(插件支线).
# 长轮询 /plugin/next 取发给本名字的消息, 用 `codex queue --thread <id>` 投进运行中的 Codex 会话。
# 不写 Codex 的 session 文件(Codex 自己是唯一写者)。
#
# 用法:
#   AGENTLINK_NAME=codex-dev CODEX_THREAD=<线程 UUID 或精确名字> plugins/codex/agentlink-queue.sh
# Env:
#   AGENTLINK_URL    默认 http://127.0.0.1:7777
#   AGENTLINK_NAME   你的名字(控制台已登记/绑定) [必填]
#   CODEX_THREAD     Codex 会话 id [必填]
#   AGENTLINK_WAIT   每轮长轮询秒数, 默认 30
set -euo pipefail

RELAY="${AGENTLINK_URL:-http://127.0.0.1:7777}"; RELAY="${RELAY%/}"
NAME="${AGENTLINK_NAME:-}"
THREAD="${CODEX_THREAD:-}"
WAIT="${AGENTLINK_WAIT:-30}"

if [[ -z "$NAME" || -z "$THREAD" ]]; then
  echo "[agentlink-codex] AGENTLINK_NAME and CODEX_THREAD are required" >&2
  exit 2
fi
command -v codex >/dev/null 2>&1 || { echo "[agentlink-codex] codex CLI not found on PATH" >&2; exit 2; }
command -v jq   >/dev/null 2>&1 || { echo "[agentlink-codex] jq not found on PATH" >&2; exit 2; }

echo "[agentlink-codex] $NAME: /plugin/next -> codex queue --thread $THREAD" >&2

while true; do
  payload="$(curl -sS --max-time $((WAIT + 20)) \
    -X POST "$RELAY/plugin/next" \
    -H 'content-type: application/json' \
    -d "{\"name\":\"$NAME\",\"wait\":$WAIT,\"limit\":5}" || true)"
  [[ -z "$payload" ]] && continue
  cont="$(echo "$payload" | jq -r '.continue // false' 2>/dev/null || echo false)"
  [[ "$cont" != "true" ]] && continue

  # 一条消息一条一 queue; 文本格式与 Pi 插件一致。
  echo "$payload" | jq -r '.messages[] | "[来自 \(.from // "?")] \(.body // "")"' 2>/dev/null | while IFS= read -r msg; do
    [[ -z "$msg" ]] && continue
    codex queue --thread "$THREAD" --message "$msg" >&2 || echo "[agentlink-codex] codex queue failed; retry next poll" >&2
  done
done
