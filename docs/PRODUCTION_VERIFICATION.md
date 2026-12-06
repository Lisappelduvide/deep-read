# 生产环境待验证清单（R8-6）

> 本清单列出**本地环境无法验证**的项目。本地已完成的代码检查、单元测试与临时库演练**不能替代**下列生产验证。每一项都必须由运维在生产服务器上按命令执行并记录实际结果；未执行前，不得声称该项"已通过"。

**前置约束**

- 本文只提供命令与预期结果，**不代表已连接生产、已读取生产库或已修改生产配置**。
- 所有命令以 `ubuntu` 用户执行，**禁止 `sudo` 操作数据库/备份**（systemd 单元除外）。
- 涉及"停止/启动应用"的项，应在维护窗口执行。
- 数据库真实恢复演练**只能在隔离环境**进行，禁止在生产库上做破坏性演练。

---

## 1. 备份定时器（backup timer）

```bash
# 是否安装、是否启用、下次触发时间
systemctl list-timers deepread-backup.timer --all
systemctl is-enabled deepread-backup.timer
systemctl is-active deepread-backup.timer

# 最近一次运行结果
systemctl status deepread-backup.service --no-pager
journalctl -u deepread-backup.service -n 100 --no-pager

# 手动触发一次（维护窗口）
sudo systemctl start deepread-backup.service
journalctl -u deepread-backup.service -n 50 --no-pager
```

**预期**

- `is-enabled` = `enabled`；`is-active` = `active`；
- `list-timers` 显示 `NEXT` 为次日 03:00 左右（`RandomizedDelaySec=60`，允许 0–60 秒抖动）；
- 服务日志包含 `[backup] RESULT: OK admin=... guest=...`；
- 备份目录新增一对 `admin-*` / `guest-*` 文件。

**失败判据**：`RESULT: FAILED`、退出码非 0、只生成单库文件、或 `NEXT` 为 `n/a`。

---

## 2. 清理定时器（cleanup timer）

```bash
systemctl list-timers deepread-cleanup.timer --all
systemctl is-enabled deepread-cleanup.timer
systemctl is-active deepread-cleanup.timer
journalctl -u deepread-cleanup.service -n 100 --no-pager

# 只读预演（不删除任何文件）
cd /opt/deepread/app
UPLOADS_PATH=/data/deepread/uploads node backend/cleanupUploads.js --dry-run
```

**预期**

- `is-enabled` = `enabled`；`is-active` = `active`；
- `NEXT` 为次日 03:30 左右（在备份之后）；
- dry-run 输出 `scanned / wouldDelete / skippedReferenced / skippedRecent / failed` 统计，且 `deleted = 0`（dry-run 不删除）；
- 真实运行日志有汇总行，`failed = 0`。

**失败判据**：timer 未启用、`NEXT` 为 `n/a`、脚本报路径不存在、或误删被引用文件（`skippedReferenced` 异常为 0 且文件消失）。

---

## 3. Linux 文件权限（backups / uploads）

```bash
stat -c '%a %U:%G %n' /data/deepread /data/deepread/backups /data/deepread/uploads
stat -c '%a %U:%G %n' /data/deepread/backups/*.db | head -10
stat -c '%a %U:%G %n' /data/deepread/backups/safety/*.db 2>/dev/null | head -10
```

**预期**

| 路径 | 权限 | 属主 |
|---|---|---|
| `/data/deepread` | `755` 或 `750` | `ubuntu:ubuntu` |
| `/data/deepread/backups` | `700` | `ubuntu:ubuntu` |
| `/data/deepread/backups/*.db` | `600` | `ubuntu:ubuntu` |
| `/data/deepread/backups/safety/` | `700` | `ubuntu:ubuntu` |
| `/data/deepread/backups/safety/*.db` | `600` | `ubuntu:ubuntu` |
| `/data/deepread/uploads` | `755`（Nginx 需读） | `ubuntu:ubuntu` |

**失败判据**：备份文件出现 group/world 可读（`640`/`644`/`755`），或 backups 目录不是 `700`。

---

## 4. 备份安全快照权限

```bash
ls -la /data/deepread/backups/safety/
stat -c '%a %n' /data/deepread/backups/safety
```

**预期**

- 目录 `700`；每个 `pre-restore-*.db` 文件 `600`；
- 至少存在最近一次恢复生成的快照（若从未恢复过，目录可能为空或不存在，属正常）。

**失败判据**：快照文件可被其他用户读取。

---

## 5. 优雅关闭（真实 SIGTERM）

```bash
# 观察 PM2 停止时是否走优雅关闭（不是被强杀）
pm2 stop deepread
pm2 logs deepread --lines 30 --nostream
pm2 status deepread

# 重新启动
pm2 start deepread
```

**预期**

- 日志出现关闭相关输出（如 `[shutdown] received SIGTERM` / 正在排空请求），随后进程在 `kill_timeout=6000ms` 内退出；
- `pm2 status` 显示 `stopped`，不是 `errored`；
- 重启后 `/api/health` 返回 200。

**失败判据**：日志无关闭信息、进程被 `SIGKILL`（PM2 记录 `stopped` 前出现强制杀）、或重启后健康检查失败。

> 本地限制：Windows 上 `child.kill(SIGTERM)` 走 `TerminateProcess`，无法验证真实信号投递；只能在此项确认。

---

## 6. UPLOADS_PATH（PM2 实际运行环境变量）

```bash
pm2 describe deepread | grep -iE 'UPLOADS_PATH|DATABASE_PATH|GUEST_DATABASE_PATH|PORT'
pm2 env <PM2_APP_ID> | grep -E 'UPLOADS_PATH|DATABASE_PATH|GUEST_DATABASE_PATH'
```

或读取 `ecosystem.config.cjs` 与实际 `.env`：

```bash
grep -E 'UPLOADS_PATH|DATABASE_PATH|GUEST_DATABASE_PATH' /opt/deepread/app/.env
grep -nE 'UPLOADS_PATH|DATABASE_PATH|GUEST_DATABASE_PATH' /opt/deepread/app/deploy/ecosystem.config.cjs
```

**预期**

- `UPLOADS_PATH=/data/deepread/uploads`；
- `DATABASE_PATH=/data/deepread/app.db`；
- `GUEST_DATABASE_PATH=/data/deepread/guest.db`；
- 三者与实际目录一致。

**失败判据**：`UPLOADS_PATH` 缺失（应用会退回 `<app>/uploads`，与 Nginx 不一致）、或指向其他目录。

---

## 7. Nginx `/uploads/` 代理方式与 UPLOADS_PATH 一致性

**Nginx alias 红线**：当前架构中 `/uploads/` **必须**由 Nginx 反代到 Node，由 Node 完成会话、身份归属与数据库引用三重校验（`backend/server.js:2156–2252`、`2201–2252`）；**禁止**使用 `alias` / `root` 直接静态暴露（会绕过归属校验，任何知道 URL 的匿名访问者都能读取他人图片）。权威配置为 `deploy/nginx.conf:29–36`。

```bash
# 必须看到 /uploads/ 的 proxy_pass 指向 127.0.0.1:3000，且该 location 内没有 alias/root
nginx -T 2>/dev/null | grep -nE -A8 'location /uploads/'

# Node 实际使用的媒体根目录
grep -E '^UPLOADS_PATH=' /opt/deepread/app/.env
pm2 describe deepread | grep -i UPLOADS_PATH
```

**预期**

- `/uploads/` location 中存在 `proxy_pass http://127.0.0.1:3000`；
- 该 location **没有** `alias` 或 `root` 指令；
- `.env` 与 PM2 运行环境中的 `UPLOADS_PATH=/data/deepread/uploads`，与磁盘目录一致。

**失败判据**：`/uploads/` 使用 `alias` / `root` 直接静态服务（安全红线）；或 `UPLOADS_PATH` 缺失 / 指向其他目录，导致媒体路由按错误根目录查找而返回 404。

---

## 8. 数据库恢复（仅在隔离环境演练）

**禁止在生产库上执行破坏性演练。** 在隔离主机或临时目录进行：

```bash
# 隔离目录（示例）
WORK=$(mktemp -d)
cp /data/deepread/backups/admin-<stamp>.db "$WORK/app.db"
cp /data/deepread/backups/guest-<stamp>.db "$WORK/guest.db"

# 三层健康检查（只读）
node backend/scripts/verify-restore.js --database-path "$WORK/app.db"   --role admin
node backend/scripts/verify-restore.js --database-path "$WORK/guest.db" --role guest

# 真实恢复演练（目标为隔离副本，绝不指向生产路径）
node backend/scripts/restore.js "$WORK/app.db" --target admin \
  --database-path "$WORK/restored-admin.db" --backup-dir "$WORK/backups" --force
node backend/scripts/verify-restore.js --database-path "$WORK/restored-admin.db" --role admin
rm -rf "$WORK"
```

**预期**

- 两个 `verify-restore` 均 `RESULT: OK`，退出码 0；
- 恢复演练生成安全快照（目标不存在时无快照，属正常）；
- 恢复后可读、行数与备份一致。

**失败判据**：任一层 FAILED、恢复报错、或恢复后行数与备份不符。

> 本地已在 `os.tmpdir()` 完成等价的真实脚本演练（R8-3），但生产路径/权限/磁盘仍需此步确认。

---

## 9. sqlite3 CLI 只读巡检（可选）

若生产安装了 `sqlite3` CLI，可做只读巡检（**只读，不加写操作**）：

```bash
sqlite3 -readonly /data/deepread/app.db "PRAGMA integrity_check;"
sqlite3 -readonly /data/deepread/app.db "PRAGMA foreign_key_check;"
sqlite3 -readonly /data/deepread/app.db "SELECT COUNT(*) FROM articles;"

sqlite3 -readonly /data/deepread/guest.db "PRAGMA integrity_check;"
sqlite3 -readonly /data/deepread/guest.db "SELECT COUNT(*) FROM articles;"
```

**预期**：`integrity_check` 输出 `ok`；`foreign_key_check` 无输出；计数与业务预期一致。

**说明**：本项目健康检查使用 `better-sqlite3`，不依赖该 CLI；未安装时可跳过，以 `verify-restore.js` 结果为准。

---

## 10. 汇总记录表

| # | 检查项 | 命令要点 | 预期 | 实际 | 通过 |
|---|---|---|---|---|---|
| 1 | backup timer | `systemctl list-timers deepread-backup.timer` | enabled/active，03:00 触发，`RESULT: OK` | | |
| 2 | cleanup timer | `systemctl list-timers deepread-cleanup.timer` | enabled/active，03:30 触发，`failed=0` | | |
| 3 | 文件权限 | `stat -c '%a %n' ...` | backups 700、db 600 | | |
| 4 | 快照权限 | `ls -la backups/safety` | 目录 700、文件 600 | | |
| 5 | 优雅关闭 | `pm2 stop deepread` + 日志 | 走 SIGTERM，非强杀 | | |
| 6 | UPLOADS_PATH | `pm2 describe` / `.env` | `/data/deepread/uploads` | | |
| 7 | Nginx `/uploads/` 代理 | `nginx -T \| grep -A8 'location /uploads/'` | 有 `proxy_pass`，无 `alias`/`root`；UPLOADS_PATH 一致 | | |
| 8 | 隔离恢复演练 | 临时目录 + `restore.js` | 三层 OK，行数一致 | | |
| 9 | sqlite3 巡检（可选） | `sqlite3 -readonly ...` | `ok`，无 FK 违规 | | |

> 未执行的项目在"实际"列写 `未执行`，不得留空或写"通过"。
