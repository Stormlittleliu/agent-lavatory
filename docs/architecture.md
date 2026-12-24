# 架构与认知门禁模型

Agent Lavatory v0.3 是一个极简的**项目伴生认知门禁与仓库卫生层**。它只服务于两个与代码解耦的持久事实：

- **这个项目是什么**（`project_summary` + 全局 `concept` / `decision`）
- **各部分是什么**（`domains` + 各域 `concept` / `decision` / 机制级 `note`）

## 1. 五环链路

```text
低成本接入 → 知情 Agent → 意图先行核验源码 → 三级读取漏斗 → 五阶平滑降级
```

1. **低成本接入**：`lavatory init` 下沉 4 行自解释薄垫片 `.lavatory/tools/lav.mjs`（`248B`，`<= 250B`），并将完整零依赖引擎隔离在 `.lavatory/.internal/lav-engine.mjs`（元数据入库 `lavatory.sqlite` 的 `project_meta` 表，不留 `project.json`）；静态仓库仅需 `.restaurant/MENU.md`。
2. **知情 Agent**：先看 1 屏 `HANDOFF.md` 或 `map`，明确项目边界和已有决策再动手。
3. **意图先行核验源码**：记忆提供「意图与约束」，不镜像代码细节；改代码前仍以源码为最终事实源。
4. **三级读取漏斗**：逐层收敛上下文，杜绝一次性把所有笔记灌进窗口。
5. **五阶平滑降级**：任何能力缺失或信息过期都有明确的保底出口，不中断主任务（非「无损」：无 Shell 且超出微型库内联阈值时读不到 SQLite 正文）。

## 2. 二维记忆模型（4 类 × Domains）

| 类别 (`category`) | 语义 | 默认可晋升 (`promotable`) | 约束 |
| :--- | :--- | :--- | :--- |
| `concept` | 持久概念与模块职责 | 是 | 绑定 `domain`，与易碎行号解耦 |
| `decision` | 架构/方案取舍与原因 | 是 | 支持 `supersedes` 显式淘汰旧决策 |
| `note` | 经验观察、假设、踩坑否定判断 | 否（可显式开启） | 必带 `epistemic`（见下） |
| `focus` | 当前会话交接焦点 | 否 | 单槽位覆写（固定 `key='current'`、`domain='global'`），绝不堆叠 |

`note` 的认知标签（`epistemic`）：

- `observation`：低成本事实观察（默认）。
- `hypothesis`：待验证假设，**强制要求**非空 `recheck` 步骤（否则 `RECHECK_REQUIRED`）。
- `negative`：已验证的踩坑/否定判断，**强制要求**非空 `recheck` 步骤（否则 `RECHECK_REQUIRED`），避免变成永不过期的盲目禁令。

## 3. 三级读取漏斗

| 层级 | 入口 | 预算与作用 |
| :--- | :--- | :--- |
| **L0 门牌** | `.lavatory/HANDOFF.md` | 三级自适应：**Inline 模式**（`<= 12` 张活跃非 focus 卡、正文总计 `<= 4200` 字符，最终文档 `<= 120` 行且 `<= 6400` 字符）直接内联完整正文并带明确停止信号（0 次额外读），同时自动移除 `.lavatory/views/`；**Index 模式**（`<= 18` 张，但超出 Inline 预算）内联全部兄弟卡片的 key 与摘要（方便直接排除无关项）；**Folded 模式**（`> 18` 张）折叠为域计数 + 最多 5 条关键决策。Index / Folded 模式严格 `<= 50` 行，并将 `## Watchouts`（`note:negative`，最多 5 条）紧随 `## Focus` 之后输出，确保踩坑提醒不被行数上限或折叠截断；同时确定性生成 `.lavatory/views/<domain>.md`（`global` + 该域卡片，watchouts 优先），供无 Shell 的 `read_file` 零调用读取。`.restaurant/MENU.md` 页脚**仅在该文件实际存在时**显示 |
| **L1 地图/检索** | `lav map` / `lav search` | 默认地图控制在 `<= 1500` 字符（超限时自动折叠为域级概览）；检索返回 FTS5/CJK 子串片段，不含正文 |
| **L2 排除层读 / 批量精读** | `lav read --all --exclude-domain <d1,d2>` / `lav read <k1..k5>` | **首选 1-call 排除层读**：支持 `--all`、`--domain <name>`、`--exclude-domain <d1,d2>`、`--exclude <k1,k2>`，默认 `max_chars=12000`（`1000..100000`），头部附 `Layer Read: returned=... \| excluded=... \| deferred=...` 透明回执；超预算条目列在 `## Deferred` 摘要中，指定 `--domain` 时附 `Other domains:` 页脚。仍支持直接 `read <k1..k5>` 精读（`<!-- details -->` 或 `4000` 字符渐进截断，`--full` 展开全文） |

## 4. 五阶平滑降级表

| 触发场景 | 降级路径 | 保证 |
| :--- | :--- | :--- |
| 未知领域名（`--domain` 无卡片） | 回退展示全局卡片 + `available_domains` 列表 | 不空手返回、不静默失败 |
| 宿主无插件 / 无 MCP | 调用薄垫片 `node .lavatory/tools/lav.mjs`（转发至 `.lavatory/.internal/lav-engine.mjs`） | 零 `node_modules`，只需 Node `>= 22.13`，误读垫片不炸上下文 |
| 宿主无 shell 执行能力 | 读 1 屏 `HANDOFF.md` / `.restaurant/MENU.md`，草稿投递 `.lavatory/inbox/*.md` | 纯文件可读可交接 |
| 记忆可能过期 / 含否定判断 | 读取 Epistemic Header 中的 `waypoints` 与 `recheck` 回源码核验 | 不把旧结论当永久铁律 |
| Agent 忽视卫生规则乱写 `.md` | `PreToolUse` exit-0 软提醒指向 `.lavatory/` | 不阻断正常工作，低摩擦纠偏 |

## 5. 双层存储与物理隔离

### L1：私有门禁库与内部引擎（`.lavatory/.internal/`）

- `lavatory.sqlite` 依赖 Node.js `>= 22.13` 内置 `node:sqlite`，**零原生编译、零外部包**。项目元数据（`project_id`、`project_summary`、`domains`、`schema_version`）直接存储在 `project_meta` 表中；旧版 `.internal/project.json` 在 `init` 时自动迁移并删除，因此 `.lavatory/.internal/` **仅保留 `lavatory.sqlite` 与 `lav-engine.mjs`**。
- **防误读自解释薄垫片（Defused Thin Shim）**：`.lavatory/tools/lav.mjs` 仅保留 **4 行（`248B`，`<= 250B`）** 转发代码（含单行 `Usage:` 提示），完整零依赖引擎（约 `103KB`）置于 `.lavatory/.internal/lav-engine.mjs`，避免 Agent 误调 `read_file` 时把整份引擎源码灌入上下文。
- **短连接事务模型**：每次调用按需打开、设置 `PRAGMA busy_timeout = 3000` 与 `PRAGMA journal_mode = DELETE`、`finally` 中立即关闭。彻底消除 Windows 上的持久化 WAL/SHM 文件锁，可随时删除整个 `.lavatory/`。
- **1-Call 原子批量写入**：`lav apply --stdin | --file <path>` 在单个 SQLite `BEGIN IMMEDIATE` 事务中一次性校验并提交 `cards`（含 `supersedes`）、`archive` 与 `focus`，任一校验/版本冲突即整批回滚，成功时仅刷新 1 次 `HANDOFF.md`。
- **物理防吸尘器屏障**：`HANDOFF.md` 明确提示禁止直接读取 `.lavatory/.internal/`。已归档（`archived`）与被取代（`superseded`）的卡片只留在库内，默认 `map` 与 `search` 均不可见，防止 Agent 用 grep 把过期噪音吸进上下文。

### L2：公开静态层（`.restaurant/`）

- 100% 纯静态 Markdown（`MENU.md`、`concepts/<domain>.md`、`decisions/<key>.md`、`watchouts.md`），**零脚本、零运行时依赖**。
- 作为仓库默认对外分享与免安装阅读产物，受 Git 管理。
- 由确定性 **0-LLM** 命令 `lav promote --dry-run | --apply` 从 L1 可晋升卡片单向生成，经过隐私与解耦 Lint 门禁；不会从 `.restaurant/` 反向写回 L1。

## 6. 时间相位拆分与真实开销边界

- **前半场（低税读取与卫生）**：以 **Tier-0「零 MCP 纯下沉 + 软提醒」** 为默认基线（MCP Schema 常驻税 = 0，后台模型成本 = 0）——静态 `.restaurant/`、自适应 `HANDOFF.md`（Inline `<= 12` 卡且正文 `<= 4200` 字符、最终 `<= 120` 行/`<= 6400` 字符内联正文；Index `<= 18` 卡且超内联预算；Folded `> 18` 卡；后两者严格 `<= 50` 行并确定性生成 `.lavatory/views/<domain>.md`，watchouts 紧随 Focus 保留）、1-call 排除层读 `lav read --all --exclude-domain`、只读 `lav` 命令、窄匹配 exit-0 `.md` 软提醒（不阻断本次写入，带 `workspace+session` 每会话 1 次冷却）。面向无 shell 或偏好 MCP 的场景，提供 **Tier-1 可选 `--mode readonly` MCP**（单条紧凑纯文本返回，零写工具 schema 税）。默认 `lav --help` 只暴露读命令，降低新会话误写噪音。
- **后半场（按需语义维护）**：`lav help write` 暴露维护命令；0-LLM `lav prep` 可在 `init` 前后生成 `<= 2200` 字符仓库预检摘要（深度 2 骨架、清单、文档，可选 git 热点与近期 fix/revert 主题；无 git 时优雅回退）；冷启动可用 `lav onboard-prompt` 获取 1-shot 建库提示词（引导先 `lav prep`，再以 `lav apply --stdin --strict` 写入，PowerShell 使用 `--file <path> --strict`）；日常写入优先使用 `lav apply --stdin` 1 次原子提交，`--strict` 在触碰 SQLite 前运行 0-LLM 确定性质量门禁，命中 `SECRET_TOKEN`、`SCRIPT_CONTENT`、`ABS_WINDOWS_PATH`、`ABS_POSIX_PATH`、`SOURCE_LINE_ANCHOR` 或 `MISSING_WAYPOINT` 时以 `QUALITY_GATE_FAILED` 拒绝并返回 `findings[]`，非 strict 模式则提交并返回 `quality_warnings` 与 `handoff` 元数据；0-LLM `lav audit` 检查卫生阈值、未晋升增量、陈旧假设、陈旧焦点（`stale_focus`）与 `handoff: { mode, lines, chars, over_inline_budget, heaviest_cards }`，并解析有效仓库相对路径、裸仓库文件名与源码符号子串以减少 waypoint 误报（仍报告缺失、跳过目录与 `../` 越界路径；跳过二进制与超限文件，上限 500 文件；检不出路标仍在但语义已变的腐烂）。仅在项目语义、决策或交接焦点真正变化时按需写入并执行 `promote`。
- **真实开销与风险**：规则文本（`234B`）指示 Agent 先读 `.lavatory/HANDOFF.md`（可与代码搜索并行、零 shell 启动），仅在需要时用 `node .lavatory/tools/lav.mjs read --all --exclude-domain <d>` 加深；Skill 元数据、首读 `HANDOFF.md` 与按需维护写入仍有小额 token 成本；如果卡片长期不更新或写错，最坏情况是**负收益**（误导 Agent），因此源码与测试永远是最终事实源。

## 7. v0.3 主线裁剪说明

v0.2.x 中的 R1 多宿主会话采集 hooks、`history_*` 取证工具、四宿主重型构建器与离线 zip 包已从 v0.3 主线剥离，完整代码与文档保留在 Git 标签 `0.2.1`。Phase 2 将规划面向 DSH 的原生 Cordis 双插件拆分。
