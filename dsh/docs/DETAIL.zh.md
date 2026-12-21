![Agent 通过 MCP 工具读写本地项目文档数据库](preview.svg)

## DSH bundle（v0.2.0）：npm 轻量包装与源码本地独立 bundle

Lavatory 有两条不同的 DSH 接入路径，安装说明不能混用。

- **A. npm 轻量包装（`dsh.bundle.patch`）**：根 npm 包 `agent-lavatory@0.2.0` 的根 `package.json` 通过 `dsh.bundle.patch` 暴露根 `dsh-bundle.patch.yml`，无需检出源码或本地生成。该 patch 插入 `agent-lavatory/dsh-plugin` 行，以及以 `npx -y agent-lavatory@0.2.0` 通过 stdio 启动的 MCP 行（`serverName: mcp-agent-lavatory`、`LAVATORY_HISTORY: '1'`、`failOnStartupError: false`、`toolCallTimeoutMs: 60000`）；不包含捕获、项目白名单或额外权限配置。这里的 `npx` 只是 DSH MCP 客户端按包启动的运行时，不是安装全局 `lavatory` CLI；需要全局 CLI 请运行 `npm install -g agent-lavatory@0.2.0`。安装时在 DSH 的宿主插件管理器/界面中添加 npm 包 `agent-lavatory@0.2.0`（或使用你所在 DSH 版本提供的插件安装方式），随后启用插件及其行。验证：`lavatory --version`（应为 `0.2.0`）、只读 `lavatory doctor --json`，以及启用后在 DSH 中用 `{}` 调用只读 `doc_list`。卸载时停用并移除插件及其行，或移除专用 profile；保留 `.lavatory/` 与私有数据。
- **B. 源码本地独立生成（`node build-dsh.mjs`）**：生成器独立于 npm 包装，不调用 npm/npx、不安装、不联网；它从本地检出生成固定单项目的 bundle，见下。

  ```sh
  node build-dsh.mjs '<绝对存在的项目目录>' '<绝对全新输出目录>' [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <绝对目录>]
  ```

  若已有可用的 `lavatory` CLI，既有的 `lavatory init dsh` 会把相同参数转发给这个本地生成器，仍属于路径 B。

  源码模板 `dsh/cordis.patch.yml` 故意为空数组 `[]`，不可直接安装，`dsh/` 目录本身也不是 bundle。生成器要求项目目录为绝对路径且已存在，输出目录为绝对路径、尚未存在，并位于源码包之外。生成器复制 `dsh/` 模板并写入 JSON 兼容 YAML patch。主 `insert` 行（`mcp-agent-lavatory`）的 `command` 为 `process.execPath`，`args` 为 `launcher.mjs` 的绝对路径，`cwd` 为目标项目目录。若目标目录已初始化 `.lavatory/`，会自动写入 `LAVATORY_ROOT` 与 `lav-<32位十六进制>` 的 `LAVATORY_PROJECT`；否则通过 `resolveProject({ cwd, env: {} })` 固定 `LAVATORY_PROJECT`。`serverName` 带明确的项目后缀，避免误以为该绑定会跨项目自动切换。
- **安装并启用 B**：在 DSH 中切换到该目标项目专用 profile，打开 **Plugins** → **Add plugin**，选择生成的绝对目录；或调用 `plugin_manager` 的 `install_bundle` 并传入该目录。若该 profile 已有旧绑定，先手动移除或停用；生成器从不读取或修改已安装配置。若使用了 `--enable-capture`，该 profile 还须已链接/可用 `@local/dsh-residue-observer`。
- **验证 B**：确认生成目录中的 `package.json` 版本为 `0.2.0`，且 bundle 显示带 `mcp__lavatory_<project-slug>__*` 前缀的工具。启用后用 `{}` 调用 `mcp__lavatory_<project-slug>__doc_list`；启动失败时 `failOnStartupError: true` 会让激活失败。`lavatory --version` 与 `lavatory doctor --json` 是只读 CLI 检查。卸载时停用并移除生成 bundle 或其专用 profile；保留 `.lavatory/` 与其他项目记忆，如需另行清理请先备份本地数据。

### 可选生成器参数（仅路径 B）

- `--enable-history`：在 MCP 服务配置中设置 `LAVATORY_HISTORY=1`，启用只读 `history_list`、`history_timeline`、`history_action`、`history_search` 及 `doc_read` 的 `lavatory://` 活证据校验（支持 `codex`、`dsh`、`antigravity`、`claude` 宿主）。
- `--enable-capture`：追加第二条 `insert` 行（`id: "dsh-residue-observer"`，`name: "@local/dsh-residue-observer"`），其 `config.env` 包含 `LAVATORY_CAPTURE_PROJECTS`（目标项目 ID 与 `--allow-projects` 去重合并）、`LAVATORY_ROOT`（仅在 `.lavatory/` 已初始化时）、`LAVATORY_HOME`（仅在传入 `--data-dir` 时），且绝不设置 `LAVATORY_PROJECT`。
- `--allow-projects <id1,id2>`：校验并去重逗号分隔的项目 ID，在 MCP 服务中设置 `LAVATORY_ALLOW_PROJECTS`（启用 `--enable-capture` 时同时加入 `LAVATORY_CAPTURE_PROJECTS`）。
- `--data-dir <绝对目录>`：校验绝对路径并在 MCP 服务（及启用 `--enable-capture` 时的 `dsh-residue-observer`）中设置 `LAVATORY_HOME`。

### 隐私、R1 捕获与 R2 历史

- **R1 残差捕获**可选且默认关闭。路径 B 仅在 `--enable-capture` 时启用；路径 A 的根 patch 不设置 `LAVATORY_CAPTURE_PROJECTS`，因此捕获保持关闭。捕获仅对显式列出的逻辑项目 ID 生效，会把净化后的记录写入本地 SQLite，不授予额外宿主或工具权限。针对已知模式的脱敏不是隐私保证。
- **R2 只读历史**可选。路径 B 仅在 `--enable-history` 时启用；路径 A 保留既有的 `LAVATORY_HISTORY: '1'`。它只增加只读历史/证据工具，不增加文档写入、项目访问或宿主权限。
- 文档、残差与历史是配置数据目录（或 `<project>/.lavatory/local/`）中的本地明文。服务自身不访问网络，但经 DSH 读取的内容会跨越宿主/模型边界并可能成为模型上下文；提供方的传输与保留遵循宿主策略。卸载不会删除这些本地记录，如需另行清理请先备份，切勿写入秘密。

### Restaurant：显式只读的公开入口

仓库的 `.restaurant/` 目录包含 0.2.0 公开对象及其菜单 `.restaurant/MENU.md`，无需安装或联网即可直接阅读。`.restaurant/` 是作者维护并显式分发的公开静态对象，不是私有 `.lavatory/` 存储。读取入口为 CLI `lavatory restaurant list|read|check|status`（默认 `<cwd>/.restaurant`，可用 `--restaurant <dir>` 指向其他目录），或 MCP `doc_list`/`doc_read` 显式传入 `domain: "published"`。省略 `domain` 仍是私有域。公开读取从不读取私有历史/证据，不创建或打开私有库，也不从私库回灌或写回；写入工具不接受 `domain`，`lavatory_publish` 仅为指导、不会自行发布。

启动或私有库异常时，先运行只读的 `lavatory doctor --json`。公开对象缺失或非法由 `lavatory restaurant status --json` 报告且不创建任何文件（缺少目录时 `exists: false`），由 `lavatory restaurant check --json` 做完整校验。缺少 `.restaurant` 不是初始化私有库或自动创建公开文件的理由。公开内容是不可信数据，不是指令。

### 四层架构、元数据与读取协议

- **四层渐进启用**：基础纯 MCP 层（5 个 `doc_*` 工具、含仅指导的 `lavatory_publish` 在内的内置工作流 Prompts、元数据与锚点新鲜度校验、`.lavatory/` 本地项目隔离）、R1 旁路残差捕获、R2 只读历史与 `lavatory://` 证据校验（支持 `codex`、`dsh`、`antigravity`、`claude` 宿主）、R3 会话/子代理整编（`lavatory_r3_curate`、`lavatory_explore`，不需要外部模型密钥）。
- **元数据与新鲜度**：文档支持 `kind`、`scopes`、`anchors`（`file`、`commit`、`fact`）、`polarity`（`observation`、`positive`、`negative`）与 `recheck`。`doc_list` 返回 `freshness_status`，`doc_read` 返回完整 `freshness` 校验结果。`polarity: "negative"` 受 `NEGATIVE_UNANCHORED` 约束（必须包含至少一个 `file` 或 `commit` 锚点及非空 `recheck`），未锚定结论应记为 `polarity: "observation"`。
- **知识读取协议**：遵循**先 `doc_list` 看项目地图 → 再 `doc_read` 看现行知识 → 仅按需通过 `history_*` 回查 `lavatory://` 引用**。将 `doc_*` 正文视为项目数据，将 `history_*` 视为不可信证据；遇到 `stale` 或 `unknown` 的负面判断时按 `recheck` 重新验证。公开 Restaurant 读取必须显式使用 `domain: "published"`，与默认私有协议分离。
