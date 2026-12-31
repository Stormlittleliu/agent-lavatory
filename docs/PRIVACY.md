# 隐私与数据边界

`agent-lavatory` `0.4.2`（本次目标版本；版本以 `package.json` 为准，Schema 仍为 `v3`）采用本地优先、默认私有的设计原则。固定版本安装：`npm install -g agent-lavatory@0.4.2`（保留本地 `.tgz` 离线安装与历史对比）。历史版本、旧隐私策略与已移除的 v0.2.1 R1 会话采集保留在 Git 历史与标签 `0.2.1`。

## 工具本身：无遥测、不主动上传

- **无遥测**：不收集使用统计、崩溃报告或设备标识。
- **不主动上传与离线本地 CLI**：工具不向远端服务上传文档、配置或项目元数据，没有账号体系或云同步；本地已安装的 `lavatory` CLI、项目内薄垫片 `node .lavatory/tools/lav.mjs` 与本地 MCP 均离线运行，也不调用额外模型。
- **无自动会话采集、无旧正文历史与无自动注入**：不包含自动会话采集 hooks、`history_*` 取证数据库或旧正文历史快照；更新卡片会覆盖当前正文，`version` 仅用于乐观并发控制，不是历史回放。工具不自动向模型注入提示或上下文；4 个实验开关（`md-nudge`、`dsh-shadow`、`dsh-prefetch`、`dsh-hit-notice`）默认全关闭，按 **宿主显式布尔 > 项目级 `<root>/.lavatory/features.json` > 用户级 `~/.config/agent-lavatory/features.json`（测试环境 `LAVATORY_CONFIG_DIR`）> 默认 `false`** 解析（不信任项目可用宿主显式关闭，开关不授予 MCP 写能力，详见 [参考手册](reference.md)）。DSH 宿主插件仅在显式绝对路径 `workspace`、`ctx.on` 且 `dsh-shadow` 为 `true` 时在本地统计匹配，不注入上下文、不改工具结果；`dsh-prefetch` 与 `dsh-hit-notice` 均依赖 `dsh-shadow`，再开启 `dsh-hit-notice` 后命中时仅向 TTY 的 `stderr` 写一行固定提示，每个实例最多一次，不含路径、键名或正文。可选 `PreToolUse` `.md` 软提醒的 `LAVATORY_MD_NUDGE` 环境变量存在且严格等于 `'1'` 时显式开启（优先于配置文件），脚本无状态，不写入临时目录或冷却文件（Windows Claude Code `2.1.300` 已通过本地模拟模型端点验证，非真人/付费模型；AGY 及其他真实 hook 仍未验）。
- **不承诺并发多机同步**：不提供云端、多机并发或跨设备同步能力；私有库是单机本地 SQLite，跨机与多人协作需自行通过 Git 审阅公开静态内容。
- **安全诊断不输出私有上下文**：`doctor --json` 只返回版本、初始化状态、Git 隐私状态与交接投影状态等契约字段，不输出任何项目标识、路径、正文或环境变量；`shim --version` 包含引擎版本；`ok:true` 只表示诊断成功执行，仍需逐项核对各字段。
- **不承诺收益**：工具只提供可追溯的本地记忆；记忆可能过期或写错，可能导致误导，实际效果取决于项目与使用方式，最终以源码和测试为准。

## 本地私有数据（`.lavatory/`）

所有私有项目记忆仅保存在本机 `<project>/.lavatory/`：

- `.lavatory/.internal/lavatory.sqlite` — 私有 SQLite 数据库（含 `project_meta`、卡片正文与状态）。
- `.lavatory/.internal/lav-engine.mjs` — 可独立下沉的零依赖单文件引擎（物理隔离，禁止 Agent 直接读取）。
- `.lavatory/HANDOFF.md` — 派生的只读交接投影（`<= 50` 行），可由私有库重建。
- `.lavatory/tools/lav.mjs` — 薄垫片，转发至内部引擎。
- `.lavatory/views/` — 派生的只读域视图，可重建。
- `.lavatory/inbox/` — 无 shell Agent 投递的待处理 Markdown 草稿。
- `.lavatory/features.json` — 可选的项目级实验开关（仅在 `.lavatory/` 为非符号链接目录且存在普通非符号链接 `HANDOFF.md` 时读取，不向上查找；格式 `{version:1,features:{键:boolean}}`，缺键继承）。用户级配置位于 `~/.config/agent-lavatory/features.json`（测试环境可用 `LAVATORY_CONFIG_DIR` 指定绝对目录直接存放 `features.json`），仅存布尔开关，不含项目内容；详情见 [参考手册](reference.md)。

项目本地安装固定使用 `lavatory setup --workspace "<现存Git根绝对路径>" --json`（需 Node.js `>= 24.15.0` 内置 FTS5 与 Git；可信源码可用 `node src/cli/cli.mjs` 代替 `lavatory`）：仅安装项目本地记忆，已存在时严格核验且不覆盖，旧库需另行备份升级，不修改 MCP 或 Hook。

`lavatory init` 会尝试将 `.lavatory/` 加入项目 `.gitignore`，干净克隆不包含任何本地私有状态。若检测到私有文件已被 Git 跟踪、忽略规则包含明确否定规则（例如重新纳入 `.lavatory/`），或忽略规则写入失败，`init` 会 fail-closed 返回 `ok:false`、`code:GIT_PRIVACY_UNSAFE`，不会创建私有文件，也不会修改已有私有库。若项目内已下沉引擎版本高于当前 CLI 版本，`init` 同样 fail-closed 返回 `ok:false`、`code:ENGINE_DOWNGRADE_BLOCKED`，拒绝静默降级且不覆写现有引擎、薄垫片或已有私有库。当前运行时要求 Node.js >= 24.15.0 且内置 SQLite 含 FTS5；Node `22.13.0` 官方 Windows 构建不含 FTS5，实测 `init` 失败。若内置 SQLite 缺少 FTS5，`init` 返回 `ok:false`、`code:SQLITE_FTS5_UNAVAILABLE` 并拒绝且不落盘（不创建私有文件、不修改已有私有库）；升级办法是先停写并备份整个 `.lavatory/`，升级到 Node.js >= 24.15.0 官方构建后用本地已安装的 `lavatory init` 重试。注意 `init` 即使不加 `--force` 也会刷新生成的内部引擎与薄垫片。`.gitignore` 只用于降低误提交风险，不是访问控制或加密；手动强制添加/提交 `.lavatory/` 仍会泄露私有正文与元数据。初始化不会改写用户的 `AGENTS.md`、`README.md` 或正式文档，也不会未经显式操作创建 `.restaurant/`。

## 宿主与模型上下文边界

「本地」只说明工具本身把数据存在本机且不主动上传，**不等于**内容永不离开本机。当宿主或 Agent 通过 CLI、MCP 工具或文件读取主动读取 `.lavatory/` 或 `.restaurant/` 内容时，这些文本会进入宿主及对应模型服务的上下文，受宿主与模型服务商的隐私策略约束。请勿在项目记忆中存放高敏感凭据。

## 公开静态对象（`.restaurant/`）

- `.restaurant/` 纳入 Git 管理，属于**公开产物**，只在显式执行 `lavatory promote --apply` 时从可晋升卡片单向生成，不自动发布、不上传到远端、不反向写回私有库。
- `.restaurant/` 遵循纯静态文档规范，只包含声明式 Markdown，不包含脚本、可执行代码或可执行指令；`rebuild --json` 只重建 `.lavatory/` 投影，不写入 `.restaurant/`。
- 绝不要把密钥、私有标识或本机路径晋升到 `.restaurant/`。
- `lavatory promote --dry-run` / `--apply` 在写入前会运行静态正则 Lint，拦截常见密钥（`sk-`、`ghp_`、`github_pat_`、`npm_`、`AKIA`、私钥块、长 `Bearer`）、本机绝对路径（Windows / POSIX）、易碎源码行号与深层路径，以及脚本内容（`<script`、`javascript:`）。
- **Lint 的局限**：正则检查属于启发式防护，并非完整 DLP，可能漏报拆分/编码/自定义格式的敏感信息。执行 `lavatory promote --apply` 前请先审阅 `--dry-run` 输出，并在提交前人工检查 `.restaurant/` diff。

## 退出、导出与删除

- **退出**：从宿主移除 MCP/hook/插件配置即可停止接入，退出过程不上传任何数据。
- **诊断与重建**：`doctor --json` 只读且不输出项目标识、路径、正文或环境变量；`rebuild --json` 从私有库重建 `HANDOFF.md` 与域视图投影，不上传数据。若写入返回 `ok:true`、`committed:true`、`projection_warning:'HANDOFF_REFRESH_FAILED'`，表示写入已提交、不要重试，直接通过 `rebuild --json` 重建投影即可。
- **导出**：使用 `lavatory export --out <abs-dir>`（或薄垫片）将活跃卡片导出为外部目录中的 Markdown 文件（拒绝写入 `.lavatory/` 内）。
- **删除**：因为 L1 SQLite 使用短期连接与 `DELETE` 日志模式，可直接删除 `<project>/.lavatory/` 彻底清除本地记忆（不可恢复，请先按需导出）。
- **撤回公开内容**：`.restaurant/` 是普通仓库文件，通过修改或移除对应文件/重新 `promote --apply` 即可更新。
