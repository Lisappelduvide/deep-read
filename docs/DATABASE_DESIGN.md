# DeepRead 数据库设计

> 本文以当前代码与实际数据库结构为准。**Admin 库（`app.db`）与 Guest 库（`guest.db`）是结构不同的两个 SQLite 文件**，不可混为一谈。
> 表结构证据：`backend/db.js:13–64`、`deploy/migrations/001-account-ownership.sql`、`deploy/migrations/002-strict-ownership-and-account-status.sql`，以及对本地 `data/app.db`、`data/guest.db` 的只读查询（2026-12-06）。

| 相关文档 | 内容 |
|---|---|
| [DEPLOYMENT.md](../DEPLOYMENT.md) §7 | 备份与恢复 |
| [ARCHITECTURE.md](./ARCHITECTURE.md) §5 | 双库与游客隔离 |
| [CONFIGURATION.md](./CONFIGURATION.md) | 数据库路径配置 |

<details>
<summary>目录</summary>

1. [双库总览](#1-双库总览)
2. [Admin 库表结构](#2-admin-库表结构)
3. [Guest 库表结构](#3-guest-库表结构)
4. [启动迁移与就绪检查](#4-启动迁移与就绪检查)
5. [版本化归属迁移](#5-版本化归属迁移)
6. [数据归属与查询约束](#6-数据归属与查询约束)
7. [本地库快照（仅供参照，非生产数据）](#7-本地库快照仅供参照非生产数据)

</details>

---

## 1. 双库总览

| 维度 | Admin 库（`app.db`） | Guest 库（`guest.db`） |
|---|---|---|
| 路径来源 | `DATABASE_PATH`，默认 `<repo>/data/app.db`（`backend/paths.js:25`） | `GUEST_DATABASE_PATH`，默认与 Admin 库同目录的 `guest.db`（`backend/paths.js:28`） |
| 使用者 | Administrator 与普通用户会话 | Guest 会话 |
| 账号 | `auth_users` 含 `role`（`user`/`administrator`）与 `is_active` | `auth_users` 为旧结构，无 `role`/`is_active` |
| 归属 | 内容表含非空 `user_id`，外键指向 `auth_users` | 无 `user_id`，全库是单一共享命名空间 |
| 迁移 | 已应用 `001-account-ownership`、`002-strict-ownership-and-account-status` | 不运行归属迁移 |
| 开关表 | 有 `guest_access_settings`（控制 Guest 登录是否启用） | 无此表 |
| 触发器 | 有 2 个生词归属一致性触发器 | 无触发器 |
| 索引 | 8 个显式索引 | 6 个显式索引 |
| 打开方式 | WAL，`foreign_keys=ON`（`backend/db.js:200–207`） | 同左 |

两库在启动时由 `assertDistinctDatabasePaths()` 校验不能指向同一物理文件（含符号链接、硬链接、Windows 大小写场景），见 `backend/paths.js:38–81` 与 `backend/db.js:8–11`。

## 2. Admin 库表结构

### 2.1 账号与开关

| 表 | 关键列 | 约束 | 证据 |
|---|---|---|---|
| `auth_users` | `id` INTEGER PK AUTOINCREMENT、`username` TEXT `COLLATE BINARY UNIQUE`、`password_hash`、`created_at`、`updated_at`、`role` TEXT NOT NULL DEFAULT `'user'` CHECK IN (`user`,`administrator`)、`is_active` INTEGER NOT NULL DEFAULT 1 CHECK IN (0,1) | 用户名大小写敏感；角色只能由迁移/CLI/管理端间接设定 | `data/app.db` 只读查询；`backend/db.js:82–92`、`106–124` |
| `guest_access_settings` | `id` INTEGER PK CHECK(id=1)、`is_active` INTEGER CHECK IN (0,1)、`updated_at` | 单行开关，默认开启 | `backend/guest-management.js:1–22` |
| `migrations` | `id` TEXT PK、`applied_at` | 迁移幂等记录 | `backend/scripts/migrate.js` |

### 2.2 内容与归属

| 表 | 关键列 | 约束与关系 |
|---|---|---|
| `articles` | `id` TEXT PK、`title`、`content`、`highlights` JSON 字符串、四个 `source_*` 元数据列、`created_at`、`updated_at`、`user_id` | `user_id` 非空 → `auth_users(id) ON DELETE RESTRICT`；`UNIQUE(id, user_id)` |
| `article_blocks` | `id` TEXT PK、`article_id`、`type` CHECK(`text`/`image`)、`content`、`thumbnail`、`sort_order`、`created_at` | `article_id` → `articles(id) ON DELETE CASCADE` |
| `tags` | `id` INTEGER PK AUTOINCREMENT、`name` `COLLATE NOCASE`、`created_at`、`updated_at`、`user_id` | `UNIQUE(user_id, name COLLATE NOCASE)`、`UNIQUE(id, user_id)`；`user_id` → `auth_users` |
| `article_tags` | `article_id`、`tag_id`、`user_id`、`created_at` | PK(`article_id`,`tag_id`)；复合外键 `(article_id,user_id)` → `articles(id,user_id)`、`(tag_id,user_id)` → `tags(id,user_id)`，均 `ON DELETE CASCADE` |
| `vocabulary` | `id` TEXT PK、`word` `COLLATE NOCASE`、释义/音标/词性/例句、`article_id`、`saved_at`、`next_review`、`review_count`、`ease_factor`、`interval`、`context_line`、`raw`、`start_offset`、`end_offset`、`user_id` | `UNIQUE(user_id, word COLLATE NOCASE)`；`article_id` → `articles(id) ON DELETE SET NULL`；`user_id` → `auth_users` |
| `article_analyses` | `id` INTEGER PK、`article_id`、`page_number` DEFAULT 1、`content_hash`、`analysis`、`model`、`prompt_version`、`created_at`、`updated_at` | `UNIQUE(article_id,page_number,content_hash,prompt_version)`；`article_id` → `articles` `ON DELETE CASCADE` |
| `article_translation_cache` | `id` INTEGER PK、`article_id`、`page_number`、`content_hash`、`target`、`source` DEFAULT `'auto'`、`provider` DEFAULT `'deeplx'`、`translation`、`created_at`、`updated_at` | `UNIQUE(article_id,page_number,content_hash,source,target,provider)`；`article_id` → `articles` `ON DELETE CASCADE` |

> `provider` 列默认值 `'deeplx'` 是历史遗留；当前 `/api/translate` 固定写入 `provider='baidu'`（`backend/server.js:3062`、`3097–3099`）。

### 2.3 索引与触发器（实际存在）

| 索引 | 表 / 列 |
|---|---|
| `articles_updated_at_idx` | `articles(updated_at DESC)` |
| `articles_user_updated_at_idx` | `articles(user_id, updated_at DESC)` |
| `article_blocks_article_order_idx` | `article_blocks(article_id, sort_order)` |
| `article_tags_tag_idx` | `article_tags(tag_id, article_id)` |
| `vocabulary_saved_at_idx` | `vocabulary(saved_at DESC)` |
| `vocabulary_user_saved_at_idx` | `vocabulary(user_id, saved_at DESC)` |
| `article_analyses_lookup_idx` | `article_analyses(article_id, content_hash, prompt_version)` |
| `article_analyses_page_lookup_idx` | UNIQUE(`article_id,page_number,content_hash,prompt_version`) |

触发器（均来自 `001-account-ownership.sql:209–227`、`002-...sql:166–184`）：

- `vocabulary_article_owner_insert`：插入生词时，若 `article_id` 非空且对应文章的 `user_id` 与生词 `user_id` 不一致，则 `RAISE(ABORT, 'Vocabulary article owner mismatch')`。
- `vocabulary_article_owner_update`：更新 `article_id`/`user_id` 时执行同样的归属校验。

## 3. Guest 库表结构

Guest 库保留**旧版无归属结构**，共 8 张表：`auth_users`、`articles`、`article_blocks`、`tags`、`article_tags`、`vocabulary`、`article_analyses`、`article_translation_cache`（其中 `article_analyses`、`article_translation_cache` 含 `page_number`/`source`/`provider` 等由启动迁移补出的列）。

| 表 | 与 Admin 库的关键差异 |
|---|---|
| `auth_users` | 只有 `id`、`username`、`password_hash`、`created_at`、`updated_at`；**无 `role`、`is_active`** |
| `articles` | **无 `user_id`**；有四个 `source_*` 列（由 `backend/db.js` 的启动迁移补加） |
| `tags` | 全局唯一 `name COLLATE NOCASE`，**无 `user_id`** |
| `article_tags` | 只有 `(article_id, tag_id, created_at)`，**无 `user_id`**，外键直接指向两表主键 |
| `vocabulary` | `word UNIQUE COLLATE NOCASE`（全库唯一），**无 `user_id`**；有 `start_offset`/`end_offset` |
| `article_analyses` / `article_translation_cache` | 与 Admin 库列基本一致，但归属完全依赖库隔离 |
| `guest_access_settings` / `migrations` | **不存在** |

Guest 库索引（6 个）：`articles_updated_at_idx`、`article_blocks_article_order_idx`、`article_tags_tag_idx`、`vocabulary_saved_at_idx`、`article_analyses_lookup_idx`、`article_analyses_page_lookup_idx`。**无触发器**。

> Guest 开关在 Admin 库、Guest 业务数据在 Guest 库，这是有意设计。单库恢复不会联动另一库，需人工复核一致性。

## 4. 启动迁移与就绪检查

`backend/db.js` 在**打开每个库时**执行 `migrate()`（`:127–198`）：

1. 单条 `immediate()` 事务内执行 `schemaSql`（`CREATE TABLE IF NOT EXISTS`）、用户名大小写重建、容错 `ALTER TABLE ADD COLUMN`、唯一索引创建与翻译缓存表重建。
2. 提交前执行 `foreign_key_check`，有违规则整批回滚。
3. 事务外设置 `journal_mode=WAL`、`foreign_keys=ON`（`:200–207`）。

`backend/database-readiness.js` 在启动监听前检查 Admin 库必须同时具备：

- `migrations` 表中已记录 `001-account-ownership` 与 `002-strict-ownership-and-account-status`；
- `auth_users` 含 `role` 与 `is_active` 列。

不满足时拒绝监听并提示备份后运行 `npm --prefix backend run db:migrate`（`backend/server.js:382–396`、`3315–3329`）。

## 5. 版本化归属迁移

| 迁移 | 作用 |
|---|---|
| `001-account-ownership.sql` | 要求恰好一个旧账号（由 `__LEGACY_OWNER_ID__` 占位符注入，见 `backend/scripts/migrate.js:34–69`）；把历史文章/标签/生词归属到该账号；加入 `role` 列；重建表并加复合外键、唯一索引、8 个索引与 2 个归属触发器 |
| `002-strict-ownership-and-account-status.sql` | 将 `user_id` 改为非空；加入 `is_active`；按 `(user_id,name)` / `(user_id,word)` 唯一；保留文章块、分析、翻译缓存及 ID/时间戳 |

迁移按文件名顺序执行、以 ID 去重、单事务提交；`deploy/migrate.sh` 显式指向 `/data/deepread/app.db`，**不触碰 Guest 库**（`DEPLOYMENT.md` §8）。

## 6. 数据归属与查询约束

- 普通/管理员：所有内容查询追加 `user_id = ?`（`backend/server.js:529–545`）。
- Guest：整个库即共享空间，不追加归属条件；媒体命名空间为 `guest/<userId>/`。
- 文章保存：事务内复核归属，防止并发下所有权变更（`backend/server.js:2554–2587`）。
- 账号删除：事务内按 `user_id` 删除 `article_tags`、`vocabulary`、`tags`、`articles`、`auth_users`，并先暂存媒体目录，失败时恢复（`backend/server.js:836–914`）。
- 导出：按 `user_id` 过滤文章、块、标签、生词、分析、翻译缓存，排除账号凭据与上传文件（`backend/server.js:553–599`）。

## 7. 本地库快照（仅供参照，非生产数据）

2026-12-06 只读查询 `data/` 下本地库：

| 库 | 观测 |
|---|---|
| `app.db` | `auth_users` 4 行（1 administrator + 3 user，均 active）；`articles` 7、`article_blocks` 20、`tags` 6、`article_tags` 7、`vocabulary` 51、`article_analyses` 12、`article_translation_cache` 18；`guest_access_settings.is_active=1`；`migrations` 两条均已应用 |
| `guest.db` | `auth_users` 1 行、`tags` 1 行，其余业务表 0 行；无 `migrations` 表；WAL 与外键均启用 |

> 行数会随使用变化，仅用于确认结构差异与隔离，不应视为生产环境基线。
