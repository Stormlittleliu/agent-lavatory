# 不要再让你的agent到处拉shit.md了

Agent Lavatory（`agent-lavatory`）把 Coding Agent 产生的临时交接、决策与踩坑收进项目私有的 `.lavatory/`（自动加入 `.gitignore`），不再在仓库根目录散落 `PLAN.md`、`TODO.md` 或一次性报告；正式文档（`README*`、`docs/**`）留在仓库，公开静态菜单放在 `.restaurant/`，三者严格分开。

本文是 **`0.4.2`** 的 DSH 生态接入说明。固定版本安装命令为 `npm install -g agent-lavatory@0.4.2`；DSH 离线注册或隔离验证可使用本地打包 `.tgz`（见第 2 节）。一次性项目本地记忆安装流程见 [Agent 安装手册](install-agent.md)。CLI 与薄垫片不调用额外模型，也不主动上传数据。

## 1. 环境要求与验证边界

- **运行时**：**Node.js >= 24.15.0**（官方构建，内置 `node:sqlite` 含 FTS5）；DSH `>= 0.1.5`。Node `22.13.0` 官方 Windows 构建不含 FTS5，实测 `init` 失败并返回 `SQLITE_FTS5_UNAVAILABLE`（拒绝且不落盘，不修改旧库）。
- **验证状态（Windows `0.4.2`）**：
  - **DSH**：隔离只读 MCP 实测通过（`LAVATORY_MCP=1`），并已实测 `dsh plugin` 的 `add` / `list` / `remove` / `list` 流程且确认 `.lavatory/` 项目数据保留。
  - **Codex**：隔离只读 MCP 实测通过。
  - **Claude Code**：Claude CLI 插件严格校验与 marketplace 校验通过；Windows Claude Code `2.1.300` 实际 `--plugin-dir` 真实 `PreToolUse` + `scripts/verify-claude-local.mjs` 固定本地模拟模型端点（非真人/付费模型）已验默认 off `debug-notes.md` 不提示、开启 `LAVATORY_MD_NUDGE=1` 后 `debug-notes.md` stream 和下次请求收到提醒、开启 `README.md` 不提示，三次写入均成功。
  - **Antigravity（AGY）**：专用插件包严格校验通过（由源码 `node scripts/verify-optional-hosts.mjs --agy-out "C:\path\to\agy-plugin-out"` 配合 `AGY_BIN` 或 `PATH` 中的 `agy` 生成并校验；普通共享 `plugin/` 含其他宿主文件，不是严格 AGY 插件目录）；Windows CLI `1.6.6` `--no-server` 已实测双单根会话 `lav_map` 与真实 `write_file` `PostToolUse` 软提醒（仅确认 CLI 链，不宣称桌面或全宿主）；**不承诺任何上下文或规则注入**。
- 完整跨宿主兼容矩阵见 [宿主接入与兼容矩阵](hosts.md)。

## 2. 安装步骤（`0.4.2` / 隔离 prefix + DSH `--offline`）

> **快速上手（`0.4.2`）**：只需项目本地记忆时（需 Node.js >= 24.15.0 内置 FTS5 与 Git，不改 MCP/Hook；已有 `.lavatory/` 严格核验不覆盖，旧库另备份升级；可信源码可用 `node src/cli/cli.mjs` 代替 `lavatory`，详见 [Agent 安装手册](install-agent.md)）：
> ```sh
> npm install -g agent-lavatory@0.4.2
> lavatory setup --workspace "<现存Git根绝对路径>" --json
> ```
> 若需为 DSH 做离线插件注册或隔离验证 `0.4.2`，请按下述隔离 prefix 步骤取得已安装包目录。

**核心原则**：先打包本地 `0.4.2` tgz（若已有 `agent-lavatory-0.4.2.tgz` 可从第二步开始），安装到**显式隔离的 prefix 目录**，再用 `dsh plugin --profile desktop add --offline`（示例使用 `desktop`，请按本机实际已安装的 profile 替换为 `web` / `desktop` / `headless` 其一）传入**已安装包目录的绝对路径**（**不是**包名 `agent-lavatory`，也**不是** `.tgz` 文件路径）。

### 第一步：打包本地 `0.4.2` tgz

在 `agent-lavatory` 源码根目录执行：

```sh
npm pack --ignore-scripts
# 生成 ./agent-lavatory-0.4.2.tgz
```

### 第二步：安装到显式隔离的 prefix 目录并校验版本

隔离安装场景下**不要调用全局 `lavatory`**，统一通过 `node` 执行隔离 prefix 内的 `cli.mjs` 绝对路径；并在运行 `init` 前先校验 `--version`（Windows 下请逐行执行，避免使用 `&&`）。

Linux / macOS（`sh`）：

```sh
mkdir -p "/abs/path/to/lavatory-prefix"
npm install --prefix "/abs/path/to/lavatory-prefix" ./agent-lavatory-0.4.2.tgz
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" --version
```

Windows（`PowerShell`）：

```powershell
New-Item -ItemType Directory -Force -Path "C:\path\to\lavatory-prefix" | Out-Null
npm install --prefix "C:\path\to\lavatory-prefix" .\agent-lavatory-0.4.2.tgz
node "C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs" --version
```

- 首次离线安装本地 tgz 仍依赖本机 npm 缓存中已有依赖；安装完成后，已装 CLI、薄垫片与本地 MCP 均可在离线环境运行。
- 安装完成后的**绝对包目录**分别为：
  - Linux / macOS：`/abs/path/to/lavatory-prefix/node_modules/agent-lavatory`
  - Windows：`C:\path\to\lavatory-prefix\node_modules\agent-lavatory`

### 第三步：择一 DSH profile 离线注册插件

DSH 接入完全可选，**不会自动接管、改写或删除任何宿主 profile、配置、ACL 或项目规则**。示例使用 `desktop`，请按本机实际已安装的 DSH profile 从 `web`、`desktop`、`headless` 中**择一**（勿同时装多个），按 `dsh plugin --profile desktop add --offline` 顺序传入上一步得到的**绝对包目录**：

Linux / macOS（`sh`）：

```sh
dsh plugin --profile desktop add --offline "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory"
```

Windows（`PowerShell`）：

```powershell
dsh plugin --profile desktop add --offline "C:\path\to\lavatory-prefix\node_modules\agent-lavatory"
```

### 第四步：显式指定工作区初始化并核对（无需 `cd`）

先确认第二步中 `--version` 输出为 `0.4.2`，再对目标项目显式传 `--workspace` 执行初始化与诊断（避免受当前工作目录偏差影响，无需 `cd`，**不要调用全局 `lavatory`**；Windows 请逐行执行，避免使用 `&&`）：

Linux / macOS（`sh`）：

```sh
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" --version
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" init --workspace "/abs/path/to/your-project"
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" doctor --json --workspace "/abs/path/to/your-project"
```

Windows（`PowerShell`）：

```powershell
node "C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs" --version
node "C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs" init --workspace "C:\path\to\your-project"
node "C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs" doctor --json --workspace "C:\path\to\your-project"
```

`init` 只创建 `.lavatory/` 脚手架、薄垫片 `.lavatory/tools/lav.mjs`、内部引擎与空 `.lavatory/HANDOFF.md`，并幂等加入 `.gitignore`；不会自动整理仓库或阻止乱写。`doctor --json` 中 `ok:true` 只表示诊断执行成功，须逐项核对 `initialized`、`schema_version`、`project_engine_version`、`git_privacy`、`handoff` 与 `node_version`。按 `--workspace` 调用项目命令或 MCP 前，请确认目标目录已具备初始化标记（存在 `.lavatory/` 与 `.lavatory/HANDOFF.md`，且 `doctor --json --workspace ...` 返回 `"initialized": true`）。

## 3. DSH 运行行为与边界（必读）

| 机制 | 实际行为 |
| :--- | :--- |
| **MCP 默认关闭 vs `LAVATORY_MCP=1`** | 随包 MCP 行（`mcp-agent-lavatory-mcp`）检查工作区是否存在 `.lavatory/views/`：不存在时**默认禁用**（小仓库 Inline 模式不生成 `views/`，直接读 `.lavatory/HANDOFF.md` + 薄垫片，零 MCP 税）；需要强制启用时显式设置环境变量 `LAVATORY_MCP=1`。 |
| **默认 `readonly`** | 随包 MCP 行固定传 `--mode readonly`，仅暴露 3 个只读工具（`lav_map`、`lav_search`、`lav_read`）。写入请使用显式 CLI/薄垫片并传 `--workspace`（如 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" apply --stdin --strict --workspace "/abs/path/to/your-project"`，Windows 亦可用 `--file "C:\path\to\cards.json" --strict --workspace "C:\path\to\your-project"`）；若需 MCP 写入须显式 `--mode full`（或 `LAVATORY_MODE=full`，显式 `--mode` 优先）。 |
| **工作区解析与启动钉定** | MCP 根目录在宿主启动时按配置钉定（`--workspace` > `LAVATORY_WORKSPACE` > 启动时进程目录 `process.cwd()`），应与 CLI `--workspace` 指向同一已初始化项目（如 `LAVATORY_WORKSPACE="/abs/path/to/your-project"` 或 `"C:\path\to\your-project"`）。**切换目标项目或修改工作区配置后，必须停止并重启 DSH 宿主**，避免 MCP 进程继续指向启动时钉定的旧根目录（stale root）。 |
| **本地启动 MCP** | 离线注册绝对包目录后，DSH 随包 MCP 行优先通过 `baseUrl` 解析同包 `agent-lavatory/launcher.mjs`，以 `process.execPath`（配合 `ELECTRON_RUN_AS_NODE=1`）本地启动，不做远端拉取；固定版本 `0.4.2` 安装时同样使用本地安装包。 |
| **原生插件 `shadow` 关闭且零注入** | 随包注册的 Cordis 插件（`mcp-agent-lavatory`）默认 `config: {}`，`dsh-shadow` / `dsh-prefetch` / `dsh-hit-notice` 默认全关闭，按 **宿主显式布尔开关 > 项目级 `<root>/.lavatory/features.json` > 用户级 `~/.config/agent-lavatory/features.json`（或 `LAVATORY_CONFIG_DIR`）> 默认 `false`** 解析；仅在同时满足显式绝对路径 `workspace` 与 `ctx.on` 时注册，且 `dsh-prefetch` 与 `dsh-hit-notice` 依赖 `dsh-shadow`。不信任的项目可通过宿主显式 `false` 关闭；开关**不授予** MCP 写能力。**绝不向模型注入提醒或上下文**。详见 [参考手册](reference.md)。 |

### 可选：`hitNotice` 终端一次性命中提示

仅用于开发期本地终端确认 shadow 命中，默认关闭；只有同时满足显式绝对路径 `workspace`、`ctx.on`，且解析后的 `dsh-shadow` 与 `dsh-hit-notice` 均为 `true`（宿主显式布尔优先于 `features.json`；例如在宿主配置中显式设为 `true`）时启用：

```json
{
  "shadow": true,
  "workspace": "/abs/path/to/your-project",
  "hitNotice": true
}
```

- **输出内容固定**：仅在已有 shadow 命中成功时向 `stderr` 写入固定一行 `[Lavatory] Project memory matched (shadow only; not injected).`，不包含任何动态路径、卡片键名或项目内容；不注入上下文、不改变统计、不增加模型调用。
- **一次性**：每个 `apply` 实例最多输出一次；后续不同命中不再重复提示。
- **终端限制**：仅在 `process.stderr.isTTY === true` 时输出；非终端环境（管道、重定向、后台进程等）不输出。写入异常会被静默吞掉，不影响 `next()`。

## 4. 跨平台升级、备份与降级拒绝

- **升级/跨机迁移前先停写并备份**：停止所有 Agent、CLI 与 DSH 会话，将整个 `.lavatory/` 复制到仓库外可信位置（勿复制进正式文档、`.restaurant/` 或故障反馈）。
- **升级用隔离安装版 `init`**：即使不加 `--force`，`init` 也会在缺失或内容不同时刷新 `.lavatory/.internal/lav-engine.mjs` 与 `.lavatory/tools/lav.mjs`；升级只用新版 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" init --workspace "/abs/path/to/your-project"`（Windows 换用对应路径；隔离安装下**不要调用全局 `lavatory`**，也**不要用仓库内旧薄垫片自升级**）。
- **较新项目拒绝降级**：较新版本创建的项目（Schema 或项目状态高于当前工具支持版本）在旧版工具下会被**拒绝降级**（如 `SCHEMA_VERSION_TOO_NEW`），原有 `.lavatory/` 文件原样保留不被修改；请改用匹配或更新版本，不要删除原件强行覆盖。
- **缺 FTS5 升级**：先停写并备份 `.lavatory/`，升级到 **Node.js >= 24.15.0** 官方构建并重开进程，再用隔离安装版 `cli.mjs` 配合 `--workspace` 执行 `init` 重试。
- **交接刷新失败恢复**：若写入已提交但 `HANDOFF.md` 刷新失败（`committed:true, projection_warning:"HANDOFF_REFRESH_FAILED"`），勿重试写入，运行 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" rebuild --json --workspace "/abs/path/to/your-project"`（或项目内薄垫片加同路径 `--workspace`）重建投影。

## 5. 卸载与清理

1. **从 DSH 移除插件**（示例使用 `desktop`，请替换为实际已安装的 profile）：
   ```sh
   dsh plugin --profile desktop remove agent-lavatory
   ```
2. **按需移除本地隔离 prefix 目录**：若不再需要本地隔离安装副本，可在确认无进程占用后手动移除本地隔离 prefix 目录（如 `/abs/path/to/lavatory-prefix` 或 `C:\path\to\lavatory-prefix`）。
3. **项目数据默认保留**：卸载插件不会自动删除项目内的 `.lavatory/`（已实测 `add` / `list` / `remove` / `list` 全流程保留）。若确认不再需要，先按需备份或导出，再手动删除 `.lavatory/`，并按需手动移除 `.gitignore` 中残留的 `.lavatory/` 忽略规则。公开 `.restaurant/` 由 Git 单独管理。
