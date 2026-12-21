# 多宿主接入指南（Host Integration Guide）

**Agent Lavatory（`agent-lavatory`）** 同时支持**纯 MCP 零侵入保底形态**与**宿主插件 + 可选自动捕获形态**，前置仅需 **Node.js `>= 24`**（内置 `node:sqlite`，零原生编译与模型密钥依赖）。

> **包名与来源**：npm 包名为 **`agent-lavatory`**。MCP 运行时用 `npx -y agent-lavatory@latest`，全局 CLI 用 `npm install -g agent-lavatory@latest`；**不要假设旧包名 `mcp-agent-lavatory` 存在或仍可用**。内网环境请使用组织批准的内部 npm registry / 镜像或受控源码。下文命令中的 `@latest` 表示取当前已发布版，装完用 `lavatory --version` 核对实际版本。

> **版本状态**：当前版本为 **`0.2.1`**。DSH 原生插件固定安装 `agent-lavatory@0.2.1`；通用 MCP 与全局 CLI 使用稳定通道 `@latest`，装后用 `lavatory --version` 核对实际版本。DSH 0.3.0-rc.4 的兼容范围见 §0，完整变更见 [CHANGELOG.md](../CHANGELOG.md)。

## 0. DSH（首要宿主）

**DSH 原生接入需要 0.2.1 或更新版。** 在 DSH 0.3.0-rc.4 上，旧版 0.2.0 原生插件的 `apply` 直接读取了未声明注入的 `ctx.skills`，Cordis 会报 `cannot get property "skills" without inject`，启动时出现 `1 entry did not activate` 警告（`mcp-agent-lavatory (agent-lavatory/dsh-plugin)`）。这是原生插件的加载/激活失败，不是 MCP 服务或 `doc_*` 工具本身不可用。

- **0.2.1 的 DSH 原生插件修复**（已在隔离的 DSH 0.3.0-rc.4 环境验证，范围见下）：原生插件顶层不直接访问 `ctx.skills`，而是通过 `ctx.inject(['skills'], ...)` 在可选的 skills 服务可用时于注入的子上下文中注册提供者（顶层 `inject = []`；服务缺失或稍后才出现都不会阻塞插件激活）。自带技能通过提供者 `mcp-agent-lavatory` 暴露 `list` / `get`；卸载时释放技能提供者、事件监听与注入。被动 `session/event` 残差观察器继续 fail-closed，未配置捕获就不会落盘。MCP 的 `doc_*` 工具仍由包内 DSH bundle 的 MCP 行接入；该行优先从 DSH profile 解析同包的 `agent-lavatory/launcher.mjs`，解析失败时才回退到 `npx -y agent-lavatory@0.2.1`，并保留 `LAVATORY_HISTORY: '1'` 等原有配置。
- **安装 / 启用**（需要解析到 0.2.1 或更新版）：
  ```bash
  dsh plugin --profile <profile> add agent-lavatory@0.2.1
  dsh <profile>
  ```
  也可以在 DSH 的 **Plugins → Add plugin** 里选择 npm 包 `agent-lavatory@0.2.1` 或本地目录后启用。
- **让记忆落在项目里**：在目标仓库根目录运行一次 `lavatory init`（全局 CLI 安装见开头“包名与来源”段）。未初始化的项目会使用用户级归档模式（`LAVATORY_HOME`），不会写入项目自己的 `.lavatory/`。初始化、引导指针与备份说明见下文 §2 与 §3。
- **DSH 0.3.0-rc.4 兼容性验证（隔离环境）**：在隔离 `DSH_HOME` 下，native 插件 `apply` 无 inject/激活警告；技能提供者 `mcp-agent-lavatory` 可列出并读取随包 `lavatory-workflow` 技能；9 个产品 MCP 工具（5 个 `doc_*` + 4 个只读 `history_*`）注册成功，并经真实 `ctx.tools.execute` 调用 `doc_list` / `doc_save` / `doc_read` 成功；两个临时项目 cwd 隔离正确；正常 shutdown 退出码 0；卸载后 provider 与工具消失。范围仅此隔离环境与上述检查，**不含模型对话/UI、`npx -y agent-lavatory@0.2.1` 回退路径或 R1 真实 session 捕获**；DSH 的 MCP 客户端暴露工具与服务器说明，不展示 MCP prompt templates。`lavatory --version` 与 `lavatory doctor --json` 是 CLI 侧检查，不检查 DSH profile。
- **安装另一条路（源码本地、固定单项目）**：`lavatory init dsh <项目目录> <全新输出目录>` 或 `node build-dsh.mjs ...` 生成本地 bundle，不调用 npm/npx、不联网；适合离线或固定绑定一个项目。完整参数、模板目录不可直接安装等说明见 [DSH 接入文档](../dsh/README.md) 与 [中文细节](../dsh/docs/DETAIL.zh.md)。
- **默认行为与卸载**：原生 bundle 不授予额外权限；自动捕获默认关闭，开启需显式授权：未显式设置 `LAVATORY_ROOT` 的已初始化本地项目由 `lavatory capture enable` 的本地注册表决定；显式 `LAVATORY_ROOT` 必须同时有匹配的 `LAVATORY_CAPTURE_PROJECTS` 白名单；没有有效本地绑定时才按该白名单写用户级归档（详见 [PRIVACY.md](../PRIVACY.md) 与 §3）。`lavatory capture disable` 只撤销本地注册；彻底停止还需移除显式 `LAVATORY_ROOT`/`LAVATORY_CAPTURE_PROJECTS` 配置或停用/卸载 observer/plugin/hook。禁用并移除插件或专用 profile 即可停止接入，`.lavatory/` 项目记忆不会被删除；处理前先备份。

## 1. 四宿主能力总览

下表列的是宿主接入方式与可选能力；DSH 固定 `0.2.1`，其他宿主安装命令使用 `@latest`，装后核对实际版本。

| 宿主 | Core 5-tool MCP（通用 stdio） | 插件安装（本地加载 vs 远程 marketplace） | 可选自动捕获 / 只读历史（均默认关闭） | 单项目显式生成器 |
| :--- | :--- | :--- | :--- | :--- |
| **DSH** | 包内 DSH bundle 的 MCP 行；原生插件需 0.2.1+ | `dsh plugin --profile <profile> add agent-lavatory@0.2.1`；或 UI **Plugins → Add plugin** | 本地生成器的 `dsh-residue-observer`（Cordis `session/event`，Opt-in）；只读历史由 `LAVATORY_HISTORY=1` 或生成参数开启 | `lavatory init dsh <proj> <out>` |
| **Antigravity** | `mcp_config.json` → `npx -y agent-lavatory@latest` | 本地链接/复制仓库至 `.gemini/config/plugins/mcp-agent-lavatory`（Windows 本地曾验证；其他平台未单独验证） | `hooks.json` → `antigravity-residue-hook.mjs`；只读历史：`LAVATORY_HISTORY=1` | `lavatory init antigravity <proj> <out>` |
| **Claude Code** | `.mcp.json` → `npx -y agent-lavatory@latest` | 本地 `claude --plugin-dir <repo>`；远程 `/plugin install mcp-agent-lavatory --marketplace Stormlittleliu/agent-lavatory`（**未验证**） | `hooks/hooks.json` → `claude-residue-hook.mjs`；只读历史：`LAVATORY_HISTORY=1` | `lavatory init claude <proj> <out>` |
| **Codex** | `.mcp.json` | 本地 `codex plugin marketplace add <repo>` + `codex plugin add agent-lavatory`（宿主命令未单独验证） | 需合并到用户级 `~/.codex/hooks.json` 并指向标准 `codex-residue-hook.mjs`；只读历史：`LAVATORY_HISTORY=1` | `lavatory init codex <proj> <out>` / `lavatory init codex [--node] [--repo]` |

> 通用纯 MCP 宿主：`lavatory init generic --npx [--enable-history]` 生成标准 `mcpServers` JSON 片段；或使用显式绝对路径模式 `lavatory init generic` 配合 `LAVATORY_ROOT=<abs-path>`。生成后请核对片段里的包版本。

> **验证边界**：仓库测试与 CI 通过只对应其运行基线和环境，不等于每个宿主的真实安装、企业实机、企业离线环境或私有 registry 已验证。各宿主的手工安装流程、远程 marketplace 安装与真实 `/compact` 恢复并非都已验证。0.2.1 的 DSH 适配在隔离的 DSH 0.3.0-rc.4 环境验证（范围见 §0）；该验证不含模型对话/UI、`npx` 回退路径、R1 真实 session 捕获或企业环境验证。旧版本的验证结果不当作 0.2.1 的结果。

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
2. **组织批准的内部 npm registry**：需要 `lavatory` CLI 或 MCP 服务时，在获批前提下从组织批准的内部 registry / 镜像安装当前可用版本：
   ```bash
   npm install -g --registry <approved-url> agent-lavatory@latest
   ```
   公网 npm 示例：`npm install -g agent-lavatory@latest`。需要固定版本时，请指定目标版本（DSH 使用 `agent-lavatory@0.2.1`）并用 `lavatory --version` 核对。不要假设旧 `mcp-agent-lavatory` 包可用，也不要绕过网络管控自动安装。**真实企业私有 registry 未验证（Unverified）**。
3. **自包含离线 bundle**：`scripts/build-offline-bundle.mjs` **仅存在于源码仓库（不在 npm tarball 内）**；在可构建的机器执行 `node scripts/build-offline-bundle.mjs --out <dir>` 生成包含 package 文件、完整运行时依赖与 `manifest.sha256.json` SHA-256 校验清单的自包含离线包；将整个目录拷贝到隔离目标机后：
   ```bash
   node install-offline.mjs --verify-only
   node install-offline.mjs --prefix <user-dir>
   node install-offline.mjs --uninstall --prefix <user-dir>
   ```
   安装与校验使用空 npm cache、不访问网络；1 字节篡改、缺失文件或额外文件都会被拒绝；安装到用户目录前缀不需要管理员权限；卸载不会删除项目 `.lavatory/` 数据。OS 级 air-gap 仍**未验证（Unverified）**。

### 2.2 公开 Restaurant 对象与显式公开域（宿主无关）

- **当前源码树的公开入口**是仓库根 [`.restaurant/MENU.md`](../.restaurant/MENU.md)；零安装直接阅读即可，不需要 Node、插件或网络。仓库根 [`.restaurant/manifest.json`](../.restaurant/manifest.json) 是 revision 2 的维护者公开对象：`lavatory-public/1`、文档 version 2、`applies_to.version: "0.2.1"`、`applies_to.commit: "target-version:0.2.1"`、`source: "maintainer"`，随仓库与 npm 包分发。旧 0.2.0 的 revision 1 公开对象保留在发布标签 `agent-lavatory-v0.2.0`。公开菜单今后如再更新，仍应按 [Restaurant 公开对象规范与使用指南](restaurant.md) 准备修订号递增的候选、只读预览、人工复核并显式批准后才发布。
- 默认域仍是私有。支持 MCP Prompts/Tools 的宿主无需改配置，只要调用 `doc_list`/`doc_read` 时显式传 `domain: "published"`，就只读当前工作区公开对象；旧调用（省略 `domain`）与 `domain: "private"` 的行为、响应形状不变。公开读取不读取私有历史/证据、不创建私有库、不刷新 `HANDOFF.md`；写入工具 `doc_save`/`doc_patch`/`doc_archive` 不接受 `domain`。宿主若不支持工具输入或 Prompts，可用等价的只读 CLI（见下）。
- CLI（不需要 MCP 宿主）：`lavatory restaurant list|read|check|status` 只读公开对象，默认 `<cwd>/.restaurant`，`--restaurant <dir>` 可指定任意目录；`list` 默认每页 20 且不自动翻页，`check`/`status` 会区分标准对象与 `lavatory-public/1-draft` 草稿。这些命令从不打开或创建 `.lavatory`。
- `lavatory_publish` 是第 6 个工作流 Prompt（可选参数 `candidate`、`target`）。它在实际暴露 Prompts 的宿主中可用，**只提供指导、不自行发布**；发布仍须作者用 CLI 先只读预览、人工复核完整候选全文与 `approval.sha256`，再在单独一步用 `--apply --confirm-sha256` 应用。自动隐私扫描是可能漏报的启发式，必须人工审阅；不运行 Git、不联网、不上传、不自动安装。CI 只验证测试套件与打包作业，不验证每个宿主的 Prompt UI 或真实企业部署。

## 3. 项目初始化与自动捕获的三种门禁

1. **在目标项目根初始化 `.lavatory/`**（无需 Git，幂等）：
   ```bash
   lavatory init
   ```
2. **本地注册表捕获（未显式设置 `LAVATORY_ROOT` 的已初始化本地项目）**：在项目目录运行一次 `lavatory capture enable`，登记写入 `<LAVATORY_HOME>/capture-roots.json`；查看或撤销本地登记：
   ```bash
   # 在目标项目根登记
   lavatory capture enable
   # 查看或撤销本地登记
   lavatory capture list
   lavatory capture disable
   lavatory doctor --json
   ```
   此模式只看本地注册表，项目 ID 与真实根目录都必须匹配：即使 `LAVATORY_CAPTURE_PROJECTS` 为空或未设置，已登记项目也会捕获并同时写入用户归档与 `<project>/.lavatory/local/residue.sqlite`；未登记项目即使环境名单包含也会被拒绝，且不会回退写用户归档。`lavatory capture disable` 只撤销本地注册，不影响显式 root 或 fallback 路径，也不会删除已捕获数据。
3. **显式 `LAVATORY_ROOT`（属性存在，即使空串；例如单项目 bundle 或自行设置的环境）**：必须绑定匹配、`LAVATORY_ROOT` 是有效绝对路径，并且 `LAVATORY_CAPTURE_PROJECTS` 是有效名单且包含项目 ID；本地注册表不参与，`lavatory capture disable` 不能停用它。无效/空 root、不匹配或名单缺失都会直接拒绝，且不写用户归档。停用需移除/清空相应 env/config（宿主环境、`--enable-capture` 生成的 observer/hook config 等）中的 `LAVATORY_ROOT` 与 `LAVATORY_CAPTURE_PROJECTS`，或停用/卸载 observer/plugin/hook。
4. **没有有效本地绑定的旧式/用户级 fallback**：仅在 `LAVATORY_CAPTURE_PROJECTS` 是有效名单并包含项目 ID 时写用户级 `residue.sqlite`；彻底停用需撤销该名单并停用/卸载相应 observer/hook。

自动捕获默认关闭（默认没有注册表登记、没有显式名单，observer/hook 未启用时也不会写）；`captureLocal` 一旦接受或拒绝本地判定，observer/hook 不会继续 fallback。`LAVATORY_HISTORY=1`/只读 `history_*` 与捕获独立，不授予写入。脱敏只覆盖已知模式，不是隐私保证；完整说明见 [PRIVACY.md](../PRIVACY.md)。

## 4. Codex 用户级 Hooks 说明

- Codex 的 `.codex-plugin/plugin.json` 不直接执行 `type: "command"` hooks。若需启用 Codex 自动捕获，请运行 `lavatory init codex` 将生成的 command hooks 合并到 `~/.codex/hooks.json`（保留原有 `notify` 配置），并在 Codex `/hooks` 界面审查信任。生成的 capture wrapper 自带显式 `LAVATORY_CAPTURE_PROJECTS`（本地项目还带 `LAVATORY_ROOT`），不走本地注册表；`lavatory capture disable` 无法停用它，需移除/停用这些 hooks 或清掉对应 env 配置。
- 请勿直接将 `~/.codex/config.toml` 或 `~/.codex/hooks.json` 指向仓库外自建的线程代理脚本；标准可执行入口始终是包根目录的 `launcher.mjs` 与 `codex-residue-hook.mjs`，库实现在 `src/mcp/` 与 `src/hosts/`。0.2.1 删除了根目录的纯转发 shim；19 个旧的 `agent-lavatory/<module>.mjs` 子路径导入由 `package.json` 的精确 `exports` 映射到 `src/` 实现，其余有效包路径继承 0.2.0 的 `"./*": "./*"` 通配。

## 5. 版本升级、迁移与资产同步

- **安装 / 升级**：全局 CLI 用 `npm install -g agent-lavatory@latest`（内网改用获批 registry，见 §2.1），再用 `lavatory --version` 确认实际版本。发布标签与 npm 版本以仓库 Release 和 registry 为准；`0.2.0` 的 DSH 原生入口有上述激活缺陷，DSH 需要 0.2.1 或更新版。完整变更见 [CHANGELOG.md](../CHANGELOG.md)。
- **0.2.1 的仓库结构变化**：清理 19 个根目录纯转发 shim，根目录只保留可执行入口；`package.json` 用精确 `exports` 将 19 个旧根转发子路径（如 `agent-lavatory/store.mjs`、`agent-lavatory/history-query.mjs`）映射到 `src/core`、`src/history`、`src/capture`、`src/cli`、`src/mcp`、`src/hosts` 下的实现，保留原特殊入口，并继承 0.2.0 的 `"./*": "./*"` 通配以兼容其余有效路径；无后缀旧路径和不存在路径仍不可解析。文档中的源码路径同步改用真实 `src/...` 位置。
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
  开发者本地检查与测试见 [CONTRIBUTING.md](../CONTRIBUTING.md)；`scripts/upgrade-check.mjs` 属于源码仓库维护脚本，需要本地离线 npm 环境，不能当作企业实机验证结果。
