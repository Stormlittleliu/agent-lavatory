# mcp-agent-lavatory

本地项目伴生文档 MCP 服务：按项目保存、更新、检索和归档 Markdown 文档。基于 Node.js `>= 24`（内置 `node:sqlite`，**零原生编译依赖、零外部 API Key**）与 ESM，使用 `@modelcontextprotocol/sdk@1.32.2` 与 `zod@4`。

> 定位：记录项目过程中的任务或会话文档，不替代正式交付文档与现行决策。

当前版本为 **0.5.0**（支持通过 npm `npx -y mcp-agent-lavatory` / `npm install -g mcp-agent-lavatory` 或 GitHub 源码本地安装使用）：保留默认 5 个文档工具（`doc_save`、`doc_read`、`doc_list`、`doc_patch`、`doc_archive`）、可选 R1 自动残差捕获（`LAVATORY_CAPTURE_PROJECTS` 白名单与 `publicPayload` 净化）、可选 R2 只读历史工具与 `lavatory://` 活证据校验，以及原生 Antigravity / Codex / DSH 宿主适配；新增面向公开发布分发的 **MCP `roots/list` 自动工作区识别**、**3 个内置 MCP 工作流 Prompts**（`lavatory_catchup`、`lavatory_handoff`、`lavatory_r3_curate`）与统一初始化入口 **`lavatory init`**；`docs.sqlite` 与 `residue.sqlite` 结构与 0.4.x 保持不变。

## 设计原则：分段启用、非侵入与优雅降级

本项目采用**分段渐进启用**架构：在支持自动捕获的宿主中**推荐开启完整 R1+R2 模式**以机械留存跨会话认知轨迹，同时在广泛分发或受限环境中保证**零侵入纯 MCP 优雅降级**：

| 阶段 | 启用方式 | 能力范围 | 侵入性与降级表现 |
| :--- | :--- | :--- | :--- |
| **基础层（默认开启 / 纯 MCP 降级）** | 仅配置纯 MCP 服务（`npx -y mcp-agent-lavatory`、`launcher.mjs` 或 `server.mjs`） | 5 个文档工具（`doc_save`、`doc_read`、`doc_list`、`doc_patch`、`doc_archive`）+ MCP `roots/list` 自动工作区识别 + 3 个内置 MCP 工作流 Prompts + 本地 `docs.sqlite` | **零侵入**。无需 Hook、无需观测插件、无需任何模型 Key，在任意支持 Stdio MCP 的宿主中均可独立完整运行 |
| **R1 自动残差捕获（推荐开启，显式可选）** | 显式安装宿主适配器并设置 `LAVATORY_CAPTURE_PROJECTS` | 将白名单项目的会话事件机械、脱敏、只追加写入独立 `residue.sqlite` | **支持宿主推荐开启、默认关闭**。在 Antigravity / Codex / DSH 上推荐启用，以便跨会话认知工作被机械留存；不接受自动捕获时无需开启，不影响基础层，Agent 自然退回在当前会话中手动记录过程、决策与交接 |
| **R2 只读历史与证据校验（推荐搭配 R1，显式可选）** | 设置 `LAVATORY_HISTORY=1` | 4 个只读 `history_*` 工具、`lavatory-history` CLI 与 `doc_read` 的 `lavatory://` 活证据校验 | **显式可选、默认关闭**。搭配 R1 使用可按 `lavatory://` 链接追溯并校验历史证据；未开启时不暴露历史工具，不读写 `residue.sqlite` |
| **R3 语义维护与上下文编排（宿主会话 / Subagent 驱动）** | 由宿主 Agent 安排主会话或 Subagent（可调用内置 `lavatory_r3_curate` Prompt） | 基于文档与残差做跨会话整编、冲突/过期识别与按任务编排上下文 | **由宿主会话模型驱动**。不内置独立外部模型进程，也不要求额外 API Key；由宿主 Agent 在当前会话或派出的 Subagent 中按需完成 |

- **推荐完整模式（支持宿主优先）**：在 Antigravity、Codex、DSH 等支持生命周期 Hook / 观测器的宿主中，**推荐显式开启 R1 自动残差捕获（`LAVATORY_CAPTURE_PROJECTS`）+ R2 只读历史与证据校验（`LAVATORY_HISTORY=1`）**，让跨会话的探索、试错与执行轨迹被机械保留，并通过 `lavatory://` 链接在文档中形成可验证证据。
- **纯 MCP 优雅降级（面向公开发布与受限环境）**：在广泛分发或不允许安装 Hook / 旁路观测器的受限环境中，所有侵入式能力默认保持关闭，插件自然退化为**零侵入纯 MCP 服务**（5 个 `doc_*` 工具 + MCP `roots/list` 自动工作区识别 + 3 个内置 MCP 工作流 Prompts）；宿主 Agent 在当前会话或 Subagent 中手动完成交接、决策记录与 R3 整编，不依赖任何宿主专有扩展。
- **R3 现阶段由宿主会话模型自行调度**：高层语义整理与按任务组织上下文（R3）当前由宿主 Agent 自行安排主会话或 Subagent，交由会话模型本身处理，避免引入额外的 API Key、外部模型凭证或常驻后台推理进程。

## 安装

运行环境要求 **Node.js `>= 24`**（直接使用内置 `node:sqlite`，**无需原生模块编译，也无需任何 API Key 或 token**）。运行期不调用模型，也不访问网络（仅安装或通过 `npx` 拉取包时需访问 npm 包源）。

- **零安装快速运行（推荐用于通用 MCP 宿主配置）**：

```bash
npx -y mcp-agent-lavatory
```

- **全局安装（同时提供 `mcp-agent-lavatory`、`lavatory`、`lavatory-history`、`lavatory-residue` 命令）**：

```bash
npm install -g mcp-agent-lavatory
```

- **从 GitHub 仓库源码本地开发安装**（在仓库根目录执行）：

```bash
npm ci
```

## 安装、升级与回滚

- 建议使用仓库外绝对路径的独立 `LAVATORY_HOME`（未设置时使用默认目录），并限制数据目录访问权限。
- 升级前先停止宿主中连接本服务的进程及全部 CLI，完整备份数据目录（`docs.sqlite`、`residue.sqlite` 及存在的 `-wal`/`-shm` 等附属文件）与配置。
- 0.5.0 不改变 `docs.sqlite`、`residue.sqlite` 结构。需要回滚时，停止进程，恢复旧版本代码或指定版本包并完整还原备份目录后再启动；不要在进程运行时直接覆盖数据库文件。

## 配置

### 环境变量

- `LAVATORY_PROJECT`：稳定的项目名，匹配 `^[a-z0-9][a-z0-9._-]{0,79}$`。使用 `server.mjs` 直接启动时必填；使用 `launcher.mjs` 时可选，未设置或为空时由启动器按共享命名空间规则生成（且支持在未显式指定时通过 MCP `roots/list` 自动识别工作区）。已设置且非空时原样使用，并**始终优先于 MCP `roots/list` 与自动 `cwd` 解析**（启动器、服务端、Codex hook、DSH observer 与 Antigravity hook 均如此）。显式配置只能用于单项目进程或专用 profile，不能作为多项目全局环境变量设置；改名等同于切换到另一个逻辑项目。
- `LAVATORY_HOME`（可选）：绝对路径的外置数据目录；未设置时默认使用 `os.homedir()/.mcp-agent-lavatory`。为兼容已有数据，如果新目录下没有 `docs.sqlite` 而旧目录 `os.homedir()/.project-docs-mcp/docs.sqlite` 存在，则沿用旧目录。启动器不设置也不修改该变量。
- `LAVATORY_ALLOW_PROJECTS`（可选）：逗号分隔的额外允许项目 ID 列表，均须匹配 `^[a-z0-9][a-z0-9._-]{0,79}$`。启动项目始终在允许列表首位；每个工具可用可选 `project` 参数显式选择允许列表内的项目，超出列表返回 `PROJECT_DENIED`。不存在全局项目切换。history 工具复用同一选择白名单。
- `LAVATORY_HISTORY`（可选）：设为 `1` 时在 MCP 服务中启用只读 `history_list`、`history_timeline`、`history_action`、`history_search` 及 `doc_read` 的 `lavatory://` 引用校验；默认关闭。
- `LAVATORY_CAPTURE_PROJECTS`（可选，捕获开关）：仅在宿主进程中生效，逗号分隔的合法项目 ID 列表（任一项非法则整体拒绝捕获）；各捕获适配器（Codex hook、DSH observer、Antigravity hook）都按逻辑项目 ID 门禁，只有列表内项目会被自动捕获，默认关闭（未设置或为空不捕获）。
- `LAVATORY_TRACE`（可选诊断，非稳定对外契约）：绝对 `.jsonl` 路径，且必须位于当前工作目录之外；非法值会被忽略并在 stderr 警告。启用后为每次 MCP 工具调用（同时覆盖 `doc_*` 与 `history_*`）追加最小调用记录，写入失败不影响 MCP 输出。

旧的 `PROJECT_DOCS_PROJECT`、`PROJECT_DOCS_HOME`、`PROJECT_DOCS_ALLOW_PROJECTS`、`PROJECT_DOCS_TRACE` 仍作为兼容别名接受，新的 `LAVATORY_*` 变量优先。测试还支持 `LAVATORY_TEST_ROOT`/`LAVATORY_TEST_BIN`（旧的 `PROJECT_DOCS_TEST_*` 同样兼容）。

数据在本地以**明文**保存，没有加密或访问密钥；请自行保护数据目录与备份。

### 便携启动器、共享命名空间与 MCP `roots/list` 自动工作区识别

发布包的 `mcp-agent-lavatory` 命令（也是 `npx -y mcp-agent-lavatory` 的默认入口）指向 `launcher.mjs`。启动时它：

- 若 `LAVATORY_PROJECT` 已设置且非空，原样使用（显式覆盖始终优先；旧 `PROJECT_DOCS_PROJECT` 作为兼容别名）；
- 否则将 `process.cwd()` 经 `fs.realpathSync.native` 解析，向上查找最近的 `.git` 文件或目录作为项目根；没有 `.git` 时使用解析后的 cwd。Windows 上将项目根路径转为小写（其他平台保留大小写），计算其 UTF-8 文本的 SHA-256 并取前 32 位十六进制，得到 `codex-<32位十六进制>` 形式的项目名；
- 不设置也不修改 `LAVATORY_HOME`，未显式设置时由服务端使用默认数据目录 `os.homedir()/.mcp-agent-lavatory`（并按上述规则兼容旧数据目录）。

**MCP `roots/list` 自动工作区识别（0.5.0）**：在许多通用纯 MCP 宿主（如桌面客户端或 IDE）中，启动 MCP 进程的 `cwd` 可能固定为用户主目录而非当前打开的工作区。为此，当通过 `launcher.mjs` 启动且**未显式设置 `LAVATORY_PROJECT`** 时，如果 MCP 客户端在初始化握手阶段声明了 `roots` 能力，`server.mjs` 会主动调用 `roots/list`（并持续监听 `notifications/roots/list_changed`）：

- 将客户端返回的第一个合法 `file://` 根目录按上述共享命名空间算法映射为当前活动的 `codex-<32位十六进制>` 逻辑项目；
- 将列表中全部合法 `file://` 根目录映射出的项目 ID 一并加入当前会话的允许访问白名单（与显式 `LAVATORY_ALLOW_PROJECTS` 合并），支持多根目录工作区通过 `project` 参数跨项目读写；
- **显式 `LAVATORY_PROJECT` 始终胜出**：一旦通过环境变量显式指定了非空 `LAVATORY_PROJECT`（或兼容别名 `PROJECT_DOCS_PROJECT`），`roots/list` 绝不会覆盖默认项目；
- **无缝回退**：对于未声明 `roots` 能力、未返回合法 `file://` 根目录或请求失败的客户端，服务端自动回退到启动器基于 `cwd` 计算出的命名空间，不中断启动。

该命名空间规则与 Codex 侧启动器一致，即“共享命名空间”：Codex、DSH、Antigravity 以及支持 `roots/list` 或以项目根为 cwd 启动服务的通用 MCP 宿主，在使用默认数据目录时，会读写同一逻辑项目下的现有文档。项目根路径被移动或重命名会产生不同的命名空间；需要跨路径保持稳定时，请显式设置 `LAVATORY_PROJECT`。`codex-` 前缀是为兼容 Codex 共享命名空间而保留的协议标识，不属于旧产品命名。启动器不向 stdout/stderr 输出额外内容。

### 统一分发初始化命令（`lavatory init`）

0.5.0 在 `lavatory` CLI 中提供统一的宿主初始化入口 `lavatory init`，覆盖纯 MCP 通用配置与三大原生宿主适配器（全局安装后直接执行 `lavatory init ...`，仓库本地可用 `node cli.mjs init ...`）：

```bash
# 1. 通用纯 MCP 宿主：输出标准 mcpServers JSON 配置片段
lavatory init generic [--npx] [--enable-history] [--project <id>] [--allow-projects <id1,id2>] [--data-dir <abs-dir>]

# 2. Antigravity：生成单项目外置插件目录（封装 build-antigravity.mjs）
lavatory init antigravity <abs-project-dir> <abs-new-out-dir> [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <abs-dir>] [--plugin-name <name>]

# 3. DSH：生成单项目外置 profile bundle（封装 build-dsh.mjs）
lavatory init dsh <abs-project-dir> <abs-new-out-dir>

# 4. Codex：生成已填充本机路径的 hooks 参考配置
lavatory init codex [--node <path>] [--repo <path>]
```

- `generic`：默认输出使用当前 Node 24 与本地 `launcher.mjs` 绝对路径的配置；传入 `--npx` 时输出基于 `npx -y mcp-agent-lavatory` 的零安装通用片段，适合直接粘贴到各类纯 MCP 宿主配置文件中。
- `antigravity` / `dsh`：分别对应下文的 `build-antigravity.mjs` 与 `build-dsh.mjs` 单项目生成器，产物均输出到仓库外的全新目录。
- `codex`：按传入或探测到的 `--node` 与 `--repo` 路径渲染 Codex hooks 配置，安装时仍需保留现有 `notify` 并在 `/hooks` 审查界面重新信任。

### CLI、DSH bundle 与历史 CLI

`cli.mjs` 提供与 MCP 服务相同的项目命名空间与数据目录（可用 `LAVATORY_PROJECT`、`LAVATORY_HOME` 覆盖）：

```bash
node cli.mjs list
node cli.mjs read <key>
node cli.mjs export <绝对且尚不存在的外置目录>
```

安装包同时提供 `lavatory` 命令。`list` 输出所有 active 文档的元数据 JSON（不含正文）；`read` 将当前正文原样写到 stdout；`export` 只导出 active 文档为 `doc-<uuid>.md`，并写入含项目、文件映射、元数据与正文 SHA-256 的 `manifest.json`，拒绝已存在目录及位于当前工作目录内（含软链接逃逸）的目标。

另提供只读 `lavatory-history`（基于当前项目，命名空间与数据目录同 `cli.mjs`，禁止传入 `--project`）：

```bash
lavatory-history list [--host codex|dsh|antigravity] [--offset <N>] [--limit <N>]
lavatory-history timeline <host> <session_id> [--offset <N>] [--limit <N>]
lavatory-history action <host> <session_id> <seq> [--offset <N>] [--limit <N>]
lavatory-history search <host> <session_id> <query> [--offset <N>] [--limit <N>]
```

它只读取 `residue.sqlite`，不写任何数据库；`--host` 与 `<host>` 支持 `codex`、`dsh`、`antigravity`，所有子命令均支持 `--offset <N>`（默认 0）与 `--limit <N>`（1..100，默认 20）。其中 `lavatory-history search <host> <session_id> <query>` 是**单会话**检索，返回 `{ ok, project, items, next_offset, health, truncated }`，每条命中项附带 `match: { text, ref }`（不同于 MCP `history_search` 的跨会话检索）。与底层查询契约一致，响应中 `truncated: true` 表示触发了 32 KiB 响应体积上限裁剪；常规分页仍有下一页时仅返回非空 `next_offset` 且 `truncated: false`。

DSH 集成使用显式单项目生成器：`dsh/` 是模板，其中 `cordis.patch.yml` 故意为不可直接安装的 `[]`。在包根目录执行：

```bash
node build-dsh.mjs '<绝对且存在的项目目录>' '<绝对且全新的外置输出目录>'
```

生成目录内是可直接安装到该项目专用 DSH profile 的 bundle；它固定使用生成时的 Node 可执行文件、当前包的 `launcher.mjs`、目标项目 `cwd` 与 `LAVATORY_PROJECT`，不写死共享数据目录。不要把源 `dsh/` 目录直接安装到 profile。

### 自动残差捕获（R1）

R1 自动持久化由独立于 `docs.sqlite` 的 `residue.sqlite` 提供，位置在当前数据目录（`LAVATORY_HOME`、兼容的 `PROJECT_DOCS_HOME`，或默认/回退目录）。

- **默认关闭且按逻辑 ID 门禁**：宿主进程还必须设置 `LAVATORY_CAPTURE_PROJECTS`（合法项目 ID 的逗号分隔列表，任一项非法则整体拒绝捕获）；仅列表内项目被捕获。Codex hook、DSH observer 与 Antigravity hook 三个适配器都会先解析逻辑项目 ID：非空 `LAVATORY_PROJECT`（兼容 `PROJECT_DOCS_PROJECT`）优先于自动 `cwd`（否则由宿主 hook/会话提供的 `cwd` 按共享命名空间规则解析），再以该逻辑 ID 对白名单做门禁；未解析出项目、ID 不在列表或列表非法时不写入且不打开数据库。
- **显式配置仅限单项目**：显式非空 `LAVATORY_PROJECT` 会覆盖自动 `cwd`。在 Codex 用户级全局 hooks 配置、DSH 全局 profile 或 Antigravity 全局插件配置中设置该变量，会让该环境中所有项目的事件都被归到同一个逻辑项目；因此显式配置必须限定在单项目进程或专用 profile，不能在多项目全局设置。多项目宿主应保持未设置，由各事件/会话的 `cwd` 解析逻辑 ID，并用 `LAVATORY_CAPTURE_PROJECTS` 列出允许的逻辑 ID。
- **机械记录与 `publicPayload` 净化**：按项目隔离、以 `(host, session_id, seq)` 只追加。所有事件在写入与投影读取时均经 `publicPayload` 公开字段白名单净化，仅记录 user/assistant 公开文本、工具调用/结果与白名单生命周期元数据；排除注入内容、系统/开发者角色与私有推理字段，对敏感键名与密钥模式做深度脱敏，未知事件类型的 payload 不保留。正则脱敏**不保证覆盖业务隐私**；超大 payload 截断并保留原大小/摘要。
- **边界**：不调用模型、不联网、不摘要、不打重要性分、不做语义去重或合并，也不改写 `docs.sqlite`。事件信封契约在 `residue-schema.mjs`，公开字段净化在 `history-public.mjs`，存储与只读查询在 `residue.mjs`。

旧的原始本地管理命令仍然保留，仅面向受控运维/迁移使用，不属于 MCP/history 只读安全契约：

```bash
lavatory-residue list [--project <id>] [--host <codex|dsh|antigravity>]
lavatory-residue read <host> <session_id> [--from-seq N] [--limit N] [--project <id>]
lavatory-residue export <host> <session_id> <绝对且尚不存在的外置文件> [--project <id>]
```

**旧库原始管理 CLI 风险**：`lavatory-residue` 会直接以可写方式打开当前数据目录的 `residue.sqlite`（可能创建数据库文件并启用 WAL）；`list`/`read`/`export` 不受 `LAVATORY_PROJECT`、`LAVATORY_CAPTURE_PROJECTS` 或 `LAVATORY_ALLOW_PROJECTS` 的逻辑项目限制，可列出、读取或导出同一数据目录内所有项目的会话，`--project` 只是过滤条件而不是授权检查。旧库内容可能包含敏感文本，`export` 会写出原始事件 JSONL；仅在停止写入、完成备份的受控运维环境中使用，不要把该命令暴露给宿主或模型，并严格限制数据目录、导出路径与访问权限。

- **Codex**：`codex-residue-hook.mjs` 是用户级 command hook 的静默入口，读取 hook 的 stdin JSON；高频事件使用异步 hook，`Stop`/`SubagentStop` 输出中性 `{}`，失败隔离且不改变宿主任务。`codex-hooks.example.json` 给出覆盖会话、用户输入、工具调用/结果、回合、压缩、子代理的示例配置；示例 `commandWindows` 使用 PowerShell `&` 调用，安装时把 `<NODE_EXE>` 与 `<REPO_ROOT>` 换成绝对路径，并保留现有 `notify` 不动。修改 hooks 配置后必须在 `/hooks` 审查界面重新信任，不能绕过；未信任前不会生效。
- **DSH**：`dsh-residue-observer/` 是只订阅 `session/event` 的旁路 observer 插件（不挂 `pre-step`/`turn-stopping` 等决策链，不改变会话），详见 `dsh-residue-observer/README.md`；它以仓库目录 link 方式安装到专用 profile，不由 `build-dsh.mjs` 自动安装。DSH `session/event` 收不到构造期 seed 标记，早于启用/安装或缺失的事件会形成缺口，不能自动猜测或回填。
- **Antigravity**：`antigravity-residue-hook.mjs` 处理 Antigravity 的 6 个生命周期事件，可通过 `build-antigravity.mjs --enable-capture` 生成 `hooks.json` 与 `hooks/capture.mjs` 包装器，详见下文“Antigravity 集成”一节。
- 三条自动捕获接线都是显式可选安装；不安装或未设置 `LAVATORY_CAPTURE_PROJECTS` 时不会捕获，原有手动 `doc_*` 工具行为不变。

### 只读历史工具（R2，需 `LAVATORY_HISTORY=1`）

启用后增加四个只读工具，均复用启动项目与 `LAVATORY_ALLOW_PROJECTS` 白名单及可选 `project` 参数；不写 `docs.sqlite` 或 `residue.sqlite`。`host` 枚举支持 `codex`、`dsh`、`antigravity`。历史是保留记录，不是现行决策，缺口与 `unknown` 不得当作事实。

通用分页与体积限制：`offset` 默认 0；`limit` 范围 1..100（默认 20）；单次返回 JSON 上限 32 KiB。

- `history_list({ host?, offset?, limit?, project? })`：列出所选项目的会话摘要；`host` 可选 `codex`、`dsh` 或 `antigravity`。返回 `{ ok, project, items, next_offset, truncated }`（不含时间戳与 `health`），每项为 `{ project, host, session_id, parent_session_id, event_count, first_seq, last_seq }`。`truncated: true` 表示响应触发 32 KiB 体积上限裁剪；常规分页仅通过非空 `next_offset` 指示下一页（`truncated: false`）。
- `history_timeline({ host, session_id, offset?, limit?, project? })`：`host`、`session_id` 必填；返回 `{ ok, project, items, next_offset, health, truncated }`。`items` 为按 `seq` 升序排列的统一数组，包含两类条目：
  - 消息条目：`{ kind: 'message', turn, role, text, ref }`（`role` 为 `user` 或 `assistant`）；
  - 紧凑动作条目：`{ kind: 'action', ref, turn, name, status, call_id }`（不含完整参数与结果文本，需看详情时按 `ref.seq` 调用 `history_action`）。
- `history_action({ host, session_id, seq, offset?, limit?, project? })`：`host`、`session_id`、`seq` 必填（支持可选 `offset`、`limit`）；`seq` 匹配动作本身的 `ref.seq` 或其任一结果的 `ref.seq`。返回 `{ ok, project, items, next_offset, health, truncated }`，其中 `items` 为匹配的完整动作数组，每项为 `{ turn, call_id, name, arguments, status, ref, results }`（每条 result 为 `{ text, ref }`）。
- `history_search({ query, host?, session_id?, since?, until?, kind?, offset?, limit?, project? })`：跨会话字面子串检索（非语义检索）。`query` 必填（1..256 字符，不得包含 NUL 或未配对的 UTF-16 代理项）；`host`、`session_id` 可选过滤，但提供 `session_id` 时必须同时提供 `host`，否则返回 `INVALID_INPUT`；`since`/`until` 为非负整数 Unix 毫秒时间戳上下界；`kind` 可选 `user`、`assistant` 或 `action`。返回 `{ ok, project, items, next_offset, truncated }`，按 `occurred_at` 降序排列（同时间戳按 `host`、`session_id`、`seq` 升序），每项为 `{ ref: { host, session_id, seq }, kind, occurred_at, preview }`（`preview` 不超过 200 字符）；此处 `truncated` 在 `next_offset !== null` 或触发 32 KiB 裁剪时为 `true`。

公共结构说明：

- `ref`：事件定位对象 `{ host, session_id, seq }`。
- `health`（随 `history_timeline`、`history_action` 与单会话 `lavatory-history search` 返回）：捕获健康状态 `{ gaps: [{ from, to }], truncated: number[], duplicates: number[], conflicts: number[], out_of_order: boolean, unmatched: number[] }`，用于如实标出缺失序号段、被截断事件、重复/冲突事件、乱序以及未配对事件。

**id 配对、`call_id: null` 与 `action.status: 'unknown'`**：动作与结果只按记录中显式调用 ID（如 `callId`、`tool_use_id`、`toolCall.id`）及关联字段（`turn`、`agent_id`、`agent_path`、`parent_session_id`）精确配对，不按顺序或邻近猜测。当调用或结果缺少调用 ID、或结果无法匹配到唯一调用时，对应动作的 `call_id` 记为 `null`，相关事件的 `seq` 会出现在 `health.unmatched` 中。`action.status` 取值为 `success`、`error`、`cancelled`、`unknown`；`unknown` 表示已捕获数据不足以确定最终执行状态（例如仅有调用无结果、宿主未上报终态或存在 DSH 构造期 seed 缺口），不等于空值、0、成功或失败，也不会被自动推断填补。

**`doc_read` 的 `lavatory://` 引用校验**：文档正文可包含多个 Markdown 链接 `[标签](lavatory://<host>/<URL编码session_id>/<seq>)`，`<host>` 支持 `codex`、`dsh`、`antigravity`。启用 `LAVATORY_HISTORY=1` 且正文中存在至少一个 `lavatory://` 链接时，`doc_read` 在成功响应中附加 `evidence` 数组，每项为 `{ host, session_id, seq, status }`；正文不含此类链接时省略 `evidence` 字段。`status` 取值为：

- `available`：在当前项目的 `residue.sqlite` 中找到对应完整事件；
- `truncated`：找到对应事件，但其 payload 已被截断；
- `missing`：未找到对应事件，或当前数据目录下尚无 `residue.sqlite`；
- `invalid`：链接格式、host、URL 编码或 seq 非法（此时 `host`、`session_id`、`seq` 均为 `null`）；
- `unavailable`：数据库无法只读打开或查询异常。

引用校验只针对**当前文档所属项目**进行，不跨项目校验、不猜测缺失目标。保留的历史引用仅用于追溯，不可当作现行决策。

### Antigravity 集成（插件生成器与生命周期 Hook 捕获）

Antigravity 集成采用显式单项目插件生成器：仓库中的 `antigravity/` 是静态模板目录，刻意不包含可运行的 `mcp_config.json` 与 `hooks.json`，**不能直接安装**。请先在仓库根目录执行 `npm ci`，再运行生成器输出到仓库外的全新目录：

```bash
node build-antigravity.mjs '<绝对且存在的项目目录>' '<绝对且全新的外置输出目录>' [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <绝对目录>] [--plugin-name <name>]
```

可选参数说明：

- `--enable-history`：在生成的 `mcp_config.json` 中启用 `LAVATORY_HISTORY=1`（开启只读 `history_*` 工具与 `doc_read` 引用校验）。
- `--enable-capture`：生成 `hooks.json` 与 `hooks/capture.mjs` 包装器，并将 `LAVATORY_CAPTURE_PROJECTS` 门禁限定为目标项目 ID。
- `--allow-projects <id1,id2>`：逗号分隔的额外允许项目 ID 白名单（写入 `LAVATORY_ALLOW_PROJECTS`）。
- `--data-dir <绝对目录>`：显式指定外置数据目录（写入 `LAVATORY_HOME`；省略时使用默认数据目录）。
- `--plugin-name <name>`：自定义插件名称（写入 `plugin.json` 的 `name`，并对应安装目录名）。

生成的外置输出目录包含：

- `plugin.json`：插件清单（含 `name`、`displayName`、`version`、`description`、`logo`、`suggestedPrompts`）；
- `mcp_config.json`：绑定生成时的 Node 24 绝对路径、本仓库 `launcher.mjs` 绝对路径、目标项目 `LAVATORY_PROJECT` 与所选环境变量；
- `hooks.json` 与 `hooks/capture.mjs` 包装器：启用 `--enable-capture` 时生成，用于以绝对路径调用本仓库 `antigravity-residue-hook.mjs`；
- `rules/AGENTS.md`：常驻 Agent 使用规范；
- `skills/lavatory-workflow/SKILL.md`：项目文档与历史追溯工作流技能；
- `assets/logo.svg`：插件图标。

安装方式：将**生成的外置输出目录**（而非源 `antigravity/` 模板目录）安装到 `%USERPROFILE%\.gemini\config\plugins\<name>`（Windows）或 `~/.gemini/config/plugins/<name>`（macOS/Linux）。由于生成的配置固化了本机 Node、仓库与目标项目的绝对路径，任一路径移动后需重新生成。

生命周期 Hook 捕获（`antigravity-residue-hook.mjs`）：

- 覆盖 6 个 Antigravity 生命周期事件：`SessionStart`（记录 `modelName` 等会话起始元数据）、`PreInvocation`（仅在 `invocationNum === 0` 时提取 `lastUserInput` 作为用户输入，避免同一回合多次调用重复记录）、`PreToolUse`（记录 `stepIdx` 与 `toolCall` 调用信息，参数经 `publicPayload` 脱敏净化）、`PostToolUse`（记录 `stepIdx`、`toolCall` 标识与可选 `error`，按 `toolCall.id` 与 `PreToolUse` 精确配对）、`PostInvocation`（记录调用序号与步数元数据）以及 `Stop`（记录执行序号、终止原因、错误及空闲/续跑标志）。
- 严格遵循 Antigravity protojson 协议，始终输出中性合法 JSON 响应，不阻断或改写宿主执行；错误内部隔离。
- 受 `LAVATORY_CAPTURE_PROJECTS` 门禁控制：默认关闭，仅当通过 `--enable-capture` 生成或宿主环境显式设置合法 `LAVATORY_CAPTURE_PROJECTS` 且包含目标逻辑项目 ID 时才写入 `residue.sqlite`。

### MCP 宿主配置：使用便携启动器（推荐）

#### 方式 A：零安装通用配置（`npx`，适合公开发布与纯 MCP 宿主）

在任意支持 Stdio MCP 的宿主中，可直接使用 `npx -y mcp-agent-lavatory`（也可由 `lavatory init generic --npx` 一键生成）：

```json
{
  "mcpServers": {
    "mcp-agent-lavatory": {
      "command": "npx",
      "args": ["-y", "mcp-agent-lavatory"]
    }
  }
}
```

若宿主支持 MCP `roots/list`，服务端会自动识别当前工作区；否则按进程启动 `cwd` 推导共享命名空间。如需开启只读历史或指定外置数据目录，可按需添加 `"env"`（例如 `"LAVATORY_HISTORY": "1"`、`"LAVATORY_HOME": "..."`）。

#### 方式 B：本机 Node 24 + `launcher.mjs` 绝对路径（适合源码本地或离线环境）

在宿主配置中直接调用 `launcher.mjs`（也可由 `lavatory init generic` 生成）。`command` 必须是 Node 24 的绝对路径；`args[0]` 请替换为本仓库实际 `launcher.mjs` 的绝对路径。若客户端不支持 `roots/list`，宿主需以项目根（或项目内任意子目录）作为启动 MCP 服务的 cwd。`LAVATORY_PROJECT` 可省略，需要显式覆盖时再设置；`LAVATORY_HOME` 可选。

Windows 示例：

```json
{
  "mcpServers": {
    "mcp-agent-lavatory": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["E:\\CODE\\mcp-agent-lavatory\\launcher.mjs"],
      "env": {
        "LAVATORY_HOME": "E:\\lavatory-data"
      }
    }
  }
}
```

Linux 示例：

```json
{
  "mcpServers": {
    "mcp-agent-lavatory": {
      "command": "/usr/local/bin/node",
      "args": ["/opt/mcp-agent-lavatory/launcher.mjs"],
      "env": {
        "LAVATORY_HOME": "/var/lib/lavatory-data"
      }
    }
  }
}
```

`LAVATORY_HOME` 可省略以使用默认目录。若要显式覆盖项目名，在 `env` 中加入 `"LAVATORY_PROJECT": "demo-project"`；非空值会原样交给服务端并始终优先于 `roots/list` 与自动 `cwd`，仅应用于单项目 server 进程或专用 profile，不要放入多项目共享全局配置。启用历史时可在宿主 `env` 增加 `"LAVATORY_HISTORY": "1"`；启用捕获时另设 `"LAVATORY_CAPTURE_PROJECTS": "demo-project"`。

宿主说明：

- **通用 MCP 宿主**：优先使用上方 `npx -y mcp-agent-lavatory` 片段（或运行 `lavatory init generic --npx` 生成）；支持 `roots/list` 的宿主会自动识别工作区，其余宿主保证启动进程 `cwd` 为项目根即可。
- **Codex**：沿用 Codex 侧现有的 `codex-launch.mjs`（或采用相同共享命名空间规则的配置），并可用 `lavatory init codex` 生成 hooks 配置。它与 `launcher.mjs` 使用相同的命名空间算法和默认数据目录，指向同一项目根时会看到同一份文档。
- **DSH（DeepSeek Harness）**：可通过 `lavatory init dsh`（或 `build-dsh.mjs`）生成专用 profile bundle；若手动配置 `launcher.mjs` 且宿主不能保证进程 `cwd` 为项目根，请显式设置 `LAVATORY_PROJECT`。
- **Antigravity**：推荐使用 `lavatory init antigravity`（或 `build-antigravity.mjs`）生成单项目插件包，统一输出 `mcp_config.json`、规则、技能与可选 `hooks.json`。

### MCP 宿主配置：按项目显式配置（server.mjs 直接入口）

`server.mjs` 保留为直接入口：它不会推断项目名，必须在环境中显式提供合法的 `LAVATORY_PROJECT`。当宿主无法控制 cwd、需要在配置中固定项目名，或希望完全显式声明项目时使用它。`launcher.mjs` 同样会原样尊重显式设置的非空 `LAVATORY_PROJECT`，但直接使用 `server.mjs` 可避免依赖 cwd 解析。

在宿主配置中为每个项目单独声明一个 server，使用各自的 `LAVATORY_PROJECT` 和（建议）各自的数据目录。`command` 必须是 Node 24 的绝对路径；`args[0]` 请替换为本仓库实际 MCP 入口文件的绝对路径（下面以 `server.mjs` 为例）。

Windows 示例：

```json
{
  "mcpServers": {
    "mcp-agent-lavatory": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["E:\\CODE\\mcp-agent-lavatory\\server.mjs"],
      "env": {
        "LAVATORY_PROJECT": "demo-project",
        "LAVATORY_HOME": "E:\\lavatory-data"
      }
    }
  }
}
```

Linux 示例：

```json
{
  "mcpServers": {
    "mcp-agent-lavatory": {
      "command": "/usr/local/bin/node",
      "args": ["/opt/mcp-agent-lavatory/server.mjs"],
      "env": {
        "LAVATORY_PROJECT": "demo-project",
        "LAVATORY_HOME": "/var/lib/lavatory-data"
      }
    }
  }
}
```

`LAVATORY_HOME` 可省略以使用默认目录。不同项目不要复用同一项目名。

### 内置 MCP Prompts（纯 MCP 宿主工作流载体）

0.5.0 在 `server.mjs` 中原生暴露 3 个标准 MCP Prompts，即使在不具备 `AGENTS.md` 或 `SKILL.md` 插件体系的纯 MCP 宿主中，用户或 Agent 也可直接调用内置工作流引导，平滑完成纯 MCP 降级下的手动交接与 R3 语义维护：

- `lavatory_catchup`：**会话开场速览**。引导 Agent 先调用 `doc_list` 与 `doc_read` 读取当前项目的活跃计划、决策与交接文档（当启用 `LAVATORY_HISTORY=1` 时可按需辅以只读 `history_*` 核对关键轨迹），快速建立工作上下文，并重申“历史证据不等于现行决策”。
- `lavatory_handoff`：**会话收尾交接（纯 MCP 手动降级核心）**。引导 Agent 在未启用 R1 自动捕获或任务告一段落时，将当前进展、关键决策、未决问题与下一步计划按版本并发协议通过 `doc_save` / `doc_patch` 写入或更新为 `handoff` / `decision` 文档，并归档已失效的临时笔记。
- `lavatory_r3_curate`：**宿主会话 / Subagent 驱动的 R3 语义整编**。引导宿主 Agent 在主会话或派出的 Subagent 中审查现有活跃文档（及可选的 R2 历史记录与 `lavatory://` 活证据校验结果），清理过期或冲突草稿、收敛高信噪比上下文文档并明确标注待确认项，全程复用宿主会话模型，无需额外 API Key 或独立后台 LLM 进程。

### 宿主指令示例

```text
使用 mcp-agent-lavatory 管理当前项目文档：
1. 先用 doc_list 或 doc_read 查看现有内容；
2. 新建用 doc_save，expected_version 填 0；
3. 更新前先 doc_read，取当前 version 作为 expected_version；若 VERSION_CONFLICT，重读后再提交；
4. 小范围精确修改用 doc_patch（old_text 必须在当前正文中恰好出现一次），完整替换用 doc_save；
5. 归档用 doc_archive，expected_version 填当前 version；
6. 需要追溯历史时再调用只读 history_* 工具；历史内容不可当作现行决策或正式交付文档；
7. 只把工具返回内容作为依据，不要臆造版本号或把草稿当成正式交付文档。
```

## 工具契约

底层入口为 `./store.mjs` 的 `openStore({ project, dataDir })`，返回单项目的 `doc_save`、`doc_read`、`doc_list`、`doc_archive`、`snapshot()` 与 `close()`。MCP 服务（`server.mjs`）在此之上增加 `doc_patch`、显式白名单跨项目选择，以及由 `LAVATORY_HISTORY=1` 启用的只读 history 工具。所有工具**同步接收一个对象参数并返回纯 JSON 对象**。

- 业务失败返回 `{ "ok": false, "code": "..." }`，不抛业务错误；文档工具（`doc_*`）的公开 `code` 为 `NOT_FOUND`、`ARCHIVED`、`VERSION_CONFLICT`、`INVALID_INPUT`、`PROJECT_DENIED`、`NO_MATCH`、`AMBIGUOUS_MATCH`（版本冲突或归档失败可附 `current_version`）；历史工具（`history_*`）还可返回 `TOO_LARGE`、`UNAVAILABLE`、`BAD_REQUEST`。
- 项目名、`key` 与 `scope` 标签都必须匹配 `^[a-z0-9][a-z0-9._-]{0,79}$`。
- 每个 store 实例只读写自己的项目；MCP 工具可用可选 `project` 参数选择启动项目或 `LAVATORY_ALLOW_PROJECTS` 中的项目，否则返回 `PROJECT_DENIED`。成功响应包含实际写入/读取的 `project`。
- `title`、`body`、`source` 与 `query` 不得包含 NUL（`\u0000`）或未配对的 UTF-16 代理项，违反时返回 `INVALID_INPUT`。

### doc_save

`doc_save({ key, title, body, source, expected_version, kind?, scopes?, project? })`：前五个参数必填。

- `title`：非空，最多 160 字符；`body`：非空 Markdown，最多 100000 字符；`source`：非空任务或会话标记，最多 200 字符；均不得包含 NUL 或未配对的 UTF-16 代理项。
- `expected_version` 为整数：`0` 仅用于新建；更新必须填当前版本号。
- `kind` 可选：`note`（默认）、`decision`、`contract`、`plan`、`handoff`、`investigation`、`report`。
- `scopes` 可选：最多 12 个不重复标签的数组，标签须匹配项目 ID 规则；新建默认 `[]`。更新时省略的元数据继承当前值；更改 `kind` 或 `scopes` 需要匹配的 `expected_version` 并产生新版本。
- 更新为完整替换。若 `title`、`body`、`kind` 与 `scopes` 均与当前版本相同且版本号正确，则直接返回当前记录，不增加版本，也不更新 `source` 或 `updated_at`（`source` 是调用来源标记，不参与无操作比较）。
- 已归档文档不可再写。
- 成功返回 `{ "ok": true, "project": ..., "doc": ... }`。

### doc_read

`doc_read({ key, version?, project? })`：默认读取当前生效版本；`version` 为正整数时读取指定历史版本（包含归档前版本）。成功返回 `{ "ok": true, "project": ..., "doc": ... }`。启用 `LAVATORY_HISTORY=1` 且正文包含 Markdown 链接 `[标签](lavatory://<host>/<URL编码session_id>/<seq>)`（`<host>` 支持 `codex`、`dsh`、`antigravity`）时，响应还会附加 `evidence` 数组，每项为 `{ host, session_id, seq, status }`（`status` 为 `available`、`truncated`、`missing`、`invalid` 或 `unavailable`），只按当前文档所属项目校验；正文不含此类链接时省略 `evidence`。

`doc` 结构：

```json
{
  "id": "6f1c2a9e-4b7d-4f1a-9c2e-8a7b6c5d4e3f",
  "key": "release-checklist",
  "title": "发布检查清单",
  "body": "...",
  "source": "task-2026-05-01",
  "kind": "note",
  "scopes": [],
  "version": 1,
  "status": "active",
  "updated_at": "2026-05-01T08:00:00.000Z"
}
```

`id` 是服务端生成的稳定 UUID；`version` 从 1 开始；`status` 为 `active`、`superseded` 或 `archived`；`updated_at` 为 ISO 时间。

### doc_list

`doc_list({ query?, kind?, scope?, offset?, limit?, project? })`：仅返回所选项目的当前 `active` 文档，按 `key` 排序。`query` 非空时对 `key`、`title`、`body` 做**字面子串**匹配，不是语义搜索；`query` 不得包含 NUL 或未配对的 UTF-16 代理项，否则返回 `INVALID_INPUT`。`kind` 与 `scope` 分别为精确相等过滤。`offset` 默认 0，`limit` 默认 20、最大 100。

返回 `{ "ok": true, "project": ..., "projects": [...], "total": 1, "items": [...] }`，其中 `projects` 是当前允许访问的项目 ID 数组（启动项目在首位）。每个 item 是去掉 `body` 的 `doc`（含 `kind` 与 `scopes`），并增加 `summary`：正文压平为一行后的前 120 个字符。

### doc_patch

`doc_patch({ key, expected_version, source, old_text, new_text, project? })`：对指定当前版本做一次局部精确文本替换。

- 先检查 `expected_version`，再检查 `old_text`；`old_text` 必须非空，并在当前正文中按允许重叠的方式**恰好出现一次**。
- `new_text` 可以为空字符串（删除匹配文本）。未找到返回 `NO_MATCH`；出现多于一次返回 `AMBIGUOUS_MATCH`；版本不符返回 `VERSION_CONFLICT`；失败时不写入。
- 成功时通过完整的版本化保存产生新版本并继承当前 `kind`/`scopes`，返回 `{ "ok": true, "key": ..., "version": ..., "project": ... }`。

### doc_archive

`doc_archive({ key, expected_version, project? })`：`expected_version` 为正整数且与当前版本一致时，将文档归档且不增加版本，返回 `{ "ok": true, "project": ..., "doc": ... }`，其 `status` 为 `archived`。不匹配、文档不存在、已归档或参数非法时按上述 `code` 返回；版本不匹配时可附 `current_version`。

## 完整示例

以下省略 MCP 传输层，仅列出工具名和参数；返回值为结构示意。

### 1. 新建

```json
{
  "name": "doc_save",
  "arguments": {
    "key": "release-checklist",
    "title": "发布检查清单",
    "body": "# 发布检查清单\n\n- [ ] 测试通过\n- [ ] 交付文档完成",
    "source": "task-2026-05-01",
    "expected_version": 0
  }
}
```

返回（`version` 为 1，`status` 为 `active`）：

```json
{
  "ok": true,
  "project": "demo-project",
  "doc": {
    "id": "6f1c2a9e-4b7d-4f1a-9c2e-8a7b6c5d4e3f",
    "key": "release-checklist",
    "title": "发布检查清单",
    "body": "# 发布检查清单\n\n- [ ] 测试通过\n- [ ] 交付文档完成",
    "source": "task-2026-05-01",
    "kind": "note",
    "scopes": [],
    "version": 1,
    "status": "active",
    "updated_at": "2026-05-01T08:00:00.000Z"
  }
}
```

### 2. 更新

```json
{
  "name": "doc_save",
  "arguments": {
    "key": "release-checklist",
    "title": "发布检查清单（修订）",
    "body": "# 发布检查清单\n\n- [x] 测试通过\n- [ ] 交付文档完成",
    "source": "session-2026-05-02",
    "expected_version": 1
  }
}
```

返回的 `doc.version` 为 2、`status` 为 `active`；原版本 1 变为 `superseded`。若 `title`、`body`、`kind` 与 `scopes` 均未变且 `expected_version` 正确，则直接返回当前记录，不增版，也不改动 `source` 或 `updated_at`，即使传入的 `source` 不同。

### 3. 检索

```json
{
  "name": "doc_list",
  "arguments": { "query": "测试", "offset": 0, "limit": 20 }
}
```

“测试”命中正文，返回示意：

```json
{
  "ok": true,
  "project": "demo-project",
  "projects": ["demo-project"],
  "total": 1,
  "items": [
    {
      "id": "6f1c2a9e-4b7d-4f1a-9c2e-8a7b6c5d4e3f",
      "key": "release-checklist",
      "title": "发布检查清单（修订）",
      "source": "session-2026-05-02",
      "kind": "note",
      "scopes": [],
      "version": 2,
      "status": "active",
      "updated_at": "2026-05-02T09:00:00.000Z",
      "summary": "# 发布检查清单 - [x] 测试通过 - [ ] 交付文档完成"
    }
  ]
}
```

### 4. 读取当前与历史

```json
{ "name": "doc_read", "arguments": { "key": "release-checklist" } }
```

返回当前生效版本 2。读取历史版本：

```json
{ "name": "doc_read", "arguments": { "key": "release-checklist", "version": 1 } }
```

返回版本 1，其 `status` 为 `superseded`。历史版本在归档后仍可按版本号读取。

### 5. 归档

```json
{ "name": "doc_archive", "arguments": { "key": "release-checklist", "expected_version": 2 } }
```

返回 `ok: true`，`doc.version` 仍为 2、`status` 为 `archived`。之后：

- `doc_list` 不再返回该文档（只列 `active`）。
- `doc_save` 写入返回 `{ "ok": false, "code": "ARCHIVED" }`。
- `doc_read` 指定 `version: 2` 可读到归档版本，指定 `version: 1` 可读到归档前历史。

## 边界与限制

- **本地明文**：数据未加密，没有 key；拥有数据目录访问权限即可读取或改动，请依赖文件系统权限、备份与磁盘加密。
- **仅逻辑隔离**：项目间仅靠项目名（`LAVATORY_PROJECT` 与显式 `project` 选择）做逻辑隔离，不是加密或多租户安全边界；同一项目名加同一数据目录会看到同一份数据。跨项目访问只允许启动项目及 `LAVATORY_ALLOW_PROJECTS` 明确列出的项目。
- **默认不改仓库**：文档只写入数据目录，不自动修改、提交或生成仓库内文件；若设置 `LAVATORY_HOME`，建议指向仓库外的绝对路径。
- **不能强制拦截宿主**：工具是否被调用取决于宿主和模型；无法阻止绕过 MCP、直接改文件或忽略指令，也不提供强制审批、审计或合规保证。
- **无语义裁决**：检索只是字面子串匹配；无模型做语义搜索、去重、内容真假判断或冲突裁决，版本检查仅用于乐观并发控制。
- **文本字符限制**：`title`、`body`、`source` 与 `query` 中出现 NUL 或未配对的 UTF-16 代理项时会被拒绝并返回 `INVALID_INPUT`，以避免底层 SQLite 绑定截断或非法编码。
- **默认不自动读取会话**：文档 MCP 工具与 CLI 不会自行扫描聊天、IDE、任务记录或仓库内容；`source` 只是调用方传入的标记。可选的 R1 Codex hooks / DSH observer / Antigravity hooks 仅在显式安装且宿主设置 `LAVATORY_CAPTURE_PROJECTS` 后，把白名单内的机械事件写入独立的 `residue.sqlite`，不生成文档结论。
- **捕获内容可能敏感**：公开文本与工具输入/结果仍可能含业务隐私；正则脱敏不保证覆盖业务隐私，`lavatory-residue export` 与历史工具输出请谨慎处理和保管。
- **不替代正式交付文档**：仅用于项目伴生记录；正式需求、设计、验收、发布和归档文档仍应走正式流程与指定系统。历史视图仅供追溯，不可当作现行决策。
- **运行环境与兼容说明**：需要 Node.js `>= 24`（依赖内置 `node:sqlite`）；0.5.0 保持与 0.4.x 相同的 `docs.sqlite` 与 `residue.sqlite` 表结构，升级或回滚前仍应停止全部连接进程并完整备份数据目录。
