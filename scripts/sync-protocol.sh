#!/usr/bin/env bash
# The app and server share one contract. The server's copy is the source of truth.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
{
  echo "// GENERATED from server/src/protocol.ts by scripts/sync-protocol.sh. Edit that file, not this one."
  echo
  cat "$root/server/src/protocol.ts"
} > "$root/mobile/lib/protocol.ts"
echo "synced mobile/lib/protocol.ts"
