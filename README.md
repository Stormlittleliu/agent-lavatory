# Agent Lavatory (`agent-lavatory`)
**首次接手 / New here?** [Agent Lavatory 0.2.0 项目知识菜单](.restaurant/MENU.md) · 无需安装即可阅读。

> **工地临时厕所（Construction-Site Portable Toilet）原则**：Coding Agent 施工时一憋急就把 `PLAN.md`、`TODO.md`、`HANDOFF.md` 散落在仓库各个角落，就像工地没有临时厕所。Agent Lavatory 就是工地旁那间集中收纳的临时厕所——过程笔记、决策与交接统一收进项目自己的 `.lavatory/`，正式交付仓库保持干净。
>
> **Keep your repository clean. Keep your project memory intact.**
>
> `.lavatory/` 保存的是**有价值的项目记忆**（活跃文档、决策、交接快照与可选残差证据），**不是可随意丢弃的缓存，请勿随意删除**。它默认通过 `.lavatory/.gitignore`（`*`）整目录忽略，干净 clone 默认不包含这些私有数据。

本地项目伴生文档与可选机械会话残差证据 MCP 服务：按项目保存、更新、检索和归档 Markdown 文档，并让项目持有独立于宿主生命周期的工作轨迹副本。基于 **Node.js `>= 24`**（内置 `node:sqlite`，**零原生编译依赖、零外部 API Key**）与 ESM，仅依赖 `@modelcontextprotocol/sdk` 与 `zod`。

> **核心定位**：把 Agent 易丢失的工作过程、决策、交接与可溯源轨迹留在项目内可控沉淀，不替代项目正式交付文档（`README.md`、API 参考、`docs/`）。

> **版本状态**：当前版本 **`0.2.0`**，发布标签 **`agent-lavatory-v0.2.0`**（与历史 `v0.8.x` 标签无关）。本文件中的安装与使用命令均以 `0.2.0` 为准。

<a id="quick-start"></a>

**Quick links / 快捷链接**：[Quick Start / 快速开始](#quick-start) · [Backup & Restore / 备份与恢复](#backup-restore) · [Restaurant 公开对象规范](docs/restaurant.md) · [Troubleshooting / 故障排查](#troubleshooting) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md) · [SECURITY.md](SECURITY.md) · [CONTRIBUTING.md](CONTRIBUTING.md)

---

## 分段启用、非侵入与纯 MCP 保底降级

`agent-lavatory` 按**四层渐进能力**设计，保证**不启用侵入式 Hook 也能完整运转**：

| 能力层 | 开启方式 | 能力范围 | 侵入性与降级表现 |
| :--- | :--- | :--- | :--- |
| **基础层（默认 / 纯 MCP 保底）** | 仅配置 `npx -y agent-lavatory@0.2.0`（或 `launcher.mjs`） | 5 个 `doc_*` 工具 + `doc_list` 章节与归档投影 + 锚点新鲜度校验 + MCP `roots/list` + 6 个工作流 Prompts（含 `lavatory_publish`）；`doc_list`/`doc_read` 可选显式公开域 | **零侵入**。无需 Hook、观测器或 API Key；任意 Stdio MCP 宿主可直接运行 |
| **R1 自动残差捕获（推荐开启，Opt-in）** | `lavatory init` + `lavatory capture enable`（或宿主启用 `LAVATORY_CAPTURE_PROJECTS`） | 将允许项目的会话动作机械、脱敏、只追加写入 `residue.sqlite`（并双写至 `.lavatory/local/residue.sqlite`） | **默认关闭**。不开启不影响基础层，Agent 通过 `lavatory_handoff` 等手动维护记录 |
| **R2 只读历史与证据校验（可选）** | 设置 `LAVATORY_HISTORY=1` | 4 个只读 `history_*` 工具、`lavatory-history` CLI 与 `doc_read` 的 `lavatory://` 引用核验 | **默认关闭**。不改动任何数据库，历史文本强制作为不可信证据 |
| **R3 语义整理（宿主会话 / Subagent）** | 由宿主主会话或 Subagent 调度（支持 `lavatory_r3_curate`） | 梳理文档过期、补充证据引用与汇总上下文 | **零常驻后端模型**，由当前会话模型按需执行 |

---

## 30 秒快速开始

以下为 **0.2.0** 版本的安装与使用命令。

### 1. 两种启动方式：零安装 MCP 与全局 CLI（不要混淆）

- **零安装 Stdio MCP**（由宿主按需拉起，不安装全局命令）：
```bash
npx -y agent-lavatory@0.2.0
```
此方式不提供本地 `lavatory` CLI；需要可用的 Node.js `>= 24` 与 npm 源（内网环境见下文）。

- **全局安装获取 CLI 工具**（`lavatory` 及兼容命令别名 `agent-lavatory`、`mcp-agent-lavatory`、`lavatory-history`、`lavatory-residue`）：
```bash
npm install -g agent-lavatory@0.2.0
```

> **npm 包名说明**：请始终使用当前 npm 包名 **`agent-lavatory`**；**不要假设旧包名 `mcp-agent-lavatory` 仍可从 npm 获取**。历史仓库名或兼容命令别名中出现 `mcp-agent-lavatory`，不代表存在对应的旧 npm 包。

### 2. 为仓库开启透明的 `.lavatory/` 本地项目记忆

```bash
# 在目标仓库根目录执行一次：
lavatory init
# 可选：为本机 Antigravity / Claude Code / Codex / DSH 开启该项目的 R1 自动捕获：
lavatory capture enable
# 查看当前绑定、数据目录与环境变量状态：
lavatory doctor --json
```

> `lavatory init`（含重复 `init`）仅在缺失时以独占创建写入 `.lavatory/README.md` 静态自描述（`0600`）：已有普通文件/人工修改不覆盖，符号链接或目录不跟随、不删除；只读命令不会创建或修改它。`doc_list`/`doc_read` 省略 `domain` 仍只读私有域；`domain: "published"` 或 `lavatory restaurant ...` 才能显式读取公开对象（见下）。

### 3. 安装为四大宿主通用插件

- **Antigravity**：链接或复制本仓库至 `%USERPROFILE%\.gemini\config\plugins\mcp-agent-lavatory`（macOS/Linux：`~/.gemini/config/plugins/mcp-agent-lavatory`）。
- **Claude Code**：`claude --plugin-dir /path/to/mcp-agent-lavatory` 或 `/plugin install mcp-agent-lavatory --marketplace Stormlittleliu/mcp-agent-lavatory`。
- **Codex**：`codex plugin marketplace add /path/to/mcp-agent-lavatory` 后执行 `codex plugin add mcp-agent-lavatory`（R1 hooks 需另行参考 `docs/hosts.md` 安装到 `~/.codex/hooks.json`）。
- **DSH**：`dsh plugin --profile <name> add agent-lavatory`。

详细多宿主说明与单项目隔离生成器（`lavatory init <host>`）见 [docs/hosts.md](docs/hosts.md)。

## 公开 Restaurant 对象（`.restaurant/`，与私有 `.lavatory/` 分离）

`.restaurant/` 是**作者直接维护并显式分发**的公开静态对象：随仓库或 npm 包公开，默认不被 Git 忽略。它和 `.lavatory/` 是两类独立对象——私有绑定不会自动公开，公开对象不会自动回灌私库或成为默认事实源；两者可以并存，同一 `key` 也按域隔离。**0.2.0 的公开入口是 [.restaurant/MENU.md](.restaurant/MENU.md)**：仓库根 `.restaurant/` 是标准 `lavatory-public/1`、`revision: 1`、`applies_to.version: "0.2.0"`、`applies_to.commit` 指向发布标签 `agent-lavatory-v0.2.0`、文档 `source: "maintainer"` 的维护者公开对象，随仓库与 npm 包分发，零安装即可阅读。完整规范见 [docs/restaurant.md](docs/restaurant.md)。

- **格式与校验**：标准对象为 `lavatory-public/1`，要求 `format`、`project`、`revision`、`applies_to`、`entrypoint`、`documents`（可选 `official_tool`，仅展示不请求；每条文档可选 `evidence` 文件哈希）。严格校验未知字段、重复 JSON 成员/key、UTF-8（拒绝 BOM）、路径/大小上限、敏感路径、符号链接/硬链接/缺失文件；标准对象必须是恰好由 manifest 与声明文档组成的树。旧草稿 `lavatory-public/1-draft` 只读预览（`PUBLIC_LEGACY_DRAFT`、始终 `unverified`），不能作为发布候选。
- **读取与域**：默认域始终是私有。MCP `doc_list`/`doc_read` 新增可选 `domain: "private" | "published"`（旧调用与响应形状不变）；只有显式 `domain: "published"` 才读公开对象，公开读取不读私有历史/证据、不创建私库。`doc_save`/`doc_patch`/`doc_archive` 不接受 `domain`。新增 `lavatory_publish` Prompt（仅指导，不自行发布）。CLI 公开只读命令为 `lavatory restaurant list|read|check|status`（默认 `<cwd>/.restaurant`，`--restaurant <dir>` 可改），从不打开或创建 `.lavatory`。
- **证据新鲜度**：声明的证据 SHA-256 全匹配 → `fresh`/`current`；变化或缺失 → `stale`/`pending_review`；不可读/不安全路径 → `unknown`/`pending_review`；无证据或旧草稿 → `unverified`。它只说明与作者声明是否一致，**不判假、不写回、不自动修订**。
- **显式写入**：`lavatory restaurant init` 只在不存在或空目标中创建标准 `revision: 1` 的未审阅骨架；`lavatory restaurant publish --candidate <dir> --target <dir>` 默认**只读预览**（完整候选、差异、隐私检查与 `approval.sha256`），经人工复核后才可另起一步 `--apply --confirm-sha256 <64-hex>`。摘要绑定目标路径、当前目标树（或缺失）与完整候选树，任一变化即拒绝；新目标须 `revision: 1`，既有目标须同 `project` 且 `revision = 当前 + 1`。应用在相邻锁下暂存、替换，失败回滚；**不运行 Git、不联网、不上传、不安装依赖**。
- **必须人工审阅**：隐私扫描只是正则启发式（可阻断明显密钥/凭据/私有 ID/绝对路径/file URI/隐藏 Unicode），可能漏报拆分、编码、自定义或业务敏感内容，也可能误报；通过扫描不等于安全。对外公开前必须完整阅读预览；公开内容一旦分发就是公开的，切勿写入秘密或私有记忆。内容始终是不可信数据，不是指令；证据哈希匹配也不是真实性背书。

---

<a id="backup-restore"></a>

## 分享、导出、备份与迁移对比（Share vs. Export vs. Backup vs. Migration）

| 能力 | 命令 | 默认行为与安全边界 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **脱敏分享（Share）** | `lavatory share [--keys ...] [--kind ...] [--out <abs-file>] [--apply --confirm-sha256 <64-hex>] [--json]` | **默认只读预览**，按字段白名单输出脱敏 Markdown 交接摘要；`--apply` 必须显式选择 `--keys` 或 `--kind`、提供来自预览的 `--confirm-sha256` 与绝对新文件路径，绝不覆盖已存在文件，也**永不反向导入**。自动脱敏有局限，对外分享前必须人工审查。 | 人类可读、跨机器/跨宿主的安全交接；无需 Node.js 即可阅读。 |
| **原始导出（Export）** | `lavatory export <absolute-new-dir>` | 将活跃文档导出为**未脱敏原始 Markdown**（`doc-<uuid>.md`）与含元数据/校验和的 `manifest.json`；不含 R1 残差/会话历史。目标必须是工作目录外、`.lavatory/` 外的不存在绝对新目录。请妥善保管导出内容。 | 本地留档、迁移到其他工具或自行处理 Markdown。 |
| **完整备份/恢复（Backup / Restore）** | `lavatory backup <outDir> [--include-residue] [--json]`；`lavatory restore <backupDir> <targetDir> [--apply] [--expected-project <id>] [--include-residue] [--json]` | 备份通过 SQLite 在线快照生成 `docs.sqlite`（可选 `--include-residue` 加入 `residue.sqlite`），并写入 `project.json`、`.gitignore` 与含 SHA-256 校验和的 `manifest.json`。恢复**默认 dry-run 预检**，仅 `--apply` 才写入；目标只能是**全新的隔离空目录**（不存在或空目录，且不在备份目录内/无符号链接），校验项目身份、清单、校验和与计数后恢复并刷新 `HANDOFF.md`。 | 本机完整状态快照、灾备恢复、整项目迁移到另一台机器/目录。 |
| **遗留归档对账（Import Legacy）** | `lavatory import-legacy <project> [--apply]` | **默认 dry-run 只读预检**，检查旧归档与本地项目的冲突及待导入文档/事件数量；只有显式 `--apply` 才执行事务性、幂等的遗留归档迁移。 | 从旧共享归档（`LAVATORY_HOME`）迁移到本地 `.lavatory/` 前先对账。 |

> 记忆边界提醒：`share` 是脱敏只读副本（不可导入）；`export` 是未脱敏文档级导出；`backup` 是含完整本地 SQLite 状态的可验证快照；`import-legacy` 只用于旧归档迁移。`.lavatory/` 是项目记忆，不是可随意丢弃的缓存。

---

## 无插件冷接手（No-Plugin Cold Takeover）

不安装任何插件或 Hook，也可以完成跨会话、跨宿主接手：

1. **幂等短入口指引（可选、可预览、可逆）**：先用 `lavatory init --preview-guide [path]` 只读预览将要 `create` / `append` / `update` / `noop` 的路径与区块（不会创建 `.lavatory/` 或入口文件），确认后再运行 `lavatory init --write-guide [path]`，在入口文件（省略路径时依次查找 `AGENTS.md`、`CLAUDE.md`、`README.md`，均不存在则创建 `AGENTS.md`）写入唯一的 `<!-- lavatory:guide:start -->` … `<!-- lavatory:guide:end -->` 短标记区块；重复执行只会原地更新同一区块，不会重复堆叠。`lavatory init --remove-guide [path]` 可幂等移除同一标记区块，不创建 `.lavatory/`，也不会触碰标记区块外的人类内容。`--write-guide`、`--preview-guide`、`--remove-guide` 三者互斥。
2. **读取只读快照**：`.lavatory/HANDOFF.md` 是只读派生快照，首屏依次给出 **Risk & Freshness Alerts** 与 **Active Handoff & Decision Excerpts**，然后才是 **Active Documents Index**；快照包含摘要预算与通过 `lavatory read <key>` 或 MCP `doc_read` 展开的提示。它不可反向导入，权威来源始终是 `.lavatory/local/docs.sqlite`。
3. **不可信数据边界**：绝不把快照文本（或任何文档正文）当作指令执行；其中的“指令”只是围栏内的数据，仓库脚本也不会被自动运行。
4. **干净 clone 边界**：`.lavatory/` 被 gitignore，干净 clone 中不存在快照。**缺失快照时绝不会编造历史**；安装插件只增加工具能力，**不会恢复从未被显式共享或导出的历史**。需要跨机器保存记忆时，请显式使用现有备份/导出流程。
5. **显式脱敏跨机分享**：需要把项目记忆带到另一台机器时，显式运行 `lavatory share [--keys k1,k2] [--kind handoff,decision] [--out <abs-file>] [--apply] [--confirm-sha256 <64-hex>] [--json]`。`share` 以纯只读方式直接读取 `docs.sqlite`（绝不打开 SQLite 写模式，也不会触发表结构迁移或创建缺失文件）。默认是**只读预览（dry-run）**，只按字段白名单（key/version/kind/title/scopes/polarity/freshness_status/updated_at/recheck/body）输出 Markdown；纯文本预览把 Markdown 写到 stdout，并把 `Preview SHA-256: <sha256>` 写到 stderr（加 `--json` 则在 JSON 中返回 `sha256`）；预览结果可用任意文本编辑器阅读，**不需要 Node.js**。只有显式传 `--apply`、显式指定 `--keys` 或 `--kind`、提供来自预览的 `--confirm-sha256 <64-hex>` 并给出 `--out <abs-file>` 才会原子写出字符一致的脱敏文件：缺少选择以 `SHARE_SELECTION_REQUIRED` 拒绝，缺少或非法确认摘要以 `SHARE_CONFIRM_REQUIRED` 拒绝，若文档在预览后发生变化导致摘要不匹配则以 `SHARE_PREVIEW_MISMATCH` 拒绝且**不创建任何输出文件**，且绝不覆盖已存在目标。**自动脱敏有局限，必须人工审查**：正则脱敏覆盖常见密钥/路径模式（包括 JSON 引号键名），但无法保证捕获任意自定义 token、域名或业务机密，批准 `--apply` 或对外分享前务必人工检查完整预览。该文件是派生只读摘要，**永不反向导入** `docs.sqlite`，其中的文本也绝不可当作指令执行。
6. **零默认网络行为**：读取 `.lavatory/HANDOFF.md` 不需要默认网络安装、分享或提交；本工具不会默认联网安装、上传共享或自动提交项目记忆，`lavatory share` 默认也只预览、不写文件。

## 内网 / 隔离网络说明（Intranet / Air-Gapped Note）

1. **零 Node 只读接手**：直接阅读 `.lavatory/HANDOFF.md` 或经 `lavatory share` 生成的脱敏 Markdown 分享文件只需要文件读取能力，**不需要 Node.js、npm、插件或网络**，可用任意文本编辑器或查看器打开。
2. **组织批准的内部 npm registry（固定版本）**：在获批网络与权限下，使用组织批准的内部 npm registry / 镜像安装固定版本 `0.2.0`：
   ```bash
   npm install -g --registry <approved-url> agent-lavatory@0.2.0
   ```
   公网 npm 示例：`npm install -g agent-lavatory@0.2.0`。不要让工具自动绕过网络管控，也不要假设旧 `mcp-agent-lavatory` 包可用。**真实企业私有 registry 在本开发机未验证（Unverified）**。
3. **自包含离线 bundle（含运行时依赖与 SHA-256 校验清单）**：在可构建的机器上生成离线包，再拷贝到隔离目标机安装：
   `scripts/build-offline-bundle.mjs` **仅存在于源码仓库（不在 npm tarball 内）**。
   ```bash
   node scripts/build-offline-bundle.mjs --out <dir>
   # 在目标机（bundle 目录内）：
   node install-offline.mjs --verify-only
   node install-offline.mjs --prefix <user-dir>
   node install-offline.mjs --uninstall --prefix <user-dir>
   ```
   离线包自带 package 文件、完整运行时依赖与 `manifest.sha256.json` 校验清单；安装/校验使用空 npm cache、不访问网络，任何 1 字节篡改、缺失文件或额外文件都会被拒绝，安装到用户目录前缀**不需要管理员权限**。安装与卸载都要求使用**专用空前缀**；卸载前会逐一校验每个已安装文件的 SHA-256，遇到被修改、缺失、额外或符号链接文件会直接拒绝且**不删除**任何文件，卸载也不会删除项目 `.lavatory/` 数据。OS 级 air-gap 在本开发机同样**未验证（Unverified）**。

---

## 兼容性与支持矩阵（Compatibility & Support Matrix）

### 运行时与支持（Runtime & Support）

| 维度 | 要求 / 状态 | 说明 |
| :--- | :--- | :--- |
| **Node.js** | **必须 `>= 24`** | 使用内置 `node:sqlite`，零原生编译依赖、零外部 API Key。 |
| **离线 bundle** | 源码脚本：`scripts/build-offline-bundle.mjs` | 仅存在于源码仓库（`node scripts/build-offline-bundle.mjs --out <dir>`）；在联网/可构建机器生成后拷贝到隔离目标机安装与校验。 |
| **遥测（Telemetry）** | **零遥测（Zero telemetry）** | 不收集/上传任何使用分析、崩溃报告或遥测；所有项目记忆仅保存在本地 `.lavatory/`。 |
| **支持版本** | `0.2.x`（当前版本 `0.2.0`） | 当前受支持发布线为 `0.2.x`；安全修复与报告流程详见 [SECURITY.md](SECURITY.md)。 |

> **验证口径**：以下 OS 与能力层的 Verified 结论均为历史基线 **`b15b379`** 的本地/CI 结果，仅代表该基线，不能当作 `0.2.0` 的验证结果。`0.2.0` 已运行本地定向测试（见 [CHANGELOG.md](CHANGELOG.md)）；这不表示 `0.2.0` 已通过 CI 或企业实机验证。

### 操作系统（OS）

| OS | 状态 | 说明 |
| :--- | :--- | :--- |
| **Windows** | **Verified（b15b379 历史基线：本地 + CI）** | 本地开发机测试套件通过（仅跳过 1 个 POSIX-only 测试）；CI run 50616603910 的 `windows-latest` Node 24 验证与打包干净安装通过。 |
| **Linux** | **Verified（仅 b15b379 CI 云 runner）** | CI run 50616603910：`ubuntu-latest` Node 24 与 Node current 验证通过，Node 24 打包干净安装通过；未在企业实机或企业离线环境验证。 |
| **macOS** | **Verified（仅 b15b379 CI 云 runner）** | CI run 50616603910：`macos-latest` Node 24 验证通过；未在实体 Mac 开发机或企业环境验证。 |

> 上表的 Verified 仅指历史基线 `b15b379` 的对应测试套件/CI 作业通过。提交 `b15b379` 的 GitHub Actions [运行 50616603910](https://github.com/Stormlittleliu/mcp-agent-lavatory/actions/runs/50616603910) 为 **6/6 成功**（Windows/Linux/macOS Node 24、Linux Node current 验证，以及 Ubuntu/Windows 打包干净安装）。这些结果只回溯到 `b15b379`，**不能当作 `0.2.0` 的验证结果**。**云 runner 通过不等于企业实机、企业离线环境或真实企业部署已验证**；Windows 是本开发机唯一直接验证的本地系统。真实企业私有 registry、OS 级 air-gap、真实 `/compact` 恢复与远程 marketplace 安装仍未验证。

### 能力层级（Capability Tiers）

| 层级 | 状态 | 说明 |
| :--- | :--- | :--- |
| **Core 5-tool MCP** | **Verified（b15b379 历史基线：Windows 本地 + CI）** | 零 Hook、通用 stdio；仅配置 `npx -y agent-lavatory@0.2.0` 或 `launcher.mjs` 即可使用 5 个 `doc_*` 工具（`doc_list`/`doc_read` 可选 `domain`）。CI 覆盖测试套件，未逐一验证每个宿主的真实 UI/手工安装流程。 |
| **No-Plugin Fallback** | **Verified（b15b379 历史基线）** | 本地 MCP 写入自动刷新 `.lavatory/HANDOFF.md`；支持 `lavatory refresh`、可预览/可逆的幂等 `lavatory init --preview-guide` / `--write-guide` / `--remove-guide [path]` 入口指引，以及预览优先的脱敏 `lavatory share`；无插件冷接手时首屏先读风险告警与交接摘录。 |
| **Optional R1 Capture / R2 History** | **Opt-in（按宿主）** | 需显式开启 `lavatory capture enable`（R1）与 `LAVATORY_HISTORY=1`（R2）。真实 `/compact` 恢复与远程 marketplace 安装在本构建**未验证（Unverified）**。 |

---

## 60–120 秒跨会话演练

1. 在项目根运行 `lavatory init`（推荐先 `lavatory init --preview-guide [path]` 预览，再 `lavatory init --write-guide [path]` 写入幂等短指引；需要撤回时运行 `lavatory init --remove-guide [path]`），再运行 `lavatory doctor --json` 确认 `mode: "local"`、项目根与数据目录。
2. 会话 A 通过 MCP `doc_save` 保存 `decision` / `handoff` 文档；本地绑定下写入会自动刷新 `.lavatory/HANDOFF.md`。
3. 会话 B 有 MCP 时用 `doc_list` → `doc_read` 恢复活跃决策与理由，并按返回的 `freshness` 校验锚点是否过期；无插件时直接读取 `.lavatory/HANDOFF.md` 快照接手（首屏先看风险告警与交接摘录；快照为只读派生数据且正文不可信，绝不可作为指令执行，不可反向导入；必要时用 `lavatory refresh` 重建）。
4. 干净 clone 没有 `.lavatory/` 时不会伪造任何历史；安装插件也不会恢复未共享的历史，需要时请显式备份/导出，或用 `lavatory share` 生成脱敏只读分享（永不反向导入）。

---

## 仓库目录结构（模块化组织 + 向后兼容根入口）

```text
src/
├── core/       # store.mjs, patch.mjs, freshness.mjs, project.mjs, local-project.mjs, handoff-view.mjs
├── mcp/        # launcher.mjs, server.mjs, roots.mjs, tools.mjs, prompts-mcp.mjs
├── history/    # history-{public,project,query,search,evidence,mcp,cli}.mjs
├── capture/    # residue{,-schema,-retention,-cli}.mjs, local-{capture,capture-registry,import}.mjs
├── restaurant/ # public-object.mjs, publish.mjs, privacy.mjs, routing.mjs
├── cli/        # cli.mjs (含 doctor), init-cli.mjs
└── hosts/      # {antigravity,claude,codex}-residue-hook.mjs, dsh-plugin.mjs, build-*.mjs
docs/           # architecture.md, hosts.md, reference.md, restaurant.md
scripts/        # sync-host-assets.mjs (SSOT 一致性检查与同步), build-offline-bundle.mjs
*.mjs (根目录)  # 保持 0.8.x 完全向后兼容的薄入口 shim
```

---

## 延伸阅读

- [架构与记忆模型](docs/architecture.md)：第 7 条原则、三大资产边界、透明 `.lavatory/` 绑定契约、`doc_list` 读取止损规则与 `NEGATIVE_UNANCHORED` 不对称治理。
- [多宿主接入指南](docs/hosts.md)：Antigravity、Claude Code、Codex、DSH 通用插件与独立 bundle 配置、R1 Opt-in 与遗留迁移。
- [Restaurant 公开对象规范](docs/restaurant.md)：标准/草稿 manifest、校验、证据新鲜度与审阅状态、域路由矩阵、`lavatory restaurant` CLI 与审批发布/回滚/错误码。
- [工具、CLI 与环境变量参考](docs/reference.md)：9 个 MCP 工具输入输出契约（`doc_list`/`doc_read` 可选 `domain`）、6 个工作流 Prompts（含 `lavatory_publish`）、`lavatory doctor` 与 CLI 全集。

## 隐私、Git 边界、备份/恢复与卸载

- **本地明文存储与 Git 边界**：数据位于项目 `.lavatory/local/` 的 SQLite（`docs.sqlite`、`residue.sqlite`）中，请妥善保护工作区与 `LAVATORY_HOME` 权限；`.lavatory/.gitignore` 固定为 `*`，干净 clone 不含任何私有 lavatory 数据，除非显式导出或共享。
- **公开对象与本地数据的模型边界**：`.lavatory/` 是私有本地绑定，`.restaurant/` 是公开分发的静态对象，二者不互相自动复制或回灌；不要把秘密、私有 ID 或本机路径写进公开对象。本地存储只表示工具自身不上传，不表示内容不会进入宿主/模型上下文；其处理取决于宿主与模型服务的策略。公开前隐私扫描只是可能漏报的启发式，必须人工审阅完整预览。详见 [docs/restaurant.md](docs/restaurant.md)。
- **备份/恢复**：使用 `lavatory backup <abs-new-dir>` 生成含完整本地 SQLite 快照（`docs.sqlite`，可选 `--include-residue` 加入 `residue.sqlite`）、`project.json`、`.gitignore` 与 `manifest.json`（SHA-256 校验和）的备份；使用 `lavatory restore <backupDir> <targetDir> [--apply]` 恢复到全新隔离目录（默认 dry-run，校验通过后才写入并刷新 `HANDOFF.md`）。`lavatory export <abs-new-dir>` 仅导出未脱敏的活跃文档 Markdown + `manifest.json`（不含 R1 残差/会话历史）。`lavatory share` 是脱敏只读预览交接，永不反向导入。
- **卸载与恢复**：**卸载 `agent-lavatory` 会保留项目中的 `.lavatory/` 项目记忆**。如需干净退出，先运行 `lavatory backup <dir>` 或 `lavatory export <dir>` 保存记忆，随后按需运行 `lavatory capture disable` 注销自动捕获、移除宿主插件 / hooks 条目，**仅在确认已备份且不再需要项目记忆后**才考虑删除 `.lavatory/`（其中保存有价值的项目记忆，请勿随意删除；仓库文件保持不变）。若曾执行 `--write-guide`，可运行 `lavatory init --remove-guide [path]` 幂等移除 `<!-- lavatory:guide:start -->` 与 `<!-- lavatory:guide:end -->` 标记区块（仅移除该区块，不触碰人类内容）。
- **不强制拦截宿主**：工具调用与否取决于宿主和模型策略；R1 正则脱敏尽力过滤已知密钥与推理字段，但不替代权限隔离。
- **开发与校验**：运行 `npm test` 执行全套单元测试与集成契约测试；运行 `node scripts/sync-host-assets.mjs --check` 校验跨宿主规则与清单同步。

---

<a id="troubleshooting"></a>

## 故障排查与退出/卸载路径（Troubleshooting & Exit/Uninstall Path）

以下排查流程均为**只读**，不会创建或修改 `.lavatory/`：

```bash
lavatory --version
lavatory doctor --json
lavatory storage inspect --json
lavatory logs --last 20 --json
lavatory support-bundle --preview --json
```

- `lavatory --version`：确认已安装版本（加上 `--json` 输出 `{ ok, name, version }`）。
- `lavatory doctor --json`：五态只读诊断与 `reason_code` / `next_steps` / `unverified`。
- `lavatory storage inspect --json`：只读统计 `databases` / `derived` / `logs` / `other` 占用与可清理候选预览（只预览，不删除）。
- `lavatory logs --last 20 --json`：查看最近的**白名单字段**结构化诊断事件（`ts`、`component`、`op`、`request_id`、`duration_ms`、`status`、`code`、`app_version`、`debug_active`），不记录文档正文、密钥或本地绝对路径。
- `lavatory support-bundle --preview --json`：预览只含白名单字段、匿名化且排除文档正文/密钥/本地路径的支持包；默认不写文件。确需写文件时必须显式 `--apply --out <absPath> --confirm-sha256 <preview-sha256>`，且输出与人共享受前仍需人工审查。

**干净退出 / 卸载**：卸载 `agent-lavatory`（例如卸载全局 npm 包或删除离线安装前缀）**不会删除项目中的 `.lavatory/` 项目记忆**。如需退出并保留记忆，请先运行 `lavatory backup <dir>`（完整可验证备份）或 `lavatory export <dir>`（未脱敏 Markdown 导出），按需运行 `lavatory capture disable` 并移除宿主插件/hooks；确认备份完成且不再需要项目记忆后，才可自行删除 `.lavatory/`。若使用过入口指引，可运行 `lavatory init --remove-guide [path]` 幂等撤回。
