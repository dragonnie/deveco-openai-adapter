#!/usr/bin/env bash
# ============================================================================
# DevEco OpenAI Adapter — Startup Script (Template)
# ============================================================================
# Usage:
#   ./start.sh foreground   # Run in foreground (Ctrl+C to stop)
#   ./start.sh start         # Start as background daemon
#   ./start.sh stop          # Stop the daemon
#   ./start.sh restart       # Restart the daemon
#   ./start.sh status        # Show running state
#
# Configuration:
#   All settings are loaded from .env in the project root.
#   Copy .env.example to .env and fill in your values before first run:
#
#     cp .env.example .env
#     nano .env
#
#   See CONFIGURATION_GUIDE.md for full reference.
# ============================================================================
set -eu

cd "$(dirname "$0")"

# --- Configuration -----------------------------------------------------------
PID_FILE=".adapter.pid"
ENV_FILE=".env"
LOG_FILE="${ADAPTER_LOG_FILE:-$PWD/adapter.log}"
OUT_FILE="$PWD/adapter.out"
PORT="${ADAPTER_PORT:-32168}"

# Load .env if it exists
if [[ -f "$ENV_FILE" ]]; then
  set -a
  source "$ENV_FILE"
  set +a
fi

# Validate required config
if [[ -z "${DEVECO_SERVER_PASSWORD:-}" ]]; then
  echo "WARNING: DEVECO_SERVER_PASSWORD is not set." >&2
  echo "  Copy .env.example to .env and configure your DevEco credentials." >&2
  echo "  See CONFIGURATION_GUIDE.md for details." >&2
fi

# --- Helpers ------------------------------------------------------------------
listener_pid() {
  lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN -t 2>/dev/null | head -1
}

is_running() {
  local pid
  pid="$(listener_pid)"
  if [[ -n "$pid" ]]; then
    echo "$pid" > "$PID_FILE"
    return 0
  fi
  [[ -f "$PID_FILE" ]] || return 1
  pid="$(cat "$PID_FILE" 2>/dev/null)"
  [[ -n "$pid" ]] || return 1
  kill -0 "$pid" 2>/dev/null
}

# --- Commands -----------------------------------------------------------------
start_adapter() {
  if is_running; then
    echo "already running pid $(cat "$PID_FILE")"
    return 0
  fi
  rm -f "$PID_FILE"
  export ADAPTER_LOG_FILE="${LOG_FILE}"
  nohup node server.js >> "$OUT_FILE" 2>&1 &
  echo $! > "$PID_FILE"
  sleep 0.8
  if is_running; then
    echo "started pid $(cat "$PID_FILE") log=${LOG_FILE}"
  else
    echo "failed to start; see ${OUT_FILE}" >&2
    return 1
  fi
}

stop_adapter() {
  local pid
  pid="$(listener_pid)"
  [[ -n "$pid" ]] || pid="$(cat "$PID_FILE" 2>/dev/null)"
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null
    for _ in {1..20}; do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.1
    done
    kill -9 "$pid" 2>/dev/null
    rm -f "$PID_FILE"
    echo "stopped pid ${pid}"
  else
    echo "not running"
  fi
}

foreground_adapter() {
  export ADAPTER_LOG_FILE="${LOG_FILE}"
  exec node server.js
}

show_status() {
  if is_running; then
    echo "running pid $(cat "$PID_FILE")"
    curl -s -m 3 "http://127.0.0.1:${PORT}/health" || true
    echo
  else
    echo "not running"
    exit 1
  fi
}

# --- Entry point --------------------------------------------------------------
case "${1:-foreground}" in
  daemon|start)
    start_adapter
    ;;
  stop)
    stop_adapter
    ;;
  restart)
    stop_adapter
    start_adapter
    ;;
  status)
    show_status
    ;;
  foreground|fg|run)
    foreground_adapter
    ;;
  *)
    echo "usage: $0 [foreground|start|stop|restart|status]" >&2
    exit 2
    ;;
esac
