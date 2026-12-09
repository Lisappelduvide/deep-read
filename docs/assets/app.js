(function () {
  "use strict";

  var CONTENT = {
    zh: {
      brandTag: "文档",
      footerText: "DeepRead · 自托管的英文阅读与学习平台",
      footerMeta: "本文档依据仓库实际代码与 README 编写",
      tocLabel: "目录",
      sections: [
        {
          id: "home",
          title: "项目首页",
          html:
            '<p class="lead">DeepRead 是一个自托管的英文文章阅读平台，支持多账号与用户数据隔离，旨在提供集文章管理、沉浸式阅读和英语学习于一体的阅读体验。</p>' +
            '<div class="cards">' +
            '<div class="card"><div class="card-title">多账号隔离</div><div class="card-body">不同账号独立使用，各自的文章、阅读记录与学习数据互不干扰；可选启用共享访客空间。</div></div>' +
            '<div class="card"><div class="card-title">沉浸式阅读</div><div class="card-body">块式文章编辑器、分页阅读器、文本高亮与点词查询，搭配亮/暗主题与字号调节。</div></div>' +
            '<div class="card"><div class="card-title">AI 辅助学习</div><div class="card-body">逐页翻译与句子级分析，生词本集中积累阅读中遇到的单词。</div></div>' +
            '<div class="card"><div class="card-title">自托管部署</div><div class="card-body">使用 SQLite 本地存储，通过脚本在 Ubuntu 主机上完成安装、更新与备份。</div></div>' +
            "</div>" +
            '<div class="note">完整生产运维手册见仓库根目录的 <code>DEPLOYMENT.md</code>。本站点仅覆盖功能与使用说明。</div>'
        },
        {
          id: "about",
          title: "项目简介",
          html:
            '<p>DeepRead 是 React 单页前端 + Express API 的单进程 Web 应用：前端由 Vite 构建为 <code>dist/</code>，与 API 共用同一端口。内容存储在本地 SQLite 中；账号由管理员创建，并可选择启用共享访客账号。</p>' +
            "<h3>技术栈</h3>" +
            "<table><thead><tr><th>层次</th><th>组件</th></tr></thead><tbody>" +
            "<tr><td>前端</td><td>React 19、React Router 7、Vite 8、lucide-react、axios、oxlint</td></tr>" +
            "<tr><td>后端</td><td>Node.js（部署要求 22+）、Express 5、better-sqlite3、sharp、dotenv、cors</td></tr>" +
            "<tr><td>数据库</td><td>SQLite（WAL 模式）；Admin 与 Guest 使用独立的数据库文件</td></tr>" +
            "<tr><td>运维</td><td>PM2、Nginx、systemd、Ubuntu；不提供容器镜像</td></tr>" +
            "</tbody></table>" +
            "<h3>项目结构</h3>" +
            "<pre><code>deep-read/\n" +
            "├── src/                    # React 应用（api/、components/、pages/、routing/、styles/）\n" +
            "├── backend/                # Express API、数据层与维护脚本\n" +
            "├── deploy/                 # 安装/更新/备份/迁移脚本与 Nginx 配置\n" +
            "├── data/                   # 本地 SQLite 数据库（已 gitignore）\n" +
            "├── uploads/                # 本地媒体文件（已 gitignore）\n" +
            "├── DEPLOYMENT.md           # 详细部署与运维指南\n" +
            "└── docs/                   # 本站点与项目技术文档</code></pre>"
        },
        {
          id: "features",
          title: "核心功能",
          html:
            "<table><thead><tr><th>领域</th><th>实现</th></tr></thead><tbody>" +
            "<tr><td>文章库</td><td>块式编辑器创建与编辑文章，可粘贴文字和图片、导入 TXT 文件，记录来源 URL 和作者；支持浏览、搜索、排序与标签管理。</td></tr>" +
            "<tr><td>阅读器</td><td>按每页 1,800 个字符分页，记录上次阅读进度，调整字号，切换白天/黑夜主题。</td></tr>" +
            "<tr><td>标注</td><td>点击单词查词；选中文本标记下划线并添加笔记；高亮生词本中已有的单词。</td></tr>" +
            "<tr><td>生词本</td><td>保存释义、音标、词性、例句与文章上下文；支持搜索、排序和按文章分组。Eudic 同步已对所有角色禁用（接口返回 403）。</td></tr>" +
            "<tr><td>翻译与分析</td><td>Baidu AI 逐页翻译，集成 OpenAI、Gemini 及本地回退方案，提供段落与句子级分析；需配置个人 API 凭据。</td></tr>" +
            "<tr><td>管理</td><td>概览统计，创建/启用/停用/删除账号，重置密码，导出账号数据，以及启用或停用游客账号。</td></tr>" +
            "<tr><td>可移植性</td><td>用户可将自身数据导出为 JSON；项目提供数据库备份、恢复、导入和迁移脚本。</td></tr>" +
            "</tbody></table>"
        },
        {
          id: "requirements",
          title: "系统运行环境",
          html:
            "<ul>" +
            "<li><strong>Node.js 22 或更高版本。</strong><code>deploy/install.sh</code> 会拒绝更低版本，且 Vite 8 要求 Node 22.13+ 或 24+。</li>" +
            "<li>部署与迁移脚本需要 <strong>npm</strong>、<strong>Git</strong> 以及 SQLite 命令行工具（<code>sqlite3</code>）。</li>" +
            "<li>生产环境：一台具备 <code>sudo</code> 的 Ubuntu 主机，并安装 PM2、Nginx 和 systemd。<code>deploy/install.sh</code> 会安装系统包和 PM2，且要求以非 root 的 <code>ubuntu</code> 用户运行。</li>" +
            "<li>翻译、AI 分析和词典查询需要外部账号；缺少相应凭据时，无法使用对应的功能。</li>" +
            "</ul>"
        },
        {
          id: "install",
          title: "安装与启动",
          html:
            "<h3>本地安装</h3>" +
            "<pre><code>git clone https://github.com/Lisappelduvide/deep-read.git\n" +
            "cd deep-read\n" +
            "npm ci\n" +
            "(cd backend &amp;&amp; npm ci)\n" +
            "cp backend/.env.example .env</code></pre>" +
            "<p>启动前编辑 <code>.env</code>。服务端先加载仓库根目录的 <code>.env</code>，再加载 <code>backend/.env</code>；已设置的值不会被覆盖。</p>" +
            "<p>准备数据库结构并创建第一位管理员：</p>" +
            "<pre><code>npm --prefix backend run db:migrate\n" +
            "npm --prefix backend run db:bootstrap-administrator</code></pre>" +
            "<p><code>db:bootstrap-administrator</code> 为交互式命令；<code>.env</code> 中的 <code>AUTH_USERNAME</code> / <code>AUTH_PASSWORD</code> 组合在启动时创建的是<strong>普通账号</strong>，而非管理员。</p>" +
            "<h3>本地开发启动</h3>" +
            "<pre><code># 终端 1 —— API，监听 http://127.0.0.1:3000\n" +
            "npm --prefix backend run dev\n\n" +
            "# 终端 2 —— 前端，监听 http://localhost:5173\n" +
            "npm run dev</code></pre>" +
            "<p>Vite 会把 <code>/api</code> 和 <code>/uploads</code> 代理到 <code>http://127.0.0.1:3000</code>。</p>" +
            "<h3>生产部署</h3>" +
            "<p>所有部署脚本都必须以非 root 用户从 <code>/opt/deepread/app</code> 目录运行：</p>" +
            "<pre><code>bash deploy/install.sh          # 首次安装\n" +
            "bash deploy/update.sh [branch]  # 更新（默认 main）\n" +
            "bash deploy/check.sh            # 检查\n" +
            "bash deploy/backup-db.sh        # 备份</code></pre>" +
            '<div class="note warn"><code>install.sh</code> 要求 <code>/data/deepread/app.db</code> 处已存在 Admin 数据库，脚本不会创建或替换它。更新脚本没有自动回滚，迁移后失败需手动恢复备份。</div>'
        },
        {
          id: "tutorial",
          title: "使用教程",
          html:
            "<p class=\"lead\">以下流程对应 README 中描述的实际功能，按使用顺序组织。</p>" +
            "<h3>1. 登录与角色</h3>" +
            "<p>系统识别三种角色：管理员（由 <code>db:bootstrap-administrator</code> 创建）、普通用户（由管理员通过 <code>/api/admin/users</code> 创建）与访客（可选共享登录）。管理员进入管理页面管理账号；个人阅读与写作功能由服务端拒绝。</p>" +
            "<h3>2. 创建文章</h3>" +
            "<p>在文章库使用块式编辑器创建与编辑文章：粘贴文字或图片、导入 TXT 文件，填写来源 URL 与作者，并通过标签归类。文章库支持按标题或标签搜索、排序与分页浏览。</p>" +
            "<h3>3. 阅读与标注</h3>" +
            "<p>阅读器按每页 1,800 个字符分页并记住上次进度。点击单词即可查词；选中文本可添加下划线与笔记；生词本中已有的单词会被自动强调。可调整字号并切换白天/黑夜主题。</p>" +
            "<h3>4. 生词本</h3>" +
            "<p>保存单词时可记录释义、音标、词性、例句与文章上下文，支持搜索、排序和按文章分组。词典查询依赖外部服务凭据。</p>" +
            "<h3>5. 翻译与分析</h3>" +
            "<p>逐页翻译通过 Baidu AI 实现；分析通过 OpenAI、Gemini 或本地回退方案提供段落与句子级结果。使用相关 AI 服务需配置个人 API 凭据。</p>" +
            "<h3>6. 账号管理</h3>" +
            "<p>管理员可在概览页查看统计，创建/启用/停用/重置/删除/导出账号，并切换访客访问开关。用户可将自身数据导出为 JSON。</p>"
        },
        {
          id: "faq",
          title: "常见问题",
          html:
            "<h3>启动失败，提示 “Admin database schema is not ready”</h3>" +
            "<p>先备份 Admin 数据库，然后运行 <code>npm --prefix backend run db:migrate</code>。归属迁移以及 <code>role</code>、<code>is_active</code> 列全部就绪之前，API 不会监听端口。</p>" +
            "<h3><code>AUTH_USERNAME</code> 账号无法访问管理页面</h3>" +
            "<p>该账号是普通账号，并非管理员。请运行 <code>npm --prefix backend run db:bootstrap-administrator</code> 创建管理员账号。</p>" +
            "<h3>访客无法登录</h3>" +
            "<p>检查是否已配置 <code>GUEST_USERNAME</code> 和 <code>GUEST_PASSWORD</code>，确认访客账号已创建，并在管理端的用户管理页面检查访客访问权限是否已开启。</p>" +
            "<h3>翻译或分析功能无响应</h3>" +
            "<p>相关功能依赖外部 AI 服务，请检查对应服务的 API 凭据是否已正确配置。</p>" +
            "<h3>更新失败</h3>" +
            "<p>部署脚本不会自动回滚。先运行 <code>bash deploy/restore-db.sh [backup-file]</code> 恢复备份，再运行 <code>bash deploy/update.sh main</code> 重新执行更新。</p>" +
            "<h3>当前限制</h3>" +
            "<ul>" +
            "<li>暂不支持用户自主注册和密码找回；登录页 “Forgot password?” 功能尚未实现。</li>" +
            "<li>不支持通过 URL 自动抓取网页或提取正文；来源 URL 仅作为元数据保存。</li>" +
            "<li>暂不支持整篇文章朗读；目前仅单词发音使用浏览器 Speech Synthesis API。</li>" +
            "</ul>"
        }
      ]
    },

    en: {
      brandTag: "Docs",
      footerText: "DeepRead · self-hosted English reading and learning platform",
      footerMeta: "Written against the repository's actual code and README",
      tocLabel: "Contents",
      sections: [
        {
          id: "home",
          title: "Home",
          html:
            '<p class="lead">DeepRead is a self-hosted platform for reading English articles with multi-account support and data isolation. It brings together article management, immersive reading, and English learning in one experience.</p>' +
            '<div class="cards">' +
            '<div class="card"><div class="card-title">Account isolation</div><div class="card-body">Separate accounts keep articles, reading progress, and learning data independent; an optional shared guest space can be enabled.</div></div>' +
            '<div class="card"><div class="card-title">Immersive reading</div><div class="card-body">A block-based editor, paginated reader, text highlighting and word lookup, with light/dark themes and font sizing.</div></div>' +
            '<div class="card"><div class="card-title">AI-assisted learning</div><div class="card-body">Per-page translation and sentence-level analysis, plus a vocabulary notebook for words collected while reading.</div></div>' +
            '<div class="card"><div class="card-title">Self-hosted</div><div class="card-body">SQLite-based local storage, with scripts for installation, updates, and backups on an Ubuntu host.</div></div>' +
            "</div>" +
            '<div class="note">The full production runbook is <code>DEPLOYMENT.md</code> in the repository root. This site covers features and usage only.</div>'
        },
        {
          id: "about",
          title: "About",
          html:
            "<p>DeepRead is a single-process web app: a React single-page frontend built by Vite into <code>dist/</code>, served by an Express API on the same port. Content is stored locally in SQLite; accounts are created by an administrator, with an optional shared guest account.</p>" +
            "<h3>Tech stack</h3>" +
            "<table><thead><tr><th>Layer</th><th>Components</th></tr></thead><tbody>" +
            "<tr><td>Frontend</td><td>React 19, React Router 7, Vite 8, lucide-react, axios, oxlint</td></tr>" +
            "<tr><td>Backend</td><td>Node.js (deployment requires 22+), Express 5, better-sqlite3, sharp, dotenv, cors</td></tr>" +
            "<tr><td>Database</td><td>SQLite in WAL mode; separate Admin and Guest database files</td></tr>" +
            "<tr><td>Operations</td><td>PM2, Nginx, systemd, Ubuntu; no container image is provided</td></tr>" +
            "</tbody></table>" +
            "<h3>Project structure</h3>" +
            "<pre><code>deep-read/\n" +
            "├── src/                    # React app (api/, components/, pages/, routing/, styles/)\n" +
            "├── backend/                # Express API, data layer, maintenance scripts\n" +
            "├── deploy/                 # install/update/backup/migrate scripts, Nginx config\n" +
            "├── data/                   # Local SQLite databases (gitignored)\n" +
            "├── uploads/                # Local media files (gitignored)\n" +
            "├── DEPLOYMENT.md           # Detailed deployment and operations guide\n" +
            "└── docs/                   # This site and project technical docs</code></pre>"
        },
        {
          id: "features",
          title: "Features",
          html:
            "<table><thead><tr><th>Area</th><th>Implementation</th></tr></thead><tbody>" +
            "<tr><td>Article library</td><td>Create and edit articles in a block editor; paste text and images, import .txt files, and record source URL and author. Browse, search, sort, and tag articles.</td></tr>" +
            "<tr><td>Reader</td><td>Paginates at 1,800 characters per page, remembers the last reading position, adjusts font size, and switches between light and dark themes.</td></tr>" +
            "<tr><td>Annotations</td><td>Click a word to look it up; select text to add underlines and notes; automatically emphasize words already in the vocabulary notebook.</td></tr>" +
            "<tr><td>Vocabulary</td><td>Save definition, phonetic, part of speech, example, and article context; search, sort, and group by article. Eudic sync is disabled for all roles (the API returns 403).</td></tr>" +
            "<tr><td>Translation and analysis</td><td>Per-page translation through Baidu AI, with OpenAI, Gemini, or a local fallback for paragraph- and sentence-level analysis. External API credentials are required.</td></tr>" +
            "<tr><td>Administration</td><td>Overview statistics, create/enable/disable/delete accounts, reset passwords, export account data, and toggle guest access.</td></tr>" +
            "<tr><td>Portability</td><td>Users can export their own data as JSON. Database backup, restore, import, and migration scripts are provided.</td></tr>" +
            "</tbody></table>"
        },
        {
          id: "requirements",
          title: "Requirements",
          html:
            "<ul>" +
            "<li><strong>Node.js 22 or newer.</strong> <code>deploy/install.sh</code> rejects older versions, and Vite 8 requires Node 22.13+ or 24+.</li>" +
            "<li><strong>npm</strong>, <strong>Git</strong>, and the SQLite CLI (<code>sqlite3</code>) for the deployment and migration scripts.</li>" +
            "<li>For production: an Ubuntu host with <code>sudo</code>, PM2, Nginx, and systemd. <code>deploy/install.sh</code> installs the system packages and PM2 itself and expects a non-root <code>ubuntu</code> user.</li>" +
            "<li>External accounts are needed for translation, AI analysis, and dictionary lookups; the corresponding features are unavailable without the required credentials.</li>" +
            "</ul>"
        },
        {
          id: "install",
          title: "Installation and startup",
          html:
            "<h3>Local installation</h3>" +
            "<pre><code>git clone https://github.com/Lisappelduvide/deep-read.git\n" +
            "cd deep-read\n" +
            "npm ci\n" +
            "(cd backend &amp;&amp; npm ci)\n" +
            "cp backend/.env.example .env</code></pre>" +
            "<p>Edit <code>.env</code> before starting. The server loads the repository-root <code>.env</code> first and then <code>backend/.env</code>; values already set are not overwritten.</p>" +
            "<p>Prepare the schema and the first administrator:</p>" +
            "<pre><code>npm --prefix backend run db:migrate\n" +
            "npm --prefix backend run db:bootstrap-administrator</code></pre>" +
            "<p><code>db:bootstrap-administrator</code> is interactive. The <code>AUTH_USERNAME</code> / <code>AUTH_PASSWORD</code> pair in <code>.env</code> creates a <strong>regular</strong> account on startup, not an administrator.</p>" +
            "<h3>Local development</h3>" +
            "<pre><code># Terminal 1 — API on http://127.0.0.1:3000\n" +
            "npm --prefix backend run dev\n\n" +
            "# Terminal 2 — frontend on http://localhost:5173\n" +
            "npm run dev</code></pre>" +
            "<p>Vite proxies <code>/api</code> and <code>/uploads</code> to <code>http://127.0.0.1:3000</code>.</p>" +
            "<h3>Production deployment</h3>" +
            "<p>All deployment scripts must be run as a non-root user from <code>/opt/deepread/app</code>:</p>" +
            "<pre><code>bash deploy/install.sh          # First-time installation\n" +
            "bash deploy/update.sh [branch]  # Update (default: main)\n" +
            "bash deploy/check.sh            # Health checks\n" +
            "bash deploy/backup-db.sh        # Backup</code></pre>" +
            '<div class="note warn"><code>install.sh</code> requires the Admin database to already exist at <code>/data/deepread/app.db</code>; it will not create or replace it. There is no automatic rollback: restore a database backup manually if an update fails after migration.</div>'
        },
        {
          id: "tutorial",
          title: "Usage guide",
          html:
            '<p class="lead">The following workflow maps to features actually described in the README.</p>' +
            "<h3>1. Sign in and roles</h3>" +
            "<p>Three roles are recognized: Administrator (created via <code>db:bootstrap-administrator</code>), User (created by an administrator through <code>/api/admin/users</code>), and Guest (optional shared login). Administrators use the admin pages; personal reading and writing features are rejected by the server.</p>" +
            "<h3>2. Create an article</h3>" +
            "<p>Use the block editor in the article library: paste text or images, import a .txt file, fill in the source URL and author, and apply tags. The library supports search by title or tag, sorting, and pagination.</p>" +
            "<h3>3. Read and annotate</h3>" +
            "<p>The reader paginates at 1,800 characters and remembers the last page. Click a word to look it up; select text to add an underline and note; words already in the vocabulary notebook are emphasized. Font size and light/dark theme are adjustable.</p>" +
            "<h3>4. Vocabulary notebook</h3>" +
            "<p>Save words with definition, phonetic, part of speech, example, and article context. Search, sort, and group by article. Dictionary lookups depend on external service credentials.</p>" +
            "<h3>5. Translation and analysis</h3>" +
            "<p>Per-page translation uses Baidu AI; analysis uses OpenAI, Gemini, or a local fallback for paragraph- and sentence-level results. Configure personal API credentials to use the relevant AI services.</p>" +
            "<h3>6. Account management</h3>" +
            "<p>Administrators view overview statistics, create/enable/disable/reset/delete/export accounts, and toggle guest access. Users can export their own data as JSON.</p>"
        },
        {
          id: "faq",
          title: "FAQ",
          html:
            '<h3>Startup fails with “Admin database schema is not ready”</h3>' +
            "<p>Back up the Admin database, then run <code>npm --prefix backend run db:migrate</code>. The API refuses to listen until both ownership migrations and the <code>role</code> / <code>is_active</code> columns are present.</p>" +
            "<h3>The <code>AUTH_USERNAME</code> account cannot open administration pages</h3>" +
            "<p>It is a regular account. Create an administrator with <code>npm --prefix backend run db:bootstrap-administrator</code>.</p>" +
            "<h3>Guest login is unavailable</h3>" +
            "<p>Set <code>GUEST_USERNAME</code> and <code>GUEST_PASSWORD</code>, ensure the guest account exists, and verify that guest access is enabled in the admin user-management page.</p>" +
            "<h3>Translation or analysis does nothing</h3>" +
            "<p>These features call external AI services. Check that the credentials for the corresponding service are configured correctly.</p>" +
            "<h3>An update failed</h3>" +
            "<p>Deployment scripts do not roll back automatically. Restore with <code>bash deploy/restore-db.sh [backup-file]</code>, then re-run <code>bash deploy/update.sh main</code>.</p>" +
            "<h3>Current limitations</h3>" +
            "<ul>" +
            '<li>No self-registration or password recovery; the “Forgot password?” link is not wired to a route.</li>' +
            "<li>No URL fetching or article extraction; source URLs are stored as metadata only.</li>" +
            "<li>No article-level text-to-speech; only individual word pronunciation uses the browser Speech Synthesis API.</li>" +
            "</ul>"
        }
      ]
    }
  };

  var LANG_LABEL = { zh: "简体中文", en: "English" };
  var current = "zh";

  var tocEl = document.getElementById("toc");
  var mainEl = document.getElementById("main");
  var currentEl = document.getElementById("lang-current");
  var toggleEl = document.getElementById("lang-toggle");

  function render(lang) {
    var data = CONTENT[lang];
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";

    document.querySelectorAll("[data-i18n]").forEach(function (el) {
      var key = el.getAttribute("data-i18n");
      el.textContent = data[key];
    });

    currentEl.textContent = LANG_LABEL[lang];

    tocEl.innerHTML =
      '<div class="toc-title" style="font-size:12px;color:var(--fg-muted);padding:0 12px 8px;letter-spacing:.06em">' +
      data.tocLabel.toUpperCase() +
      "</div>" +
      data.sections
        .map(function (s, i) {
          return (
            '<a href="#' + s.id + '" data-target="' + s.id + '">' +
            '<span class="section-num">' + String(i + 1).padStart(2, "0") + "</span>" +
            s.title +
            "</a>"
          );
        })
        .join("");

    mainEl.innerHTML = data.sections
      .map(function (s, i) {
        return (
          '<section class="section" id="' + s.id + '">' +
          '<h2 class="section-title"><span class="section-num">' +
          String(i + 1).padStart(2, "0") + "</span>" + s.title + "</h2>" +
          s.html +
          "</section>"
        );
      })
      .join("");

    document.title = "DeepRead · " + (lang === "zh" ? "文档" : "Docs");
    bindToc();
    markActive();
  }

  function bindToc() {
    tocEl.querySelectorAll("a").forEach(function (link) {
      link.addEventListener("click", function (e) {
        e.preventDefault();
        var target = document.getElementById(link.getAttribute("data-target"));
        if (target) {
          target.scrollIntoView({ behavior: "smooth", block: "start" });
          history.replaceState(null, "", window.location.pathname);
        }
      });
    });
  }

  function markActive() {
    var links = tocEl.querySelectorAll("a");
    var sections = mainEl.querySelectorAll(".section");
    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          links.forEach(function (link) {
            link.classList.toggle(
              "active",
              link.getAttribute("data-target") === entry.target.id
            );
          });
        });
      },
      { rootMargin: "-90px 0px -70% 0px", threshold: 0 }
    );
    sections.forEach(function (s) {
      observer.observe(s);
    });
  }

  toggleEl.addEventListener("click", function () {
    current = current === "zh" ? "en" : "zh";
    render(current);
  });

  render("zh");
})();
