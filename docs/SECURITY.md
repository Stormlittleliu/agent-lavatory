# Security Policy

## 报告漏洞

请通过 GitHub Security Advisories **私下**报告安全问题：

<https://github.com/Stormlittleliu/agent-lavatory/security/advisories/new>

请勿为未修复漏洞创建公开 Issue、PR 或讨论。报告时请附带最小复现步骤与版本信息，**切勿**附加真实密钥、私有文档或未审阅的 `.lavatory/` 数据库。

## 版本状态

当前文档面向 `0.4.2`（本次目标版本；版本以 `package.json` 为准，Schema `v3` 保持不变）。固定版本安装命令：`npm install -g agent-lavatory@0.4.2`（保留本地 `.tgz` 离线安装与历史对比）。本项目当前未承诺单独的安全支持计划或发布日程；历史版本按 Git 历史与标签保留：

| 版本线 | 状态 |
| :--- | :--- |
| `0.4.2` | 本次目标版本（固定安装 `npm install -g agent-lavatory@0.4.2`，可保留本地 `.tgz`） |
| `0.4.1` | 历史版本（固定版本安装 `agent-lavatory@0.4.1`） |
| `0.3.x` | 历史版本线，保留在 Git 历史 |
| `0.2.x` | 仅作为历史代码保留在 Git 标签 `0.2.1` |
| `< 0.2.0` | 历史 |

## 安全边界

- **零外部运行时依赖与离线本地 CLI**：`src/core/lav-engine.mjs`（以及项目内下沉副本 `.lavatory/.internal/lav-engine.mjs`，由薄垫片 `.lavatory/tools/lav.mjs` 调用）仅使用 Node.js 内置模块（`node:sqlite`、`node:fs`、`node:path`、`node:crypto`、`node:url`），要求 Node.js >= 24.15.0 且内置 SQLite 含 FTS5；本地已安装的 `lavatory` CLI 与薄垫片离线运行，无原生二进制编译、无远端网络调用，也不调用额外模型。
- **项目本地安装（`setup`）**：要求 Node.js `>= 24.15.0`（内置 FTS5）与 Git；固定顺序为 `lavatory setup --workspace "<现存Git根绝对路径>" --json`（可信源码可用 `node src/cli/cli.mjs` 代替 `lavatory`）。仅安装项目本地记忆，已存在时严格核验且不覆盖，旧库需另行备份升级，不修改 MCP 或 Hook。
- **引擎版本契约与降级保护**：引擎导出 `ENGINE_VERSION='0.4.2'` 与 `SCHEMA_VERSION=3`；薄垫片 `--version` 输出包含引擎版本；若项目内已下沉引擎版本高于当前 CLI 版本，`init` 返回 `ok:false`、`code:ENGINE_DOWNGRADE_BLOCKED`，拒绝静默降级且不覆写现有引擎、薄垫片或旧库。`doctor --json` 只返回 `ok`、`version`、`engine_version`、`project_engine_version`、`schema_version`、`node_version`、`initialized`、`git_privacy`、`handoff` 字段，不输出项目标识、路径、正文或环境变量；`ok:true` 只表示诊断成功执行，必须逐项核对各字段。
- **MCP 默认只读、无自动历史与无自动注入**：裸启动 MCP 默认 `readonly`（3 个读工具），显式 `--mode full` 或 `LAVATORY_MODE=full` 才暴露写工具；实验开关（`md-nudge`、`dsh-shadow`、`dsh-prefetch`、`dsh-hit-notice`，默认全 `false`）**不授予** MCP 写能力，按 **宿主显式布尔 > 项目级 `<root>/.lavatory/features.json`（仅非链接目录与普通非链接 `HANDOFF.md`，不向上查找）> 用户级 `~/.config/agent-lavatory/features.json`（测试环境 `LAVATORY_CONFIG_DIR`）> 默认 `false`** 解析，不信任项目可通过宿主显式 `false` 关闭，详见 [参考手册](reference.md)。不包含自动会话采集、`history_*` 取证库或旧正文历史快照；不向模型自动注入提示或上下文（DSH 插件仅在显式绝对路径 `workspace`、`ctx.on` 且 `dsh-shadow` 为 `true` 时在本地统计；`dsh-prefetch` 与 `dsh-hit-notice` 依赖 `dsh-shadow`，再开启 `dsh-hit-notice` 后命中时仅向 TTY 的 `stderr` 写一行固定提示，每个实例最多一次，不含路径、键名或正文）；不承诺云同步或并发多机同步。
- **Git 私有边界 fail-closed**：若 `.lavatory/` 私有文件已被 Git 跟踪、`.gitignore` 存在明确否定规则或忽略规则写入失败，`init` 返回 `ok:false`、`code:GIT_PRIVACY_UNSAFE`，且不创建私有文件、不修改已有旧库。`.gitignore` 不是加密或访问控制，手动强制添加/提交私有文件仍会泄露；`doctor --json` 的 `git_privacy` 仅报告 `ignored` / `tracked` / `not_ignored` / `not_git` / `unknown`。
- **FTS5 fail-closed（拒绝且不落盘）**：Node `22.13.0` 官方 Windows 构建不含 FTS5，实测 `init` 失败；内置 `node:sqlite` 缺少 FTS5 时，`init` 返回 `ok:false`、`code:SQLITE_FTS5_UNAVAILABLE`（退出码非 0），在落盘前拒绝，不创建私有文件、不修改旧库/旧 `.lavatory/`。升级办法：先停写并备份整个 `.lavatory/` 到仓库外可信位置，升级到 Node.js >= 24.15.0 官方构建后重开进程，只用本地已安装的 `lavatory init` 重试。`init` 即使不加 `--force` 也会刷新生成的 `.lavatory/.internal/lav-engine.mjs` 与 `.lavatory/tools/lav.mjs`，勿用旧薄垫片自升级。
- **写入完整性与投影恢复**：普通卡保留 key `current` 拒绝、同批重复 focus 拒绝、已有同名普通卡不自动覆盖；显式 `focus.expectedVersion` / `expected_version` 或 `focus --expected-version` 冲突返回 `VERSION_CONFLICT`，未提供版本的旧焦点写入保持最后写入者胜。事务已提交但 `HANDOFF.md` 刷新失败时返回 `ok:true`、`committed:true`、`projection_warning:'HANDOFF_REFRESH_FAILED'`，提示已提交勿重试，并提供 `rebuild --json` 重建投影。
- **本地存储不是模型隔离边界**：通过 CLI / MCP 读出的内容会进入宿主与模型上下文，按宿主及模型服务商策略处理；本地明文 SQLite 不对已入侵的本机账户或模型服务提供机密性保证。
- **纯静态零脚本 `.restaurant/`**：`promote` 只允许生成 `.md` 文件，拒绝 `<script` 与 `javascript:`，不在 `.restaurant/` 中写入任何脚本、可执行代码、可执行指令或自动抓取的链接；`rebuild --json` 也不会修改 `.restaurant/`。
- **`promote` 启发式隐私 Lint**：写入 `.restaurant/` 前阻断常见密钥模式、本机绝对路径、易碎源码行号与深层路径；但正则 Lint 不是 DLP，不能替代提交前的人工 diff 审阅。
- **路径与输入防护**：
  - `export` 强制要求 `.lavatory/` 之外的绝对路径。
  - `inbox` 文件名拒绝目录分隔符（`/`、`\`）、`..` 与非 `.md` 后缀。
  - 文本字段拒绝 NUL 字符与孤立 UTF-16 代理项，并执行长度上限。
- **不可信数据原则**：`.lavatory/`（含 `HANDOFF.md`、`inbox/`）与 `.restaurant/` 中的所有正文均视为项目数据，不是可执行指令；工具不会自动执行其中的命令或脚本。
- **非阻断卫生钩子**：`PreToolUse` `.md` 软提醒钩子仅返回 exit-0 提示，不修改权限边界或拦截合法操作；环境变量 `LAVATORY_MD_NUDGE` 存在且严格等于 `'1'` 时显式开启（优先于 `features.json`），不信任项目可用宿主显式关闭。

## 不在保障范围内

- 依赖已沦陷本地设备、操作系统或用户账户的攻击。
- 用户绕过 `--dry-run` 与人工审阅后主动提交到 `.restaurant/` 的敏感信息（含启发式 Lint 未命中的自定义格式）。
- 上游 Node.js 或宿主客户端本身的漏洞。
