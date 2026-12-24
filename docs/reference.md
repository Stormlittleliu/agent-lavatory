# 参考手册（CLI / MCP / 错误码 / 目录布局）

> 适用版本：**`0.3.1`**（Schema `v3`，引擎要求 **Node.js `>= 22.13`**）。

## 1. CLI 命令参考

全局命令为 `lavatory`，项目内下沉薄垫片入口为 `node .lavatory/tools/lav.mjs`（转发至 `.lavatory/.internal/lav-engine.mjs`，以下简称 `lav`）。两者的参数与输出一致；均支持 `--workspace <dir>` 与 `--json`。

### 读取相位（默认 `lav --help`）

| 命令 | 语法 | 说明 |
| :--- | :--- | :--- |
| `read`（排除层读，首选） | `lav read --all [--exclude-domain <d1,d2>] [--exclude <k1,k2>] [--exclude-category <c1,c2>] [--max-chars <n>] [--full] [--json]` 或 `lav read --domain <name> [--exclude <k1,k2>] [--max-chars <n>] [--full] [--json]` | **1-call 排除层读**：默认 `max_chars=12000`（钳制 `1000..100000`），头部输出统一回执 `Layer Read: returned=X/Y cards \| focus=1\|0 \| excluded=... \| deferred=...`；超预算条目列在 `## Deferred (over max_chars budget)` 摘要清单，指定 `--domain` 时附 `Other domains: <d> (<n>)` 页脚（JSON 含 `deferred` 与 `other_domains`） |
| `read`（按 key 精读） | `lav read <key...> [--full] [--json]` | 批量精读 `1..5` 篇卡片，附带 Epistemic Header；默认在 `<!-- details -->` 或 `4000` 字符处截断 |
| `map` | `lav map [--domain <name>] [--category <cat>] [--all] [--json]` | 项目地图（默认隐藏 `archived`、`superseded`、`focus`），底部统一计数格式 `cards=N \| focus=1\|0 \| archived=M \| superseded=S`；指定 `--domain` 时返回 `global` + 该域 |
| `search` | `lav search <query> [--domain <name>] [--limit <n>] [--json]` | FTS5 检索（自动回退到 CJK 安全的 `LIKE` 子串检索）；只返回片段，默认 `limit=12`（`1..50`） |
| `menu` | `lav menu [--json]` | 读取纯静态 `.restaurant/MENU.md` 并列出公开文件清单 |
| `inspect` | `lav inspect [--json]` | 查看库体积、Schema 版本、各状态/类别/域统计（统一计数语义 `cards=N \| focus=1\|0 \| archived=M \| superseded=S`）与 `inbox` 文件列表 |

### 维护相位（`lav help write`）

| 命令 | 语法 | 说明 |
| :--- | :--- | :--- |
| `init` | `lav init [--project <id>] [--summary <text>] [--domain <name:desc> ...] [--force] [--json]` | 初始化 `.lavatory/`、写入项目元数据到 SQLite `project_meta`（自动迁移并移除旧版 `.internal/project.json`）、写入 4 行自解释薄垫片 `tools/lav.mjs`（`248B`，`<= 250B`）与内部引擎 `.internal/lav-engine.mjs`、幂等更新 `.gitignore` 并生成 `HANDOFF.md` |
| `prep` | `lav prep [--json]` | **0-LLM 仓库预检**：生成 `<= 2200` 字符摘要（深度 2 骨架、清单、文档，可选 git 热点与近期 fix/revert 主题；无 `.git` 或 git 失败时优雅回退），`init` 前后均可运行 |
| `apply` | `lav apply (--stdin \| --file <path>) [--strict] [--json]` | **1-call 原子批量写入**：接收 JSON `{ focus?, cards?, archive? }`（支持 `supersedes`、`expectedVersion`/`expected_version`、`nextSteps`/`next_steps`），在单个 SQLite `BEGIN IMMEDIATE` 事务中全量校验并提交，任一失败整批回滚，成功仅刷新 1 次 `HANDOFF.md`。`--strict` 在触碰 SQLite 前运行 0-LLM 确定性质量门禁，命中 `SECRET_TOKEN`、`SCRIPT_CONTENT`、`ABS_WINDOWS_PATH`、`ABS_POSIX_PATH`、`SOURCE_LINE_ANCHOR` 或 `MISSING_WAYPOINT` 时以 `QUALITY_GATE_FAILED` 拒绝并返回 `findings[]`；默认非 strict 模式提交后返回 `quality_warnings` 与 `handoff` 元数据 |
| `audit` | `lav audit [--stale-days <n>] [--json]` | **0-LLM 健康检查**：汇报活跃卡片卫生阈值（`> 25`）、`unpromoted` 未晋升增量、`stale_hypotheses`（默认 `14` 天）、`stale_focus` 与 `handoff: { mode, lines, chars, over_inline_budget, heaviest_cards }`，以及软性 `waypoints` 漂移扫描：解析有效仓库相对文件/目录路径、裸仓库文件名与源码符号子串（减少路径误报，仍报告缺失、跳过目录与 `../` 越界路径；跳过二进制与 `> 256KB` 文件，最多扫描 `500` 个文件；仅提示，不自动归档或删卡） |
| `onboard-prompt` | `lav onboard-prompt` | 输出 1-shot 冷启动引导提示词：先 `lav prep`，再通过单次 `lav apply --stdin --strict` 原子建库（PowerShell 使用 `--file <path> --strict`），并以 `lav audit` 校验 |
| `focus` | `lav focus --summary <text> [--body <t> \| --body-file <p> \| --stdin] [--next <t> ...] [--json]` | 单槽位覆写 `key='current'` 交接焦点并按自适应阈值刷新 `HANDOFF.md` |
| `save` | `lav save --key <k> --category <concept\|decision\|note\|focus> --title <t> --summary <s> [--domain <d>] [--epistemic <observation\|hypothesis\|negative>] [--recheck <r>] [--waypoint <w> ...] [--promotable <true\|false>] [--expected-version <n>] [--supersedes <oldKey> ...] (--body <t> \| --body-file <p> \| --stdin) [--json]` | 新建（`--expected-version 0`，默认）或乐观锁替换卡片；支持 `--body-file` 与 `--stdin` 避开 shell 转义 |
| `patch` | `lav patch --key <k> --old <text> --new <text> --expected-version <n> [--json]` | 唯一精确文本局部替换，保留元数据 |
| `archive` | `lav archive --key <k> --expected-version <n> [--json]` | 将卡片标记为 `archived`，从默认 `map`/`search` 隐藏 |
| `inbox` | `lav inbox [list \| read <name> \| clear <name>] [--json]` | 管理无 shell Agent 投递到 `.lavatory/inbox/` 的 Markdown 草稿 |
| `promote` | `lav promote [--dry-run \| --apply] [--json]` | 0-LLM 确定性将符合条件的卡片渲染为纯静态 `.restaurant/`；默认等同 `--dry-run` |
| `export` | `lav export --out <abs-dir> [--json]` | 将全部活跃卡片导出到 `.lavatory/` 之外的绝对目录，附 `INDEX.md` |

## 2. 字段约束与预算

- `key`：`/^[a-z0-9][a-z0-9._-]{0,79}$/`
- `domain`：`/^[a-z0-9][a-z0-9._-]{0,39}$/`（默认 `global`）
- `title`：`1..100` 字符（单行）
- `summary`：`1..120` 字符（单行）
- `body`：硬上限 `32000` 字符；软预算 `4000` 字符（超出返回警告 `BODY_OVER_BUDGET`）
- `recheck`：`1..300` 字符（`hypothesis` / `negative` 必填）
- `waypoints`：最多 `6` 条，每条 `1..40` 字符
- 批量 `read`（按 key）：每次最多 `5` 个 key
- 层读 `read`（`--all` / `--domain` / `--exclude*`）：`max_chars` 默认 `12000`（范围 `1000..100000`）
- `map` 卫生提示阈值：活跃非 `focus` 卡片超过 `25` 篇时提示归档或晋升
- `HANDOFF.md` 自适应阈值：**Inline 模式**（`<= 12` 张活跃非 focus 卡、正文总计 `<= 4200` 字符，最终文档 `<= 120` 行且 `<= 6400` 字符）内联完整正文并显示明确停止信号 `Complete snapshot: all N active card(s) are inlined below — no extra lav read needed.`（0 次额外读），并自动移除 `.lavatory/views/`；**Index 模式**（`<= 18` 张，但超出 Inline 预算）内联全部兄弟卡片 key 与摘要；**Folded 模式**（`> 18` 张）折叠为域计数 + 最多 5 条关键决策。Index / Folded 模式严格 `<= 50` 行，并将 `## Watchouts`（`note:negative`，最多 5 条）紧随 `## Focus` 之后输出以保留在行数上限与折叠中，同时确定性生成 `.lavatory/views/<domain>.md`（`global` + 该域卡片，watchouts 优先）。`.restaurant/MENU.md` 页脚仅在该文件实际存在时显示
- `MENU.md` 上限：`60` 行
- `prep` 输出上限：`2200` 字符
- `audit` 默认阈值：`stale_days=14`、`max_files=500`、`max_file_bytes=256KB`（跳过二进制文件）
- 下沉薄垫片：`tools/lav.mjs` 固定 4 行自解释垫片（`248B`，`<= 250B`），完整零依赖引擎位于 `.internal/lav-engine.mjs`（约 `103KB`）

## 3. MCP 工具参考（`agent-lavatory`，Tier-1 可选）

**Tier-0 默认主推荐为零 MCP 纯下沉 + 软提醒**（MCP Schema 常驻税 = 0）。以下 stdio MCP 属于 **Tier-1 可选路径**，适合无 shell 或偏好结构化 MCP 工具的工作流；随包插件 `mcp_config.json` / `.mcp.json` 显式传入 `--mode readonly`（消除写工具 schema 税），而直接无参启动 `agent-lavatory` 二进制时源码默认 `--mode full`。所有工具均返回 **1 条紧凑纯文本 payload**：

| 工具 | `--mode readonly` | `--mode full` | 职责 |
| :--- | :---: | :---: | :--- |
| `lav_map` | ✓ | ✓ | 对应 `map`，返回紧凑地图与域概览 |
| `lav_search` | ✓ | ✓ | 对应 `search`，返回 FTS5/CJK 命中片段 |
| `lav_read` | ✓ | ✓ | 对应 `read`，支持批量 `1..5` key 与 `full` 参数 |
| `lav_write` | — | ✓ | 对应 `save` / `patch` / `archive` 门禁写入 |
| `lav_focus` | — | ✓ | 对应 `focus`，单槽位更新交接焦点并刷新 `HANDOFF.md` |

## 4. 退出码与错误码

- **退出码**：`0` 表示成功（或 `--help` / `help write`）；`1` 表示参数、门禁、Lint 或引擎错误。
- `--json` 模式下错误输出到 stdout（`{ ok: false, code, message, ... }`）；非 JSON 模式下输出到 stderr（`CODE: message`）。

| 错误码 | 触发场景 |
| :--- | :--- |
| `NOT_INITIALIZED` | 未找到 v0.3 `.lavatory/.internal/lavatory.sqlite`，需先运行 `lavatory init` |
| `INVALID_INPUT` | 字段格式、长度、类型、枚举、批量上限或路径校验失败 |
| `NOT_FOUND` | 卡片、`inbox` 草稿、`.restaurant/MENU.md` 或待 `supersedes` 的旧卡片不存在 |
| `VERSION_CONFLICT` | `expected_version` 不匹配（附带 `current_version`） |
| `RECHECK_REQUIRED` | `epistemic` 为 `hypothesis` 或 `negative` 但缺少非空 `recheck` |
| `PATCH_NOT_FOUND` | `patch` 的 `old` 文本未在目标正文中找到 |
| `PATCH_AMBIGUOUS` | `patch` 的 `old` 文本出现多次，需补充上下文 |
| `QUALITY_GATE_FAILED` | `apply --strict` 的 0-LLM 确定性质量门禁失败（写入 SQLite 前拒绝，附带 `findings[]`；命中 `SECRET_TOKEN`、`SCRIPT_CONTENT`、`ABS_WINDOWS_PATH`、`ABS_POSIX_PATH`、`SOURCE_LINE_ANCHOR` 或 `MISSING_WAYPOINT`） |
| `PROMOTE_LINT_FAILED` | `promote` 触发隐私、解耦或脚本内容 Lint 规则（附带 `findings` 列表） |
| `UNKNOWN_COMMAND` | 未知子命令 |
| `ENGINE_ERROR` | 未捕获的运行时异常 |

## 5. 目录布局

```text
<project>/
├── .lavatory/                     # 自动加入 .gitignore，私有本地状态
│   ├── HANDOFF.md                 # 自适应只读快照（Inline <= 120 行；Index/Folded <= 50 行），禁止手改或反向导入
│   ├── views/<domain>.md          # 可选：Index/Folded 模式确定性生成的域视图（global + 该域，watchouts 优先）
│   ├── tools/
│   │   └── lav.mjs                # 4 行（248B，<= 250B）自解释防误读转发薄垫片
│   ├── inbox/                     # 无 shell Agent 投递的 *.md 草稿
│   └── .internal/                 # 物理屏障：禁止 Agent 直接读取（仅含以下两项）
│       ├── lav-engine.mjs         # 完整零依赖单文件引擎（约 103KB，Node >= 22.13）
│       └── lavatory.sqlite        # L1 门禁 SQLite（含 project_meta 表；DELETE 日志，短连接）
└── .restaurant/                   # 公开纯静态 Markdown（纳入 Git，零脚本）
    ├── MENU.md                    # 公开入口菜单（<= 60 行）
    ├── concepts/<domain>.md       # 按域汇总的概念卡片
    ├── decisions/<key>.md         # 决策卡片
    └── watchouts.md               # 可晋升的机制级注意事项（有内容时才生成）
```

## 6. `promote` Lint 规则

`promote` 扫描每张候选卡片的 `title`、`summary`、`body` 与 `recheck`，命中任一规则即阻断写入（`PROMOTE_LINT_FAILED`）：

| 规则码 | 检测内容 |
| :--- | :--- |
| `ABS_WINDOWS_PATH` | Windows 绝对路径（如 `C:\...`） |
| `ABS_POSIX_PATH` | POSIX 用户/系统绝对路径（`/Users/`、`/home/`、`/var/`、`/etc/`） |
| `SECRET_TOKEN` | 常见密钥/令牌模式（`sk-`、`ghp_`、`github_pat_`、`npm_`、`AKIA`、私钥头、长 `Bearer`） |
| `SOURCE_LINE_ANCHOR` | 易碎源码行号锚点（如 `foo.mjs:42`） |
| `DEEP_RELATIVE_PATH` | 深层易碎相对源码路径（`src/.../...ext`、`lib/.../...ext`、`packages/.../...ext`） |
| `SCRIPT_CONTENT` | 可执行脚本标签或链接（`<script`、`javascript:`） |

`apply --strict` 的写入质量门禁复用其中的 `SECRET_TOKEN`、`SCRIPT_CONTENT`、`ABS_WINDOWS_PATH`、`ABS_POSIX_PATH`、`SOURCE_LINE_ANCHOR`，并额外检查 `MISSING_WAYPOINT`（检查不通过时返回 `QUALITY_GATE_FAILED`；不包含 `DEEP_RELATIVE_PATH`）。

## 7. `PreToolUse` `.md` 软提醒白名单

`PreToolUse` hook 对试图在仓库中创建散落过程笔记（如 `PLAN.md`、`TODO.md`、`NOTES.md`、`HANDOFF-*.md`）的写文件工具发出 **exit-0 事中软提醒**（不阻断本次落盘，也不覆盖 Bash/PowerShell/Python 重定向写文件），引导改存 `.lavatory/`。以下正式交付物与受控目录属于**默认白名单**（不触发提醒）：

- 根目录标准文档：`README.md`、`CHANGELOG.md`、`CONTRIBUTING.md`、`SECURITY.md`、`PRIVACY.md`、`CODE_OF_CONDUCT.md`、`LICENSE*`、`AGENTS.md`、`CLAUDE.md`
- 正式文档与模板目录：`docs/**`、`.github/**`
- Lavatory 公开与草稿目录：`.restaurant/**`、`.lavatory/inbox/**`

**每会话 1 次冷却（Cooldown）**：hook 脚本自包含于 `plugin/hooks/md-nudge.mjs`（`src/hooks/md-nudge.mjs` 仅保留为 2 行转发器）。当 hook payload 携带会话/对话 ID 时，它对同一 `workspace + session` 最多提醒 1 次（冷却标记存于 OS 临时目录，避免反复打扰）；设置环境变量 `LAVATORY_NUDGE_NO_COOLDOWN=1` 可绕过冷却。
