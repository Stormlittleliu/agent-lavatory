# Agent 安装与验收手册（`0.4.2`）

> **Agent 最短路径摘要（正常情况）**：当用户已明确授权完整安装、全局 `lavatory` / `agent-lavatory` 均为同版 `agent-lavatory 0.4.2`、且目标项目外已有核验通过的官方干净 `main` 长期保留 clone 时，直接针对**当前宿主**在该 clone 目录先执行一次 `node scripts/install-host.mjs --workspace "<绝对Git根>" --host <当前宿主>`（DSH 须配 `--profile <desktop|headless|web>`）预览确认计划，无误后紧接追加 `--apply` 真装（无冲突/阻断不反复二次确认，仍尊重宿主自身权限审批）。全程**只装当前宿主，不主动试探或混装其他宿主**；安装后按实际结果分项汇报，含 MCP 的宿主须在全新会话调用 `lav_map({workspace:"<目标项目绝对根>"})` 做 `workspace` 明确断言验收（无错即通过，`WORKSPACE_MISMATCH` 立即停止；`workbuddy` 仅 Skill 除外）。

本手册面向需要为目标 Git 项目接入 Agent Lavatory 的 Agent。先按以下规则确认意图与授权范围再执行：

- **请求安装本插件（默认）**：走**首选路径 C**，默认针对**当前宿主**安装插件（或 Skill）及当前 Git 项目本地记忆并分项验收。
- **仅当用户明确要求“只安装项目本地记忆”时**：走**路径 A**，**只安装项目记忆，绝对不动宿主配置、插件/Skill、MCP/Hooks 或全局 CLI**。
- **Codex 旧手动步骤**：保留为**路径 B（后备）**。
- **授权与确认原则**：如果用户**已经明确授权安装**，完成只读预检且无阻断/冲突、未超出授权范围时，**不要反复向用户要求确认**；但**仍须尊重宿主自身的权限审批与沙箱机制**（不绕过、不自行提权）。仅在未获授权、遇冲突/缺失或需用户操作时才暂停询问。

| 路径 | 适用意图 | 范围 | 是否改全局 / 宿主 |
| :--- | :--- | :--- | :--- |
| **C. 当前宿主插件 + 项目记忆（首选 / 默认）** | 请求安装本插件 / 完整接入当前宿主与项目 | 长期保留官方 `main` clone + 全局 `0.4.2` CLI + `scripts/install-host.mjs`（单宿主）+ 项目记忆 + 分项验收 | 是（安装全局 CLI 与当前宿主插件/Skill） |
| **A. 仅项目记忆** | 明确只装本地记忆 | 仅为目标 Git 项目执行 `setup`（`.lavatory/`） | 否（不改 MCP、Hook 或全局 CLI） |
| **B. Codex 旧手动安装（后备）** | 无法使用路径 C 时的 Codex 后备手动流程 | 全局固定 `0.4.2` CLI + 手动注册 Codex 插件 + 项目记忆 + 预检脚本 + 新会话验收 | 是（安装全局 npm 与 Codex 插件） |

> **目标版本与来源**：全局 CLI 固定官方包 `agent-lavatory@0.4.2`（**严禁使用旧 npm 包 `mcp-agent-lavatory`**）；统一宿主安装脚本 `scripts/install-host.mjs` 需来自官方仓库 `https://github.com/Stormlittleliu/agent-lavatory.git` 的 `main` 分支独立 clone（`v0.4.2` 标签与 npm 包均尚无该新脚本；详见 [README.md](../README.md) 与 [docs/hosts.md](hosts.md)）。

## 1. 权限与环境预检

执行任何安装或写入前，先做只读检查。**未获用户授权不得执行写操作**（包括补齐依赖、全局安装、变更宿主配置或 `--apply` 真装）；**如果用户已经明确授权安装**，在只读预检无阻断或冲突、且未超出授权范围（例如用户明确只装项目记忆时严禁触碰宿主）的前提下，**不要反复要求用户确认**，但**仍须尊重宿主自身的权限审批、弹窗与沙箱边界**（不得绕过或自行提权）：

1. **命令可用性**：检查 `node`（须 `>= 24.15.0`，内置 SQLite FTS5）、`npm`、`git`；路径 C/B 同时检查当前目标宿主命令（Codex 为 `codex`、Claude Code 为 `claude`、Antigravity CLI 为 `agy`、DSH 为 `dsh`；WorkBuddy 仅安装 Skill，无需宿主 CLI）。使用 DSH 时，`dsh` 命令所在目录必须在 `PATH` 中（若本机已安装但默认未在 `PATH` 中，可**仅在本次进程**的 `PATH` 中添加受信的已安装 CLI 目录）。
2. **权限检查**：确认目标 Git 根目录（新建 `.lavatory/` 时）可读写；路径 C/B 另需确认全局 npm、目标宿主配置目录以及（路径 C）官方 `main` 长期保留 clone 目录可写。
3. **缺命令 / 权限不足 / 未获授权**：除下述授权补齐 Node.js/npm 的情形外，任一必需命令缺失、目录只读、权限不足或未获写操作授权时，立即报告 **`incomplete`** 及缺失项并停止；**不得自行提权（如 `sudo`）或降级方案**。
4. **Git 环境**：目标路径须为现存有效 Git 根目录，**不要绕过校验**。若触发 `GIT_ENV_UNSAFE` 拒绝，**仅报告变量名，不打印变量值，也不绕过**。
5. **全局老版本 / 错版与占用冲突**：检查 `PATH` 中 `lavatory --version` 与 `agent-lavatory --version`；若两者的完整输出均已为 `agent-lavatory 0.4.2`，可直接跳过全局安装；若存在其他版本冲突，或已有宿主插件/配置/市场出现错版、来源不符或进程占用，立即提示并停止，**不得静默覆盖、不得强退宿主、不得删除已有文件或目录**（若需退出正在运行的宿主，请暂缓操作并交由用户自行退出）。

### 缺少 Node.js / npm 时

- **已获授权**（用户允许安装依赖，或专门授权的空白测试机）：通过受信官方包管理器补齐满足 `Node.js >= 24.15.0`（内置 SQLite FTS5）及配套 `npm` 的版本，完成后**回到第 1 节重新预检**。
- **未获授权**：直接按 `incomplete` 停止。
- **严禁** `curl | sh` 或任何管道直执行远程脚本。
- Alpine 示例（确认仓库版本满足 `>=24.15.0` 且内置 SQLite FTS5）：

```sh
apk add --no-cache nodejs npm
node --version
npm --version
```

## 2. 安全与目录要求

1. **目标项目外隔离**：
   - 运行全局安装或 `npm exec` 时，必须在目标项目之外的**可信空目录**（无本地 `node_modules` 或 `package.json` 依赖）中执行；
   - 路径 C 使用的源码副本必须是从官方仓库 `main` 分支独立 `git clone` 到目标项目之外的**长期保留目录**（不要放进临时目录或目标项目内；Claude Code / Codex 本地市场路径依赖该目录长期保留）；若使用本地 `.tgz`，同样须独立放在目标项目之外。
2. **核实来源与固定提交**：路径 C 须核实 `origin` 为 `https://github.com/Stormlittleliu/agent-lavatory.git` 并固定记录当前 `main` 提交 SHA（`git rev-parse HEAD`）；**不得按 tag 排序选取最大 tag**（`v0.4.2` 标签尚无新脚本 `scripts/install-host.mjs`），**不得使用旧 npm 包名 `mcp-agent-lavatory`**。
3. 确认目标项目是**已存在的 Git 根目录**，并使用其绝对路径。
4. 执行过程中**不执行目标项目里的任何脚本**（不信任陌生仓库脚本）；核验已有 `.lavatory/` 时会只读读取已安装的 shim（`.lavatory/tools/lav.mjs`）和引擎文件，与当前包版本及内容比对。
5. `setup` 仅安装项目本地记忆（`.lavatory/`），**不修改 MCP/Hook 或宿主配置**、**不全局安装**；新项目初始化时可能会更新目标项目的 `.gitignore`。
6. 新项目复用 `initWorkspace` 初始化；若目标项目已存在 `.lavatory/`，`setup` **仅做只读严格核验，永不覆盖、重新初始化、升级或修复**。发现版本不匹配、shim 内容不一致、权限异常或状态不完整时，**直接停止**；旧库需另行备份并手动升级。

## 3. 路径 C（首选）：统一宿主插件 + 项目记忆安装

请求安装本插件时**默认走本路径**，针对**当前宿主**与目标 Git 项目执行；先完成第 1 节只读预检，用户已明确授权安装且预检无阻断时直接依次推进，**不要在各步骤间反复要求确认**（仍尊重宿主自身权限审批）。

### Step 1：准备并核实官方 `main` 长期保留目录（目标项目外）

在目标项目之外选择一个**长期保留目录**（如用户主目录或工具目录下的固定子目录），从官方仓库独立 clone `main` 分支并核实来源与当前提交（若已有官方独立 clone，先核实 `origin` 与工作区状态再复用）：

```sh
git clone --branch main --single-branch https://github.com/Stormlittleliu/agent-lavatory.git "<长期保留绝对路径>"
git -C "<长期保留绝对路径>" remote get-url origin
git -C "<长期保留绝对路径>" rev-parse HEAD
```

- **核实来源并固定 `main` 提交**：确认 `origin` 为官方仓库 `https://github.com/Stormlittleliu/agent-lavatory.git`，并记录本次核验的 `main` 提交 SHA。
- **不用排序最大 tag**：`v0.4.2` 标签尚无 `scripts/install-host.mjs`，不得通过 tag 排序或回切旧 tag 找脚本。
- **长期保留该目录**：Claude Code 与 Codex 注册的本地市场路径会引用此目录，安装完成后**不得删除或移动**。

### Step 2：核验或安装全局固定 CLI（`agent-lavatory@0.4.2`）

先只读核验两个 CLI 入口：

```sh
lavatory --version
agent-lavatory --version
```

- **同版已装则跳过**：若两个入口的完整输出均已为 `agent-lavatory 0.4.2`，**直接跳过安装**。
- **已存在错版 / 冲突**：立即停止并报告，**不覆盖、不强删**。
- **未安装且已获授权**：切换到目标项目之外的**可信空目录**，安装官方包（**不用旧 npm 包 `mcp-agent-lavatory`**）：

```sh
npm install -g --ignore-scripts agent-lavatory@0.4.2
```

安装完成后再次核验 `lavatory --version` 与 `agent-lavatory --version`，确认两个入口的完整输出均返回 `agent-lavatory 0.4.2`。

### Step 3：预览并按当前宿主执行 `scripts/install-host.mjs`

在 Step 1 的官方 `main` 长期保留目录中执行统一宿主安装脚本（下方均为直接可执行的命令示例，将 `<绝对Git根>` 替换为目标项目的绝对路径）：

Codex 预览与真装（两行）：

```sh
node scripts/install-host.mjs --workspace "<绝对Git根>" --host codex
node scripts/install-host.mjs --workspace "<绝对Git根>" --host codex --apply
```

DSH 示例（以 `--profile desktop` 为例，先预览再真装）：

```sh
node scripts/install-host.mjs --workspace "<绝对Git根>" --host dsh --profile desktop
node scripts/install-host.mjs --workspace "<绝对Git根>" --host dsh --profile desktop --apply
```

其他宿主替换方式（`--host` 每次只选一个当前宿主，不要一次混装多个宿主）：

- **Claude Code**：将 `--host codex` 替换为 `--host claude`（对应 CLI 为 `claude`），不传 `--profile`。
- **Antigravity**：将 `--host codex` 替换为 `--host antigravity`（其 CLI 可执行文件叫 **`agy`**，而非 `antigravity`），不传 `--profile`。
- **WorkBuddy**：将 `--host codex` 替换为 `--host workbuddy`（仅安装 Skill，无需宿主 CLI，不配置 MCP/Hooks），不传 `--profile`。
- **DSH**：必须传 `--host dsh` 并配对指定本机已安装的 `--profile`（`desktop`、`headless` 或 `web` 三选一，可替换示例中的 `desktop`）；其他宿主**不得**传 `--profile`。

关键约束：

1. **预览与 `--apply` 的检查边界**：不带 `--apply` 的预览模式**只检查参数合法性、只读核验 `<绝对Git根>` 为有效 Git 根目录并展示执行计划**，不会修改宿主或项目，也**不执行全局 CLI 核验与宿主冲突检查**。全局双入口版本核验（`agent-lavatory 0.4.2`）、Git 根与宿主冲突预检、权威项目 `setup` 以及宿主安装与复查均在追加 `--apply` 时执行。若用户已明确授权安装，预览确认参数、Git 根与计划无误后即可直接执行 `--apply`，无需反复要求确认（仍尊重宿主自身权限审批）。
2. **执行顺序、建库前拦截与失败重试**：`--apply` 按“全局核验 → Git 根与宿主冲突预检 → 项目 setup → 宿主安装与复查”顺序执行。**已知冲突会在建库（`setup`）前拦截**，避免提前创建 `.lavatory/`；若到**宿主安装与复查阶段才失败**，会保留已就绪的项目记忆库（输出同时保留 `project` 的成功状态与 `host_install` 的失败原因）。排障完成后，**可直接重跑同一条 `--apply` 命令安全重试**——已匹配的 `.lavatory/` 会被 `setup` 只读核验为 `already_ready` 而不覆盖，随后继续完成宿主安装与复查。
3. **DSH 前置、源码依赖与 `desktop` 初始化要求**：
   - **源码链接依赖（不可用全局 CLI 代替）**：DSH 在官方 `main` 独立 clone 目录中装载的是**源码链接**，不走全局 CLI 入口（**不得声称全局 `agent-lavatory` CLI 可代替**）。第一次使用或源码依赖缺失时，必须在 Step 1 的**官方 `main` 可信源码副本目录**（**而非目标用户项目**）执行 `npm ci --ignore-scripts`，确保 MCP SDK 与 `zod` 到位；若触发 `DSH_DEPENDENCIES_MISSING`，须在该可信副本目录执行 `npm ci --ignore-scripts` 补齐依赖后重试。
   - **CLI `PATH`、`list` 初始化副作用与 `desktop` 初始化**：脚本通过 `PATH` 查找 `dsh`，因此 `dsh` 命令所在目录必须在 `PATH` 中；若本机已安装但默认不在 `PATH` 中，可**仅在本次进程**中将受信的已安装 CLI 目录加入 `PATH`（不改系统/用户永久配置）。使用 `--profile desktop` 时，**首次安装前须至少打开过一次 DSH 桌面宿主完成初始化**；另需注意，**DSH 首次执行 `list`（含冲突预检）可能初始化对应 profile**。若安装或排查过程中需要退出宿主，**请暂缓操作并请用户自行退出宿主后再继续**，严禁强退宿主进程。
4. **`workbuddy` 仅 Skill**：`--host workbuddy` 仅安装 Skill（不配置 MCP/Hooks），验收时只核验 Skill 与项目记忆，不报 MCP 项。
5. **已存在错版 / 占用不强退不删**：遇到错版插件、市场来源冲突、文件锁或宿主进程占用时，**严禁强退宿主进程、严禁删除或覆写已有配置/市场/插件/项目记忆**，立即停止并原样报告。
6. **Claude / Codex 本地市场路径需保留**：安装后切勿删除或迁移 Step 1 的长期保留 clone 目录，并提醒用户保留该路径。

### Step 4：分项验收、重启/信任另列与新会话 `lav_map` 验收

执行完成后，对所有宿主统一按以下口径汇报：

1. **只报实际验收结果**：逐项列出实际检查并通过/跳过/失败/未执行的项（如官方 `main` 仓库路径与提交 SHA、`lavatory` / `agent-lavatory` 双入口版本、脚本预览与 `--apply` 实际输出、目标项目 `.lavatory/` 状态、当前宿主插件或 Skill 实际落盘/注册状态）；**未实际验证的项不得写成已通过**。
2. **重启与信任另列**：若当前宿主需要**重启客户端/CLI** 或用户**手动确认信任/启用插件、市场或 MCP**，必须单列为“需用户操作”项，不与已验收项混淆。
3. **MCP 新会话 `lav_map` 断言验收**：凡含 MCP 的宿主（`codex`、`claude`、`antigravity`、`dsh` 等；`workbuddy` 仅 Skill 除外），必须提示用户在**全新会话**中显式调用 `lav_map({workspace:"<目标项目绝对根>"})`，通过 `workspace` 断言核对目标项目——调用成功且无工具错误即通过，若返回 `WORKSPACE_MISMATCH` 则立即停止排查（`lav_map` 输出不保证包含路径）；在完成该新会话验收前，MCP 状态明确标记为“待新会话 `lav_map` 断言验收”。

## 4. 路径 A：仅项目本地记忆（`setup`）

当用户明确要求**只安装项目本地记忆**时走本路径：**只初始化或只读核验目标项目的 `.lavatory/`，不动任何宿主配置、插件、Skill、MCP/Hooks 或全局安装**。

参数顺序固定（全部必需，拒绝额外参数）：`lavatory setup --workspace "<现存Git根绝对路径>" --json`。

### 方式 A1（优先）：从目标外可信空目录执行 `npm exec`

```sh
npm exec --yes --ignore-scripts --package=agent-lavatory@0.4.2 -- lavatory setup --workspace "<现存Git根绝对路径>" --json
```

### 方式 A2（可信源码副本）

在独立于目标项目的**可信源码副本目录**下，用 `node src/cli/cli.mjs` 代替 `lavatory`：

```sh
node src/cli/cli.mjs setup --workspace "<现存Git根绝对路径>" --json
```

### `setup` 验收与只读验证

`stdout` 固定输出单行 JSON：

- **成功（退出码 `0`）**：

```json
{"ok":true,"status":"installed","git_privacy":"ignored","handoff":"present","map":true,"host":"not_configured_by_setup"}
```

| 字段 | 取值 | 含义 |
| :--- | :--- | :--- |
| `ok` | `true` | 安装或就绪检查通过 |
| `status` | `"installed"` \| `"already_ready"` | 新建初始化完成，或已有 `.lavatory/` 只读核验已就绪 |
| `git_privacy` | `"ignored"` | Git 隐私忽略已生效 |
| `handoff` | `"present"` | `.lavatory/HANDOFF.md` 已存在 |
| `map` | `true` | 可信包读取 `map` 成功 |
| `host` | `"not_configured_by_setup"` | `setup` 未修改宿主配置 |

成功前会同时校验以下只读条件：
- **已有库核验**：已存在的 `.lavatory/` 仅做只读检查，`doctor` 返回 `initialized`、`map` 可读、`handoff` 为 `present`，不写入或覆盖现有数据。
- **版本校验**：现有库与 shim 必须与当前 `0.4.2` 引擎版本及内容匹配。
- **权限与安全边界**：目标路径须为现存 Git 根目录且具备必要读写权限（新建时）；Git 隐私为 `ignored`；shim 须为常规文件。

- **失败（非零退出码）**：

```json
{"ok":false,"code":"<error_code>"}
```

失败输出不泄漏本地路径或正文内容。

## 5. 路径 B（后备）：Codex 旧手动安装与验收

仅作为无法使用路径 C 时的 Codex 后备手动流程。先确认已完成第 1 节权限与环境预检，再按顺序执行；**已有且匹配 `0.4.2` 的组件直接复用，遇错立即停止**。

### Step 1：固定安装官方 `0.4.2` 全局 CLI

若 `PATH` 中 `lavatory --version` 与 `agent-lavatory --version` 的完整输出均已为 `agent-lavatory 0.4.2`，可复用；若存在其他版本冲突，先停止提示用户。否则在目标项目外的可信空目录、已获授权后执行（不用旧包 `mcp-agent-lavatory`）：

```sh
npm install -g --ignore-scripts agent-lavatory@0.4.2
```

### Step 2：注册市场并安装官方 Codex 插件

先检查 `codex plugin list --marketplace mcp-agent-lavatory --json`：

- 若 `mcp-agent-lavatory@mcp-agent-lavatory` 已存在、`installed` 与 `enabled` 均为 `true` 且版本为 `0.4.2`，直接复用。
- 若市场 `mcp-agent-lavatory` 已注册且来源为 `https://github.com/Stormlittleliu/agent-lavatory.git`，但插件未安装：**跳过 `marketplace add`**，仅执行 `plugin add`。
- 若市场 `mcp-agent-lavatory` 已注册但**来源不符**：**不要覆盖**，停止并报告用户。
- 若市场尚未注册，按序执行：

```sh
codex plugin marketplace add https://github.com/Stormlittleliu/agent-lavatory.git
codex plugin add mcp-agent-lavatory@mcp-agent-lavatory
```

> 任一步骤报错即**立即停止**，记录错误输出，不得跳过或降级。

### Step 3：确保目标项目本地记忆就绪

按第 4 节（路径 A）对目标 Git 根目录执行 `setup`（保留全部只读核验与不覆盖边界）。

### Step 4：自动化预检（需可信源码）

> **注意**：官方 npm 发布包**不包含 `scripts/` 目录**，执行预检脚本必须使用独立于目标项目的**可信源码副本**。

在可信源码根目录执行：

```sh
node scripts/verify-codex-install.mjs --workspace "<Git根绝对路径>"
```

`stdout` 固定输出单行 JSON：

```json
{"ok":true,"status":"preflight_passed","checks":{"plugin":true,"cli":true,"project":true},"mcp":"requires_fresh_session"}
```

| 字段 / 规则 | 要求 |
| :--- | :--- |
| `ok` / 退出码 | 仅当全部检查通过时 `ok: true`、`status: "preflight_passed"` 且退出码为 `0`；否则 `ok: false`、`status: "incomplete"`、非零退出码 |
| 错误参数 | 参数缺失或非法时同样输出 `status: "incomplete"`（非零退出码） |
| `checks.plugin` | `codex plugin list --marketplace mcp-agent-lavatory --json` 中，市场来源须为精确官方 Git URL（`https://github.com/Stormlittleliu/agent-lavatory.git`）或同一可信源码根，且已安装条目满足 `pluginId` 为 `mcp-agent-lavatory@mcp-agent-lavatory`、版本等于 `package.json`（`0.4.2`）、`installed` 与 `enabled` 均为 `true` |
| `checks.cli` | `PATH` 中 `lavatory --version` 与 `agent-lavatory --version` 的完整输出均等于 `agent-lavatory 0.4.2`（`package.json` 的 `<name> <version>`） |
| `checks.project` | 可信源码 `buildDoctorReport` 与 `readMap` 匹配目标绝对 Git 顶层目录，且 `git_privacy` 为 `ignored` 等全部就绪条件满足 |
| `mcp` | 固定为 `"requires_fresh_session"`——表示预检**不是**完整成功 |

### Step 5：独立新会话验收 MCP（必做）

即使预检返回 `preflight_passed`，也**不等于完整安装成功**。必须引导用户在**全新的 Codex 会话**中显式调用 `lav_map({workspace:"<目标项目绝对根>"})`，通过 `workspace` 断言核对目标项目——调用成功且无工具错误即通过，若返回 `WORKSPACE_MISMATCH` 则立即停止排查（`lav_map` 输出不保证包含路径）；在真实验证前，应将状态明确标记为“预检通过，待新会话 `lav_map` 断言验收”。

## 6. 失败下一步

1. **先停止排查**：记录退出码与错误码/输出；严禁静默覆盖、执行目标项目脚本、强退宿主进程，或修改/删除已有配置、市场、插件及 `.lavatory/`。若路径 C `--apply` 在建库前的冲突/前置预检被拦截（如已知冲突、缺少 `PATH`、DSH 源码依赖缺失返回 `DSH_DEPENDENCIES_MISSING`、DSH `desktop` 未首次初始化），或项目记忆已成功而在后续宿主安装与复查阶段才失败，在解决宿主前置或排查问题（其中 `DSH_DEPENDENCIES_MISSING` 须在官方 `main` 可信源码副本而非目标用户项目执行 `npm ci --ignore-scripts` 补齐 MCP SDK 与 `zod`，不可声称全局 CLI 代替；且不强行覆盖冲突项）后，均可直接重跑同一条 `--apply` 命令安全重试（若 `.lavatory/` 已建库会保留并以只读方式核验为 `already_ready`）。
2. **包不可用或拉取失败**：确认是否可获取官方 `agent-lavatory@0.4.2`（不用旧包 `mcp-agent-lavatory`）；无可用 registry 时改用本地 `.tgz` 或**可信源码副本**。
3. **已有库版本不匹配或不完整**：保持原库不动，备份整个 `.lavatory/` 后再单独升级。
4. **`GIT_ENV_UNSAFE`**：仅报告触发拒绝的环境变量名，**不打印变量值，不绕过校验**。
5. **权限、缺命令、占用或只读环境**：报告 `incomplete` 及缺失项/冲突/受限路径，交由用户授权或调整环境后再继续。

## 7. 后续步骤

- 接手项目时先读 `.lavatory/HANDOFF.md`。
- 路径 C 中为 Claude Code / Codex 注册本地市场所用的官方 `main` 独立 clone 目录需**长期保留**，切勿删除或移动。
- 需要只读查看记忆索引时，在目标项目外的可信空目录执行固定版本命令（使用可信源码副本时将 `lavatory` 替换为 `node src/cli/cli.mjs`）：

```sh
npm exec --yes --ignore-scripts --package=agent-lavatory@0.4.2 -- lavatory map --workspace "<现存Git根绝对路径>" --json
```

- **提醒**：仅执行路径 A（`setup`）**不是完整宿主接入**（未注册 MCP、插件或 hooks）；含 MCP 的宿主须在新会话显式调用 `lav_map({workspace:"<目标项目绝对根>"})`，通过 `workspace` 断言核对（调用成功且无工具错误即通过，返回 `WORKSPACE_MISMATCH` 立即停止；输出不保证包含路径）后才算完成验收。其他宿主接入细节请查阅 [docs/hosts.md](hosts.md)。
