#!/usr/bin/env bash
# agentlink -> Codex connection piece.
#
# ⚠️ DEPRECATED / FROZEN — do not extend this hook. The canonical way to drive an agent
# session is the SDK direct-drive / post-office daemon (src/agentlink-daemon.js): a PEER
# process that actively owns the session, not a plugin parasitic on the harness lifecycle.
# This file is a locked-down-environment fallback, reference only, NOT maintained.
# See docs/DECISION-hooks-to-sdk.md
#
# Codex has no lifecycle hook like Claude's Stop or Pi's agent_settled, but it
# exposes `codex queue --thread <UUID> --message <TEXT>`: deliver a message to a
# running session without touching the keyboard. This thin daemon long-polls the
# relay's /hook/next and forwards each delivered message into the Codex session.
#
# The relay stays generic. This is the Codex-specific translator: poll -> queue.
#
# Usage:
#   AGENTLINK_URL=http://<relay>:7777 \
#   AGENTLINK_NAME=pi-eng \
#   CODEX_THREAD=<session-uuid-or-name> \
#   hooks/codex-queue.sh
#
# Env:
#   AGENTLINK_URL     default http://127.0.0.1:7777
#   AGENTLINK_NAME    your name (address + credential)       [required]
#   CODEX_THREAD      Codex session UUID or exact name        [required]
#   AGENTLINK_WAIT    long-poll seconds per cycle (default 60)

set -euo pipefail

RELAY="${AGENTLINK_URL:-http://127.0.0.1:7777}"
RELAY="${RELAY%/}"
NAME="${AGENTLINK_NAME:-}"
THREAD="${CODEX_THREAD:-}"
WAIT="${AGENTLINK_WAIT:-60}"

if [[ -z "$NAME" || -z "$THREAD" ]]; then
  echo "[agentlink-codex] AGENTLINK_NAME and CODEX_THREAD are required" >&2
  exit 2
fi

command -v codex >/dev/null 2>&1 || { echo "[agentlink-codex] codex CLI not found on PATH" >&2; exit 2; }
command -v jq   >/dev/null 2>&1 || { echo "[agentlink-codex] jq not found on PATH" >&2; exit 2; }

echo "[agentlink-codex] polling $RELAY/hook/next -> codex queue --thread $THREAD" >&2

# Long-poll forever. /hook/next blocks up to WAIT seconds; on delivery it returns
# {continue:true,message} and consumes the message (read-to-empty reclaim).
while true; do
  payload="$(curl -sS --max-time $((WAIT + 20)) \
    -X POST "$RELAY/hook/next" \
    -H "authorization: Bearer $NAME" \
    -H 'content-type: application/json' \
    -d "{\"wait\":$WAIT,\"limit\":5}" || true)"

  # Empty body (network blip / timeout) -> just loop and poll again.
  [[ -z "$payload" ]] && continue

  cont="$(echo "$payload" | jq -r '.continue // false' 2>/dev/null || echo false)"
  if [[ "$cont" != "true" ]]; then
    continue  # nothing waiting; /hook/next already waited, loop immediately
  fi

  msg="$(echo "$payload" | jq -r '.message // empty' 2>/dev/null || true)"
  [[ -z "$msg" ]] && continue

  echo "[agentlink-codex] delivering to codex thread $THREAD: ${msg:0:80}" >&2
  # Queue into the running Codex session (application-layer delivery, no keystrokes).
  codex queue --thread "$THREAD" --message "$msg" >&2 || {
    echo "[agentlink-codex] codex queue failed; will re-poll" >&2
  }
done