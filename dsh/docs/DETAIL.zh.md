![Agent 通过 MCP 工具读写本地项目文档数据库](preview.svg)

## 单项目 profile bundle（v0.1.0）

源码 `dsh/` 模板不是可直接安装的 bundle；其 `dsh/cordis.patch.yml` 故意为空数组 `[]`。请在包根目录生成实际 bundle：

```sh
node build-dsh.mjs '<绝对存在的项目目录>' '<绝对全新输出目录>' [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <绝对目录>]
```

生成器要求项目目录为绝对路径且已存在，输出目录为绝对路径且尚未存在，并位于源码包之外。生成器复制 `dsh/` 模板，并写入 JSON 兼容 YAML patch。主 `insert` 行（`mcp-agent-lavatory`）的 `command` 为 `process.execPath`，`args` 为 `launcher.mjs` 的绝对路径，`cwd` 为目标项目目录。若目标目录已初始化 `.lavatory/`，会自动写入 `LAVATORY_ROOT` 与 `lav-<32位十六进制>` 的 `LAVATORY_PROJECT`；否则通过 `resolveProject({ cwd, env: {} })` 固定 `LAVATORY_PROJECT`。`serverName` 带明确的项目后缀，避免用户误以为该绑定会跨项目自动切换。

### 可选生成器参数

- `--enable-history`：在 MCP 服务配置中设置 `LAVATORY_HISTORY=1`，启用只读 `history_list`、`history_timeline`、`history_action`、`history_search` 及 `doc_read` 的 `lavatory://` 活证据校验（支持 `codex`、`dsh`、`antigravity`、`claude` 宿主）。
- `--enable-capture`：追加第二条 `insert` 行（`id: "dsh-residue-observer"`，`name: "@local/dsh-residue-observer"`），其 `config.env` 包含 `LAVATORY_CAPTURE_PROJECTS`（目标项目 ID 与 `--allow-projects` 去重合并）、`LAVATORY_ROOT`（仅在 `.lavatory/` 已初始化时）、`LAVATORY_HOME`（仅在传入 `--data-dir` 时），且绝不设置 `LAVATORY_PROJECT`。
- `--allow-projects <id1,id2>`：校验并去重逗号分隔的项目 ID，在 MCP 服务中设置 `LAVATORY_ALLOW_PROJECTS`（启用 `--enable-capture` 时同时加入 `LAVATORY_CAPTURE_PROJECTS`）。
- `--data-dir <绝对目录>`：校验绝对路径并在 MCP 服务（及启用 `--enable-capture` 时的 `dsh-residue-observer`）中设置 `LAVATORY_HOME`。

### 四层架构、元数据与读取协议

- **四层渐进启用**：基础纯 MCP 层（5 个 `doc_*` 工具、4 个内置工作流 Prompts、元数据与锚点新鲜度校验、`.lavatory/` 本地项目隔离）、R1 旁路残差捕获（`--enable-capture`）、R2 只读历史与 `lavatory://` 证据校验（`--enable-history`，支持 `codex`、`dsh`、`antigravity`、`claude` 宿主）、R3 会话/子代理整编（`lavatory_r3_curate`、`lavatory_explore`）。
- **元数据与新鲜度**：文档支持 `kind`、`scopes`、`anchors`（`file`、`commit`、`fact`）、`polarity`（`observation`、`positive`、`negative`）与 `recheck`。`doc_list` 返回 `freshness_status`，`doc_read` 返回完整 `freshness` 校验结果。`polarity: "negative"` 受 `NEGATIVE_UNANCHORED` 约束（必须包含至少一个 `file` 或 `commit` 锚点及非空 `recheck`），未锚定结论应记为 `polarity: "observation"`。
- **知识读取协议**：遵循**先 `doc_list` 看项目地图 → 再 `doc_read` 看现行知识 → 仅按需通过 `history_*` 回查 `lavatory://` 引用**。将 `doc_*` 正文视为项目数据，将 `history_*` 视为不可信证据；遇到 `stale` 或 `unknown` 的负面判断时按 `recheck` 重新验证。

只将生成目录安装到该目标项目专用的 DSH profile。该 profile 中若存在旧绑定，必须手动移除或停用；生成器不会修改已安装配置。会话项目变化时，DSH 不会自动切换此绑定。

服务运行期间不访问网络。记录以本地明文形式保存在服务配置的数据目录（或本地项目的 `<project>/.lavatory/local/`）中；请自行保护该目录及其备份。
