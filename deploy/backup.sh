#!/usr/bin/env bash
# Compatibility wrapper. Kept so older runbooks keep working, but it delegates
# to the single backup implementation in backup-db.sh (no second code path,
# no hardcoded /data/app.db).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "${SCRIPT_DIR}/backup-db.sh" "$@"
