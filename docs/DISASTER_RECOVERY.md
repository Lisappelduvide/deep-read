# DeepRead 灾难恢复手册（数据库 + uploads）

> 适用范围：生产环境 `/opt/deepread/app`，数据目录 `/data/deepread`。
> 本文是 **恢复操作手册**，不是"备份成功 = 灾难恢复完成"的证明。数据库备份与 uploads 文件备份是两条独立链路，必须分别验证、分别恢复。

---

## 0. 术语与边界（务必先读）

| 概念 | 含义 | 是否由本项目脚本覆盖 |
|---|---|---|
| 数据库备份 | `admin-<stamp>.db` 与 `guest-<stamp>.db` 两个 SQLite 文件 | 是（`deploy/backup-db.sh` → `backend/scripts/backup.js`） |
| uploads 文件备份 | `/data/deepread/uploads` 下的图片/缩略图 | **否**，需单独的文件备份（`rsync`/`tar`） |
| Admin DB 恢复 | 只替换 `app.db` | 是（`deploy/restore-db.sh --target admin`） |
| Guest DB 恢复 | 只替换 `guest.db` | 是（`deploy/restore-db.sh --target guest`） |
| 双库联合恢复 | 依次恢复 Admin 与 Guest | **否（非原子）**，需人工执行两次并复核 |

三个必须牢记的事实：

1. **数据库备份不包含 uploads。** 只恢复数据库会让图片引用指向不存在的文件（图片 404）。
2. **Admin DB 与 Guest DB 是两个独立文件，没有跨库事务。** 一次备份运行中两库在不同毫秒被复制，不是同一事务快照；恢复一次只作用于一个库。
3. **Guest 开关 `guest_access_settings.is_active` 在 Admin DB，Guest 业务数据在 Guest DB。** 单库恢复不会联动另一库，恢复后必须人工复核开关（见 §7）。

---

## 1. 备份目录与命名规则

生产默认目录：`/data/deepread/backups`（权限 `700`，文件 `600`）。

| 文件模式 | 产生者 | 参与保留裁剪 | 说明 |
|---|---|---|---|
| `admin-YYYYMMDDTHHMMSSmmmZ.db` | 周期备份 | 是 | Admin 库周期备份，毫秒级时间戳 |
| `guest-YYYYMMDDTHHMMSSmmmZ.db` | 周期备份 | 是 | Guest 库周期备份 |
| `admin-...-1.db` / `guest-...-1.db` | 同毫秒碰撞 | **否** | 极低概率，永不被裁剪 |
| `safety/pre-restore-<stamp>.db` | 恢复前安全快照 | 否 | 每次恢复自动生成，绝不自动删除 |
| `pre-import-<stamp>.db` | 导入脚本 | 否 | 历史导入快照 |
| `app-<stamp>.db` | 旧版/历史备份 | 否 | 兼容旧命名 |

命名是**辅助识别**，不是恢复的硬性门槛：恢复脚本只根据 `admin-` / `guest-` / `app-` 前缀判断标签；无前缀的自定义文件名被视为操作员自担责任（见 §11 限制）。

查看最新备份：

```bash
ls -lt /data/deepread/backups/admin-*.db | head -5
ls -lt /data/deepread/backups/guest-*.db | head -5
```

---

## 2. Admin DB 与 Guest DB 的备份对应关系

一次 `bash deploy/backup-db.sh`（或 `systemctl start deepread-backup.service`）会**同时**生成一对文件：

```
admin-20261203T030000123Z.db   ← 来自 /data/deepread/app.db
guest-20261203T030000145Z.db   ← 来自 /data/deepread/guest.db
```

- 两个时间戳**可能相差几毫秒到几秒**，属于正常现象；它们不是同一事务快照。
- 做双库联合恢复时，应选择**同一次运行**生成的两个文件（时间戳最接近的一对），并在记录中写明两个文件名。
- 备份脚本只有在**两库都成功**时才输出 `RESULT: OK`；任一库失败即 `RESULT: FAILED` 且退出码非 0。看到 `RESULT: FAILED` 时不得把已生成的单库文件当作完整备份集使用。

---

## 3. 恢复前检查

在**任何**恢复动作之前逐项确认：

1. **确认故障范围**：是 Admin 数据损坏、Guest 数据损坏，还是两者都损坏？只恢复受影响的那一个库，避免不必要的时点回退。
2. **确认应用已停止或可停止**：`pm2 status deepread`。恢复脚本默认会拒绝在 `127.0.0.1:3000` 仍有监听时运行；`deploy/restore-db.sh` 会先 `pm2 stop`。
3. **确认备份文件存在且可读**：
   ```bash
   ls -l /data/deepread/backups/admin-<stamp>.db
   node backend/scripts/verify-restore.js --database-path /data/deepread/backups/admin-<stamp>.db --role admin
   ```
   退出码 `0` 且 `RESULT: OK` 才继续；非 0 时换一个备份或停止。
4. **确认标签匹配**：`admin-*` 只能恢复到 Admin，`guest-*` 只能恢复到 Guest。脚本会拒绝交叉恢复。
5. **确认磁盘空间**：恢复会在目标目录临时写入一份完整副本，并在 `backups/safety/` 再写一份快照。至少预留"两份数据库大小"的空间。
6. **确认 uploads 现状**：数据库恢复不会恢复图片。记录当前 `uploads` 是否需要同步回滚（见 §10）。

---

## 4. 恢复前安全快照确认

`backend/scripts/restore.js` 在替换目标库之前会自动：

1. 对当前库执行 `PRAGMA wal_checkpoint(TRUNCATE)`；
2. 用 SQLite 在线备份 API 写 `backups/safety/pre-restore-<stamp>.db`；
3. 对快照执行 `integrity_check`，失败则中止整个恢复（目标库保持原状）。

恢复日志会打印：

```
[restore] safety snapshot: /data/deepread/backups/safety/pre-restore-20261203T031500456Z.db
[restore] rollback snapshot: /data/deepread/backups/safety/pre-restore-20261203T031500456Z.db
```

**操作员必须记录该路径**（写入 §13 模板）。这是恢复失败时唯一的自动/手动回滚依据。

> 目标库不存在（首次部署）时不会生成快照，这是预期行为。

---

## 5. 单库恢复操作

### 5.1 Admin DB

```bash
cd /opt/deepread/app
bash deploy/restore-db.sh /data/deepread/backups/admin-<stamp>.db --target admin
# 交互式选择（不传文件名）：
bash deploy/restore-db.sh --target admin
```

脚本会：停止 PM2 → 校验源 → 安全快照 → 分阶段替换 → 清理陈旧 `-wal/-shm` → 重启 PM2 → 轮询 `/api/health`。

### 5.2 Guest DB

```bash
cd /opt/deepread/app
bash deploy/restore-db.sh /data/deepread/backups/guest-<stamp>.db --target guest
```

### 5.3 恢复后立即执行的健康检查（见 §8）

```bash
node backend/scripts/verify-restore.js --database-path /data/deepread/app.db --role admin
node backend/scripts/verify-restore.js --database-path /data/deepread/guest.db --role guest
```

---

## 6. 双库联合恢复操作顺序

**本项目的 CLI 不支持原子化双库恢复。** 双库恢复 = 两次独立的单库恢复，中间任何失败都会让两库处于不同时间点。请严格按下列顺序人工执行：

1. **选定同一备份集**：同一次备份运行生成的 `admin-<stampA>.db` 与 `guest-<stampB>.db`，记录两个文件名。
2. **先验证两个备份**（在动生产库之前）：
   ```bash
   node backend/scripts/verify-restore.js --database-path /data/deepread/backups/admin-<stampA>.db --role admin
   node backend/scripts/verify-restore.js --database-path /data/deepread/backups/guest-<stampB>.db --role guest
   ```
   **两个都 `RESULT: OK` 才继续。** 任一失败则停止，不要只恢复其中一个。
3. **先恢复 Admin DB**（账号、权限、Guest 开关所在）：
   ```bash
   bash deploy/restore-db.sh /data/deepread/backups/admin-<stampA>.db --target admin
   ```
   记录安全快照路径，确认 `/api/health` 正常。
4. **再恢复 Guest DB**：
   ```bash
   bash deploy/restore-db.sh /data/deepread/backups/guest-<stampB>.db --target guest
   ```
   记录安全快照路径，确认 `/api/health` 正常。
5. **复核 Guest 开关**（§7），并根据需要人工修正。
6. **记录两次恢复的两个安全快照路径**。若第 4 步失败，可按 §11 回滚 Guest；若需要整体回退到恢复前状态，分别用两个安全快照回滚 Admin 与 Guest。

> 为什么先 Admin 后 Guest：Admin 承载账号与开关，先恢复可保证应用能启动、账号可用；Guest 业务数据随后对齐。顺序本身不提供原子性，失败仍可能造成两库时点不一致。

---

## 7. Guest 开关人工复核（R7-1 策略）

设计事实：

- `guest_access_settings.is_active` 在 **Admin DB**；
- Guest 文章/词汇在 **Guest DB**；
- 单库恢复**不会**修改另一库，也**不会**自动对齐开关。

因此：

| 刚恢复的库 | 开关来自哪里 | 必须做什么 |
|---|---|---|
| 仅 Admin | 来自被恢复的 Admin 备份 | 检查开关是否符合当前 Guest 数据预期 |
| 仅 Guest | 仍来自当前 Admin（未变） | 检查开关是否与刚恢复的 Guest 数据匹配 |
| Admin + Guest | Admin 备份 | 两库都恢复后复核一次 |

复核方法（只读）：

```bash
node backend/scripts/verify-restore.js --database-path /data/deepread/app.db --role admin
# 或直接查看诊断：应用启动后 check.sh 会在“开关关闭但仍有 Guest 文章”时告警
bash deploy/check.sh
```

`getGuestStateDiagnostics()` 只能发现两类错配：

- 开关开启但 Guest 无登录账号 → `Guest access is enabled but no Guest login is configured.`
- 开关关闭但仍有 Guest 文章 → `Guest access is disabled while Guest articles still exist.`

**它无法发现"开关与数据都存在、但数据来自旧时点"的错配**（见 §11）。出现告警时，由运维决定：修正开关、补齐登录账号，或回滚到与数据匹配的备份。

---

## 8. 恢复后数据库健康检查

`node backend/scripts/verify-restore.js` 分三层报告，**不能只看 `integrity_check = ok`**：

| 层 | 检查内容 | 失败含义 |
|---|---|---|
| structural | `integrity_check`、核心表、必需字段、`foreign_key_check`、Admin/Guest 结构差异、WAL/SHM 状态 | 文件或结构不可用 |
| business | 核心表行数、文章↔blocks 关联、词汇引用、图片/缩略图引用、归属与命名空间隔离 | 文件能打开，但业务数据不完整/串库 |
| application | 应用实际读取路径（文章列表、blocks JOIN、账号读取、按 owner 过滤） | 应用无法正常使用 |

```bash
# 人类可读摘要
node backend/scripts/verify-restore.js --database-path /data/deepread/app.db --role admin
# JSON（便于记录/比对）
node backend/scripts/verify-restore.js --database-path /data/deepread/guest.db --role guest --json
```

退出码：`0` = 三层全部通过；`1` = 存在结构性/业务性/可用性错误。警告（warning）不导致失败，但必须阅读。

预期结构差异（**符合设计，不是缺陷**）：

- Admin 有 `guest_access_settings`；Guest 没有。
- Admin 的 `articles` 有 `user_id`、`auth_users` 有 `role/is_active`；Guest 不运行迁移 001/002，通常没有这些列。

---

## 9. 恢复后业务级验证

健康检查通过后，至少人工确认：

1. **账号可登录**：Admin 账号、Guest 账号（若启用）能正常登录。
2. **文章数量与关键记录**：抽查若干文章标题、更新时间、归属用户；与恢复前基线（备份时记录的行数）对比。
3. **文章正文与 blocks**：打开一篇含图片的文章，确认段落与图片顺序正确。
4. **缩略图引用**：列表页缩略图能显示（若 uploads 已同步）。
5. **词汇数据**：抽查生词本条目与所属文章。
6. **数据隔离**：Admin 账号看不到 Guest 文章，反之亦然。

自动化辅助：R8 定向测试 `backend/test/recovery-verification.test.js` 与 `recovery-drill.test.js` 在临时库上完整演练了上述业务断言，可作为验收基准。

---

## 10. uploads 图片文件恢复注意事项

**数据库备份不包含 uploads。** 数据库恢复后：

- 若 uploads 未受影响：无需操作，图片引用与文件仍然匹配。
- 若 uploads 也丢失/损坏：必须从**独立文件备份**恢复，且尽量恢复到与数据库备份**接近的时点**。

独立文件备份建议（需自行建立，本项目未内置）：

```bash
# 备份（示例）
rsync -a --delete /data/deepread/uploads/ /backup/deepread-uploads/
# 恢复（示例，先停应用）
pm2 stop deepread
rsync -a --delete /backup/deepread-uploads/ /data/deepread/uploads/
pm2 start deepread
```

注意：

- uploads 路径必须与 `.env` 的 `UPLOADS_PATH`、Nginx `alias` 指向同一目录（默认 `/data/deepread/uploads`）。
- 数据库里的图片 URL 形如 `/api/media/users/<id>/articles/<articleId>/<name>.webp` 与 `/api/media/guest/<id>/...`；文件缺失时接口返回 404，不会导致数据库损坏。
- 恢复 uploads 后检查权限：目录属 `ubuntu:ubuntu`，不应对 world 可写。

---

## 11. 恢复失败时的回滚操作

### 11.1 自动回滚（已内置）

`restore.js` 在替换后失败（完整性、健康检查、`--health-url`）时自动回滚：

- 删除新文件、还原 `<db>.displaced-<stamp>`；
- 回滚失败会打印 `ROLLBACK FAILED` 并给出 `safety snapshot` 路径。

`deploy/restore-db.sh` 在重启后 `/api/health` 失败时，会从日志解析 `rollback snapshot:` 并自动二次恢复该快照。

### 11.2 手动回滚

若自动回滚未生效，用安全快照手动恢复（快照就是一份完整数据库）：

```bash
pm2 stop deepread
node backend/scripts/restore.js /data/deepread/backups/safety/pre-restore-<stamp>.db \
  --target admin --database-path /data/deepread/app.db \
  --backup-dir /data/deepread/backups --force
pm2 start deepread
curl -sf http://127.0.0.1:3000/api/health
```

对 Guest 同理，`--target guest --database-path /data/deepread/guest.db`。

> 安全快照不会被保留策略删除，可长期用于回滚。

### 11.3 已知限制

1. **非原子双库**：双库恢复中途失败，两库可能处于不同时点；需分别用两个安全快照回滚。
2. **无前缀文件名不被拒绝**：`restore.js` 只按 `admin-/guest-/app-` 前缀判断标签，自定义文件名视为操作员自担责任。误用时脚本不会拦截。
3. **`restore-db.sh` 需要交互确认**（输入 `yes`），非 TTY 自动化环境会直接退出，这是有意的防误操作设计。
4. **诊断无法发现"同态错配"**：开关开启、登录存在、文章存在，但 Guest 数据来自旧备份——诊断不会告警，只能靠运维记录备份时点判断。

---

## 12. 恢复完成后的应用启动检查

```bash
pm2 status deepread
pm2 logs deepread --lines 50
curl -sf http://127.0.0.1:3000/api/health && echo OK
bash deploy/check.sh
```

确认：

- PM2 进程 `online`，无崩溃重启循环；
- `/api/health` 返回 200；
- `check.sh` 的数据库、备份、清理段无 FAIL；
- 日志无 `SQLITE_CORRUPT`、`database is locked`、`no such table` 等错误。

---

## 13. 恢复操作记录模板

每次恢复（含演练）填写并存档：

```
恢复记录
========
日期时间：
操作人：
故障描述：

恢复类型：        [ ] 单库 Admin   [ ] 单库 Guest   [ ] 双库联合
备份文件 Admin：  admin-________________.db   SHA256：____________
备份文件 Guest：  guest-________________.db   SHA256：____________
备份时点（来自文件名/记录）：

恢复前安全快照：
  Admin：safety/pre-restore-____________.db
  Guest：safety/pre-restore-____________.db

恢复前基线（行数）：
  articles=____ blocks=____ vocabulary=____ auth_users=____
恢复后核对（行数）：
  articles=____ blocks=____ vocabulary=____ auth_users=____

健康检查结果：
  Admin verify-restore：structural=____ business=____ application=____
  Guest verify-restore：structural=____ business=____ application=____
  /api/health：________
  check.sh：________

Guest 开关复核：is_active=____  与 Guest 数据是否匹配：____
uploads 是否同步：________

异常与处置：
回滚（如有）：使用快照 ________，结果 ________
```

---

## 14. 定期恢复演练建议

1. **频率**：至少每季度一次；重大升级/迁移前后各一次。
2. **环境**：在隔离环境或临时目录执行，**不要在生产库上做破坏性演练**。本地可用 R8 测试作为基线：
   ```bash
   node --test backend/test/recovery-verification.test.js
   node --test backend/test/recovery-drill.test.js
   node --test backend/test/guest-state-mismatch.test.js
   ```
3. **演练内容**：备份 → 记录基线 → 人为删改数据 → 分别恢复 Admin/Guest → 三层健康检查 → 业务比对 → Guest 开关复核 → 记录。
4. **验收标准**：三层检查全部通过、关键行数与备份基线一致、文章↔blocks 关联完整、两库数据不串、恢复后应用可登录可读文。
5. **演练后**：清理临时目录，确认未触碰生产库与 uploads，更新本手册中发现的偏差。

---

## 附：快速命令卡

```bash
# 备份（双库）
bash deploy/backup-db.sh

# 恢复单库
bash deploy/restore-db.sh /data/deepread/backups/admin-<stamp>.db --target admin
bash deploy/restore-db.sh /data/deepread/backups/guest-<stamp>.db --target guest

# 恢复后三层健康检查
node backend/scripts/verify-restore.js --database-path /data/deepread/app.db   --role admin
node backend/scripts/verify-restore.js --database-path /data/deepread/guest.db --role guest

# 应用健康
curl -sf http://127.0.0.1:3000/api/health && echo OK
bash deploy/check.sh
```
