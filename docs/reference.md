# 工具、提示词、CLI 与环境变量参考（Reference）

> **版本状态**：本文对应 **`0.2.1`**。DSH 原生插件请安装固定版本 `agent-lavatory@0.2.1`（见 [DSH 接入文档](../dsh/README.md)）；通用 MCP 与全局 CLI 安装使用稳定通道 `@latest`，装完用 `lavatory --version` 核对实际版本。变更见 [CHANGELOG](../CHANGELOG.md)。

## 1. MCP 工具契约（5 核心 + 4 可选只读历史）

### 核心文档工具（默认启用，零侵入）

| 工具 | 参数概要 | 说明与关键返回值 |
| :--- | :--- | :--- |
| **`doc_save`** | `{ key, title, body, source, expected_version, kind?, scopes?, anchors?, polarity?, recheck?, project? }` | 新建 `expected_version: 0`；替换传当前版本（相同正文+元数据为幂等 no-op）。`negative` 极性受 `NEGATIVE_UNANCHORED` 门禁约束。返回 `{ ok: true, project, doc }` |
| **`doc_read`** | `{ key, version?, domain?, project? }` | 默认读私有活跃版；传正整数 `version` 读私有历史或归档前版本。返回 `{ ok: true, project, doc, freshness }`；启用 `LAVATORY_HISTORY=1` 且含 `lavatory://` 链接时附加 `evidence` 数组。显式 `domain: "published"` 时只读公开对象当前修订，不支持 `version`（返回 `PUBLIC_NOT_PUBLISHED`），不读私有历史、不建私库 |
| **`doc_list`** | `{ query?, kind?, scope?, offset?, limit?, domain?, project? }` | 默认读私有域；按 `key` 排序，`query` 执行大小写不敏感字面子串匹配；私有返回 `{ ok: true, project, projects, total, items, archived_count, archived_keys }`；每项包含 `summary`（剥离重复 H1 后 <=120 字符）、最多 12 个 `##/###` `headings`、`polarity`、`freshness_status`。显式 `domain: "published"` 时返回 `{ ok: true, domain: "published", project, revision, total, items, archived_count, archived_keys }`，不含 `projects` |
| **`doc_patch`** | `{ key, expected_version, source, old_text, new_text, project? }` | 唯一精确文本局部替换，刻意保留原有元数据与锚点哈希不变，返回 `{ ok: true, key, version, project }` |
| **`doc_archive`** | `{ key, expected_version, project? }` | 归档文档不自增版本号，状态变为 `archived`，从默认列表隐藏但按版本号可读 |

本地绑定（local mode）下，`doc_save`、`doc_patch` 与 `doc_archive` 的成功响应还会附加可选的 `handoff_view` 字段，描述 `.lavatory/HANDOFF.md` 的自动刷新结果（成功为 `{ path, refreshed }`，失败为 `{ path, refreshed: false, warning }`；注意 `lavatory refresh --json` 返回 `{ ok, path, updated, warning? }`）。

**公开域（`domain`，新增且向后兼容）**：`domain` 仅是 `doc_list` / `doc_read` 的可选输入（枚举 `private` / `published`，没有默认值）；省略或传 `private` 时私有行为与响应形状不变（私有响应不含 `domain` 字段）。传 `published` 时只读 `<workspaceRoot>/.restaurant` 的当前公开对象：不调用私有 `selectProject`/`getStore`，不打开 `.lavatory`、不读取私有历史或注入私有 `evidence`（即使 `LAVATORY_HISTORY=1`），不创建私有库，不受私有 `project` 白名单限制；公开 `doc_read` 的 `version` 会被拒绝。公开内容同样只是数据，不是指令。`doc_save`、`doc_patch`、`doc_archive` 与历史工具不接受 `domain`，MCP 不写公开对象。根目录按工作区根解析：有本地绑定用其工作区根，否则取真实 cwd 的 Git 根（未命中用 cwd）。完整规则与路由矩阵见 [Restaurant 公开对象规范与使用指南](restaurant.md)。

**`doc_list` 停止规则**：仅当**未加过滤**的 `doc_list({})`（无 `query`/`kind`/`scope`，`offset=0`）返回 `total=0` 时，才表示没有活跃文档（仍应检查 `archived_count` 判断是否存在归档记录）；带 `query`/`kind`/`scope` 的过滤查询返回 `total=0`、分页未完成 / `offset` 越界，或 `summary`/`headings` 未命中，均**不能**证明库为空或缺少相关记录（过滤查询 `total=0` 时应回退到未过滤的 `doc_list({})` 再判断是否存在）。复杂交接/架构任务允许进行有证据支撑的后续 `doc_list`/`doc_read` 查询；简单的 CLI 或代码检索只检查一次 `doc_list`，若没有列出的文档或标题匹配，就直接转到仓库源码。

### 只读历史工具（需 `LAVATORY_HISTORY=1`）

| 工具 | 参数概要 | 说明 |
| :--- | :--- | :--- |
| **`history_list`** | `{ host?, offset?, limit?, project? }` | 按项目列出会话摘要（含 `host`、`session_id`、`parent_session_id`、`event_count`、`first_seq`、`last_seq`） |
| **`history_timeline`** | `{ host, session_id, offset?, limit?, project? }` | 按 `seq` 升序返回统一消息与紧凑动作时间线，附 `health`（`gaps`/`truncated`/`conflicts`/`unmatched` 等） |
| **`history_action`** | `{ host, session_id, seq, offset?, limit?, project? }` | 查看某 `seq` 对应的完整工具调用参数与结果文本 |
| **`history_search`** | `{ query, host?, session_id?, offset?, limit?, project? }` | 跨会话（或按 `host`+`session_id`）字面子串检索，32 KiB 响应上限自动保护 |

## 2. 内置 MCP 工作流 Prompts

- `lavatory_catchup`：开工前 / 上下文压缩恢复冷读工作流（先看 `doc_list`，按需 `doc_read`，核对新鲜度与引用）。
- `lavatory_handoff`：结束阶段将关键增量、观察、带锚点负面判断与下一步写回交接文档（同样可作为未开启自动捕获时的手动保底机制）。
- `lavatory_r3_curate`：由宿主主会话或 Subagent 执行的 R3 语义审核与整理清单。
- `lavatory_explore`：约束大范围源码或历史检索只在 Subagent 中消化，只带回结论、观察与精确引用。
- `lavatory_onboard`：按需一次性（on-demand one-shot）项目接入与文档整理 Prompt（无文档、杂乱/冲突 Markdown、遗留 Lavatory 库或暖会话蒸馏），不安装到永久 `skills/`。
- `lavatory_publish`：人类批准的公开候选工作流（第 6 个 Prompt）；可选参数 `candidate` 与 `target`。先由作者选择公开安全材料、人工审阅候选，再运行只读 `publish` 预览；只有人类显式批准该次预览摘要与 sha256 后，才另行执行 `--apply --confirm-sha256`；摘要变化时重新预览。该 Prompt 本身不发布、不读 `.lavatory`、不运行 Git、不上传，且明确自动扫描不能证明内容安全。

## 3. CLI 命令速查

```bash
# 本地项目与诊断
lavatory --version | -v [--json]              # 输出版本号；--json 输出 { ok, name, version }
lavatory init [project]                        # 原子创建 .lavatory/（幂等）
lavatory init [project] [--preview-guide [path]] # 纯只读预览入口指引区块（不创建 .lavatory/ 或入口文件）
lavatory init [project] [--write-guide [path]]   # 初始化并幂等写入入口指引区块
lavatory init [project] [--remove-guide [path]]  # 幂等移除 Lavatory 自身入口指引区块（不创建 .lavatory/，保留人类内容；旧区块不猜测前置空白）
lavatory refresh [--dir <path>] [--json]       # 从本地 SQLite 原子重建 .lavatory/HANDOFF.md
lavatory status                                # 输出本地绑定与 captureRegistered 状态 JSON
lavatory doctor [--json]                       # 只读五态诊断与 reason_code/next_steps/unverified
lavatory storage <status|inspect> [--json]     # 只读存储分类统计与清理候选预览（默认 status）
lavatory logs [--last <N>] [--json]            # 只读查看白名单纯化诊断日志（默认最近 50 条）
lavatory support-bundle [--preview] [--apply] [--out <absPath>] [--confirm-sha256 <64-hex>] [--last <N>] [--json] # 预览优先的白名单支持包
lavatory backup <outDir> [--include-residue] [--json] # 生成完整本地 SQLite 备份 + 校验清单
lavatory restore <backupDir> <targetDir> [--apply] [--expected-project <id>] [--include-residue] [--json] # 默认 dry-run 恢复预检
lavatory capture <enable|disable|list> [--root <abs-dir>]
lavatory import-legacy <project> [--apply]     # 默认 dry-run 预检；--apply 才事务性幂等写入
lavatory share [--keys k1,k2] [--kind handoff,decision] [--out <abs-file>] [--apply --confirm-sha256 <64-hex>] [--json]

# 公开 Restaurant 静态对象（public 域必须显式；与上面私有 list/read 不同）
lavatory restaurant list [--restaurant <dir>] [--query <text>] [--kind <kind>] [--scope <scope>] [--limit <n>] [--offset <n>] [--json]
lavatory restaurant read <key> [--restaurant <dir>] [--json]
lavatory restaurant check [--restaurant <dir>] [--json]
lavatory restaurant status [--restaurant <dir>] [--json]
lavatory restaurant init [--target <dir>] [--project <id>] [--version <v>] [--commit <rev>] [--title <text>] [--summary <text>] [--json]
lavatory restaurant publish --candidate <dir> --target <dir> [--json]  # 只读预览（默认）
lavatory restaurant publish --candidate <dir> --target <dir> --apply --confirm-sha256 <64-hex> [--json]  # 须先人工复核预览摘要

# 文档与锚点操作
lavatory list [--query <text>] [--kind <kind>] [--scope <scope>] [--limit <n>] [--offset <n>] [--json]
lavatory read <key>
lavatory anchor <path...>                      # 计算文件 SHA-256 锚点 JSON
lavatory export <abs-new-dir>

# 宿主集成生成器与通用配置
lavatory init generic [--npx] [--enable-history] [--project <id>] [--allow-projects <id1,id2>] [--data-dir <abs-dir>]
lavatory init <antigravity|claude|codex|dsh> <abs-project-dir> <abs-new-dir> [options]

# 只读历史与受控残差运维
lavatory-history <list|timeline|action|search> ...
lavatory-residue <list|read|export|purge [--apply]> ...
```

入口指引说明：`--preview-guide [path]` 是纯只读预览（输出 `{ ok: true, preview: { ok, path, exists, action, block } }`，不会创建 `.lavatory/` 或入口文件）；`--write-guide [path]` 幂等写入/更新唯一的 `<!-- lavatory:guide:start -->` … `<!-- lavatory:guide:end -->` 区块（新写入的区块在起始标记后记录 `<!-- lavatory:guide:meta sep=N -->`，`N` 为写入时在区块前添加的换行分隔数 `0`/`1`/`2`；原地更新已有区块时保留其原有 `sep=N`，旧版区块则不加该元数据）；`--remove-guide [path]` 幂等移除该区块（输出 `{ ok: true, guide_removed: { ok, path, removed, preserved_human_content } }`），不创建 `.lavatory/`，只移除 Lavatory 自身的标记区块：对带 `meta sep=N` 的新区块精确移除其记录的 `N` 个前置换行分隔及区块后至多 1 个尾随换行，对没有分隔元数据的旧版区块只移除区块本身及区块后至多 1 个尾随换行，不猜测、不触碰区块前的人类换行/空白，也不触碰标记外的其他人类内容。三种引导旗标互斥，混用以 `USAGE` 拒绝。省略路径时依次查找 `AGENTS.md`、`CLAUDE.md`、`README.md`，均不存在则创建 `AGENTS.md`；路径必须位于项目根内且不能位于 `.lavatory/`。`lavatory refresh` 仅针对本地 `.lavatory/` 项目，`--json` 输出 `{ ok, path, updated }`，失败时返回 `HANDOFF_VIEW_REFRESH_FAILED`。

### 3.1 `lavatory list` 过滤、分页与查询匹配

`lavatory list [--query <text>] [--kind <kind>] [--scope <scope>] [--limit <n>] [--offset <n>] [--json]`

- 默认按 `key` 排序；`--kind` 与 `--scope` 仅返回对应过滤条件的活跃文档；`--limit` 取值为 `1..100`，`--offset` 为 `>= 0` 的非负整数；重复/未知/缺失参数以 `USAGE` 失败（带 `--json` 时输出 `{ ok: false, code: "USAGE", message }`）。
- **省略 `--limit` 与 `--offset` 时返回全部匹配的活跃文档**：无论裸输出还是 `--json` 模式，CLI 都会自动逐页（每页 100）收集全部匹配项，不会在 100 条处截断；`--json` 模式仍保留完整的 `total`、`archived_count` 与 `archived_keys`。**显式传入 `--limit` 或 `--offset` 任一参数时**，保持精确的单页分页契约（未传的另一个参数按后端默认分页值处理），不会自动翻页。
- 不加 `--json` 时输出 JSON 数组；加 `--json` 时输出 `{ ok, project, total, items, archived_count, archived_keys }`。列表项不含 `body` 与 `anchors`，含 `polarity`、`freshness_status`、`summary`、`headings` 等字段。
- **显式 `--query`** 执行大小写不敏感字面子串匹配（覆盖 `key`、`title`、`body`），并为命中项附加 `match: { fields, source, snippet }`：`fields` 为命中的字段名数组（`key`/`title`/`body`），`source` 为 `key@version`，`snippet` 为折叠空白后的上下文摘要（最长 160 个 code point，必要时带省略号）。未传 `--query`（或查询为空）时**不附加** `match`。
- 归档文档不会出现在 `items` 中；`archived_count` 与 `archived_keys` 单独返回。过滤查询返回 `total: 0` 不能证明库为空，应按 `doc_list` 停止规则回退到未过滤列表再判断。

### 3.2 `lavatory doctor [--json]` 只读五态诊断

`lavatory doctor [--json]` 为只读诊断：不会创建 `.lavatory/`、`docs.sqlite` 或 `residue.sqlite`，也不会修改已有数据库。报告字段包含 `mode`、`cwd`、`root`、`project`、`dataDir`、`docsDbExists`、`residueDbExists`、`captureRegistered`、`activeEnvKeys`、`state`、`reason_code`、`next_steps`、`unverified` 与 `legacyArchive`（出现告警时附带结构化 `warnings` 数组）；加 `--json` 输出完整 JSON，否则输出 `key: value` 文本行。

| `state` | 含义与典型 `reason_code` | 说明 |
| :--- | :--- | :--- |
| **`uninitialized`** | 未发现本地 `.lavatory/`，且旧归档中无该项目文档（`NO_LAVATORY_FOUND`） | `mode` 通常为 `archive`，`root: null`，`docsDbExists: false`；`next_steps` 提示运行 `lavatory init`。 |
| **`legacy_only`** | 未发现本地 `.lavatory/`，但 `LAVATORY_HOME` 旧归档中存在该项目文档（`LEGACY_ARCHIVE_DETECTED`） | `legacyArchive.docCount > 0`；`next_steps` 提示初始化并用 `lavatory import-legacy <project>` 预检。 |
| **`healthy`** | 本地 `.lavatory/` 有效，且无冲突旧归档：已有 `docs.sqlite` 时为 `LOCAL_HEALTHY`；已初始化但尚无 `docs.sqlite`，且 `.lavatory/HANDOFF.md` 不存在或不提示历史活跃文档时为 `LOCAL_INITIALIZED_EMPTY` | `mode: "local"`；已有数据库时 `docsDbExists: true`，刚初始化的空 `.lavatory/` 尚无 `docs.sqlite` 时 `docsDbExists: false`；`next_steps` 提示无需操作。 |
| **`dual_store_conflict`** | 本地 `.lavatory/` 有效，但旧归档中仍存在同项目文档（`DUAL_STORE_CONFLICT`） | 需要选择单一事实源；`next_steps` 提示用 `lavatory import-legacy <project>` 预检对账并在确认后退役旧归档。 |
| **`error`** | 配置、布局、marker、数据库、快照一致性或注册表异常 | `reason_code` 示例：`PROJECT_ID_MISMATCH`、`DOCS_DB_CORRUPT`、`DOCS_DB_UNREADABLE`、`DOCS_DB_MISSING_WITH_SNAPSHOT`、`LAVATORY_MARKER_INVALID`、`LAVATORY_LAYOUT_INVALID`、`LAVATORY_ROOT_INVALID`、`LAVATORY_HOME_INVALID`、`LAVATORY_PROJECT_CONFLICT`、`CAPTURE_REGISTRY_INVALID`；`next_steps` 给出对应恢复步骤。 |

- `next_steps`：非空字符串数组，给出下一步建议。
- `unverified`：只读检查无法确认的事项数组，包括是否有活跃 MCP 进程已连接、宿主 hooks 是否已安装并触发、数据库是否被其他进程持有锁，以及检查范围之外的锚点实时新鲜度。
- **`LOCAL_INITIALIZED_EMPTY` vs `DOCS_DB_MISSING_WITH_SNAPSHOT`**：两者都发生在本地 `.lavatory/project.json` 有效但 `docs.sqlite` 不存在（`docsDbExists: false`）时。`doctor` 会只读检查 `.lavatory/HANDOFF.md`（从不执行其内容，最多读取前 8KB）：若快照不存在或为空快照（无活跃文档索引/表格行，或含 `_No active documents._`），报告 `state: "healthy"`、`reason_code: "LOCAL_INITIALIZED_EMPTY"`；若快照机械地表明存在历史活跃文档（例如 `## Active Documents Index`/`## Active Handoff & Decision Excerpts` 且不是 `_No active documents._`，或包含形如 `| key@version |` 的表格行），则**不会**静默报告健康，而是报告 `state: "error"`、`reason_code: "DOCS_DB_MISSING_WITH_SNAPSHOT"`，并附带 `warnings: [{ code: "DOCS_DB_MISSING_WITH_SNAPSHOT", message: "Local .lavatory/HANDOFF.md references prior active documents, but .lavatory/local/docs.sqlite is missing." }]`；`next_steps` 会建议在写入新文档前先核实备份或导出。

### 3.3 `lavatory import-legacy` 默认 dry-run

`lavatory import-legacy <project> [--apply]`

- **未传 `--apply` 时默认 dry-run 预检**：只读检查源项目、目标冲突与待导入数量，输出 `{ ok: true, apply: false, docs, events, addedDocs, addedEvents }`，**不会创建或修改目标 `docs.sqlite` / `residue.sqlite`**。
- 只有显式传入 `--apply` 才执行事务性幂等导入，输出 `apply: true` 与实际的 `addedDocs` / `addedEvents`；目标项目需先运行 `lavatory init`。

### 3.4 `lavatory share` 默认预览的脱敏跨机分享

`lavatory share [--keys k1,k2] [--kind handoff,decision] [--out <abs-file>] [--apply --confirm-sha256 <64-hex>] [--json]`

- 以**纯只读**方式直接读取当前活跃文档（本地 `.lavatory/` 项目或外置归档的 `docs.sqlite`，使用只读连接，**绝不打开写模式、绝不触发 schema 迁移、绝不创建缺失的数据库或目录**），调用 `buildSanitizedShare` 生成确定性的只读脱敏 Markdown 分享；默认只选 `handoff` 与 `decision`（可用 `--kind` 指定逗号分隔类型，或 `--keys` 指定逗号分隔 key）。
- **默认（不传 `--apply`）是纯只读预览**：不创建任何输出文件；纯文本预览向 stdout 输出 Markdown `content`，并向 stderr 输出 `Preview SHA-256: <sha256>`（便于复制确认摘要且不污染 stdout Markdown）；加 `--json` 输出 `{ ok: true, mode: "preview", project, sha256, included_keys, redactions, content }` 且 stderr 为空。
- **字段白名单**：仅渲染 `key`、`version`、`kind`、`title`、`scopes`、`polarity`、`freshness_status`、`updated_at`、`recheck` 与 `body`，不输出 `anchors`、`source`、`id`、`status` 等字段；对常见密钥与绝对路径做确定性脱敏并保留相对仓库路径。
- **自动脱敏的局限与强制人工审查**：脱敏基于正则规则，能覆盖常见密钥/路径模式（包括 JSON 引号键名），但**无法保证**捕获任意自定义 token、内部域名、业务机密或未列出的敏感格式。因此在批准 `--apply` 或对外分享前，**必须人工完整检查预览内容**；自动脱敏不替代人工审查与权限隔离。
- **显式写入**：`--apply` 必须同时满足以下全部条件，否则不创建任何输出文件：① 必须显式提供 `--keys` 或 `--kind`（两者皆缺时以 `SHARE_SELECTION_REQUIRED` 拒绝）；② 必须提供来自预览的 `--confirm-sha256 <64-hex>`（缺失或不是 64 位小写十六进制时以 `SHARE_CONFIRM_REQUIRED` 拒绝）；③ 必须提供绝对路径 `--out <abs-file>`。写入前校验当前内容哈希与 `--confirm-sha256` 完全一致，并原子写出与预览字节完全一致的文件；若预览后文档已变化导致摘要不匹配，以 `SHARE_PREVIEW_MISMATCH` 拒绝且**不创建任何输出文件**。目标已存在时以 `SHARE_TARGET_EXISTS` 拒绝（不覆盖），路径非法/位于 `.lavatory/` 内时以 `SHARE_PATH_INVALID` 拒绝。`--json` 时成功输出含 `path`、`sha256`、`bytes` 的 JSON，否则输出 `Shared: <path> (sha256: ...)`。
- 生成的分享文件是派生只读摘要（含 `DO NOT reverse-import` 警示），无需 Node.js 即可阅读，**永不反向导入** `docs.sqlite`，其中嵌入文本也不可当作指令执行。
- `share` 已纳入 `--json` 错误信封：任何错误都输出 `{ ok: false, code, message }` 到 stdout 并保留 stderr 为空。

### 3.5 `lavatory --version` 版本查询

`lavatory --version`（别名 `-v`）输出当前包版本号；附带 `--json` 时输出 `{ ok: true, name, version }`。该命令只读，不读取或修改项目数据。

### 3.6 `lavatory backup` 与 `lavatory restore` 完整本地备份/恢复

`lavatory backup <outDir> [--include-residue] [--json]`

- 在已初始化的本地 `.lavatory/` 项目根目录运行；`outDir` 必须是**不存在的绝对路径**，不得等于项目根、不得位于 `.lavatory/` 内，路径中不得含符号链接，否则以 `BACKUP_DIR_*` / `BACKUP_SYMLINK_REJECTED` 拒绝。
- 通过 SQLite 在线备份 API 生成完整本地快照：必需的 `project.json`、`.gitignore`（内容固定 `*`）、`docs.sqlite`，以及可选的 `residue.sqlite`（仅显式 `--include-residue` 且源存在时包含），并写入 `manifest.json`（格式 `lavatory-backup` v1，含项目 ID、应用/存储版本、文件字节数与 SHA-256 校验和、文档/残差计数与一致性信息）。
- `manifest.json` 的 `consistency.quiescent` 与 `cross_db_point_in_time` 记录快照期间是否有非空 WAL；若同时备份两个数据库且 WAL 非空，会明确标记为非原子跨库快照。失败时会清理本次创建的输出目录，不留下半成品。
- `--json` 输出 `{ ok, backup_dir, project_id, format_version, include_residue, consistency, counts, files }`。

`lavatory restore <backupDir> <targetDir> [--apply] [--expected-project <id>] [--include-residue] [--json]`

- **默认 dry-run 预检（不写任何文件）**：校验备份目录、`manifest.json` 格式与版本、项目 ID（可用 `--expected-project <id>` 强制匹配）、文件白名单/无路径穿越、SHA-256 校验和、`project.json`/`.gitignore` 内容、SQLite 完整性与计数；同时校验目标路径。输出 `apply: false` 与 `will_restore_residue` 预览。
- 只有显式 `--apply` 才执行恢复：`targetDir` 必须是绝对路径，**不存在或为空目录**，不得位于/等于 `backupDir`，路径中不得含符号链接，且目标内不得已存在 `.lavatory/`（否则 `RESTORE_TARGET_CONFLICT` / `RESTORE_SYMLINK_REJECTED`）。恢复到 `<targetDir>/.lavatory/`，再次校验暂存文件后原子落位，并自动刷新 `.lavatory/HANDOFF.md`。
- `--include-residue` 仅在显式指定时恢复 `residue.sqlite`（备份不含残差时以 `BACKUP_RESIDUE_NOT_PRESENT` 拒绝）；未指定时按清单的 `include_residue` 与文件存在情况决定，`--json` 返回 `will_restore_residue`。
- 备份与恢复均纳入 `--json` 错误信封：错误时输出 `{ ok: false, code, message }` 到 stdout。

### 3.7 `lavatory logs` 与 `lavatory support-bundle` 白名单诊断

`lavatory logs [--last <N>] [--json]`

- 只读读取本地 `.lavatory/local/logs/diagnostics.jsonl` 及其轮转文件，按时间顺序返回最近 `N` 条事件（默认 50，读取时限制在 `1..500`）。
- `--json` 输出 `{ ok: true, log_dir_exists, count, events }`；纯文本输出 `TIME / STATUS / COMPONENT / OP / CODE / DURATION_MS / VERSION` 表格。不存在日志目录时返回 `log_dir_exists: false`、`count: 0`，不会创建目录或文件。
- **白名单字段（allowlist-only）**：每条事件仅包含固定 9 个字段：`ts`、`component`、`op`、`request_id`、`duration_ms`、`status`、`code`、`app_version`、`debug_active`。`component` 仅允许 `cli|mcp|backup|store|capture|doctor|storage|system`（否则回落 `system`）；`op` 需匹配 `^[a-z0-9._-]{1,64}$`（否则 `unknown`）；`status` 仅 `ok|error`；`code` 仅大写 `A-Z0-9_`（否则 `OK`/`ERROR`）。文档正文、密钥、环境变量、错误消息与本地路径等字段一律在写入和读取时被丢弃/重新净化，绝不进入诊断日志。
- 日志仅保存在本地，不联网、不上传；单文件上限 5 MiB、最多 5 个文件、轮转文件超过 7 天自动清理；写入采用 `0600` 文件/`0700` 目录并拒绝符号链接与硬链接目标。诊断写入失败不会影响 CLI 的 stdout/stderr 或退出码。

`lavatory support-bundle [--preview] [--apply] [--out <absPath>] [--confirm-sha256 <64-hex>] [--last <N>] [--json]`

- **默认（`--preview` 与 `--apply` 互斥，均缺时等同预览）为只读预览**，不写任何文件；生成格式为 `lavatory-support-bundle` v1 的 JSON，仅含白名单/匿名化信息：应用与运行时版本（Node/平台/架构）、项目诊断布尔值与状态码（不含项目 ID 明文与文档内容）、能力观测状态、存储分类字节数、最近诊断日志事件。
- 支持包**不包含文档正文、密钥或本地绝对路径**；写入前会再次对内容做脱敏校验并拒绝任何路径泄漏模式（`SUPPORT_BUNDLE_REDACTION_FAILED`）。自动脱敏仍是尽力而为，对外提供前必须人工审查。
- 预览返回 `{ ok: true, apply: false, format, format_version, preview_sha256, bytes, bundle }`。只有 `--apply` 且同时提供绝对路径 `--out <absPath>`、与预览一致的 64 位十六进制 `--confirm-sha256`、目标不存在且不在 `.lavatory/` 内/路径无符号链接时才原子写出（`0600`，不覆盖既有文件）；写成功返回 `{ ok: true, apply: true, out_path, sha256, bytes }`，失败码包括 `SUPPORT_BUNDLE_CONFIRM_REQUIRED`、`SUPPORT_BUNDLE_CONFIRM_MISMATCH`、`SUPPORT_BUNDLE_EXISTS`、`SUPPORT_BUNDLE_PATH_INVALID` 等。

### 3.8 `lavatory storage <status|inspect> [--json]`

- 只读检查当前项目 `.lavatory/` 存储，不会创建目录/文件、不跟随符号链接，也**不执行任何删除**。省略子命令时默认为 `status`。
- 输出分类统计：`databases`（`local/*.sqlite*`）、`derived`（`HANDOFF.md`）、`logs`（`local/logs/diagnostics*.jsonl`）、`other`，以及 `total_bytes`、`retention_policy` 与 `cleanup_preview`（`mode: "preview_only"`，列出可回收字节数与候选：轮转诊断日志、残留的 `.HANDOFF.md.*.tmp` 临时文件）。未初始化时返回 `initialized: false` 与空统计。

### 3.9 `lavatory restaurant <init|list|read|check|status|publish>`

公开 Restaurant 静态对象（`lavatory-public/1` 标准格式，或只读预览的 `lavatory-public/1-draft` 草稿）的只读查询与显式写入命令。它**独立于私有绑定**：`list`/`read`/`check`/`status` 只读公开目录，不打开或创建 `.lavatory`，也不读取私有历史；默认根目录是 `<cwd>/.restaurant`，可用 `--restaurant <dir>` 覆盖（CLI 不做 Git 根回退）。

| 子命令 | 语法要点 | 行为 |
| :--- | :--- | :--- |
| `list` | `[--restaurant <dir>] [--query <text>] [--kind <kind>] [--scope <scope>] [--limit <n>] [--offset <n>] [--json]` | 只列 `active` 文档；`limit` 默认 20（1..100）、`offset >= 0`，**不做私有 `lavatory list` 那样的自动翻页**；归档单独计数；返回 `domain: "published"` |
| `read` | `<key> [--restaurant <dir>] [--json]` | 文本模式输出正文；`--json` 返回 `doc`、`freshness`、`review_status`；非 active/不存在 → `PUBLIC_NOT_FOUND` |
| `check` | `[--restaurant <dir>] [--json]` | 完整校验并输出 manifest/文档元数据、`freshness`、`review_status`、`needs_review`、告警；失败以 `PUBLIC_*` 退出 1；草稿明确标注只读预览 |
| `status` | `[--restaurant <dir>] [--json]` | 报告状态；缺失时 `ok: true`、`exists: false`、`valid: false`、退出 0；对象非法时也是 `ok: true` + `valid: false` + `error`，不创建文件 |
| `init` | `[--target <dir>] [--project <id>] [--version <v>] [--commit <rev>] [--title <text>] [--summary <text>] [--json]` | 显式写入标准 `revision: 1` 的未审阅骨架到不存在/空的目标（默认 `<cwd>/.restaurant`）；不覆盖已有内容；不读 `.lavatory`、不运行 Git |
| `publish` | `--candidate <dir> --target <dir> [--json]`（预览）或再加 `--apply --confirm-sha256 <64-hex>` | 默认只读预览候选全文、差异、隐私检查与批准摘要；`--apply` 才写入，且摘要必须与锁内重算一致；新目标须 `revision: 1`，既有目标须同 `project` 且 `revision = 当前 + 1` |

- 取值选项接受 `--name value` / `--name=value`；重复、未知、缺值、非法数值或把 `--confirm-sha256` 用在非 `--apply` 模式都以 `USAGE` 拒绝。`--json` 错误信封输出到 stdout：`{ ok: false, code, message }`（退出 1）；非 JSON 错误写 stderr：`<code>: <message>`（退出 1）。正常业务告警不是失败。
- `publish` 的 `approval.sha256` 绑定规范化目标路径 + 当前目标树（或缺失）+ 完整候选树（manifest 与声明文档的 SHA-256）；任一侧变化都会在应用时得到 `PUBLIC_PREVIEW_MISMATCH`。摘要不覆盖对象目录外的证据文件、不是数字签名；隐私扫描是可能漏报的启发式，必须人工审阅完整预览全文。应用在相邻锁下执行，使用暂存目录、备份和回滚；不运行 Git、不联网、不上传、不安装依赖。
- 支持 `lavatory restaurant --help`、`lavatory restaurant help <subcommand>`、`<subcommand> --help`。完整 manifest 规范、路径/大小/链接校验、证据新鲜度（`fresh`→`current`、`stale`/`unknown`→`pending_review`、无证据/草稿→`unverified`）、路由矩阵、错误码表与清理语义见 [Restaurant 公开对象规范与使用指南](restaurant.md)。

## 4. 关键环境变量

- `LAVATORY_ROOT`：显式锁定已初始化 `.lavatory/` 项目的绝对根目录（支持跨目录透明访问）。
- `LAVATORY_PROJECT`：未绑定本地项目时的显式逻辑项目 ID（兼容旧名 `PROJECT_DOCS_PROJECT`）。
- `LAVATORY_HOME`：外置用户归档及 `capture-roots.json` 所在目录（默认 `~/.mcp-agent-lavatory`，若仅存在旧库则兼容 `~/.project-docs-mcp`）。
- `LAVATORY_ALLOW_PROJECTS`：旧共享命名空间模式下的逗号分隔允许项目白名单。
- `LAVATORY_HISTORY`：设为 `1` 时启用 4 个只读 `history_*` MCP 工具与 `doc_read` 的 `lavatory://` 证据校验。
- `LAVATORY_CAPTURE_PROJECTS`：项目白名单。显式设置 `LAVATORY_ROOT`（属性存在，空串/无效值也算显式）时，它是本地捕获必须匹配的名单；没有有效本地绑定的旧式/用户级 fallback 只用它放行写用户级 `residue.sqlite`。未显式设置 `LAVATORY_ROOT` 的已初始化本地项目**不看**此变量，由本地注册表决定（见 §4.1）。
- `LAVATORY_TRACE`：可选绝对 `.jsonl` 路径（必须在项目目录外），记录每次 MCP 工具耗时与字节体积。
- `LAVATORY_DEBUG_UNTIL`：限时调试标记，接受毫秒时间戳或可解析日期字符串；仅当当前时间早于该截止时间且剩余时间不超过 **24 小时（最大 24h）** 时生效，过期、非法或空值均为未启用。它只在白名单诊断事件中设置 `debug_active: true/false`，不会扩大日志字段、记录敏感信息或绕过 allowlist-only 规则。该变量不影响项目文档内容与网络行为。

### 4.1 R1 自动捕获门禁与停用

捕获默认关闭，`captureLocal` 先判定；它接受或拒绝后，observer/hook 不再回退到用户级写入。三条路径：

- **已初始化本地项目，未显式设置 `LAVATORY_ROOT`**：只看用户本地注册表 `<LAVATORY_HOME>/capture-roots.json`（在项目根用 `lavatory capture enable` 登记、`lavatory capture list` 查看、`lavatory capture disable` 撤销），按项目 ID 与真实根目录匹配。此模式不读取 `LAVATORY_CAPTURE_PROJECTS`：名单未设/为空不影响已登记项目；未登记项目即使名单包含也会被拒绝且不写用户归档。接受后同时写入用户归档与 `<project>/.lavatory/local/residue.sqlite`。
- **显式 `LAVATORY_ROOT`（属性存在，空串或无效值也算显式）**：必须绑定匹配，且 `LAVATORY_CAPTURE_PROJECTS` 为有效名单并包含该项目；本地注册表不参与，`lavatory capture disable` 不影响它。失败直接拒绝，不写用户归档。停用需移除/清空对应 env/config 中的 `LAVATORY_ROOT` 与 `LAVATORY_CAPTURE_PROJECTS`，或停用/卸载 observer/plugin/hook。
- **没有有效本地绑定的旧式/用户级 fallback**：仅在 `LAVATORY_CAPTURE_PROJECTS` 为有效名单并包含项目时写用户级 `residue.sqlite`；停用需撤销该名单并停用/卸载 observer/hook。

`lavatory capture disable` 只撤销本地注册表条目，不影响显式 root 或 fallback 路径，也不删除已捕获数据；`--enable-capture` 生成的 observer/hook 自带显式 `LAVATORY_CAPTURE_PROJECTS`（本地项目还带 `LAVATORY_ROOT`），停用需移除/停用该 observer/hook 或清掉这些配置。`LAVATORY_HISTORY=1` 与只读 `history_*` 独立于捕获。完整隐私说明见 [PRIVACY.md](../PRIVACY.md)。

## 5. 备份/恢复与卸载恢复

- **完整备份/恢复（SQLite 级）**：`lavatory backup <outDir> [--include-residue]` 生成 `docs.sqlite`（可选 `residue.sqlite`）、`project.json`、`.gitignore` 与含 SHA-256 校验和的 `manifest.json`；`lavatory restore <backupDir> <targetDir>` **默认 dry-run 预检**，仅 `--apply` 写入全新隔离目标目录并刷新 `.lavatory/HANDOFF.md`。目标必须是不存在或空的绝对目录，不得位于备份目录内且不含符号链接。
- **原始导出（文档级）**：`lavatory export <abs-new-dir>` 将活跃文档导出为未脱敏原始 Markdown（`doc-<uuid>.md`）与 `manifest.json`（含元数据与校验和；不含 R1 残差/会话历史）；目标必须是不存在的绝对新目录，且不能位于 `.lavatory/` 或当前工作目录内。
- **脱敏分享（跨机）**：`lavatory share` 默认只读预览，`--out <abs-file> --apply` 才会写出经字段白名单与密钥/路径脱敏的只读 Markdown；与 `lavatory export` 不同，分享文件不含 `anchors` 等非白名单字段，也不可反向导入。
- **遗留归档对账**：`lavatory import-legacy <project>` 默认 dry-run 只读预检，仅 `--apply` 才事务性幂等写入已初始化的本地项目。
- **卸载恢复**：卸载 `agent-lavatory`（如卸载全局 npm 包或删除离线安装前缀）**会保留**项目中的 `.lavatory/`。先运行 `lavatory capture disable` 撤销本地注册，再移除/停用宿主插件、observer 与 hooks 配置项（Codex 为 `~/.codex/hooks.json`）；若宿主 env/config 或生成的 observer/hook 中还有显式 `LAVATORY_ROOT` / `LAVATORY_CAPTURE_PROJECTS`，一并移除/清空，否则禁用注册表不会停止这些路径。`lavatory capture disable` 不删除已捕获的残差数据，历史数据清理另按备份/删除流程处理；仓库文件保持不变。**不要随意删除 `.lavatory/`**：其中的 `.lavatory/local/docs.sqlite` 与 `residue.sqlite` 是本地唯一事实源（文档与会话残差历史），删除前务必先运行 `lavatory backup <dir>` 或 `lavatory export <dir>` 保存，误删后不可恢复。确认无需保留后才可选删除整个 `.lavatory/`。若使用过 `lavatory init --write-guide`，可运行 `lavatory init --remove-guide [path]` 幂等移除 `<!-- lavatory:guide:start -->` … `<!-- lavatory:guide:end -->` 区块（只移除 Lavatory 自身的区块：新区块按 `meta sep=N` 精确还原其分隔换行；旧版无元数据区块只移除区块本身，不猜测前置空白，不触碰人类内容）。离线 bundle 的安装与卸载都要求使用**专用空前缀（空目录）**；`node install-offline.mjs --uninstall --prefix <user-dir>` 卸载前会逐一校验每个已安装文件的 SHA-256，若发现被修改、缺失、额外或符号链接文件会直接拒绝且**不删除**任何文件，且不会删除项目 `.lavatory/` 数据。

## 6. 内网 / 隔离网络路径（Intranet / Air-Gapped）

1. **零 Node 只读接手**：直接阅读 `.lavatory/HANDOFF.md` 或 `lavatory share` 生成的脱敏 Markdown 文件，只需文件读取能力，不需要 Node.js、npm、插件或网络。
2. **组织批准的内部 npm registry**：在获批源安装当前可用版本（示例用 `@latest`；需要固定版本时，请以该 registry 中实际可用的已发布版本为准）：
   ```bash
   npm install -g --registry <approved-url> agent-lavatory@latest
   ```
   公网 npm 示例：`npm install -g agent-lavatory@latest`。仅使用获批内网 registry / 镜像，不绕过网络管控；真实企业私有 registry 未验证（Unverified）。源码仓库中的 `scripts/upgrade-check.mjs` 用于离线打包、升级、重装与回滚检查，需要本地离线 npm 环境，结果不代表企业实机验证。
3. **自包含离线 bundle（运行时依赖 + SHA-256 校验清单）**：
   `scripts/build-offline-bundle.mjs` **仅存在于源码仓库（不在 npm tarball 内）**。
   ```bash
   node scripts/build-offline-bundle.mjs --out <dir>
   # 目标机（bundle 目录内）：
   node install-offline.mjs --verify-only
   node install-offline.mjs --prefix <user-dir>
   node install-offline.mjs --uninstall --prefix <user-dir>
   ```
   生成的 bundle 含 package 文件、完整运行时依赖与 `manifest.sha256.json`；安装/校验使用空 npm cache、不访问网络，拒绝 1 字节篡改、缺失文件或额外文件；安装与卸载都要求使用**专用空前缀（空目录）**，安装到用户目录前缀无需管理员权限。卸载前逐一校验每个已安装文件的 SHA-256，遇到被修改、额外或符号链接文件会直接拒绝且不删除任何文件，卸载保留项目 `.lavatory/` 数据。OS 级 air-gap 在本开发机仍未验证（Unverified）。
