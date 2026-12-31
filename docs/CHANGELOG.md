# Changelog

All notable changes to `agent-lavatory` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.2]

> 本次目标版本 `0.4.2`（Schema `v3` 不变，`ENGINE_VERSION='0.4.2'`）。固定版本安装命令：`npm install -g agent-lavatory@0.4.2`；本地打包 `./agent-lavatory-0.4.2.tgz` 安装验证与历史对比仍可保留。

### 新增与最近变化

- **`setup` 项目本地记忆安装入口**：固定顺序为 `lavatory setup --workspace "<现存Git根绝对路径>" --json`（需 Node.js `>= 24.15.0` 内置 FTS5 与 Git；可信源码可用 `node src/cli/cli.mjs` 代替 `lavatory`）。仅安装项目本地记忆；已存在时严格核验且不覆盖，旧库需另行备份升级；不修改 MCP 或 Hook。

- **`jot "文本"` 轻量普通 `note` 入口**：提供轻量的普通 `note` 快捷记录方式，降低单句事实与踩坑的写入阻力；仅作显式写入，不触发额外模型调用，也不做自动会话采集。
- **MCP `lav_write(action='patch')` 支持更新摘要** 过去被静默忽略的可选 `summary` 现已生效，非法摘要会使整次失败，省略则保留原摘要。
- **`patch` 支持仅更新摘要** 对已有 `active` 普通卡（排除 `current`/`focus`）可只传 `key`、正整数版本与有效 `summary` 更新摘要并使版本递增一次，正文修改与显式空串 `new_text`（CLI `--new=`）删除照旧。旧文本加摘要缺新文本及非法参数均拒绝并保持零变化，仅在无摘要且只传旧文本时由 CLI/MCP 保留隐式删除兼容，直接调用引擎则维持拒绝。`oldText` 和 `newText` 均拒绝 NUL 或孤立代理项以防截断正文或拆坏 emoji，既存含 NUL 的正文仍拒绝补丁（`INVALID_INPUT`），旧数据不会自动迁移。
- **`help write` 写入示例**：在现有命令列表之后补充可依次执行的新建、整卡更新、仅改摘要与严格批量 `apply` 示例，适用于刚初始化的隔离项目（勿直接在真实项目照抄；Windows 请使用 UTF-8 JSON 文件）。
- **读取结果与版本衔接（F04）**：内联与域视图仅含 `active` 普通卡，标题 `[vN]` 供 `expected_version` 使用（紧张时仅缩短重复提示，再不够回退 `index` + `views`）；CLI `read` 与 MCP `lav_read` 完整结果本已有 `key`/`status`/`vN`，可直接带版本写入、冲突重读；`show` 与索引摘要不是完整卡。
- **维护帮助路径**：显式维护帮助（`<维护命令> --help`/`-h`、`help <维护命令>`）不提交，`apply --help` 可直接获取最小批量示例；新项目 `init` 或更新下沉引擎后可用。
- **`show` 本地只读检视入口**：按版本和领域汇总当前有效卡片（`lavatory show [--workspace <dir>] [--json | --html | --open]`，可信源码可用 `node src/cli/cli.mjs show ...`）；不在 `0.4.1` 包、项目薄垫片或 MCP 中。
- **MCP 单项目固定根与 `workspace` 严格断言**：每个 MCP 实例启动时仅固定单个已存在目录（优先级：`--workspace` > `LAVATORY_WORKSPACE` > 启动时 `cwd`），保留原有 3/5 工具数量、工具名、`readonly`/`full` 模式与输出结构。已废弃的非空 `LAVATORY_WORKSPACES` 启动时直接拒绝并给出迁移提示，不再用于多根路由。5 个工具（`lav_map`、`lav_search`、`lav_read` 含公开菜单、`lav_write`、`lav_focus`）均支持可选字符串参数 `workspace` 作为精确绝对路径断言（匹配启动路径或规范 `realpath`，每次调用重新核验根别名），不匹配返回 `ERROR WORKSPACE_MISMATCH`，严格 schema 拒绝未知参数键（含 `workSpace` 等大小写误写）。
- **MCP 可选 `--client-root` 自动单根绑定与 AGY 专用配置**：显式 `--workspace` 或非空 `LAVATORY_WORKSPACE` 优先并跳过 roots 请求；未显式指定根时仅允许 `readonly`，首次工具请求通过 SDK `server.server.listRoots` 获取唯一合法本地绝对 `file` URI 工作区（禁止远程、UNC、非 `file`、无根、多根），严格验证规范化后固定为单项目；不回退 `cwd`、不自动 `init`、不由工具参数选根；发现中及绑定后收到 roots 变更通知则拒绝切换并提示重连；失败返回 `WORKSPACE_UNAVAILABLE`（`workspace` 断言错误继续返回 `WORKSPACE_MISMATCH`）。AGY 专用 `plugin/mcp_config.json` 启用 `--mode readonly --client-root`（`plugin/.mcp.json` 与其他宿主不改）；隔离 `--prefix` 且 `PATH` 仍指向 `0.4.1` 时，须改用 `node` + 已安装包 绝对 `launcher.mjs --mode readonly --client-root` 以保留自动绑定。
- **DSH 终端提示**：新增默认关闭的 [`hitNotice`](dsh.md)，可在本地终端确认 shadow 命中，不向模型注入内容。
- **DSH 原生插件开关层级与零注入边界**：`dsh-shadow` / `dsh-prefetch` / `dsh-hit-notice` 默认全关闭且零注入（按显式宿主布尔 > 项目级 `<root>/.lavatory/features.json` > 用户级 `~/.config/agent-lavatory/features.json` > 默认 `false` 解析；注册要求显式绝对路径 `workspace` 与 `ctx.on`，`dsh-prefetch` 与 `dsh-hit-notice` 依赖 `dsh-shadow`；不信任项目可用宿主显式关闭；开关不授予 MCP 写能力）。
- **`md-nudge` 开关层级、路径边界与 AGY / Codex 适配**：`plugin/hooks/md-nudge.mjs` 默认关闭，支持通过 `LAVATORY_MD_NUDGE=1`（宿主显式开关优先）或 `lavatory features`（项目级优先于用户级，测试环境可用 `LAVATORY_CONFIG_DIR` 指定绝对目录）开启；对跨目录和符号链接执行规范化 `realpath` 校验，嵌套无 `.lavatory/` 的 Git 仓库或 worktree 会停止向上查找并静默。AGY 新版改用原生 `PostToolUse`（仅在成功写入临时 `.md` 且非空结果时附加一行并保留原文），专用插件包通过 `scripts/verify-optional-hosts.mjs --agy-out <dir>` 生成并校验；Codex `PreToolUse` 实测单目标 `apply_patch` 新增文件。
- **终端回执**：同步 CLI 终端回执说明，显式记录写入/检视结果与状态边界，不夸大自动能力。
- **版本与发布资料同步**：同步 `package.json`、`package-lock.json`（仅根版本）、三个插件清单、`plugin/skills/lavatory-workflow/SKILL.md`、中文/英文 README 最小说明与 `docs/*.md` 至 `0.4.2`，保留全部历史版本记录与比较语义。

### 边界与已知限制

- **Claude Code / Codex / AGY Hook 实测边界（勿夸大）**：`md-nudge` 软提醒默认关闭、`exit 0` 不阻断且不覆盖 shell 重定向。Windows Claude Code `2.1.300` 已通过实际 `--plugin-dir` + `scripts/verify-claude-local.mjs` 固定本地模拟模型端点（非真人/付费模型）实测 `PreToolUse`（默认 off `debug-notes.md` 不提示、开启 `debug-notes.md` stream 与下次请求收到提醒、开启 `README.md` 不提示，三次写入均成功）；Codex 已实测 `PreToolUse` 单目标 `apply_patch` 新增文件；Windows Antigravity CLI `1.6.6` `--no-server` 源码版已实测双单根会话 `lav_map` 与真实 `write_file` `PostToolUse` 软提醒（开启后模型逐字收到提示，正式 `README-*.md` 静默，仅确认 CLI 链，不宣称桌面或全宿主）。DSH 仍为影子观察（非注入）。
- **安装与本地打包**：固定安装命令为 `npm install -g agent-lavatory@0.4.2`；也可通过本地打包 `./agent-lavatory-0.4.2.tgz` 离线安装到隔离 prefix 或测试环境。

## [0.4.1] - 2026-12-28

> Storefront, documentation, and metadata sync release (no breaking runtime or schema changes; Schema `v3` unchanged).

### Changed

- **Bilingual README storefront refresh**: Added adaptive dark/light SVG hero banners in Chinese and English (`docs/assets/handoff-zh-{dark,light}.svg`, `docs/assets/handoff-{dark,light}.svg`), a lightweight animated terminal demo SVG (`docs/assets/demo-terminal.svg`), clearer active/experimental/vision modules with scoped local examples, and an open discussion invitation.
- **npm & cross-host metadata sync**: Switched README image URLs to absolute GitHub raw links for clean rendering on npmjs.com, replaced internal jargon in `package.json` and plugin manifest descriptions with clear developer-facing copy, and added a quick `0.4.1` CLI note to `docs/dsh.md` while keeping the offline isolated-prefix DSH registration steps intact.

## [0.4.0]

> `0.4.0` release notes. Install the pinned version with `npm install -g agent-lavatory@0.4.0`, or offline from a local tarball; once installed, the CLI (`lavatory`), thin shim (`node .lavatory/tools/lav.mjs`), and local MCP run offline with no extra model calls. Historical `[0.4.0-rc.1]` and earlier entries below are preserved as history.

### Added

- **Engine downgrade guard (`ENGINE_DOWNGRADE_BLOCKED`)**: When `lavatory init` detects that a project's sunk `.lavatory/.internal/lav-engine.mjs` is newer than the currently running CLI engine version, `init` fails closed with `ok:false, code:"ENGINE_DOWNGRADE_BLOCKED"` without overwriting the newer engine/shim or modifying the existing store.
- **Node.js `>= 24.15.0` + FTS5 runtime gate (`SQLITE_FTS5_UNAVAILABLE`)**: Enforces Node.js `>= 24.15.0` with built-in `node:sqlite` FTS5 support. When FTS5 is unavailable (for example, official Windows Node `22.13.0` builds), `init` fails closed before writing anything (`ok:false, code:"SQLITE_FTS5_UNAVAILABLE"`), leaving existing stores untouched.
- **Redacted diagnostics (`lavatory doctor --json`)**: Read-only JSON contract `{ ok, version, engine_version, project_engine_version, schema_version, node_version, initialized, git_privacy, handoff }` with zero project identifiers, paths, card bodies, or environment variables. `ok:true` indicates diagnostics ran, not overall health or version match.
- **Git privacy fail-closed guard (`GIT_PRIVACY_UNSAFE`)**: `init` refuses without writing private files or modifying an existing store if `.lavatory/` files are tracked by Git, `.gitignore` explicitly negates the ignore rule, or writing `.gitignore` fails.
- **Projection failure warning & `rebuild` recovery**: Writes whose SQLite transaction committed while `HANDOFF.md` refresh failed return `ok:true, committed:true, projection_warning:"HANDOFF_REFRESH_FAILED"` (text warns not to retry); `lavatory rebuild --json` rebuilds `HANDOFF.md` and `.lavatory/views/` from committed SQLite data.
- **Focus optimistic concurrency & key guards**: Optional `focus.expectedVersion` / `focus.expected_version` in `apply` and `lavatory focus --expected-version <n>` return `VERSION_CONFLICT` on mismatch (omitting keeps legacy last-writer-wins). Ordinary cards cannot use reserved key `current`, duplicate focus writes in one batch are rejected, and existing same-key ordinary cards are not silently overwritten.
- **Engine & shim version contract**: `ENGINE_VERSION='0.4.0'` with `SCHEMA_VERSION=3` unchanged; `node .lavatory/tools/lav.mjs --version` includes engine version `0.4.0`.

### Changed

- **Pinned install & offline CLI/MCP**: Standardized 0.4.0 documentation on the version-pinned install `npm install -g agent-lavatory@0.4.0` (with offline local tarball support), the locally installed CLI (`lavatory`), project thin shim `node .lavatory/tools/lav.mjs`, and local MCP startup (`node <abs-path>/src/mcp/launcher.mjs --workspace <abs-path> --mode readonly`), removing stale RC quickstart references while preserving historical entries.
- **MCP default `readonly`**: Bare MCP startup defaults to `readonly` (3 tools: `lav_map`, `lav_search`, `lav_read`). Configs needing writes must opt in via `--mode full` or `LAVATORY_MODE=full` (explicit `--mode` takes precedence).
- **Accurate boundaries**: Clarified across docs that the CLI calls no extra model and works offline once installed, there is no automatic session history capture or old-body history, and there is no automatic prompt or context injection (DSH native plugin is optional development-only shadow observation with `shadow: true`, prefetch off by default; `PreToolUse` `.md` nudge is exit-0 non-blocking).

### Known Limitations

- **No automatic history or old-body snapshots**: `save`/`patch`/`apply` overwrite the current card body; `version` is for optimistic concurrency only, not history replay. Legacy v0.2.x session capture and `history_*` remain archived at Git tag `0.2.1`.
- **No automatic context/prompt injection or write blocking**: DSH shadow observation does not inject prompts or context into the model and does not mutate tool results; `PreToolUse` `.md` nudges are exit-0 soft reminders that do not block writes, do not cover shell redirections, and depend on host hook support.
- **Node.js `>= 24.15.0` with FTS5 required**: Official Windows Node `22.13.0` builds lack FTS5 and fail `init` with `SQLITE_FTS5_UNAVAILABLE`; builds with `node:sqlite` disabled fail at static import (`ERR_UNKNOWN_BUILTIN_MODULE`) before entering the CLI.
- **Offline first-install cache prerequisite**: Once installed, `lavatory`, the thin shim, and local MCP run fully offline with zero network calls; initial offline installation from a local tarball still requires dependencies to be present in the local npm cache.
- **Single-machine local store & manual review**: No cloud or multi-machine concurrent sync; `.gitignore` reduces accidental commits and is not encryption or access control; `promote` / `apply --strict` regex lint is heuristic (not full DLP) and requires human diff review; uninstall preserves `.lavatory/` and leaves any `.gitignore` entry for manual cleanup; legacy `.internal/project.json` migration is best-effort and not guaranteed lossless.

## [0.4.0-rc.1] - local candidate (unpublished)

> Local candidate only: **not published to npm** and **not available via `npx`**. The published npm package remains the old `agent-lavatory@0.3.1`; install this candidate only from a local tgz (`npm install -g ./agent-lavatory-0.4.0-rc.1.tgz`) or local source. The previous `[Unreleased]` notes below are retained as history.

### Added

- **Redacted diagnostics (`lavatory doctor --json`)**: Read-only JSON output with fixed fields `{ ok: true, version, engine_version, project_engine_version, schema_version, node_version, initialized, git_privacy, handoff }`. `git_privacy` is one of `ignored`/`tracked`/`not_ignored`/`not_git`/`unknown`; `handoff` is `present` or `missing`; `project_engine_version` and `schema_version` are `string|null` and `number|null`. Output contains no project identifiers, paths, card body, or environment variables.
- **Git privacy guard on `init`**: When Git already tracks `.lavatory/` private files, `.gitignore` contains explicit negation rules for the private directory, or writing the ignore rule fails, `init` returns `ok:false` with `code:"GIT_PRIVACY_UNSAFE"` and creates no private files and does not modify an old store/database.
- **Projection failure warning and recovery**: When the database commit succeeds but `HANDOFF.md` refresh fails, write operations return `ok:true, committed:true, projection_warning:"HANDOFF_REFRESH_FAILED"`; text output states it is already committed and must not be retried. Added `lavatory rebuild --json` (and thin-shim forwarding) to rebuild `HANDOFF.md` and `.lavatory/views/` from committed SQLite data.
- **Focus optimistic concurrency controls**: Optional `focus.expectedVersion` / `focus.expected_version` in `apply` and optional `lavatory focus --expected-version <n>`. A mismatch returns `VERSION_CONFLICT`; omitting the version preserves legacy last-writer-wins behavior. Ordinary cards using reserved key `current` are rejected, duplicate focus writes in the same batch are rejected, and an existing same-key ordinary card is never auto-overwritten.
- **Shim version output**: `node .lavatory/tools/lav.mjs --version` includes the engine version `0.4.0-rc.1`.
- **Engine contract**: `ENGINE_VERSION='0.4.0-rc.1'`, `SCHEMA_VERSION=3` unchanged.
- **FTS5 runtime gate (fail-closed)**: The current candidate requires Node.js >= 24.15.0 with built-in SQLite FTS5. The official Windows Node 22.13.0 build lacks FTS5 and `init` fails in practice. When FTS5 is unavailable, `init` returns `ok:false` with `code:"SQLITE_FTS5_UNAVAILABLE"` and refuses before writing anything (no private files created, old store/database untouched). Upgrade path: stop all writers, back up the entire `.lavatory/` outside the repo, install/switch to Node.js >= 24.15.0 (official build with FTS5), reopen the process, and retry with the installed `lavatory init`.

### Changed

- **Documentation and quick start**: Updated `README.md`, `README.en.md`, `docs/hosts.md`, and `docs/reference.md` for the local `0.4.0-rc.1` candidate vs the published old `0.3.1`. Added directly runnable PowerShell/sh flow: install from local tgz, `lavatory init`, a first `save` decision example explaining that the test DB rebuilds at startup and direct table edits are lost, so fixes belong in `migrations/` (short title, reason in summary, verification in body; the exact migration file is left to human review), new-process/new-agent read, and a copyable handoff prompt. Clarified that the actual CLI command is `lavatory`, not `lav` (the thin shim remains `node .lavatory/tools/lav.mjs`).
- **MCP and host boundaries**: MCP samples and guidance require an explicit absolute `--workspace <abs-path>` and local startup via `node <absolute-path>/launcher.mjs` for this candidate (no `npx` RC). Documented default `readonly` (3 tools) and migration to explicit `--mode full` / `LAVATORY_MODE=full`, with explicit `--mode` taking precedence. Clarified DSH is optional and does not auto-take over profiles/config/rules.
- **Operational boundaries**: Documented that `.lavatory/` has no complete body history (overwrites replace current body; version is optimistic-lock only), same-machine new sessions reuse local data, a new Git clone has no `.lavatory/`, offline use works from local tgz/installed CLI/shim, cross-machine backup requires stopping writers before copying and restoring only a trusted backup, and uninstall preserves data by default while any residual `.lavatory/` `.gitignore` rule is cleaned manually.
- **Operational clarifications**: `init` refreshes the generated `.lavatory/.internal/lav-engine.mjs` and `.lavatory/tools/lav.mjs` when missing or different even without `--force`, so upgrades require stopping writers and backing up the entire `.lavatory/` first and must not use the old shim to self-update. `doctor --json` `ok:true` only means diagnostics ran; each field must be checked. First offline installation from a local tgz still depends on dependencies already available in the local npm cache; an installed CLI/shim works offline. Historical entries below recording the earlier Node.js >= 22.13 requirement are retained as history.
- **Legacy history**: Preserved all older changelog sections; v0.2.x session capture and `history_*` remain archived under Git tag `0.2.1`.

## [Unreleased]

> Historical notes from before `[0.4.0-rc.1]`, retained for history; current install, quickstart, and host guidance is superseded by `0.4.0` above.

### Changed

- **MCP default mode**: Bare MCP startup (no `--mode` and no `LAVATORY_MODE`) now defaults to `readonly` instead of `full`. `readonly` exposes 3 read-only tools (`lav_map`, `lav_search`, `lav_read`); explicit `--mode full` or `LAVATORY_MODE=full` exposes all 5 tools (adding `lav_write`, `lav_focus`). Migrate configs that relied on implicit writes to `--mode full` or `LAVATORY_MODE=full`; when both are provided, `--mode` takes precedence.
- **Launcher CLI forwarding**: The `launcher` entry now also forwards `prep` in addition to the existing CLI commands.
- **DSH integration status**: The native DSH plugin remains an optional development-only shadow observer: it does not inject prompts or context into the model, and prefetch is off by default (only explicit `prefetch: true` enables it). The bundled MCP row is disabled by default when `.lavatory/views/` is absent and can be enabled explicitly with `LAVATORY_MCP=1`. Documentation no longer claims automatic reminders are available or that every host is fully supported.
- **Documentation**: Rewrote the Chinese/English READMEs and host/reference docs around the sole universal quick start `npx -y -p agent-lavatory lavatory init` (local installs may also run `lavatory init`), open `.lavatory/HANDOFF.md` first then use the shim, and copyable first-write → new-session-read and handoff-prompt examples. Clarified that the CLI calls no extra model, private `.lavatory/` memory stays separate from formal docs and public static `.restaurant/`, empty init needs human/agent-provided content, and Lavatory does not promise automatic organization or blocking stray writes. Clarified default read-only access, explicit writes, uninstall that preserves project data, minimal redacted failure feedback without copying the private store, and that legacy format migration is not guaranteed lossless.

## [0.3.1] - 2026-12-25

### Added

- **Budget-driven inline `HANDOFF.md` & watchout priority**: Expanded adaptive inline limits (`<= 12` active non-focus cards, `<= 4200` total body chars, `<= 120` lines, `<= 6400` chars) so small/medium repos finish cold-start reading in 1 zero-shell `read_file`. Promoted `note:negative` watchouts to top priority across all modes (`## Watchouts` right after `## Focus` in `index`/`folded` modes).
- **Zero-shell domain views (`.lavatory/views/<domain>.md`)**: In `index`/`folded` modes, deterministically renders per-domain Markdown views (`global` + domain cards, watchouts first) on every `renderHandoff()` and auto-removes `.lavatory/views/` when shrinking back to `inline`/`empty`.
- **0-LLM pre-flight brief (`lav prep [--json]`)**: Pure-Node command (works before or after `init`, `<= 2200` chars) emitting depth-2 directory skeleton, manifests/entrypoints, docs, and optional `git` hotspots + recent `fix`/`revert` subjects with graceful fallback without git. Updated `onboard-prompt` to start with `lav prep` and write via `lav apply --stdin --strict`.
- **0-LLM deterministic write gate (`lav apply --strict`)**: Pre-DB check rejecting `SECRET_TOKEN`, `SCRIPT_CONTENT`, `ABS_WINDOWS_PATH`, `ABS_POSIX_PATH`, `SOURCE_LINE_ANCHOR`, and `MISSING_WAYPOINT` with `QUALITY_GATE_FAILED` and structured `findings[]` (0 DB writes). Non-strict mode commits and returns `quality_warnings` and `handoff` metadata.

### Changed

- **Turn-1 zero-shell rule & MCP alignment**: Updated `plugin/rules/AGENTS.md` (`234B`, 3 lines), `plugin/skills/lavatory-workflow/SKILL.md`, and `src/mcp/server.mjs` `INSTRUCTIONS` to direct agents to read `.lavatory/HANDOFF.md` first (parallel with code search) before deepening via `.lavatory/views/<domain>.md` or `lav.mjs read --all --exclude-domain <d>`.
- **Upgraded `lav audit`**: Resolves repo-relative file/directory paths, bare repo filenames, and source symbol substrings for `waypoints` (eliminating false path drift warnings while still flagging missing, skipped-dir, and `../` traversal paths); adds `stale_focus` and `handoff` overflow diagnostics (`heaviest_cards`).
- **Docs & CI**: Synced `README.md` (`61L/3988B`), `README.en.md`, `docs/architecture.md`, `docs/reference.md`, and `.restaurant/` with honest boundaries (no overclaimed "lossless" or ungrounded benchmarks). Includes `0.3.0` post-tag fixes already on `main` (macOS `realpathSync.native`, `launcher.mjs` CLI forwarding, `Write`-only Claude hook matcher, Node 22/24 CI coverage).

## [0.3.0] - 2026-12-24

### Added

- **Zero-dependency single-file cognitive gatekeeper (`src/core/lav-engine.mjs`)**: Uses only Node.js built-ins (`node:sqlite`, `node:fs`, `node:path`, `node:crypto`, `node:url`) on **Node.js `>= 22.13`**. Placed inside `.lavatory/.internal/lav-engine.mjs` (~103KB) with a **4-line (`248B`, `<= 250B`) self-documenting forwarding shim** at `.lavatory/tools/lav.mjs` so accidental `read_file` calls never dump the engine into context.
- **Tier-0 vs Tier-1 positioning & temporal phase split**: Establishes **Tier-0 (zero-MCP sunk engine + soft nudge)** as the primary recommended baseline (true 0 Turn-0 schema tax, immune to Antigravity lazy MCP schema-read overhead and Claude Code / Codex eager MCP prefix tax). Frames **Tier-1 optional `--mode readonly` MCP** (3 tools: `lav_map`, `lav_search`, `lav_read`, single compact plain-text payload) for no-shell or MCP-preferring workflows; explicit `--mode full` adds `lav_write`, `lav_focus`. Default `lav --help` exposes only read commands (`read`, `map`, `search`, `menu`, `inspect`); `lav help write` exposes maintain commands (`init`, `apply`, `audit`, `onboard-prompt`, `focus`, `save`, `patch`, `archive`, `inbox`, `promote`, `export`).
- **Adaptive `HANDOFF.md` & 1-call exclusion layer read**: Tiny repos (`<= 6` active non-focus cards, `<= 2500` total body chars, rendered `<= 48` lines & `<= 3200` chars) inline full card bodies right inside `HANDOFF.md` (0 extra read calls). Larger repos use sibling-directory mode (`<= 18` cards) or domain-fold mode (`> 18` cards). The `.restaurant/MENU.md` footer is emitted **only when `.restaurant/MENU.md` actually exists**. Primary filtered read path `lav read --all --exclude-domain <d1,d2>` (also `--domain <name>` / `--exclude <k1,k2>`, default `max_chars=12000`) returns a transparent `Layer Read: returned=... | excluded=... | deferred=...` receipt, a `## Deferred` overflow summary list, and an `Other domains:` footer when `domain` is set.
- **1-call atomic batch write (`lav apply --stdin | --file <path>`)**: One JSON payload commits `cards` (with `supersedes`), `archive`, and `focus` in a single SQLite `BEGIN IMMEDIATE` transaction (rolling back cleanly on any error) with a single `HANDOFF.md` refresh.
- **0-LLM `lav audit` & `lav onboard-prompt`**: Adds `lav audit [--stale-days <n>] [--json]` (active hygiene limit, `unpromoted` delta, `stale_hypotheses`, and soft `waypoints` drift scan skipping binary and `> 256KB` files, max 500 files) and `lav onboard-prompt` (1-shot cold-start onboarding prompt targeting a single `lav apply --stdin` call).
- **Short-lived L1 SQLite gatekeeper (zero `project.json`)**: `.lavatory/.internal/lavatory.sqlite` (Schema `v3`) stores project metadata in the `project_meta` table (legacy `.internal/project.json` auto-migrates and is removed on `init`), so `.lavatory/.internal/` holds **only `lavatory.sqlite` and `lav-engine.mjs`**. Uses per-call connections with `DELETE` journal mode and `busy_timeout = 3000`, eliminating persistent Windows file locks and acting as a physical barrier against vacuum-reading archived or superseded cards.
- **3-tier read funnel & 5-rung lossless degradation**: Adaptive `HANDOFF.md` (`<= 50` lines) → compact `map` / FTS5+CJK `search` → 1-call exclusion layer `read` (or direct `1..5` key read with progressive `<!-- details -->` / `4000`-char slicing and Epistemic Headers). Includes single-slot `focus` overwrite, mandatory `recheck` for `hypothesis`/`negative` notes (`RECHECK_REQUIRED`), and `.lavatory/inbox/` for no-shell agents.
- **Deterministic 0-LLM `promote` to pure-static `.restaurant/`**: `lav promote --dry-run | --apply` converts active promotable non-hypothesis cards into pure-static Markdown (`MENU.md` `<= 60` lines, `concepts/<domain>.md`, `decisions/<key>.md`, `watchouts.md`) with zero scripts and privacy/decoupling lint gates (`ABS_WINDOWS_PATH`, `ABS_POSIX_PATH`, `SECRET_TOKEN`, `SOURCE_LINE_ANCHOR`, `DEEP_RELATIVE_PATH`, `SCRIPT_CONTENT`).
- **Ultra-slim plugin prefix, per-session nudge cooldown & honest host matrix**: Trimmed `plugin/rules/AGENTS.md` (`<= 220` chars / 3 lines), narrowed `PreToolUse` exit-0 soft-nudge matchers (Antigravity `write_file|Write|create_file|save_file`, Claude Code `Write|Edit`), added `md-nudge.mjs` per-session 1-nudge cooldown (`workspace+session` marker in OS temp dir when payload includes session/conversation ID; bypass with `LAVATORY_NUDGE_NO_COOLDOWN=1`), removed fake Codex `plugin_hooks` dependency in favor of pure static lossless fallback, and scoped Phase 2 DSH to native Cordis in-process interception (0 spawn) with a workspace-aware dynamic skill.

### Changed

- **Documentation distilled around the v0.3 core thesis**: Rewrote `README.md`, `docs/architecture.md`, `docs/reference.md`, `docs/restaurant.md`, `docs/hosts.md`, `docs/CONTRIBUTING.md`, `docs/PRIVACY.md`, and `docs/SECURITY.md` to match the two-half architecture, Token-ROI theorem, and zero-script `.restaurant/`. Replaced the four-file `docs/hosts/` directory with concise `docs/hosts.md`.
- **Node.js engine requirement**: Lowered to `>= 22.13` (unflagged built-in `node:sqlite`).

### Removed

- Stripped v0.2.x R1 multi-host session capture hooks, `history_*` forensic tools, heavy 4-host builders, and offline zip bundles from the v0.3 main line. Full v0.2.1 implementation remains preserved at Git tag `0.2.1`. Native DSH Cordis two-plugin architecture is planned for Phase 2.

## [0.2.1] - 2026-12-21

### Fixed

- **DSH 原生 Cordis 插件**：修复 0.2.0 在 DSH 0.3.0-rc.4 上由 `apply` 未声明注入就读取 `ctx.skills` 引发的 `cannot get property "skills" without inject` 与 `1 entry did not activate` 警告。插件顶层不再读取 `ctx.skills`，而是通过 `ctx.inject(['skills'], ...)` 在可选服务可用时于注入的子上下文中注册提供者 `mcp-agent-lavatory`，暴露随包 `lavatory-workflow` 技能（支持 `list`/`get`），并在卸载时释放提供者、事件监听与注入；被动 `session/event` 残差观察器仍保持默认关闭、未获授权时不落盘的 fail-closed 行为（本地注册表、显式 root + 白名单与用户级 fallback 的判定见隐私文档）。
- **DSH 包内 MCP 行与技能文档**：MCP 行优先解析随 profile 安装的同包 `agent-lavatory/launcher.mjs`，用 `process.execPath` 与 `ELECTRON_RUN_AS_NODE: '1'` 启动，解析不到时才回退到 `npx -y agent-lavatory@0.2.1`；保留 `LAVATORY_HISTORY: '1'`、stdio 与原有超时/容错配置。同步 DSH bundle、原生插件与技能文档，明确 DSH MCP 客户端暴露工具与服务器说明但不展示 MCP prompt templates，技能由 `lavatory-workflow` / 提供者 `mcp-agent-lavatory` 承载。
- **根转发模块清理与 exports 兼容**：删除 19 个仅做转发的根目录 `.mjs` 模块，保留根目录可执行入口（`launcher.mjs`、`server.mjs`、`cli.mjs`、`history-cli.mjs`、`residue-cli.mjs`、宿主 hook/生成器入口与 DSH 插件入口）；`package.json` 用精确 `exports` 把原有 19 个 `agent-lavatory/<module>.mjs` 旧根转发路径映射到 `src/core`、`src/history`、`src/capture`、`src/cli`、`src/mcp`、`src/hosts` 下的真实实现，保留原特殊入口，并继承 0.2.0 的 `"./*": "./*"` 通配以兼容其余有效包路径；无后缀旧路径和不存在路径仍不可解析。打包文件清单、离线构建与导入断言随新布局同步。

### Changed

- **首页与用户文档**：README 以仓库根目录残留的 `PLAN.md` / `TODO.md` / 交接报告和换会话场景说明 `.lavatory/` 的用途；DSH 入口优先并固定安装 `agent-lavatory@0.2.1`，通用 MCP 与全局 CLI 使用 `@latest` 并提示用 `lavatory --version` 核对；补充 `lavatory init` 落地项目私有记忆、自动采集默认关闭且需显式授权、不强制调用的边界，详细内容链接 docs。
- **版本与文档**：版本升至 `0.2.1`；`docs/architecture.md`、`docs/reference.md`、`docs/hosts.md`、`docs/restaurant.md` 与安全/隐私文档同步 0.2.1 的 DSH 接入、真实 `src/...` 模块路径、命令与公开菜单边界。各公开文档与 locale 统一说明 R1 捕获的三种门禁（本地注册表、显式 `LAVATORY_ROOT` + 白名单、无本地绑定的用户级白名单 fallback）：`lavatory capture disable` 只撤销本地注册，彻底停用还需移除显式配置或停用 observer/hook，且不删除已捕获数据。仓库根 `.restaurant/` 更新为 revision 2 的 0.2.1 公开对象（文档 version 2、`applies_to.version: "0.2.1"`、`applies_to.commit: "target-version:0.2.1"`、`source: "maintainer"`）；0.2.0 的 revision 1 对象保留在发布标签 `agent-lavatory-v0.2.0`。版本升级与离线检查脚本同步至 `0.2.1`；DSH 文档与 locale 统一固定 0.2.1，不再给出旧固定 `@0.2.0` 安装命令。

## [0.2.0] - 2026-12-21

> Release tag: `agent-lavatory-v0.2.0` (distinct from the historical `v0.8.x` tags).

### Added

- **Restaurant public objects**: Author-maintained static `.restaurant/` objects in standard `lavatory-public/1` format plus read-only preview draft `lavatory-public/1-draft` (`PUBLIC_LEGACY_DRAFT`, always `unverified`, never a publish candidate). Strict manifest validation covers format/project/revision, `applies_to`, `entrypoint`, documents, optional file `evidence` and display-only `official_tool`; unknown fields, duplicate JSON members/keys, BOM/invalid UTF-8, size limits, unsafe paths, symlinks/junctions/hard links, missing files and unreferenced entries are rejected. Evidence freshness maps `fresh`→`current`, `stale`/`unknown`→`pending_review`, no evidence/draft→`unverified`; results are read-only, never a truth verdict and never written back.
- **Private self-description**: `lavatory init` (including repeated init) creates `.lavatory/README.md` only when missing, using exclusive `wx` creation (`0600`); existing regular files/manual edits are preserved and unsafe entries are left untouched. Read commands never create or modify it.
- **Restaurant CLI**: `lavatory restaurant init|list|read|check|status|publish`. `list`/`read`/`check`/`status` read only the public object and never open or create `.lavatory`; `init` writes a standard revision-1 unreviewed skeleton only to an absent/empty target and never overwrites. `publish` is a read-only preview by default, showing the complete candidate, per-key diff, privacy scan and approval digest; writing requires explicit `--apply --confirm-sha256`. The digest binds the canonical target path, current target tree (or absence) and candidate tree, is recomputed under an adjacent exclusive lock, and rejects stale/changed content with `PUBLIC_PREVIEW_MISMATCH`. New targets require candidate revision 1; existing targets require the same project and candidate revision = current + 1. Staged sibling install, backup-based rollback/cleanup, structured CLI/MCP error codes and a heuristic privacy preflight (blocks obvious secrets/paths/tokens but can miss them; human review required) are included. No Git, network, upload, or automatic dependency installation.
- **Read-only public domain for MCP**: Optional `domain: "private" | "published"` on `doc_list` and `doc_read`; omitted/private calls and response shapes are unchanged (no `domain` field). Published reads never include private history/evidence/projects, never create a private store, and reject `version` with `PUBLIC_NOT_PUBLISHED`; write tools and history tools do not accept `domain`. Added the `lavatory_publish` prompt alongside the existing five workflows; it is guidance only and never publishes by itself.
- **Fail-closed missing-store guard (CLI and MCP)**: When a valid local `.lavatory/` binding exists, `.lavatory/local/docs.sqlite` is missing, and `.lavatory/HANDOFF.md` mechanically suggests prior active documents, private-store CLI commands and MCP startup/dynamic-root binding fail closed with `DOCS_DB_MISSING_WITH_SNAPSHOT` instead of silently creating a new empty database or overwriting the snapshot. Read-only `lavatory doctor --json`, restore, and explicit public-domain reads remain available; a clean `lavatory init` and an empty HANDOFF snapshot are not blocked.
- **Publication lock safety and manual recovery guidance**: `restaurant publish --apply` never steals, ages out, or automatically deletes an existing lock. `PUBLIC_PUBLISH_BUSY` names the exact lock file and returns `details.manual_recovery_steps` for human-confirmed inspection and removal. A failed lock release is no longer silent: a successful apply returns `lock_released: false` with `PUBLIC_PUBLISH_LOCK_RELEASE_FAILED` in `warnings` and `lock_release` details, while a failed apply preserves the original error and surfaces the lock-release failure. Foreign locks or other objects not proven to be created by the current run are left untouched.

### Changed

- **Documentation and verification status**: README, `docs/hosts.md`, `docs/reference.md` and `docs/restaurant.md` describe the `0.2.0` release, its fixed-version install/upgrade commands and the public object shipped at the repository root under `.restaurant/`. That object is the standard `lavatory-public/1` revision-1 maintainer object (`applies_to.version: "0.2.0"`, `applies_to.commit` pointing at the `agent-lavatory-v0.2.0` release tag, document `source: "maintainer"`), distributed with both the repository and the npm package. The finalization ran the local targeted tests `test/build-claude.test.mjs`, `test/history-package.test.mjs`, `test/init-cli.test.mjs`, `test/universal-plugin.test.mjs` and `test/mcp-distribution.test.mjs` (34 tests, 34 passed). Historical GitHub Actions run `50616603910` at `b15b379` succeeded 6/6 (Windows/Linux/macOS Node 24, Linux Node current, and Ubuntu/Windows pack clean-install) and remains the prior baseline only: it does not establish `0.2.0` CI results or real enterprise on-prem/offline validation. Privacy/Security docs describe public-object publicity, explicit domains, no automatic copy/backfill, heuristic-scan limits, and the host/model data boundary for local content.
- **Security support policy**: `SECURITY.md` lists the `0.2.x` release line as currently supported with security fixes; `0.2.0` is the current version and older versions are unsupported.
- **Package contents**: npm package contents include the public-object entry files `.restaurant/MENU.md` and `.restaurant/manifest.json` as listed in `files`, shipped from the repository-root standard `lavatory-public/1` maintainer object. `test/` stays excluded from the npm package, and docs refer to repository-only test files as code or pinned Git links.

## [0.1.1] - 2026-12-20

(source version; npm package publish pending — 0.1.0 remains the published npm baseline until release)

### Added

- **S1 — Backup & restore**: `lavatory backup <outDir>` and `lavatory restore <backupDir> <targetDir>` with manifest validation, project-identity matching, preview-first restore (`--apply` required), optional residue inclusion (`--include-residue`), and symlink/path-escape guards.
- **S2 — Allowlist diagnostics & support bundle**: structured diagnostics logging and `lavatory support-bundle [--preview] [--apply]` producing an opt-in, anonymous-by-default bundle with allowlisted fields only, preview SHA-256 confirmation, and automatic redaction of secrets and local paths.
- **S3 — Storage inspection & fault/endurance checks**: `lavatory storage <status|inspect> [--json]` read-only storage inspection plus fault-injection and endurance check scripts (`node scripts/endurance-check.mjs` and the test suite).
- **S4 — Onboarding UX**: improved first-run onboarding flows, including `lavatory init --preview-guide`, `--write-guide`, and `--remove-guide` idempotent entry-point guidance, clearer `lavatory doctor --json` guidance, and the `lavatory_onboard` workflow prompt.
- **S5 — CI & offline bundle**: GitHub Actions CI workflow, deterministic host-asset sync check (`node scripts/sync-host-assets.mjs --check`), and self-contained offline bundle build/installer with SHA-256 manifest verification (`node scripts/build-offline-bundle.mjs --out <dir>`).

### Changed

- Hardened redaction in `lavatory share` and `lavatory support-bundle`; outputs remain best-effort masked and require human review before sharing.
- Expanded documentation for local-only storage, privacy boundaries, and contributor checks.

### Fixed

- Corrected and tightened path-escape and symlink rejection behavior across storage, backup/restore, and support-bundle output handling.

## [0.1.0]

### Added

- Initial `agent-lavatory` release: local project companion document MCP server with `.lavatory/` per-project storage, five `doc_*` MCP tools, workflow prompts, and read-only `HANDOFF.md` refresh.
- Optional R1 deterministic session residue capture and R2 read-only history/evidence tools (opt-in).
- `lavatory` CLI with `init`, `doctor`, `share`, `export`, `capture`, and `import-legacy` commands.
- Host integrations and generated assets for Antigravity, Claude Code, Codex, and DSH.

[Unreleased]: https://github.com/Stormlittleliu/agent-lavatory/compare/agent-lavatory-v0.2.0...main
[0.2.1]: https://github.com/Stormlittleliu/agent-lavatory/compare/agent-lavatory-v0.2.0...main
[0.2.0]: https://github.com/Stormlittleliu/agent-lavatory/compare/agent-lavatory-v0.1.0...agent-lavatory-v0.2.0
[0.1.1]: https://github.com/Stormlittleliu/agent-lavatory/compare/agent-lavatory-v0.1.0...main
[0.1.0]: https://github.com/Stormlittleliu/agent-lavatory/tree/agent-lavatory-v0.1.0
