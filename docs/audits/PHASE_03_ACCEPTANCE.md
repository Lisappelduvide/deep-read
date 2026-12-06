# DeepRead 阶段 03 — 总体验收与阶段冻结记录

> 文档性质：**成果归档与阶段冻结**。本文只整理阶段 03 四批已完成的实施报告，不重新开展代码审计，不重复执行测试，不修改任何代码、配置、数据库或迁移文件。
>
> 证据来源（均为本仓库内既有文件，未新增审计结论）：
> - `.workbuddy-ai/audit-reports/S3-data-integrity-audit.md`（阶段 03 只读审计，问题清单来源）
> - `.workbuddy-ai/audit-reports/S3-batch1-implementation.md`（R1 / R2 / R5）
> - `.workbuddy-ai/audit-reports/S3-batch2-implementation.md`（R3 / R4）
> - `.workbuddy-ai/audit-reports/S3-batch3-implementation.md`（R6 / R7）
> - `.workbuddy-ai/audit-reports/S3-batch4-implementation.md`（R8）
> - `docs/DISASTER_RECOVERY.md`、`docs/PRODUCTION_VERIFICATION.md`（R8-5 / R8-6 产物）
>
> 归档时间：2026-12-03（GMT+8）。归档时未执行任何测试、备份、恢复或 Git 写操作。

---

## 1. 阶段概况

### 1.1 阶段目标

阶段 03 的目标是消除审计发现的**数据完整性与恢复机制**缺陷，使系统在正常路径、异常中断路径和运维恢复路径下都不产生静默数据丢失，并具备可验证、可重复的恢复能力。

审计给出的核心判断是：事务能力"局部具备而非整体具备"，备份"手段正确但机制不完整"，恢复"只能评为部分具备、未验证"。阶段 03 的整改正是围绕这三个判断展开。

### 1.2 实施范围

| 维度 | 范围 |
|---|---|
| 代码 | `backend/server.js`、`backend/db.js`、`backend/guest-management.js`、`backend/cleanupUploads.js`、`backend/paths.js`（新增） |
| 备份恢复 | `backend/scripts/backup.js`、`backend/scripts/restore.js`、`backend/scripts/verify-restore.js`（新增） |
| 部署脚本 | `deploy/backup-db.sh`、`backup.sh`、`restore-db.sh`、`install.sh`、`check.sh`、`ecosystem.config.cjs` |
| 调度单元 | `deploy/deepread-backup.service/.timer`、`deploy/deepread-cleanup.service/.timer`（均新增） |
| 测试 | `backend/test/` 下 7 个新测试文件 + 1 个 fixture 模块 |
| 文档 | `DEPLOYMENT.md`（增量修订）、`docs/DISASTER_RECOVERY.md`、`docs/PRODUCTION_VERIFICATION.md`、本文档 |

**明确不在范围内**：数据库 schema 变更、历史迁移文件修改、`guest_access_settings` 迁移、原子化双库恢复、HTTPS / Nginx 变更、依赖与 lockfile、CI 配置、生产环境任何操作。

### 1.3 实施时间

| 批次 | 起止时间（GMT+8） | 内容 |
|---|---|---|
| 审计 | 2026-12-02 17:25 起 | 只读审计，产出问题清单 P0-01～P3-06 |
| 第一批 | 2026-12-02 18:53 起 | R1 / R2 / R5 |
| 第二批 | 2026-12-02 19:53 起 | R3 / R4 |
| 第三批 | 2026-12-03 08:31 起 | R6 / R7 |
| 第四批 | 2026-12-03 09:44 起 | R8 |
| 归档 | 2026-12-03 12:17 起 | 本文档 |

### 1.4 Git HEAD 与工作区状态

- 分支：`main`
- HEAD：`77eac692f21c2af220058af5f01f9fd047ad9067`（2026-11-26，`docs: add Simplified Chinese README...`）
- 阶段 03 全部四批工作**均未提交**，HEAD 自始至终未变。
- 归档时工作区：**17 个已修改文件 + 12 组未跟踪项**。

```
 M .env.example                     ← 第三批（R6-2）
 M .gitignore                       ← 前序阶段遗留
 M DEPLOYMENT.md                    ← 第二/三/四批
 M backend/cleanupUploads.js        ← 第三批（R6-3 重写）
 M backend/db.js                    ← 第三批（R6-1 / R7-2）
 M backend/guest-management.js      ← 第三批（R7-1）
 M backend/package.json             ← 前序阶段遗留
 M backend/scripts/backup.js        ← 第二批（R4）
 M backend/scripts/restore.js       ← 第二批（R3）
 M backend/server.js                ← 第一批（R1/R2/R5）+ 第三批（R7-3/R7-4）
 M deploy/backup-db.sh              ← 第二批（R4）
 M deploy/backup.sh                 ← 第二批（R4）
 M deploy/check.sh                  ← 第二/三批（巡检集成）
 M deploy/ecosystem.config.cjs      ← 第三批（R6-2 / R7-4）
 M deploy/install.sh                ← 第二/三批（STEP 10c/10d）
 M deploy/restore-db.sh             ← 第二/三批（R3 + R7-1 告警）
 M package.json                     ← 前序阶段遗留
?? .github/                                   ← 前序阶段遗留
?? backend/client-ip.js                       ← 阶段 01
?? backend/paths.js                           ← 第三批新增（R6-1/R6-2）
?? backend/remote-image-guard.js              ← 阶段 02
?? backend/scripts/verify-restore.js          ← 第四批新增（R8-1）
?? backend/test/                              ← 含阶段 03 全部新增测试
?? deploy/deepread-backup.service             ← 第二批新增
?? deploy/deepread-backup.timer               ← 第二批新增
?? deploy/deepread-cleanup.service            ← 第三批新增
?? deploy/deepread-cleanup.timer              ← 第三批新增
?? docs/                                      ← 第四批新增 + 本文档
?? src/pages/ReaderPage.test.js               ← 前序阶段遗留
```

> 说明：第四批报告记录当时为"17 改 + 9 未跟踪"；此后 R8 自身新增了 `verify-restore.js` 与 `docs/`，故归档时为 12 组未跟踪项。这是新增产物的结果，不是工作区异常。

### 1.5 四批次完成情况

| 批次 | 范围 | 定向测试 | 全量测试 | 状态 |
|---|---|---|---|---|
| 第一批 | R1 / R2 / R5 | 18/18 | 105/105 | 完成 |
| 第二批 | R3 / R4 | 25 项（23 通过 / 2 跳过） | 130 项（128 通过 / 2 跳过） | 完成 |
| 第三批 | R6 / R7 | 36/36 | 166 项（164 通过 / 2 跳过） | 完成 |
| 第四批 | R8 | 30/30 | 196 项（194 通过 / 2 跳过） | 完成 |

四批均按"先只读检查、后实施、再验证"的流程执行，且均在批次末尾按约定停止，未自行跨批次推进。

---

## 2. R1–R8 完成情况

### 2.1 状态总表

| 编号 | 对应问题 | 主题 | 批次 | 状态 |
|---|---|---|---|---|
| R1 | P0-01、P2-08（部分 P1-05） | 文章保存原子化 | 第一批 | 已完成 |
| R2 | P0-02 | 文章删除后的图片清理 | 第一批 | 已完成 |
| R5 | P1-05 | 缩略图引用保留与校验 | 第一批 | 已完成 |
| R3 | P1-01、P1-02、P2-07、P3-02 | 恢复路径加固 | 第二批 | 已完成 |
| R4 | P1-03、P1-04、P2-03、P2-04、P3-01 | 备份机制补齐 | 第二批 | 已完成 |
| R6 | P2-01、P2-02、P2-05 | 路径与清理一致性 | 第三批 | 已完成 |
| R7 | P2-06、P2-09、P2-10、P2-11 | 状态、事务与优雅关闭 | 第三批 | 已完成 |
| R8 | P3-01、P3-03（P3-04/05/06 见 2.10） | 恢复验证与演练 | 第四批 | 已完成（限报告所述范围） |

### 2.2 R1 — 文章保存原子化

| 项目 | 内容 |
|---|---|
| 原始问题 | 文章行 UPSERT 先提交，随后才做文件处理与 `DELETE`/`INSERT article_blocks`，三者之间无事务；图片处理失败时 catch 只删文件、不回滚已写入的文章行，可能清空全部块。`await sharp()` 位于两次 DB 写之间，并发编辑后完成者覆盖前者。 |
| 实施方案 | ① `POST /api/articles` 用 `db.transaction(() => {...}).immediate()` 包住文章 UPSERT、旧 blocks 读取、`DELETE FROM article_blocks`、全部新 blocks INSERT，并在事务内重新校验归属；② 文件提升改为 `copyFileSync(..., COPYFILE_EXCL)` 复制而非 `renameSync` 移动，temp 源文件保留；③ 缩略图改为 Buffer 生成 + `writeFileSync`，避免 libvips 持有源句柄；④ 新增 `withArticleSaveLock`，以 `(database, userId, articleId)` 为键串行化同文章保存，锁在 `finally` 中按引用相等释放；⑤ 仅事务提交后才删除旧图片与 temp 源文件。 |
| 修改文件 | `backend/server.js`；新增 `backend/test/article-integrity.test.js` |
| 验证结果 | 定向 7 项（R1-1～R1-7）通过：正常保存一致、blocks INSERT 失败整体回滚、图片处理失败不破坏原文章、提交失败清理新文件、并发保存不产生部分 blocks、并发保存不删仍被引用图片。全量 105/105。 |
| 遗留风险 | 进程在 staging 与 DB 提交之间异常退出会留下无引用新文件；未实现启动时孤儿文件扫描，只能按 `[ArticleSave] staged files ...` 日志人工清理。 |

### 2.3 R2 — 文章删除后的图片清理

| 项目 | 内容 |
|---|---|
| 原始问题 | `removeArticleImages(id)` 在 `DELETE FROM articles` **之前**调用，而引用查询会匹配到该文章自身的 block，必然返回"仍被引用"，导致文件实际从不删除；同时 DB 删除失败会留下已失效的文件引用。 |
| 实施方案 | ① URL 正则收紧为仅接受 `/api/media/(users\|guest)/<userId>/articles/<articleId>/<name>[_thumb].webp`，拒绝 `..`；② 引用查询新增 `article_blocks.article_id <> excludedArticleId`，显式排除已删除文章自身；`users` 分支保留 `user_id` 归属条件，`guest` 分支按命名空间隔离；③ 传缩略图 URL 时不再生成 `_thumb_thumb.webp`；④ 删除改为事务内先校验归属、收集 URL、带 `user_id` 删除文章行，`changes !== 1` 抛错回滚；⑤ 仅提交成功后清理文件，目录为空则删除目录。 |
| 修改文件 | `backend/server.js`（同批） |
| 验证结果 | 定向 6 项（R2-1～R2-6）通过：单图/多图删除清理、共享图片不被误删、DB 删除失败时图片保留、跨用户删除 404、Guest 命名空间清理。`authorization.test.js` 11/11 仍通过。 |
| 遗留风险 | 旧版 legacy `/uploads/articles/...` 扁平路径不在正则覆盖范围，仍不会被自动删除，需独立迁移处理。 |

### 2.4 R5 — 缩略图引用保留与校验

| 项目 | 内容 |
|---|---|
| 原始问题 | `normalizeArticleBlocks` 只保留 `id/type/content/sort_order`，丢弃 `thumbnail`；前端回传后服务端写入 `block.thumbnail \|\| null`，导致每次编辑都把已有图片的缩略图引用清空，缩略图文件成为孤儿。 |
| 实施方案 | ① `normalizeArticleBlocks` 保留合法字符串 `thumbnail`，无缩略图的旧文章写回 `null`；② 保存校验新增 thumbnail 校验，只接受三类来源：本账号本文章的 `/api/media/.../articles/..._thumb.webp`（文件须存在）、同文章 legacy 嵌套缩略图（文件须存在）、已被该文章 block 引用的 legacy 平铺缩略图；temp URL、他人/他文 URL、任意外部 URL 一律 400。 |
| 修改文件 | `backend/server.js`（同批） |
| 验证结果 | 定向 6 项（R5-1～R5-6）通过：新建保存 thumbnail、仅改标题保留、改正文保留、GET 返回一致、非法 thumbnail 拒绝、旧文章 NULL 兼容。 |
| 遗留风险 | 无新增；缩略图校验依赖文件存在性，文件被外部删除时该文章需重新上传图片才能再次保存缩略图（返回 400，不会静默丢引用）。 |

### 2.5 R3 — 恢复路径加固

| 项目 | 内容 |
|---|---|
| 原始问题 | Node 版恢复在应用运行时直接覆盖主文件并删除 WAL/SHM；两个入口都在复制**之后**才做 `integrity_check`；失败无自动回退；`beforeRestore` 为死变量；`restore-db.sh` 用 `cp` 而非 `.backup` 生成恢复前备份。 |
| 实施方案 | ① `restoreDatabase()` 第 1 步即 `validateDatabase(sourcePath)`：存在性、`integrity_check`、必需表（`articles`/`article_blocks`/`vocabulary`/`auth_users`）、admin 额外校验 `articles.user_id`/`auth_users.role`/`auth_users.is_active`，迁移前库需显式 `--allow-legacy-schema`；② 新增 `assertLabelMatchesTarget()`：`guest-*` 不得进 admin 库，`admin-*/app-*` 不得进 guest 库，无前缀文件不做推断；③ 先 `wal_checkpoint(TRUNCATE)`，再用 SQLite 在线备份 API 写 `safety/pre-restore-<stamp>.db`（目录 0700、文件 0600），快照失败即中止；④ 端口占用检查（默认 `127.0.0.1:3000`）在任何写操作之前执行，`--force` 仅跳过该项；⑤ 固定顺序：校验源 → 端口检查 → checkpoint + 快照 → 复制到同目录 `.restore-<stamp>.tmp` → 复校 tmp → 原库 rename 为 `.displaced-<stamp>` → tmp 就位 → 清理 WAL/SHM → 健康检查；⑥ 失败自动回滚，回滚失败打印 `ROLLBACK FAILED` 并给出快照路径；⑦ 删除死变量 `beforeRestore`。 |
| 修改文件 | `backend/scripts/restore.js`、`deploy/restore-db.sh` |
| 验证结果 | 定向 12 项（R3-1～R3-12）通过：替换并留快照、运行中拒绝、损坏源在改动前拒绝、缺表拒绝、legacy 需显式放行、替换后失败自动回滚且无残留、`guest-*` 不得进 admin、陈旧 WAL/SHM 清除、源与目标同文件拒绝、目标不存在时直接创建、快照权限（跳过）、参数解析。 |
| 遗留风险 | `deploy/import-db.sh` 仍走自有流程（`app-pre-import-*` 命名），未复用 `restore.js` 的校验/回滚，属 R3 范围外；`restore-db.sh` 需交互确认（`read -rp`），非 TTY 环境直接退出（有意设计）。 |

### 2.6 R4 — 备份机制补齐

| 项目 | 内容 |
|---|---|
| 原始问题 | 无实际启用的自动备份；Guest DB 完全不在备份范围；`backup.sh` 使用错误路径；`ls -t app-*.db` 保留策略会误删 `app-pre-restore-*`/`app-pre-import-*`；备份目录 755、文件 644；Node 备份不做完整性校验；秒级时间戳会覆盖同名文件。 |
| 实施方案 | ① `backup.js` 对 `[['admin',…],['guest',…]]` 逐个执行：源存在性 → 源 `integrity_check` → 只读打开源 → `source.backup(destination)` → 目标 `integrity_check`（失败删目标并抛错）→ `chmod 600`；任一失败即 `RESULT: FAILED` 且退出码 1，只有全部成功才裁剪；② `stamp()` 改为 `YYYYMMDDTHHMMSSmmmZ` 毫秒精度，命名 `admin-*.db`/`guest-*.db`，同毫秒碰撞追加 `-1`/`-2`；③ 保留正则收紧为 `/^(admin\|guest)-(\d{8}T\d{9}Z)\.db$/`，`pre-restore-*`/`pre-import-*`/`safety/`/旧 `app-*.db` 一律不匹配不删除，`BACKUP_RETENTION=0` 关闭裁剪，非法值报错；④ `backup.sh` 改为 `exec bash backup-db.sh` 兼容包装器；`backup-db.sh` 改为薄包装，解析 `DEEPREAD_APP_DIR`/`DEEPREAD_DATA_DIR`/`DATABASE_PATH`/`GUEST_DATABASE_PATH`/`BACKUP_DIR`/`BACKUP_RETENTION`，`umask 077`，拒绝 root，委派 `node backend/scripts/backup.js`；⑤ 权限统一 700/600（Node `process.umask(0o077)`、shell `umask 077`、systemd `UMask=0077`、`install.sh` 对备份目录单独 `chmod 700`）；⑥ 新增 systemd service + timer（每日 03:00，`Persistent=true`），`install.sh` 新增 STEP 10c 安装并 `is-active` 检查；⑦ `check.sh` 新增备份段巡检；⑧ 附带修复 `check()`/`check_warn()` 在 `set -e` 下提前退出导致汇总走不到的问题。 |
| 修改文件 | `backend/scripts/backup.js`、`deploy/backup-db.sh`、`deploy/backup.sh`、`deploy/restore-db.sh`、`deploy/install.sh`、`deploy/check.sh`、`DEPLOYMENT.md`；新增 `deploy/deepread-backup.service`、`deploy/deepread-backup.timer`、`backend/test/backup-restore.test.js` |
| 验证结果 | 定向 25 项：23 通过 / 2 跳过（POSIX 权限项）/ 0 失败。演练 A–E 共 28 项断言全部通过：双库备份、恢复后行数回归、损坏备份保护、保留策略不误删安全备份、权限静态与运行时证据。全量 130 项。 |
| 遗留风险 | 定时器运行期未验证（本机无 `systemctl`）；同毫秒碰撞的 `admin-<stamp>-1.db` 不匹配周期正则因而永不被裁剪（概率极低，只累积不误删）；备份不含 `uploads`；双库非原子快照。 |

### 2.7 R6 — 路径与清理一致性

| 项目 | 内容 |
|---|---|
| 原始问题 | `db.js` 不校验两库路径不同（运行时无护栏）；`server.js` 默认 uploads 为 `<app>/uploads` 而部署创建 `/data/deepread/uploads`，且 `ecosystem`/`.env.example` 均未设 `UPLOADS_PATH`；`cleanupUploads.js` 无人调用、硬编码 `data/app.db`、只匹配旧 `/uploads/temp/`。 |
| 实施方案 | ① 新增 `backend/paths.js` 作为唯一路径解析来源：`physicalPath()` 用 `path.resolve` + 对最深存在祖先 `realpathSync.native`（覆盖符号链接），Windows 统一小写，`samePhysicalFile()` 在路径相同时进一步比较 `dev + ino`（覆盖硬链接），`assertDistinctDatabasePaths()` 在打开或迁移任一库**之前**调用且错误信息不打印配置值；② `server.js` 改用 `resolveUploadsBase()`；`.env.example` 增加 `UPLOADS_PATH=/data/deepread/uploads` 并纠正示例 DB 路径；`ecosystem.config.cjs` 显式设置 `UPLOADS_PATH`；`install.sh` 新生成 `.env` 写入该项，已有 `.env` **只读检查并告警、绝不改写**；`check.sh` 报告一致性；③ 重写 `cleanupUploads.js`：路径全部来自 `paths.js`，扫描 `uploads/temp/`、`uploads/users/<id>/temp/`、`uploads/guest/<id>/temp/`，只处理普通文件并跳过符号链接，两库只读打开收集 `articles.content` 与 `article_blocks.content/thumbnail` 引用，绝对路径 + 文件名双重保守判断，默认 24h TTL（可 `--ttl-hours`），`EBUSY`/`EPERM` 有界退避重试，逐文件 try/catch，有失败即 `RESULT: FAILED` 且退出码 1，支持 `--dry-run`；④ 新增 cleanup service + timer（03:30，在备份之后），`install.sh` STEP 10d 安装，`check.sh` 新增清理段，`DEPLOYMENT.md` 新增 §7.4。 |
| 修改文件 | `backend/db.js`、`backend/server.js`、`backend/cleanupUploads.js`、`.env.example`、`deploy/ecosystem.config.cjs`、`deploy/install.sh`、`deploy/check.sh`、`DEPLOYMENT.md`；新增 `backend/paths.js`、`deploy/deepread-cleanup.service`、`deploy/deepread-cleanup.timer`、`backend/test/paths-cleanup.test.js` |
| 验证结果 | 定向 16/16：同路径与 `..`/硬链接/符号链接拒绝、启动前拦截且不泄露配置、Windows 大小写策略、uploads 解析与生产配置、user/guest/legacy temp 识别、引用保护、期限保护、dry-run、单文件失败隔离、统计、独立 timer。全量 166 项。 |
| 遗留风险 | 既有 `.env` 缺 `UPLOADS_PATH` 时只告警不改写，补齐前应用仍用 `<app>/uploads` 默认值，与 nginx alias 不一致；service unit 硬编码生产路径，改目录需同步三处；引用判断偏保守（按文件名兜底），同名临时文件可能多留一个周期但不会误删。 |

### 2.8 R7 — 状态、事务与优雅关闭

| 项目 | 内容 |
|---|---|
| 原始问题 | Guest 开关存于 Admin DB、业务数据存于 Guest DB，单库恢复造成跨库状态不一致；`db.js` 启动迁移非单事务（`schemaSql` 与 ALTER 循环在事务外，翻译缓存重建用裸 `BEGIN/COMMIT` 无显式回滚）；`/api/sync` 校验在事务外且未用 `.immediate()`；`server.js` 无 SIGTERM/SIGINT 处理，PM2 停止时连接未显式关闭。 |
| 实施方案 | ① R7-1 经只读论证**保留 schema 现状**（迁移开关字段需 schema 迁移 + 数据回填 + 回滚方案，且改变鉴权读写路径，风险高于收益），改为协调策略：单库恢复不联动另一库；新增只读 `getGuestStateDiagnostics(adminDb, guestDb)` 返回 `isActive`/`loginConfigured`/`articleCount`/`warnings`，仅在"开但无登录""关但仍有文章"时告警；`restore-db.sh` 每次成功恢复后打印 `GUEST SWITCH POLICY`；`check.sh` 增加诊断；`DEPLOYMENT.md` §7.3 写明策略。② R7-2 `migrate()` 重构为单个 `.immediate()` 写事务：事务前只读判断 `needsUsernameMigration()`，表重建前在事务外 `PRAGMA foreign_keys = OFF` 并在 `finally` 无条件恢复，事务内依次执行 `schemaSql`、表重建、ALTER 容错循环、唯一索引、缓存表重建，最后 `foreign_key_check` 必须通过才提交；`journal_mode = WAL` 保留在事务外。③ R7-3 新增 `SyncValidationError`（带 status），把依赖 DB 当前状态的校验全部移入 `db.transaction(...)`，用 `saveAll.immediate()` 执行，响应码 400/409/500 保持兼容。④ R7-4 新增 `installGracefulShutdown(httpServer, options)`：首次信号停收新请求 + `closeIdleConnections()`，在途请求有 `SHUTDOWN_TIMEOUT_MS`（默认 4000ms）窗口，超时 `closeAllConnections()` 并退出 1，正常走完则幂等 `closeDatabases()`（先 guest 后 admin）后退出 0，重复信号直接强退，`dispose()` 可移除监听，不主动删除 WAL/SHM；`ecosystem.config.cjs` 设 `SHUTDOWN_TIMEOUT_MS: 4000`、`kill_timeout: 6000`。 |
| 修改文件 | `backend/db.js`、`backend/server.js`、`backend/guest-management.js`、`deploy/restore-db.sh`、`deploy/ecosystem.config.cjs`、`deploy/install.sh`、`deploy/check.sh`、`DEPLOYMENT.md`；新增 `deploy/deepread-cleanup.service/.timer`、`backend/test/db-state-sync.test.js`、`backend/test/graceful-shutdown.test.js` |
| 验证结果 | 定向 20 项（db-state-sync 10 + graceful-shutdown 10）全部通过：诊断只读且符合设计、恢复策略文档/脚本告警、新库初始化完整、重复启动幂等、中途失败整批回滚、NOCASE 重建保数据并恢复 FK、`/api/sync` 正常/非法/跨用户/写入失败回滚/并发；SIGTERM、SIGINT、在途请求完成、重复信号、超时强关、监听安装/移除、子进程信号处理器与退出码、WAL/SHM 不被主动删除、PM2 超时协调。全量 166 项。 |
| 遗留风险 | Guest 开关仍可能时点错配（R7-1 有意为之），单库恢复后需人工复核；协调式双库恢复需独立迁移/回滚设计，未实施；后台异步任务（翻译/分析）无常驻定时器，关闭时依赖请求自然结束或超时强关；OS 级信号投递未在 Windows 验证（子进程内 `process.emit()` 已覆盖 handler 与退出码）。 |

### 2.9 R8 — 恢复验证与演练

| 项目 | 内容 |
|---|---|
| 原始问题 | 恢复后仅做结构性检查（`integrity_check` + 表存在 + `/api/health`），无记录数/迁移状态/归属关系校验，无演练记录，因而无法证明业务级恢复成功。 |
| 实施方案 | ① 新增 `backend/scripts/verify-restore.js`（只读、三层报告）：**structural**（`integrity_check`、核心表、必需字段、`foreign_key_check`、Admin/Guest 结构差异、WAL/SHM 状态）、**business**（行数、文章↔blocks 关联、词汇引用、图片/缩略图引用、归属、命名空间隔离）、**application**（应用真实读取路径）；`ok` 仅三层全过为真。② 新增 `backend/test/helpers/recovery-fixtures.js` 固定确定性 fixture（Admin：2 账号/2 文章/4 blocks/2 词汇/2 标签/1 分析/1 翻译缓存/开关；Guest：1 账号/2 文章/3 blocks/1 词汇，无 `user_id`/`role`/`is_active`/开关表）。③ R8-3 用真实 CLI 在 `os.tmpdir()` 执行双库完整流程 + 7 类异常。④ R8-4 构造正常态与场景 A–D 验证错配。⑤ 新增 `docs/DISASTER_RECOVERY.md`（14 章）与 `docs/PRODUCTION_VERIFICATION.md`（9 项）。⑥ `DEPLOYMENT.md` §7.3 增加指向恢复手册的交叉引用。 |
| 修改文件 | `DEPLOYMENT.md`（仅交叉引用）；新增 `backend/scripts/verify-restore.js`、`backend/test/recovery-verification.test.js`、`backend/test/recovery-drill.test.js`、`backend/test/guest-state-mismatch.test.js`、`backend/test/helpers/recovery-fixtures.js`、`docs/DISASTER_RECOVERY.md`、`docs/PRODUCTION_VERIFICATION.md` |
| 验证结果 | 定向 30/30（verify 14 + drill 9 + guest 7）。R8-3 九项全部 PASS：完整双库流程、备份缺失、备份损坏、Admin/Guest 双向误用、端口占用、替换后异常自动回滚、安全快照含恢复前数据、命名规则（错误标签拒绝 / 无前缀接受）、临时与位移文件无残留。R8-4 七项全部 PASS，场景 C/D 证实单库恢复不联动另一库。全量 196 项。 |
| 遗留风险 | 双库恢复非原子；无前缀文件名不被拒绝（由操作员自担）；"同态错配"（开关/登录/数据俱在但数据来自旧时点）诊断无法发现；数据库备份不含 uploads；生产项未验证；自动回滚失败时需人工用 `safety/pre-restore-*` 恢复。 |

### 2.10 计划与实际的差异记录

归档时发现以下**信息差异**，按要求只记录、不补做审计：

| 项 | 审计方案的 R8 建议 | 第四批实际 | 处置 |
|---|---|---|---|
| P3-04（会话存内存，重启失效） | 建议在文档中明确该行为 | 第四批报告未提及 | **记录为覆盖缺口**，未在阶段 03 文档中补充说明 |
| P3-05（`ensureUser` 未加事务的 INSERT-IF-NOT-EXISTS） | 建议改 `INSERT OR IGNORE` 或包事务 | 第四批报告未提及，代码未改 | **记录为未实施项**（当前单实例部署，风险为 P3） |
| P3-06（`removeArticleImageIfUnused` guest 分支缺归属条件） | 建议与用户分支对齐 | 第四批报告未提及 | **记录为未实施项**（当前仅一个 Guest 账号） |
| P2-03（备份权限过宽） | 审计将其列在 R7 | 实际由第二批 R4 完成（700/600） | 归属调整，功能已覆盖，不构成缺口 |

上述四项均不影响"已实施部分与报告一致"的判断，但说明 **R8 的实际范围窄于审计建议的 R8**：R8 聚焦 P3-01/P3-03（恢复验证与演练），P3-04/05/06 未落地。

---

## 3. 测试成果

### 3.1 分批次记录（不得简单相加）

各批次的全量测试数是**当时工作区的快照**，因测试持续累积而递增；定向测试是**该批次新增**的用例数。两者不可混为一谈。

| 批次 | 定向测试（新增） | 全量 `npm test` | 跳过 | 失败 |
|---|---|---|---|---|
| 第一批 | 18（`article-integrity`） | 105（3 unit + 102 api） | 0 | 0 |
| 第二批 | 25（`backup-restore`） | 130（3 unit + 127 api） | 2 | 0 |
| 第三批 | 36（`paths-cleanup` 16 + `db-state-sync` 10 + `graceful-shutdown` 10） | 166（3 unit + 163 api） | 2 | 0 |
| 第四批 | 30（`recovery-verification` 14 + `recovery-drill` 9 + `guest-state-mismatch` 7） | 196（3 unit + 193 api） | 2 | 0 |

**口径说明**：
- 阶段内新增定向用例合计 109 项（18+25+36+30）。这是**记账数字**，它们已被包含在最终全量 196 项之内，因此**不能**把 109 与 196 相加作为"阶段累计测试数"。
- 阶段 03 结束时工作区的权威测试总数是 **196 项：194 通过 / 2 跳过 / 0 失败**（第四批报告）。
- 阶段起点（审计前）为 105 项，故阶段 03 净增 91 项可执行用例（196 − 105），与"新增 109 项定向用例、其中 18 项在第一批即计入 105 基线"的口径一致。

### 3.2 跳过项

全阶段固定跳过 **2 项**，原因一致：Windows 主机不模拟 POSIX 权限（`process.umask()` 恒为 0），故 `R4-13`（备份文件 600 / 目录 700 / umask 077）与 `R3-11`（安全快照目录 700 / 文件 600）按设计跳过。**这两项在 Linux 上仍未验证**，见第 6 节。

### 3.3 静态检查

| 检查 | 第一批 | 第二批 | 第三批 | 第四批 |
|---|---|---|---|---|
| `npm run lint` | 80 warnings / 0 errors | 80 warnings / 0 errors | 79 warnings / 0 errors | 80 warnings / 0 errors |
| `bash -n` | 未记录 | 6/6 | 6/6 | 6/6 |
| `node --check` | 未记录 | 未记录 | 9/9 | 13/13 + 新测试 4/4 |
| `git diff --check` | clean | clean | clean | clean |

lint 警告数在 79–80 间波动，均为既有代码告警，新增代码所在行无告警；四批均 0 error。第一批未单独记录 `bash -n`/`node --check`，属报告粒度差异，非检查缺失。

### 3.4 恢复演练

| 批次 | 演练内容 | 结果 |
|---|---|---|
| 第二批 | 演练 A–E：双库备份、恢复、损坏保护、保留策略、权限 | 28/28 断言通过 |
| 第四批 | R8-3 九项：完整双库流程 + 7 类异常 | 9/9 PASS |
| 第四批 | R8-4 七项：正常态 + 场景 A–D | 7/7 PASS |

全部演练在 `os.tmpdir()` 隔离目录内、以真实脚本与真实 SQLite 文件执行，未使用模拟实现。第四批归档时确认临时目录无 `deepread-r8-*` 残留。

---

## 4. 数据安全确认

以下结论**均引用各批次报告中的既有证据**，本次归档未重新执行校验。

| 对象 | 各批次一致记录 | 结论 |
|---|---|---|
| `data/app.db` | SHA256 `697e39ac87886d08…4613`，mtime 2026-11-13 10:45:56 | 四批均未修改 |
| `data/guest.db` | SHA256 `97e8d54f8a725510…ddda`，mtime 2026-10-13 | 四批均未修改 |
| `data/app.db-wal` / `-shm`、`data/guest.db-wal` / `-shm` | 第一批记录基线 `8668141b…`/`c3bb5eb1…`/`c75c12a9…`/`f1f04194…`；第二、三批确认未被写入 | 未修改 |
| `uploads/` | 30 个文件 / 3,370,962 字节；第四批记录聚合 SHA256 `d08f5023…c58b` | 未修改 |
| `backend/.env` | mtime 仍为 2026-10-13 09:20 | 未读写修改 |
| `data/backups/` | 无新增/删除，mtime 仍为 2026-12-02 17:33 | 未修改 |
| `deploy/migrations/*.sql` | mtime 未变 | 未修改 |
| `backend/scripts/backup.js`、`restore.js`（第二批产物） | mtime 仍为 2026-12-02 19:58 | 第三、四批未改 |
| Nginx 配置、`ecosystem.config.cjs`（除 R6-2/R7-4 显式修改）、lockfile、CI | 未修改（`ecosystem.config.cjs` 的修改属授权范围） | 未越界 |
| 生产环境 | 四批均未连接、未读取、未修改 | 未接触 |
| Git 操作 | 四批均无 `add`/`commit`/`push`/`stash`/`release` | 未提交 |

**测试隔离机制**：全部测试与演练位于 `os.tmpdir()`，`helpers/test-db.js` 在加载任何 DB 模块前做路径 fuse 校验，`DATABASE_PATH`/`GUEST_DATABASE_PATH`/`UPLOADS_PATH` 在 require 前以哨兵值压制，确保不会指向真实库或真实 uploads。

---

## 5. 灾难恢复能力总结

必须按能力分项判定，**不得用"数据库备份成功"代表"系统已完成灾难恢复保护"**。

| 能力 | 状态 | 依据与边界 |
|---|---|---|
| **数据库备份** | 已具备（本地验证） | 双库在线热备（`db.backup`，WAL 安全），备份前后各做 `integrity_check`，毫秒命名不覆盖，保留策略不误删安全快照，权限 700/600 已写入代码与安装路径。**不含 `uploads`**；双库为先后复制、非同一事务快照；异地副本未实现。 |
| **数据库恢复** | 已具备（本地验证） | 源校验 → 端口占用拒绝 → checkpoint + 安全快照 → 同目录 tmp → 复校 → rename 替换 → 清 WAL/SHM → 健康检查；失败自动回滚，回滚失败给出快照路径。**单库操作**。 |
| **uploads 独立备份** | **未具备** | 项目未内置 uploads 备份链路。数据库恢复后若文件已丢失，图片仍会 404。需运维另建文件快照（`rsync`/快照卷等），并在恢复手册中与本流程配合使用。 |
| **单库恢复** | 已具备（本地验证） | Admin 与 Guest 可分别恢复，标签校验阻止交叉误用；恢复一个库**不会**改动另一个库。 |
| **双库联合恢复** | **非原子，需人工编排** | CLI 只支持单库，双库需执行两次命令，两次之间存在时点差；中途失败可能留下两库时点不一致。恢复手册已写明人工顺序、逐步验证与失败回滚，但**没有**原子化保证。 |
| **Guest 开关时点错配** | 已知风险，部分可发现 | 开关在 Admin DB、数据在 Guest DB，单库恢复必然产生时点差。`getGuestStateDiagnostics()` 能发现"开但无登录""关但仍有文章"，**不能**发现"开关/登录/数据俱在但数据来自旧时点"的同态错配。恢复后必须人工复核开关。 |
| **恢复后业务级检查** | 已具备 | `verify-restore.js` 三层检查（结构 / 业务 / 应用可用），`ok` 仅三层全过为真；`integrity_check = ok` 不再被当作恢复成功的唯一依据。 |
| **定期恢复演练** | 流程已定义，**未形成制度** | `docs/DISASTER_RECOVERY.md` 给出演练模板与记录表，但尚无按季度执行的记录；本地演练（第二批 28 项、第四批 9+7 项）属一次性验证。 |

**结论**：数据库层面的备份与恢复能力已在本地通过真实脚本演练验证；**但"灾难恢复就绪"不成立**，因为 uploads 无备份链路、双库非原子、生产环境未验证。

---

## 6. 未完成的生产验证

以下项目**在本地无法验证，状态一律保持"未验证"**。归档不改变其状态，不得在后续文档中被表述为已通过。

| 检查项 | 当前状态 | 生产验证要求 | 依据 |
|---|---|---|---|
| backup timer 实际激活 | 未验证 | `systemctl is-enabled/is-active deepread-backup.timer`、`systemctl list-timers`、手动 `start` 后查 `journalctl -u deepread-backup.service` | 本机无 `systemctl`，WSL 被安全策略阻断 |
| cleanup timer 实际激活 | 未验证 | `systemctl is-enabled/is-active deepread-cleanup.timer`、手动触发后查 `journalctl -u deepread-cleanup.service -n 50` | 同上 |
| Linux 文件权限 | 未验证 | `stat -c '%a %n' /data/deepread/backups /data/deepread/backups/*.db /data/deepread/uploads`，应为 700 / 600 | Windows 不模拟 POSIX 权限，`process.umask()` 恒为 0；2 项测试按设计跳过 |
| 备份安全快照权限 | 未验证 | `stat -c '%a %n' /data/deepread/backups/safety /data/deepread/backups/safety/*.db` | 同上 |
| 优雅关闭（真实 SIGTERM） | 未验证 | `pm2 stop deepread` 后查日志是否有受控关闭记录、退出码是否 0、`kill_timeout` 是否未被触发强杀 | Windows `child.kill(SIGTERM)` 走 `TerminateProcess`，不投递到 JS handler |
| `UPLOADS_PATH` 实际运行值 | 未验证 | `pm2 env <id> \| grep UPLOADS_PATH` 或 `pm2 describe`，确认与 `.env`/ecosystem 一致 | 需真实 PM2 进程环境 |
| Nginx alias 一致性 | 未验证 | `nginx -T \| grep -A2 'location /uploads'`，确认与 `UPLOADS_PATH` 指向同一目录 | 本机无 Nginx 生产配置 |
| 生产环境恢复演练 | 未执行 | 仅在隔离环境执行真实恢复，禁止直接在生产库上试 | 阶段 03 明确不连生产 |
| `sqlite3` CLI 只读巡检 | 未执行 | `bash deploy/check.sh` 覆盖；或 `sqlite3 file:...?mode=ro 'PRAGMA integrity_check'` | 本机无该 CLI，测试改用 `better-sqlite3` 等价校验 |

具体命令、预期输出、失败判据与记录表见 `docs/PRODUCTION_VERIFICATION.md`。

---

## 7. 阶段最终结论

| 维度 | 结论 | 说明 |
|---|---|---|
| **代码整改** | **已完成** | R1–R7 全部落地，P0-01、P0-02、P1-01～P1-05、P2-01～P2-11（除 P3 级三项）均有对应实现与测试；四批报告与代码逐项吻合 |
| **本地测试** | **通过** | 196 项：194 通过 / 2 跳过 / 0 失败；lint 0 error；`bash -n`、`node --check`、`git diff --check` 全部通过 |
| **本地恢复演练** | **通过** | 第二批 28/28 断言、第四批 9/9 + 7/7；均为真实脚本 + 真实 SQLite 文件，临时目录无残留 |
| **生产部署验证** | **未完成** | 第 6 节 9 项全部未验证；不得表述为已通过 |
| **遗留风险** | **存在** | 见第 8 节 |
| **是否满足进入阶段 04 的代码层面前置条件** | **满足** | 数据完整性与恢复机制的代码层整改已闭环，本地验收通过；生产验证属运维阶段，不阻塞代码层推进，但**阻塞"灾难恢复就绪"的对外声明** |

### 7.1 遗留风险清单

| 编号 | 风险 | 等级 | 现状 |
|---|---|---|---|
| X-01 | 双库恢复非原子，两次命令之间存在时点差 | 中 | 文档已写明人工顺序与回滚，未实现原子化（有意不实施） |
| X-02 | uploads 无独立备份链路 | 高 | 数据库恢复后图片可能 404；需运维另建文件备份 |
| X-03 | 同态错配不可自动发现（开关/登录/数据俱在但数据来自旧时点） | 中 | 只能靠备份时点记录人工判断 |
| X-04 | 无前缀备份文件名不被拒绝 | 低 | 仅按 `admin-/guest-/app-` 标签校验，自定义名由操作员自担 |
| X-05 | 生产 timer / 权限 / SIGTERM / UPLOADS_PATH / Nginx alias 未验证 | 高 | 需按 `docs/PRODUCTION_VERIFICATION.md` 执行并回填 |
| X-06 | 进程在文件 staging 与 DB 提交之间异常退出会留孤儿文件 | 低 | 有 `[ArticleSave] staged files` 日志可定位，无自动扫描 |
| X-07 | legacy `/uploads/articles/...` 扁平路径文件不被自动清理 | 低 | 需独立迁移处理 |
| X-08 | `deploy/import-db.sh` 未复用 `restore.js` 的校验/回滚 | 中 | 仍用自有流程，建议后续统一 |
| X-09 | P3-04 / P3-05 / P3-06 未实施 | 低 | 会话重启失效未写入文档；`ensureUser` 未加事务；guest 分支引用查询缺归属条件 |
| X-10 | 后台异步任务（翻译/分析）无常驻定时器 | 低 | 关闭时依赖请求自然结束或超时强关 |
| X-11 | 既有 `.env` 缺 `UPLOADS_PATH` 时只告警不改写 | 中 | 补齐前应用用 `<app>/uploads`，与 nginx alias 不一致 |

---

## 8. 归档清单

| 文件 | 性质 | 处理 |
|---|---|---|
| `.workbuddy-ai/audit-reports/S3-data-integrity-audit.md` | 阶段 03 审计报告 | 保留原样，未改名、未移动 |
| `.workbuddy-ai/audit-reports/S3-batch1-implementation.md` | 第一批实施报告 | 保留原样 |
| `.workbuddy-ai/audit-reports/S3-batch2-implementation.md` | 第二批实施报告 | 保留原样 |
| `.workbuddy-ai/audit-reports/S3-batch3-implementation.md` | 第三批实施报告 | 保留原样 |
| `.workbuddy-ai/audit-reports/S3-batch4-implementation.md` | 第四批实施报告 | 保留原样 |
| `docs/DISASTER_RECOVERY.md` | 灾难恢复手册（阶段 03 恢复操作文档） | **已在 `docs/` 下**，无需移动；内容未修改 |
| `docs/PRODUCTION_VERIFICATION.md` | 生产待验证清单 | 保留原样 |
| `docs/audits/PHASE_03_ACCEPTANCE.md` | 本文档 | 本次新增 |

**灾难恢复手册归档说明**：《DeepRead 灾难恢复手册（数据库 + uploads）》即 `docs/DISASTER_RECOVERY.md`，已位于 `docs/` 目录，未发生覆盖，操作步骤未做任何修改。本阶段不再对其开展额外审计。

---

## 9. Git 状态

- 未执行 `git add`、`git commit`、`git push`、`git stash`、release。
- 未清理工作区，未重置、未回滚、未覆盖任何前序阶段的未提交改动。
- 未删除、未重命名任何既有报告。
- 本次仅新增 `docs/audits/PHASE_03_ACCEPTANCE.md`（`docs/audits/` 目录随文件创建）。
- HEAD 仍为 `77eac692f21c2af220058af5f01f9fd047ad9067`，分支 `main`。

---

## 10. 阶段 04 前置条件建议

阶段 03 在代码层已闭环。若要进入阶段 04，建议先明确以下边界，避免把未验证项带入下一阶段：

1. **生产验证不随代码阶段自动完成**：第 6 节 9 项必须在生产按 `docs/PRODUCTION_VERIFICATION.md` 执行并回填记录，完成后才能对外声明"灾难恢复就绪"。
2. **uploads 备份需单独立项**：这是当前唯一的"高"等级能力缺口（X-02），无法通过数据库层面的整改弥补。
3. **双库原子恢复需独立设计**：若业务要求"两库必须同一时点"，需先设计迁移/回滚方案（含 `guest_access_settings` 归属），不能以现有单库 CLI 拼凑。
4. **阶段 04 的起点应基于本阶段末态**：工作区 17 改 + 12 组未跟踪项是阶段 03 的完整产物，进入下一阶段前需确认这些改动是否先行提交/评审，否则后续 diff 会持续叠加。
5. **P3 级未实施项应显式排期或明确接受**：X-09 三项属低风险，但需要有"实施"或"接受"的明确结论，不宜长期悬空。
6. **X-08（`import-db.sh` 统一）建议并入恢复相关工作时处理**：它与 R3 的安全模型不一致，是运维误用面。

---

## 附：本阶段未做的事

为避免后续误读，明确记录本阶段（含本文档归档）**没有**做的事：

- 未重新开展全面代码审计，未对 R1–R7 实现做二次评审。
- 未重新执行任何测试、备份、恢复或演练（第 3 节数字全部引自既有报告）。
- 未修改任何业务代码、配置、schema、历史迁移、备份恢复核心实现。
- 未读取、修改、覆盖真实 `data/app.db`、`data/guest.db`、`uploads/`、`backend/.env`。
- 未连接生产服务器，未读取生产数据库，未修改生产配置。
- 未修改 Nginx，未配置 HTTPS，未改变 HTTP 访问协议。
- 未执行任何 Git 写操作。
- 未开始阶段 04。

**阶段 03 至此冻结。等待下一步明确授权。**
