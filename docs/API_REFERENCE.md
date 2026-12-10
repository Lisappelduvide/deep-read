# DeepRead API 接口说明

> 本文覆盖 `backend/server.js` 中**当前实际注册的全部 47 个 `app.get/post/patch/delete` 路由**，以及 `express.static` / SPA 回退行为。
> 逐条证据为 `backend/server.js` 的行号。本文不包含任何真实凭据。

| 相关文档 | 内容 |
|---|---|
| [ARCHITECTURE.md](./ARCHITECTURE.md) §6 | 权限语义 |
| [TECHNICAL_IMPLEMENTATION.md](./TECHNICAL_IMPLEMENTATION.md) §4 | 角色守卫实现 |
| [DEPLOYMENT.md](../DEPLOYMENT.md) | 部署与 Nginx 代理 |
| [TESTING.md](./TESTING.md) | 接口行为的测试覆盖 |

<details>
<summary>目录</summary>

1. [通用约定](#1-通用约定)
2. [认证与会话（4 个）](#2-认证与会话4-个)
3. [管理端（8 个）](#3-管理端8-个)
4. [数据导出（2 个）](#4-数据导出2-个)
5. [文章（8 个）](#5-文章8-个)
6. [标签（7 个）](#6-标签7-个)
7. [媒体访问（5 个）](#7-媒体访问5-个)
8. [生词本（6 个）](#8-生词本6-个)
9. [词典 / Eudic（2 个）](#9-词典--eudic2-个)
10. [同步 / 翻译 / 分析（3 个）](#10-同步--翻译--分析3-个)
11. [健康检查与静态资源（3 项）](#11-健康检查与静态资源3-项)
12. [权限速查与完整性核对](#12-权限速查与完整性核对)
13. [未解决 / 待确认](#13-未解决--待确认)

</details>

---

## 1. 通用约定

- **Base URL**：同源访问 `/api`（开发由 Vite 代理到 `127.0.0.1:3000`，见 `vite.config.js`；生产由 Nginx 反代，见 `deploy/nginx.conf`）。
- **请求体**：`application/json`，Express 限制 12 MB（`backend/server.js:267`）。
- **认证**：Cookie `deepread_session`。全局 `/api` 中间件对除 `/auth/login`、`/auth/logout`、`/auth/me`、`/health` 外的所有 `/api` 路径要求有效会话，失败返回 `401 {"error":"Authentication required."}`（`backend/server.js:484–495`）。
- **角色标记**：`A` = Administrator，`U` = 普通用户，`G` = Guest，`*` = 所有已认证角色；`—` = 不需要会话。
- **权限顺序**：先全局 401，再路由守卫 403，再参数校验 400。管理端还有 `requireAdministratorDatabase`（要求管理员且会话绑定 Admin 库）。
- **归属语义**：`U`/`A` 的查询按 `user_id` 限定；`G` 使用 Guest 库共享空间，无归属条件（`backend/server.js:529–545`）。
- **错误格式**：业务错误统一为 `{"error":"..."}`；部分成功响应为 204 无正文。畸形 JSON 由错误中间件转成 `400 {"error":"Invalid JSON body."}`（`backend/server.js:3241–3246`）。
- **注意**：`POST /api/eudic/vocabulary` 虽存在路由，但对所有已认证角色恒返回 403。

## 2. 认证与会话（4 个）

| 方法 | 路径 | 认证 | 角色 | 参数 | 主要响应 |
|---|---|---|---|---|---|
| POST | `/api/auth/login` | 否 | — | body `{username, password}` | `200 {userId, username, role}`；`401` 凭据错误或账号停用；`429` 超过 10 次/15 分钟（`backend/server.js:398–427`） |
| POST | `/api/auth/logout` | 否（读 Cookie） | — | 无 | `204`，并下发 Max-Age=0 的 Cookie（`429–436`） |
| POST | `/api/auth/change-password` | 是 | `*`（含 G，见备注） | body `{currentPassword, newPassword}`，新密码 ≥8 | `200 {success, message}`；`400` 缺字段/过短；`401` 原密码错误（`438–474`） |
| GET | `/api/auth/me` | 是（自行校验） | `*`（含未登录时 401 `{}`） | 无 | `200 {userId, username, role}`；`401 {}`（`476–482`） |

> **待确认（第一批遗留）**：`change-password` 只有 `requireAuth`，没有服务端 Guest 角色排除；前端仅为 U/A 显示入口（`src/components/ui/UserMenu.jsx:96–102`）。这是界面约束，不是已验证的服务端守卫。

## 3. 管理端（8 个）

| 方法 | 路径 | 认证 | 角色 | 参数 | 主要响应 |
|---|---|---|---|---|---|
| GET | `/api/admin/overview` | 是 | `A` + Admin 库 | 无 | `200 {stats:{totalUsers,activeUsers,disabledUsers,administrators}, recentUsers:[{username,createdAt}]}`；`403`（`618–626`；`backend/admin-overview.js:1–16`） |
| GET | `/api/admin/users` | 是 | `A` + Admin 库 | 无 | `200` 账号数组（含虚拟 `id:'guest'` 项，字段见 `guest-management.js:37–48`）；`403`（`628–640`） |
| PATCH | `/api/admin/guest` | 是 | `A` + Admin 库 | body `{isActive:boolean}`，**只允许该字段** | `200` Guest 账号对象；关闭时清除全部 Guest 会话；`400`/`403`（`642–660`） |
| POST | `/api/admin/users` | 是 | `A` | body `{username, password}`；禁止传 `role`；密码 ≥12 | `201 {id,username,role:'user',is_active:1,created_at,updated_at}`；`400`/`409` 重名/`403`（`662–688`） |
| PATCH | `/api/admin/users/:id` | 是 | `A` | path `id` 为正整数；body `{isActive:boolean}` | `200` 更新后的账号；`404` 非普通账号；`400`/`403`（`690–708`） |
| PATCH | `/api/admin/users/:id/password` | 是 | `A` | path `id` 为正整数或 `guest`；body `{password}` ≥12，只允许该字段 | `200 {success,message}`；目标账号全部会话失效；`400`/`404`/`403`（`711–833`） |
| DELETE | `/api/admin/users/:id` | 是 | `A` + Admin 库 | path `id` 为正整数 | `200 {success:true,deletedUserId}`；级联删除该账号文章/块/标签/生词并暂存后删除媒体目录；`404`/`500`（`836–914`） |
| GET | `/api/admin/users/:id/export` | 是 | `A` | path `id` 为普通账号 id | `200` JSON 附件 `deepread-account-<id>-<date>.json`；`404` 非普通账号；`403`（`916–936`） |

## 4. 数据导出（2 个）

| 方法 | 路径 | 认证 | 角色 | 参数 | 主要响应 |
|---|---|---|---|---|---|
| GET | `/api/export` | 是 | `U`、`G` | query 无（可带 `browserData` 仅 POST） | `200` JSON 附件 `deepread-backup-<date>.json`；`403`（`963`、`938–964`） |
| POST | `/api/export` | 是 | `U`、`G` | body `{browserData:{settings:{theme, readerFontSize}}}`（可选，做白名单校验） | 同上（`963–964`、`940–947`） |

导出内容与排除项见 [TECHNICAL_IMPLEMENTATION.md](./TECHNICAL_IMPLEMENTATION.md) §9；不含凭据与上传文件本体。

## 5. 文章（8 个）

| 方法 | 路径 | 认证 | 角色 | 参数 | 主要响应 |
|---|---|---|---|---|---|
| GET | `/api/articles` | 是 | `U`、`G` | query `page`、`limit`(≤50,默认10)、`tag`(`all`/`untagged`/tagId)、`title`、`tagSearch`、`sort`(`updated_desc`/`created_desc`/`title_asc`/`words_desc`) | `200 {items:[{id,title,content_preview,highlights,tags,created_at,updated_at,...}],tags,total,allTotal,untaggedTotal,page,limit,totalPages}`；`400` tag 非法（`1936–2022`） |
| GET | `/api/articles/:id` | 是 | `U`、`G` | path `id` | `200 {id,title,content,highlights,sourceMetadata,tags,blocks:[...]}`；`404`（`2343–2358`） |
| POST | `/api/articles` | 是 | `U`、`G` | body `{id?,title,content,highlights[],blocks[],sourceMetadata?}` | `200 {id,title,content,highlights,sourceMetadata,blocks,created_at,updated_at}`；`400`/`404`/`500`（`2389–2639`） |
| DELETE | `/api/articles/:id` | 是 | `U`、`G` | path `id` | `204`；`404` 不存在；文件清理失败仅告警（`2641–2673`） |
| DELETE | `/api/articles/:id/analysis` | 是 | `U`、`G` | path `id`；body `{text,pageNumber?}`；header `X-Analysis-Request-Id` | `200 {deleted:n}`；`400`/`404`（`2675–2704`） |
| GET | `/api/articles/:id/vocabulary` | 是 | `U`、`G` | path `id` | `200` 小写单词字符串数组；`404` 文章不存在（`2875–2896`） |
| POST | `/api/articles/images` | 是 | `U`、`G` | body `{data:"data:<mime>;base64,...", mimeType}` | `201 {path,url}`（临时 WebP URL）；`400` 格式/MIME/大小不符（`2254–2274`） |
| POST | `/api/articles/images/from-url` | 是 | `U`、`G` | body `{url}` | `201 {path,url}`；错误码映射：`400` URL/协议/私网/重定向等、`403 PROXY_NOT_SUPPORTED`、`408` 超时、`413` 过大、`502` 网络错误（`2282–2341`） |

## 6. 标签（7 个）

| 方法 | 路径 | 认证 | 角色 | 参数 | 主要响应 |
|---|---|---|---|---|---|
| GET | `/api/tags` | 是 | `U`、`G` | 无 | `200 [{id,name,created_at,updated_at,article_count}]`（`2024–2034`） |
| GET | `/api/articles/:id/tags` | 是 | `U`、`G` | path `id` | `200` 标签数组；`404` 文章不存在（`2036–2048`） |
| POST | `/api/tags` | 是 | `U`、`G` | body `{name}`（≤80 字符） | `201 {id,name,created_at,updated_at,article_count:0}`；`400`/`409` 重名（`2050–2066`） |
| PATCH | `/api/tags/:id` | 是 | `U`、`G` | path `id`；body `{name}` | `200` 含 `article_count` 的标签；`404`/`409`（`2068–2086`） |
| DELETE | `/api/tags/:id` | 是 | `U`、`G` | path `id` | `204`；`404`（`2088–2098`） |
| POST | `/api/articles/:id/tags/:tagId` | 是 | `U`、`G` | path `articleId`, `tagId` | `204`（幂等 `INSERT OR IGNORE`）；`400`/`404`（`2100–2119`） |
| DELETE | `/api/articles/:id/tags/:tagId` | 是 | `U`、`G` | path `articleId`, `tagId` | `204`；`400`（`2121–2136`） |

> 注：该组实际为 **7 个路由**（2 个列表、3 个标签 CRUD、2 个关联操作），上表已全部列出；全库路由总数统计见 §12。

## 7. 媒体访问（5 个）

| 方法 | 路径 | 认证 | 角色 | 参数 | 主要响应 |
|---|---|---|---|---|---|
| GET | `/api/media/:namespace/:userId/temp/:fileName` | 是 | `U`、`G`（且 namespace/userId 与会话一致） | `fileName` 必须为 `[A-Za-z0-9_-]+\.webp` | `200` WebP 文件（`private, no-store`/`nosniff`）；`404` 身份/路径不符（`2156–2166`） |
| GET | `/api/media/:namespace/:userId/articles/:fileName` | 是 | `U`、`G`（同上） | `fileName` 可为 `_thumb.webp` | `200` 文件；`404`（`2168–2179`） |
| GET | `/api/media/:namespace/:userId/articles/:articleId/:fileName` | 是 | `U`、`G`（同上，且文章归属正确） | path 同上 | `200` 文件；必须被 `article_blocks` 引用，否则 `404`（`2181–2199`） |
| GET | `/uploads/articles/:fileName` | 是（直接 `currentSession`，不走全局 `/api`） | 仅 `U`（`A`、`G` 均 `404`） | 旧版扁平文件名（png/jpg/gif/webp） | `200` 文件；必须被当前用户文章块引用；`404`（`2201–2223`） |
| GET | `/uploads/articles/:articleId/:fileName` | 是（同上） | 仅 `U` | 旧版嵌套路径，`_thumb.webp` | `200` 文件；`404`（`2225–2252`） |

> 生产 Nginx 必须把 `/uploads/` 代理到 Node，**不得**用 `alias` 静态暴露；否则会绕过上述归属校验。见 [DEPLOYMENT.md](../DEPLOYMENT.md) §10.2；该项须在生产现场实测确认。

## 8. 生词本（6 个）

| 方法 | 路径 | 认证 | 角色 | 参数 | 主要响应 |
|---|---|---|---|---|---|
| GET | `/api/vocabulary/check/:word` | 是 | `U`、`G` | path `word` | `200 {saved:boolean}`；`400`/`500`（`2706–2723`） |
| GET | `/api/vocabulary/version` | 是 | `*`（含 `A`） | 无 | `200 {version:1}`（`2725–2732`） |
| GET | `/api/vocabulary` | 是 | `U`、`G` | query `page`、`limit`(≤50)、`sort`(`recent`/`az`)、`search`(≤100)、`article_id` | `200 {items,total,page,limit,totalPages}`（`2734–2802`） |
| POST | `/api/vocabulary` | 是 | `U`、`G` | body `{word,definition?,phonetic?,partOfSpeech?,example?,articleId?,savedAt?,nextReview?,reviewCount?,easeFactor?,interval?,contextLine?,raw?}` | `201` 序列化词条；`400`/`404`（文章不属于本账号）/`500`（`2804–2855`） |
| GET | `/api/vocabulary/:word` | 是 | `U`、`G` | path `word` | `200` 序列化词条；`404`（`2857–2873`） |
| DELETE | `/api/vocabulary/:word` | 是 | `U`、`G` | path `word` | `204`；`404`（`2898–2911`） |

## 9. 词典 / Eudic（2 个）

| 方法 | 路径 | 认证 | 角色 | 参数 | 主要响应 |
|---|---|---|---|---|---|
| GET | `/api/dictionary/:word` | 是 | `*`（含 `A`） | path 单个英文单词 | `200 {found:true, word, phonetic, partOfSpeech, definition, definitions[], example, examples[], synonyms[]}`；查无结果 `200 {found:false,word}`；格式错误 `400`；服务不可用 `502`（`1882–1910`、`1783–1879`） |
| POST | `/api/eudic/vocabulary` | 是 | `*`（全部拒绝） | 任意 | `403 {"error":"Vocabulary sync to Eudic is not available."}`；未登录为全局 `401`（`1912–1920`） |

## 10. 同步 / 翻译 / 分析（3 个）

| 方法 | 路径 | 认证 | 角色 | 参数 | 主要响应 |
|---|---|---|---|---|---|
| POST | `/api/sync` | 是 | `U`、`G` | body `{articles:[], vocabulary:[]}` | `200 {ok:true,articlesSaved,vocabularySaved}`；`400` 结构错误；`409` id 归属他人或词条引用不可用文章；`500`（`2920–3046`） |
| POST | `/api/translate` | 是 | `U`、`G` | body `{text,target='zh',articleId?,pageNumber=1}`；query `source='EN'` | `200 {paragraphs:[{source,translated}]}`；`400` 缺文本/`404` 文章不属于本账号/`502` 翻译失败（`3048–3109`） |
| POST | `/api/analyze` | 是 | `U`、`G` | body `{text,articleId?,pageNumber=1}`；query `provider?`,`model?`；header `X-Analysis-Request-Id` | `200` 分析结果对象（含 `summary`/`hardSentences`/`vocabularyAnalysis`/`phraseCollocations`，fallback 时含 `source:'fallback'`）；`400`/`404`/`502`（`3111–3221`） |

## 11. 健康检查与静态资源（3 项）

| 方法 | 路径 | 认证 | 角色 | 参数 | 主要响应 |
|---|---|---|---|---|---|
| GET | `/api/health` | 否（全局中间件显式放行） | — | 无 | `200 {status:'ok'}`；数据库不可用 `500`（`3223–3230`） |
| GET | `/*`（静态） | 否 | — | `express.static(dist)` | `dist/` 中的构建产物（`3232–3233`） |
| GET | `^(?!\/api\/).*`（SPA 回退） | 否 | — | 任意非 `/api` 路径 | `dist/index.html`（`3234`） |

## 12. 权限速查与完整性核对

| 角色 | 可调用接口 |
|---|---|
| 未认证 | `POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`、`GET /api/health`、静态资源/SPA |
| Administrator | 上述 + `GET /api/dictionary/:word`、`GET /api/vocabulary/version`、全部 `/api/admin/*`；`POST /api/eudic/vocabulary` 仍为 403；个人业务接口均为 403 |
| 普通用户 | 除 `/api/admin/*` 外的全部 `/api` 接口（Eudic 除外），含个人文章/标签/生词/媒体/导出/同步/翻译/分析/改密 |
| Guest | 同普通用户，但使用 Guest 库共享数据；旧版 `/uploads/articles/*` 路由 404；管理端 403 |

**路由完整性核对**（`grep -cE "app\.(get|post|put|delete|patch)\(" backend/server.js` = 47）：

- §2 认证 4 + §3 管理 8 + §4 导出 2 + §5 文章 8 + §6 标签 7 + §7 媒体 5 + §8 生词 6 + §9 词典/Eudic 2 + §10 同步/翻译/分析 3 + §11 健康/SPA 2 = **47**。
- 另有 `app.use(cors)`、`app.use(express.json)`、`app.use('/api', 鉴权)`、`app.use(express.static)`、`app.use(错误中间件)` 共 5 个中间件，不是业务路由。
- 全库无 `router.*` 或其它文件注册的 Express 路由（已全量检索 `backend/**/*.js`，排除 test/node_modules）。

## 13. 未解决 / 待确认

1. Guest 自助改密的服务端边界（见 §2 备注）。
2. `POST /api/articles/images/from-url` 中 `undici` 依赖未在 `backend/package.json` 声明，运行时从根目录 `node_modules` 解析；打包/最小化部署需确认。
3. `IMAGE_DOWNLOAD_PROXY` 与 PM2 `HTTP_PROXY` 类变量的关系：当前实现设置前者会**禁用**下载，历史部署文档中的 Mihomo 描述需现场复核（`CONFIGURATION.md` §4）。
4. 生产验证项仍未执行；API 文档中的行为描述来自代码与本地测试，不等于生产验证通过。
