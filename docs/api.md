# API 与内部协议参考

> 适用基线：`0.4.2`（本次目标版本，固定安装 `npm install -g agent-lavatory@0.4.2`，本地 `.tgz` 离线包仍可保留；`ENGINE_VERSION='0.4.2'`，`SCHEMA_VERSION=3`，要求 Node.js `>= 24.15.0` 且内置 `node:sqlite` 含 FTS5，及 Git）。本文区分**外部契约**与**内部约定**；完整 CLI 命令表见 [参考手册](reference.md)。

## 1. 接口边界与非承诺功能

| 层级 | 入口 / 导出 | 定位 | 稳定性 |
| :--- | :--- | :--- | :--- |
| **外部 CLI** | `lavatory` / `node .lavatory/tools/lav.mjs` | 本地离线入口（`--workspace <dir>`、`--json`） | 对外契约 |
| **外部 MCP（可选）** | `src/mcp/server.mjs`（经 `launcher.mjs` stdio） | 默认 `readonly`（3 工具）；显式 `full`（5 工具） | 对外契约 |
| **核心引擎** | `agent-lavatory/engine`（`src/core/lav-engine.mjs`） | 单文件零外部依赖，仅用 `node:*`，可下沉至 `.lavatory/.internal/` | 内部核心，CLI/MCP 共用 |
| **内部协议与观察** | `src/core/passive-contract.mjs`、`src/features/hit-notice.mjs`、`src/hosts/passive-protocol.mjs`、`src/core/passive.mjs`、`src/core/passive-policy.mjs`、`src/hosts/dsh-plugin.mjs` | 共享宿主表/键校验、一次性命中提示、宿主事件归一化、路径索引、消费作用域与 DSH 影子观察 | **内部约定**，非公共 SDK |

**非承诺功能**：无自动会话历史采集，无 `history_*` 或旧完整正文快照，无自动上下文注入，无云同步，无遥测上传，无独立语言 SDK。

**版本号语义**：卡片 `version` / `[vN]` 用于乐观并发锁（`expected_version`）与被动观察去重（`key@version` 标识），不是历史正文回放或新鲜度标记。

## 2. 外部 CLI / MCP / 核心引擎契约

### 2.1 核心引擎（`agent-lavatory/engine`）

`package.json` 导出 `"./engine": "./src/core/lav-engine.mjs"`；核心函数返回值与 CLI `--json` 字段近似但不保证一一对应。

| 类别 | 主要导出 | 要点 |
| :--- | :--- | :--- |
| 读侧 | `readMap`、`searchCards`、`readCards`、`readPublicMenu`、`inspectWorkspace`、`readPassiveSnapshot` | 全程 `{ readOnly: true }`，不建库。`readCards` 支持 `keys`（`1..5`）、`all`、`domain`、`category`、`excludeKeys`/`excludeDomains`/`excludeCategories`、`full`（默认 `false`）、`maxChars`（`1000..100000`，默认 `12000`）。`readPassiveSnapshot` 仅返回 `{ ok: true, workspace, cards: [{ key, version, waypoints, status, category }] }`，不读正文。 |
| 写侧 | `initWorkspace`、`setFocus`、`applyBatch`、`saveCard`、`jotNote`、`patchCard`、`archiveCard` | 仅在已初始化且预检通过时写入（`initWorkspace` 除外）。`saveCard` 要求非负整数 `expectedVersion`（`0` 新建）；`patchCard`/`archiveCard` 要求正整数 `expectedVersion >= 1`。`applyBatch` 单事务校验 `{ focus?, cards?, archive?, strict? }`。 |
| 投影/维护 | `rebuildWorkspace`、`renderHandoff`、`promoteRestaurant`、`auditWorkspace`、`prepWorkspace`、`exportMarkdown`、`listInbox`、`readInboxItem`、`clearInboxItem`、`resolveWorkspace`、`runEngineCli` | `promoteRestaurant` 默认 `apply=false`（干跑）。`auditWorkspace` 默认 `staleDays=14`。`exportMarkdown` 仅允许输出到 `.lavatory/` 之外的绝对目录。 |

注：`show`（`--json`/`--html`/`--open`）由 `src/cli/show*.mjs` 提供，不在薄垫片或 MCP 中；`launcher.mjs` 支持前置 `--workspace` 与 `--json`（含 `--json=true`/`--json=false`）路由至 CLI（包括 `show`），但 `show` 仅接受裸 `--json`（不接受 `=` 值），普通命令如 `map --json=false` 输出文本。`doctor --json` 仅返回固定脱敏字段（`ok`、`version`、`engine_version`、`project_engine_version`、`schema_version`、`node_version`、`initialized`、`git_privacy`、`handoff`）；`ok:true` 只表示诊断完成。

**`setup` 入口契约**：`lavatory setup --workspace "<现存Git根绝对路径>" --json`（可信源码可用 `node src/cli/cli.mjs` 代替 `lavatory`；要求 Node.js `>= 24.15.0` 内置 FTS5 及 Git）。仅安装项目本地记忆，不改 MCP 或 Hook；目标已存在记忆库时严格核验且不覆盖，旧库需另行备份升级。失败时停止写入并保留现场，可回退用 `lavatory doctor --json` 核验后按既有 `init` 或备份升级流程处理。

### 2.2 MCP 工具与单项目边界

启动优先级：`--mode` > `LAVATORY_MODE` > `readonly`；项目根优先级：`--workspace` > `LAVATORY_WORKSPACE` > 启动 `cwd`。非空 `LAVATORY_WORKSPACES` 已废弃，启动即拒绝。

**`--client-root` 契约（默认未传不改变任何行为）**：AGY 专用 `plugin/mcp_config.json` 增加 `--client-root` 并保持 `--mode readonly`；`plugin/.mcp.json` 与其他宿主不改。显式 `--workspace` 或非空 `LAVATORY_WORKSPACE` 优先并跳过 roots 请求（宿主显式 `workspace` 或会话级环境可兜底）。启用 `--client-root` 且未显式指定根时仅允许 `readonly`，首次工具请求时通过 SDK `server.server.listRoots` 获取唯一合法本地绝对 `file` URI 工作区（禁止远程、UNC、非 `file`、无根、多根），严格验证/规范化并固定单项目；不得回退 `cwd`、不得自动 `init`、不得由工具参数选根；后续工具 `workspace` 仍仅作断言。启动发现前忽略 roots 变更通知，发现中及绑定后拒绝切换（永久拒绝并提示重连）。获取/校验失败或已失效时返回工具 `isError: true` 并带 `WORKSPACE_UNAVAILABLE`（`workspace` 断言错误继续 `WORKSPACE_MISMATCH`）。

所有工具使用严格 Zod schema（`.strict()`，拒绝未知键）。可选 `workspace` 参数**仅作精确绝对路径断言**：核对启动路径或规范 `realpath`，不匹配即返回 `WORKSPACE_MISMATCH`，绝不回退或初始化错误目录。

| 工具 | 模式 | 必填 / 关键入参 | 读写与边界 |
| :--- | :--- | :--- | :--- |
| `lav_map` | `readonly` / `full` | `{ workspace?, domain?, category?, include_all? }` | 只读，永不建库 |
| `lav_search` | `readonly` / `full` | `{ workspace?, query, domain?, limit? }` | 只读；FTS5 优先，CJK 回退 `LIKE` |
| `lav_read` | `readonly` / `full` | `{ workspace?, keys?, all?, domain?, category?, exclude_*, max_chars?, full?, public_menu? }` | 只读；`public_menu=true` 读 `.restaurant/MENU.md` |
| `lav_write` | 仅 `full` | `{ workspace?, action: 'save'\|'patch'\|'archive', key, expected_version?, ... }` | 永不自动建库；各动作对 `expected_version` 要求见 2.3 |
| `lav_focus` | 仅 `full` | `{ workspace?, summary, body?, next_steps?, expected_version? }` | 更新单槽 `current` 焦点并刷新 `HANDOFF.md` |

成功返回 `{ content: [{ type: 'text', text }] }`。CLI `read` 与 MCP `lav_read` 完整结果本已含 `key`/`status`/`vN`，可直接带版本写入，冲突时重读；`show` 与索引摘要不是完整卡。需区分两类失败：**schema 校验错误**（MCP 协议层 Zod `.strict()` 拦截未知键或类型/范围不符，直接拒收且不进入引擎）与**业务 `ERROR`**（引擎返回 `{ ok: false, code, message, ... }` 后封装为 `{ content: [{ type: 'text', text }], isError: true }`，`text` 为 `ERROR <CODE>: <message>`，有值时附 `(current_version=...)` 或 `(missing=...)`）。`NOT_INITIALIZED` 会额外提示核对项目根或改用 `--workspace`。

### 2.3 `expected_version` 必填性与 `patch` 参数差异

- **`save`**：引擎要求非负整数 `expectedVersion`（`0` 新建，当前版本更新）。MCP `lav_write` 缺省按 `expected_version ?? 0` 处理；CLI `save` 默认 `--expected-version 0`。已有同名普通卡时传 `0` 会返回 `VERSION_CONFLICT`（不自动覆盖）。
- **`patch`**：**`expected_version` 实际必填且须为正整数（`>= 1`）**。MCP 为共用 schema 将其标为可选，但会原样传给引擎；缺省或 `< 1` 将返回 `INVALID_INPUT`。
- **`archive`**：**`expected_version` 实际必填且须为正整数（`>= 1`）**，规则同 `patch`。
- **`focus`**：`expected_version`（`>= 0`）可选。传入时校验冲突（失败返回 `VERSION_CONFLICT`）；省略时最后写入者胜。
- **`applyBatch`**：`cards[]` 缺省按 `expectedVersion ?? expected_version ?? 0`；`archive[]` 必填正整数 `expectedVersion >= 1`；`focus` 可选 `expectedVersion >= 0`。
- **`patch` 行为** 针对已有 `active` 卡片且版本须为正整数，成功后递增一次，既有正文补丁权限保持不变，不改 Schema、工具数或权限。
  - 摘要单改 仅限普通卡（排除 `current`/`focus`），在两正文参数均缺省且传入有效 `summary`（单行归一化后 1–120 字符）时仅更新摘要，沿用现有事务、索引和投影并保持正文与其余元数据不变。
  - 正文修改 须提供非空且唯一匹配的 `old_text`（CLI `--old`），替换照旧并可同步传 `summary`（省略则保留原摘要），显式空串 `new_text`（CLI `--new=`）删除唯一命中且可与摘要同传。
  - 兼容风险 无目标、只有新文本、旧文本加摘要缺新文本、裸 `--old`/`--new`（缺值）、空 `old_text` 及无值或空摘要均返回 `INVALID_INPUT` 并保持零变化（避免误删），`old_text`、`new_text` 含 NUL 或孤立代理项以及既存含 NUL 的正文同样拒绝补丁（`INVALID_INPUT`），以防截断正文或拆坏 emoji 并避免覆盖旧数据（旧数据不自动迁移），过期版本返回 `VERSION_CONFLICT`，非 `active` 返回 `PATCH_NOT_ACTIVE`。无摘要且仅传旧文本时，CLI/MCP 仍保留隐式删除，直接调用引擎则拒绝。

### 2.4 错误处理、投影失败与 Focus UTC

引擎业务错误返回 `{ ok: false, code, message, ... }`（CLI 退出码 `1`）；MCP 层入参校验失败属 schema 校验错误，不返回下述业务错误码。常见处理策略如下：

| 类别 | 典型错误码 | 处理方式 |
| :--- | :--- | :--- |
| 未初始化 / 项目不匹配 | `NOT_INITIALIZED`、`WORKSPACE_MISMATCH`、`WORKSPACE_UNAVAILABLE` | 核对目标项目根；`WORKSPACE_UNAVAILABLE` 需检查 roots（或提示重连），宿主显式 `workspace`/会话环境可兜底；勿误初始化其他目录 |
| 版本冲突 / 需复核 | `VERSION_CONFLICT`（附 `current_version`）、`RECHECK_REQUIRED` | 重读最新卡片与版本后再提交，禁止盲目覆盖 |
| 参数 / 补丁错误 | `INVALID_INPUT`、`NOT_FOUND`、`PATCH_NOT_ACTIVE`、`PATCH_NOT_FOUND`、`PATCH_AMBIGUOUS`、`JOT_ARCHIVED` / `JOT_COLLISION` | 修正入参（如 `old_text` 唯一非空、正整数 `expected_version`）或确认目标卡状态 |
| 质量 / 晋升门禁 | `QUALITY_GATE_FAILED`（附 `findings[]`）、`PROMOTE_LINT_FAILED` | 按 `findings[]` 修复内容后再试 |
| Schema / 引擎不兼容 | `SCHEMA_VERSION_TOO_NEW` / `UNSUPPORTED` / `INVALID`、`SCHEMA_DB_UNREADABLE` / `READBACK_FAILED`、`LEGACY_PROJECT_JSON_*`、`ENGINE_DOWNGRADE_BLOCKED` / `VERSION_UNKNOWN` / `SHIM_CUSTOMIZED`、`SQLITE_FTS5_UNAVAILABLE` | **立即停写**；升级 CLI、排查数据库或环境，勿强制降级覆盖 |
| 越界 / 隐私安全 | `PRIVATE_PATH_UNSAFE`、`GIT_PRIVACY_UNSAFE` | **直接拒绝**，移除越界路径或敏感内容后再操作 |
| 初始化锁竞争 | `INIT_LOCK_BUSY`（附 `retryable: true`） | 确认无并发 `init` 进程后重试或手动清理 `.init.lock` |
| 未知命令 / 内部异常 | `UNKNOWN_COMMAND`、`ENGINE_ERROR` | 检查调用参数与运行环境 |

- **写入已提交但投影失败（不得重试写入）**：写事务成功后若 `HANDOFF.md` / 视图刷新失败，写函数仍返回 `{ ok: true, ..., committed: true, projection_warning: 'HANDOFF_REFRESH_FAILED' }`（CLI 退出码 `0`；MCP 在文本后追加 `WARNING: committed=true; do not retry (已提交，勿重试)`）。**禁止重试写入**，改用 `lavatory rebuild --json` 重建投影。
- **直接调用 `rebuild` / `renderHandoff` 失败**：返回 `{ ok: false, code: 'HANDOFF_REFRESH_FAILED', committed: true, projection_warning: 'HANDOFF_REFRESH_FAILED' }`。
- **保留键与冲突**：`current` 为焦点保留 key，普通卡禁止使用，且不可被归档或 `supersedes`；`apply` 同批最多允许一次焦点写入。
- **Focus UTC 戳**：内部私有函数 `formatFocusStamp`（未导出）仅对严格匹配 ISO-8601（带 `Z` 或 `±HH:mm`）且日历合法的 `updated_at` 格式化为 `[vN · YYYY-MM-DD HH:mm UTC]`；缺失或非法时仅输出 `[vN]`。

## 3. 降级、过时视图与隐私边界

- **静态视图可能过时**：`HANDOFF.md`、`views/*.md`、`show --html`/`--open` 与 `.restaurant/` 均为派生/静态视图。最终事实以源码、测试与私有 SQLite 为准；投影异常时执行 `rebuild`。
- **常见拒写与降级**：下沉引擎高于当前 CLI 时 `init` 返回 `ENGINE_DOWNGRADE_BLOCKED`；内置 SQLite 缺 FTS5 时 `init` 在落盘前返回 `SQLITE_FTS5_UNAVAILABLE`；存在 `.init.lock` 时返回 `INIT_LOCK_BUSY`（确认无进程后手动删除）；非 Git 目录 `doctor` 报 `not_git` 但可正常使用。
- **成本与隐私**：CLI/薄垫片与引擎全程离线、零额外模型调用。`.gitignore` 仅防误提交，不是加密或访问控制。禁止在卡片中写入密钥/令牌，禁止 Agent 直接读取 `.lavatory/.internal/`。

## 4. 内部协议与被动观察模块

以下模块已集成，仅用于仓库内部协作，不作为外部公共 SDK：

| `host` | `observation` | `preview` | `delivery` | `normalize` / `preview` 行为 |
| :--- | :--- | :--- | :--- | :--- |
| `claude` | `batch` | `hook` | `unsupported` | `PostToolBatch` 批量 `tool_calls[]`（`session_id`/`agent_id`）；预览输出 `{ hookSpecificOutput }` |
| `codex` | `single` | `hook` | `unsupported` | `PostToolUse` 单调用（含 `apply_patch` 的 `tool_input.command`）；预览输出 `{ hookSpecificOutput }` |
| `gemini` | `single` | `hook` | `unsupported` | `AfterTool` 单调用；预览输出 `{ hookSpecificOutput }` |
| `antigravity` | `single` | `additional_context` | `unsupported` | `PostToolUse` 单调用；预览输出 `{ additional_context }` |
| `dsh` | `single` | `unsupported` | `unsupported` | 无 `hook_event_name`，字段为 `sid`/`agent`（含 `apply_patch` 的 `tool_input.input`）；`preview('dsh', ...)` 返回 `null` |
| 其他/未知 | `unsupported` | `unsupported` | `unsupported` | `normalize` 与 `preview` 均返回 `null` |

> 软提醒时机与验证边界：Claude/Codex 仍使用 `PreToolUse`（Codex 已实测单目标 `apply_patch` 新增文件）；AGY 新版原生 `PostToolUse` 仅在成功写入临时 `.md` 且结果非空时附加一行并保留原文（旧 pre `reason` 不等于模型收到）；Windows AGY CLI `1.6.6` `--no-server` 源码版已实测开启 `md-nudge` 后真实 `write_file` 模型逐字收到提示且正式 `README-*.md` 静默（仅确认 CLI 链，不宣称桌面或全宿主）。

- **`src/hosts/passive-protocol.mjs`**：导出 `describePassiveHost(host)`、`normalize(host, payload)`、`preview(host, hit)`。`describePassiveHost` 返回冻结对象 `{ observation, preview, delivery }`，仅描述编解码能力，不代表宿主已安装或启用。
- **`src/core/passive.mjs`**：导出 `createPathIndex({ root, cards })`、`offerContext(index, policy, event, options)`、`createConsumptionScope()`、`createMatcher({ root, cards })`。
  - **`createPathIndex`**：返回 `{ match }`；`match(event)` **无副作用**（仅做路径匹配，不改写去重或预算状态）。
  - **`offerContext(index, policy, event, options)`**：仅投影 `{ key, version }` 或 `null`，要求 `key` 匹配小写 `SAFE_KEY_RE`（`/^[a-z0-9][a-z0-9._-]{0,79}$/`）且 `version` 为正整数；`index.match` / `policy.decide` 抛错会**向外传播**。
  - **`createConsumptionScope()`**：内置默认 `createPolicy()`，返回 `{ offer, stats, timing, noteSnapshotMiss, close }`。
    - **作用域与去重**：一个 scope 仅对应一个项目，须单独新建；事件按 `[host, sid, agent]` 区分会话。`offer` 默认计入预算与去重（当前实现为每个保留会话最多 2 次，属策略细节而非契约承诺）；传 `{ commit: false }` 仅做预演，不提交去重、预算或时序状态。
    - **关闭语义**：`close()` 幂等清空状态；关闭后 `offer` 恒返回 `null`、`noteSnapshotMiss()` 无效，`stats()`/`timing()` 返回归零结果。
  - **`createMatcher({ root, cards })`**：兼容封装，仅返回 `{ consume, match }`（不含 `close`/`stats`/`timing`）；`consume(event)` 吞错并返回 `null`。
- **`src/hosts/dsh-plugin.mjs`**：直接导入 `createPathIndex`、`createConsumptionScope` 与 `normalize`。每次 `apply` 读取一次 `hostFeatures(workspace, overrides)` 并持有单个消费作用域（跨越快照索引刷新）；全链路属**非交付**观察（`delivery: 'unsupported'`），绝不注入上下文或修改工具结果。不假设外部宿主已接入。
  - **注册条件**：仅当 `ctx && typeof ctx.on === 'function'`、解析后 `dsh-shadow` 为 `true`（显式 `config.shadow` 覆盖文件配置）且 `config.workspace` 为绝对路径（非空、不含 `\0`）时才注册监听；注册抛错时静默调用 `dispose()` 关闭并计入 `errors`。
  - **`hitNotice` 提示**：仅当解析后 `dsh-hit-notice` 为 `true`（显式 `config.hitNotice` 覆盖文件配置）、实际命中且 `process.stderr.isTTY === true`（`stderr.write` 可用）时输出，每次 `apply` 最多一次。
  - **`dispose()` 与 `dispose.stats()`**：`dispose()` 先留存 `timing()` 快照再调用 `scope.close()` 清空 scope；随后 `dispose.stats()` 中去重规模（`dedupSize`/`dedupSessions`）归零，但保留 `timing()` 快照及累计 `hits`/`duplicates`/`capped`/`cards`/`lastHit` 等字段。

### 4.1 内部协议契约与命中提示（无 SDK / 无加载器）

以下两个模块用于解耦共享协议数据与内置命中提示，不改变外部 CLI/MCP 接口，不引入公共 SDK 或动态加载器：

| 模块 | 导出签名 | 契约与失效语义 |
| :--- | :--- | :--- |
| `src/core/passive-contract.mjs` | `getHostDescriptor(host) -> frozen descriptor \| null`<br>`isPassiveKey(key) -> boolean`<br>`normalizeActor(event) -> { host, sid, agent } \| null` | **零依赖**共享协议数据，维护**唯一宿主表**（5 宿主：`claude`、`codex`、`gemini`、`antigravity`、`dsh`）。未知宿主返回 `null`（核心拒绝未知宿主）。`isPassiveKey` 按小写安全键规则校验（`/^[a-z0-9][a-z0-9._-]{0,79}$/`）；`src/hosts/passive-protocol.mjs` 的 `preview(host, hit)` **独立保留**大写兼容校验（`/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/`），不与核心键校验混用。`normalizeActor(event)` 按 `host`、`sid`、`agent`（缺省 `'main'`）区分调用方；ID 拒绝控制字符、执行 `trim` 且**原长最多 `512`**（`src/hosts/passive-protocol.mjs` 宿主协议层另有 `trim` 后 `256` 长度限制）。 |
| `src/features/hit-notice.mjs` | `createHitNotice({ enabled, emit }) -> () => void` | 返回**无参**通知函数。仅当 `enabled === true`（严格布尔）且 `emit` 为函数时，调用 `emit(固定消息含换行)`，**绝不传入卡片内容、`key`、`version` 或路径**。`emit` **仅支持同步**，不等待 `Promise` 或处理异步拒绝。失效与并发语义：<br>1. `emit` 同步返回 `false` 表示输出通道不可用，**不消耗**唯一额度，后续命中可再试；<br>2. 其他返回值（如 `undefined`、`true`、对象/`Promise`）或**同步抛出异常**均**消耗一次**，后续调用不再触发；<br>3. **防重入**：`emit` 执行期间的嵌套调用直接忽略；<br>4. `enabled !== true` 或 `emit` 不可用时静默无操作。 |

- **DSH 职责边界**：`src/hosts/dsh-plugin.mjs` 负责检测 TTY 与 `process.stderr.write` 并构造 `emit`，以及在 `apply` 注册与 `dispose()` 销毁周期内管理该提示器；`hit-notice.mjs` 本身不直接访问 `process.stderr` 或宿主上下文。
- **回归测试命令**：`node --test test/hosts/hit-notice.test.mjs test/hosts/passive-contract.test.mjs`

### 4.2 实验功能开关接口与依赖方向

以下模块用于读写四键开关（`md-nudge`、`dsh-shadow`、`dsh-prefetch`、`dsh-hit-notice`，默认全 `false`），配置文件格式为 `{ version: 1, features: { [key]: boolean } }`，无键即继承；正式 npm 旧包不支持。

| 模块 | 主要导出 | 职责与异常语义 |
| :--- | :--- | :--- |
| `plugin/feature-settings.mjs` | `FEATURE_KEYS`（冻结数组）、`settingsPath(scope, root)`、`readSettings(scope, root)`、`hasProject(root)`、`resolveFeatures(root, overrides={})`、`hostFeatures(root, overrides={})` | 只读、零外部依赖。`scope` 为 `'global' \| 'local'`；`root` 为绝对路径或 `null`（`null` 时跳过项目）。`hasProject` 仅认非链接目录且存在普通非链接 `HANDOFF.md`（不向上搜）。`readSettings` 缺文件返回 `{}`，路径不安全/损坏/版本不支持时抛错。`resolveFeatures` 返回按键索引的 `{ enabled, source }`（`'host' > 'local' > 'global' > 'default'`），损坏抛错；`hostFeatures` 读取异常时仅保留显式 `host` 布尔值、其余关闭。 |
| `src/cli/feature-store.mjs` | 同步 `updateFeatures(scope, root, action, keys)` | `action` 为 `'enable' \| 'disable' \| 'reset'`，原子修改指定层配置文件。 |
| `src/cli/features.mjs` | 同步 `runFeatures(argv, { commandIndex })` | `argv` 为去掉 `node` 与脚本的完整参数（含 `features`），返回退出码；全局写回读仅含 `global` 层，不声称看到外部宿主进程。 |

- **依赖方向**：`plugin/hooks/md-nudge.mjs` 可选动态读取同包 `plugin/feature-settings.mjs`；`src/hosts/dsh-plugin.mjs` 在每次 `apply` 时调用 `hostFeatures` 读一次；核心引擎 `src/core/lav-engine.mjs` 不依赖开关模块。

## 5. 纯内存可运行示例

以下为本文唯一 `js` 代码围栏，直接相对导入真实模块，纯内存运行、零文件写入。在仓库根保存为临时 `.mjs` 后执行 `node <file>.mjs`，或通过 `node --input-type=module` 传入执行。

```js
import assert from 'node:assert/strict';
import { createPathIndex, createConsumptionScope } from './src/core/passive.mjs';
import { describePassiveHost, normalize } from './src/hosts/passive-protocol.mjs';

assert.deepEqual(describePassiveHost('dsh'), {
  observation: 'single',
  preview: 'unsupported',
  delivery: 'unsupported',
});

const root = '/repo';
const event = normalize('dsh', {
  sid: 's1',
  agent: 'main',
  cwd: root,
  tool_name: 'read_file',
  tool_input: { path: 'src/core/passive.mjs' },
});
assert.deepEqual(event, {
  host: 'dsh',
  sid: 's1',
  agent: 'main',
  cwd: root,
  paths: ['src/core/passive.mjs'],
});

const index = createPathIndex({
  root,
  cards: [{ key: 'core-api', version: 2, status: 'active', category: 'concept', waypoints: ['src/core/'] }],
});
const scope = createConsumptionScope();

assert.deepEqual(scope.offer(index, event, { epoch: 1 }), { key: 'core-api', version: 2 });
assert.equal(scope.offer(index, event, { epoch: 2 }), null);
assert.equal(scope.stats().duplicates, 1);

scope.close();
scope.close();
scope.noteSnapshotMiss();
assert.equal(scope.offer(index, event, { epoch: 3 }), null);
assert.equal(scope.stats().dedupSize, 0);
assert.equal(scope.stats().duplicates, 0);
assert.equal(scope.timing().snapshotMisses, 0);
```

## 6. 同改同测维护规则

1. 修改 CLI、MCP schema/工具、引擎字段或错误码时，须同步更新 `docs/api.md`、`docs/reference.md`、`docs/CHANGELOG.md` 及对应测试。
2. 修改 `passive-contract.mjs`、`hit-notice.mjs`、`passive-protocol.mjs`、`passive.mjs` 或 `dsh-plugin.mjs` 时，须同步更新第 4 节表格、第 4.1 节契约、第 5 节示例与 `test/hosts/passive-*.test.mjs`。
3. `src/core/lav-engine.mjs` 严禁引入非 `node:*` 依赖。
