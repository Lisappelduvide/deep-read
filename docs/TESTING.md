# DeepRead 测试与验收说明

> 本文严格区分三类信息：**测试脚本/用例（代码事实）**、**本地自动化测试结果（本次实测）**、**生产环境验证结果（尚未执行）**。
> 三者不可互相替代：本地测试通过不代表生产验证通过，CI 配置存在不代表 CI 运行结果已知。

| 相关文档 | 内容 |
|---|---|
| [DEPLOYMENT.md](../DEPLOYMENT.md) | 部署与运维；生产验证项 |
| [API_REFERENCE.md](./API_REFERENCE.md) | 接口契约 |
| [ARCHITECTURE.md](./ARCHITECTURE.md) §6 | 权限边界 |

<details>
<summary>目录</summary>

1. [测试脚本（代码事实）](#1-测试脚本代码事实)
2. [测试文件与覆盖主题（代码事实）](#2-测试文件与覆盖主题代码事实)
3. [本地自动化测试结果（本次实测）](#3-本地自动化测试结果本次实测)
4. [CI 配置（代码事实，运行结果未核实）](#4-ci-配置代码事实运行结果未核实)
5. [覆盖边界与未覆盖项](#5-覆盖边界与未覆盖项)
6. [与生产环境验证的区分](#6-与生产环境验证的区分)
7. [观察与待确认事项](#7-观察与待确认事项)

</details>

---

## 1. 测试脚本（代码事实）

| 位置 | 脚本 | 命令 | 证据 |
|---|---|---|---|
| 根 | `test:unit` | `node --test src/pages/*.test.js src/components/article/*.test.js src/routing/*.test.js` | `package.json:14` |
| 根 | `test:api` | `npm --prefix backend run test` | `package.json:15` |
| 根 | `test` | `npm run test:unit && npm run test:api` | `package.json:16` |
| 根 | `lint` | `oxlint` | `package.json:12` |
| 后端 | `test` | `node --test test/*.test.js` | `backend/package.json:13` |
| 根 | `db:backup` / `db:restore` | 委托给 `backend` 同名脚本 | `package.json:10–11` |

运行整个套件：`npm test`（先前端，后后端；任一失败即终止）。

## 2. 测试文件与覆盖主题（代码事实）

### 2.1 后端：20 个 `backend/test/*.test.js`

| 文件 | 覆盖主题 |
|---|---|
| `admin-business-access.test.js` | 管理员被个人业务接口拒绝（文章/标签/生词/同步/媒体/旧上传/导出），普通用户仍可操作 |
| `api-security.test.js` | 未认证 401、普通用户访问管理端 403、畸形 JSON 不泄露内部信息、禁止角色提权字段、错误响应不含密钥 |
| `article-content.test.js` | 短/长/多段正文往返、text 块顺序、image 块提升与缩略图、块编辑后重建、删除级联 |
| `article-integrity.test.js` | 保存/删除事务边界：重复块 id、图片处理失败、DB 提交失败、并发保存、旧图清理 |
| `articles.test.js` | 文章创建/详情/列表/局部编辑/删除与 404 |
| `auth.test.js` | 登录成功/失败、大小写、停用账号、受保护接口 401、`/auth/me` |
| `authorization.test.js` | 用户 A/B 跨账号读取与删除、伪造 `user_id`、Admin 与 Guest 库互不可见 |
| `backup-restore.test.js` | 备份完整性/不修改源/损坏源/保留策略/安全快照/恢复回滚 |
| `db-state-sync.test.js` | Guest 开关诊断、初始化幂等、DDL 事务回滚、批量同步归属校验 |
| `eudic-permission.test.js` | 匿名 401、管理员/用户/Guest 全部 403、请求体无法绕过角色检查 |
| `graceful-shutdown.test.js` | SIGTERM/SIGINT、在途请求排空、重复信号、超时强关、监听器清理 |
| `guest-state-mismatch.test.js` | Admin 开关与 Guest 数据错配的多种恢复场景，诊断本身只读 |
| `login-rate-limit.test.js` | 可信代理 IP、`X-Forwarded-For` 伪造、独立计数器、成功后清零 |
| `migration.test.js` | 001→002 顺序迁移、外键要求、幂等、异常输入、启动引导 |
| `paths-cleanup.test.js` | 同路径/硬链接/符号链接拦截、`UPLOADS_PATH` 解析、临时文件清理边界与 dry-run |
| `reading-role-permission.test.js` | 读接口 401/403、管理员在查询前被拒、U/G 响应结构不变 |
| `recovery-drill.test.js` | 双库备份→恢复演练、损坏/错标签备份拒绝、端口占用拒绝、故障回滚 |
| `recovery-verification.test.js` | 三层校验（结构/业务/应用）、损坏文件、Guest 库含 Admin 开关的设计错配 |
| `smoke.test.js` | 隔离库上的健康检查与临时目录真实性 |
| `ssrf.test.js` | 私网/环回/IPv6/DNS 失败、代理模式拒绝、重定向绕过、非图片内容、体积/超时 |

辅助模块：`backend/test/helpers/test-db.js`（隔离环境）、`http.js`（请求辅助）、`recovery-fixtures.js`（恢复用夹具）。`helpers/` 不是测试文件，不被 `test/*.test.js` 通配匹配。

### 2.2 前端：5 个 `*.test.js`

| 文件 | 覆盖主题 |
|---|---|
| `src/components/article/ArticleInput.test.js` | 草稿键稳定性、失败保存后恢复、跨账号草稿隔离、过期/相同版本草稿处理 |
| `src/pages/ReaderPage.test.js` | 历史导航重取文章、长文分页、保存 id 绑定、失败保存保留草稿、管理员不触发 Eudic |
| `src/routing/access.routes.test.js` | 三角色可达页面、未知角色 `/forbidden`、导航白名单 |
| `src/routing/access.test.js` | Eudic 同步全角色禁用、缺失/异常角色无权限 |
| `src/routing/app-access.test.js` | 真实 `App` 按角色挂载页面、无角色时不发读取请求、登出清除拒绝态 |

## 3. 本地自动化测试结果（本次实测）

| 项目 | 结果 |
|---|---|
| 执行时间 | 2026-12-06（GMT+8），工作目录 `D:/Projects/deep-read` |
| 环境 | Node `v22.22.2`，npm `10.9.7` |
| 命令 | `npm test`（完整套件） |
| 进程退出码 | `0`（成功） |
| 前端 `test:unit` | **42 tests / 42 pass / 0 fail / 0 skipped** |
| 后端 `test:api` | **228 tests / 226 pass / 0 fail / 2 skipped** |
| 合计 | **270 tests / 268 pass / 0 fail / 2 skipped** |
| 跳过的 2 项 | `R4-13`、`R3-11`：备份/安全快照的 POSIX 文件权限断言，在 Windows 上由 `{skip: !IS_POSIX}` 主动跳过（`backend/test/backup-restore.test.js:329`、`545`） |

> 说明：用 `grep` 静态统计 `test(`/`it(` 得到的是近似值（后端约 233、前端约 41），与 Node 测试运行器实际收集的 228/42 不一致；**以运行器输出为准**，静态计数仅用于快速估算。

### 3.1 测试隔离机制（为什么不会碰生产库）

`backend/test/helpers/test-db.js` 在加载 `db.js` / `server.js` 之前：

1. 在 `os.tmpdir()` 下创建 `deepread-test-*` 临时根，并用 `path.relative` 做边界 fuse（拒绝 `..`、绝对路径逃逸、软链接指向外部）；
2. 把 `DATABASE_PATH`、`GUEST_DATABASE_PATH`、`UPLOADS_PATH` 指向该临时根，且校验两库不是同一物理文件（`test-db.js:70–75`、`82–89`、`128–137`）；
3. 清空 `EUDIC_TOKEN`、百度/OpenAI/Gemini/Merriam 等外部凭据，避免真实密钥被加载或外发（`test-db.js:107–121`）；
4. 显式监听 `127.0.0.1:0` 随机端口，不开放局域网（`test-db.js:179–195`）；
5. 结束时关闭两个数据库、释放 sharp 文件句柄并删除临时目录（`test-db.js:208–230`）。

因此本套件不需要生产 `.env`、不创建或修改 `data/app.db`、`data/guest.db`。

## 4. CI 配置（代码事实，运行结果未核实）

`.github/workflows/test.yml`：

- 触发：`push` 与 `pull_request`；
- 环境：`ubuntu-latest`，Node.js 22（`setup-node` 带 npm 缓存）；
- 步骤：`npm ci` → `npm --prefix backend ci` → `npm run lint`（oxlint）→ `npm test`；
- 注释声明：不提供真实密钥、后端仅绑定回环临时端口、不创建/访问生产数据库、不提交构建产物（`test.yml:3–10`）。

**未核实**：GitHub Actions 上最近一次运行是否通过。本地无仓库远端状态与权限信息，本文不声称 CI 已通过。

## 5. 覆盖边界与未覆盖项

**已覆盖**：鉴权与越权、角色守卫、归属隔离、Guest 开关错配、文章保存/删除事务与并发、图片临时文件生命周期、SSRF、备份/恢复/三层校验、迁移、路径边界、优雅关闭、限流 IP 可信性、前端角色路由与草稿隔离。

**未覆盖或仅部分覆盖**：

1. 真实外部 API 调用：百度翻译、OpenAI/Gemini 分析、Merriam 查词、Eudic 均被测试环境清空凭据；仅测失败/禁用路径，不测真实响应。
2. Guest 自助改密的服务端边界：未见针对 `POST /api/auth/change-password` + Guest 角色的用例（对应待确认项）。
3. 浏览器端端到端流程（真实点击、上传、跨页跳转）：前端测试基于 jsdom 组件级运行，不是 E2E。
4. 负载/并发压力、长时间运行、内存泄漏。
5. 代码覆盖率统计：仓库未配置覆盖率工具，无法给出百分比。
6. 生产环境的 Nginx/PM2/systemd/TLS/防火墙行为：属于生产验证范畴，须现场执行。
7. Windows 上跳过的两项 POSIX 权限断言，需在 Linux 环境补跑以取得完整结论。

## 6. 与生产环境验证的区分

| 维度 | 自动化测试（本文 §3–§4） | 生产验证（现场执行） |
|---|---|---|
| 目的 | 验证代码行为与回归 | 验证真实主机上的部署结果 |
| 数据 | 系统临时目录中的隔离库 | 生产 `/data/deepread/*.db` |
| 结果 | 本次本地 270 项，0 失败，2 跳过 | **9 项仍未执行/未填写** |
| 结论表述 | “本地自动化测试通过” | 不得写成“已通过”；每一项须现场执行后填写 |

生产验证项（含 `/uploads/` proxy_pass 检查）**仍保持未执行状态**，本文不对其作任何通过性表述。

## 7. 观察与待确认事项

1. 一次单独执行 `npm run test:unit` 出现 Node V8 堆内存不足（`FATAL ERROR: Committing semi space failed`）；随后完整 `npm test` 两次均通过。判断为本地资源波动，**未复现**，记录以备查，不视为代码缺陷结论。
2. 完整测试中的 `WebSocket server error: Port 24678 is already in use` 是前端测试环境提示，未导致用例失败；根因与影响待确认。
3. 两项 POSIX 权限用例在 Windows 被跳过，需在 Linux/CI 核对。
4. `backend/server.js` 使用 `undici` 但 `backend/package.json` 未声明依赖，属于构建风险，待确认。
5. CI 实际运行结果、生产验证结果均未纳入本文结论。
