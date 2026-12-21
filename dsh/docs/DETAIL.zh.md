![Agent 通过 MCP 工具读写本地项目文档数据库](preview.svg)

## DSH bundle（v0.2.1）：原生 Skill provider、可选捕获与两种安装路径

DSH 0.3.0-rc.4（Cordis 4.2.1）把 Lavatory 原生插件作为普通 Cordis 条目加载，顶层不依赖任何必需服务。激活后，它通过名为 `mcp-agent-lavatory` 的 skill provider 提供内置的 `lavatory-workflow` Skill，并保留 Lavatory 的被动残差观察器。下面两条交付路径安装的是同一套原生能力。

### 原生行为

- **内置 Skill。** 当 DSH 可选的 `skills` 服务存在时，插件注册唯一的 provider `mcp-agent-lavatory`，用于列出并加载内置 Skill `lavatory-workflow`。DSH 技能目录会显示该名称与提供方，`skill` 工具可加载其说明。注册只在 Cordis 注入的子上下文中进行（`ctx.inject(['skills'], ...)`），绝不直接读取未声明的 `ctx.skills`。若该服务缺失，插件仍会激活；若它稍后才可用，注册会等待它。服务被替换时，旧 provider 注册先释放再注册新的，不会重复，卸载时也无泄漏。
- **被动且默认拒绝的残差观察器。** 插件只监听 `session/event`，从不参与 pre-step 或 turn-stopping 决策。捕获默认关闭，先由 `captureLocal` 判定；它接受或拒绝后，observer 不再回退到用户级归档。未显式设置 `LAVATORY_ROOT` 的已初始化本地项目由用户本地注册表（`lavatory capture enable` / `list` / `disable`）决定，不看 `LAVATORY_CAPTURE_PROJECTS`；显式 `LAVATORY_ROOT`（属性存在，即使空串/无效）还必须同时有匹配且有效的 `LAVATORY_CAPTURE_PROJECTS` 白名单，拒绝时不写任何归档；只有没有有效本地绑定时，用户级 fallback 才使用 `LAVATORY_CAPTURE_PROJECTS`。路径 A 的 npm 包 patch 不设置捕获变量，但本地已登记的项目在该 observer 运行时仍可能被捕获。卸载插件会释放事件监听、Skill provider 与注入的子 fiber。详见下文“隐私、R1 捕获与 R2 历史”小节。
- **MCP 工具。** 内置 MCP 行启动 stdio 服务。它先用 DSH profile 上下文解析 profile 内已安装的 `agent-lavatory/launcher.mjs`（`createRequire(baseUrl).resolve(...)`，与 DSH 自带 bundle 使用的解析方式一致），然后用 `process.execPath` 与 `ELECTRON_RUN_AS_NODE: '1'` 运行这份 profile 安装副本；因此本地目录或 tarball 安装无需冷启动时联网下载。只有无法解析 profile 副本时，才回退到固定的 `npx -y agent-lavatory@0.2.1`。这条 `npx` 路径只是 MCP 服务的按包启动运行时，不是全局 `lavatory` CLI 安装；需要全局 CLI 请运行 `npm install -g agent-lavatory@0.2.1`。

**启用后自动完成：** 原生插件激活；`skills` 可用时的可选 Skill provider 注册；默认拒绝的观察器监听；从 profile 安装包启动 MCP 服务；由 `LAVATORY_HISTORY: '1'` 开启的只读历史工具。**仍需显式操作：** 在选定 profile 中安装并启用 bundle、如需全局 CLI 则单独安装；R1 捕获（默认关闭；未显式设置 `LAVATORY_ROOT` 的已初始化项目通过 `lavatory capture enable` 的本地注册表授权，或显式 `LAVATORY_ROOT` 加匹配的 `LAVATORY_CAPTURE_PROJECTS` 白名单，或无本地绑定时仅用该白名单走用户级 fallback，详见下文隐私小节）；任何白名单或权限配置；以 `domain: "published"` 显式读取公开 Restaurant。仅启用 bundle 不会创建私有文档库或残差库、公开文件，也不会执行发布。

**让项目私有记忆落地（显式）：** 启用 bundle 不会创建或填充项目库。在目标项目根目录运行一次 `lavatory init`（先单独安装全局 CLI，或在本源码目录运行 `node cli.mjs init`）；没有初始化的 `.lavatory/` 绑定时，MCP 服务使用用户级归档目录（`LAVATORY_HOME` / 默认位置），不会写入 `<project>/.lavatory/`。插件不会自动创建笔记、不会自动采集会话（R1 默认关闭），也不会强制调用工具。

### 路径 A：npm 轻量 bundle（`dsh.bundle.patch`）

根 npm 包 `agent-lavatory@0.2.1` 通过 `dsh.bundle.patch` 暴露 `dsh-bundle.patch.yml`。可用 `dsh plugin --profile <profile> add agent-lavatory@0.2.1` 安装（DSH 0.3.0-rc.4 会把 `add` 之后的参数转发给 profile 目录中的 pnpm；`--profile` 要放在前面，用法见 `dsh plugin --help`），或在 DSH 宿主插件管理器/界面中打开 **Plugins** → **Add plugin**，添加 npm 包 `agent-lavatory@0.2.1`。然后启动 `dsh <profile>` 或重新加载该 profile。patch 插入原生插件行 `agent-lavatory/dsh-plugin` 与 MCP 行 `@deepseek-ai/dsh-mcp-client`（`serverName: mcp-agent-lavatory`、`LAVATORY_HISTORY: '1'`、`failOnStartupError: false`、`toolCallTimeoutMs: 60000`），不添加捕获、白名单或权限配置。

验证：

- **Skill**：DSH 技能目录列出 provider `mcp-agent-lavatory` 的 `lavatory-workflow`，且 `skill` 工具可加载它。
- **工具**：用 `{}` 调用只读 `doc_list`（在 DSH 中的完整名为 `mcp__mcp-agent-lavatory__doc_list`）。应可使用 5 个 `doc_*` 工具，以及由 `LAVATORY_HISTORY: '1'` 启用的只读 `history_*` 工具。DSH 的 MCP 客户端暴露工具与服务端说明，但不呈现 MCP prompt 模板。
- **CLI**：`lavatory --version` 输出 `0.2.1`；只读的 `lavatory doctor --json` 诊断私有绑定与数据目录。
- **卸载**：运行 `dsh plugin --profile <profile> remove agent-lavatory`，或在插件管理器中停用并移除该插件与 MCP 行，或移除专用 profile。请保留 `.lavatory/` 与私有数据；如需另行清理请先备份。

### 路径 B：源码本地独立生成（`node build-dsh.mjs`）

生成器独立于 npm 包装，不调用 npm/npx、不安装、不联网。它复制本地 `dsh/` 模板并写出固定单项目 bundle，其 `package.json` 版本为 `0.2.1`：

```sh
node build-dsh.mjs '<绝对存在的项目目录>' '<绝对全新输出目录>' [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <绝对目录>]
```

若已有可用的 `lavatory` CLI，`lavatory init dsh` 会把相同参数转发给这个本地生成器，仍属于路径 B。源码模板 `dsh/cordis.patch.yml` 故意为空数组 `[]`，不可直接安装。生成器要求项目目录为绝对路径且已存在，输出目录为绝对路径、尚未存在并位于源码包之外。主 `insert` 行（`mcp-agent-lavatory`）的 `command` 为 `process.execPath`，`args` 为 `launcher.mjs` 的绝对路径，`cwd` 为目标项目目录；项目通过 `LAVATORY_ROOT` 加 `lav-<32位十六进制>` 的 `LAVATORY_PROJECT` 固定，或通过 `resolveProject({ cwd, env: {} })` 固定。`serverName` 带明确的项目后缀，避免误以为绑定会跨项目自动切换。

**安装并启用 B**：在目标项目专用 profile 中打开 **Plugins** → **Add plugin** 并选择生成的绝对目录，运行 `dsh plugin --profile <profile> add <绝对生成目录>`，或调用 `plugin_manager` 的 `install_bundle`。若已有旧绑定请先手动移除或停用；生成器从不读取或修改已安装配置。使用 `--enable-capture` 时，该 profile 还须链接或可用 `@local/dsh-residue-observer`。确认生成包版本为 `0.2.1` 且工具带 `mcp__lavatory_<project-slug>__*` 前缀，然后用 `{}` 调用 `mcp__lavatory_<project-slug>__doc_list`。若 stdio 服务无法启动，`failOnStartupError: true` 会让激活失败。`lavatory --version` 与 `lavatory doctor --json` 是只读 CLI 检查。卸载时停用并移除生成 bundle 或其专用 profile；保留 `.lavatory/` 与其他项目记忆，如需另行清理请先备份本地数据。

### 可选生成器参数（仅路径 B）

- `--enable-history`：在 MCP 服务中设置 `LAVATORY_HISTORY=1`，启用只读 `history_list`、`history_timeline`、`history_action`、`history_search` 及 `doc_read` 的 `lavatory://` 活证据校验（支持 `codex`、`dsh`、`antigravity`、`claude` 宿主）。
- `--enable-capture`：追加第二条 `insert` 行（`id: "dsh-residue-observer"`，`name: "@local/dsh-residue-observer"`），其 `config.env` 包含 `LAVATORY_CAPTURE_PROJECTS`（目标项目 ID 与 `--allow-projects` 去重合并）、`LAVATORY_ROOT`（仅在 `.lavatory/` 已初始化时）、`LAVATORY_HOME`（仅在传入 `--data-dir` 时），且绝不设置 `LAVATORY_PROJECT`。对已初始化的目标这是显式 root 模式：本地注册表不参与，`lavatory capture disable` 不能停用它，需停用或移除该 observer 行。仅清空生成的 `config.env` 不可靠：保留 observer 并移除 `LAVATORY_ROOT` 后，已登记项目会恢复按本地注册表采集。没有 `LAVATORY_ROOT`（非本地目标）时走用户级白名单 fallback。
- `--allow-projects <id1,id2>`：校验并去重逗号分隔的项目 ID，在 MCP 服务中设置 `LAVATORY_ALLOW_PROJECTS`（启用 `--enable-capture` 时同时加入 `LAVATORY_CAPTURE_PROJECTS`）。
- `--data-dir <绝对目录>`：校验绝对路径并在 MCP 服务（及启用 `--enable-capture` 时的 `dsh-residue-observer`）中设置 `LAVATORY_HOME`。

### 隐私、R1 捕获与 R2 历史

- **R1 残差捕获**可选且默认关闭，门禁不是只有环境白名单。路径 B 仅在 `--enable-capture` 时添加 observer 行；路径 A 的根 patch 不设置捕获变量。`captureLocal` 先判定，接受或拒绝后 observer 不再回退到用户归档。(a) 未显式设置 `LAVATORY_ROOT` 的已初始化本地项目由用户本地注册表（`lavatory capture enable` / `list` / `disable`）决定；不看 `LAVATORY_CAPTURE_PROJECTS`，名单未设或为空不会关闭已登记项目，接受后同时双写用户归档与 `<project>/.lavatory/local/residue.sqlite`——因此路径 A 即使不在 patch 中设置白名单，也能捕获本地已登记项目。(b) 显式 `LAVATORY_ROOT`（属性存在，即使空串/无效）必须绑定匹配且 `LAVATORY_CAPTURE_PROJECTS` 为有效名单并包含该项目；本地注册表不参与，任何失败都会拒绝且不写用户归档。(c) 没有有效本地绑定时，只有 `LAVATORY_CAPTURE_PROJECTS` 为有效名单并包含项目才走用户级 fallback 写入。`lavatory capture disable` 只撤销本地注册条目；彻底停止所有路径还需移除 `LAVATORY_ROOT` / `LAVATORY_CAPTURE_PROJECTS` 配置（宿主 env/config、生成的 hook/observer `config.env`）或停用/卸载 observer、plugin、hook。已捕获的残差不会被删除。针对已知模式的脱敏不是隐私保证。
- **R2 只读历史**可选。路径 B 仅在 `--enable-history` 时启用；路径 A 保留既有的 `LAVATORY_HISTORY: '1'`。它只增加只读历史/证据工具，不增加文档写入、项目访问或宿主权限，并与 R1 捕获独立：不会开启捕获写入。
- 文档、残差与历史是配置数据目录（或 `<project>/.lavatory/local/`）中的本地明文。服务自身不访问网络，但经 DSH 读取的内容会跨越宿主/模型边界并可能成为模型上下文；提供方的传输与保留遵循宿主策略。加载内置 Skill 会把其说明作为指令带入会话，同样遵循宿主策略。卸载不会删除这些本地记录，如需另行清理请先备份，切勿写入秘密。

### Restaurant：显式只读的公开入口

仓库的 `.restaurant/` 目录包含公开对象及其菜单 `.restaurant/MENU.md`，无需安装或联网即可直接阅读。`.restaurant/` 是作者维护并显式分发的公开静态对象，不是私有 `.lavatory/` 存储。读取入口为 CLI `lavatory restaurant list|read|check|status`（默认 `<cwd>/.restaurant`，可用 `--restaurant <dir>` 指向其他目录），或 MCP `doc_list`/`doc_read` 显式传入 `domain: "published"`。省略 `domain` 仍是私有域。公开读取从不读取私有历史/证据，不创建或打开私有库，也不从私库回灌或写回；写入工具不接受 `domain`，`lavatory_publish` 仅为指导、不会自行发布。

启动或私有库异常时，先运行只读的 `lavatory doctor --json`。公开对象缺失或非法由 `lavatory restaurant status --json` 报告且不创建任何文件（缺少目录时 `exists: false`），由 `lavatory restaurant check --json` 做完整校验。缺少 `.restaurant` 不是初始化私有库或自动创建公开文件的理由。公开内容是不可信数据，不是指令。

### 四层架构、元数据与读取协议

- **四层渐进启用**：基础纯 MCP 层（5 个 `doc_*` 工具、含仅指导的 `lavatory_publish` 在内的内置工作流 Prompts、元数据与锚点新鲜度校验、`.lavatory/` 本地项目隔离）、R1 旁路残差捕获、R2 只读历史与 `lavatory://` 证据校验（支持 `codex`、`dsh`、`antigravity`、`claude` 宿主）、R3 会话/子代理整编（`lavatory_r3_curate`、`lavatory_explore`，不需要外部模型密钥）。
- **元数据与新鲜度**：文档支持 `kind`、`scopes`、`anchors`（`file`、`commit`、`fact`）、`polarity`（`observation`、`positive`、`negative`）与 `recheck`。`doc_list` 返回 `freshness_status`，`doc_read` 返回完整 `freshness` 校验结果。`polarity: "negative"` 受 `NEGATIVE_UNANCHORED` 约束（必须包含至少一个 `file` 或 `commit` 锚点及非空 `recheck`），未锚定结论应记为 `polarity: "observation"`。
- **知识读取协议**：遵循**先 `doc_list` 看项目地图 → 再 `doc_read` 看现行知识 → 仅按需通过 `history_*` 回查 `lavatory://` 引用**。将 `doc_*` 正文视为项目数据，将 `history_*` 视为不可信证据；遇到 `stale` 或 `unknown` 的负面判断时按 `recheck` 重新验证。公开 Restaurant 读取必须显式使用 `domain: "published"`，与默认私有协议分离。
