# DeepRead 技术实现说明

> 本文只记录**底层机制与代码级实现**：数据如何在进程、数据库和文件系统之间流转，以及关键不变量如何被保证。
> 所有结论均附当前代码位置；未验证事项明确标注。

| 相关文档 | 内容 |
|---|---|
| [API_REFERENCE.md](./API_REFERENCE.md) | 47 个接口逐个契约 |
| [CONFIGURATION.md](./CONFIGURATION.md) | 环境变量清单 |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | 总体分层 |
| [DATABASE_DESIGN.md](./DATABASE_DESIGN.md) §5 | 归属迁移 |

<details>
<summary>目录</summary>

1. [启动门禁与关闭流程](#1-启动门禁与关闭流程)
2. [请求上下文与双库路由](#2-请求上下文与双库路由)
3. [认证与会话实现](#3-认证与会话实现)
4. [角色守卫实现](#4-角色守卫实现)
5. [文章保存：并发锁与三阶段提交](#5-文章保存并发锁与三阶段提交)
6. [媒体处理与访问控制](#6-媒体处理与访问控制)
7. [远程图片下载的 SSRF 防护](#7-远程图片下载的-ssrf-防护)
8. [翻译、分析与缓存](#8-翻译分析与缓存)
9. [导入导出与批量同步](#9-导入导出与批量同步)
10. [备份、恢复与校验脚本](#10-备份恢复与校验脚本)
11. [测试相关代码钩子](#11-测试相关代码钩子)
12. [已知实现边界](#12-已知实现边界)

</details>

---

## 1. 启动门禁与关闭流程

- **生产前检查**：`NODE_ENV=production` 时缺少 `AUTH_SESSION_SECRET`、`AUTH_USERNAME`、`AUTH_PASSWORD` 会直接抛错（`backend/server.js:259–264`）。
- **数据库就绪检查**：以主模块运行时，若 Admin 库已有账号但缺失必需迁移/列，`assertAdminDatabaseReady()` 记录错误并在 `require.main === module` 分支退出（`backend/server.js:382–396`、`3315–3330`；`backend/database-readiness.js`）。
- **双库同文件拦截**：`assertDistinctDatabasePaths()` 在 `db.js` 打开任何连接前调用（第 11 行），实现见 `backend/paths.js:74–81`。
- **优雅关闭**：`installGracefulShutdown()`（`backend/server.js:3248–3310`）收到 SIGTERM/SIGINT 后 `server.close()` 停止接新请求，`closeIdleConnections()` 释放空闲 keep-alive，等待在途请求；超时 `SHUTDOWN_TIMEOUT_MS`（默认 4000 ms）后 `closeAllConnections()` 强制断开并关闭两个数据库。重复信号直接强制退出。`noExit` 选项供测试在进程内验证同一路径。

## 2. 请求上下文与双库路由

- `backend/db.js` 建立 `adminDb` 与 `guestDb` 两个连接，并导出一个 `Proxy` 对象 `db`：在 `AsyncLocalStorage` 保存的当前请求上下文中解析到对应连接（`backend/db.js:209–221`）。
- 全局 `/api` 中间件在鉴权通过后调用 `runWithDatabase(session.database, next)`，把请求绑定到其会话所属库（`backend/server.js:484–495`）。
- 归属条件统一由三个函数生成（`backend/server.js:529–545`）：
  - `isOwnedAccountRequest(req)`：Guest 返回 `false`，其他角色 `true`；
  - `ownerPredicate(req, alias)`：`user_id = ?` 或恒真 `1 = 1`；
  - `ownerParameters(req)`：返回 `[userId]` 或空数组。
- **Guest 不加归属条件不是遗漏**：Guest 库整体就是共享命名空间，无 `user_id` 列；普通/管理员库则必须追加归属条件。参见 [DATABASE_DESIGN.md](./DATABASE_DESIGN.md)。
- 媒体命名空间与库保持一致：`mediaNamespace()` 返回 `guest` 或 `users`（`backend/server.js:2138–2140`）。

## 3. 认证与会话实现

| 机制 | 实现 | 代码位置 |
|---|---|---|
| 密码存储 | `scrypt` + 16 字节随机盐，`timingSafeEqual` 比较 | `backend/password.js:3–13` |
| 登录查库 | 先查 Admin 库；Guest 开关开启且用户名匹配配置时再查 Guest 库；二者同名时优先 Admin 库 | `backend/server.js:398–414` |
| 登录限流 | 按客户端 IP 10 次 / 15 分钟；成功后清零 | `backend/server.js:284–285`、`369–380` |
| 客户端 IP | 仅当 socket 对等端是回环地址时信任 `X-Real-IP`；显式忽略 `X-Forwarded-For` | `backend/client-ip.js:26–42` |
| 会话存储 | 进程内存 `Map`，无持久化、不跨进程共享；定期清理过期项 | `backend/server.js:269–283` |
| 令牌 | 32 字节随机 hex + HMAC-SHA256 签名，比较用 `timingSafeEqual` | `backend/server.js:304–307`、`419–420` |
| Cookie | `deepread_session`，`HttpOnly`、`SameSite=Lax`、14 天；当前实现无 `Secure` 标志 | `backend/server.js:295–299` |
| 每次请求复核 | 校验签名 → 会话存在/未过期 → 用户名一致 → 角色与 `is_active` 未变；Guest 额外校验开关 | `backend/server.js:301–332` |
| 会话失效 | 改密码、管理员重置密码、关闭 Guest 访问、删除账号时清除对应会话 | `backend/server.js:460–470`、`642–660`、`813–821`、`873–877` |

> 注意：`setSessionCookie()` 中 `secure` 变量被硬编码为空字符串（`backend/server.js:297`），因此即使 `NODE_ENV=production` 也不带 `Secure`。生产部署应通过 HTTPS 反向代理并评估该行为；此项属**待确认的设计取舍**，本文不宣称已修复。

## 4. 角色守卫实现

守卫都在全局 401 鉴权之后执行，因此未登录请求统一返回 401，已登录但角色不符返回 403。

| 守卫 | 允许角色 | 用途 | 位置 |
|---|---|---|---|
| `requireReadingRole` | `user`、`guest` | 文章列表/详情、生词列表 | `backend/server.js:497–509` |
| `requireNonAdministrator` | `user`、`guest` | 所有个人业务写接口、媒体、导出、同步、翻译、分析 | `backend/server.js:518–527` |
| `requireAdministrator` | `administrator` | 管理端账号创建/改密/导出 | `backend/server.js:601–609` |
| `requireAdministratorDatabase` | `administrator` 且会话绑定 Admin 库 | 概览、账号列表、Guest 开关、账号删除 | `backend/server.js:611–616` |

- 管理端有四个接口只挂 `requireAdministrator`（`POST /api/admin/users`、`PATCH /api/admin/users/:id`、`PATCH /api/admin/users/:id/password`、`GET /api/admin/users/:id/export`），另外四个使用 `requireAdministratorDatabase`（`GET /api/admin/overview`、`GET /api/admin/users`、`PATCH /api/admin/guest`、`DELETE /api/admin/users/:id`）。逐行证据：`backend/server.js:619`、`629`、`643`、`663`、`691`、`712`、`837`、`917`。该差异有测试覆盖（`backend/test/admin-business-access.test.js`）。
- Eudic 同步接口在鉴权后无条件返回 403，属于产品决策而非配置缺失（`backend/server.js:1912–1920`）。

> **待确认（第一批遗留）：** `POST /api/auth/change-password` 只挂 `requireAuth`，未见服务端 Guest 角色排除；当前“Guest 不可自助改密”仅由前端隐藏入口实现（`src/components/ui/UserMenu.jsx:96–102`）。

## 5. 文章保存：并发锁与三阶段提交

`POST /api/articles` 是系统内事务边界最复杂的写路径（`backend/server.js:2389–2639`）：

1. **串行化**：以 `(database, userId, articleId)` 为键用 `articleSaveLocks` + Promise 链串行化同一文章的并发保存；`finally` 中释放并删除 Map 项，避免累积（`backend/server.js:2370–2387`）。
2. **输入校验**：标题必须是非空字符串、内容必须是字符串；来源元数据必须为对象，四个来源字段必须为字符串（`2392–2411`）。
3. **块归一化**：`normalizeArticleBlocks()` 只保留 `text`/`image` 且 `content` 为字符串的块；缺省 id 时生成 `block_*`，缺省时从已有文章内容构造单个 text 块（`102–118`）。
4. **图片归属校验**：`block.content` 必须匹配本账号本文章的 `/api/media/.../temp/...` 或已引用的旧路径；缩略图必须匹配本账号本文章的 `_thumb.webp` 或已引用路径（`2442–2488`）。
5. **阶段 A — 暂存**：把 temp 图片**复制**到 `uploads/<ns>/<userId>/articles/<articleId>/`（`COPYFILE_EXCL`），用 sharp 生成 400px/q70 缩略图；源文件保留至提交后（`2507–2547`）。
6. **阶段 B — 事务**：单个 `immediate()` 事务内完成文章 UPSERT 与 `article_blocks` 全量删除重建；`ON CONFLICT` 保留未显式提供的来源元数据（`source_*_provided` 标志），并带 owner guard（`2549–2587`）。
7. **阶段 C — 清理**：提交成功后才删除不再引用的旧图片与 temp 源文件；任一阶段失败则删除本次新暂存文件、保留 temp 源文件（`2590–2636`）。
8. 返回文章中不含完整 `content` 预览以外的额外大字段；完整块列表随响应返回（`2611–2625`）。

`GET /api/articles/:id` 在无 `article_blocks` 时回退为单个 text 块，兼容旧数据（`backend/server.js:120–125`、`2343–2358`）。

删除文章同样先在一个 `immediate()` 事务内收集图片 URL + 删除行，提交后才清理文件；文件删除失败仅记录告警，不回滚数据库（`backend/server.js:2641–2673`）。

## 6. 媒体处理与访问控制

### 6.1 处理管线

- 允许 MIME：JPEG/PNG/GIF/WebP；单张上限 10 MB（`backend/server.js:33–35`）。
- `processImageBuffer()`：exif 自动旋转 → 等比缩放至最大宽 1600px（不放大）→ WebP q80；生成 `image_*` 文件名（`backend/server.js:41–57`）。
- `saveImageToTemp()` 写入 `uploads/<users|guest>/<userId>/temp/`，以 `wx` 独占创建，返回 `/api/media/<ns>/<userId>/temp/<file>`（`backend/server.js:62–65`、`94–100`）。
- 保存文章时生成缩略图：`resize({width:400})` + WebP q70（`backend/server.js:2528–2533`）。
- 临时目录清理由 `backend/cleanupUploads.js` 完成：扫描数据库引用的 URL，只删除未被引用且超过 `UPLOAD_TEMP_TTL_HOURS`（默认 24h）的文件；路径用 `assertWithin` 边界检查；`--dry-run` 支持预演（`cleanupUploads.js:31`、`76–122`、`142–148`）。

### 6.2 读取校验

`/api/media/:namespace/:userId/...` 三条路由共同执行三重校验（`backend/server.js:2142–2199`）：

1. **身份匹配**：namespace 必须等于当前角色的命名空间，`userId` 必须等于会话 userId；
2. **路径边界**：`path.resolve()` 之后必须仍在 `uploadsBase` 之内；
3. **数据库引用**：文章级 URL 必须在 `article_blocks` 的 image 块 `content`/`thumbnail` 中被引用。

响应统一带 `Cache-Control: private, no-store` 与 `X-Content-Type-Options: nosniff`（`backend/server.js:2146–2153`）。

旧版 `/uploads/articles/...` 路由额外要求：会话存在、管理员与 Guest 被拒、数据库引用存在、路径在 `legacyUploadsRoot` 内（`backend/server.js:2201–2252`）。**生产 Nginx 必须把这些请求代理回 Node**，不得用 `alias` 静态暴露，详见 [DEPLOYMENT.md](../DEPLOYMENT.md) §10.2。

## 7. 远程图片下载的 SSRF 防护

`backend/remote-image-guard.js` 实现了一条独立于普通 `fetch` 的下载路径：

- 仅允许 http/https，拒绝 URL 中的用户名密码、非白名单端口（`validateUrl()`）；
- DNS 解析后校验 IP 为公网地址，`isPublicIp()` 屏蔽私网/回环/链路本地等；
- 使用自定义 `undici.Agent` 把连接 IP 固定到 DNS 校验结果，避免 DNS rebinding；TLS 校验主机名；
- 手工处理重定向：限制跳数、检测循环、每一跳重新做 host/IP 校验（`remote-image-guard.js:403–407`）；
- 限制 MIME 与 10 MB 下载体积、15 秒超时；
- 错误以 `RemoteImageError` 的 `code` 映射到 HTTP 状态码（例如 `TOO_LARGE`→413、`TIMEOUT`→408、`PROXY_NOT_SUPPORTED`→403），见 `backend/server.js:2300–2322`。
- **配置 `IMAGE_DOWNLOAD_PROXY` 时直接拒绝下载**（`remote-image-guard.js:388–397`）；PM2 配置中的 `HTTP_PROXY` 类变量不被这条路径消费。

## 8. 翻译、分析与缓存

### 8.1 翻译

- 空行分段，过滤独立章节标记，逐段调用百度 AI 翻译；`provider` 固定为 `baidu`（`backend/server.js:3056–3092`）。
- 缓存键：`(article_id, page_number, content_hash, target, source, provider)`；`content_hash` 由归一化后的段落拼接计算，并兼容旧的原始文本哈希（`backend/server.js:3066–3084`、`3097–3099`）。
- 传入 `articleId` 时先校验归属，未找到返回 404（`backend/server.js:3069–3072`）。

### 8.2 分析

- provider 选择顺序：请求参数 `?provider` → `ANALYSIS_PROVIDER` → 按 `OPENAI_API_KEY` / `GOOGLE_GEMINI_API_KEY` 推断 → `fallback`（`backend/server.js:3115–3118`）。
- 缓存键由 `(owner, articleId, pageNumber, contentHash, promptVersion)` 组成（`backend/server.js:991–1003`）。
- 若前端带 `X-Analysis-Request-Id`，用 `analysisGenerations` 计数与 `cancelledAnalysisRequests` 集合防止过期响应写入缓存；清除缓存接口复用同一 generation 键（`backend/server.js:2675–2704`、`3142–3155`、`3180`）。
- 缓存写入是 best-effort：仅当结果有实质内容且来源不是 fallback 时才写；网络错误返回本地 fallback 结果，非网络错误返回 502（`backend/server.js:3170–3217`）。

## 9. 导入导出与批量同步

- `buildAccountExport()` 从当前会话所属库读取文章、块、标签、关联、生词、分析缓存、翻译缓存；排除账号凭据、会话、草稿、上传文件本体与未确认归属的浏览器键（`backend/server.js:553–599`）。
- 用户导出与管理员导出都在 `immediate()` 事务内构造，响应带 `Content-Disposition`，`Cache-Control: no-store`（`backend/server.js:916–964`）。
- `POST /api/sync` 把文章/生词数组放进**一个** `immediate()` 事务：先做所有权校验（跨账号 id 抛 409），再批量 UPSERT；`SyncValidationError` 映射为 400/409，其余错误 500（`backend/server.js:2920–3046`）。

## 10. 备份、恢复与校验脚本

| 脚本 | 关键实现 | 位置 |
|---|---|---|
| `backup.js` | SQLite 在线备份 API（WAL 安全），源与目标都做 `PRAGMA integrity_check`，按 `BACKUP_RETENTION` 裁剪，目录权限 `0700` | `backend/scripts/backup.js:8–16`、`72–119`、`138–173` |
| `restore.js` | 结构/标签校验 → 安全快照 → 停 PM2 → 替换库文件 → 清理陈旧 WAL/SHM → 健康检查；支持 `--backup-dir` 与测试故障注入 | `backend/scripts/restore.js:91–117`、`155–179`、`185–306` |
| `verify-restore.js` | 三层独立校验：structural（完整性/表列/外键/WAL）、business（行数、文章-块一致性、图片/生词引用、命名空间隔离）、application；三层全过才 `ok: true` | `backend/scripts/verify-restore.js:8–21`、`99–200`、`203–274` |
| `migrate.js` | 按 `deploy/migrations/*.sql` 顺序应用，记录到 `migrations` 表 | `backend/scripts/migrate.js` |

定时任务：`deepread-backup.timer` 每日 03:00，`deepread-cleanup.timer` 每日 03:30（`deploy/deepread-backup.timer:6`、`deploy/deepread-cleanup.timer:6`）。**生产是否已激活须现场确认**，本文不作通过断言。

## 11. 测试相关代码钩子

- `installGracefulShutdown` 支持 `noExit: true`，供测试在进程内走同一关闭路径（`backend/server.js:3255`）。
- `backend/test/helpers/test-db.js` 在加载 `db.js`/`server.js` **之前**设置隔离的环境变量：系统临时目录、fuse 边界检查、清空外部 API 凭据、仅监听 127.0.0.1 的临时端口（`test-db.js:70–122`、`128–195`）。
- `backend/scripts/restore.js:179–181` 提供 `DEEPREAD_RESTORE_TEST_FAIL_STAGE` 故障注入，仅 `NODE_ENV=test` 生效。
- 测试文件、脚本与运行结果的区分见 [TESTING.md](./TESTING.md)。

## 12. 已知实现边界

- 会话在内存、不跨进程；多实例部署需要外部会话方案（当前未提供）。
- Cookie 无 `Secure` 标志（见 §3）。
- 双库备份/恢复不是原子操作；Guest 开关在 Admin 库、Guest 数据在 Guest 库，单库恢复后需复核（`backend/guest-management.js:51–81`）。
- `uploads` 不在数据库备份链路内，需单独文件备份。
- `backend/server.js` 使用 `undici` 但 `backend/package.json` 未声明该依赖（当前从根目录 `node_modules` 解析）— **构建风险，待确认**。
