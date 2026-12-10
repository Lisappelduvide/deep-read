# DeepRead Production Deployment Handbook

<div align="center">

![Version 2.0](https://img.shields.io/badge/version-2.0-blue)
![Ubuntu 24.04](https://img.shields.io/badge/Ubuntu-24.04%20LTS-orange?logo=ubuntu&logoColor=white)
![Node.js 22](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)
![React + Vite](https://img.shields.io/badge/React%20%2B%20Vite-61DAFB?logo=react&logoColor=white)
![Express 5](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![SQLite WAL](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)
![PM2](https://img.shields.io/badge/PM2-5.x-2CA9E1)
![Nginx](https://img.shields.io/badge/Nginx-1.24%2B-009639?logo=nginx&logoColor=white)

</div>

| | |
|---|---|
| **Version** | 2.0 |
| **Target environment** | Ubuntu 24.04 LTS / Node.js 22 / React + Vite / Express / SQLite / PM2 / Nginx |
| **Maintainer** | DevOps Team |
| **Last updated** | 2026-12-06 (accuracy review; deployment procedures unchanged) |

This handbook covers deployment and operations only. Technical documentation (architecture, database design, configuration, API, implementation and testing) lives in [`docs/`](docs/); start from [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Backup and recovery procedures are covered in §7 of this handbook.

---

## Table of Contents

<details>
<summary>Show all sections</summary>

1. [System Requirements](#1-system-requirements)
2. [Server Initialization](#2-server-initialization)
3. [Directory Structure](#3-directory-structure)
4. [First-Time Deployment](#4-first-time-deployment)
5. [Environment Configuration](#5-environment-configuration)
6. [Daily Update Workflow](#6-daily-update-workflow)
7. [Database Management](#7-database-management)
8. [Database Migrations](#8-database-migrations)
9. [PM2 Process Management](#9-pm2-process-management)
10. [Nginx Configuration](#10-nginx-configuration)
11. [Health Checks](#11-health-checks)
12. [Troubleshooting](#12-troubleshooting)
13. [Production Operations Standards](#13-production-operations-standards)
14. [HTTP/IP Environment Compatibility](#14-httpip-environment-compatibility)
15. [Mihomo External Image Proxy](#15-mihomo-external-image-proxy)
16. [Appendix: Quick Reference Card](#appendix-quick-reference-card)

</details>

---

## 1. System Requirements

### Base Environment

| Component | Version Requirement | Notes |
|-----------|--------------------|-------|
| **Operating System** | Ubuntu 24.04 LTS (Noble) | Recommended LTS for long-term support |
| **Node.js** | 22.x (LTS) | Install via NodeSource repository |
| **npm** | 10.x+ | Bundled with Node.js |
| **PM2** | 5.x+ | Global install: `sudo npm install -g pm2` |
| **Nginx** | 1.24+ | Ubuntu official repository version |
| **SQLite** | 3.45+ | Includes `sqlite3` CLI tool |
| **Git** | 2.43+ | Required for code deployment |
| **build-essential** | Latest | For compiling native modules (better-sqlite3, etc.) |

### Hardware Recommendations

| Resource | Minimum | Recommended |
|----------|---------|-------------|
| CPU | 1 vCPU | 2 vCPU |
| Memory | 1 GB | 2 GB+ |
| Disk | 10 GB free | 20 GB+ (database, backups, logs) |
| Network | Public IP + DNS | HTTPS support (Certbot later) |

---

## 2. Server Initialization

### 2.1 Create Deployment User `ubuntu`

> **Note:** Skip if your cloud provider already provides `ubuntu` user (AWS EC2, Alibaba Cloud ECS, etc.)

```bash
# Run as root
adduser ubuntu --gecos "" --disabled-password
usermod -aG sudo ubuntu

# Optional: passwordless sudo (retain password prompt for production)
echo "ubuntu ALL=(ALL) NOPASSWD:***" | sudo tee /etc/sudoers.d/ubuntu
```

### 2.2 Switch to `ubuntu` User

```bash
# All subsequent deployment operations run as ubuntu
ssh ubuntu@your-server-ip
# or
su - ubuntu
```

### 2.3 Install Base Dependencies

```bash
# Update package index
sudo apt-get update -qq

# Install system packages
sudo apt-get install -y -qq \
    nginx \
    sqlite3 \
    build-essential \
    curl \
    gnupg2 \
    git

# Install Node.js 22 (NodeSource)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y -qq nodejs

# Verify versions
node -v   # Should output v22.x.x
npm -v    # Should output 10.x.x

# Install PM2 globally (requires sudo)
sudo npm install -g pm2
pm2 -v    # Should output 5.x.x
```

### 2.4 Configure SSH Key (for GitHub Deployment)

```bash
# Generate Ed25519 key (skip if already exists)
ssh-keygen -t ed25519 -C "your-email@example.com"

# View public key and add to GitHub
cat ~/.ssh/id_ed25519.pub
# GitHub: Settings → SSH and GPG keys → New SSH key

# Test connection
ssh -T git@github.com
# Should show: "Hi username! You've successfully authenticated..."
```

---

## 3. Directory Structure

### 3.1 Production Directory Tree

```
/opt/deepread/
└── app/                          # Application code (Git working tree)
    ├── backend/                  # Express backend
    │   ├── server.js
    │   ├── package.json
    │   ├── .env.example
    │   └── ...
    ├── dist/                     # Frontend build output (npm run build)
    ├── node_modules/             # Dependencies (npm ci)
    ├── deploy/                   # Deployment scripts and versioned migrations
    │   ├── install.sh
    │   ├── update.sh
    │   ├── import-db.sh
    │   ├── backup-db.sh
    │   ├── restore-db.sh
    │   ├── deepread-backup.service
    │   ├── deepread-backup.timer
    │   ├── migrate.sh
    │   ├── check.sh
    │   ├── ecosystem.config.cjs
    │   └── nginx.conf
    ├── .env                      # Production env vars (600, not in Git)
    └── package.json

/data/deepread/                   # Persistent data (survives deployments)
├── app.db                        # SQLite main database
├── guest.db                      # SQLite guest database
├── app.db-wal                    # WAL journal
├── app.db-shm                    # Shared memory
├── uploads/                      # User uploads
│   └── articles/
├── backups/                      # Database backups (700, auto-retain latest 30 per DB)
│   ├── admin-20240115T030000123Z.db
│   ├── guest-20240115T030000456Z.db
│   ├── app-*.db                  # Legacy single-database backups (never auto-pruned)
│   ├── pre-import-*.db           # Safety snapshots (never auto-pruned)
│   └── safety/
│       └── pre-restore-*.db      # Safety snapshots taken before each restore
└── logs/                         # PM2 logs
    ├── pm2-out.log
    └── pm2-error.log

/etc/nginx/
├── sites-available/deepread      # Nginx site config
└── sites-enabled/deepread        # Symlink → sites-available/deepread

deploy/migrations/                # Database migration scripts
├── 001-account-ownership.sql
├── 002-strict-ownership-and-account-status.sql
└── ...
```

### 3.2 Ownership & Permissions Summary

| Path | Owner | Permissions | Description |
|------|-------|-------------|-------------|
| `/opt/deepread/app` | ubuntu:ubuntu | 755 | Application code |
| `/data/deepread` | ubuntu:ubuntu | 755 | Data root |
| `/data/deepread/app.db` | ubuntu:ubuntu | 644 | Database file |
| `/data/deepread/guest.db` | ubuntu:ubuntu | 644 | Guest database file |
| `/data/deepread/backups` | ubuntu:ubuntu | 700 | Backup directory (owner-only: contains full user data) |
| `/data/deepread/backups/*.db` | ubuntu:ubuntu | 600 | Backup files |
| `/data/deepread/uploads` | ubuntu:ubuntu | 755 | Uploads directory |
| `/data/deepread/logs` | ubuntu:ubuntu | 755 | Logs directory |
| `/opt/deepread/app/.env` | ubuntu:ubuntu | 600 | Sensitive config |
| `/etc/nginx/sites-available/deepread` | root:root | 644 | Nginx config |

---

## 4. First-Time Deployment

### 4.1 Clone Repository

```bash
# As ubuntu user
cd /tmp
git clone git@github.com:Lisappelduvide/deep-read.git
cd deep-read
```

Before installation, place the intended existing Admin database at `/data/deepread/app.db` and ensure it is readable by `ubuntu`. Do not substitute `guest.db` or start from an empty replacement: the ownership migration requires an unambiguous existing Admin account.

### 4.2 Run Install Script

```bash
# One-command full deployment
bash deploy/install.sh
```

### 4.3 What `install.sh` Does Automatically

| Step | Description | Execution User |
|------|-------------|----------------|
| 1. System packages | nginx, sqlite3, build-essential, etc. | root (sudo) |
| 2. Clean legacy | Remove legacy systemd service and nginx site; preserve the PM2 process until migration/build succeeds | ubuntu |
| 3. Create directories | `/opt/deepread/app`, `/data/deepread/*` | root (sudo mkdir/chown) |
| 4. Clone repository | `git clone git@github.com:Lisappelduvide/deep-read.git` | ubuntu |
| 5. Configure env | Generate `.env` from `.env.example`, set production defaults | ubuntu |
| 6. Install deps | `npm ci` + `backend npm ci` | ubuntu |
| 7. Verify and back up Admin DB | Requires existing `/data/deepread/app.db`; a verified backup is mandatory before migration | ubuntu |
| 8. Apply Admin migrations | Explicitly targets `/data/deepread/app.db`; failure stops installation before build/start | ubuntu |
| 9. Initialize/verify Administrator | Prompts for one-time hidden password only when no Administrator exists; existing Administrator is preserved | ubuntu |
| 10. Build and configure | Build frontend, configure/test Nginx | ubuntu / root (sudo) |
| 11. Start PM2 and verify | Start/reload PM2, configure autostart, check API and frontend | ubuntu |

The installer does not create an empty replacement database. If `/data/deepread/app.db` is absent, restore or stage the intended Admin database first; the Guest database at `/data/deepread/guest.db` is never migrated.

### 4.4 Edit `.env` with Sensitive Values

Script pauses at step 5 prompting you to edit `.env`. **Required variables:**

```bash
# /opt/deepread/app/.env
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
DATABASE_PATH=/data/deepread/app.db
GUEST_DATABASE_PATH=/data/deepread/guest.db

# MUST SET THESE
OPENAI_API_KEY=sk-xxx…xxxx
AUTH_USERNAME=your_existing_username
AUTH_PASSWORD=your_s…word
AUTH_SESSION_SECRET=<generated-secret>

# Optional: Third-party services
# EUDIC_TOKEN=
# BAIDU_TRANSLATE_APPID=
# BAIDU_AI_TRANSLATE_API_KEY=
# TENCENT_SECRET_ID=
# TENCENT_SECRET_KEY=
# GOOGLE_GEMINI_API_KEY=
```

Press Enter after editing to continue.
Generate `AUTH_SESSION_SECRET` with `openssl rand -hex 32` in a trusted terminal and enter it directly in `.env`; do not paste it into deployment logs or command transcripts.

### 4.5 First Administrator Initialization

The existing account configured by `AUTH_USERNAME` remains a regular `user`; it is never promoted. After the Admin migrations, `install.sh` checks the Admin database:

- If an active Administrator already exists, the installer verifies it and does not run bootstrap or change credentials.
- If none exists, the installer offers the one-time interactive initialization. Confirm to enter a separate Administrator username and password. Password input is hidden and confirmed; it is neither an environment variable nor a command-line argument.
- If an Administrator exists but is inactive, the installer stops and does not replace or reset it.

The bootstrap command requires both ownership migrations and targets only the Admin DB. For a manual one-time initialization (for example, after declining the installer prompt), run it as the `ubuntu` user after confirming the `.env` paths:

```bash
cd /opt/deepread/app
DATABASE_PATH=/data/deepread/app.db \
GUEST_DATABASE_PATH=/data/deepread/guest.db \
npm --prefix backend run db:bootstrap-administrator
```

The command refuses an existing Administrator or a username already in use. It uses the project's password hash function. Never add the Administrator password to `.env`, shell arguments, scripts, or logs.

### 4.6 Verify PM2 Autostart (Critical)

`install.sh` configures PM2 systemd startup and saves the process list automatically. Verify the setup as the `ubuntu` user:

```bash
# Check the saved PM2 process list
pm2 status
systemctl status pm2-ubuntu
```

After a planned reboot, verify that the application returns online:

```bash
sudo reboot

# After reboot (as ubuntu)
pm2 list
# Should show deepread process as online
```

---

## 5. Environment Configuration

### 5.1 File Location & Permissions

- **Path**: `/opt/deepread/app/.env`
- **Permissions**: `600` (owner read/write only)
- **Source**: First deploy copies from `backend/.env.example`

### 5.2 Required Variables

| Variable | Required | Description | Example |
|----------|----------|-------------|---------|
| `NODE_ENV` | Yes | Fixed to `production` | `production` |
| `HOST` | Yes | Backend bind address | `127.0.0.1` |
| `PORT` | Yes | Backend port | `3000` |
| `DATABASE_PATH` | Yes | SQLite path | `/data/deepread/app.db` |
| `GUEST_DATABASE_PATH` | Yes | Separate Guest SQLite path | `/data/deepread/guest.db` |
| `OPENAI_API_KEY` | Yes | OpenAI API Key | `sk-xxx` |
| `AUTH_USERNAME` | Yes | Existing primary account username (regular user after ownership migration) | `your-existing-username` |
| `AUTH_PASSWORD` | Yes | Existing primary account password | Set securely |
| `AUTH_SESSION_SECRET` | Yes | Session encryption key | `openssl rand -hex 32` |
| `CORS_ORIGIN` | No | CORS origin | `https://your-domain.com` |

### 5.3 Applying Changes

```bash
# After modifying .env, reload PM2
pm2 reload deepread --update-env
```

---

## 6. Daily Update Workflow

### 6.1 Standard Update Command

```bash
# As ubuntu on server
cd /opt/deepread/app
bash deploy/update.sh [branch-name]
# Default branch: main
```

### 6.2 `update.sh` Execution Flow

1. Fetch and fast-forward the selected branch.
2. Install root and backend dependencies.
3. Back up the Admin **and** Guest databases (`backup-db.sh` → `backup.js`). A missing or invalid backup stops the update.
4. Stop PM2 if it is running, then apply only pending Admin database migrations.
5. Check whether an active Administrator exists; warn if none, but never initialize or reset one.
6. Build the frontend.
7. Restart PM2 and verify PM2, API, and frontend health.

### 6.3 Pre-update Requirements

- Clean working tree (`git status` shows no uncommitted changes)
- Fast-forward merge possible (no conflicts)
- GitHub reachable
- `/data/deepread/app.db` exists and `.env` identifies the Admin and Guest paths explicitly and separately.

The automatic `deepread-deploy.timer` uses the same `deploy/update.sh` path; it does not reset the working tree or bypass backup/migrations. Updates only print a reminder if no active Administrator exists. They never run the bootstrap command.

### 6.4 Rollback Procedure

```bash
# View commit history
git log --oneline -10

# Rollback to specific commit
git checkout <commit-hash>
bash deploy/update.sh
# Or full redeploy
bash deploy/install.sh
```

---

## 7. Database Management

> **Core Principle**: All database operations **must run as ubuntu user**. Never use `sudo`. All write operations auto-backup current database first.

### 7.1 Backup Database

Backups are produced by `backend/scripts/backup.js` (the single implementation);
`deploy/backup-db.sh` is a thin wrapper that resolves paths and enforces `umask 077`.
Both databases are always backed up together in one run.

```bash
# Manual backup (admin + guest in one run)
bash deploy/backup-db.sh

# Scheduled backup: systemd timer installed by deploy/install.sh
systemctl list-timers deepread-backup.timer
sudo systemctl start deepread-backup.service   # run one backup now
journalctl -u deepread-backup.service -n 50    # inspect the last run
```

**Backup Features**:
- Opens each source **read-only** and uses SQLite's online backup API (WAL-safe; the live database is never modified)
- Verifies `PRAGMA integrity_check` on the **source before** and on the **result after** the copy
- Dual database: `admin-<stamp>.db` and `guest-<stamp>.db`, timestamps at millisecond precision
- Files are written `600` in a `700` directory (`umask 077`), never group/world readable
- Retention: latest 30 per database (`BACKUP_RETENTION`, `0` disables pruning)
- Retention **never** deletes `pre-restore-*`, `pre-import-*`, `safety/`, or legacy `app-*.db` files
- Exit code is non-zero if **either** database fails; a partial run is reported as `RESULT: FAILED`, never as success

Schedule (installed by `install.sh`, survives `update.sh`):

| Unit | Value |
|------|-------|
| `deepread-backup.timer` | `OnCalendar=*-*-* 03:00:00`, `Persistent=true` (runs a missed backup after boot) |
| `deepread-backup.service` | `Type=oneshot`, `User=ubuntu`, `UMask=0077` |

> Do not add a duplicate cron entry for backups. The timer is the single scheduler;
> a second scheduler would produce two backups per night and skew retention.

### 7.2 Import External Database

```bash
# Upload local DB to server
scp app.db ubuntu@your-server:/tmp/app.db

# Import on server (ubuntu user, NO sudo!)
bash deploy/import-db.sh /tmp/app.db
```

**Import Flow**:
1. Verify source DB integrity (`integrity_check`)
2. Verify required tables (`articles`, `article_blocks`, `vocabulary`)
3. Stop PM2 application
4. Auto-backup current production DB (`app-pre-import-<ts>.db`)
5. Copy to temp file → verify → atomic `mv` replace
6. Clean WAL/SHM files
7. Restart PM2 + health check

### 7.3 Restore from Backup

```bash
# Interactive backup selection (admin by default)
bash deploy/restore-db.sh

# Restore the guest database
bash deploy/restore-db.sh --target guest

# Or specify a backup file
bash deploy/restore-db.sh /data/deepread/backups/admin-20240115T030000123Z.db

# Restoring a backup taken before migrations 001/002
bash deploy/restore-db.sh /data/deepread/backups/admin-20240115T030000123Z.db --allow-legacy-schema
```

**Restore Flow** (`backend/scripts/restore.js`, driven by `deploy/restore-db.sh`):
1. Refuse a mislabelled backup (`guest-*` into the admin database, or the reverse)
2. Validate the **source** before anything is touched: file exists, `integrity_check`, required tables (`articles`, `article_blocks`, `vocabulary`, `auth_users`), and the admin column checks (`articles.user_id`, `auth_users.role/is_active`)
3. Refuse to run while the application still answers on `127.0.0.1:3000` (the shell wrapper stops PM2 first; `--force` is only for an already-stopped app)
4. Checkpoint the current database and write a **safety snapshot** to `backups/safety/pre-restore-<stamp>.db` (600)
5. Copy the backup to `<db>.restore-<stamp>.tmp` in the target directory, re-validate it, then rename it into place (no copy over a live database)
6. Remove stale `-wal`/`-shm` belonging to the replaced file
7. Health check: `integrity_check` + `SELECT COUNT(*) FROM articles`, then restart PM2 and poll `/api/health` (10 attempts)
8. On any failure after replacement, roll back automatically; if the post-restart health check fails, `restore-db.sh` restores the safety snapshot and reports the path

The old database is kept as `<db>.displaced-<stamp>` until the restored file passes verification, then deleted. Temporary and displaced files are always cleaned up.

**Dual-database consistency boundary**: `admin.db` and `guest.db` are independent SQLite files with no shared transaction. A backup therefore captures each database at a slightly different instant, and a restore always applies to **one** target database. Restoring `admin` does not touch `guest` and vice versa. Restoring both means running the command twice; between the two runs the pair is temporarily from different points in time. Content that spans both databases (for example a shared image referenced by an admin and a guest article) is not repaired by a restore — verify uploads separately.

**Guest switch policy (R7-1)**: `guest_access_settings.is_active` deliberately remains in the Admin database while Guest articles live in the Guest database. No schema migration or cross-database write is performed. A single-database restore never changes the other database, so after restoring `guest` the switch still has the Admin database's value, and after restoring `admin` the switch comes from that backup while Guest data is current. `restore-db.sh` prints this warning after every successful restore; `check.sh` warns when Guest access is disabled while Guest articles still exist. Operators must review the pairing before reopening Guest access. A future coordinated dual-database restore would need its own migration/rollback design and is out of scope for this batch.

> **Full recovery runbook**: for backup layout and naming, the non-atomic dual-database restore order, post-restore layered health checks (`verify-restore.js`), uploads handling, and rollback, see §7 of this handbook. Production verification items must be executed on site before any pass claim is made.

### 7.4 Upload Paths and Temporary File Cleanup

Production must set `UPLOADS_PATH=/data/deepread/uploads` in `.env`. The application, media routes, upload/delete handlers and the cleanup script all resolve the directory through `backend/paths.js`; without the variable, local development falls back to `<project>/uploads`, which is **not** the directory the application uses for media on a production host. `install.sh` writes the variable into newly generated `.env` files; for an existing `.env` it only warns (it never rewrites secrets-bearing config).

| Setting | Production | Local default |
|---|---|---|
| `UPLOADS_PATH` | `/data/deepread/uploads` | `<project>/uploads` |
| `DATABASE_PATH` | `/data/deepread/app.db` | `<project>/data/app.db` |
| `GUEST_DATABASE_PATH` | `/data/deepread/guest.db` | `<project>/data/guest.db` |

Admin and Guest database paths are validated at process start (resolved, symlink-aware, case-insensitive on Windows, hard-link aware). If both resolve to the same physical file, startup is refused **before** any database is opened or migrated.

`backend/cleanupUploads.js` removes only expired files under `uploads/temp/`, `uploads/users/<id>/temp/` and `uploads/guest/<id>/temp/`. It scans both databases read-only and skips any file still referenced by an article or image block, skips files younger than the retention window, and never follows symlinks. One file's failure does not stop the rest; the summary reports scanned / deleted / skipped-referenced / skipped-recent / failed counts.

| Unit | Value |
|---|---|
| `deepread-cleanup.timer` | `OnCalendar=*-*-* 03:30:00`, `Persistent=true` (after the 03:00 database backup) |
| `deepread-cleanup.service` | `Type=oneshot`, `User=ubuntu`, `UMask=0077`, runs `backend/cleanupUploads.js` |

Default retention is **24 hours** (`UPLOAD_TEMP_TTL_HOURS`, configurable). Manual dry run, which changes nothing:

```bash
cd /opt/deepread/app
UPLOADS_PATH=/data/deepread/uploads node backend/cleanupUploads.js --dry-run
# Optional: --ttl-hours 48
sudo systemctl start deepread-cleanup.service   # run a real cleanup now
journalctl -u deepread-cleanup.service -n 50
```

`bash deploy/check.sh` reports whether the cleanup timer is installed/active and whether `UPLOADS_PATH` matches the production uploads directory. `update.sh` does not touch either timer, so updates never disable backup or cleanup scheduling.

---

## 8. Database Migrations

### 8.1 Migration Directory Structure

```
deploy/migrations/
├── 001-account-ownership.sql
└── 002-strict-ownership-and-account-status.sql
```

- Filename format: `<seq>-<description>.sql`
- Executed in lexicographic order
- Each file contains one or more SQL statements

### 8.2 Running Migrations

```bash
# Explicit Admin database target; Guest DB is never passed to the runner
bash deploy/migrate.sh
```

### 8.3 Migration Mechanism

1. The backend migration runner creates the `migrations` tracking table if needed.
2. It scans `deploy/migrations/*.sql` in filename order and skips applied IDs.
3. Each migration and its tracking row are applied in one SQLite transaction.
4. Foreign keys are enabled and checked before the transaction commits.

### 8.4 Idempotency Guarantee

- Re-running `migrate.sh` **will not** re-apply migrations
- Deduplication by migration ID
- Failed migrations roll back their schema and data changes

### 8.5 Account Ownership Migration

The versioned ownership migrations apply only to the shared Admin database (`app.db`); they do not open or modify `guest.db`.

The backend checks this migration state before listening. If an older Admin database is missing either migration, startup exits with an actionable message instead of accepting logins that would fail on missing `role` or `is_active` columns. For local databases, take a verified backup and run `npm --prefix backend run db:migrate` before `npm start`; migrations are intentionally not run automatically during startup.

- `001-account-ownership.sql` requires exactly one existing Admin auth account. It preserves that account's ID, username, password hash, and timestamps, changes its role to `user`, and assigns historical articles, tags, and vocabulary to that account. It adds role support; a separate command creates the Administrator only after migration.
- `002-strict-ownership-and-account-status.sql` makes content ownership mandatory, adds account activation state, uses per-user tag and vocabulary uniqueness, and enforces same-owner article/tag and vocabulary/article relationships. It preserves article blocks, analyses, translations, cache records, IDs, timestamps, and existing relationships.

Before deploying:

1. Confirm `.env` uses `DATABASE_PATH=/data/deepread/app.db` and `GUEST_DATABASE_PATH=/data/deepread/guest.db`; the deployment migration wrapper passes both paths explicitly.
2. Ensure `/data/deepread/app.db` exists. Deployment fails rather than creating or replacing it when absent.
3. Stop the application, run `bash deploy/backup-db.sh`, and verify the backup before migration. Install and update scripts abort if this backup fails.
4. Record row counts for `auth_users`, `articles`, `tags`, `article_tags`, `article_blocks`, `vocabulary`, `article_analyses`, and `article_translation_cache`.
5. Run `bash deploy/migrate.sh`. It targets only `/data/deepread/app.db`; the runner skips applied migration IDs and stops on failure.
6. Verify migration records, row counts, and `PRAGMA foreign_key_check` before building or restarting the application.
7. During first installation, the installer checks for an active Administrator and offers the separate interactive bootstrap only if none exists. If performing the one-time setup manually:

   ```bash
   DATABASE_PATH=/data/deepread/app.db \
   GUEST_DATABASE_PATH=/data/deepread/guest.db \
   npm --prefix backend run db:bootstrap-administrator
   ```

   The command requires both migrations, refuses an existing Administrator or username conflict, and reads the new password interactively without echoing or logging it. It never promotes the existing regular account.

If an Administrator already exists, do not run the bootstrap command; installation verifies its active status, and updates only issue a reminder if no active Administrator is found. The routine update script never creates, promotes, replaces, or resets an Administrator.

If backup or migration fails, `set -e` stops the install/update before build and restart. A failed backup prevents migration from starting. A migration failure may follow earlier successfully committed migration files, so do not restart against a partially upgraded database. Keep the application stopped, preserve the failed database for diagnosis, and restore the verified pre-migration backup only after selecting the application version compatible with that backup:

```bash
# Check out the compatible application release first, then restore:
cd /opt/deepread/app
git checkout <compatible-commit>
BACKUP=/data/deepread/backups/REPLACE_WITH_VERIFIED_BACKUP.db
bash deploy/restore-db.sh "$BACKUP"
```

The restore script first backs up the current database. Do not delete the original database or uploads. The Guest database is not part of this migration.

After both migrations, do not roll back by manually editing the schema. Restore the verified pre-migration Admin database backup if rollback is required. The ownership-aware API derives regular-account ownership only from the authenticated session; the Guest database remains a separate legacy schema and is not modified by these migrations. Legacy browser datasets with no verifiable account owner are not imported. Administrator-only account endpoints list/create/deactivate regular accounts and can export an explicitly selected regular account; they never accept role assignment.

---

## 9. PM2 Process Management

### 9.1 Core Rules

| Allowed | Forbidden |
|---------|-----------|
| `pm2 status` | `sudo pm2 status` |
| `pm2 logs deepread` | `sudo pm2 logs deepread` |
| `pm2 reload deepread` | `sudo pm2 restart deepread` |
| `pm2 stop deepread` | `sudo pm2 start ...` |
| `pm2 save` | `sudo pm2 save` |
| `pm2 startup` | `sudo pm2 startup` |

> **Why**: root and ubuntu have **separate PM2 daemon environments**. Using `sudo pm2` creates root-owned processes invisible to ubuntu's PM2, breaking autostart and process visibility.

### 9.2 Common Commands

```bash
# Status
pm2 status
pm2 show deepread

# Logs
pm2 logs deepread           # Live tail
pm2 logs deepread --lines 200  # Last 200 lines
pm2 logs deepread --err     # Errors only

# Reload (zero-downtime, for daily updates)
pm2 reload deepread --update-env

# Restart (hard restart, for crash recovery)
pm2 restart deepread

# Stop/Delete
pm2 stop deepread
pm2 delete deepread

# Monitor
pm2 monit

# Persist process list (for reboot recovery)
pm2 save
```

### 9.3 Autostart Verification

```bash
# Check systemd service
systemctl status pm2-ubuntu

# Manual reboot test
sudo reboot
# After reboot
pm2 list  # Should show deepread online
```

---

## 10. Nginx Configuration

### 10.1 Config File Locations

- **Source**: `/opt/deepread/app/deploy/nginx.conf`
- **Target**: `/etc/nginx/sites-available/deepread`
- **Enabled**: `/etc/nginx/sites-enabled/deepread` (symlink)

### 10.2 Key Configuration Points

```nginx
server {
    listen 80;
    server_name _;

    # Block sensitive paths
    location ~ ^/(?:\.env|\.git|node_modules|data)(?:/|$) {
        deny all;
        return 404;
    }

    # API — reverse proxy to backend (127.0.0.1:3000)
    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
        proxy_connect_timeout 10s;
    }

    # Uploads — MUST also be reverse-proxied to Node, never served by alias/root.
    # Node enforces session + ownership + DB-reference checks before serving a file.
    location /uploads/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # SPA — all other requests go to Node (serves dist/index.html)
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

> **Security constraint (non-negotiable)**: `/uploads/` must be passed to Node via `proxy_pass`; under no circumstances should it be exposed statically via an Nginx `alias` or `root`. The current media retrieval process performs a three-step validation in `backend/server.js:2156–2252`—valid session, request identity matching `namespace/<userId>`, and the existence of a reference in the `article_blocks` database; the legacy `/uploads/articles/...` route similarly requires a session and a reference, whilst denying access to administrators and guests. If `alias` is used to bypass Node, any anonymous visitor who knows the URL will be able to view user-uploaded images. `deploy/nginx.conf:29–36` is the authoritative configuration.

### 10.3 Common Operations

```bash
# Test config syntax
sudo nginx -t

# Reload (graceful, no connection drop)
sudo systemctl reload nginx

# Restart service
sudo systemctl restart nginx

# Status
sudo systemctl status nginx

# Error logs
sudo tail -f /var/log/nginx/error.log
```

---

## 11. Health Checks

### 11.1 Run Checks

```bash
# Full health check
bash deploy/check.sh
```

### 11.2 Check List

| Category | Check | Pass Criteria |
|----------|-------|---------------|
| **System Deps** | nginx installed/config/running | Command exists, syntax OK, systemd active |
| | Node.js >= 22 | Version check passes |
| | npm / PM2 / sqlite3 / git / curl | Commands exist |
| **PM2 Process** | deepread process exists | `pm2 list` contains it |
| | deepread status online | `pm2 show` shows online |
| | PM2 runs as ubuntu | Process owner verification |
| **App Health** | `/api/health` responds | Returns `{"status":"ok"}` |
| | Frontend served | Returns HTML with `<!doctype html>` |
| | Frontend JS assets reachable | Asset files HTTP 200 |
| **Database** | File exists | `/data/deepread/app.db` and `/data/deepread/guest.db` exist |
| | Integrity check | `PRAGMA integrity_check = ok` |
| | Writable by ubuntu | ubuntu can write |
| | Critical tables exist | articles, article_blocks, vocabulary in both databases |
| | migrations table exists | Migration tracking table |
| **Frontend Build** | dist/index.html exists | File present |
| | Assets non-empty | dist/assets/ has files |
| **Dir Permissions** | Directories exist | All dirs present |
| | Owned by ubuntu | `stat -c %U` = ubuntu |
| **Nginx Proxy** | Site enabled | Symlink exists |
| | Config exists | sites-available/deepread present |

### 11.3 Output Format

```
[OK]     Check passed
[WARN]   Warning (non-blocking, review recommended)
[ERROR]  Failed (blocking, immediate action required)
```

---

## 12. Troubleshooting

### 12.1 PM2 Cannot Find deepread Process

**Symptom**: `pm2 list` empty or missing deepread, though you started it.

**Cause**: Previously used `sudo pm2` → created root PM2 daemon; ubuntu's PM2 daemon is separate.

**Fix**:

```bash
# 1. Confirm current user
whoami  # Must be ubuntu

# 2. Check root PM2
sudo pm2 list

# 3. If root has deepread, clean it
sudo pm2 stop deepread
sudo pm2 delete deepread

# 4. Restart as ubuntu
cd /opt/deepread/app
pm2 start deploy/ecosystem.config.cjs
pm2 save
```

### 12.2 Database Errors

**Symptom**: `SQLITE_CORRUPT`, `database disk image is malformed`, etc.

**Steps**:

```bash
# 1. Integrity check
sqlite3 /data/deepread/app.db "PRAGMA integrity_check;"
# Should output: ok

# 2. If corrupt, restore from backup
bash deploy/restore-db.sh

# 3. Check disk space
df -h /data
# Full disk causes write failures

# 4. Check permissions
ls -la /data/deepread/app.db
# Should be ubuntu:ubuntu 644
```

### 12.3 API Returns 500 / 502

**Steps**:

```bash
# 1. Check PM2 logs
pm2 logs deepread --lines 100

# 2. Test health endpoint
curl -v http://127.0.0.1:3000/api/health

# 3. Common causes
# - .env missing AUTH_* variables
# - Wrong DATABASE_PATH
# - Node version mismatch
# - Port 3000 occupied (ss -ltnp | grep :3000)
```

### 12.4 Frontend Assets 404

**Cause**: `npm run build` not run, build artifacts missing, or Nginx static config issue.

**Fix**:

```bash
# 1. Rebuild
cd /opt/deepread/app
npm run build

# 2. Verify artifacts
ls -la dist/assets/

# 3. Check Nginx proxy for /assets
sudo nginx -t && sudo systemctl reload nginx
```

### 12.5 Nginx 502 Bad Gateway

**Cause**: Upstream (127.0.0.1:3000) down or refusing connections.

**Fix**:

```bash
# 1. Verify backend running
pm2 show deepread
curl http://127.0.0.1:3000/api/health

# 2. Restart if down
pm2 restart deepread
```

---

## 13. Production Operations Standards

### 13.1 Recommended Operations (Standardized)

| Scenario | Recommended Command |
|----------|---------------------|
| **Code Update** | `bash deploy/update.sh` |
| **Database Backup** | `bash deploy/backup-db.sh` (systemd timer runs it daily at 03:00) |
| **Health Inspection** | `bash deploy/check.sh` (daily/weekly; reports backup timer + newest backup) |
| **Database Import** | `bash deploy/import-db.sh /path/to/db` |
| **Restore from Backup** | `bash deploy/restore-db.sh [--target guest]` |
| **Manual Migration** | `bash deploy/migrate.sh` |
| **View Logs** | `pm2 logs deepread` |
| **Reload App** | `pm2 reload deepread --update-env` |

### 13.2 Forbidden Operations (Red Lines)

| Forbidden | Consequence | Correct Alternative |
|-----------|-------------|---------------------|
| `sudo pm2 ...` | Creates root PM2 env; process invisible, autostart broken | `pm2 ...` (as ubuntu) |
| `sudo npm install` | node_modules owned by root; ubuntu can't write | `npm ci` (as ubuntu) |
| `sudo bash deploy/import-db.sh` | PM2 permission chaos; DB ownership wrong | `bash deploy/import-db.sh` (ubuntu) |
| `sudo bash deploy/update.sh` | Deps/build artifacts owned by root | `bash deploy/update.sh` (ubuntu) |
| `systemctl start/stop deepread` | Node app not managed by systemd directly | `pm2 start/stop/reload deepread` |
| Direct `cp` overwrite `app.db` | Corrupts WAL/SHM → DB corruption | `bash deploy/import-db.sh` or `restore-db.sh` |
| Edit `.env` without PM2 reload | Env vars not applied | `pm2 reload deepread --update-env` |
| Run `deploy/reset-db.sh` as routine maintenance | **Permanently deletes the production database**; see §13.4 | Back up with `backup-db.sh`; restore with `restore-db.sh` |

### 13.3 Change Management Guidelines

1. **All code changes via Git**: Commit → Push → Server `update.sh`
2. **All DB changes via Migrations**: `deploy/migrations/NNN-desc.sql` → auto-run by `migrate.sh`
3. **Secrets only in server `.env`**: Never commit to Git, permissions 600
4. **Regular audits**: Daily `check.sh` + backup log review
5. **Document major ops**: Record time, operator, reason for imports, restores, migrations

### 13.4 `deploy/reset-db.sh` — permanent database deletion (EXTREME CAUTION)

`deploy/reset-db.sh` is **not** a maintenance or recovery tool. It permanently deletes the configured production database (`DATABASE_PATH`, default `/data/deepread/app.db`) together with its `-wal` and `-shm` sidecars. All articles, vocabulary, highlights, tags, analysis caches and translation caches in that database are lost. It does **not** delete the Guest database, and it does **not** restore anything.

Behavior of the script as implemented (`deploy/reset-db.sh:1–70`):

| Step | Behavior |
|---|---|
| Pre-check | Warns if the `deepread` PM2 process is still running; it does **not** stop it for you |
| Confirmation 1 | Requires typing today's date in `YYYY-MM-DD` |
| Confirmation 2 | Requires typing the literal string `DELETE ALL DATA` |
| Safety copy | Writes `<BACKUP_ROOT>/pre-reset-<UTC stamp>.db` via plain `cp` (default `/data/deepread/backups`) |
| Deletion | `rm -f` the database and its `-wal` / `-shm` files |
| After deletion | The next application start re-creates an **empty** database; the administrator must be bootstrapped again |

Mandatory prerequisites before this script may be considered:

1. **A verified backup taken with the supported tool**: run `bash deploy/backup-db.sh` first and confirm `RESULT: OK` for **both** Admin and Guest databases. The script's own `cp` safety copy is a last resort, not a substitute for a verified online backup (it does not use SQLite's backup API and does not run `integrity_check`).
2. **A recorded rollback path**: note the exact `pre-reset-*.db` file path printed by the script and verify it with `node backend/scripts/verify-restore.js --database-path <file> --role admin` before proceeding.
3. **A maintenance window with the application stopped**: `pm2 stop deepread` first. Deleting a live WAL database is unsafe.
4. **Explicit authorization**: this is a destructive, irreversible operation. It must be approved and recorded (time, operator, reason) like any other major change.
5. **A plan to bootstrap an Administrator** after restart, because the reset removes all accounts.

If the goal is to replace data rather than erase it, use `bash deploy/import-db.sh /path/to/db` or `bash deploy/restore-db.sh <backup-file>` instead — both keep a rollback path and never leave the application without accounts.

---

## 14. HTTP/IP Environment Compatibility

### 14.1 Browser Secure Context Restrictions

When DeepRead is accessed via **HTTP + IP address** (e.g., `http://203.0.113.10`, a documentation-only address), the browser does **not** consider it a Secure Context. This affects the availability of certain Web Crypto APIs:

| API | Secure Context Required | HTTP + IP Available? |
|-----|------------------------|----------------------|
| `crypto.randomUUID()` | **Yes** | ❌ No |
| `crypto.getRandomValues()` | No | ✅ Yes |
| `crypto.subtle` | Yes | ❌ No |

### 14.2 Problem: `crypto.randomUUID()` Unavailable

In HTTP/IP deployments, calling `crypto.randomUUID()` directly throws:

```
TypeError: crypto.randomUUID is not a function
```

This breaks ID generation for articles, images, vocabulary, highlights, and other entities.

### 14.3 Solution: Unified ID Generator

The project provides **two unified ID generators** that work in all environments:

**Frontend** (`src/utils/id.js`):
```javascript
import { generateId } from '@/utils/id';

const id = generateId('article'); // 'article-l1x2k3-abc123def456'
```

**Backend** (`backend/server.js`):
```javascript
function generateId(prefix = 'id') {
  try {
    const bytes = crypto.randomBytes(16); // Node.js always available
    return `${prefix}-${Date.now().toString(36)}-${bytes.toString('hex')}`;
  } catch {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}
```

### 14.4 Fallback Strategy

| Environment | Method Used |
|-------------|-------------|
| HTTPS / localhost | `crypto.randomUUID()` (if available) or `crypto.getRandomValues()` |
| HTTP + IP | `crypto.getRandomValues()` (if available) or `Math.random()` |
| Node.js (backend) | `crypto.randomBytes()` (always available) |

**All fallbacks include**:
- Timestamp (base36 encoded)
- Cryptographically strong randomness (when available)
- Fallback to `Math.random()` with sufficient entropy

### 14.5 Migration Guide for New Code

| ❌ Don't Use | ✅ Use Instead |
|--------------|----------------|
| `crypto.randomUUID()` | `generateId(prefix)` |
| `crypto.randomUUID()` | `createId(prefix)` (alias) |
| `uuid.v4()` | `generateId(prefix)` |

### 14.6 Verification

The deployment check script validates no direct `crypto.randomUUID()` usage:

```bash
bash deploy/check.sh
# Includes check: "No direct crypto.randomUUID usage"
```

---

## 15. Mihomo External Image Proxy

### 15.1 Why a Proxy is Needed

DeepRead's article editor supports pasting web content with images. When users paste articles from foreign websites (e.g., BBC, NYTimes, GitHub), the images are hosted on external CDNs. Due to:

- **Geo-blocking**: Many foreign CDNs block Chinese IPs
- **CORS restrictions**: Browsers block direct image downloads from different origins
- **Hotlink protection**: Some sites require referrer headers

The Node.js backend **must download these images server-side** and save them to local storage (`/uploads/articles/`). Without a proxy, downloads from foreign IPs often timeout or fail.

> **Current implementation verification**: Remote image downloads are implemented by `backend/remote-image-guard.js` — which parses all DNS records, verifies that they are all public IP addresses, and then uses a custom Undici connector to establish a connection to the verified IP address, whilst verifying redirects at each hop (up to three hops) to prevent DNS rebinding. This implementation **does not read** the `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` settings in the PM2 configuration; once `IMAGE_DOWNLOAD_PROXY` is set, downloads will immediately return `PROXY_NOT_SUPPORTED` and be disabled (`backend/remote-image-guard.js:388–397`). Consequently, the Mihomo proxy chain described in the following section relates to a historical deployment environment and does not represent the current image download path; the actual impact of proxy variables in a production environment remains to be verified and must be confirmed through on-site testing.

### 15.2 Image Download Flow

```
User pastes web article
       ↓
Frontend extracts <img> tags
       ↓
For each image:
  - data: URL → direct upload
  - http(s): URL → POST /api/articles/images/from-url
       ↓
Backend fetches via SSRF-guarded fetch (pinned public IP)
       ↓
Foreign CDN (direct connection; HTTP_PROXY vars are NOT used)
       ↓
Image processed (sharp → WebP)
       ↓
Saved to /uploads/articles/
       ↓
Return local URL to frontend
```

### 15.3 Mihomo Configuration

| Setting | Value |
|---------|-------|
| **HTTP Proxy Port** | 7890 |
| **SOCKS5 Port** | 7891 |
| **Mixed Port** | 7892 |
| **Config Directory** | `/etc/mihomo/` |
| **GeoIP Database** | `/etc/mihomo/geoip.metadb` |
| **Systemd Service** | `mihomo.service` |
| **Bind Address** | `127.0.0.1` (localhost only) |

### 15.4 Environment Variables

The PM2 ecosystem config (`deploy/ecosystem.config.cjs`) sets both uppercase and lowercase variants for maximum compatibility:

```javascript
env: {
  HTTP_PROXY: 'http://127.0.0.1:7890',
  HTTPS_PROXY: 'http://127.0.0.1:7890',
  ALL_PROXY: 'http://127.0.0.1:7890',
  http_proxy: 'http://127.0.0.1:7890',
  https_proxy: 'http://127.0.0.1:7890',
  all_proxy: 'http://127.0.0.1:7890',
}
```

**Why both cases?**
- Node.js `fetch()` and `axios` use uppercase
- Some tools (curl, wget, git) use lowercase
- `ALL_PROXY` / `all_proxy` catches all protocols

### 15.5 Verification Commands

```bash
# Check Mihomo service
systemctl status mihomo

# Test proxy manually
curl -x http://127.0.0.1:7890 -I https://ichef.bbci.co.uk/news/

# Full deployment check (includes proxy test)
bash deploy/check.sh
```

Expected output from `check.sh`:
```
[OK]  Mihomo binary installed
[OK]  Mihomo service active
[OK]  Mihomo config exists
[OK]  Mihomo geoip exists
[OK]  Proxy connectivity (BBC test)
```

### 15.6 Troubleshooting

| Symptom | Cause | Solution |
|---------|-------|----------|
| `systemctl is-active mihomo` fails | Config error | Check `journalctl -u mihomo -n 50` |
| Proxy test times out | No proxy configured | Add proxy servers to `/etc/mihomo/config.yaml` |
| Image download fails with "connection refused" | Mihomo not running | `sudo systemctl restart mihomo` |
| `check.sh` shows proxy fail but mihomo is active | Wrong port | Verify `port: 7890` in config.yaml |
| PM2 app doesn't use proxy | Env not applied | `pm2 reload deepread --update-env` |

**Adding Proxy Servers:**
Edit `/etc/mihomo/config.yaml` and add your proxy servers under `proxies:`:
```yaml
proxies:
  - name: "my-proxy"
    type: ss
    server: 1.2.3.4
    port: 443
    cipher: aes-256-gcm
    password: "your-password"

proxy-groups:
  - name: "PROXY"
    type: select
    proxies:
      - my-proxy
      - DIRECT
```
Then restart: `sudo systemctl restart mihomo`

---

## Appendix: Quick Reference Card

```bash
# ========== DEPLOY ==========
git clone git@github.com:Lisappelduvide/deep-read.git /tmp/dr && bash /tmp/dr/deploy/install.sh

# ========== UPDATE ==========
bash deploy/update.sh

# ========== DATABASE ==========
bash deploy/backup-db.sh           # Backup
bash deploy/import-db.sh /tmp/db   # Import
bash deploy/restore-db.sh          # Restore
bash deploy/migrate.sh             # Migrate

# ========== PM2 ==========
pm2 status
pm2 logs deepread
pm2 reload deepread --update-env
pm2 save

# ========== NGINX ==========
sudo nginx -t
sudo systemctl reload nginx

# ========== CHECK ==========
bash deploy/check.sh
```

---

**End of Document**  
For questions, refer to script sources or contact the maintainer.
