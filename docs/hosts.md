# 宿主接入与兼容矩阵

目标版本 **`0.4.2`**。固定版本安装命令为 `npm install -g agent-lavatory@0.4.2`；离线或隔离验证时可安装本地 `.tgz`（见第 2 节）。一次性项目本地记忆安装流程见 [Agent 安装手册](install-agent.md)。Schema `v3` 不变，要求 **Node.js >= 24.15.0** 且内置 `node:sqlite` 含 FTS5，使用 `setup` 还需 Git；Node `22.13.0` 官方 Windows 构建不含 FTS5，实测 `init` 失败。包内 CLI 入口名是 **`lavatory`**（不是 `lav`）；使用隔离 `--prefix` 安装时不要调用全局 `lavatory`，统一使用 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs"`（Windows 为 `"C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs"`）；项目初始化后的薄垫片位于项目内 `.lavatory/tools/lav.mjs`。所有项目命令统一显式传 `--workspace`，避免受当前工作目录（ambient `cwd`）偏差影响。CLI 不调用额外模型，也不主动上传数据。

DSH 生态完整接入与卸载步骤见 [DSH 生态接入指南](dsh.md)。各宿主「主动读写 / 被动提醒 / 反馈注入与模型消费」的能力边界与验证口径见 [宿主能力与反馈矩阵](host-feedback.md)；本文档聚焦安装、升级、MCP 固定根配置与故障恢复步骤。

## 1. 宿主兼容与验证矩阵

| 宿主 | 当前验证状态（Windows `0.4.2`） | 接入方式与边界 |
| :--- | :--- | :--- |
| **Codex** | 隔离只读 MCP 实测通过；`PreToolUse` 已实测单目标 `apply_patch` 新增文件 | 不依赖强制上下文注入，使用静态回退（`.lavatory/HANDOFF.md` + 薄垫片/CLI + `.restaurant/`），可选本地只读 MCP；软提醒仍走 `PreToolUse`。 |
| **DSH（可选）** | 隔离只读 MCP（`LAVATORY_MCP=1`）及 `add`/`list`/`remove`/`list` 数据保留实测通过 | 用户按本机实际已安装的 profile（`web` / `desktop` / `headless`）择一，以 `dsh plugin --profile desktop add --offline "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory"`（示例用 `desktop`）离线安装，卸载用 `dsh plugin --profile desktop remove agent-lavatory`，不自动接管或改写宿主配置/规则。随包 MCP 默认在 `.lavatory/views/` 不存在时禁用，`LAVATORY_MCP=1` 显式启用；默认 `readonly`；工作区取 `LAVATORY_WORKSPACE` 否则 `cwd`；MCP 由本地已安装包启动，不做远端拉取。原生插件 `dsh-shadow` / `dsh-prefetch` / `dsh-hit-notice` 默认全关闭且**零注入**（按显式宿主布尔 > 项目级 `<root>/.lavatory/features.json` > 用户级 `~/.config/agent-lavatory/features.json` > 默认 `false` 解析；注册要求显式绝对路径 `workspace` 与 `ctx.on`，且 `dsh-prefetch` 与 `dsh-hit-notice` 依赖 `dsh-shadow`；不信任项目可用宿主显式关闭；开关不授予 MCP 写能力）。详见 [DSH 生态接入指南](dsh.md) 与 [参考手册](reference.md)。 |
| **Claude Code** | Claude CLI 插件严格校验 + marketplace 校验通过；Windows `2.1.300` 本地模拟模型端点真实 `PreToolUse` 已验 | 可选插件提供 `PreToolUse` `.md` 软提醒（仅 `Write` 写文件工具、`exit 0` 不阻断，不覆盖 shell 重定向）；Windows Claude Code `2.1.300` 实际 `--plugin-dir` + `scripts/verify-claude-local.mjs` 固定本地模拟模型端点（非真人/付费模型）实测：默认 off `debug-notes.md` 不提示、开启 `LAVATORY_MD_NUDGE=1` 后 `debug-notes.md` stream 和下次请求确实收到提醒、开启 `README.md` 不提示，三次写入均成功。 |
| **Antigravity（AGY）** | 专用插件包严格校验通过；Windows CLI `1.6.6` `--no-server` 已实测双单根会话 `lav_map` 与真实 `write_file` `PostToolUse` 软提醒（仅确认 CLI 链，不宣称桌面或全宿主） | **不承诺任何上下文或规则注入**；普通共享 `plugin/` 目录包含其他宿主文件，**不是**严格 AGY 插件目录，须在源码仓库执行 `node scripts/verify-optional-hosts.mjs --agy-out "/abs/path/to/agy-plugin-out"`（Windows 用 `"C:\path\to\agy-plugin-out"`，目标须为新建空路径；需配置 `AGY_BIN` 或在 `PATH` 中提供 `agy`）生成并校验专用插件目录。AGY 专用 `plugin/mcp_config.json` 增加 `--client-root`（仍用 `--mode readonly`）；`plugin/.mcp.json` 与其他宿主不改。**隔离 `--prefix` 安装且 `PATH` 仍是 `0.4.1` 时，须改用 `node` + 已安装包 绝对 `launcher.mjs --mode readonly --client-root`**（保留自动绑定，详见第 3 节）。新版原生 `PostToolUse` 仅在成功写入临时 `.md` 且非空结果时附加一行并保留原文（旧 pre `reason` 不等于模型收到）。 |

软提醒脚本自包含于 `plugin/hooks/md-nudge.mjs`：**默认关闭**，可通过环境变量 `LAVATORY_MD_NUDGE`（存在且严格等于 `'1'` 时开启，作为宿主显式开关优先于配置文件）或 `lavatory features`（项目级 `<root>/.lavatory/features.json` 优先于用户级 `~/.config/agent-lavatory/features.json`，测试环境可用 `LAVATORY_CONFIG_DIR` 指定绝对目录；不信任项目可通过宿主显式关闭）开启，详见 [参考手册](reference.md)。脚本无状态，仅对同一已初始化项目内的高置信临时 `.md` 文件名（如 `PLAN.md`、`TODO.md`、`SCRATCH.md`、`NOTES.md`、`HANDOFF.md`、`debug-notes.md`、`session-notes.md`、`task_plan.md` 等，不含正式文档与 `docs/**`、`doc/**`、`.github/**`、`.restaurant/**`、`.lavatory/**` 等目录）发出简短、可忽略的一行普通笔记 `jot` 提示（`exit 0`，不阻断写入）。边界与限制：Claude/Codex 仍使用 `PreToolUse`（Codex 已实测单目标 `apply_patch` 新增文件），仅匹配 `write|create|save` 类工具名，不覆盖 shell 重定向与 `edit`/`patch` 工具；AGY 新版改用原生 `PostToolUse`，仅在成功写入临时 `.md` 且结果非空时附加一行并保留原文（旧 pre `reason` 不等于模型收到）；对跨目录和符号链接目标执行规范化 `realpath` 校验，不跨项目提醒（嵌套无 `.lavatory/` 的 Git 仓库或 worktree 会停止向上查找并静默）；Windows Claude Code `2.1.300` 已通过本地模拟模型端点验证；Windows Antigravity CLI `1.6.6` `--no-server` 已实测开启 `md-nudge` 后真实 `write_file` 模型逐字收到提示且正式 `README-*.md` 静默（仅确认 CLI 链，不宣称桌面或全宿主）。

## 2. 安装（`0.4.2` / 本地 tgz）、初始化与卸载

**方式 A：固定版本安装（`0.4.2`）与 `setup`**：

```sh
npm install -g agent-lavatory@0.4.2
lavatory --version
```

确认输出为 `0.4.2` 且具备 **Node.js >= 24.15.0**（内置 FTS5）与 Git 后，按固定顺序执行（仅安装项目本地记忆，不改 MCP/Hook；可信源码下可用 `node src/cli/cli.mjs` 代替 `lavatory`，详见 [Agent 安装手册](install-agent.md)）：

```sh
lavatory setup --workspace "<现存Git根绝对路径>" --json
```

若目标项目已存在 `.lavatory/`，`setup` 仅严格核验且不覆盖；旧库需先停写备份再按第 4 节升级。如需直接执行 `init`/`doctor`，仍可显式传 `--workspace`（无需 `cd`；Windows 请逐行执行，避免使用 `&&`）：

```sh
lavatory init --workspace "/abs/path/to/your-project"
lavatory doctor --json --workspace "/abs/path/to/your-project"
```

**方式 B：本地打包 `0.4.2` tgz 安装到显式隔离 prefix**（离线、隔离验证或 DSH 离线注册时使用；隔离安装下**不要调用全局 `lavatory`**，统一用 `node` 执行隔离 prefix 内的 `cli.mjs` 绝对路径，并在 `init` 前先校验 `--version`；所有项目命令显式传 `--workspace`，无需 `cd`，避免受当前目录偏差影响；Windows 下请逐行执行，避免使用 `&&`）：

Linux / macOS（`sh`）：

```sh
# 1) 在源码根目录打包（生成 ./agent-lavatory-0.4.2.tgz）
npm pack --ignore-scripts

# 2) 安装到显式隔离的 prefix，并在 init 前校验版本
mkdir -p "/abs/path/to/lavatory-prefix"
npm install --prefix "/abs/path/to/lavatory-prefix" ./agent-lavatory-0.4.2.tgz
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" --version

# 3) 显式指定目标项目工作区初始化并核对（无需 cd）
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" init --workspace "/abs/path/to/your-project"
node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" doctor --json --workspace "/abs/path/to/your-project"
```

Windows（`PowerShell`）：

```powershell
# 1) 在源码根目录打包（生成 .\agent-lavatory-0.4.2.tgz）
npm pack --ignore-scripts

# 2) 安装到显式隔离的 prefix，并在 init 前校验版本
New-Item -ItemType Directory -Force -Path "C:\path\to\lavatory-prefix" | Out-Null
npm install --prefix "C:\path\to\lavatory-prefix" .\agent-lavatory-0.4.2.tgz
node "C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs" --version

# 3) 显式指定目标项目工作区初始化并核对（无需 cd）
node "C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs" init --workspace "C:\path\to\your-project"
node "C:\path\to\lavatory-prefix\node_modules\agent-lavatory\src\cli\cli.mjs" doctor --json --workspace "C:\path\to\your-project"
```

- 接入宿主或 DSH 前，先完成 `0.4.2` 安装（或本地 `0.4.2` tgz 隔离 prefix 安装）并用 `--version` 核对输出版本；**首次离线安装 tgz 仍依赖本机 npm 缓存已有依赖**，已安装的 CLI、薄垫片与本地 MCP 可离线使用。
- 通过 `--workspace` 指向目标项目执行 `init`（隔离安装下不要调用全局 `lavatory`）。`init` 只建 `.lavatory/` 脚手架、薄垫片、内部引擎与空 `.lavatory/HANDOFF.md`，并把 `.lavatory/` 幂等加入 `.gitignore`；**不会推断项目内容、自动整理或阻止乱写**。按工作区调用其他项目命令或 MCP 前，请先确认目标目录已具备初始化标记（存在 `.lavatory/` 与 `.lavatory/HANDOFF.md`，且 `doctor --json --workspace ...` 返回 `"initialized": true`）。
- **即使不加 `--force`，`init` 也会在缺失或内容不同时刷新 `.lavatory/.internal/lav-engine.mjs` 与 `.lavatory/tools/lav.mjs`**。升级前先停写并备份，且只用新版已安装 `lavatory`（或隔离安装版 `cli.mjs`）配合 `--workspace` 执行 `init`。旧格式只做尽力迁移，**不承诺无损**。

**Git 隐私保护**：若 Git 已跟踪 `.lavatory/` 私有文件、`.gitignore` 存在明确否定忽略规则（如 `!.lavatory/`）或写入忽略规则失败，`init` 返回 `ok:false, code:"GIT_PRIVACY_UNSAFE"`（退出非 0），**不创建私有文件，也不修改旧库或旧 `.lavatory/`**。可用 `doctor --json --workspace "/abs/path/to/your-project"` 的 `git_privacy` 定位；非 Git 目录显示 `not_git`，可正常初始化。

**FTS5 缺失（拒绝且不落盘）**：若内置 `node:sqlite` 可加载但不含 FTS5，`init` 返回 `ok:false, code:"SQLITE_FTS5_UNAVAILABLE"`（退出非 0），落盘前拒绝且不修改旧库。若整个内置模块被禁用，进程在静态导入阶段报 `ERR_UNKNOWN_BUILTIN_MODULE`，不落盘。Node `22.13.0` 官方 Windows 构建不含 FTS5，实测 `init` 失败；需升级到 **Node.js >= 24.15.0** 官方构建后重试。

初始化后先读 `.lavatory/HANDOFF.md`，按需使用已安装 CLI 或项目内薄垫片（显式 `--workspace`，无需 `cd`）：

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

**Tier-0（默认，零 MCP）**：读 `.lavatory/HANDOFF.md`，按需运行已安装 CLI 或项目内薄垫片只读命令（显式传 `--workspace`，避免 ambient `cwd` 偏差）。

**可选本地 MCP**：
- 默认 `--mode readonly`，仅暴露 3 个只读工具（`lav_map`、`lav_search`、`lav_read`）；显式 `--mode full` 或 `LAVATORY_MODE=full` 才暴露 5 个（增加 `lav_write`、`lav_focus`）。显式 `--mode` 优先，`LAVATORY_MODE` **不会覆盖** `--mode readonly`。
- **单项目固定根（0.4.2）与 `workspace` 严格断言**：每个 MCP 实例在启动时仅固定**单个已存在目录**（优先级：`--workspace` > `LAVATORY_WORKSPACE` > 启动时 `cwd`），保留原有 3/5 工具数量、工具名、`readonly`/`full` 模式与输出结构，不改动 CLI JSON 或核心行为。
  - 启动目录不存在时在启动阶段明确报错失败；启动目录存在但未初始化时允许启动，工具调用返回 `NOT_INITIALIZED`。
  - 已废弃的 `LAVATORY_WORKSPACES` 若为非空，启动时直接拒绝并给出迁移提示，**绝不用于多根路由**。
  - 5 个工具（`lav_map`、`lav_search`、`lav_read` 含公开菜单、`lav_write`、`lav_focus`）均支持可选字符串参数 `workspace`，**仅作精确绝对路径断言**（匹配启动路径或规范 `realpath`，且**每次调用重新核验根别名**）：省略时沿用已固定根；不匹配（含相对路径、空白）在访问前返回 `ERROR WORKSPACE_MISMATCH`，**绝不回退或初始化错误根目录**。
  - 严格 schema 拒绝任何未知参数键（包括 `workSpace` 等大小写误写）。调用前请核对工具 schema——**旧版 MCP 服务可能会静默忽略未知参数**并继续作用于启动默认根。
- **可选 `--client-root`（默认未传不改变任何行为）**：AGY 专用 `plugin/mcp_config.json` 增加 `--client-root` 并保持 `--mode readonly`；`plugin/.mcp.json` 与其他宿主不改。
  - 显式 `--workspace` 或非空 `LAVATORY_WORKSPACE` 优先，跳过 roots 请求；宿主显式 `workspace` 或会话级环境可作兜底。
  - 启用 `--client-root` 且未显式指定根时，仅允许 `readonly`；首次工具请求时通过 SDK `server.server.listRoots` 获取唯一合法本地绝对 `file` URI 工作区（禁止远程、UNC、非 `file`、无根、多根），严格验证并规范化后固定为单项目。
  - 不得回退 `cwd`、不得自动 `init`、不得由工具参数选根；后续工具 `workspace` 参数仍仅作断言。
  - 启动发现前忽略 roots 变更通知；发现中及绑定后收到变更通知则拒绝切换（永久拒绝后续调用并提示重连）。失败返回工具 `isError` 并带 `WORKSPACE_UNAVAILABLE`（`workspace` 断言错误继续返回 `WORKSPACE_MISMATCH`）。
  - **AGY 隔离 `--prefix` 安装且 `PATH` 仍是 `0.4.1`（保留自动绑定）**：随包 `plugin/mcp_config.json` 使用 `"command": "agent-lavatory"`，依赖 `PATH` 解析到正确版本；若 `0.4.2` 安装在隔离 `--prefix` 且 `PATH` 仍指向 `0.4.1`，直接套用会误启动旧版 `0.4.1`。此时 AGY **必须**使用 `node` + 已安装包 的绝对 `launcher.mjs` 路径，并保留 `--mode readonly --client-root`（**不要**为了绕过 `PATH` 而改成固定 `--workspace`，否则会丢失自动单根绑定）。

    完整 `mcp_config.json` 片段（Linux / macOS）：

    ```json
    {
      "mcpServers": {
        "lav": {
          "command": "node",
          "args": [
            "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/mcp/launcher.mjs",
            "--mode",
            "readonly",
            "--client-root"
          ]
        }
      }
    }
    ```

    完整 `mcp_config.json` 片段（Windows，路径统一使用正斜杠 `C:/...`）：

    ```json
    {
      "mcpServers": {
        "lav": {
          "command": "node",
          "args": [
            "C:/path/to/lavatory-prefix/node_modules/agent-lavatory/src/mcp/launcher.mjs",
            "--mode",
            "readonly",
            "--client-root"
          ]
        }
      }
    }
    ```

    **与固定 `--workspace` 的区别**：
    - `--mode readonly --client-root`（自动绑定）：**不传** `--workspace` / `LAVATORY_WORKSPACE`，由 MCP 在首次工具请求时通过 `listRoots` 自动绑定唯一本地宿主根；仅支持 `readonly`。
    - `--mode readonly --workspace "<ABS>"`（固定单项目根，见下方示例）：显式指定并覆盖 `--client-root`，跳过 `listRoots` 请求，仅服务于该固定目录；适用于不支持 roots 或有意锁定单一项目的宿主/会话。
- **任务根目录不同与 `cwd` / `cd` 边界**：在宿主中，shell 执行 `cd` 只改变该次命令目录，**不会**改变线程根目录或已启动 MCP 的固定根。当任务根目录与当前宿主根不同时，**绝不回退，也绝不在错误根目录执行 `init`**：
  - 整次操作使用可信 `lavatory` CLI 显式指定 `--workspace "<ABS>"`（如 `lavatory map --workspace "<ABS>"`、隔离安装 `cli.mjs` 或目标项目内 `.lavatory/tools/lav.mjs`），或直接读取 `<ABS>/.lavatory/HANDOFF.md`。
  - 若需使用 MCP，请为目标项目单独启动一个固定根的 MCP 实例。
- **编排器消费稳定 CLI**：外部编排器可显式指定工作区消费稳定 CLI `lavatory map --workspace <ABS> --json` 与 `lavatory read --workspace <ABS> <keys...> --full --json`（每次最多 5 个 key）。`read` 按 key 可能返回尚保留的非 active 卡片，并非仅返回活跃卡片；消费端须自行筛选 `active`，并核对项目身份、状态与版本。被覆写的正文不会由 CLI 恢复，跨多次调用无原子快照；编排器维护独立的工作状态。
- **显式 `node` 启动本地安装（含隔离 prefix）**：本地 `0.4.2` 使用 `node` 启动已安装的 `launcher.mjs` 绝对路径，并显式传入 `--workspace`（JSON 中勿使用未转义单反斜杠，Windows 路径统一使用正斜杠 `C:/...`；不要配置已废弃的 `LAVATORY_WORKSPACES`）：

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

Windows（单项目固定根配置）：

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

（若宿主不便传参，也可在 `"env"` 中使用 `"LAVATORY_WORKSPACE": "C:/path/to/your-project"` 替代 `--workspace`；请勿设置 `LAVATORY_WORKSPACES`。）
- **Codex app-server 需显式配置 MCP 服务 `env`**：如需通过环境变量传入 `LAVATORY_WORKSPACE` 或 `LAVATORY_MODE`，请使用 `codex mcp add --env`（或在 MCP 配置的 `env` 中）显式设置，仅在外层 shell 设置可能不会透传到 MCP 进程。
- **随包 `plugin/.mcp.json` 与 `plugin/mcp_config.json` 的适用前提**：随包默认的 `plugin/.mcp.json` 及 AGY 专用 `plugin/mcp_config.json` 均使用 `"command": "agent-lavatory"`，依赖 `PATH` 能解析到正确版本的 `agent-lavatory`；仅执行 `npm install --prefix` 并不会把它加入 `PATH`。在隔离 `--prefix` 安装且 `PATH` 仍是 `0.4.1` 的场景下，固定单项目根请直接使用上方显式 `node` + `launcher.mjs` + `--workspace` 配置，AGY 自动单根绑定请使用上方 `node` + `launcher.mjs` + `--mode readonly --client-root` 的完整 `mcp_config.json` 配置。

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
- **升级方式**：在目标环境确认 **Node.js >= 24.15.0**（含 FTS5）后，只用新版已安装 `lavatory init --workspace "/abs/path/to/your-project"`（隔离安装场景用对应的 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" init --workspace "/abs/path/to/your-project"`）升级；**不要用仓库内旧薄垫片自升级**。
- **较新项目拒绝降级**：若 `.lavatory/` 由更新版本创建（如数据库 Schema 或项目状态高于当前工具支持版本），旧版工具会**拒绝降级**（如返回 `SCHEMA_VERSION_TOO_NEW` 等）且**原样保留现有 `.lavatory/` 文件，不修改旧库**。此时勿删除原件或强行覆盖，请改用匹配/更新版本，或先停写再从匹配版本的可信备份恢复。
- **缺 FTS5 升级**：停写并备份整个 `.lavatory/` -> 切换到 Node.js >= 24.15.0 官方构建并重开进程 -> 用新版已安装 `lavatory`（隔离安装用 `cli.mjs`）配合 `--workspace` 执行 `init` 重试。
- **跨机恢复**：目标机停写 -> 恢复可信 `.lavatory/` 备份 -> 确认 `.gitignore` 忽略 `.lavatory/` -> 运行 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" doctor --json --workspace "/abs/path/to/your-project"` 逐项核对字段 -> 必要时运行 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" rebuild --json --workspace "/abs/path/to/your-project"` 重建投影。

## 5. 诊断、`rebuild` 恢复与脱敏反馈

`node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" doctor --json --workspace "/abs/path/to/your-project"`（项目内薄垫片 `node "/abs/path/to/your-project/.lavatory/tools/lav.mjs" doctor --json --workspace "/abs/path/to/your-project"` 亦可）只读返回固定字段，不含项目标识、路径、正文或环境变量。**`ok:true` 只表示诊断成功执行，必须逐项核对 `initialized`、`schema_version`、`project_engine_version`、`git_privacy`、`handoff` 与 `node_version`**：

```json
{
  "ok": true,
  "version": "0.4.2",
  "engine_version": "0.4.2",
  "project_engine_version": "0.4.2",
  "schema_version": 3,
  "node_version": "v24.15.0",
  "initialized": true,
  "git_privacy": "ignored",
  "handoff": "present"
}
```

- **已提交但交接刷新失败**：返回 `ok:true, committed:true, projection_warning:"HANDOFF_REFRESH_FAILED"`（文本提示**已提交，请勿重试**）。勿重跑写入，运行 `lavatory rebuild --json --workspace "/abs/path/to/your-project"`（隔离安装用 `node "/abs/path/to/lavatory-prefix/node_modules/agent-lavatory/src/cli/cli.mjs" rebuild --json ...`，或项目内薄垫片加同路径 `--workspace`）重建 `HANDOFF.md` 与 `.lavatory/views/`。
- **最少脱敏反馈**：仅提供已安装 `lavatory --version`（隔离安装用 `cli.mjs --version`）输出、Node 版本、OS、执行命令、错误码与 `doctor --json`；移除绝对路径、用户名、密钥与正文，**勿上传 `.lavatory/` 或 SQLite 数据库**。安全问题见 [安全文档](SECURITY.md)。
- **v0.2.x 旧集成**：会话采集与 `history_*` 已从 v0.3/v0.4 主线移除，保留在 Git 标签 `0.2.1`，不承诺旧格式无损迁移。
