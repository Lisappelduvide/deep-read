#!/usr/bin/env bash
# DeepRead Production Installer
# Run as: ubuntu user (NOT root)
# Usage: bash deploy/install.sh
set -euo pipefail

# ============================================================
# ROOT/PM2 SAFETY CHECK
# ============================================================
if [ "$(id -u)" -eq 0 ]; then
  echo "[ERROR] Do NOT run as root. Run as ubuntu user. Script will use sudo internally where needed."
  exit 1
fi

# ============================================================
# CONFIGURATION
# ============================================================
REPO_URL="git@github.com:Lisappelduvide/deep-read.git"
BRANCH="main"
APP_DIR="/opt/deepread/app"
DATA_DIR="/data/deepread"
BACKUP_DIR="${DATA_DIR}/backups"
UPLOAD_DIR="${DATA_DIR}/uploads"
LOG_DIR="${DATA_DIR}/logs"
DB_PATH="${DATA_DIR}/app.db"
GUEST_DB_PATH="${DATA_DIR}/guest.db"
ENV_FILE="${APP_DIR}/.env"
ECOSYSTEM_FILE="${APP_DIR}/deploy/ecosystem.config.cjs"
NGINX_SRC="${APP_DIR}/deploy/nginx.conf"
NGINX_DEST="/etc/nginx/sites-available/deepread"
NGINX_ENABLED="/etc/nginx/sites-enabled/deepread"
PM2_NAME="deepread"
PM2_USER="ubuntu"
PM2_HOME="/home/ubuntu"
NODE_MIN_MAJOR=22

# ============================================================
# COLORS & LOGGING
# ============================================================
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

info()  { echo -e "${GREEN}[INFO]${NC}  $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC}  $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*"; exit 1; }
step()  { echo -e "\n${BLUE}==== $* ====${NC}"; }

# ============================================================
# PRE-FLIGHT CHECKS
# ============================================================
echo "============================================================"
echo "  DeepRead Production Deployment"
echo "============================================================"

CURRENT_USER=$(whoami)
[ "$CURRENT_USER" = "ubuntu" ] || warn "Running as '$CURRENT_USER', expected 'ubuntu'. Continuing..."

# Ubuntu check
if [ -f /etc/os-release ]; then
  . /etc/os-release
  info "OS: $PRETTY_NAME"
  [ "$ID" = "ubuntu" ] || warn "Non-Ubuntu detected. Proceeding anyway."
fi

# Node.js
command -v node &>/dev/null || error "Node.js not installed. Install Node.js ${NODE_MIN_MAJOR}+ first."
NODE_MAJOR=$(node -v | sed 's/v//' | cut -d. -f1)
[ "$NODE_MAJOR" -ge "$NODE_MIN_MAJOR" ] || error "Node.js version $(node -v) < ${NODE_MIN_MAJOR}. Required: ${NODE_MIN_MAJOR}+"
info "Node.js $(node -v) ✓"

command -v npm &>/dev/null || error "npm not found"
info "npm $(npm -v) ✓"

# ============================================================
# STEP 1: SYSTEM PACKAGES (require sudo)
# ============================================================
step "1/11 Installing system packages"
sudo apt-get update -qq
sudo apt-get install -y -qq nginx sqlite3 build-essential curl gnupg2

# PM2 global (sudo for global npm)
if ! command -v pm2 &>/dev/null; then
  info "Installing PM2 globally..."
  sudo npm install -g pm2
fi
info "PM2 $(pm2 -v) ready"

# ============================================================
# STEP 1b: INSTALL MIHOMO PROXY
# ============================================================
step "1b/11 Installing Mihomo proxy"

# Check if mihomo exists
if ! command -v mihomo &>/dev/null; then
  info "Mihomo not found, installing v1.19.30..."
  MIHOMO_VERSION="v1.19.30"
  MIHOMO_ARCH="linux-amd64"
  MIHOMO_URL="https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/mihomo-${MIHOMO_VERSION}-${MIHOMO_ARCH}.gz"
  TMP_FILE="/tmp/mihomo.gz"
  
  info "Downloading Mihomo from: $MIHOMO_URL"
  if ! curl -sfL "$MIHOMO_URL" -o "$TMP_FILE"; then
    warn "Primary download failed, trying fallback mirror..."
    MIHOMO_URL="https://ghfast.top/https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/mihomo-${MIHOMO_VERSION}-${MIHOMO_ARCH}.gz"
    curl -sfL "$MIHOMO_URL" -o "$TMP_FILE" || error "Failed to download Mihomo"
  fi
  
  info "Extracting and installing to /usr/local/bin/mihomo..."
  gunzip -c "$TMP_FILE" > /tmp/mihomo
  sudo mv /tmp/mihomo /usr/local/bin/mihomo
  sudo chmod +x /usr/local/bin/mihomo
  rm -f "$TMP_FILE"
  info "Mihomo $(mihomo -v 2>&1 | head -1) installed"
else
  info "Mihomo already installed: $(mihomo -v 2>&1 | head -1)"
fi

# Create config directory
sudo mkdir -p /etc/mihomo

# Download geoip database
GEOIP_URL="https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb"
GEOIP_DEST="/etc/mihomo/geoip.metadb"
if [ ! -f "$GEOIP_DEST" ]; then
  info "Downloading geoip database..."
  GEOIP_TMP="/tmp/geoip.metadb"
  if curl -sfL "$GEOIP_URL" -o "$GEOIP_TMP"; then
    sudo cp "$GEOIP_TMP" "$GEOIP_DEST"
    sudo chown root:root "$GEOIP_DEST"
    sudo chmod 644 "$GEOIP_DEST"
    rm -f "$GEOIP_TMP"
    info "Geoip database installed"
  else
    rm -f "$GEOIP_TMP"
    warn "Failed to download geoip database"
  fi
else
  info "Geoip database already exists"
fi

# Create minimal config.yaml if not exists (backup existing first)
MIHOMO_CONFIG="/etc/mihomo/config.yaml"
if [ -f "$MIHOMO_CONFIG" ]; then
  BACKUP_NAME="/etc/mihomo/config.yaml.backup.$(date +%F-%H%M%S)"
  info "Existing config found, backing up to: $BACKUP_NAME"
  sudo cp "$MIHOMO_CONFIG" "$BACKUP_NAME"
  info "Config backup created. Keeping existing config (not overwriting)."
else
  info "Creating default Mihomo config..."
  sudo tee "$MIHOMO_CONFIG" > /dev/null <<'EOF'
port: 7890
socks-port: 7891
mixed-port: 7892
allow-lan: false
bind-address: "127.0.0.1"
mode: rule
log-level: info
ipv6: false
external-controller: "127.0.0.1:9090"
secret: ""
external-ui: ""
external-ui-url: ""

# DNS
dns:
  enable: true
  listen: "127.0.0.1:5353"
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  default-nameserver:
    - 223.5.5.5
    - 114.114.114.114
  nameserver:
    - https://dns.alidns.com/dns-query
    - https://doh.pub/dns-query
  fallback:
    - https://dns.google/dns-query
    - https://cloudflare-dns.com/dns-query
  fallback-filter:
    geoip: true
    geoip-code: CN
    ipcidr:
      - 240.0.0.0/4

proxies: []

proxy-groups:
  - name: "PROXY"
    type: select
    proxies:
      - DIRECT
  - name: "DIRECT"
    type: select
    proxies:
      - DIRECT

rules:
  - GEOIP,CN,DIRECT
  - MATCH,PROXY

geoip:
  url: "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb"
  path: "/etc/mihomo/geoip.metadb"
EOF
  info "Default config created at $MIHOMO_CONFIG (add proxies manually if needed)"
fi

# Create systemd service
MIHOMO_SERVICE="/etc/systemd/system/mihomo.service"
if [ ! -f "$MIHOMO_SERVICE" ]; then
  info "Creating systemd service for Mihomo..."
  sudo tee "$MIHOMO_SERVICE" > /dev/null <<'EOF'
[Unit]
Description=Mihomo Proxy Service
After=network.target

[Service]
Type=simple
User=root
ExecStart=/usr/local/bin/mihomo -d /etc/mihomo
Restart=always
RestartSec=5
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF
  info "Systemd service created"
fi

# Enable and start Mihomo
info "Enabling and starting Mihomo service..."
sudo systemctl daemon-reload
sudo systemctl enable mihomo
sudo systemctl restart mihomo

# Wait for mihomo to start
sleep 2
if systemctl is-active --quiet mihomo; then
  info "Mihomo service: ACTIVE"
else
  warn "Mihomo service may not be running properly. Check: systemctl status mihomo"
fi

# ============================================================
# STEP 2: CLEAN LEGACY DEPLOYMENT
# ============================================================
step "2/11 Cleaning legacy deployment artifacts"

# Remove old systemd service (Node should NOT be managed by systemd)
if [ -f /etc/systemd/system/deepread.service ]; then
  warn "Removing legacy systemd service: /etc/systemd/system/deepread.service"
  sudo systemctl stop deepread 2>/dev/null || true
  sudo systemctl disable deepread 2>/dev/null || true
  sudo rm -f /etc/systemd/system/deepread.service
  sudo systemctl daemon-reload
  info "Legacy systemd service removed"
fi

# Do NOT delete an existing production PM2 process here.
# It will be reloaded after the new build succeeds.
if pm2 describe "$PM2_NAME" >/dev/null 2>&1; then
  info "Existing PM2 process found: $PM2_NAME — will reload after deployment."
fi

# Remove legacy nginx site
[ -f /etc/nginx/sites-enabled/deep-read ] && {
  sudo rm -f /etc/nginx/sites-enabled/deep-read /etc/nginx/sites-available/deep-read
  info "Legacy nginx site removed"
}

# ============================================================
# STEP 3: DIRECTORY STRUCTURE (sudo for creation + chown)
# ============================================================
step "3/11 Creating directory structure"

sudo mkdir -p "$APP_DIR" "$DATA_DIR" "$BACKUP_DIR" "$UPLOAD_DIR" "$LOG_DIR"
sudo mkdir -p "$APP_DIR/uploads/articles"
sudo chown -R "$CURRENT_USER:$CURRENT_USER" "$APP_DIR" "$DATA_DIR"
sudo chmod 755 "$APP_DIR" "$DATA_DIR" "$UPLOAD_DIR" "$LOG_DIR"
# Backups contain full user data: owner-only, never group/world readable.
sudo chmod 700 "$BACKUP_DIR"
info "Directories created and owned by $CURRENT_USER"

# ============================================================
# STEP 4: CLONE REPOSITORY
# ============================================================
step "4/11 Cloning repository"

if [ -d "${APP_DIR}/.git" ]; then
  warn "Repository already exists at $APP_DIR. Skipping clone."
  info "To re-clone, manually remove $APP_DIR first."
else
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
  info "Cloned: $REPO_URL ($BRANCH)"
fi

# ============================================================
# STEP 5: ENVIRONMENT CONFIGURATION
# ============================================================
step "5/11 Configuring production environment"

cd "$APP_DIR"

if [ -f "$ENV_FILE" ]; then
  warn ".env already exists at $ENV_FILE — preserving."
else
  [ -f backend/.env.example ] || error "Missing backend/.env.example template"
  cp backend/.env.example "$ENV_FILE"
  chmod 600 "$ENV_FILE"

  # Apply production defaults
  sed -i 's/^NODE_ENV=.*/NODE_ENV=production/' "$ENV_FILE"
  sed -i 's/^HOST=.*/HOST=127.0.0.1/' "$ENV_FILE"
  sed -i 's/^PORT=.*/PORT=3000/' "$ENV_FILE"
  sed -i 's|^DATABASE_PATH=.*|DATABASE_PATH=/data/deepread/app.db|' "$ENV_FILE"
  sed -i 's|^GUEST_DATABASE_PATH=.*|GUEST_DATABASE_PATH=/data/deepread/guest.db|' "$ENV_FILE"
  sed -i 's|^UPLOADS_PATH=.*|UPLOADS_PATH=/data/deepread/uploads|' "$ENV_FILE"

  warn "============================================================"
  warn "  REQUIRED: Edit $ENV_FILE and set:"
  warn "    OPENAI_API_KEY=your_key"
  warn "    AUTH_USERNAME=your_username"
  warn "    AUTH_PASSWORD=your_password"
  warn "    GUEST_USERNAME=your_guest_username"
  warn "    GUEST_PASSWORD=your_guest_password"
  warn "    AUTH_SESSION_SECRET=generate a random secret with openssl rand -hex 32 and enter it directly in .env"
  warn "============================================================"
  read -rp "Press Enter after editing .env (or Ctrl+C to abort)..."
fi

if ! grep -q '^GUEST_DATABASE_PATH=' "$ENV_FILE"; then
  printf '\nGUEST_DATABASE_PATH=/data/deepread/guest.db\n' >> "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  info "Added GUEST_DATABASE_PATH=/data/deepread/guest.db"
fi
if ! grep -q '^UPLOADS_PATH=' "$ENV_FILE"; then
  # An existing .env is preserved; tell the operator instead of silently
  # writing secrets-bearing production config.
  warn "UPLOADS_PATH is not set in $ENV_FILE — media reads/writes will fall back to the application directory."
  warn "Add UPLOADS_PATH=$UPLOAD_DIR to $ENV_FILE before serving uploads from $UPLOAD_DIR."
fi

# Verify required configuration without printing secret values.
env_value() {
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
}

env_key_count() {
  grep -c "^$1=" "$ENV_FILE" || true
}

[ "$(env_key_count DATABASE_PATH)" = "1" ] || error "Set DATABASE_PATH exactly once in $ENV_FILE"
[ "$(env_key_count GUEST_DATABASE_PATH)" = "1" ] || error "Set GUEST_DATABASE_PATH exactly once in $ENV_FILE"
[ -n "$(env_value AUTH_USERNAME)" ] || error "AUTH_USERNAME must be configured in $ENV_FILE"
[ -n "$(env_value AUTH_PASSWORD)" ] || error "AUTH_PASSWORD must be configured in $ENV_FILE"
[ -n "$(env_value AUTH_SESSION_SECRET)" ] || error "AUTH_SESSION_SECRET must be configured in $ENV_FILE"
[ "$(env_value DATABASE_PATH)" = "$DB_PATH" ] || error "DATABASE_PATH must be $DB_PATH"
[ "$(env_value GUEST_DATABASE_PATH)" = "$GUEST_DB_PATH" ] || error "GUEST_DATABASE_PATH must be $GUEST_DB_PATH"
[ "$DB_PATH" != "$GUEST_DB_PATH" ] || error "Admin and Guest databases must use different paths"
if grep -q '^UPLOADS_PATH=' "$ENV_FILE"; then
  [ "$(env_value UPLOADS_PATH)" = "$UPLOAD_DIR" ] || error "UPLOADS_PATH must be $UPLOAD_DIR"
fi
grep -q '^OPENAI_API_KEY=your_key$' "$ENV_FILE" && warn "OPENAI_API_KEY still has placeholder value"
info "Admin and Guest database paths are configured separately"

# ============================================================
# STEP 6: DEPENDENCIES
# ============================================================
step "6/11 Installing dependencies"

info "Root dependencies (npm ci)..."
npm ci

if [ -f backend/package.json ]; then
  info "Backend dependencies..."
  (cd backend && npm ci)
else
  info "No backend/package.json — using root node_modules"
fi

# ============================================================
# STEP 7: DATABASE MIGRATIONS
# ============================================================
step "7/11 Running database migrations"
[ -f "$DB_PATH" ] || error "Admin database not found: $DB_PATH. Restore/import the existing Admin database; install will not create or replace it."
bash "${APP_DIR}/deploy/backup-db.sh" || error "Admin database backup failed; migrations were not run."
if pm2 describe "$PM2_NAME" >/dev/null 2>&1; then
  info "Stopping existing application before schema migration"
  pm2 stop "$PM2_NAME"
fi
bash "${APP_DIR}/deploy/migrate.sh" || error "Admin database migration failed; build and startup were stopped."

# ============================================================
# STEP 7b: ADMINISTRATOR INITIALIZATION
# ============================================================
step "7b/11 Verifying Administrator account"

ADMINISTRATOR_COUNT=$(sqlite3 -batch -noheader "$DB_PATH" \
  "SELECT COUNT(*) FROM auth_users WHERE role = 'administrator';") \
  || error "Unable to inspect Administrator accounts in the Admin database"
ACTIVE_ADMINISTRATOR_COUNT=$(sqlite3 -batch -noheader "$DB_PATH" \
  "SELECT COUNT(*) FROM auth_users WHERE role = 'administrator' AND is_active = 1;") \
  || error "Unable to inspect active Administrator accounts in the Admin database"
[[ "$ADMINISTRATOR_COUNT" =~ ^[0-9]+$ ]] || error "Invalid Administrator count returned by SQLite"
[[ "$ACTIVE_ADMINISTRATOR_COUNT" =~ ^[0-9]+$ ]] || error "Invalid active Administrator count returned by SQLite"

if [ "$ADMINISTRATOR_COUNT" -eq 0 ]; then
  warn "No Administrator account exists. Initial setup requires creating one now."
  read -rp "Start the one-time interactive Administrator initialization? [y/N]: " INITIALIZE_ADMIN
  case "$INITIALIZE_ADMIN" in
    y|Y|yes|YES)
      DATABASE_PATH="$DB_PATH" GUEST_DATABASE_PATH="$GUEST_DB_PATH" \
        npm --prefix backend run db:bootstrap-administrator
      ;;
    *)
      error "Administrator was not initialized. Run npm --prefix backend run db:bootstrap-administrator after migration, then rerun install."
      ;;
  esac
  ACTIVE_ADMINISTRATOR_COUNT=$(sqlite3 -batch -noheader "$DB_PATH" \
    "SELECT COUNT(*) FROM auth_users WHERE role = 'administrator' AND is_active = 1;") \
    || error "Unable to verify the initialized Administrator account"
  [[ "$ACTIVE_ADMINISTRATOR_COUNT" =~ ^[0-9]+$ ]] || error "Invalid active Administrator count returned by SQLite"
  [ "$ACTIVE_ADMINISTRATOR_COUNT" -gt 0 ] || error "Administrator initialization did not produce an active account"
  info "Active Administrator account verified"
elif [ "$ACTIVE_ADMINISTRATOR_COUNT" -gt 0 ]; then
  info "Existing active Administrator account verified; credentials were not changed"
else
  error "Administrator account exists but is inactive. Resolve this manually; install will not replace or reset it."
fi

# ============================================================
# STEP 8: FRONTEND BUILD
# ============================================================
step "8/11 Building frontend"

npm run build
[ -f dist/index.html ] || error "Build failed: dist/index.html not found"
ASSET_COUNT=$(find dist/assets -type f 2>/dev/null | wc -l)
info "Frontend built: $ASSET_COUNT assets"

# ============================================================
# STEP 9: NGINX CONFIGURATION (sudo)
# ============================================================
step "9/11 Configuring Nginx"

[ -f "$NGINX_SRC" ] || error "Nginx template not found: $NGINX_SRC"
sudo cp "$NGINX_SRC" "$NGINX_DEST"
sudo ln -sf "$NGINX_DEST" "$NGINX_ENABLED"
[ -f /etc/nginx/sites-enabled/default ] && sudo rm -f /etc/nginx/sites-enabled/default

sudo nginx -t
sudo systemctl reload nginx
info "Nginx configured and reloaded"

# ============================================================
# STEP 10: START PM2 (ubuntu user, NO sudo)
# ============================================================
step "10/11 Starting application via PM2"

[ -f "$ECOSYSTEM_FILE" ] || error "Ecosystem config not found: $ECOSYSTEM_FILE"

if pm2 describe "$PM2_NAME" >/dev/null 2>&1; then
  info "Restarting existing PM2 process: $PM2_NAME"
  pm2 restart "$ECOSYSTEM_FILE" --update-env
else
  info "Starting PM2 process: $PM2_NAME"
  pm2 start "$ECOSYSTEM_FILE"
fi
pm2 save

# ============================================================
# STEP 10b: AUTOMATIC GITHUB DEPLOYMENT
# ============================================================
step "10b/11 Configuring automatic GitHub deployment"

DEPLOY_SERVICE="${APP_DIR}/deploy/deepread-deploy.service"
DEPLOY_TIMER="${APP_DIR}/deploy/deepread-deploy.timer"
DEPLOY_SCRIPT="${APP_DIR}/deploy/deepread-deploy.sh"

[ -f "$DEPLOY_SERVICE" ] || error "Missing deployment service: $DEPLOY_SERVICE"
[ -f "$DEPLOY_TIMER" ] || error "Missing deployment timer: $DEPLOY_TIMER"
[ -f "$DEPLOY_SCRIPT" ] || error "Missing deployment script: $DEPLOY_SCRIPT"

chmod +x "$DEPLOY_SCRIPT"

sudo cp "$DEPLOY_SERVICE" /etc/systemd/system/deepread-deploy.service
sudo cp "$DEPLOY_TIMER" /etc/systemd/system/deepread-deploy.timer

sudo systemctl daemon-reload
sudo systemctl enable deepread-deploy.timer
sudo systemctl restart deepread-deploy.timer

if systemctl is-active --quiet deepread-deploy.timer; then
    info "Automatic GitHub deployment: ACTIVE"
else
    warn "Automatic GitHub deployment timer is not active"
fi

# PM2 systemd startup for ubuntu user (auto-configures on boot)
info "Configuring PM2 startup for user: $PM2_USER, home: $PM2_HOME"
PM2_STARTUP_CMD=$(pm2 startup systemd -u "$PM2_USER" --hp "$PM2_HOME" 2>&1 | grep '^sudo' | tail -1 || true)
if [ -n "$PM2_STARTUP_CMD" ]; then
  info "Applying PM2 systemd startup configuration..."
  eval "$PM2_STARTUP_CMD"
else
  info "PM2 startup already configured or no additional command required"
fi
pm2 save

# ============================================================
# STEP 10c: DAILY DATABASE BACKUP TIMER
# ============================================================
step "10c/11 Configuring daily database backup"

BACKUP_SERVICE="${APP_DIR}/deploy/deepread-backup.service"
BACKUP_TIMER="${APP_DIR}/deploy/deepread-backup.timer"
BACKUP_SCRIPT="${APP_DIR}/deploy/backup-db.sh"

[ -f "$BACKUP_SERVICE" ] || error "Missing backup service: $BACKUP_SERVICE"
[ -f "$BACKUP_TIMER" ] || error "Missing backup timer: $BACKUP_TIMER"
[ -f "$BACKUP_SCRIPT" ] || error "Missing backup script: $BACKUP_SCRIPT"

chmod +x "$BACKUP_SCRIPT"
sudo chmod 700 "$BACKUP_DIR" 2>/dev/null || true

sudo cp "$BACKUP_SERVICE" /etc/systemd/system/deepread-backup.service
sudo cp "$BACKUP_TIMER" /etc/systemd/system/deepread-backup.timer

sudo systemctl daemon-reload
sudo systemctl enable deepread-backup.timer
sudo systemctl restart deepread-backup.timer

if systemctl is-active --quiet deepread-backup.timer; then
    info "Daily database backup: ACTIVE (admin + guest, 03:00, retention ${BACKUP_RETENTION:-30})"
else
    warn "Daily database backup timer is not active. Check: systemctl status deepread-backup.timer"
fi
info "Manual backup: bash deploy/backup-db.sh  |  Run now: sudo systemctl start deepread-backup.service"

# ============================================================
# STEP 10d: TEMPORARY UPLOAD CLEANUP TIMER
# ============================================================
step "10d/11 Configuring temporary upload cleanup"

CLEANUP_SERVICE="${APP_DIR}/deploy/deepread-cleanup.service"
CLEANUP_TIMER="${APP_DIR}/deploy/deepread-cleanup.timer"
CLEANUP_SCRIPT="${APP_DIR}/backend/cleanupUploads.js"

[ -f "$CLEANUP_SERVICE" ] || error "Missing cleanup service: $CLEANUP_SERVICE"
[ -f "$CLEANUP_TIMER" ] || error "Missing cleanup timer: $CLEANUP_TIMER"
[ -f "$CLEANUP_SCRIPT" ] || error "Missing cleanup script: $CLEANUP_SCRIPT"

sudo cp "$CLEANUP_SERVICE" /etc/systemd/system/deepread-cleanup.service
sudo cp "$CLEANUP_TIMER" /etc/systemd/system/deepread-cleanup.timer

sudo systemctl daemon-reload
sudo systemctl enable deepread-cleanup.timer
sudo systemctl restart deepread-cleanup.timer

if systemctl is-active --quiet deepread-cleanup.timer; then
    info "Temp upload cleanup: ACTIVE (daily 03:30, TTL ${UPLOAD_TEMP_TTL_HOURS:-24}h)"
else
    warn "Temp upload cleanup timer is not active. Check: systemctl status deepread-cleanup.timer"
fi
info "Dry run: UPLOADS_PATH=$UPLOAD_DIR node backend/cleanupUploads.js --dry-run"

# ============================================================
# STEP 11: VERIFY MIHOMO PROXY WORKS
# ============================================================
step "11/11 Verifying Mihomo proxy"

sleep 2
if systemctl is-active --quiet mihomo; then
  info "Mihomo service: ACTIVE"
else
  warn "Mihomo service not active. Check: systemctl status mihomo"
fi

# Test proxy connectivity
if curl -sf -x http://127.0.0.1:7890 https://www.bbc.com -o /dev/null --connect-timeout 10 --max-time 20; then
  info "Mihomo proxy connectivity: OK"
else
  warn "Mihomo proxy test failed (may need proxy configuration in config.yaml)"
fi

# ============================================================
# HEALTH CHECKS
# ============================================================
step "Health Checks"

sleep 3

# PM2 process
if pm2 show "$PM2_NAME" 2>/dev/null | grep -q "online"; then
  info "PM2 process: ONLINE"
else
  error "PM2 process not online. Check: pm2 logs $PM2_NAME"
fi

# Health API
if curl -sf http://127.0.0.1:3000/api/health >/dev/null; then
  HEALTH=$(curl -s http://127.0.0.1:3000/api/health)
  info "Health API: $HEALTH"
else
  error "Health API failed. Check: pm2 logs $PM2_NAME"
fi

# Frontend
if curl -sf http://127.0.0.1:3000/ | grep -q '<!doctype html>'; then
  info "Frontend serving: OK"
else
  error "Frontend not served correctly"
fi

# Database path
[ -f "$DB_PATH" ] && info "Database: $DB_PATH exists" || warn "Database not yet created (will auto-create on first request)"

echo ""
echo "============================================================"
info "DEPLOYMENT COMPLETE"
echo "============================================================"
echo "  App dir:     $APP_DIR"
echo "  Data dir:    $DATA_DIR"
echo "  Database:    $DB_PATH"
echo "  Uploads:     $UPLOAD_DIR"
echo "  Backups:     $BACKUP_DIR"
echo "  Logs:        $LOG_DIR"
echo "  PM2:         pm2 status / pm2 logs $PM2_NAME"
echo "  Update:      bash deploy/update.sh"
echo "  Backup DB:   bash deploy/backup-db.sh"
echo "  Restore DB:  bash deploy/restore-db.sh"
echo "  Import DB:   bash deploy/import-db.sh /path/to/source.db"
echo "  Migrate:     bash deploy/migrate.sh"
echo "  Check:       bash deploy/check.sh"
echo "============================================================"
