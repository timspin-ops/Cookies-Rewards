#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22 or newer is required. Install Node.js, then run this script again." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if (( NODE_MAJOR < 22 )); then
  echo "Node.js 22 or newer is required; found $(node --version)." >&2
  exit 1
fi

if ! node -e "require('node:sqlite')" >/dev/null 2>&1; then
  echo "This Node.js installation does not include node:sqlite. Install Node.js 22 or newer." >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required to check that the local app has started." >&2
  exit 1
fi

PORT="${PORT:-3456}"
APP_URL="http://127.0.0.1:${PORT}"

if curl --fail --silent --max-time 1 "$APP_URL" >/dev/null 2>&1; then
  echo "Cookies Reward Center is already running at ${APP_URL}"
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$APP_URL" >/dev/null 2>&1 &
  else
    echo "Open ${APP_URL} in your browser."
  fi
  exit 0
fi

node server.js &
SERVER_PID=$!
stop_server() {
  kill "$SERVER_PID" 2>/dev/null || true
}
trap stop_server EXIT INT TERM

for attempt in $(seq 1 60); do
  if curl --fail --silent --max-time 1 "$APP_URL" >/dev/null 2>&1; then
    echo "Cookies Reward Center is running at ${APP_URL}"
    if command -v xdg-open >/dev/null 2>&1; then
      xdg-open "$APP_URL" >/dev/null 2>&1 &
    else
      echo "Open ${APP_URL} in your browser."
    fi
    wait "$SERVER_PID"
    exit 0
  fi

  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    wait "$SERVER_PID" || true
    echo "Cookies Reward Center stopped before it was ready. Check Node.js and the terminal error above." >&2
    exit 1
  fi
  sleep 0.5
done

echo "Cookies Reward Center did not start within 30 seconds." >&2
exit 1
