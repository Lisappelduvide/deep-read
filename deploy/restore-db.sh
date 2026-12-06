#!/usr/bin/env bash
# DeepRead Database Restore (Admin or Guest)
# Run as: ubuntu user (NOT root)
# Usage: bash deploy/restore-db.sh [backup-file] [--target admin|guest] [--allow-legacy-schema]
#
# The database work (validation, safety snapshot, staged replacement, rollback)
# is implemented once in backend/scripts/restore.js. This script adds the
# service lifecycle: stop PM2, call the implementation, restart, health check.
#
# Environment overrides:
#   DEEPREAD_APP_DIR      default /opt/deepread/app
#   DEEPREAD_DATA_DIR     default /data/deepread
#   DATABASE_PATH         default ${DEEPREAD_DATA_DIR}/app.db
#   GUEST_DATABASE_PATH   default ${DEEPREAD_DATA_DIR}/guest.db
#   BACKUP_DIR            default ${DEEPREAD_DATA_DIR}/backups
#   PM2_NAME              default deepread
set -euo pipefail

if [ "$(id -u)" = "0" ]; then
  echo "[ERROR] Do NOT run as root. Run as ubuntu user."
  exit 1
fi

umask 077

APP_DIR="${DEEPREAD_APP_DIR:-/opt/deepread/app}"
DATA_DIR="${DEEPREAD_DATA_DIR:-/data/deepread}"
DB_PATH="${DATABASE_PATH:-${DATA_DIR}/app.db}"
GUEST_DB_PATH="${GUEST_DATABASE_PATH:-${DATA_DIR}/guest.db}"
BACKUP_DIR="${BACKUP_DIR:-${DATA_DIR}/backups}"
PM2_NAME="${PM2_NAME:-deepread}"
HEALTH_ENDPOINT="http://127.0.0.1:${PORT:-3000}/api/health"

TARGET="admin"
ALLOW_LEGACY_SCHEMA="${ALLOW_LEGACY_SCHEMA:-0}"
BACKUP_FILE=""
for arg in "$@"; do
  case "$arg" in
    --target) TARGET="__NEXT__" ;;
    --target=*) TARGET="${arg#--target=}" ;;
    --allow-legacy-schema) ALLOW_LEGACY_SCHEMA=1 ;;
    --*) echo "[ERROR] Unknown option: $arg"; exit 1 ;;
    *)
      if [ "$TARGET" = "__NEXT__" ]; then TARGET="$arg"; else BACKUP_FILE="$arg"; fi
      ;;
  esac
done
[ "$TARGET" = "__NEXT__" ] && { echo "[ERROR] --target requires admin or guest"; exit 1; }
if [ "$TARGET" != "admin" ] && [ "$TARGET" != "guest" ]; then
  echo "[ERROR] --target must be admin or guest"
  exit 1
fi

TARGET_DB="$DB_PATH"
BACKUP_PREFIX="admin"
if [ "$TARGET" = "guest" ]; then
  TARGET_DB="$GUEST_DB_PATH"
  BACKUP_PREFIX="guest"
fi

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
echo "  DeepRead Database Restore ($TARGET)"
echo "============================================================"

[ -f "$APP_DIR/backend/scripts/restore.js" ] || error "Restore implementation not found: $APP_DIR/backend/scripts/restore.js"
[ -f "$TARGET_DB" ] || warn "Target database does not exist yet: $TARGET_DB"

# ------------------------------------------------------------------
# Select and validate the backup before any service change
# ------------------------------------------------------------------
if [ -z "$BACKUP_FILE" ]; then
  step "Select backup to restore"
  if [ "$TARGET" = "guest" ]; then
    mapfile -t BACKUPS < <(ls -t "$BACKUP_DIR"/guest-*.db 2>/dev/null || true)
  else
    mapfile -t BACKUPS < <(ls -t "$BACKUP_DIR"/admin-*.db "$BACKUP_DIR"/app-*.db 2>/dev/null || true)
  fi
  [ ${#BACKUPS[@]} -eq 0 ] && error "No $TARGET backups found in $BACKUP_DIR"

  echo "Available backups:"
  for i in "${!BACKUPS[@]}"; do
    SIZE=$(du -h "${BACKUPS[i]}" | cut -f1)
    echo "  [$((i+1))] ${BACKUPS[i]} ($SIZE)"
  done
  read -rp "Enter number to restore: " IDX
  [[ "$IDX" =~ ^[0-9]+$ ]] && [ "$IDX" -ge 1 ] && [ "$IDX" -le ${#BACKUPS[@]} ] || error "Invalid selection"
  BACKUP_FILE="${BACKUPS[$((IDX-1))]}"
else
  [ -f "$BACKUP_FILE" ] || [ -f "${BACKUP_DIR}/${BACKUP_FILE}" ] || error "Backup file not found: $BACKUP_FILE"
  [ -f "$BACKUP_FILE" ] || BACKUP_FILE="${BACKUP_DIR}/${BACKUP_FILE}"
fi

warn "============================================================"
warn "  RESTORE WILL OVERWRITE CURRENT $TARGET DATABASE"
warn "  Source: $BACKUP_FILE"
warn "  Target: $TARGET_DB"
warn "  A safety snapshot is created before replacement."
warn "============================================================"
read -rp "Type 'yes' to confirm: " CONFIRM
[ "$CONFIRM" = "yes" ] || error "Restore cancelled"

# ------------------------------------------------------------------
# Stop the application before the implementation touches the file
# ------------------------------------------------------------------
step "1/4 Stopping application"
if pm2 describe "$PM2_NAME" >/dev/null 2>&1; then
  pm2 stop "$PM2_NAME"
  sleep 2
  info "Application stopped"
else
  warn "PM2 process '$PM2_NAME' not found; continuing (application assumed stopped)"
fi

RESTORE_LOG="$(mktemp)"
RESTORE_ARGS=("$BACKUP_FILE" --target "$TARGET" --database-path "$TARGET_DB" --backup-dir "$BACKUP_DIR" --force)
[ "$ALLOW_LEGACY_SCHEMA" = "1" ] && RESTORE_ARGS+=(--allow-legacy-schema)

step "2/4 Restoring database (validated, staged, rollback-protected)"
if ! node "$APP_DIR/backend/scripts/restore.js" "${RESTORE_ARGS[@]}" 2>&1 | tee "$RESTORE_LOG"; then
  warn "Restore failed. The implementation should have rolled back to the safety snapshot."
  pm2 start "$PM2_NAME" >/dev/null 2>&1 || true
  error "RESTORE FAILED. Review the [restore] output above. Application restart attempted."
fi

# ------------------------------------------------------------------
# Restart and health check; roll back on a failed health check
# ------------------------------------------------------------------
step "3/4 Starting application"
pm2 start "$PM2_NAME" >/dev/null 2>&1 || pm2 restart "$PM2_NAME" >/dev/null 2>&1 || true
sleep 3

step "4/4 Health check"
HEALTH_OK=0
for attempt in $(seq 1 10); do
  if curl -sf "$HEALTH_ENDPOINT" >/dev/null 2>&1; then
    HEALTH=$(curl -s "$HEALTH_ENDPOINT" || true)
    info "Health API: $HEALTH"
    HEALTH_OK=1
    break
  fi
  sleep 1
done

if [ "$HEALTH_OK" -ne 1 ]; then
  SAFETY=$(grep -o 'rollback snapshot: .*' "$RESTORE_LOG" | tail -1 | sed 's/.*rollback snapshot: //' || true)
  if [ -n "$SAFETY" ] && [ -f "$SAFETY" ]; then
    warn "Health check failed. Rolling back to safety snapshot: $SAFETY"
    pm2 stop "$PM2_NAME" >/dev/null 2>&1 || true
    sleep 2
    if node "$APP_DIR/backend/scripts/restore.js" "$SAFETY" --target "$TARGET" \
      --database-path "$TARGET_DB" --backup-dir "$BACKUP_DIR" --force; then
      pm2 start "$PM2_NAME" >/dev/null 2>&1 || true
      sleep 3
    else
      warn "Automatic rollback failed. Manual recovery required from: $SAFETY"
    fi
  fi
  error "Health check failed after restore. Check: pm2 logs $PM2_NAME"
fi

rm -f "$RESTORE_LOG"

# R7-1 coordination note: the Guest switch lives in the Admin DB, Guest data
# lives in the Guest DB. A single-database restore deliberately does not touch
# the other one, so the operator must review the pairing explicitly.
warn "============================================================"
warn "  GUEST SWITCH POLICY (single-database restore)"
if [ "$TARGET" = "guest" ]; then
  warn "  Guest data was replaced; the on/off flag still comes from the Admin DB (unchanged)."
else
  warn "  Admin DB was replaced; the Guest on/off flag came from the backup and may not match current Guest data."
fi
warn "  The other database was NOT modified. Verify the Guest switch before reopening access."
warn "============================================================"

echo ""
echo "============================================================"
info "RESTORE COMPLETE ($TARGET)"
echo "============================================================"
