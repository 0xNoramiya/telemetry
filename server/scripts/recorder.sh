#!/usr/bin/env bash
# Start, stop or check the sentinel recorder as a detached process.
#   scripts/recorder.sh start|stop|status
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data

pids() { pgrep -f "src/recorder/cli\.ts" || true; }

case "${1:-status}" in
  start)
    if [ -n "$(pids)" ]; then echo "already running"; exit 0; fi
    setsid nohup node --import tsx src/recorder/cli.ts >> data/recorder.log 2>&1 &
    sleep 1
    [ -n "$(pids)" ] && echo "started" ;;
  stop)
    pids | xargs -r kill
    echo "stopped" ;;
  status)
    if [ -n "$(pids)" ]; then echo "running ($(pids | wc -l) process)"; else echo "stopped"; fi
    tail -n 5 data/recorder.log 2>/dev/null || true ;;
esac
