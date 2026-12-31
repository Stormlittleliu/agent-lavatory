# 参考手册（CLI / MCP / 错误码 / 目录布局）

> 适用版本：**`0.4.2`**（本次目标版本；固定安装 `npm install -g agent-lavatory@0.4.2`，本地 `.tgz` 离线包仍可保留用于离线安装与历史对比，见 [宿主接入](hosts.md)）。请以本地已安装的离线 CLI（`lavatory`）或项目内薄垫片使用。Schema **`v3` 不变**（`SCHEMA_VERSION=3`），引擎常量 `ENGINE_VERSION='0.4.2'`，要求 **Node.js >= 24.15.0**（内置 `node:sqlite` 含 FTS5）及 Git；Node `22.13.0` 官方 Windows 构建不含 FTS5，实测 `init` 失败。
> 实际 CLI 命令是 `lavatory`（不是 `lav`）；项目内薄垫片是 `node .lavatory/tools/lav.mjs`。两者均支持 `--workspace <dir>` 与 `--json`；`lavatory --version` 显示包版本，用 `node .lavatory/tools/lav.mjs --version` 核对项目实际使用的引擎版本。已有项目可能仍在使用旧引擎，本文的焦点时间标记等新行为以 `0.4.2` 引擎为准。已安装的 CLI 与薄垫片均在本地离线运行，不调用额外模型，也不提供自动会话历史采集或自动上下文/提示注入；首次离线安装本地包仍依赖本机 npm 缓存已有依赖。安装、只读/写入切换、卸载、备份恢复与脱敏反馈见 [宿主接入](hosts.md)。

## 1. CLI 命令参考

私有记忆在 `.lavatory/`，正式文档留在仓库，公开静态 `.restaurant/` 单独纳入 Git；三者不要混用或复制私有库。`lavatory` 默认只读命令，维护命令见 `lavatory help write`。

**如何判断焦点的新旧**：`HANDOFF.md`、`map` 和 `read --all` 的文本输出在展示焦点摘要时附上版本与更新时间，例如 `[v2 · 2025-11-20 03:14 UTC]`。时间缺失或无效时只显示有效版本。更新普通卡片不会刷新焦点时间。若与当前代码有出入，先核对工作区，再决定是否更新焦点。

### 本地检视（`0.4.2`）

`show` 在 `0.4.2` CLI 中提供，不在历史版本 `0.4.1` 包、项目薄垫片（`node .lavatory/tools/lav.mjs`）或 MCP 中。用法：`lavatory show [--workspace <dir>] [--json | --html | --open]`（可信源码下可用 `node src/cli/cli.mjs show ...`）。

- 默认输出中文终端摘要与回执；`--json`、`--html` 与 `--open` 互斥，`--json`/`--html` 成功时只向 stdout 输出，出错时退出码非 0。
- `--html` 与 `--open` 生成的都是一次性只读快照，包含卡片摘要等私有内容，不会自动更新，请勿提交或分享。`--open` 会把快照写入仓库外私有临时文件并尝试打开，该临时文件**不会自动删除**，需手动管理清理；若打开失败，请检查提示的文件路径并手动打开或删除。
- 计数：`active` 是当前有效卡（含 `focus`），`archived`/`superseded` 是归档/已替代数，`updated` 是版本号大于 1 的有效卡数，`decisions` 是有效决策卡数。
- 统计口径与核验命令（仅在存在有效卡的正常结果展示）：终端与 HTML 展示「首版」「多版本」「领域分布」，均仅基于当前有效卡（`active`）即时汇总——正安全整数 `version=1` 计为「首版」，`version>1` 计为「多版本」，其余计为未知；领域缺省归入「未分域」，按 `total` 降序再按领域名码元升序排列，最近更新取组内 UTC `YYYY-MM-DD` 或 `null`。该汇总**不推断本轮变化或增长，不是历史追踪，也不代表采纳**。HTML 展开单卡仅对严格符合 `/^[a-z0-9][a-z0-9._-]{0,79}$/` 的原始 `key` 与正安全整数版本给出 `lavatory read <KEY>` 核验命令及 `status=active` / `vN` 对照说明（不声称已读）；实际核验可执行 `lavatory read <KEY> --json`（如安装后自检 `scripts/verify-installed.mjs` 复用的 `jot` 独立工作区对照流程）。
- 提示：`focus_version` 表示焦点摘要提到的版本与项目 `package.json` 版本不一致；`promotion_gap` 表示公开版本落后于本地版本；`missing_file` 仅对有效卡 `summary` 中反引号包围的明确 `./dir/file.ext` 相对文件作保守提示。所有提示均只记录现状，仅供复制复核与人类决策，不代表自动结论、实际读取次数或节约量；变更后需重新生成快照。

直接生成并打开本地快照：

```sh
node src/cli/cli.mjs show --open
```

#### 后补验证路径指引（F07）

无新命令、无自动注入。仅在授权维护且已有明确依据时，才在**普通卡**摘要中可选补一个用单反引号包住的项目内相对路径（如 `` `./src/file.ext` ``）；拒绝越界路径、绝对路径与符号链接，不额外扫描仓库，也不为触发检查而改 `waypoints`。该路径只作 `missing_file` 复核提示：失效不改历史、保留原意，摘要超过 `120` 个 UTF-16 代码单元时跳过补写。越界文本不会变成可检查文件；普通文本仍可正常保存；修改摘要会影响全文搜索（FTS5）。旧版 `0.4.1` 薄垫片（`node .lavatory/tools/lav.mjs`）不能假定支持该流程。

以下 PowerShell 示例使用单引号保护反引号，执行前将示例版本 `2` 替换为 `read` 实际返回的版本号；若遇 `VERSION_CONFLICT` 须重读后再提交：

```powershell
node src/cli/cli.mjs read auth-policy --full --json
node src/cli/cli.mjs patch --key auth-policy --expected-version 2 --summary '收紧会话校验 `./src/auth.mjs`' --json
node src/cli/cli.mjs show --json
```

### 读取相位（默认 `lavatory --help`）

| 命令 | 语法 | 说明 |
| :--- | :--- | :--- |
| `read`（排除层读，首选） | `lavatory read --all [--exclude-domain <d1,d2>] [--exclude <k1,k2>] [--exclude-category <c1,c2>] [--max-chars <n>] [--full] [--json]` 或 `lavatory read --domain <name> ...` | 1-call 排除层读，默认 `max_chars=12000`（范围 `1000..100000`），返回 `Layer Read: returned=X/Y cards \| focus=1\|0 \| excluded=... \| deferred=...` 回执；超预算条目列在 `## Deferred`，指定 `--domain` 时附 `Other domains:` |
| `read`（按 key 精读） | `lavatory read <key...> [--full] [--json]` | 批量精读 `1..5` 篇卡片，默认在 `<!-- details -->` 或 `4000` 字符处截断 |
| `map` | `lavatory map [--domain <name>] [--category <cat>] [--all] [--json]` | 项目地图；默认隐藏 `archived`/`superseded`/`focus`，底部显示 `cards=N \| focus=1\|0 \| archived=M \| superseded=S` |
| `search` | `lavatory search <query> [--domain <name>] [--limit <n>] [--json]` | FTS5 检索（CJK 自动回退 `LIKE`），只返回片段，默认 `limit=12`（`1..50`） |
| `menu` | `lavatory menu [--json]` | 读取纯静态 `.restaurant/MENU.md` 与公开文件清单 |
| `inspect` | `lavatory inspect [--json]` | 查看库体积、Schema、状态/类别/域统计与 `inbox` 列表 |
| `doctor` | `lavatory doctor [--json]` | 只读、脱敏的环境/项目诊断；`--json` 固定字段见第 3 节 |

> **编排器消费稳定 CLI**：外部编排器可直接消费稳定 CLI `lavatory map --workspace <ABS> --json` 与 `lavatory read --workspace <ABS> <keys...> --full --json`（每次最多 5 个 key）。`read` 按 key 可能返回尚保留的非 active 卡片，并非仅返回活跃卡片；消费端负责筛选 `active`，并核对项目身份、状态与版本。CLI 不恢复被覆写的正文，跨多次调用无原子快照；编排器维护各自独立的工作状态。CLI JSON 契约与核心行为不变。

### 维护相位（`lavatory help write`）

> 显式帮助（如 `<维护命令> --help` / `-h`、`help <维护命令>`）只显示帮助不提交；`lavatory apply --help` 可直接获取最小批量示例（新项目 `init` 或更新下沉引擎后可用）。

`help write` 在现有命令列表之后附有可依次执行的新建、整卡更新、仅改摘要与严格批量 `apply` 示例（适用于刚初始化的隔离项目，勿直接在真实项目照抄；Windows 请使用 UTF-8 JSON 文件）。

| 命令 | 语法 | 说明 |
| :--- | :--- | :--- |
| `setup` | `lavatory setup --workspace "<现存Git根绝对路径>" --json` | **项目本地记忆安装入口**（可信源码可用 `node src/cli/cli.mjs` 代替 `lavatory`；要求 Node.js `>= 24.15.0` 内置 FTS5 与 Git）。仅安装项目本地记忆，不改 MCP/Hook；目标已存在记忆库时严格核验、不覆盖，旧库需另行备份升级。失败时停止写入并保留现场，回退用 `lavatory doctor --json` 核验后按既有 `init` 或备份升级流程处理 |
| `init` | `lavatory init [--project <id>] [--summary <text>] [--domain <name:desc> ...] [--force] [--json]` | 初始化 `.lavatory/`、薄垫片与内部引擎，写项目元数据到 SQLite `project_meta`，幂等更新 `.gitignore` 并生成空的 `HANDOFF.md`。只建脚手架，**不推断或自动填充项目内容**（空项目需人或 Agent 提供）；**即使不加 `--force` 也会在缺失或内容不同时刷新生成的 `.lavatory/.internal/lav-engine.mjs` 与 `.lavatory/tools/lav.mjs`**，升级前先停写并备份整个 `.lavatory/`，只用已安装的本地 `lavatory init`（勿用旧薄垫片自升级）。若项目内已下沉引擎版本高于当前 CLI 版本，返回 `ok:false, code:"ENGINE_DOWNGRADE_BLOCKED"`，拒绝降级且不覆写现有引擎/垫片或旧库。内建 SQLite 缺 FTS5 时返回 `ok:false, code:"SQLITE_FTS5_UNAVAILABLE"`，拒绝且不落盘（不创建私有文件、不修改旧库/旧 `.lavatory/`）；旧 `.internal/project.json` 只做尽力迁移，**不保证无损**，不兼容时保留原文件。Git 隐私保护失败时返回 `ok:false, code:"GIT_PRIVACY_UNSAFE"`，且不创建私有文件、不修改旧库（见第 4 节） |
| `prep` | `lavatory prep [--json]` | **0-LLM 仓库预检**：输出 `<= 2200` 字符摘要（骨架、清单、文档，可选 git 热点与近期 fix/revert；无 git 时回退）。`init` 前后均可运行；`launcher` 入口也可转发 `prep` |
| `apply` | `lavatory apply (--stdin \| --file <path>) [--strict] [--json]` | **1-call 原子批量写入**：接收 `{ focus?, cards?, archive? }`，在单个 `BEGIN IMMEDIATE` 事务中全量校验并提交，失败整批回滚，成功只刷新一次 `HANDOFF.md`。`apply` 按**整卡覆盖**写入，不保留遗漏字段。普通卡不得使用保留 key `current`；同一批出现两次焦点写入会被整批拒绝；已有同名普通卡不会自动覆盖（默认 `expectedVersion=0`，冲突返回 `VERSION_CONFLICT`）。`focus` 可带可选 `expectedVersion`/`expected_version`（见第 2 节）。`--strict` 在触碰 SQLite 前运行 0-LLM 质量门禁（`SECRET_TOKEN`、`SCRIPT_CONTENT`、`ABS_WINDOWS_PATH`、`ABS_POSIX_PATH`、`SOURCE_LINE_ANCHOR`、`MISSING_WAYPOINT`），失败返回 `QUALITY_GATE_FAILED` 与 `findings[]`；非 strict 提交后返回 `quality_warnings` |
| `audit` | `lavatory audit [--stale-days <n>] [--json]` | **0-LLM 健康检查**：活跃卡片数量、`unpromoted` 未晋升增量、陈旧假设（默认 `14` 天）、`stale_focus`、`handoff` 预算与 waypoints 漂移扫描（跳过二进制与 `> 256KB` 文件，最多扫描 `500` 个文件；仅提示，不自动归档或删卡） |
| `onboard-prompt` | `lavatory onboard-prompt` | 输出冷启动引导提示词：先 `prep`，再用单次 `apply --stdin --strict`（PowerShell 用 `--file <path> --strict`）建库，最后 `audit` |
| `focus` | `lavatory focus --summary <text> [--expected-version <n>] [--body <t> \| --body-file <p> \| --stdin] [--next <t> ...] [--json]` | 单槽位覆写 `key='current'` 交接焦点并刷新 `HANDOFF.md`。`--expected-version` 可选：提供时校验当前焦点版本，不匹配返回 `VERSION_CONFLICT`；省略时沿用旧行为（无版本校验，最后写入者胜） |
| `jot` | `lavatory jot "文本"` | 轻量普通 `note` 快捷写入入口并打印终端回执（`0.4.2`；零额外模型，不做自动采集） |
| `save` | `lavatory save --key <k> --category <concept\|decision\|note\|focus> --title <t> --summary <s> [--domain <d>] [--epistemic <observation\|hypothesis\|negative>] [--recheck <r>] [--waypoint <w> ...] [--promotable <true\|false>] [--expected-version <n>] [--supersedes <oldKey> ...] (--body <t> \| --body-file <p> \| --stdin) [--json]` | 新建（默认 `--expected-version 0`）或乐观锁替换卡片；已有同名普通卡不会自动覆盖（默认返回 `VERSION_CONFLICT`）；普通卡禁止 `key=current`；支持 `--body-file`/`--stdin` 避开 shell 转义。覆写只保留当前正文，不保留完整旧正文历史 |
| `patch` | `lavatory patch --key <k> --expected-version <n> [--old <text> --new <text>] [--summary <s>] [--json]` | 精确替换正文或仅改摘要（如 `lavatory patch --key auth-policy --expected-version 2 --summary "收紧会话过期校验"`），显式 `--new=` 删除命中，契约与兼容见 [api.md](api.md) |
| `archive` | `lavatory archive --key <k> --expected-version <n> [--json]` | 标记为 `archived`，从默认 `map`/`search` 隐藏 |
| `inbox` | `lavatory inbox [list \| read <name> \| clear <name>] [--json]` | 管理无 shell Agent 投递到 `.lavatory/inbox/` 的草稿；仅用于无 shell 投递，不当个人待办 |
| `promote` | `lavatory promote [--dry-run \| --apply] [--json]` | 0-LLM 确定性把符合条件的卡片渲染为纯静态 `.restaurant/`；默认等同 `--dry-run` |
| `export` | `lavatory export --out <abs-dir> [--json]` | 将全部活跃卡片导出到 `.lavatory/` 之外的绝对目录，附 `INDEX.md` |
| `rebuild` | `lavatory rebuild [--json]` | 从已提交的 SQLite 重建派生投影（`.lavatory/HANDOFF.md` 与 `.lavatory/views/`），不新增或修改卡片；用于交接刷新失败或投影缺失后的恢复（见第 4 节） |

## 2. 字段约束、预算、并发与历史边界

- `key`：`/^[a-z0-9][a-z0-9._-]{0,79}$/`；`current` 是焦点槽位保留 key，仅允许 `category=focus` 使用；普通卡（`concept`/`decision`/`note`）使用 `key=current` 会被拒绝。
- `domain`：`/^[a-z0-9][a-z0-9._-]{0,39}$/`（默认 `global`）。
- `title`：`1..100` 字符（单行）；`summary`：`1..120` 字符（单行）；`body`：硬上限 `32000` 字符，软预算 `4000` 字符（超出返回警告 `BODY_OVER_BUDGET`）。
- `recheck`：`1..300` 字符（`hypothesis`/`negative` 必填，否则 `RECHECK_REQUIRED`）；`waypoints`：最多 `6` 条，每条 `1..40` 字符。
- 批量 `read` 按 key 每次最多 `5` 个；层读 `max_chars` 默认 `12000`（`1000..100000`）。
- `map` 活跃非 focus 卡片超过 `25` 篇时提示归档或晋升。
- **无自动历史采集、无完整正文历史与无自动注入**：不提供自动会话采集、`history_*` 取证工具或旧完整正文快照；卡片只保存当前 `title`/`summary`/`body` 等字段和递增 `version`，`save`/`patch`/`apply` 覆写会替换当前正文，`version`/`[vN]` 仅用于乐观锁而非历史或新鲜度（需要保留旧状态只能在停写后做外部备份）。工具不向模型自动注入上下文或提示词；DSH 宿主插件默认不观察，显式开启 `shadow: true` 时也仅本地统计，预取默认关闭。
- **焦点并发边界**：
  - `focus` 是单槽位，固定 `key='current'`、`category='focus'`；普通卡 `key=current` 会被拒绝。
  - `apply` 同一批中出现两次焦点写入（例如 `focus` 对象与 `category=focus`/`key=current` 卡片同时出现，或重复焦点）会被拒绝，整批回滚。
  - 已有同名普通卡不会自动覆盖；新建默认 `expectedVersion=0`，遇到已存在 key 返回 `VERSION_CONFLICT`，更新必须显式提供匹配的当前版本。`focus` 也不会把同名普通卡当作可静默覆盖对象。
  - `apply` 的 `focus` 对象支持可选 `expectedVersion` 或 `expected_version`；CLI 支持可选 `lavatory focus --expected-version <n>`。提供版本时若与当前焦点版本不匹配，返回 `VERSION_CONFLICT`（附 `current_version`），不覆写；省略版本时沿用旧行为：**最后写入者胜**（无版本校验，并发下可能互相覆盖）。
- `HANDOFF.md` 自适应：**Inline**（`<= 12` 张活跃非 focus 卡、正文 `<= 4200` 字符、最终 `<= 120` 行且 `<= 6400` 字符）内联完整正文并给出停止信号 `Complete snapshot: all N active card(s) are inlined below — no extra lav read needed.`，同时移除 `.lavatory/views/`；**Index**（`<= 18` 张且超 Inline 预算）内联兄弟卡片 key 与摘要；**Folded**（`> 18` 张）折叠为域计数与最多 5 条关键决策。Index/Folded 严格 `<= 50` 行，`## Watchouts`（`note:negative`，最多 5 条）紧随 `## Focus`，并确定性生成 `.lavatory/views/<domain>.md`（`global` + 该域，watchouts 优先）。Inline 与域视图仅含 `active` 普通卡，卡片标题的 `[vN]` 可供 `expected_version` 使用（不代表新鲜度或已验证）；预算紧张时仅缩短重复提示，仍不够则回退为 `index` + `views`。`show` 与索引摘要不是完整卡。
- **折叠页选视图**：Folded 页的 `## Domains` 仅列非空域，可选的 `e.g.` 仅为选域线索，完整内容以对应域视图 `.lavatory/views/<domain>.md` 为准；混合域下 `global` 已并入各域视图（无独立 `global.md`），仅纯 `global` 库仍有可读的 `global.md`；末行 `+N more domains` 表示另有 `N` 个非空域未展开；跨域任务仍建议保留 `read --all`，并留意超预算列在 `## Deferred` 的条目。
- `MENU.md` 上限 `60` 行；`prep` 输出上限 `2200` 字符；`audit` 默认 `stale_days=14`、`max_files=500`、`max_file_bytes=256KB`。
- 薄垫片 `.lavatory/tools/lav.mjs` 只负责转发到 `.lavatory/.internal/lav-engine.mjs`（完整零依赖引擎）；**不要直接读取 `.lavatory/.internal/`**。核心能力缺失时平滑降级，但非无损（例如无 shell 且超出内联阈值时读不到 SQLite 正文）。薄垫片 `node .lavatory/tools/lav.mjs --version` 输出包含引擎版本 `0.4.2`。

## 3. 诊断与 `doctor --json` 契约

`lavatory doctor --json`（或薄垫片 `node .lavatory/tools/lav.mjs doctor --json`）只读返回固定字段。**`ok:true` 只表示诊断成功执行，不代表已初始化、健康或版本匹配**；必须逐项核对 `initialized`、`schema_version`、`project_engine_version`、`git_privacy`、`handoff` 与 Node/引擎版本：

```json
{
  "ok": true,
  "version": "0.4.2",
  "engine_version": "0.4.2",
  "project_engine_version": "0.4.2",
  "schema_version": 3,
  "node_version": "v24.15.0",
  "initialized": true,
  "git_privacy": "ignored",
  "handoff": "present"
}
```

| 字段 | 类型 / 取值 | 说明 |
| :--- | :--- | :--- |
| `ok` | `true` | 仅表示诊断成功执行；需结合其余字段核对，不是健康或版本匹配结论 |
| `version` | `string` | CLI/包版本（`0.4.2`） |
| `engine_version` | `string` | 当前引擎常量 `ENGINE_VERSION='0.4.2'` |
| `project_engine_version` | `string \| null` | 项目内已下沉引擎版本；未初始化或不可读时为 `null` |
| `schema_version` | `number \| null` | 项目数据库 Schema 版本（当前为 `3`）；未初始化或不可读时为 `null` |
| `node_version` | `string` | Node.js 运行时版本 |
| `initialized` | `boolean` | 项目是否已初始化 `.lavatory/` |
| `git_privacy` | `'ignored' \| 'tracked' \| 'not_ignored' \| 'not_git' \| 'unknown'` | `.lavatory/` 的 Git 隐私状态：`ignored` 已被忽略；`tracked` 私有文件已被 Git 跟踪；`not_ignored` 未有效忽略（缺少规则或被明确否定）；`not_git` 非 Git 仓库；`unknown` 无法判定 |
| `handoff` | `'present' \| 'missing'` | `.lavatory/HANDOFF.md` 是否存在 |

`doctor --json` **不输出任何项目标识、路径、正文或环境变量**，适合直接附在脱敏反馈中。其余故障反馈仍只给版本、命令、错误码与脱敏摘要，勿复制 `.lavatory/`、SQLite 数据库或密钥。

## 4. Git 隐私故障、投影刷新失败与 `rebuild` 恢复

- **Git 隐私保护**：若 Git 已跟踪 `.lavatory/` 私有文件、`.gitignore` 中存在明确否定忽略的规则（如 `!.lavatory/`、`!.lavatory/**`），或写入忽略规则失败，`lavatory init` 返回 `ok:false` 且 `code:"GIT_PRIVACY_UNSAFE"`（退出码非 0）。此时**不能创建任何私有文件，也不能修改旧库/旧 `.lavatory/` 文件**；原文件保留，必须由用户先处理 Git 状态/忽略规则后重跑 `init`，不要绕过保护。非 Git 目录可正常初始化（`doctor` 显示 `not_git`）。可用 `lavatory doctor --json` 查看 `git_privacy` 字段定位。
- **引擎降级保护（`ENGINE_DOWNGRADE_BLOCKED`）**：若项目内已下沉的 `.lavatory/.internal/lav-engine.mjs` 版本高于当前运行的 CLI 引擎版本，`lavatory init` 返回 `ok:false` 且 `code:"ENGINE_DOWNGRADE_BLOCKED"`（退出码非 0），拒绝降级且不覆写现有引擎、薄垫片或旧库。请升级到匹配或更新版本的本地已安装 `lavatory` CLI 后再执行。
- **初始化锁冲突（`INIT_LOCK_BUSY`）**：若工作区已存在 `.lavatory/.init.lock`（含疑似遗留或损坏的锁文件），`lavatory init` / `init --force` 会返回 `ok:false, code:"INIT_LOCK_BUSY", retryable:true`，保留原锁文件且不修改旧数据。恢复步骤：先确认当前**没有任何 `lavatory init` 进程仍在运行**，再手工将该锁文件移走（勿盲删），之后重试 `lavatory init`。
- **内置 SQLite 缺少 FTS5（拒绝且不落盘）**：若 Node.js 内置 `node:sqlite` 成功加载但不含 FTS5，`lavatory init` 返回 `ok:false` 且 `code:"SQLITE_FTS5_UNAVAILABLE"`（退出码非 0），在落盘前拒绝：**不创建任何私有文件，也不修改旧库/旧 `.lavatory/`**。若整个内置模块被禁用，进程会在静态导入阶段报 `ERR_UNKNOWN_BUILTIN_MODULE`，未进入 CLI，无 JSON 保证，不落盘。Node `22.13.0` 官方 Windows 构建不含 FTS5，实测 `init` 失败，不能作为可用最低版本。升级办法：先停止所有写入方并把整个 `.lavatory/` 备份到仓库外可信位置，安装/切换到 **Node.js >= 24.15.0**（官方构建，内置 SQLite 含 FTS5）后重开进程，只用本地已安装的 `lavatory init` 重试；勿用仓库内旧薄垫片自升级（见 [宿主接入](hosts.md)）。
- **已提交但交接刷新失败**：写入事务已提交到 SQLite 后，如果派生 `HANDOFF.md` 刷新失败，JSON 结果仍为成功并带投影告警：
  ```json
  { "ok": true, "committed": true, "projection_warning": "HANDOFF_REFRESH_FAILED" }
  ```
  文本输出会明确提示**已提交，请勿重试**。数据库此时已是事实源，不要重复执行 `save`/`focus`/`apply`；改用 `lavatory rebuild --json`（或薄垫片 `node .lavatory/tools/lav.mjs rebuild --json`）从已提交数据重建 `HANDOFF.md` 与 `.lavatory/views/`。`projection_warning` 是成功结果上的告警字段，不是失败错误码。
- **备份与恢复**：没有完整正文历史，升级/跨机迁移前应让所有写入方停止后，把整个 `.lavatory/` 复制到仓库外的可信位置；注意 `init` 即使不加 `--force` 也会按需刷新生成的 `.lavatory/.internal/lav-engine.mjs` 与 `.lavatory/tools/lav.mjs`，因此升级前务必先停写并备份。恢复时同样先停写，再恢复可信备份；运行 `doctor --json` 时 `ok:true` 只表示诊断成功，必须逐项核对 `initialized`、`schema_version`、`project_engine_version`、`git_privacy`、`handoff` 与 Node/引擎版本，必要时 `rebuild --json`。Schema 仍为 `v3`，版本不匹配或备份不可信时不要覆盖现有库。

## 5. MCP 工具参考（可选）

**Tier-0 默认主推荐为零 MCP 纯下沉 + 软提醒**（MCP schema 常驻税 = 0）。stdio MCP 是 **可选路径**，适合无 shell 或偏好结构化工具的工作流。MCP 配置应显式传入绝对路径 `--workspace <绝对工作区路径>`，并通过本地已安装的 `agent-lavatory` 或绝对路径 `node <绝对路径>/src/mcp/launcher.mjs ...` 离线本地启动。具体启动样例见 [宿主接入](hosts.md)。

**默认只读与 `full` 迁移**：无参数裸启动 MCP 原先默认 `full`，现在默认 `readonly`。依赖旧隐式写行为的配置请迁移为显式 `--mode full` 或环境变量 `LAVATORY_MODE=full`；两者同时存在时显式 `--mode` 优先，`LAVATORY_MODE` **不会覆盖**显式 `--mode readonly`。

**单项目固定根与 `workspace` 断言（0.4.2）**：
- 每个 MCP 实例启动时仅固定**单个已存在目录**（优先级：`--workspace` > `LAVATORY_WORKSPACE` > 启动 `cwd`），保留原有 3/5 工具数量、工具名、`readonly`/`full` 模式与输出结构，不改动 CLI JSON 或核心。
- 启动目录不存在时在启动阶段明确报错失败；启动目录存在但未初始化时允许启动，工具调用返回 `NOT_INITIALIZED`。
- 已废弃的 `LAVATORY_WORKSPACES` 若为非空，启动时直接拒绝并给出迁移提示，**绝不用于多根路由**。
- 所有 5 个工具（含 `lav_read` 读取公开 `.restaurant/MENU.md` 菜单）均支持可选字符串参数 `workspace`，**仅作精确绝对路径断言**（匹配启动路径或规范 `realpath`，且每次调用重新核验根别名）：省略时使用已固定根；不匹配（含相对路径、空白）在访问前返回 `ERROR WORKSPACE_MISMATCH`，**绝不回退或初始化错误根目录**。
- 严格 schema 拒绝未知参数键（含 `workSpace` 等大小写误写）。调用前应检查工具 schema——**旧版 MCP 服务可能会静默忽略未知参数**。
- **可选 `--client-root`（默认未传不改变任何行为）**：AGY 专用 `plugin/mcp_config.json` 增加 `--client-root`（仍用 `--mode readonly`），`plugin/.mcp.json` 与其他宿主不改。显式 `--workspace` 或非空 `LAVATORY_WORKSPACE` 优先并跳过 roots 请求；宿主显式 `workspace` 或会话级环境可兜底。未显式根时仅允许 `readonly`，首次工具请求时经 SDK `server.server.listRoots` 获取唯一合法本地绝对 `file` URI 工作区（禁止远程、UNC、非 `file`、无根、多根），严格验证/规范化并固定单项目；不得回退 `cwd`、不得自动 `init`、不得由工具参数选根；后续工具 `workspace` 仍仅作断言。启动发现前忽略 roots 变更通知，发现中及绑定后拒绝切换（永久拒绝并提示重连）；失败返回工具 `isError` 并带 `WORKSPACE_UNAVAILABLE`（`workspace` 断言错误继续 `WORKSPACE_MISMATCH`）。
- 任务根目录与宿主不同时，整次操作请使用可信 `lavatory` CLI 显式传 `--workspace <ABS>`（或直接读 `<ABS>/.lavatory/HANDOFF.md`），或为目标项目单独启动固定根 MCP 实例。单项目配置样例见 [宿主接入](hosts.md)。

| 工具 | `--mode readonly`（默认 3 个） | `--mode full`（显式 5 个） | 职责 |
| :--- | :---: | :---: | :--- |
| `lav_map` | ✓ | ✓ | 对应 `map`，紧凑地图与域概览（支持可选 `workspace` 断言） |
| `lav_search` | ✓ | ✓ | 对应 `search`，FTS5/CJK 命中片段（支持可选 `workspace` 断言） |
| `lav_read` | ✓ | ✓ | 对应 `read`，支持批量 `1..5` key、过滤、`full` 与公开菜单（均支持可选 `workspace` 断言） |
| `lav_write` | — | ✓ | 对应 `save`/`patch`/`archive` 门禁写入（支持可选 `workspace` 断言），`patch` 支持仅改摘要、正文替换与显式空串删除，详见 [api.md](api.md) |
| `lav_focus` | — | ✓ | 对应 `focus`，更新交接焦点并刷新 `HANDOFF.md`（支持可选 `workspace` 断言） |

## 6. 退出码与错误码

- 退出码：`0` 成功（含 `--help`/`help write`，以及带 `projection_warning` 的已提交成功结果）；`1` 参数、门禁、Lint、Git 隐私保护或引擎错误。
- `--json` 下错误输出到 stdout（`{ ok: false, code, message, ... }`）；非 JSON 下输出到 stderr（`CODE: message`）。

| 错误码 | 触发场景 |
| :--- | :--- |
| `NOT_INITIALIZED` | 未找到 v0.3/v0.4 的 `.lavatory/.internal/lavatory.sqlite`，需先运行 `lavatory init` |
| `INVALID_INPUT` | 字段格式、长度、类型、枚举、批量上限或路径校验失败；包含普通卡使用保留 `key=current`、同批重复焦点、非法并发版本等 |
| `NOT_FOUND` | 卡片、`inbox` 草稿、`.restaurant/MENU.md` 或待 `supersedes` 的旧卡片不存在 |
| `VERSION_CONFLICT` | `expected_version`、`expectedVersion` 或 `focus --expected-version` 不匹配（附带 `current_version`）；也用于已有同名普通卡未被显式覆盖时 |
| `RECHECK_REQUIRED` | `hypothesis`/`negative` 缺少非空 `recheck` |
| `PATCH_NOT_FOUND` / `PATCH_AMBIGUOUS` | `patch` 的 `old` 未找到或出现多次 |
| `QUALITY_GATE_FAILED` | `apply --strict` 命中 0-LLM 质量门禁（写入前拒绝，附带 `findings[]`） |
| `PROMOTE_LINT_FAILED` | `promote` 命中隐私、解耦或脚本内容 Lint（附带 `findings`） |
| `GIT_PRIVACY_UNSAFE` | `init` 发现 Git 已跟踪 `.lavatory/` 私有文件、存在明确否定忽略规则或写入忽略规则失败；不创建私有文件、不修改旧库 |
| `ENGINE_DOWNGRADE_BLOCKED` | `init` 发现项目内已下沉引擎版本高于当前 CLI 版本，拒绝静默降级；不覆写现有引擎、薄垫片或旧库 |
| `INIT_LOCK_BUSY` | `init` 遇到已存在的 `.lavatory/.init.lock`（含疑似遗留或损坏锁），返回 `retryable:true` 且不改锁、不覆写旧数据；确认无 `init` 运行后再手工移走锁文件并重试，禁止盲删 |
| `SQLITE_FTS5_UNAVAILABLE` | 内置 `node:sqlite` 成功加载但不含 FTS5（如 Node `22.13.0` 官方 Windows 构建）；`init` 在落盘前拒绝，不创建私有文件、不修改旧库；需升级到 Node.js >= 24.15.0 后重试。若整个内置模块被禁用，进程会在静态导入阶段报 `ERR_UNKNOWN_BUILTIN_MODULE`，未进入 CLI，无 JSON 保证，不落盘 |
| `WORKSPACE_MISMATCH` | MCP 显式传入的 `workspace` 与启动固定根（启动路径或规范 `realpath`，每次调用重新核验根别名）不匹配，或为相对路径、空白；访问前返回 `ERROR WORKSPACE_MISMATCH`，绝不回退或初始化错误根 |
| `WORKSPACE_UNAVAILABLE` | `--client-root` 模式下经 `server.server.listRoots` 无法取得唯一合法本地绝对 `file` URI 工作区（无根、多根、远程、UNC、非 `file` 或校验失败），或发现中及绑定后收到 roots 变更通知已拒绝切换（永久拒绝，需重连；启动发现前忽略）；返回工具 `isError` 并带 `WORKSPACE_UNAVAILABLE` |
| `UNKNOWN_COMMAND` / `ENGINE_ERROR` | 未知子命令或未捕获运行时异常 |

投影刷新失败不是错误码：写入已提交时返回 `ok:true, committed:true, projection_warning:"HANDOFF_REFRESH_FAILED"`，按第 4 节重建。

## 7. 目录布局

```text
<project>/
├── .gitignore                     # init 幂等加入 .lavatory/（卸载不自动清理残留规则）
├── .lavatory/                     # 自动加入 .gitignore，私有本地记忆
│   ├── HANDOFF.md                 # 自适应只读投影（可由 rebuild 重建，禁止手改或反向导入）
│   ├── views/<domain>.md          # 可选：Index/Folded 模式生成的域视图（可重建）
│   ├── tools/lav.mjs              # 薄垫片，转发到内部引擎
│   ├── inbox/                     # 无 shell Agent 投递的 *.md 草稿
│   └── .internal/                 # 禁止 Agent 直接读取；仅引擎与 lavatory.sqlite
└── .restaurant/                   # 公开纯静态 Markdown（纳入 Git，零脚本）
    ├── MENU.md
    ├── concepts/<domain>.md
    ├── decisions/<key>.md
    └── watchouts.md
```

`.lavatory/` 不提供统一的静默备查区；`inbox/` 仅用于无 shell 草稿投递。个人一次性备查请使用已授权的既有私有位置。卸载默认保留 `.lavatory/` 数据；手动删除数据后，`.gitignore` 中由 `init` 写入的 `.lavatory/` 忽略规则不会自动消失，需要时手动移除。

## 8. `promote` Lint 规则

`promote` 扫描候选卡片的 `title`、`summary`、`body`、`recheck`，命中即阻断写入（`PROMOTE_LINT_FAILED`）：

| 规则码 | 检测内容 |
| :--- | :--- |
| `ABS_WINDOWS_PATH` / `ABS_POSIX_PATH` | Windows 绝对路径或 POSIX 用户/系统绝对路径 |
| `SECRET_TOKEN` | 常见密钥/令牌模式（如 `sk-`、`ghp_`、`github_pat_`、`npm_`、`AKIA`、私钥头、长 `Bearer`） |
| `SOURCE_LINE_ANCHOR` / `DEEP_RELATIVE_PATH` | 易碎源码行号锚点或深层易碎相对源码路径 |
| `SCRIPT_CONTENT` | 可执行脚本标签或链接（`<script`、`javascript:`） |

`apply --strict` 复用 `SECRET_TOKEN`、`SCRIPT_CONTENT`、`ABS_WINDOWS_PATH`、`ABS_POSIX_PATH`、`SOURCE_LINE_ANCHOR`，并额外检查 `MISSING_WAYPOINT`（不包含 `DEEP_RELATIVE_PATH`）。启发式 Lint 不能替代人工 diff 审阅。

## 9. `PreToolUse` `.md` 软提醒白名单

`PreToolUse` 钩子仅对白名单外的 `.md` 写入发出 **exit-0 事中软提醒**（不阻断本次落盘，不覆盖 Bash/PowerShell/Python 重定向写文件，也不保证每次写入都会触发或宿主一定支持），引导改存 `.lavatory/`。白名单包括：

- 根目录标准文档：`README*.md`、`CHANGELOG.md`、`CONTRIBUTING.md`、`SECURITY.md`、`PRIVACY.md`、`CODE_OF_CONDUCT.md`、`LICENSE*`、`AGENTS.md`、`CLAUDE.md`
- 正式文档与受控目录：`docs/**`、`.github/**`、`.restaurant/**`、`.lavatory/**`，以及 `SKILL.md`

钩子脚本自包含于 `plugin/hooks/md-nudge.mjs`：**默认关闭**，需显式设置环境变量 `LAVATORY_MD_NUDGE=1`（精确字符串 `1`）或通过实验开关 `md-nudge` 开启（见第 11 节；显式环境变量优先）；脚本无状态，不写入临时冷却标记，按规范 `realpath` 边界不跨项目提醒。验证边界：Claude/Codex 仍使用 `PreToolUse`——Windows Claude Code `2.1.300` 实际 `--plugin-dir` 真实 `PreToolUse` + `scripts/verify-claude-local.mjs` 固定本地模拟模型端点（非真人/付费模型）已验默认 off `debug-notes.md` 不提示、开启 `debug-notes.md` stream 与下次请求确实收到提醒、开启 `README.md` 不提示，三次写入均成功；Codex 已实测单目标 `apply_patch` 新增文件。AGY 新版改用原生 `PostToolUse`，仅在成功写入临时 `.md` 且结果非空时附加一行并保留原文（旧 pre `reason` 不等于模型收到）；Windows AGY CLI `1.6.6` `--no-server` 源码版已实测开启 `md-nudge` 后真实 `write_file` 模型逐字收到提示且正式 `README-*.md` 静默（仅确认 CLI 链，不宣称桌面或全宿主）。

## 10. 按需模块开发章程（预设）

[module charter](../plugin/skills/lavatory-workflow/references/module-charter.md) 是依赖现有 Skill 的按需文档预设，不自动加载、无新增权限或默认写卡，不需要装引擎，也没有新命令、额外模型或强制拦截。

可直接复制的启用请求：

> 使用 Lavatory 模块开发章程

该章程只约束本次增量；不启用或说明停用即可按常规流程继续。仅在用户显式授权维护时，才可用现有普通 `decision` 卡（`feature-<id>`）保持阶段语义，不改动交接焦点。

## 11. 实验功能开关（`lavatory features`）

> 历史版本（`agent-lavatory@0.4.1`）与旧项目薄垫片**不支持** `features` 命令及 `features.json`；本节适用于 `0.4.2` 及后续版本。本工具不声称看到外部宿主进程状态，无权限开关，不改 GUI 或核心引擎。

| 开关 | 默认 | 作用域 | 说明 |
| :--- | :---: | :--- | :--- |
| `md-nudge` | `false` | hook | `PreToolUse` `.md` 软提醒（见第 9 节） |
| `dsh-shadow` | `false` | DSH | 本地被动路径影子观察（不注入上下文） |
| `dsh-prefetch` | `false` | DSH | 预取实验开关（默认关闭） |
| `dsh-hit-notice` | `false` | DSH | TTY 一次性命中提示（不含卡片内容） |

### 配置文件、有效范围与恢复

- **用户级（`global`）**：`~/.config/agent-lavatory/features.json`（测试环境可通过 `LAVATORY_CONFIG_DIR` 指定绝对目录，直接存放 `features.json`）。全局写独立于任何项目。
- **项目级（`local`）**：`<root>/.lavatory/features.json`。仅当 `<root>/.lavatory` 为非链接目录且存在普通非链接 `HANDOFF.md` 时视为已初始化；**不向上搜索**。
- **格式**：`{ "version": 1, "features": { "<key>": true | false } }`。缺省某个键即表示继承上层。
- **优先级**：显式宿主覆盖（`host`）> 项目级（`local`）> 用户级（`global`）> 默认关闭（`default`）。
- **恢复**：执行 `reset` 会移除指定层中的对应键以恢复继承（`local` 回到 `global`/`default`，`global` 回到 `default`）。
- **损坏处理**：路径不安全、JSON 损坏或 `version` 不受支持时，CLI 查看或写入返回非 0 退出码（JSON 为 `{ "ok": false, "message": "..." }`）；宿主运行时读取异常时仅保留显式 `host` 布尔值，其余开关关闭。
- **加载时机**：`plugin/hooks/md-nudge.mjs` 可选动态读取同包 `plugin/feature-settings.mjs`；DSH 插件在每次 `apply` 时读取一次。不保证已运行的外部宿主进程热更新。

### 用户使用示例

```sh
# 查看当前有效值（默认显示来源：default / global / local / host）
lavatory features
lavatory features list --show-origin --workspace /abs/project --json

# 用户级开关（独立于任何项目）
lavatory features enable md-nudge --global
lavatory features disable md-nudge --global --json
lavatory features reset md-nudge --global

# 项目级开关（--workspace 可置于 features 前后，仅用于 local 或列表，默认 cwd）
lavatory features enable dsh-shadow dsh-hit-notice --local --workspace /abs/project
lavatory --workspace /abs/project features reset dsh-hit-notice --local
```

JSON 成功输出为 `{ "ok": true, "features": <按键索引的 { enabled, source } 对象>, ... }`；执行全局写后的回读仅包含 `global` 层。
