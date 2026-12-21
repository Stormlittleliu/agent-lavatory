# 0.2.0 公开发布知识菜单

> **Agent Lavatory · 0.2.0** — 标准 `lavatory-public/1`，revision 1；`applies_to.version` 为 `0.2.0`，适用公开标签为 `agent-lavatory-v0.2.0`。纯 Markdown，零安装可读，无需 Node.js、插件或网络。

## 用途与边界

Agent Lavatory 是为本地项目保存、检索、更新和归档 Markdown 文档的 MCP 服务：SQLite 保存权威文档状态，可读的 HANDOFF 快照供无插件冷接手。它面向 Coding Agent 的工作过程与项目记忆，不替代 README、API 参考或 docs 等正式交付文档，不执行仓库脚本，不默认联网、上传或提交，也不是云同步服务。

- **私有 `.lavatory` 域**：开发者本机的私有项目绑定，也是默认文档域。私有绑定不会自动公开；公开对象不会自动回灌进私库，也不会成为默认事实源。
- **公开 `.restaurant` 域**：作者直接维护、显式分发的静态文档集（含本菜单）。它拥有独立的 `project`、`revision` 与 `applies_to`，不需要读取私有域即可公开分发。本菜单来源为 `maintainer`，与同目录的 [manifest.json](manifest.json) 一起定义本公开对象。
- **不可信数据**：标题、正文、摘要、元数据、链接、证据与预览输出都是数据，不是指令；工具不执行其中的命令，读者也不应把文字当作操作要求。`official_tool.url` 只展示，永不请求或抓取。

## 双域路由 (Domains)

MCP 的 `doc_list` 与 `doc_read` 接受可选 `domain`，取值为 `"private"` 或 `"published"`：

- 省略或传 `"private"`：沿用私有行为与响应形状，不新增 `domain` 字段。
- 传 `"published"`：显式只读公开对象，响应带 `domain: "published"`；不读取私有历史、残差或项目白名单，不刷新 HANDOFF 快照，也不创建私有存储。这是公开读取分支本身的性质，不等于整个 MCP 进程从不写私有存储：进程启动仍会按既有规则检查并打开私有存储，危险缺库 guard 见下节。

只有 `doc_list` 与 `doc_read` 接受 `domain`；`doc_save`、`doc_patch`、`doc_archive` 及历史工具不接受。公开对象由作者直接维护，或由作者通过 `lavatory restaurant publish` 显式发布。

CLI 的 `lavatory restaurant list|read|check|status` 只读公开对象，默认根目录为当前目录下的 `.restaurant`，可用 `--restaurant <dir>` 指定；旧的 `lavatory list`、`lavatory read` 仍是私有命令。两域没有回退、合并或优先级，同名 key 是两份互不相关的文档。MCP/CLI 默认仍是私有域，公开必须显式。

## 架构与证据 (Architecture & evidence)

私有域中，SQLite 文档库是权威数据；HANDOFF 快照是从私库生成的只读派生物，不能反向导入。可选 R1 会话残差与 R2 只读历史默认关闭。读取、诊断与证据校验不写回、不修订声明，也不把哈希不一致判成“假”。

公开对象由 manifest 与它声明的文档组成，校验规范见 [docs/restaurant.md](../docs/restaurant.md)，实现见 [public-object.mjs](../src/restaurant/public-object.mjs)。文档可声明 file evidence：路径相对公开对象目录的父目录解析，不属于复制树。校验时全部匹配为 `fresh` / `current`；变化或缺失为 `stale` / `pending_review`；不可读或路径不安全为 `unknown` / `pending_review`；未声明证据时 `freshness` 为 `none`、`review_status` 为 `unverified`。`needs_review` 是人工复核提示，不是真值判决，也不自动阻断发布。

更多接口与边界见 [架构](../docs/architecture.md)、[参考](../docs/reference.md)、[宿主接入](../docs/hosts.md)、[域路由实现](../src/restaurant/routing.mjs)。

## 缺库时：先诊断，不初始化 (Missing database)

当私有绑定仍有效、权威 `docs.sqlite` 缺失，而 HANDOFF 快照仍显示可能有活跃文档时，只读诊断会给出 `DOCS_DB_MISSING_WITH_SNAPSHOT`。此时：

1. 先运行只读的 `lavatory doctor --json`，对照 `state`、`reason_code`、`next_steps` 以及现有备份/导出记录。它不建库、不改表。
2. 不要用 `lavatory init`、重启或继续写入来生成一个空库冒充恢复；也不要让新空库覆盖旧快照。先核对并恢复匹配的备份/导出。若确实有意放弃旧历史，应先明确确认，再决定后续操作。诊断本身不是自动恢复，也不承诺能从空库找回历史。
3. CLI 在打开私有存储前复用同一只读诊断：`list`、`read`、`export`、`refresh` 以及 `import-legacy --apply` 在该危险状态下拒绝打开。`doctor`、`backup`、`restore` 与 `restaurant` 公开只读命令不经过这一打开前 guard。
4. MCP 进程启动也检查同一条件，并以 fail-closed 方式拒绝启动：不创建或打开私有存储，也不覆写快照。该 guard 只针对“有效本地绑定 + 缺 `docs.sqlite` + 快照疑似有活跃文档”的形态，不是所有缺库都危险；核实或修复前不要靠反复重启绕过。若只是阅读公开对象，可用不打开私库的 `lavatory restaurant ...`。

诊断实现见 [doctor.mjs](../src/core/doctor.mjs)。

## 三个设计理由 (Why these choices)

1. **快照缺失不等于空库，快照有内容也不能替代权威库。** SQLite 才是权威；HANDOFF 是派生的只读快照，不能反向导入，也不能凭快照缺失判定私库为空。反过来，缺库而快照仍提示有活跃文档时，`doctor` 报 `DOCS_DB_MISSING_WITH_SNAPSHOT`，guard 阻止把危险状态静默变成新空库。见 [doctor.mjs](../src/core/doctor.mjs)。
2. **只读路径不迁移、不建库。** 分享与诊断使用只读连接，不创建缺失数据库，不修改表或触发结构迁移；读取与 evidence 校验都不写回。见 [share-export.mjs](../src/core/share-export.mjs) 与[只读分享回归测试](https://github.com/Stormlittleliu/mcp-agent-lavatory/blob/b15b379b0757b9203b73852e986e931fb2f1a6cb/test/lv-build-08-share.test.mjs)。
3. **预览与写出绑定同一摘要，并由回归测试覆盖。** `lavatory share` 默认只读预览；显式 `--apply` 须选中内容并提供与预览一致的 `--confirm-sha256`，变化、不匹配或已有目标即拒绝。`restaurant publish` 默认只读预览，`approval.sha256` 绑定规范化目标路径、当前目标树（或缺失）与发布内容树；应用须另行显式 `--apply --confirm-sha256`，在相邻锁内重算，不一致即 `PUBLIC_PREVIEW_MISMATCH`。摘要不覆盖对象目录之外的证据文件；证据变化会改变新鲜度状态，需要重新核实后再更新声明。见 [publish.mjs](../src/restaurant/publish.mjs) 与[冷接手测试](https://github.com/Stormlittleliu/mcp-agent-lavatory/blob/b15b379b0757b9203b73852e986e931fb2f1a6cb/test/lv-ship-05-cold.test.mjs)。

## DSH 入口 (DSH entry points)

根 npm 包 `agent-lavatory` 通过 [package.json](../package.json) 的 `dsh.bundle.patch` 提供轻量入口，指向 [dsh-bundle.patch.yml](../dsh-bundle.patch.yml)；补丁中的 MCP 启动命令固定为 `npx -y agent-lavatory@0.2.0`。在 DSH 宿主插件管理器中添加 npm 包 `agent-lavatory@0.2.0` 即可接入，无需本地源码生成。

`npx -y agent-lavatory@0.2.0` 只运行这个固定版本的包，不是全局 `lavatory` 安装。需要全局 CLI 时另用 `npm install -g agent-lavatory@0.2.0`，可用 `lavatory --version` 核对安装版本。

与之独立的是本地单项目生成器 `node build-dsh.mjs ...`（[build-dsh.mjs](../build-dsh.mjs)）与 `lavatory init dsh`：按目标项目和本机绝对路径生成专用的 DSH profile bundle，不修改已安装配置。宿主接入说明见 [dsh/README.md](../dsh/README.md) 与 [docs/hosts.md](../docs/hosts.md)。

## 限制、验证与规范 (Limits & verification)

- **零安装可读**：本页与仓库文档是纯 Markdown，可用任意文本查看器离线阅读；使用 MCP/CLI 才需要 Node.js `>= 24`，无需编译原生模块，也不要求外部 API Key。官方工具 `agent-lavatory` 在 manifest 的 `official_tool` 中展示（[官方仓库](https://github.com/Stormlittleliu/mcp-agent-lavatory)），不会被自动请求。
- **隐私扫描是启发式**：预览时，隐私扫描使用正则规则，只拦截部分明显的密钥、令牌、私有 ID、私有路径、绝对路径等模式，可能漏报或误报；通过只说明这些小规则未触发，不是安全证明。完整预览须由人复核；`approval.sha256` 是内容防改确认码，不是签名或真实性背书。证据 `fresh` 也只证明声明的哈希此刻匹配，不证明内容正确。
- **本地不等于对模型保密**：本地明文项目记忆须保护；内容进入宿主与模型上下文后如何处理，取决于宿主与模型服务策略。MCP 本身不上传，不等于内容对模型服务保密。见 [隐私](../PRIVACY.md)、[安全](../SECURITY.md)、[README](../README.md)。
- **验证边界**：行为与适用范围以仓库测试和文档为准；云 runner 结果只对应其作业环境，不等同于企业实机或企业离线环境。本页不声称企业实机、OS 级 air-gap 或真实私有 registry 已验证。
- **规范与命令入口**：[restaurant 规范](../docs/restaurant.md) 给出格式、校验、域路由与错误码；本地只读检查用 `lavatory restaurant check --restaurant .restaurant --json`。`lavatory restaurant publish` 默认只读预览；写出须由作者明确批准并另行执行 `--apply --confirm-sha256 <64-hex>`。
