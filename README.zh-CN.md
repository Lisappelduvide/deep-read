# DeepRead

简体中文 | [English](./README.md) | [文档站](https://lisappelduvide.github.io/deep-read/)

<div align="center">

![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white) ![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white) ![Vite 8](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white) ![Express 5](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white) ![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white) [![Documentation](https://img.shields.io/badge/docs-GitHub%20Pages-0b7285)](https://lisappelduvide.github.io/deep-read/)

</div>

DeepRead 是一个自托管的英文文章阅读平台，支持多账号与用户数据隔离，旨在提供集文章管理、沉浸式阅读和英语学习于一体的阅读体验。

## 核心功能

- 文章管理：基于块（Block）的文章编辑器，支持文章创建与编辑。
- 在线阅读：提供分页阅读器，支持文本高亮、查词等功能。
- 生词本：集中管理阅读过程中积累的生词，方便后续复习。
- AI 辅助学习：集成 AI 翻译与文章分析功能，辅助理解文章内容。
- 多账号隔离：支持不同账号独立使用，各自的文章、阅读记录及学习数据隔离。
- 自托管部署：支持自行部署网站和管理个人阅读数据。

> **提示：** 完整生产运维手册参见 [DEPLOYMENT.md](./DEPLOYMENT.md)。

## 目录

<details>
<summary>展开全部章节</summary>

- [功能特性](#功能特性)
- [技术栈](#技术栈)
- [项目结构](#项目结构)
- [环境要求](#环境要求)
- [安装](#安装)
- [本地开发](#本地开发)
- [生产部署](#生产部署)
- [配置说明](#配置说明)
- [用户角色与权限](#用户角色与权限)
- [数据存储](#数据存储)
- [常见问题](#常见问题)
- [当前限制](#当前限制)
- [验证方式](#验证方式)

</details>

## 功能特性

| 领域 | 实现 |
|---|---|
| 📚 文章库 | 创建和编辑文章，可以直接粘贴文字和图片、导入 TXT 文件，记录文章来源 URL 和作者信息，并提供文章浏览、搜索、排序及标签管理功能，方便统一整理和查找。 |
| 📖 阅读器 | 按每页 1,800 个字符分页，记录上次阅读进度，调整字号大小，切换白天/黑夜主题。 |
| ✏️ 标注 | 点击单词即可查词；选中文本可标记下划线并添加笔记；高亮生词本中已有的单词。 |
| 🔤 生词本 | 保存单词时可记录释义、音标、词性、例句、文章上下文。支持搜索、排序和按文章分组单词。Eudic 同步已对所有角色禁用（接口返回 403）。 |
| 🌐 翻译与分析 | 支持通过 Baidu AI 实现文章逐页翻译，并集成 OpenAI、Gemini 及本地回退方案，提供段落与句子级分析功能。使用相关 AI 服务需要配置个人 API 凭据。 |
| ⚙️ 管理 | 概览统计，创建/启用/停用/删除账号，重置密码，导出账号数据，以及启用或停用游客账号。 |
| 📦 可移植性 | 用户可将自身数据导出为 JSON。本项目提供数据库备份、恢复、导入和迁移脚本。 |

## 技术栈

| 层次 | 组件 |
|---|---|
| 前端 | React 19、React Router 7、Vite 8、lucide-react、axios、oxlint |
| 后端 | Node.js（部署要求 22+）、Express 5、better-sqlite3、sharp、dotenv、cors |
| 数据库 | SQLite（WAL 模式）；Admin 与 Guest 使用独立的数据库文件 |
| 运维 | PM2、Nginx、systemd、Ubuntu；不提供容器镜像 |

## 项目结构

```text
deep-read/
├── src/                        # React 应用
│   ├── api/                    # 前端 API 封装
│   ├── components/             # article/、reader/ 与通用 UI 组件
│   ├── pages/                  # 路由页面（文章库、阅读器、生词本、管理等）
│   ├── routing/access.js       # 角色的导航与重定向
│   └── styles/                 # 全局与页面样式
├── backend/
│   ├── server.js               # Express API、认证、媒体路由、静态 SPA 托管
│   ├── db.js                   # SQLite 连接、表结构与迁移辅助逻辑
│   ├── scripts/                # 迁移、管理员初始化、备份、恢复
│   └── .env.example            # 开发环境配置模板
├── deploy/
│   ├── install.sh              # 首次生产安装
│   ├── update.sh               # 生产更新
│   ├── backup-db.sh / restore-db.sh / import-db.sh / migrate.sh / check.sh
│   ├── migrations/             # 账号相关的 SQL 迁移
│   ├── ecosystem.config.cjs    # PM2 进程定义
│   └── nginx.conf              # 反向代理配置
├── data/                       # 本地 SQLite 数据库（已 gitignore）
├── uploads/                    # 本地图片（已 gitignore）
├── .env.example                # 生产环境配置模板
├── package.json                # 前端脚本与共享依赖
├── vite.config.js              # 开发服务器对 /api 和 /uploads 的代理
└── DEPLOYMENT.md               # 详细部署与运维指南
```

## 环境要求

- **Node.js 22 或更高版本。** `deploy/install.sh` 会拒绝更低版本，且 Vite 8 要求 Node 22.13+ 或 24+。
- 部署与迁移脚本需要 **npm**、**Git** 以及 SQLite 命令行工具（`sqlite3`）。
- 生产环境：一台具备 `sudo` 的 Ubuntu 主机，并安装 PM2、Nginx 和 systemd。`deploy/install.sh` 会安装系统包和 PM2，且要求以非 root 的 `ubuntu` 用户运行。
- 翻译、分析和词典查询需要个人账号，缺少相应密钥时，无法使用对应的功能。

## 安装

```bash
git clone https://github.com/Lisappelduvide/deep-read.git
cd deep-read

npm ci
(cd backend && npm ci)

cp backend/.env.example .env
```

启动前请编辑 `.env`。服务端先加载仓库根目录的 `.env`，再加载 `backend/.env`；已设置的值不会被覆盖。实际被代码读取的变量参见[配置说明](#配置说明)。

准备数据库结构并创建第一位管理员：

```bash
npm --prefix backend run db:migrate
npm --prefix backend run db:bootstrap-administrator
```

`db:migrate` 会对配置的 Admin 数据库应用账号归属迁移。`db:bootstrap-administrator` 是交互式命令，会询问用户名和密码；若已存在管理员，则会拒绝执行。
`.env` 中的 `AUTH_USERNAME` / `AUTH_PASSWORD` 组合在启动时创建的是**普通账号**，而不是管理员。

## 本地开发

在两个终端分别运行 API 和 Vite 开发服务器：

```bash
# 终端 1 —— API，监听 http://127.0.0.1:3000
npm --prefix backend run dev
```

```bash
# 终端 2 —— 前端，监听 http://localhost:5173
npm run dev
```

Vite 会把 `/api` 和 `/uploads` 代理到 `http://127.0.0.1:3000`。常用检查命令：

```bash
curl http://127.0.0.1:3000/api/health    # {"status":"ok"}
npm run lint                             # oxlint
npm run build                            # 生产构建输出到 dist/
npm run preview                          # 预览构建后的前端
```

如果不需要自动重启，可用 `npm start` 代替 watch 命令运行 API。API 默认绑定 `127.0.0.1:3000`，并在生产模式下托管 `dist/` 且提供 SPA 回退。

## 生产部署

所有部署脚本都必须以非 root 用户从 `/opt/deepread/app` 目录运行。路径在脚本中定义，无法通过命令行参数修改。

```bash
# 首次安装（Ubuntu 主机）
bash deploy/install.sh

# 从指定分支应用更新（默认 main）
bash deploy/update.sh [branch]

# 运维操作
bash deploy/check.sh
bash deploy/backup-db.sh
bash deploy/restore-db.sh [backup-file]
bash deploy/migrate.sh

# 等效的 npm 脚本
npm run db:backup
npm run db:restore -- /path/to/backup.db
```

`install.sh` 会安装系统包和 PM2，配置 Nginx 与 systemd，准备 `.env`，用 `npm ci` 安装两套依赖树，备份数据库，执行迁移，构建前端，启动名为 `deepread` 的 PM2 进程，并执行健康检查。它**要求 `/data/deepread/app.db` 处已存在 Admin 数据库**；脚本不会创建或替换该数据库。

`update.sh` 会校验环境、要求工作区干净、通过 `git pull --ff-only` 拉取代码、重装依赖、备份数据库、执行迁移、重新构建前端、以更新后的环境重启 PM2，并检查健康端点。脚本没有自动回滚：如果更新在迁移之后失败，需要手动恢复数据库备份。

系统已安装 `deepread-deploy.timer` ，每五分钟检查 GitHub 并调用 `update.sh main`。请执行 `systemctl status deepread-deploy.timer` 查看状态；若该定时器已禁用或停止，请手动运行 `update.sh`。

| 运行时路径 | 用途 |
|---|---|
| `/opt/deepread/app` | 应用代码目录 |
| `/data/deepread/app.db` | Admin 数据库 |
| `/data/deepread/guest.db` | Guest 数据库 |
| `/data/deepread/backups` | 数据库备份（保留最近 30 份） |
| `/data/deepread/uploads` | 上传的媒体文件 |
| `/data/deepread/logs` | PM2 日志（`deepread-out.log`、`deepread-error.log`） |

Nginx 监听 80 端口，并把 `/api/`、`/uploads/` 以及所有 SPA 路由代理到 `127.0.0.1:3000`。PM2 根据 `deploy/ecosystem.config.cjs` 运行名为 `deepread` 的进程。

## 配置说明

此处不包含任何密钥值。请复制模板并填入自己的配置信息。

| 变量 | 用途 | 必填 / 默认值 |
|---|---|---|
| `NODE_ENV` | 运行模式；启用生产检查并限制 CORS | `development` 或 `production` |
| `HOST`, `PORT` | API 绑定地址与端口 | `127.0.0.1`、`3000` |
| `DATABASE_PATH` | Admin SQLite 数据库 | 默认 `<repo>/data/app.db`；生产脚本要求 `/data/deepread/app.db` |
| `GUEST_DATABASE_PATH` | Guest SQLite 数据库 | 默认位于 Admin 数据库同级的 `guest.db`；生产脚本要求 `/data/deepread/guest.db` |
| `AUTH_USERNAME`, `AUTH_PASSWORD` | 启动时初始化普通账号 | `NODE_ENV=production` 时必填 |
| `AUTH_SESSION_SECRET` | 为会话 Cookie 签名 | `NODE_ENV=production` 时必填 |
| `GUEST_USERNAME`, `GUEST_PASSWORD` | 共享访客登录凭据 | 启用访客登录时需要 |
| `CORS_ORIGIN` | 允许的跨域来源 | 默认为空；生产环境禁用跨域请求 |
| `UPLOADS_PATH` | 媒体根目录 | 默认 `<repo>/uploads` |
| `BAIDU_TRANSLATE_APPID`, `BAIDU_AI_TRANSLATE_API_KEY` | 翻译服务 | 使用 `/api/translate` 时需要 |
| `ANALYSIS_PROVIDER`, `ANALYSIS_PROMPT_VERSION` | 分析提供方（`openai`、`gemini`、`fallback`）与提示词版本 | 默认提示词版本 `v4` |
| `OPENAI_API_KEY`, `OPENAI_API_BASE`, `OPENAI_API_MODE`, `OPENAI_MODEL` | OpenAI 兼容的分析服务 | 若配置了其他提供方，则为可选 |
| `GOOGLE_GEMINI_API_KEY`, `GOOGLE_GEMINI_MODEL` | Gemini 分析 | 若配置了其他提供方，则为可选 |
| `MERRIAM_WEBSTER_LEARNERS_KEY` | 词典查询 | 可选 |
| `EUDIC_TOKEN` | 旧的 Eudic 辅助函数会读取，但同步接口已对所有角色禁用 | 不生效 |
| `IMAGE_DOWNLOAD_PROXY` | 一旦设置即**禁用**远程图片下载（`PROXY_NOT_SUPPORTED`） | 如需远程图片导入请留空 |
| `LEGACY_OWNER` | 归属迁移脚本使用的旧账号所有者 | `deploy/migrate.sh` 中默认为 `carolc` |
| `BACKUP_DIR`、`BACKUP_RETENTION` | 备份输出目录与每库保留份数（`0` 表示不裁剪） | 默认 `<db-dir>/backups`、`30` |
| `UPLOAD_TEMP_TTL_HOURS` | 未被引用临时上传文件的清理时限 | `24` 小时 |
| `SHUTDOWN_TIMEOUT_MS` | 优雅关闭时在途请求的超时时间 | `4000` 毫秒 |

模板中的 `ADMIN_KEY`、`TRANSLATE_PROVIDER` 和 `TRANSLATE_API_KEY` 项**当前服务端不会读取**。翻译路由始终使用 Baidu；代码中存在腾讯相关配置，但该路由不会选用它。完整变量清单见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。

会话保存在进程内存中，通过已签名的 `HttpOnly`、`SameSite=Lax` Cookie（`deepread_session`）传递，有效期为 14 天。API 重启后会话即失效，且不会在多个进程间共享。登录尝试按 IP 限流为每 15 分钟 10 次。

## 用户角色与权限

| 角色 | 创建方式 | 权限 |
|---|---|---|
| 管理员（Administrator） |  `db:bootstrap-administrator` 命令创建 | 管理员，可创建/启用/停用/重置/删除/导出账号。 |
| 普通用户（User） | 由管理员通过 `/api/admin/users` 创建 | 管理个人账号的文章、标签和生词，可自助修改密码以及导出 JSON阅读数据。 |
| 访客（Guest） | 访客访问开启时，可从独立的 Guest 数据库使用共享登录 | 权限同普通用户 (User)，但访客的数据共享。 |

自助修改密码要求至少 8 个字符；管理员创建或重置的密码要求至少 12 个字符。

## 数据存储

- **数据库：** SQLite，启用 WAL 模式与外键。Admin 数据库保存账号及账号所属内容；Guest 数据库保存共享的访客空间。启动时会检查必需的表结构与归属迁移。
- **数据表：** `auth_users`、`articles`、`article_blocks`、`tags`、`article_tags`、`vocabulary`、`article_analyses`、`article_translation_cache`、`guest_access_settings` 和 `migrations`。归属列与约束由 `deploy/migrations/` 下的两个迁移脚本应用。
- **媒体：** `UPLOADS_PATH`（默认 `<repo>/uploads`）包含 `users/<userId>/` 和 `guest/<userId>/` 目录，存放临时上传文件、每篇文章的 WebP 图片及缩略图。读取媒体需要有效会话、归属路径以及数据库中的引用记录。
- **浏览器状态：** 主题和阅读器字号存储在 `localStorage` 中；草稿与每篇文章的阅读状态按数据库和账号 ID 划分命名空间。
- **备份：** `deploy/backup-db.sh` 通过 WAL 安全快照创建备份并执行完整性检查，保留最近 30 份。`deploy/restore-db.sh` 会停止 PM2、创建恢复前备份、替换数据库、清理 WAL/SHM 文件，并重新执行健康检查。

## 常见问题

<details>
<summary>启动失败，提示 Admin database schema is not ready</summary>

请先备份 Admin 数据库，然后运行 `npm --prefix backend run db:migrate` 执行数据库迁移。归属迁移以及 `role`、`is_active` 列全部就绪之前，API 不会监听端口。

</details>

<details>
<summary>AUTH_USERNAME 账号无法访问管理页面</summary>

`AUTH_USERNAME` 对应的是普通账号，并非管理员。请运行 `npm --prefix backend run db:bootstrap-administrator` 创建管理员账号。

</details>

<details>
<summary>访客无法登录</summary>

请检查是否已配置 `GUEST_USERNAME` 和 `GUEST_PASSWORD`，确认访客账号已创建，并在管理端的用户管理页面检查访客访问权限是否已开启。

</details>

<details>
<summary>翻译或分析功能无响应</summary>

相关功能依赖外部 AI 服务，请检查对应服务的 API 凭据是否已正确配置。

</details>

<details>
<summary>更新失败</summary>

部署脚本不会自动回滚。请先运行 `bash deploy/restore-db.sh [backup-file]` 恢复备份，再运行 `bash deploy/update.sh main` 重新执行更新。

</details>

## 当前限制

- **账号管理**：暂不支持用户自主注册和密码找回，登录页面中的「Forgot password?」功能尚未实现。
- **文章导入**：不支持通过 URL 自动抓取网页或提取正文。来源 URL 仅作为文章元数据保存，需要用户自行导入或编辑文章内容。
- **文本转语音**：暂不支持整篇文章朗读。目前仅单词发音功能使用浏览器 Speech Synthesis API。

## 验证方式

运行以下命令进行本地验证：

- `npm test`：运行前端单元测试和后端 API 测试。
- `npm run lint`：执行代码规范检查。
- `npm run build`：执行项目构建。

测试脚本、覆盖范围、自动化测试结果与生产环境验证之间的区别，详见 [docs/TESTING.md](docs/TESTING.md)。

生产验证项目必须在生产环境现场执行，不属于自动化测试范围，不得视为已通过。
