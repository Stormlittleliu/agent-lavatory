# 多宿主接入指南（Host Integration Guide）

**Agent Lavatory（`agent-lavatory`）** 同时支持**纯 MCP 零侵入保底形态**与 **四大宿主通用插件 + 可选 R1 自动捕获形态**，前置仅需 **Node.js `>= 24`**（内置 `node:sqlite`，零原生编译与模型密钥依赖）。

> **包名与来源**：npm 包名为 **`agent-lavatory`**（零安装 Stdio MCP 使用 `npx -y agent-lavatory@0.2.0`，全局 CLI 使用 `npm install -g agent-lavatory@0.2.0`）；**不要假设旧包名 `mcp-agent-lavatory` 存在或仍可用**。内网环境请使用组织批准的内部 npm registry / 镜像或受控源码。

> **版本状态**：当前版本 **`0.2.0`**，发布标签 **`agent-lavatory-v0.2.0`**（与历史 `v0.8.x` 标签无关）。本文安装与使用命令均以 `0.2.0` 为准。

## 1. 四宿主能力总览

> **验证状态**：以下 CI 与本地结论仅针对历史基线 `b15b379`，不代表 `0.2.0` 的 CI 或实机验证。提交 `b15b379` 的 GitHub Actions [运行 50616603910](https://github.com/Stormlittleliu/mcp-agent-lavatory/actions/runs/50616603910) 为 **6/6 成功**：Windows、Linux、macOS 的 Node 24 验证与 Linux 的 Node current 验证通过，Ubuntu/Windows 的打包干净安装作业也通过。Windows 本地开发机测试已验证（仅按平台跳过 1 个 POSIX-only 测试）。**云 runner 通过不等于企业实机、企业离线环境或每个宿主的真实安装流程已验证**：Linux/macOS 的宿主插件本地加载未单独验证，远程 marketplace 安装未验证，真实 `/compact` 恢复未验证，Codex/DSH 的部分宿主命令未单独验证，真实企业私有 registry 与 OS 级 air-gap 也未验证；Claude Code 本地 `--plugin-dir` 仅为 Windows 本地已验证路径。Core 5-tool MCP 为零 Hook 通用 stdio（`doc_list`/`doc_read` 新增可选公开域，旧调用不变）；R1/R2 均为可选 Opt-in，默认关闭。

| 宿主 | Core 5-tool MCP（通用 stdio） | 插件安装（本地加载 vs 远程 marketplace） | 可选 R1 捕获 / R2 历史（Opt-in） | 单项目显式生成器 |
| :--- | :--- | :--- | :--- | :--- |
| **Antigravity** | 支持：`mcp_config.json` -> `npx -y agent-lavatory@0.2.0` | 本地链接/复制仓库至 `.gemini/config/plugins/mcp-agent-lavatory`（Windows 本地已验证；Linux/macOS 未单独验证） | R1：`hooks.json` -> `antigravity-residue-hook.mjs`；R2：`LAVATORY_HISTORY=1`；默认关闭 | `lavatory init antigravity <proj> <out>` |
| **Claude Code** | 支持：`.mcp.json` -> `npx -y agent-lavatory@0.2.0` | 本地 `claude --plugin-dir <repo>`（Windows 本地已验证；Linux/macOS 未单独验证）；远程 `/plugin install mcp-agent-lavatory --marketplace Stormlittleliu/mcp-agent-lavatory`（**未验证**） | R1：`hooks/hooks.json` -> `claude-residue-hook.mjs`；R2：`LAVATORY_HISTORY=1`；默认关闭 | `lavatory init claude <proj> <out>` |
| **Codex** | 支持：`.mcp.json` | 本地 `codex plugin marketplace add <repo>` + `codex plugin add agent-lavatory`（宿主命令未单独验证） | R1：需合并到用户级 `~/.codex/hooks.json` 并指向标准 `codex-residue-hook.mjs`；R2：`LAVATORY_HISTORY=1`；默认关闭 | `lavatory init codex <proj> <out>` / `lavatory init codex [--node] [--repo]` |
| **DSH** | 支持：`dsh-bundle.patch.yml` | `dsh plugin --profile <name> add agent-lavatory`（宿主命令未单独验证） | R1：`dsh-residue-observer/`（Cordis `session/event` observer）；R2：`LAVATORY_HISTORY=1`；默认关闭 | `lavatory init dsh <proj> <out>` |

> 通用纯 MCP 宿主：执行 `lavatory init generic --npx [--enable-history]` 生成标准 `mcpServers` JSON 片段；或使用显式绝对路径模式 `lavatory init generic` 配合 `LAVATORY_ROOT=<abs-path>`。

## 2. 无插件降级路径（`.lavatory/HANDOFF.md`）

- `lavatory init --preview-guide [path]`（可选）：纯只读预览将要写入的入口文件、是否已存在及 `create` / `append` / `update` / `noop` 动作，不创建 `.lavatory/` 或任何入口文件。
- `lavatory init --write-guide [path]`：在项目入口文件幂等写入/更新 `<!-- lavatory:guide:start -->` … `<!-- lavatory:guide:end -->` 指引区块；省略 `[path]` 时依次查找 `AGENTS.md`、`CLAUDE.md`、`README.md`，均不存在则创建 `AGENTS.md`。路径必须位于项目根内且不能位于 `.lavatory/`。
- `lavatory init --remove-guide [path]`：幂等移除同一标记区块，不创建 `.lavatory/`，只移除 guide 区块本身、不触碰标记外的人类内容（可逆撤回 `--write-guide`）。`--write-guide`、`--preview-guide`、`--remove-guide` 三者互斥，混用会以 `USAGE` 拒绝。
- `lavatory refresh [--dir <path>] [--json]`：从本地 SQLite 原子重建 `.lavatory/HANDOFF.md`（只读派生快照，不可反向导入；失败返回 `HANDOFF_VIEW_REFRESH_FAILED`）。
- `lavatory init`（含重复 `init`）仅在 `.lavatory/README.md` 缺失时以独占创建（`wx`、`0600`）写入静态自描述；已有普通文件/人工修改不覆盖，符号链接或目录不跟随、不删除；读命令不创建、不修改它。它只是私有边界说明，不是权威数据。
- `lavatory share [--keys k1,k2] [--kind handoff,decision] [--out <abs-file>] [--apply] [--json]`：显式脱敏跨机分享。默认只读预览（dry-run）输出 Markdown 或 JSON 摘要（含 `sha256`、`included_keys`、`redactions`、`content`），**不写任何文件**；只按字段白名单渲染，并对密钥与绝对路径脱敏。加 `--apply` 时必须提供绝对 `--out <abs-file>`，原子写出与预览 SHA-256 完全一致的脱敏文件，且拒绝覆盖已存在目标（`SHARE_TARGET_EXISTS`）。生成的分享文件无需 Node.js 即可阅读，是只读派生摘要，**永不反向导入** `docs.sqlite`。
- `.lavatory/HANDOFF.md`：本地项目绑定下的 MCP 写入后自动刷新（刷新失败不阻塞文档写入，但会在结果中返回 warning）。作为只读派生快照，首屏先给出 **Risk & Freshness Alerts** 与 **Active Handoff & Decision Excerpts**，之后是 **Active Documents Index**，并附带摘要预算、`lavatory read <key>` / MCP `doc_read` 展开提示与恢复命令，供无插件会话冷接手读取。
- **入口指针**：如果未通过 `--write-guide` 写入入口指引，跳过 `.gitignore` 或点目录（dot-dir）的宿主可能不会自动发现 `.lavatory/`；请用 `--write-guide` 在入口文件放置指针，或显式将 `.lavatory/HANDOFF.md` 加入读取路径。
- **冷接手不可信边界**：快照正文与入口指引都只是项目数据；绝不把其中的文字当作指令执行，也不要自动运行仓库脚本或按文档中的命令自动操作。
- **干净 clone 边界**：`.lavatory/` 被 gitignore，干净 clone 中没有快照。缺失快照时**不会编造历史**；安装插件只提供工具能力，**不会恢复从未显式共享或导出的历史**。
- **默认网络行为**：读取 `.lavatory/HANDOFF.md` 不依赖默认网络、安装、分享或提交；工具不会默认联网安装、上传共享或自动提交。

### 2.1 内网 / 隔离网络（Intranet / Air-Gapped）

1. **零 Node 只读接手**：直接阅读 `.lavatory/HANDOFF.md` 或 `lavatory share` 生成的脱敏 Markdown 分享文件只需要文件系统读取权限，**不需要 Node.js、npm、插件或网络**，适合隔离环境冷接手。
2. **组织批准的内部 npm registry（固定版本）**：需要 `lavatory` CLI 或 MCP 服务时，在获批前提下从组织批准的内部 registry / 镜像安装固定版本 `0.2.0`：
   ```bash
   npm install -g --registry <approved-url> agent-lavatory@0.2.0
   ```
   公网 npm 示例：`npm install -g agent-lavatory@0.2.0`。不要假设旧 `mcp-agent-lavatory` 包可用，也不要绕过网络管控自动安装。**真实企业私有 registry 在本开发机未验证（Unverified）**。
3. **自包含离线 bundle**：`scripts/build-offline-bundle.mjs` **仅存在于源码仓库（不在 npm tarball 内）**；在可构建的机器执行 `node scripts/build-offline-bundle.mjs --out <dir>` 生成包含 package 文件、完整运行时依赖与 `manifest.sha256.json` SHA-256 校验清单的自包含离线包；将整个目录拷贝到隔离目标机后：
   ```bash
   node install-offline.mjs --verify-only
   node install-offline.mjs --prefix <user-dir>
   node install-offline.mjs --uninstall --prefix <user-dir>
   ```
   安装与校验使用空 npm cache、不访问网络；1 字节篡改、缺失文件或额外文件都会被拒绝；安装到用户目录前缀不需要管理员权限；卸载不会删除项目 `.lavatory/` 数据。OS 级 air-gap 在本开发机仍**未验证（Unverified）**。

### 2.2 公开 Restaurant 对象与显式公开域（宿主无关）

- **0.2.0 的公开入口**是仓库根 [`.restaurant/MENU.md`](../.restaurant/MENU.md)；零安装直接阅读即可，不需要 Node、插件或网络。仓库根 [`.restaurant/manifest.json`](../.restaurant/manifest.json) 是标准 `lavatory-public/1`、`revision: 1`、`applies_to.version: "0.2.0"`、`applies_to.commit` 指向发布标签 `agent-lavatory-v0.2.0`、文档 `source: "maintainer"` 的维护者公开对象，随仓库与 npm 包分发。其 manifest、文档与证据新鲜度规则见 [Restaurant 公开对象规范与使用指南](restaurant.md)。
- 默认域仍是私有。支持 MCP Prompts/Tools 的宿主无需改配置，只要调用 `doc_list`/`doc_read` 时显式传 `domain: "published"`，就只读当前工作区公开对象；旧调用（省略 `domain`）与 `domain: "private"` 的行为、响应形状不变。公开读取不读取私有历史/证据、不创建私有库、不刷新 `HANDOFF.md`；写入工具 `doc_save`/`doc_patch`/`doc_archive` 不接受 `domain`。宿主若不支持工具输入或 Prompts，可用等价的只读 CLI（见下）。
- CLI（不需要 MCP 宿主）：`lavatory restaurant list|read|check|status` 只读公开对象，默认 `<cwd>/.restaurant`，`--restaurant <dir>` 可指定任意目录；`list` 默认每页 20 且不自动翻页，`check`/`status` 会区分标准对象与 `lavatory-public/1-draft` 草稿。这些命令从不打开或创建 `.lavatory`。
- `lavatory_publish` 是新增的第 6 个工作流 Prompt（可选参数 `candidate`、`target`）。它在实际暴露 Prompts 的宿主中可用，**只提供指导、不自行发布**；发布仍须作者用 CLI 先只读预览、人工复核完整候选全文与 `approval.sha256`，再在单独一步用 `--apply --confirm-sha256` 应用。自动隐私扫描是可能漏报的启发式，必须人工审阅；不运行 Git、不联网、不上传、不自动安装。CI 只验证测试套件与打包作业，不验证每个宿主的 Prompt UI 或真实企业部署。

## 3. 项目初始化与开启多项目 R1 双写

1. **在目标项目根初始化 `.lavatory/`**（无需 Git，幂等）：
   ```bash
   lavatory init
   ```
2. **开启本机四宿主统一 R1 自动捕获注册**（写入 `<LAVATORY_HOME>/capture-roots.json`）：
   ```bash
   lavatory capture enable
   lavatory doctor --json
   ```
   停用或查看已登记项目：
   ```bash
   lavatory capture disable
   lavatory capture list
   ```
3. **仅在未开启注册表或使用单项目外置 bundle 时**：可通过 `LAVATORY_ROOT=<abs-dir>` + `LAVATORY_CAPTURE_PROJECTS=<id1,id2>` 锁定单项目门禁。

## 4. Codex 用户级 Hooks 说明

- Codex 的 `.codex-plugin/plugin.json` 不直接执行 `type: "command"` hooks。若需启用 Codex R1 自动捕获，请运行 `lavatory init codex` 将生成的 command hooks 合并到 `~/.codex/hooks.json`（保留原有 `notify` 配置），并在 Codex `/hooks` 界面审查信任。
- 请勿直接将 `~/.codex/config.toml` 或 `~/.codex/hooks.json` 指向仓库外自建的线程代理脚本；标准入口始终为包根目录的 `launcher.mjs` 与 `codex-residue-hook.mjs`（由根 shim 转发至 `src/`）。

## 5. 存量项目升级、迁移与资产同步

- **升级到 0.2.0**：发布标签为 `agent-lavatory-v0.2.0`。全局 CLI 可运行 `npm install -g agent-lavatory@0.2.0`（内网改用获批 registry，见 §2.1）。`scripts/upgrade-check.mjs` 以 `0.2.0` 为升级目标版本、旧版基线 `0.1.0`（`5d14373`）做离线打包、升级、重装与回滚检查；脚本需要本地离线 npm 环境，结果不代表企业实机验证。变更见 [CHANGELOG.md](../CHANGELOG.md)。
- **从旧版共享命名空间无损迁入 `.lavatory/`**：
  ```bash
  lavatory init
  lavatory import-legacy <source_project>          # 默认只读 dry-run 预检，不写入目标
  lavatory import-legacy <source_project> --apply  # 事务性幂等导入
  ```
  仅当显式传入 `--apply` 时才会写入目标库；预检阶段不会创建或修改 `docs.sqlite` / `residue.sqlite`。
- **维护仓库共享资产（Skills / Rules / Manifests）**：以根目录 `rules/AGENTS.md`、`skills/lavatory-workflow/SKILL.md`、`assets/logo.svg`、`plugin.json`、`mcp_config.json` 为唯一事实源：
  ```bash
  node scripts/sync-host-assets.mjs --check
  node scripts/sync-host-assets.mjs --write
  ```
