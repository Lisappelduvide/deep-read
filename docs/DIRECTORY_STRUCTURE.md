# DeepRead 项目目录结构

> 本文说明当前工作区各目录与关键文件的职责，所有条目均来自实际文件清单。
> 系统视角见 [ARCHITECTURE.md](./ARCHITECTURE.md)；表结构见 [DATABASE_DESIGN.md](./DATABASE_DESIGN.md)。

## 1. 顶层结构

```text
deep-read/
├── src/                       # React 前端源码
├── backend/                   # Express API、数据层与维护脚本
├── deploy/                    # 生产部署脚本、systemd 单元、迁移 SQL、Nginx 配置
├── data/                      # 本地 SQLite 数据库与备份（gitignore）
├── uploads/                   # 本地媒体文件（gitignore）
├── public/                    # Vite 静态资源
├── dist/                      # 前端构建产物（gitignore，生产由 npm run build 生成）
├── docs/                      # 技术文档（本目录）
├── .github/workflows/test.yml # CI：install → lint → npm test
├── .env.example               # 生产向配置模板
├── .gitignore
├── index.html                 # Vite 入口 HTML
├── package.json               # 前端脚本与依赖
├── package-lock.json
├── README.md / README.zh-CN.md
├── DEPLOYMENT.md              # 部署与运维手册
└── vite.config.js             # 开发服务器 /api 与 /uploads 代理
```

证据：`package.json:6–16`（脚本）、`vite.config.js:5–20`（代理）、`.github/workflows/test.yml:29–39`（CI 步骤）。

## 2. 前端 `src/`

| 路径 | 职责 |
|---|---|
| `src/main.jsx` | React 挂载入口 |
| `src/App.jsx` | 登录态、路由表、导航、页面装配与角色重定向（`:183–512`） |
| `src/api/http.js` | `fetch` 封装，统一错误处理与 204 处理 |
| `src/api/articles.js` | 文章列表缓存、CRUD、标签、图片上传（`:4–110`） |
| `src/api/vocabulary.js` | 生词 CRUD 与查词状态 |
| `src/api/adminUsers.js` | 管理员概览、账号管理、Guest 开关 |
| `src/api/analysis.js` / `translation.js` / `dictionary.js` / `export.js` / `migrate.js` / `normalize.js` | 分析、翻译、查词、导出、迁移与响应归一化 |
| `src/components/article/` | 块编辑器 `ArticleInput.jsx`、草稿逻辑、样式与测试 |
| `src/components/reader/` | 阅读器 `Reader.jsx`、段落渲染 `Paragraph.jsx`、高亮面板 `HighlightsPanel.jsx`、迁移提示 |
| `src/components/ui/` | 确认框、词典卡、笔记编辑器、改密弹窗、Tooltip、用户菜单 |
| `src/hooks/useDraft.js` | 草稿状态管理 |
| `src/pages/` | 路由页面：`HomePage`、`ArticlesPage`、`ReaderPage`、`VocabularyPage`、`ArticleNotesPage`、`NotesPage`、`ProfilePage`、`UserManagementPage`、`AdministratorHomePage` |
| `src/routing/access.js` | 角色白名单、导航项、重定向规则（`:17–60`） |
| `src/utils/id.js` | 前端 ID 生成器（规避 `crypto.randomUUID()` 在非安全上下文不可用） |
| `src/utils/storage.js` | 安全的 localStorage 封装 |
| `src/styles/` | 全局、页面与主题样式 |
| `src/assets/` | 图片素材 |

前端测试文件：`src/pages/ReaderPage.test.js`、`src/components/article/ArticleInput.test.js`、`src/routing/access.test.js`、`access.routes.test.js`、`app-access.test.js`。测试入口见 `package.json:14`。

## 3. 后端 `backend/`

### 3.1 运行时文件

| 路径 | 职责 |
|---|---|
| `backend/server.js` | Express 应用：路由、认证、权限、业务、媒体、静态托管、优雅关闭（3332 行） |
| `backend/db.js` | 两个 SQLite 连接、`schemaSql`、启动迁移、请求级切库代理（`:13–217`） |
| `backend/paths.js` | `DATABASE_PATH` / `GUEST_DATABASE_PATH` / `UPLOADS_PATH` 唯一解析入口与同文件拦截 |
| `backend/database-readiness.js` | 启动前检查 001/002 迁移与 `role`/`is_active` 列 |
| `backend/password.js` | scrypt 哈希与恒定时间校验 |
| `backend/client-ip.js` | 登录限流用的真实 IP 提取（只信任回环代理的 `X-Real-IP`） |
| `backend/guest-management.js` | Guest 开关、系统账号信息、跨库一致性诊断 |
| `backend/remote-image-guard.js` | SSRF 防护：IP 校验、DNS 固定连接、重定向逐级校验 |
| `backend/cleanupUploads.js` | 临时上传文件清理（默认 24h，支持 `--dry-run`） |
| `backend/admin-overview.js` | 管理员概览统计查询 |
| `backend/.env.example` | 开发向配置模板 |
| `backend/package.json` | 后端脚本与依赖 |

### 3.2 维护脚本 `backend/scripts/`

| 路径 | 职责 |
|---|---|
| `bootstrap-administrator.js` | 交互式创建首位管理员（密码不落环境变量/日志） |
| `migrate.js` | 按文件名顺序执行 `deploy/migrations/*.sql`，幂等记录到 `migrations` 表 |
| `admin-database-path.js` | 解析并校验 Admin 库路径 |
| `backup.js` | 双库在线热备、完整性校验、保留策略（唯一实现） |
| `restore.js` | 单库恢复、源校验、安全快照、自动回滚 |
| `verify-restore.js` | 恢复后三层只读校验（结构/业务/应用） |

### 3.3 测试 `backend/test/`

- 顶层 `*.test.js`：鉴权、越权、文章完整性/内容、SSRF、限流、备份恢复、路径清理、状态同步、优雅关闭、恢复演练等。
- `helpers/test-db.js`：在加载任何 DB 模块**之前**设置隔离环境变量并做路径熔断，防止测试触碰真实库/uploads。
- `helpers/http.js`：隔离 HTTP 测试辅助。
- `helpers/recovery-fixtures.js`：恢复演练的确定性 fixture。

> 测试文件清单与覆盖范围将在第二批新增的 `docs/TESTING.md` 中说明（当前尚未创建）。

## 4. 部署 `deploy/`

| 路径 | 职责 |
|---|---|
| `install.sh` / `update.sh` | 首次安装与日常更新 |
| `backup-db.sh` / `backup.sh` | 备份入口（`backup.sh` 为兼容包装） |
| `restore-db.sh` / `import-db.sh` | 恢复与导入 |
| `migrate.sh` | 迁移包装（显式传两库路径，`LEGACY_OWNER` 默认 `carolc`） |
| `check.sh` | 健康巡检（进程、API、DB、权限、timer、Mihomo 等） |
| `reset-db.sh` | **危险脚本**：永久删除生产库（见 [DEPLOYMENT.md](../DEPLOYMENT.md) 的红色警告） |
| `deepread-deploy.sh` + `.service` / `.timer` | 定时检查远端并调用 `update.sh main` |
| `deepread-backup.service` / `.timer` | 每日 03:00 双库备份 |
| `deepread-cleanup.service` / `.timer` | 每日 03:30 临时文件清理 |
| `ecosystem.config.cjs` | PM2 进程定义（路径、环境变量、超时、日志） |
| `nginx.conf` | Nginx 反代配置（`/api/`、`/uploads/`、`/` 均为 `proxy_pass`） |
| `migrations/001-account-ownership.sql` | 归属迁移：引入 `user_id`、`role`、唯一索引与触发器 |
| `migrations/002-strict-ownership-and-account-status.sql` | 严格归属：非空 `user_id`、`is_active`、复合外键 |

## 5. 数据与媒体目录

```text
data/
├── app.db / app.db-wal / app.db-shm       # Admin 库（gitignore）
├── guest.db / guest.db-wal / guest.db-shm # Guest 库（gitignore）
├── backups/                               # 本地备份（gitignore）
└── username-case-test/                    # 用户名大小写迁移测试用副本

uploads/
├── temp/                                  # 全局临时上传
├── users/<userId>/                        # 普通/管理员媒体
│   ├── temp/
│   └── articles/<articleId>/*.webp (+ _thumb.webp)
└── guest/<userId>/                        # Guest 媒体（结构与 users 相同）
```

生产环境这些路径由环境变量指向 `/data/deepread/*`；本地默认见 `backend/paths.js:19–30`。媒体访问不由 Nginx 直接静态暴露，而是经 Node 归属校验路由，见 [ARCHITECTURE.md](./ARCHITECTURE.md) §7.2。

## 6. 文档目录 `docs/`

| 路径 | 说明 |
|---|---|
| `ARCHITECTURE.md` | 系统架构（第一批） |
| `DIRECTORY_STRUCTURE.md` | 本文件（第一批） |
| `DATABASE_DESIGN.md` | 双库表结构与迁移（第一批） |
| `CONFIGURATION.md` | 环境变量与部署配置（第一批） |
| `FEATURES.md`、`TECHNICAL_IMPLEMENTATION.md`、`API_REFERENCE.md`、`TESTING.md` | 第二批新增（尚未创建） |
| `DISASTER_RECOVERY.md` | 灾难恢复手册（保留原文） |
| `PRODUCTION_VERIFICATION.md` | 生产待验证清单 |
| `audits/PHASE_03_ACCEPTANCE.md` | 阶段 03 历史归档，保留原文 |

> `.workbuddy-ai/audit-reports/` 下的 S3/S4 报告是内部审计过程产物，不属于对外技术文档体系，请勿删除或覆盖。
