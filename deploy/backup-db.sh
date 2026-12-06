#!/usr/bin/env bash
# DeepRead Database Backup (Admin + Guest)
# Run as: ubuntu user (NOT root)
# Usage: bash deploy/backup-db.sh
#
# This is a thin wrapper around backend/scripts/backup.js so there is a single
# backup implementation. Paths come from the environment with production
# defaults, which also makes the script usable in isolated test directories.
#
# Environment overrides:
#   DEEPREAD_APP_DIR      default /opt/deepread/app
#   DEEPREAD_DATA_DIR     default /data/deepread
#   DATABASE_PATH         default ${DEEPREAD_DATA_DIR}/app.db
#   GUEST_DATABASE_PATH   default ${DEEPREAD_DATA_DIR}/guest.db
#   BACKUP_DIR            default ${DEEPREAD_DATA_DIR}/backups
#   BACKUP_RETENTION      default 30 (0 disables pruning)
set -euo pipefail

if [ "$(id -u)" -eq 0 ]; then
  echo "[ERROR] Do NOT run as root. Run as ubuntu user."
  exit 1
fi

# Fail closed: no group/world-readable backups.
umask 077

APP_DIR="${DEEPREAD_APP_DIR:-/opt/deepread/app}"
DATA_DIR="${DEEPREAD_DATA_DIR:-/data/deepread}"
export DATABASE_PATH="${DATABASE_PATH:-${DATA_DIR}/app.db}"
export GUEST_DATABASE_PATH="${GUEST_DATABASE_PATH:-${DATA_DIR}/guest.db}"
export BACKUP_DIR="${BACKUP_DIR:-${DATA_DIR}/backups}"
export BACKUP_RETENTION="${BACKUP_RETENTION:-30}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

info()  { echo -e "${GREEN}[INFO]${NC}  $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC}  $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*"; exit 1; }
step()  { echo -e "\n${BLUE}==== $* ====${NC}"; }

echo "============================================================"
echo "  DeepRead Database Backup"
echo "============================================================"

[ -f "$APP_DIR/backend/scripts/backup.js" ] || error "Backup implementation not found: $APP_DIR/backend/scripts/backup.js"
[ -f "$DATABASE_PATH" ] || error "Admin database not found: $DATABASE_PATH"
[ -f "$GUEST_DATABASE_PATH" ] || error "Guest database not found: $GUEST_DATABASE_PATH"
[ "$DATABASE_PATH" != "$GUEST_DATABASE_PATH" ] || error "Admin and Guest database paths must be different"

step "Creating Admin and Guest backups (online, WAL-safe)"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR" 2>/dev/null || true

if ! node "$APP_DIR/backend/scripts/backup.js"; then
  error "Dual-database backup FAILED. See [backup] lines above."
fi

echo ""
echo "============================================================"
info "BACKUP COMPLETE (admin + guest)"
echo "============================================================"
ls -lh "$BACKUP_DIR"/admin-*.db "$BACKUP_DIR"/guest-*.db 2>/dev/null | tail -4 || true
