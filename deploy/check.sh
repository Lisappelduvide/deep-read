#!/usr/bin/env bash
# DeepRead Deployment Health Check
# Run as: ubuntu user
# Usage: bash deploy/check.sh
set -euo pipefail

# ============================================================
# ROOT/PM2 SAFETY CHECK
# ============================================================
if [ "$(id -u)" -eq 0 ]; then
  echo "[ERROR] Do NOT run as root. Run as ubuntu user."
  exit 1
fi

# ============================================================
# CONFIGURATION
# ============================================================
APP_DIR="/opt/deepread/app"
DATA_DIR="/data/deepread"
DB_PATH="${DATA_DIR}/app.db"
GUEST_DB_PATH="${DATA_DIR}/guest.db"
BACKUP_DIR="${DATA_DIR}/backups"
PM2_NAME="deepread"
HEALTH_ENDPOINT="http://127.0.0.1:3000/api/health"
UPLOADS_PATH="${DATA_DIR}/uploads"
CONFIGURED_UPLOADS_PATH=""

if [ -f "$APP_DIR/.env" ]; then
  CONFIGURED_GUEST_DB=$(sed -n 's/^GUEST_DATABASE_PATH=//p' "$APP_DIR/.env" | tail -n 1)
  if [ -n "$CONFIGURED_GUEST_DB" ]; then
    case "$CONFIGURED_GUEST_DB" in
      /*) GUEST_DB_PATH="$CONFIGURED_GUEST_DB" ;;
      *) GUEST_DB_PATH="$APP_DIR/$CONFIGURED_GUEST_DB" ;;
    esac
  fi
  CONFIGURED_UPLOADS_PATH=$(sed -n 's/^UPLOADS_PATH=//p' "$APP_DIR/.env" | tail -n 1)
  if [ -n "$CONFIGURED_UPLOADS_PATH" ]; then
    case "$CONFIGURED_UPLOADS_PATH" in
      /*) UPLOADS_PATH="$CONFIGURED_UPLOADS_PATH" ;;
      *) UPLOADS_PATH="$APP_DIR/$CONFIGURED_UPLOADS_PATH" ;;
    esac
  fi
fi

# ============================================================
# COLORS & LOGGING
# ============================================================
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

OK="${GREEN}[OK]${NC}"
WARN="${YELLOW}[WARN]${NC}"
ERROR="${RED}[ERROR]${NC}"
INFO="${BLUE}[INFO]${NC}"

FAIL_COUNT=0
WARN_COUNT=0

check() {
  local label="$1"
  local cmd="$2"
  if eval "$cmd" >/dev/null 2>&1; then
    echo -e "$OK  $label"
    return 0
  else
    echo -e "$ERROR  $label"
    ((FAIL_COUNT++)) || true
    # Never abort the run: the summary at the end reports every failure.
    return 0
  fi
}

check_warn() {
  local label="$1"
  local cmd="$2"
  if eval "$cmd" >/dev/null 2>&1; then
    echo -e "$OK  $label"
    return 0
  else
    echo -e "$WARN  $label"
    ((WARN_COUNT++)) || true
    return 0
  fi
}

# ============================================================
# CHECKS
# ============================================================
echo "============================================================"
echo "  DeepRead Deployment Health Check"
echo "============================================================"
echo ""

echo "--- System Dependencies ---"
check "nginx installed" "command -v nginx"
check "nginx config valid" "sudo nginx -t"
check "nginx service active" "systemctl is-active --quiet nginx"
check "Node.js installed" "command -v node"
check "Node.js >= 22" "[ \$(node -v | sed 's/v//' | cut -d. -f1) -ge 22 ]"
check "npm installed" "command -v npm"
check "PM2 installed" "command -v pm2"
check "sqlite3 CLI installed" "command -v sqlite3"
check "git installed" "command -v git"
check "curl installed" "command -v curl"

echo ""
echo "--- PM2 Process ---"
check "PM2 deepread process exists" "pm2 list 2>/dev/null | grep -q $PM2_NAME"
check "PM2 deepread online" "pm2 show $PM2_NAME 2>/dev/null | grep -q online"

# Check PM2 is running as ubuntu user
PM2_USER=$(pm2 show $PM2_NAME 2>/dev/null | grep -i 'username\|user' | head -1 | awk -F: '{print $2}' | xargs || echo "")
if [ -n "$PM2_USER" ] && [ "$PM2_USER" = "ubuntu" ]; then
  echo -e "$OK  PM2 running as ubuntu user"
elif [ -n "$PM2_USER" ]; then
  echo -e "$ERROR  PM2 running as '$PM2_USER', expected 'ubuntu'"
  ((FAIL_COUNT++)) || true
else
  # Fallback: check PM2 daemon user via ps
  PM2_PID=$(pm2 show $PM2_NAME 2>/dev/null | grep 'pid' | head -1 | awk -F: '{print $2}' | xargs || echo "")
  if [ -n "$PM2_PID" ] && [ "$PM2_PID" != "0" ]; then
    PM2_PROCESS_USER=$(ps -o user= -p "$PM2_PID" 2>/dev/null | xargs || echo "")
    if [ "$PM2_PROCESS_USER" = "ubuntu" ]; then
      echo -e "$OK  PM2 process owned by ubuntu"
    elif [ -n "$PM2_PROCESS_USER" ]; then
      echo -e "$ERROR  PM2 process owned by '$PM2_PROCESS_USER', expected 'ubuntu'"
      ((FAIL_COUNT++)) || true
    else
      echo -e "$WARN  Could not determine PM2 process owner"
      ((WARN_COUNT++)) || true
    fi
  else
    echo -e "$WARN  Could not determine PM2 process owner"
    ((WARN_COUNT++)) || true
  fi
fi

echo ""
echo "--- Application Health ---"
check "Health API responds" "curl -sf $HEALTH_ENDPOINT"
HEALTH_RESP=$(curl -s "$HEALTH_ENDPOINT" 2>/dev/null || echo "")
[ "$HEALTH_RESP" = '{"status":"ok"}' ] && echo -e "$OK  Health API returns OK" || { echo -e "$ERROR  Health API unexpected response: $HEALTH_RESP"; ((FAIL_COUNT++)) || true; }

check "Frontend served (port 3000)" "curl -sf http://127.0.0.1:3000/ | grep -q '<!doctype html>'"

# Check assets
ASSET_JS=$(curl -s http://127.0.0.1:3000/ 2>/dev/null | grep -oP '/assets/index-[a-zA-Z0-9]+\.js' | head -1 || true)
if [ -n "$ASSET_JS" ]; then
  check "Frontend JS asset reachable" "curl -sf http://127.0.0.1:3000$ASSET_JS -o /dev/null"
else
  echo -e "$WARN  Could not detect frontend JS asset reference"
  ((WARN_COUNT++)) || true
fi

echo ""
echo "--- Database ---"
check "Database file exists" "[ -f $DB_PATH ]"
check "Database readable (integrity_check)" "sqlite3 $DB_PATH 'PRAGMA integrity_check;' | grep -q ok"
check "Database writable" "[ -w $DB_PATH ]"
check "Guest database file exists" "[ -f $GUEST_DB_PATH ]"
check "Guest database readable (integrity_check)" "sqlite3 $GUEST_DB_PATH 'PRAGMA integrity_check;' | grep -q ok"
check "Guest database writable" "[ -w $GUEST_DB_PATH ]"

# R7-1: the Guest switch lives in Admin DB while Guest data lives in Guest DB.
# A single-database restore can pair them from different points in time.
GUEST_SWITCH=$(sqlite3 -batch -noheader "$DB_PATH" 'SELECT is_active FROM guest_access_settings WHERE id = 1;' 2>/dev/null || true)
GUEST_ARTICLES=$(sqlite3 -batch -noheader "$GUEST_DB_PATH" 'SELECT COUNT(*) FROM articles;' 2>/dev/null || true)
if [ "$GUEST_SWITCH" = "0" ] && [[ "$GUEST_ARTICLES" =~ ^[1-9][0-9]*$ ]]; then
  echo -e "$WARN  Guest access is disabled while $GUEST_ARTICLES Guest article(s) exist (review after a single-database restore)"
  ((WARN_COUNT++)) || true
fi

# Check critical tables
for table in articles article_blocks vocabulary; do
  check_warn "Table exists: $table" "sqlite3 $DB_PATH '.tables' | grep -qw $table"
  check_warn "Guest table exists: $table" "sqlite3 $GUEST_DB_PATH '.tables' | grep -qw $table"
done

# Check migrations table
check_warn "Migrations table exists" "sqlite3 $DB_PATH '.tables' | grep -qw migrations"

echo ""
echo "--- Database Backup & Restore ---"
check "Backup script executable" "[ -x $APP_DIR/deploy/backup-db.sh ]"
check "Restore script executable" "[ -x $APP_DIR/deploy/restore-db.sh ]"
check "Backup implementation present" "[ -f $APP_DIR/backend/scripts/backup.js ]"
check "Restore implementation present" "[ -f $APP_DIR/backend/scripts/restore.js ]"

if [ -d "$BACKUP_DIR" ]; then
  check "Backup dir mode 700 (owner-only)" "[ \$(stat -c %a $BACKUP_DIR) = 700 ]"
  if [ -z "$(find "$BACKUP_DIR" -maxdepth 2 -type f -perm /077 2>/dev/null | head -1)" ]; then
    echo -e "$OK  No group/world readable backup files"
  else
    echo -e "$ERROR  Found group/world readable backup files"
    ((FAIL_COUNT++)) || true
  fi
else
  echo -e "$ERROR  Backup dir missing: $BACKUP_DIR"
  ((FAIL_COUNT++)) || true
fi

check "Backup timer installed" "[ -f /etc/systemd/system/deepread-backup.timer ]"
check_warn "Backup timer active" "systemctl is-active --quiet deepread-backup.timer"

LATEST_ADMIN_BACKUP=$(ls -1t "$BACKUP_DIR"/admin-*.db 2>/dev/null | head -1 || true)
if [ -z "$LATEST_ADMIN_BACKUP" ]; then
  # Legacy naming from the previous single-database backup script.
  LATEST_ADMIN_BACKUP=$(ls -1t "$BACKUP_DIR"/app-*.db 2>/dev/null | head -1 || true)
fi
LATEST_GUEST_BACKUP=$(ls -1t "$BACKUP_DIR"/guest-*.db 2>/dev/null | head -1 || true)

if [ -n "$LATEST_ADMIN_BACKUP" ]; then
  echo -e "$OK  Latest Admin backup: $(basename "$LATEST_ADMIN_BACKUP")"
  check_warn "Latest Admin backup integrity" "sqlite3 '$LATEST_ADMIN_BACKUP' 'PRAGMA integrity_check;' | grep -q ok"
else
  echo -e "$ERROR  No Admin backup found in $BACKUP_DIR"
  ((FAIL_COUNT++)) || true
fi

if [ -n "$LATEST_GUEST_BACKUP" ]; then
  echo -e "$OK  Latest Guest backup: $(basename "$LATEST_GUEST_BACKUP")"
  check_warn "Latest Guest backup integrity" "sqlite3 '$LATEST_GUEST_BACKUP' 'PRAGMA integrity_check;' | grep -q ok"
else
  echo -e "$ERROR  No Guest backup found in $BACKUP_DIR"
  ((FAIL_COUNT++)) || true
fi

# Freshness: a stale newest backup means the timer is not doing its job.
if [ -n "$LATEST_ADMIN_BACKUP" ]; then
  NEWEST_BACKUP=$LATEST_ADMIN_BACKUP
  if [ -n "$LATEST_GUEST_BACKUP" ] && [ "$LATEST_GUEST_BACKUP" -nt "$NEWEST_BACKUP" ]; then
    NEWEST_BACKUP=$LATEST_GUEST_BACKUP
  fi
  BACKUP_AGE_HOURS=$(( ( $(date +%s) - $(stat -c %Y "$NEWEST_BACKUP") ) / 3600 ))
  if [ "$BACKUP_AGE_HOURS" -le 48 ]; then
    echo -e "$OK  Newest backup age: ${BACKUP_AGE_HOURS}h"
  else
    echo -e "$WARN  Newest backup age: ${BACKUP_AGE_HOURS}h (expected < 48h)"
    ((WARN_COUNT++)) || true
  fi
fi

echo ""
echo "--- Temporary Upload Cleanup ---"
check "Cleanup script present" "[ -f $APP_DIR/backend/cleanupUploads.js ]"
check "Cleanup timer installed" "[ -f /etc/systemd/system/deepread-cleanup.timer ]"
check_warn "Cleanup timer active" "systemctl is-active --quiet deepread-cleanup.timer"
if [ -n "$CONFIGURED_UPLOADS_PATH" ]; then
  check_warn "UPLOADS_PATH matches uploads directory" "[ \"$UPLOADS_PATH\" = \"$DATA_DIR/uploads\" ]"
else
  echo -e "$WARN  UPLOADS_PATH is not set in .env; using application-directory default"
  ((WARN_COUNT++)) || true
fi
check_warn "Effective uploads directory exists" "[ -d \"$UPLOADS_PATH\" ]"

echo ""
echo "--- Frontend Build ---"
check "dist/index.html exists" "[ -f $APP_DIR/dist/index.html ]"
ASSET_COUNT=$(find "$APP_DIR/dist/assets" -type f 2>/dev/null | wc -l)
[ "$ASSET_COUNT" -gt 0 ] && echo -e "$OK  Frontend assets: $ASSET_COUNT files" || { echo -e "$ERROR  No frontend assets in dist/assets"; ((FAIL_COUNT++)) || true; }

echo ""
echo "--- Code Quality ---"
# Check for direct crypto.randomUUID usage (breaks HTTP/IP deployments)
if grep -R "crypto.randomUUID" "$APP_DIR/src" "$APP_DIR/backend" --exclude="*.map" --exclude="*.md" 2>/dev/null | grep -v "generateId" | grep -v "avoid" | grep -v "Avoids" | grep -v "//" | grep -v "crypto.randomUUID is" | grep -q .; then
  echo -e "$ERROR  Found direct crypto.randomUUID usage (use generateId() instead)"
  ((FAIL_COUNT++)) || true
else
  echo -e "$OK  No direct crypto.randomUUID usage"
fi

echo ""
echo "--- Mihomo Proxy ---"
check "Mihomo binary installed" "command -v mihomo"
check "Mihomo service active" "systemctl is-active --quiet mihomo"
check "Mihomo config exists" "[ -f /etc/mihomo/config.yaml ]"
check_warn "Mihomo geoip exists" "[ -f /etc/mihomo/geoip.metadb ]"

# Proxy connectivity test
echo -n "  [INFO] Testing proxy connectivity... "
if curl -sf -x http://127.0.0.1:7890 https://www.bbc.com -o /dev/null --connect-timeout 10 --max-time 20 2>/dev/null; then
  echo -e "$OK  Proxy connectivity (BBC test)"
else
  echo -e "$ERROR  Proxy connectivity failed (BBC test)"
  ((FAIL_COUNT++)) || true
fi

echo ""
echo "--- Directory Structure & Permissions ---"
check "App dir exists" "[ -d $APP_DIR ]"
check "Data dir exists" "[ -d $DATA_DIR ]"
check "Backup dir exists" "[ -d $DATA_DIR/backups ]"
check "Uploads dir exists" "[ -d $DATA_DIR/uploads ]"
check "Logs dir exists" "[ -d $DATA_DIR/logs ]"
check "App dir owned by ubuntu" "[ \$(stat -c %U $APP_DIR) = ubuntu ]"
check "Data dir owned by ubuntu" "[ \$(stat -c %U $DATA_DIR) = ubuntu ]"

echo ""
echo "--- Nginx Proxy ---"
check "Nginx site enabled" "[ -L /etc/nginx/sites-enabled/deepread ]"
check "Nginx proxy config exists" "[ -f /etc/nginx/sites-available/deepread ]"

# ============================================================
# SUMMARY
# ============================================================
echo ""
echo "============================================================"
if [ $FAIL_COUNT -eq 0 ]; then
  if [ $WARN_COUNT -eq 0 ]; then
    echo -e "${GREEN}ALL CHECKS PASSED${NC}"
  else
    echo -e "${GREEN}ALL CRITICAL CHECKS PASSED${NC} (${WARN_COUNT} warnings)"
  fi
  exit 0
else
  echo -e "${RED}$FAIL_COUNT CRITICAL CHECK(S) FAILED${NC}"
  [ $WARN_COUNT -gt 0 ] && echo -e "${YELLOW}$WARN_COUNT WARNING(S)${NC}"
  exit 1
fi
