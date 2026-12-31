# 架构与产品边界

Agent Lavatory `0.4.2`（本次目标版本，版本以 `package.json` 为准；固定安装 `npm install -g agent-lavatory@0.4.2`，本地 `.tgz` 离线包仍可保留）是一个可选的本地离线项目记忆与仓库卫生工具：把项目事实保存在本机私有库，再通过只读视图、本地已安装 CLI/薄垫片或默认只读的可选本地 MCP 提供给 Agent。它不替代源码和正式文档，也不承诺上线、支持计划、性能或收益提升；记忆过期或写错时可能误导 Agent，最终事实以源码与测试为准。

> 外部 CLI/MCP/引擎接口与内部协议约定详见 [API 与内部协议参考](api.md)。

## 1. 产品模块

| 模块 | 代码位置 | 职责与边界 |
| :--- | :--- | :--- |
| **核心** | `src/core/lav-engine.mjs`、`src/cli/cli.mjs` | 单文件、零外部依赖、可独立下沉的引擎（`ENGINE_VERSION='0.4.2'`，`SCHEMA_VERSION=3` 保持不变）；要求 Node.js >= 24.15.0，使用内置 `node:sqlite` 且须含 FTS5；本地离线 CLI 只是薄入口 |
| **项目私有数据与只读投影** | `<project>/.lavatory/` | 私有 SQLite、下沉薄垫片/引擎、`inbox/`；`HANDOFF.md` 与 `views/*.md` 是从私有数据派生的只读投影，可重建，不是事实源 |
| **正式文档与公开层** | 仓库根正式文档、`<project>/.restaurant/` | 正式文档留在项目仓库，由项目维护；`.restaurant/` 只由显式 `lavatory promote --apply` 单向生成公开静态内容，不自动生成、不反向写回私有库 |
| **接入** | `src/mcp/launcher.mjs`、`src/mcp/server.mjs` | 可选只读优先 MCP 接入；裸启动默认 `readonly`（只暴露 3 个读工具），显式 `--mode full` 或 `LAVATORY_MODE=full` 才注册写工具；launcher 将 CLI 子命令（含 `prep`、`doctor`、`rebuild`）和未知首个位置命令转交 CLI |
| **宿主层** | `src/hosts/*`、`src/hooks/md-nudge.mjs`、`plugin/*`（含只读配置解析 `plugin/feature-settings.mjs`），以及宿主观察辅助模块 `src/core/passive*.mjs` | 可选软提醒/规则与宿主适配；软提醒 exit 0 不阻断写入；四键开关（`md-nudge`/`dsh-shadow`/`dsh-prefetch`/`dsh-hit-notice`）默认全 `false`，显式宿主覆盖优先，不假设外部宿主已接入；DSH 仅在解析后 `dsh-shadow` 开启且 workspace 为绝对路径时启用本地观察，只统计不注入上下文、不改工具结果 |
| **开发实验** | `bench/**`、`test/**`、`bench/passive-replay.mjs` | 评估、回放与测试工具，不随 npm 包发布；实验报告不构成产品收益承诺 |

依赖方向保持单向：

```text
核心引擎 (src/core/lav-engine.mjs，仅依赖 node: 内置模块；ENGINE_VERSION='0.4.2'，SCHEMA_VERSION=3)
  ↑
  ├─ CLI (src/cli/cli.mjs) / 项目内下沉引擎 (.lavatory/.internal/lav-engine.mjs) 与薄垫片 (.lavatory/tools/lav.mjs)
  ├─ launcher → CLI 或 MCP server (src/mcp/server.mjs)
  ├─ 可选宿主观察/软提醒 (src/hosts/*, src/core/passive*.mjs, src/hooks/*, plugin/hooks/md-nudge.mjs)
  │   └─ 只读开关解析 (plugin/feature-settings.mjs，零外部依赖；hook 可选动态读取同包配置，DSH apply 读一次)
  ├─ CLI 开关管理 (src/cli/features.mjs → src/cli/feature-store.mjs → plugin/feature-settings.mjs)
  └─ 开发实验/回放/测试 (bench/*, test/*, bench/passive-replay.mjs)

核心不得反向依赖 MCP、宿主插件、bench、test 或 node_modules。
.restaurant/ 只能由私有库单向显式 promote 生成；不提供云同步或并发多机同步承诺。
```

## 2. 关键约束

- **无自动会话采集、无旧正文历史与无自动注入**：`0.4.2` 不包含 R1 自动会话采集 hooks、`history_*` 取证库或旧正文历史快照；更新卡片会覆盖当前正文，版本号仅用于乐观并发控制而非历史回放。工具不自动向模型注入提示或上下文：宿主层完全可选，实验开关（`md-nudge`、`dsh-shadow`、`dsh-prefetch`、`dsh-hit-notice`）默认全 `false`，显式宿主布尔覆盖优先于 `local`/`global`，DSH 开启时也仅本地统计且不注入上下文、不改工具结果。
- **固定版本与离线本地安装 CLI**：本次目标版本固定安装 `npm install -g agent-lavatory@0.4.2`（本地 `.tgz` 离线包仍可保留用于离线安装与历史对比）；项目本地记忆安装入口固定为 `lavatory setup --workspace "<现存Git根绝对路径>" --json`（可信源码可用 `node src/cli/cli.mjs` 代替 `lavatory`；要求 Node.js `>= 24.15.0` 内置 FTS5 及 Git），仅安装项目本地记忆、不改 MCP/Hook，已存在时严格核验不覆盖，旧库需另备份升级，失败时保留现场并可回退 `doctor --json` 核验；日常使用本地已安装的 `lavatory` CLI、项目内薄垫片 `node .lavatory/tools/lav.mjs` 或本地启动的可选 MCP，已安装后完全离线运行，不调用额外模型。
- **无授权不改项目规则**：`init` 只在项目内创建/更新 `.lavatory/` 与 `.gitignore` 条目；不会改写用户 `AGENTS.md`、`README.md`、正式文档，也不会自动创建 `.restaurant/`。
- **Git 私有边界与拒绝风险**：`init` 会检查 `.lavatory/` 是否被 Git 忽略；若检测到私有文件已被 Git 跟踪、`.gitignore` 存在明确否定规则（例如重新纳入 `.lavatory/` 的规则），或忽略规则写入失败，则返回 `ok:false`、`code:GIT_PRIVACY_UNSAFE`，且不创建私有文件、不修改旧库。`.gitignore` 只防误提交，不是访问控制或加密；手动强制添加或提交私有文件仍会泄露，本工具不承诺云同步或并发多机同步。
- **引擎降级保护（`ENGINE_DOWNGRADE_BLOCKED`）**：若项目内已下沉的 `.lavatory/.internal/lav-engine.mjs` 版本高于当前运行的 CLI 引擎版本，`init` 返回 `ok:false`、`code:ENGINE_DOWNGRADE_BLOCKED`，拒绝静默降级且不覆写现有引擎、薄垫片或旧库。
- **FTS5 运行时门禁（拒绝且不落盘）**：要求 Node.js >= 24.15.0 且内置 `node:sqlite` 含 FTS5；Node `22.13.0` 官方 Windows 构建不含 FTS5，实测 `init` 失败。缺少 FTS5 时 `init` 返回 `ok:false`、`code:SQLITE_FTS5_UNAVAILABLE`，在落盘前拒绝，不创建私有文件、不修改旧库或旧 `.lavatory/`；升级办法是先停写并备份整个 `.lavatory/`，安装/切换到 Node.js >= 24.15.0 官方构建后重开进程，只用本地已安装的 `lavatory init` 重试。
- **项目内引擎与 MCP 只读默认**：引擎随项目下沉到 `.lavatory/.internal/lav-engine.mjs`，`.lavatory/tools/lav.mjs` 是薄垫片；`init` 即使不加 `--force` 也会在缺失或内容不同时刷新生成的引擎与薄垫片，因此升级前先停写并备份整个 `.lavatory/`，勿用旧薄垫片自升级；`shim --version` 输出包含引擎版本。MCP 默认 `readonly`（3 个读工具），显式 `--mode full` 或 `LAVATORY_MODE=full` 才暴露写工具，显式 `--mode` 优先；Agent 不应直接读取 `.lavatory/.internal/`。
- **诊断与重建契约**：`doctor --json` 只返回 `ok`、`version`、`engine_version`、`project_engine_version`（`string|null`）、`schema_version`（`number|null`）、`node_version`、`initialized`、`git_privacy`（`ignored` / `tracked` / `not_ignored` / `not_git` / `unknown`）、`handoff`（`present` / `missing`），不输出任何项目标识、路径、正文或环境变量；`ok:true` 只表示诊断成功执行，必须逐项核对各字段（版本、Schema、Git 隐私与 handoff）。`rebuild --json` 从私有库重建 `HANDOFF.md` 与视图投影，不修改 `.restaurant/`。
- **写入一致性与焦点语义**：普通卡片禁止使用保留 key `current`；同一批 `apply` 中出现多个/重复 focus 会被拒绝；已有同名普通卡不会在未提供显式版本时自动覆盖（冲突返回 `VERSION_CONFLICT`）。`focus.expectedVersion` / `expected_version` 与 `focus --expected-version` 可选，显式版本冲突返回 `VERSION_CONFLICT`；未提供版本的旧焦点用法保持最后写入者胜。写入事务已提交但 `HANDOFF.md` 刷新失败时，返回 `ok:true`、`committed:true`、`projection_warning:'HANDOFF_REFRESH_FAILED'`，文本提示已提交勿重试，并可用 `rebuild --json` 重建。
- **本地存储不等于绝不外发**：工具自身不主动上传，但当宿主或 Agent 使用 CLI、MCP 或读文件时，用户/Agent 主动读出的项目内容可能进入宿主及模型服务上下文，受宿主与模型服务商策略约束；不要在记忆中存放高敏感凭据。
- **兼容与旧结论以源码为准**：旧文档、历史卡片或兼容结论若与当前实现冲突，以当前源码与测试为准；卡片中的路径、约束和结论使用前应回到源码核验。
- **模式与公开内容显式优先**：MCP 模式优先级为显式 `--mode` > `LAVATORY_MODE` > `readonly`，保留 `full` 与非法模式报错；公开 `.restaurant/` 只在显式执行 promote 时更新，不自动上传或发布到远端。

## 3. 高层验收表

| 边界 | 高层验收标准 | 主要回归证据 |
| :--- | :--- | :--- |
| 核心独立下沉 | 真实 CLI `init` 在隔离临时工作区生成私有库后，工作区脱离安装目录且无 `node_modules`，仅靠下沉工具即可跨进程写入、读取并重建 `HANDOFF.md`；不额外创建根目录文档或 `.restaurant/`，不改用户 `AGENTS.md`/`README.md` | `test/core/product-boundary.test.mjs`、`test/cli/cli.test.mjs` |
| 私有数据与投影 | `.lavatory/` 为本地私有状态，可整体删除；`HANDOFF.md`/`views` 可重建；公开层只能由显式 promote 单向生成 | `test/e2e/degradation.test.mjs`、`test/restaurant/promote.test.mjs` |
| CLI 与下沉工具 | `init`/`focus`/`save`/`read`/`map`/`prep` 等命令可独立运行；读帮助与维护帮助分相位；非法首位置命令快速报错不挂起 | `test/cli/cli.test.mjs`、`test/core/lav-engine.test.mjs` |
| MCP 接入 | 无模式默认只读 3 工具且不建库；显式 `full` 暴露 5 工具；显式 `--mode` > `LAVATORY_MODE` > `readonly`；非法模式快速报错；无参数及 `--mode`/`--workspace` 入口可用 | `test/mcp/mcp.test.mjs`、`test/cli/cli.test.mjs` |
| 版本与诊断 | `package.json`、引擎 `ENGINE_VERSION` 与插件清单一致为 `0.4.2`，`SCHEMA_VERSION=3`；`shim --version` 含引擎版本；`init` 对高于当前引擎的项目库返回 `ENGINE_DOWNGRADE_BLOCKED`；`doctor --json` 仅输出契约安全字段，`rebuild --json` 可重建投影 | `test/mcp/mcp.test.mjs`、`test/hosts/plugin-manifests.test.mjs` |
| 写入与投影恢复 | 普通卡 `current` 拒绝、同批重复焦点拒绝、已有同名普通卡不自动覆盖；`focus` 可选显式版本冲突返回 `VERSION_CONFLICT`；已提交但交接刷新失败返回 `projection_warning:'HANDOFF_REFRESH_FAILED'` 且不要求重试 | `test/mcp/mcp.test.mjs`、`test/core/maintenance.test.mjs` |
| 宿主层可选性 | 软提醒 exit 0 不阻断、不改写用户文件；DSH 默认不观察，显式 shadow 只记录统计不注入上下文；无自动会话采集 | `test/hooks/md-nudge.test.mjs`、`test/hosts/passive-dsh.test.mjs`、`test/hosts/passive-timing.test.mjs` |
| 开发实验隔离 | `bench/`、`test/`、`passive-replay` 不进入发布包；评估与回放仅用于实验验证，不承诺产品收益 | `package.json` 发布白名单、`bench/README.md` |

## 4. 运行机制分级与远景

- **稳定运作 — 如何让记忆对 Agent 有用（读侧）**：将当前焦点、高优先级踩坑告警（`note:negative`）与活跃索引投影为自适应 `.lavatory/HANDOFF.md`（小库直接内联正文，大库按域输出 `.lavatory/views/<domain>.md`），供新会话零 shell 先读；深挖时支持排除式分层读（`read --all --exclude-domain`）、FTS5/CJK 检索与单项目只读默认 MCP（`lav_map` / `lav_search` / `lav_read`）；归档与被取代的旧结论在 SQLite 物理隔离，避免误读回潮。
- **稳定运作 — 如何让 Agent 沉淀记忆（写侧）**：全程零额外模型调用，`init` 不自动捕获对话；Agent 通过 `lavatory save`、`patch` 或单次原子批写 `apply --stdin`（支持 `--strict` 确定性质量与隐私检查）显式落盘，配 `expected-version` 乐观并发锁、Git 隐私保护（`GIT_PRIVACY_UNSAFE`）、FTS5/引擎防降级门禁与 `rebuild` 投影恢复；无 shell 环境可将草稿投入 `.lavatory/inbox/`；成熟且可公开的卡片经显式 `lavatory promote --apply` 单向生成纯静态 `.restaurant/`。
- **实验机制（默认关闭，不作生产承诺）**：`PreToolUse` `.md` 软提醒 Hook（默认关闭，可由 `LAVATORY_MD_NUDGE=1` 或开关 `md-nudge` 开启，hook 可选动态读取同包配置且显式环境变量优先，无状态，`exit 0` 不阻断，不覆盖 shell 重定向；Windows Claude Code `2.1.300` 实际 `--plugin-dir` 真实 `PreToolUse` + `scripts/verify-claude-local.mjs` 固定本地模拟模型端点已验默认 off `debug-notes.md` 不提示、开启 `debug-notes.md` stream 与下次请求收到提醒、开启 `README.md` 不提示，三次写入均成功；非真人/付费模型；AGY 使用 `PostToolUse` 保留成功非空结果并追加，Windows AGY CLI `1.6.6` `--no-server` 源码版已实测两独立单根会话无参 `lav_map` 各读各自项目、开启 `md-nudge` 后真实 `write_file` 模型逐字收到提示且正式 `README-*.md` 静默，仅确认 CLI 链不宣称桌面或全宿主，其他宿主真实 hook 仍未验）；DSH 被动路径影子观察与离线策略回放（在 `apply` 时读一次配置，需显式开启 `shadow: true` 或 `dsh-shadow`，`dsh-prefetch` 默认关闭，仅记录本地统计，**绝不向模型注入上下文或修改工具结果**，不假设外部宿主已接入）。
- **长期远景 — 语义层面调度优化 Harness 行为**：在保持“消费自由、生产受控”和诚实边界的前提下，让沉淀下来的结构化项目认知成为未来 Agent Harness 的语义底座，按任务意图与工作区边界精准供给最小上下文、减少无效探索与重复试错，并防止过时认知回潮。

## 5. 产品地图

以下分层为**职责逻辑分组**，同一文件或目录可能交叉承担多层职责，**不是**物理强隔离目录，也不是安全/权限沙箱。仓库不设空占位目录，也不引入插件 SDK、动态加载器或额外运行时。

| 层级 | 定位 | 真实代码位置 | 默认 / 可选 |
| :--- | :--- | :--- | :--- |
| **核心** | 记忆引擎、Schema/锁/门禁、离线 CLI、共享协议数据与匹配/策略原语 | `src/core/lav-engine.mjs`、`src/core/version.mjs`、`src/core/passive-contract.mjs`、`src/core/passive.mjs`、`src/core/passive-policy.mjs`、`src/cli/cli.mjs` | **核心默认**（本地离线，零外部模型调用） |
| **能力** | 可复用的只读/写侧接口、展示、诊断、公开晋升与被动编解码 | `src/mcp/launcher.mjs`、`src/mcp/server.mjs`、`src/cli/show*.mjs`、`src/hosts/passive-protocol.mjs` | 按需调用；MCP 裸启动默认 `readonly` |
| **内置功能** | 直接组合核心与能力的小功能单元及开关配置 | `src/hooks/md-nudge.mjs`（软提醒）、`src/features/hit-notice.mjs`（一次性无卡片命中提示）、`plugin/feature-settings.mjs`（只读零依赖开关解析）、`src/cli/feature-store.mjs` / `src/cli/features.mjs`（CLI 开关读写） | **默认全关闭**（`host > local > global > default`） |
| **宿主** | 具体 Coding Agent 的薄适配与生命周期管理（TTY、stderr、注册/销毁、快照 worker） | `src/hosts/dsh-plugin.mjs`、`src/hosts/passive-snapshot-worker.mjs`、`src/hosts/codex-paths.mjs` | **全部可选**；DSH 须显式 `shadow: true` 且绝对路径 workspace |
| **预设** | 现有默认选择与规则组合 | `plugin/rules/AGENTS.md`、`plugin/skills/lavatory-workflow/SKILL.md` | **可选接入**；`init` 不自动改写用户仓库规则 |
| **插件清单** | 面向各宿主的接线配置（hooks、MCP、插件元数据） | `plugin/.claude-plugin/plugin.json`、`plugin/.codex-plugin/plugin.json`、`plugin/dsh-bundle.patch.yml`、`plugin/hooks*.json`、`plugin/mcp_config.json` | **可选接线**；不包含独立运行时 |

### 扩展方式与专用 Agent 边界

- **逻辑分组可交叉**：例如 `src/hosts/passive-protocol.mjs` 既承载能力层的 `normalize`/`preview`，又消费核心层的唯一宿主表；判断归属以职责和依赖方向为准，不为凑分层拆分空目录。
- **增加新宿主**：在 `src/core/passive-contract.mjs` 补齐 1 条冻结宿主描述符，并在 `src/hosts/passive-protocol.mjs` 补齐 `normalize`（及可选 `preview`）、对应 `plugin/*` 清单接线与 `test/hosts/passive-*.test.mjs` 回归；核心引擎严禁反向依赖宿主。
- **增加新功能**：直接组合既有核心与能力原语，有真实代码时置于 `src/features/<name>.mjs`，由宿主层负责环境检测（如 TTY/stderr）、注册与销毁；不新增公共 SDK、动态加载器或虚构运行时。
- **专用 Agent 边界**：Agent Lavatory 是轻量、本地、离线的项目记忆与仓库卫生层，不内置重型多 Agent 编排或常驻守护进程；专用 Agent 可在未来外置调用既有接口，**不获得隐式写权限**。
- **无虚构权限隔离**：分层、`.gitignore` 与“只读默认”用于防误用和防误提交，不构成操作系统级权限隔离、加密或沙箱边界。
