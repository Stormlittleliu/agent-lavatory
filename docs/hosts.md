# 宿主接入与兼容矩阵

适用 **`0.4.0` 本地预发布打包版**（尚未发布到 npm；npm 上已发布旧版仍为 `0.3.1`，**不要用 `npx` 下载**）。Schema `v3` 不变，要求 **Node.js >= 24.15.0** 且内置 `node:sqlite` 含 FTS5；Node `22.13.0` 官方 Windows 构建不含 FTS5，实测 `init` 失败。包内 CLI 入口名是 **`lavatory`**（不是 `lav`），但**本地隔离 `--prefix` 安装场景下不要调用全局 `lavatory`**，统一使用 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs"`（Windows 为 `"C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs"`）；项目初始化后的薄垫片位于项目内 `.lavatory/tools/lav.mjs`。所有项目命令统一显式传 `--workspace`，避免受当前工作目录（ambient `cwd`）偏差影响。CLI 不调用额外模型，也不主动上传数据。

DSH 生态完整接入与卸载步骤见 [DSH 生态接入指南](dsh.md)。

## 1. 宿主兼容与验证矩阵

| 宿主 | 当前验证状态（Windows `0.4.0` 预发布） | 接入方式与边界 |
| :--- | :--- | :--- |
| **Codex** | 隔离只读 MCP 实测通过 | 不依赖插件钩子，使用静态回退（`.lavatory/HANDOFF.md` + 薄垫片/CLI + `.restaurant/`），可选本地只读 MCP。 |
| **DSH（可选）** | 隔离只读 MCP（`LAVATORY_MCP=1`）及 `add`/`list`/`remove`/`list` 数据保留实测通过 | 用户按本机实际已安装的 profile（`web` / `desktop` / `headless`）择一，以 `dsh plugin --profile desktop add --offline "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory"`（示例用 `desktop`）离线安装，卸载用 `dsh plugin --profile desktop remove agent-lavatory`，不自动接管或改写宿主配置/规则。随包 MCP 默认在 `.lavatory/views/` 不存在时禁用，`LAVATORY_MCP=1` 显式启用；默认 `readonly`；工作区取 `LAVATORY_WORKSPACE` 否则 `cwd`；本地安装不走 `npx`。原生插件 `shadow` 默认关闭且**零注入**，`prefetch` 默认关闭。详见 [DSH 生态接入指南](dsh.md)。 |
| **Claude Code** | Claude CLI 插件严格校验 + marketplace 校验通过；hook 仅模拟验证 | 可选插件提供 `PreToolUse` `.md` 软提醒（仅 `Write` 写文件工具、`exit 0` 不阻断，不覆盖 shell 重定向）；真实宿主生命周期尚未实测，可用 Tier-0 或本地只读 MCP，不保证所有宿主行为。 |
| **Antigravity（AGY）** | 专用插件包严格校验通过；hook 仅模拟验证 | **不承诺任何上下文或规则注入**；普通共享 `plugin/` 目录包含其他宿主文件，**不是**严格 AGY 插件目录，须在源码仓库执行 `node scripts/verify-optional-hosts.mjs --agy-out "/abs/path/to/agy-plugin-out"`（Windows 用 `"C:\path\to\agy-plugin-out"`，目标须为新建空路径；需配置 `AGY_BIN` 或在 `PATH` 中提供 `agy`）生成并校验专用插件目录。真实宿主生命周期尚未实测。 |

`PreToolUse` 软提醒脚本自包含于 `plugin/hooks/md-nudge.mjs`：白名单内正式文档与受控目录（根目录标准文档、`docs/**`、`.github/**`、`.restaurant/**`、`.lavatory/**`、`SKILL.md`）静默放行；白名单外仅发提示，**不会阻止乱写**，也不保证每次写入都触发。同一会话冷却可用 `LAVATORY_NUDGE_NO_COOLDOWN=1` 绕过。

## 2. 本地 `0.4.0` 打包安装、初始化与卸载

**从本地打包 tgz 安装到显式隔离 prefix**（`0.4.0` 未发布到 npm，不走 `npx`；隔离安装下**不要调用全局 `lavatory`**，统一用 `node` 执行隔离 prefix 内的 `cli.mjs` 绝对路径，并在 `init` 前先校验 `--version`；所有项目命令显式传 `--workspace`，无需 `cd`，避免受当前目录偏差影响；Windows 下请逐行执行，避免使用 `&&`）：

Linux / macOS（`sh`）：

```sh
# 1) 在源码根目录打包（生成 ./agent-lavatory-0.4.0.tgz）
npm pack --ignore-scripts

# 2) 安装到显式隔离的 prefix，并在 init 前校验版本
mkdir -p "/abs/path/to/lavatory-prefix"
npm install --prefix "/abs/path/to/lavatory-prefix" ./agent-lavatory-0.4.0.tgz
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" --version

# 3) 显式指定目标项目工作区初始化并核对（无需 cd）
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" init --workspace "/abs/path/to/your-project"
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" doctor --json --workspace "/abs/path/to/your-project"
```

Windows（`PowerShell`）：

```powershell
# 1) 在源码根目录打包（生成 .\agent-lavatory-0.4.0.tgz）
npm pack --ignore-scripts

# 2) 安装到显式隔离的 prefix，并在 init 前校验版本
New-Item -ItemType Directory -Force -Path "C:\path\to\lavatory-prefix" | Out-Null
npm install --prefix "C:\path\to\lavatory-prefix" .\agent-lavatory-0.4.0.tgz
node "C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs" --version

# 3) 显式指定目标项目工作区初始化并核对（无需 cd）
node "C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs" init --workspace "C:\path\to\your-project"
node "C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs" doctor --json --workspace "C:\path\to\your-project"
```

- 接入宿主或 DSH 前，先完成本地隔离 prefix 安装并用 `--version` 核对输出为 `0.4.0`；**首次离线安装 tgz 仍依赖本机 npm 缓存已有依赖**，已安装的 CLI、薄垫片与本地 MCP 可离线使用，不走 `npx`。
- 通过 `--workspace` 指向目标项目执行 `init`（隔离安装下不要调用全局 `lavatory`）。`init` 只建 `.lavatory/` 脚手架、薄垫片、内部引擎与空 `.lavatory/HANDOFF.md`，并把 `.lavatory/` 幂等加入 `.gitignore`；**不会推断项目内容、自动整理或阻止乱写**。按工作区调用其他项目命令或 MCP 前，请先确认目标目录已具备初始化标记（存在 `.lavatory/` 与 `.lavatory/HANDOFF.md`，且 `doctor --json --workspace ...` 返回 `"initialized": true`）。
- **即使不加 `--force`，`init` 也会在缺失或内容不同时刷新 `.lavatory/.internal/lav-engine.mjs` 与 `.lavatory/tools/lav.mjs`**。升级前先停写并备份，且只用隔离安装版 `cli.mjs` 配合 `--workspace` 执行 `init`。旧格式只做尽力迁移，**不承诺无损**。

**Git 隐私保护**：若 Git 已跟踪 `.lavatory/` 私有文件、`.gitignore` 存在明确否定忽略规则（如 `!.lavatory/`）或写入忽略规则失败，`init` 返回 `ok:false, code:"GIT_PRIVACY_UNSAFE"`（退出非 0），**不创建私有文件，也不修改旧库或旧 `.lavatory/`**。可用 `doctor --json --workspace "/abs/path/to/your-project"` 的 `git_privacy` 定位；非 Git 目录显示 `not_git`，可正常初始化。

**FTS5 缺失（拒绝且不落盘）**：若内置 `node:sqlite` 可加载但不含 FTS5，`init` 返回 `ok:false, code:"SQLITE_FTS5_UNAVAILABLE"`（退出非 0），落盘前拒绝且不修改旧库。若整个内置模块被禁用，进程在静态导入阶段报 `ERR_UNKNOWN_BUILTIN_MODULE`，不落盘。Node `22.13.0` 官方 Windows 构建不含 FTS5，实测 `init` 失败；需升级到 **Node.js >= 24.15.0** 官方构建后重试。

初始化后先读 `.lavatory/HANDOFF.md`，按需使用隔离安装 CLI 或项目内薄垫片（显式 `--workspace`，无需 `cd`）：

```sh
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" read --all --workspace "/abs/path/to/your-project"
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" --help       # 只读命令
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" help write   # 维护命令
node "/abs/path/to/your-project/.lavatory/tools/lav.mjs" --version
node "/abs/path/to/your-project/.lavatory/tools/lav.mjs" read --all --workspace "/abs/path/to/your-project"
```

**同机换会话 / 新 clone / 无完整正文历史**：
- 同机换会话复用本机 `.lavatory/`，无需重跑 `init`；新会话先读 `.lavatory/HANDOFF.md`。
- `.lavatory/` 被 Git 忽略，新 clone 不含私有记忆，需重新 `init` 或从停写后的可信备份恢复；公开 `.restaurant/` 随 Git 克隆。
- 私有 `.lavatory/`、正式文档（`README*`、`docs/**`）与公开 `.restaurant/` 严格分开，**勿把私有记忆或私有库复制进正式文档、公开目录或故障反馈**。
- `save`/`patch`/`apply` 覆写只保留当前正文，`version` 仅用于乐观锁，无完整旧正文历史；需要旧状态请在停写后外部备份。

**未加载规则时让新会话发现**（用户自选手动添加，Lavatory 不自动改写项目规则文件）：

```text
若存在 .lavatory/HANDOFF.md，开始工作前先读它；不要读取 .lavatory/.internal/。
```

**卸载**：从宿主移除 MCP/钩子/插件配置并停用即可（DSH 卸载见 [DSH 生态接入指南](dsh.md)），可按需删除本地隔离 prefix 目录。**默认保留 `.lavatory/` 项目数据**；若需清除，先按需备份/导出再手动删除 `.lavatory/`，并按需手动移除 `.gitignore` 中残留的 `.lavatory/` 规则。

## 3. 只读默认、显式写入与本地 MCP

**Tier-0（默认，零 MCP）**：读 `.lavatory/HANDOFF.md`，按需运行隔离安装 CLI 或项目内薄垫片只读命令（显式传 `--workspace`，避免 ambient `cwd` 偏差）。

**可选本地 MCP**：
- 默认 `--mode readonly`，仅暴露 3 个只读工具（`lav_map`、`lav_search`、`lav_read`）；显式 `--mode full` 或 `LAVATORY_MODE=full` 才暴露 5 个（增加 `lav_write`、`lav_focus`）。显式 `--mode` 优先，`LAVATORY_MODE` **不会覆盖** `--mode readonly`。
- **配置在启动时钉定 MCP 根目录**：工作区解析顺序为显式 `--workspace` > 环境变量 `LAVATORY_WORKSPACE` > 启动时进程目录 `process.cwd()`，MCP 进程启动后根目录即被钉定，且目标路径应与 CLI `--workspace` 指向同一已初始化项目。**切换目标项目或修改工作区配置后，必须先更新配置并停止/重启宿主（或重启 MCP 进程）**，否则会继续读取启动时钉定的旧根目录（stale root）。
- **Codex 线程 `cwd` 与 shell `cd` 的区别**：在 Codex 中，shell 里执行 `cd` 只改变该次命令的工作目录，**不会**改变 Codex 线程根目录或已启动 MCP 进程的工作区。当实际目标项目与线程根目录不同时：先核对目标项目的绝对路径，**绝不在错误的 `cwd` 上执行 `init`**；单次 CLI 操作显式传 `--workspace "/abs/path/to/your-project"`，或先 `cd` 进入目标项目再运行该项目内的 `.lavatory/tools/lav.mjs` 薄垫片；若需 Codex 会话或 MCP 指向该目标，请直接以目标目录重新打开为 Codex 项目，或在**该项目的专用 MCP 进程**中钉定 `--workspace` 后重启宿主/MCP（**不要在全局/共享 MCP 配置中全局钉定单一路径**）。
- **不走 `npx`（显式 `node` 启动隔离安装）**：本地 `0.4.0` 打包版使用 `node` 启动隔离 prefix 中已安装的 `launcher.mjs` 绝对路径，并显式传入 `--workspace`（JSON 中勿使用未转义单反斜杠，Windows 路径统一使用正斜杠 `C:/...`）：

Linux / macOS：

```json
{
  "mcpServers": {
    "mcp-agent-lavatory": {
      "command": "node",
      "args": [
        "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/mcp/launcher.mjs",
        "--mode",
        "readonly",
        "--workspace",
        "/abs/path/to/your-project"
      ]
    }
  }
}
```

Windows：

```json
{
  "mcpServers": {
    "mcp-agent-lavatory": {
      "command": "node",
      "args": [
        "C:/path/to/lavatory-prefix/node_modules/agent-lavatory/src/mcp/launcher.mjs",
        "--mode",
        "readonly",
        "--workspace",
        "C:/path/to/your-project"
      ]
    }
  }
}
```

（若宿主不便传参，也可改用 `"env": { "LAVATORY_WORKSPACE": "..." }` 替代 `--workspace`。）
- **随包 `plugin/.mcp.json` 的适用前提**：随包默认的 `plugin/.mcp.json` 依赖 `PATH` 能解析到正确版本的 `agent-lavatory`；仅执行 `npm install --prefix` 并不会把它加入 `PATH`。在隔离 `--prefix` 安装场景下，请直接使用上方显式 `node` + `launcher.mjs` 绝对路径配置，而不要直接套用随包 `plugin/.mcp.json`。

**显式写入**（推荐，不依赖 MCP；无需 `cd`）：

```sh
# sh
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" apply --stdin --strict --workspace "/abs/path/to/your-project"
```

```powershell
# PowerShell（可将 JSON 放仓库外文件）
node "C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs" apply --file "C:\path\to\cards.json" --strict --workspace "C:\path\to\your-project"
```

`--strict` 运行 0-LLM 质量门禁，命中即在写入 SQLite 前拒绝；普通卡禁占保留 `key=current`，同批重复焦点被拒，同名普通卡不自动覆盖。完整约束见 [参考手册](reference.md)。

## 4. 跨平台升级、备份、降级拒绝与恢复

- **跨平台/跨机备份与升级**：升级或迁移前先停止所有写入方（所有 Agent、CLI 与宿主会话），将整个 `.lavatory/`（含私有 SQLite 与内部引擎）备份到仓库外可信位置；勿复制进正式文档、`.restaurant/` 或故障反馈。
- **升级方式**：在目标环境确认 **Node.js >= 24.15.0**（含 FTS5）后，只用隔离安装的新版 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" init --workspace "/abs/path/to/your-project"` 升级（不要调用全局 `lavatory`，也**不要用仓库内旧薄垫片自升级**）。
- **较新项目拒绝降级**：若 `.lavatory/` 由更新版本创建（如数据库 Schema 或项目状态高于当前工具支持版本），旧版工具会**拒绝降级**（如返回 `SCHEMA_VERSION_TOO_NEW` 等）且**原样保留现有 `.lavatory/` 文件，不修改旧库**。此时勿删除原件或强行覆盖，请改用匹配/更新版本，或先停写再从匹配版本的可信备份恢复。
- **缺 FTS5 升级**：停写并备份整个 `.lavatory/` -> 切换到 Node.js >= 24.15.0 官方构建并重开进程 -> 用隔离安装版 `cli.mjs` 配合 `--workspace` 执行 `init` 重试。
- **跨机恢复**：目标机停写 -> 恢复可信 `.lavatory/` 备份 -> 确认 `.gitignore` 忽略 `.lavatory/` -> 运行 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" doctor --json --workspace "/abs/path/to/your-project"` 逐项核对字段 -> 必要时运行 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" rebuild --json --workspace "/abs/path/to/your-project"` 重建投影。

## 5. 诊断、`rebuild` 恢复与脱敏反馈

`node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" doctor --json --workspace "/abs/path/to/your-project"`（项目内薄垫片 `node "/abs/path/to/your-project/.lavatory/tools/lav.mjs" doctor --json --workspace "/abs/path/to/your-project"` 亦可）只读返回固定字段，不含项目标识、路径、正文或环境变量。**`ok:true` 只表示诊断成功执行，必须逐项核对 `initialized`、`schema_version`、`project_engine_version`、`git_privacy`、`handoff` 与 `node_version`**：

```json
{
  "ok": true,
  "version": "0.4.0",
  "engine_version": "0.4.0",
  "project_engine_version": "0.4.0",
  "schema_version": 3,
  "node_version": "v24.15.0",
  "initialized": true,
  "git_privacy": "ignored",
  "handoff": "present"
}
```

- **已提交但交接刷新失败**：返回 `ok:true, committed:true, projection_warning:"HANDOFF_REFRESH_FAILED"`（文本提示**已提交，请勿重试**）。勿重跑写入，运行 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" rebuild --json --workspace "/abs/path/to/your-project"`（或项目内薄垫片加同路径 `--workspace`）重建 `HANDOFF.md` 与 `.lavatory/views/`。
- **最少脱敏反馈**：仅提供隔离安装版 `cli.mjs --version` 输出、Node 版本、OS、执行命令、错误码与 `doctor --json`；移除绝对路径、用户名、密钥与正文，**勿上传 `.lavatory/` 或 SQLite 数据库**。安全问题见 [安全文档](SECURITY.md)。
- **v0.2.x 旧集成**：会话采集与 `history_*` 已从 v0.3/v0.4 主线移除，保留在 Git 标签 `0.2.1`，不承诺旧格式无损迁移。
