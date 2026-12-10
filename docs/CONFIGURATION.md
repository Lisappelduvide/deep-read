# DeepRead 配置说明

> 本文只记录变量名、作用与代码位置，**不包含任何密钥、Token 或密码值**。
> 证据来源：对 `backend/**/*.js`（排除 test）、`deploy/*` 与两个 `.env.example` 的全量检索，位置见下表。

| 相关文档 | 内容 |
|---|---|
| [DEPLOYMENT.md](../DEPLOYMENT.md) | 部署路径与运维流程 |
| [ARCHITECTURE.md](./ARCHITECTURE.md) §8 | 外部服务依赖 |
| [DATABASE_DESIGN.md](./DATABASE_DESIGN.md) | 双库表结构 |

<details>
<summary>目录</summary>

1. [配置加载顺序](#1-配置加载顺序)
2. [服务端实际读取的环境变量](#2-服务端实际读取的环境变量)
3. [模板中存在但当前服务端不读取的配置](#3-模板中存在但当前服务端不读取的配置)
4. [PM2 与部署配置（`deploy/ecosystem.config.cjs`）](#4-pm2-与部署配置deployecosystemconfigcjs)
5. [定时任务配置](#5-定时任务配置)
6. [敏感信息规则](#6-敏感信息规则)

</details>

---

## 1. 配置加载顺序

`backend/server.js:234–235` 依次调用：

1. `dotenv.config({ path: <repo>/.env })`
2. `dotenv.config({ path: <repo>/backend/.env })`

`dotenv` 默认不覆盖已存在的环境变量，因此**先加载的根 `.env` 优先**。生产由 PM2 的 `env_file` 再次注入（`deploy/ecosystem.config.cjs:10`）。

模板有两份：`backend/.env.example`（开发向，含 `ADMIN_KEY` 等历史项）与根目录 `.env.example`（生产向）。安装脚本会以根目录模板生成新的 `.env`，对已存在的 `.env` 只检查并告警，不改写（`deploy/install.sh:319–345`）。

## 2. 服务端实际读取的环境变量

### 2.1 运行与路径

| 变量 | 作用 | 默认值 | 证据 |
|---|---|---|---|
| `NODE_ENV` | 生产守卫与 CORS 策略 | 无（生产须显式设为 `production`） | `backend/server.js:259–266` |
| `HOST` / `PORT` | 监听地址与端口 | `127.0.0.1` / `3000` | `backend/server.js:249–250` |
| `DATABASE_PATH` | Admin 库路径 | `<repo>/data/app.db` | `backend/paths.js:25` |
| `GUEST_DATABASE_PATH` | Guest 库路径 | Admin 库同目录 `guest.db` | `backend/paths.js:28` |
| `UPLOADS_PATH` | 媒体根目录 | `<repo>/uploads` | `backend/paths.js:20` |
| `CORS_ORIGIN` | 允许的跨域来源 | 空；生产为空时禁用跨域 | `backend/server.js:258`、`266` |

**路径一致性约束**：Admin 与 Guest 库必须指向不同物理文件，启动时先校验再打开（`backend/paths.js:74–81`）；生产脚本要求 `DATABASE_PATH=/data/deepread/app.db`、`GUEST_DATABASE_PATH=/data/deepread/guest.db`、`UPLOADS_PATH=/data/deepread/uploads`（`deploy/ecosystem.config.cjs:20–22`、`deploy/install.sh:356–365`）。

### 2.2 账号与会话

| 变量 | 作用 | 生产要求 | 证据 |
|---|---|---|---|
| `AUTH_USERNAME` / `AUTH_PASSWORD` | 启动时创建**普通**账号（不会提升为管理员） | 必填，缺失则启动抛错 | `backend/server.js:262–264`、`361–363` |
| `AUTH_SESSION_SECRET` | 会话 Cookie HMAC 签名密钥 | 必填，缺失则启动抛错 | `backend/server.js:259–261`、`265`、`304` |
| `GUEST_USERNAME` / `GUEST_PASSWORD` | Guest 共享账号（存在于 Guest 库） | 需与 Guest 开关同时配置才能登录 | `backend/server.js:365–367`、`405–410` |

会话为进程内存、14 天有效期、`HttpOnly` + `SameSite=Lax` Cookie（`backend/server.js:269–299`）。

### 2.3 外部服务

| 变量 | 作用 | 证据 |
|---|---|---|
| `BAIDU_TRANSLATE_APPID` / `BAIDU_AI_TRANSLATE_API_KEY` | `/api/translate` 固定使用百度翻译，缺失时该接口报错 | `backend/server.js:1233–1235` |
| `ANALYSIS_PROVIDER` | `openai` / `gemini` / `fallback`；缺失时按是否有 Key 推断 | `backend/server.js:3115` |
| `ANALYSIS_PROMPT_VERSION` | 分析与缓存键版本，默认 `v4` | `backend/server.js:2678`、`3118` |
| `OPENAI_API_KEY` / `OPENAI_API_BASE` / `OPENAI_API_MODE` / `OPENAI_MODEL` | OpenAI 兼容分析 | `backend/server.js:1532–1540`、`1657–1663` |
| `GOOGLE_GEMINI_API_KEY` / `GOOGLE_GEMINI_MODEL` | Gemini 分析 | `backend/server.js:1682–1687` |
| `MERRIAM_WEBSTER_LEARNERS_KEY` | 查词接口 | `backend/server.js:1837` |
| `EUDIC_TOKEN` | 欧路同步函数存在，但同步接口已对所有角色禁用 | `backend/server.js:1757`、`1771`、`1912–1920` |
| `IMAGE_DOWNLOAD_PROXY` | **设置后将禁用**远程图片下载（返回 `PROXY_NOT_SUPPORTED`） | `backend/remote-image-guard.js:388–397` |

### 2.4 维护与运维

| 变量 | 作用 | 默认值 | 证据 |
|---|---|---|---|
| `BACKUP_DIR` | 备份输出目录 | Admin 库同目录 `backups/` | `backend/scripts/backup.js:50`；`backend/scripts/restore.js:79` |
| `BACKUP_RETENTION` | 每库保留份数；`0` 禁用裁剪 | `30` | `backend/scripts/backup.js:125–130` |
| `UPLOAD_TEMP_TTL_HOURS` | 临时上传清理窗口 | `24` 小时 | `backend/cleanupUploads.js:148` |
| `SHUTDOWN_TIMEOUT_MS` | 优雅关闭在途请求超时 | `4000` ms | `backend/server.js:3261` |
| `LEGACY_OWNER` | 归属迁移使用的旧账号名 | `carolc` | `deploy/migrate.sh:15` |
| `DEEPREAD_RESTORE_TEST_FAIL_STAGE` | **仅测试用**：在恢复指定阶段注入失败 | 无 | `backend/scripts/restore.js:180` |

## 3. 模板中存在但当前服务端不读取的配置

| 变量 | 出现位置 | 状态 |
|---|---|---|
| `ADMIN_KEY` | `backend/.env.example:13–14` | 未被任何生产代码读取（旧 `/api/admin/cleanup-images` 也已不存在） |
| `TRANSLATE_PROVIDER` | 两个 `.env.example` | 未读取；翻译路由硬编码 `provider='baidu'`（`backend/server.js:3062`） |
| `TRANSLATE_API_KEY` | `backend/.env.example:20` | 未读取 |
| `TENCENT_SECRET_ID` / `TENCENT_SECRET_KEY` / `TENCENT_REGION` | 两个 `.env.example` | 代码中有腾讯翻译函数（`backend/server.js:1049–1055`），但 `/api/translate` **不调用**；属于未启用实现 |
| `BAIDU_TRANSLATE_SECRET` | 仅本地 `backend/.env`（非模板） | 未被代码读取；翻译使用 `BAIDU_AI_TRANSLATE_API_KEY` |

> 配置模板中的未使用项保留是为了兼容旧部署，新增部署无需填写。不要因为模板里有某项就认为它生效。

## 4. PM2 与部署配置（`deploy/ecosystem.config.cjs`）

| 配置项 | 值 / 作用 |
|---|---|
| `name` / `script` / `cwd` | `deepread` / `backend/server.js` / `/opt/deepread/app` |
| `env_file` | `/opt/deepread/app/.env` |
| `env.NODE_ENV` | `production` |
| `env.HOST` / `env.PORT` | `127.0.0.1` / `3000` |
| `env.DATABASE_PATH` / `GUEST_DATABASE_PATH` / `UPLOADS_PATH` | 三个生产绝对路径（见 2.1） |
| `env.SHUTDOWN_TIMEOUT_MS` | `4000`，与 `kill_timeout: 6000` 配合保证先优雅关闭 |
| `max_memory_restart` / `restart_delay` / `max_restarts` / `min_uptime` | `500M` / `3000` / `10` / `10s` |
| `out_file` / `error_file` | `/data/deepread/logs/deepread-out.log` 与 `deepread-error.log` |

`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`（及小写形式）在 PM2 配置中设置为本机 Mihomo 端口；但应用的远程图片下载走 `backend/remote-image-guard.js` 的固定 IP 连接，**不使用这些代理变量**，且 `IMAGE_DOWNLOAD_PROXY` 一旦设置会直接禁用下载功能。详见 [ARCHITECTURE.md](./ARCHITECTURE.md) §8 与 [DEPLOYMENT.md](../DEPLOYMENT.md) §15。

## 5. 定时任务配置

| 单元 | 触发 | 执行 | 证据 |
|---|---|---|---|
| `deepread-backup.timer` | 每日 03:00（`Persistent=true`） | `backup-db.sh` → `backend/scripts/backup.js` | `DEPLOYMENT.md` §7.1；`deploy/deepread-backup.timer` |
| `deepread-cleanup.timer` | 每日 03:30 | `backend/cleanupUploads.js` | `DEPLOYMENT.md` §7.4；`deploy/deepread-cleanup.timer` |
| `deepread-deploy.timer` | 每 5 分钟 | `deepread-deploy.sh` → `update.sh main` | `deploy/deepread-deploy.sh:1–20`、`deploy/install.sh:480–497` |

这三个 timer 的生产激活状态**在本地无法验证**，必须在生产环境现场逐项实测确认，不得预设为通过。

## 6. 敏感信息规则

- 所有密钥只在服务器 `.env` 中配置，文件权限 `600`，不得提交 Git（`DEPLOYMENT.md` §5、§13）。
- 管理员密码通过交互式 CLI 输入，不写入 `.env`、命令行参数或日志（`DEPLOYMENT.md` §4.5）。
- 本文档及新增技术文档**只记录变量名与作用，不记录任何实际值**。
- 错误响应经脱敏，不返回密钥或配置路径（`backend/test/api-security.test.js` 对应断言）。
