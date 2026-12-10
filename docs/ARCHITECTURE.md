# DeepRead 系统架构

> 本文描述当前代码实际实现的架构，所有结论均给出代码证据路径与位置。

| 相关文档 | 内容 |
|---|---|
| [DEPLOYMENT.md](../DEPLOYMENT.md) | 部署与运维 |
| [DATABASE_DESIGN.md](./DATABASE_DESIGN.md) | 双库表结构 |
| [CONFIGURATION.md](./CONFIGURATION.md) | 环境变量与配置 |
| [TECHNICAL_IMPLEMENTATION.md](./TECHNICAL_IMPLEMENTATION.md) | 底层机制与实现 |

<details>
<summary>目录</summary>

1. [总体形态](#1-总体形态)
2. [进程与启动模型](#2-进程与启动模型)
3. [分层与模块职责](#3-分层与模块职责)
4. [请求生命周期](#4-请求生命周期)
5. [双库与游客隔离](#5-双库与游客隔离)
6. [认证、会话与权限](#6-认证会话与权限)
7. [数据流示例](#7-数据流示例)
8. [外部服务依赖](#8-外部服务依赖)
9. [已知架构边界](#9-已知架构边界)

</details>

---

## 1. 总体形态

DeepRead 是单进程 Web 应用：React 单页前端（Vite 构建为 `dist/`）由同一个 Express 进程托管，API 与静态资源共用端口。

```text
浏览器
  │  HTTPS/HTTP（生产由 Nginx :80 反代）
  ▼
Nginx（deploy/nginx.conf）
  ├─ /api/      ──► 127.0.0.1:3000
  ├─ /uploads/  ──► 127.0.0.1:3000（由 Node 做归属校验，不是 Nginx alias 静态暴露）
  └─ /          ──► 127.0.0.1:3000（Node 返回 dist/ 的 SPA 入口）
                       │
                       ▼
              Express 应用（backend/server.js）
              ├─ 认证 / 会话 / 角色守卫
              ├─ 业务 API（文章 / 标签 / 生词 / 翻译 / 分析 / 管理）
              ├─ 媒体路由（归属 + 引用双重校验）
              └─ express.static(dist) + SPA 回退
                       │
          ┌────────────┴────────────┐
          ▼                         ▼
   Admin SQLite（app.db）     Guest SQLite（guest.db）
   账号 / 内容 / 开关          共享访客内容
```

证据：`deploy/nginx.conf:18–46`（三类 location 均为 `proxy_pass`）；`backend/server.js:3232–3234`（静态托管与 SPA 回退）；`backend/server.js:248–267`（Express/CORS/JSON 初始化）。

## 2. 进程与启动模型

- **单进程**：一个 Node 进程同时提供 API 和前端；生产由 PM2 以 `deepread` 名称管理（`deploy/ecosystem.config.cjs:8–12`）。
- **启动**：`NODE_ENV=production` 时强制校验 `AUTH_SESSION_SECRET`、`AUTH_USERNAME`、`AUTH_PASSWORD`（`backend/server.js:259–264`）；管理员库需通过迁移就绪检查，否则拒绝监听（`backend/server.js:382–396`、`3315–3329`；`backend/database-readiness.js:6–25`）。
- **双库同文件拦截**：`backend/paths.js:74–81` 的 `assertDistinctDatabasePaths()` 在**任何数据库被打开之前**调用（`backend/db.js:8–11`），防止 Admin 与 Guest 数据混入同一文件。
- **优雅关闭**：SIGTERM/SIGINT 时停止接收新请求、排空在途请求、按顺序关闭两个数据库；超时强制退出（`backend/server.js:3248–3313`）。

## 3. 分层与模块职责

| 层 | 模块 | 职责 | 证据 |
|---|---|---|---|
| 前端入口 | `src/main.jsx`、`src/App.jsx` | 登录态、路由、导航权限、页面装配 | `src/App.jsx:183–512` |
| 前端 API | `src/api/*.js` | 请求封装、响应归一化、列表缓存 | `src/api/http.js:1–14`、`src/api/articles.js:4–48` |
| 路由守卫 | `src/routing/access.js` | 角色白名单、导航项、重定向 | `src/routing/access.js:5–60` |
| 服务端入口 | `backend/server.js` | 路由注册、认证、业务逻辑、媒体、静态托管 | `backend/server.js:398–3332` |
| 路径解析 | `backend/paths.js` | 唯一的 DB / uploads 路径解析与同文件校验 | `backend/paths.js:19–81` |
| 数据层 | `backend/db.js` | 两库连接、schema、迁移、按请求切库 | `backend/db.js:13–217` |
| 数据就绪 | `backend/database-readiness.js` | 启动前检查必需迁移与列 | `backend/database-readiness.js:1–25` |
| 认证支持 | `backend/password.js`、`backend/client-ip.js` | scrypt 哈希、限流用真实 IP 提取 | `backend/password.js:3–13`、`backend/client-ip.js:33–42` |
| Guest 开关 | `backend/guest-management.js` | 开关读写、Guest 系统账号、跨库一致性诊断 | `backend/guest-management.js:1–81` |
| 图片安全 | `backend/remote-image-guard.js` | SSRF 防护的远程图片下载 | `backend/remote-image-guard.js:1–22` |
| 维护脚本 | `backend/scripts/*.js`、`deploy/*.sh` | 迁移、管理员初始化、备份/恢复/校验 | `backend/scripts/`、`deploy/` |

## 4. 请求生命周期

以 `GET /api/articles` 为例（其它 API 同构）：

1. **全局中间件**：CORS、JSON body 解析（12MB 上限）——`backend/server.js:266–267`。
2. **全局 API 鉴权**：`/api` 下除 `/auth/login`、`/auth/logout`、`/auth/me`、`/health` 外一律要求有效会话；无效返回 401（`backend/server.js:484–495`）。
3. **会话校验**：`currentSession()` 校验 Cookie 签名 → 内存会话表 → 过期时间 → 用户名/角色/激活状态；Guest 会话额外检查 Guest 开关（`backend/server.js:301–332`）。
4. **请求上下文绑定**：`runWithDatabase(session.database, next)` 把该请求绑定到对应 SQLite 连接（`backend/server.js:494`；`backend/db.js:211–221`）。
5. **角色守卫**：`requireReadingRole` 只允许 `user`/`guest`（`backend/server.js:497–509`）。
6. **处理器**：查询始终带归属条件（`ownerPredicate`/`ownerParameters`，`backend/server.js:529–545`）。
7. **响应**：分页结果 + 标签聚合（`backend/server.js:1973–2018`）。

关键设计：**归属过滤在后端执行**，前端角色判断只控制导航（`backend/server.js:511–527` 注释及 `src/routing/access.js:49–60`）。

## 5. 双库与游客隔离

| 维度 | Admin 库（`app.db`） | Guest 库（`guest.db`） |
|---|---|---|
| 存储内容 | 所有普通/管理员账号及其内容；Guest 开关 | 单一共享 Guest 账号及其内容 |
| 账号字段 | `role`、`is_active` | 旧结构，无这两个字段 |
| 归属列 | `user_id`（非空，外键到 `auth_users`） | 无 `user_id`，全库共享命名空间 |
| 迁移 | 已应用 001/002 | 不运行归属迁移 |
| 请求切库 | 普通/管理员会话绑定此库 | Guest 会话绑定此库 |

实现机制：

- `backend/db.js:209–217` 建立 `adminDb`、`guestDb`，并通过 `Proxy` + `AsyncLocalStorage` 让 `db` 按当前请求上下文指向正确连接。
- `backend/server.js:529–545` 的 `isOwnedAccountRequest()` 对普通/管理员返回 `true`（追加 `user_id = ?`），对 Guest 返回 `false`（不追加归属条件，因为整个 Guest 库就是共享空间）。
- 媒体命名空间与库一致：普通/管理员为 `users/<userId>/`，Guest 为 `guest/<userId>/`（`backend/server.js:62–65`、`2138–2144`）。
- 两库之间**无跨库事务**；备份/恢复是独立操作，详见 [DEPLOYMENT.md](../DEPLOYMENT.md) §7。

## 6. 认证、会话与权限

### 6.1 认证

- 登录：`POST /api/auth/login` 先查 Admin 库账号，若 Guest 开关开启且用户名匹配配置则查 Guest 库；按 IP 限流 10 次/15 分钟（`backend/server.js:398–427`、`369–380`）。
- 密码：`scrypt` + 16 字节随机盐，恒定时间比较（`backend/password.js:3–13`）。
- 限流 IP：仅信任回环对等端的 `X-Real-IP`，显式忽略 `X-Forwarded-For` 以防伪造（`backend/client-ip.js:26–42`）。

### 6.2 会话

- 会话存**进程内存 Map**，重启失效、不跨进程共享（`backend/server.js:269–283`）。
- Token = 32 字节随机 hex + HMAC-SHA256 签名；Cookie `deepread_session`，`HttpOnly`、`SameSite=Lax`、14 天有效期（`backend/server.js:271–299`、`419–425`）。
- 每次请求回查数据库确认账号仍存在、用户名未变、角色与激活状态一致（`backend/server.js:301–332`）。
- 关闭 Guest 访问会删除全部 Guest 会话（`backend/server.js:642–660`）；改密码会使该账号全部会话失效（`backend/server.js:460–470`、`813–821`）。

### 6.3 权限边界

| 角色 | 创建方式 | 可读 | 可写 | 管理端 |
|---|---|---|---|---|
| Administrator | 交互式 `db:bootstrap-administrator` | 仅 Home / 用户管理；**不能**读文章/词汇 | **不能**写文章/标签/生词/媒体/导出/同步/翻译/分析 | 概览、账号增删启停、重置密码、导出指定账号、Guest 开关 |
| 普通用户 | 管理员通过 `/api/admin/users` 创建（固定 `role='user'`） | 自己的文章、标签、词汇、高亮 | 自己的文章/标签/词汇/媒体/同步/翻译/分析、自助改密、导出 | 禁止（403） |
| Guest | `GUEST_USERNAME`/`GUEST_PASSWORD` 在 Guest 库初始化 | Guest 库共享内容 | Guest 库共享内容、媒体；前端**不展示**改密入口 | 禁止（403） |

服务端守卫证据：

- `requireReadingRole`（`user`/`guest`）用于 `GET /api/articles`、`GET /api/articles/:id`、`GET /api/vocabulary`（`backend/server.js:497–509`、`1936`、`2343`、`2734`）。
- `requireNonAdministrator`（`user`/`guest`）用于所有个人业务写接口与媒体/导出/翻译/分析（`backend/server.js:518–527`）。
- 管理端用 `requireAdministrator` / `requireAdministratorDatabase`（`backend/server.js:601–616`）。
- 前端导航白名单与重定向见 `src/routing/access.js:17–47`；未知角色进入 `/forbidden`。
- Eudic 同步已对所有角色禁用：服务端恒返回 403（`backend/server.js:1912–1920`），前端 `canSyncVocabularyToEudic()` 恒为 false（`src/routing/access.js:49–60`）。

> **改密边界（待确认）：** 前端 `UserMenu` 仅在 `role !== 'guest'` 时展示“Change Password”入口（`src/components/ui/UserMenu.jsx:96–102`）；后端 `POST /api/auth/change-password` 只挂 `requireAuth`，未显式按角色排除 Guest（`backend/server.js:438–474`）。即“Guest 不能自助改密”是**界面约束**，不是服务端角色守卫；测试文件中未见针对该组合的用例。

## 7. 数据流示例

### 7.1 文章保存（`POST /api/articles`）

1. 用 `(database, userId, articleId)` 为键串行化同一文章的并发保存（`backend/server.js:2370–2387`）。
2. 校验块 ID、图片/缩略图 URL 归属（`backend/server.js:2431–2488`）。
3. 先把 temp 图片**复制**到文章目录并生成缩略图（`backend/server.js:2507–2547`）。
4. 单个 `immediate()` 事务内完成文章 UPSERT 与全部 blocks 重建（`backend/server.js:2549–2587`）。
5. 提交成功后才清理旧图片与 temp 源文件；失败则删除新暂存文件（`backend/server.js:2590–2636`）。

### 7.2 媒体读取

- 路由：`/api/media/:namespace/:userId/...`（`backend/server.js:2156–2199`）。
- 三重校验：会话身份匹配 namespace/userId → 路径在 uploads 根目录内 → 数据库中有对应文章块的引用（`backend/server.js:2142–2154`、`2189–2197`）。
- 响应头 `Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`（`backend/server.js:2146–2153`）。
- 旧版 `/uploads/articles/...` 路由同样要求会话与数据库引用，且管理员与 Guest 被拒绝（`backend/server.js:2201–2252`）。

## 8. 外部服务依赖

| 能力 | 实现 | 凭据 |
|---|---|---|
| 翻译 | 固定使用百度 AI 文本翻译（`backend/server.js:3062`、`3090`） | `BAIDU_TRANSLATE_APPID` / `BAIDU_AI_TRANSLATE_API_KEY` |
| 分析 | OpenAI 兼容 / Gemini / 本地 fallback（`backend/server.js:3111–3168`） | 对应 provider 的 API Key |
| 查词 | Merriam-Webster Learners（`backend/server.js:1837`、`1882–1910`） | `MERRIAM_WEBSTER_LEARNERS_KEY` |
| 远程图片 | SSRF 防护下载 + sharp 转 WebP（`backend/remote-image-guard.js`） | 无需凭据；配置 `IMAGE_DOWNLOAD_PROXY` 时会**禁用**下载 |

> 腾讯翻译相关函数存在于代码中（`backend/server.js:1049–1055`），但 `/api/translate` 路由不调用它。

## 9. 已知架构边界

- 会话存内存，重启即失效，且不支持多实例共享（`backend/server.js:269`）。
- 双库备份/恢复非原子；Guest 开关在 Admin 库、Guest 数据在 Guest 库，单库恢复后需人工复核（`backend/guest-management.js:51–81`）。
- `uploads` 目录不在数据库备份链路内，需运维另建文件备份。
- 后台翻译/分析无常驻定时器，关闭时依赖请求自然结束或超时强关。
