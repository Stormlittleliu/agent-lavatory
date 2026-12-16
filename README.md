# mcp-agent-lavatory

本地项目伴生文档 MCP 服务：按项目保存、更新、检索和归档 Markdown 文档。Node.js 24、ESM，使用 `@modelcontextprotocol/sdk@1.32.2` 与 `zod@4`。**本项目尚未发布**，请仅按本仓库本地使用。

> 定位：记录项目过程中的任务或会话文档，不替代正式交付文档。

当前工作树为 0.2.0（尚未发布）：在 0.1 的四个工具之上增加 `doc_patch` 局部精确替换、可选 `kind`/`scopes` 元数据、显式项目白名单与跨项目选择、`snapshot()`、CLI 导出，以及显式单项目 DSH bundle 生成器。

## 安装

在仓库根目录执行：

```bash
npm ci
```

首次安装**不需要任何 key 或 token**。运行期不调用模型，也不访问网络；`npm ci` 本身需要能访问 npm 包源。

## 配置

### 环境变量

- `LAVATORY_PROJECT`：稳定的项目名，匹配 `^[a-z0-9][a-z0-9._-]{0,79}$`。使用 `server.mjs` 直接启动时必填；使用 `launcher.mjs` 时可选，未设置或为空时由启动器按共享命名空间规则生成。已设置且非空时原样使用（显式覆盖）。改名等同于切换到另一个逻辑项目。
- `LAVATORY_HOME`（可选）：绝对路径的外置数据目录；未设置时默认使用 `os.homedir()/.mcp-agent-lavatory`。为兼容已有数据，如果新目录下没有 `docs.sqlite` 而旧目录 `os.homedir()/.project-docs-mcp/docs.sqlite` 存在，则沿用旧目录。启动器不设置也不修改该变量。
- `LAVATORY_ALLOW_PROJECTS`（可选）：逗号分隔的额外允许项目 ID 列表，均须匹配 `^[a-z0-9][a-z0-9._-]{0,79}$`。启动项目始终在允许列表首位；每个工具可用可选 `project` 参数显式选择允许列表内的项目，超出列表返回 `PROJECT_DENIED`。不存在全局项目切换。
- `LAVATORY_TRACE`（可选诊断，非稳定对外契约）：绝对 `.jsonl` 路径，且必须位于当前工作目录之外；非法值会被忽略并在 stderr 警告。启用后为每次工具调用追加最小调用记录，写入失败不影响 MCP 输出。

旧的 `PROJECT_DOCS_PROJECT`、`PROJECT_DOCS_HOME`、`PROJECT_DOCS_ALLOW_PROJECTS`、`PROJECT_DOCS_TRACE` 仍作为兼容别名接受，新的 `LAVATORY_*` 变量优先。测试还支持 `LAVATORY_TEST_ROOT`/`LAVATORY_TEST_BIN`（旧的 `PROJECT_DOCS_TEST_*` 同样兼容）。

数据在本地以**明文**保存，没有加密或访问密钥；请自行保护数据目录与备份。

### 便携启动器与共享命名空间

发布包的 `mcp-agent-lavatory` 命令默认指向 `launcher.mjs`。启动时它：

- 若 `LAVATORY_PROJECT` 已设置且非空，原样使用（显式覆盖优先；旧 `PROJECT_DOCS_PROJECT` 作为兼容别名）；
- 否则将 `process.cwd()` 经 `fs.realpathSync.native` 解析，向上查找最近的 `.git` 文件或目录作为项目根；没有 `.git` 时使用解析后的 cwd。Windows 上将项目根路径转为小写（其他平台保留大小写），计算其 UTF-8 文本的 SHA-256 并取前 32 位十六进制，得到 `codex-<32位十六进制>` 形式的项目名；
- 不设置也不修改 `LAVATORY_HOME`，未显式设置时由服务端使用默认数据目录 `os.homedir()/.mcp-agent-lavatory`（并按上述规则兼容旧数据目录）。

该命名空间规则与 Codex 侧启动器一致，即“共享命名空间”：Codex、DSH 以及其他以项目根为 cwd 启动服务的宿主，在使用默认数据目录时，会读写同一逻辑项目下的现有文档。项目根路径被移动或重命名会产生不同的命名空间；需要跨路径保持稳定，或宿主无法保证进程 cwd 为项目根时，请显式设置 `LAVATORY_PROJECT`。`codex-` 前缀是为兼容 Codex 共享命名空间而保留的协议标识，不属于旧产品命名。启动器不向 stdout/stderr 输出额外内容。

### CLI 与 DSH bundle

`cli.mjs` 提供与 MCP 服务相同的项目命名空间与数据目录（可用 `LAVATORY_PROJECT`、`LAVATORY_HOME` 覆盖）：

```bash
node cli.mjs list
node cli.mjs read <key>
node cli.mjs export <绝对且尚不存在的外置目录>
```

安装包同时提供 `lavatory` 命令。`list` 输出所有 active 文档的元数据 JSON（不含正文）；`read` 将当前正文原样写到 stdout；`export` 只导出 active 文档为 `doc-<uuid>.md`，并写入含项目、文件映射、元数据与正文 SHA-256 的 `manifest.json`，拒绝已存在目录及位于当前工作目录内（含软链接逃逸）的目标。

DSH 集成使用显式单项目生成器：`dsh/` 是模板，其中 `cordis.patch.yml` 故意为不可直接安装的 `[]`。在包根目录执行：

```bash
node build-dsh.mjs '<绝对且存在的项目目录>' '<绝对且全新的外置输出目录>'
```

生成目录内是可直接安装到该项目专用 DSH profile 的 bundle；它固定使用生成时的 Node 可执行文件、当前包的 `launcher.mjs`、目标项目 `cwd` 与 `LAVATORY_PROJECT`，不写死共享数据目录。不要把源 `dsh/` 目录直接安装到 profile。

### 自动残差主干（R1）

R1 自动持久化由独立于 `docs.sqlite` 的 `residue.sqlite` 提供，位置在当前数据目录（`LAVATORY_HOME`、兼容的 `PROJECT_DOCS_HOME`，或默认/回退目录）。它只做机械捕获：按项目隔离、以 `(host, session_id, seq)` 只追加保存事件信封、确定性遮蔽已知密钥模式、对超大 payload 截断并保留原大小/摘要，未知事件类型照常保留。它不调用模型、不联网、不摘要、不打重要性分、不做语义去重或合并，也不会改写 `docs.sqlite`。事件信封契约在 `residue-schema.mjs`，存储与只读查询在 `residue.mjs`。

查询/导出使用确定性 CLI：

```bash
lavatory-residue list [--project <id>] [--host <codex|dsh>]
lavatory-residue read <host> <session_id> [--from-seq N] [--limit N] [--project <id>]
lavatory-residue export <host> <session_id> <绝对且尚不存在的外置文件> [--project <id>]
```

- **Codex**：`codex-residue-hook.mjs` 是用户级 command hook 的静默入口，读取 hook 的 stdin JSON；高频事件使用异步 hook，`Stop`/`SubagentStop` 输出中性 `{}`，失败隔离且不改变宿主任务。`codex-hooks.example.json` 给出覆盖会话、用户输入、工具调用/结果、回合、压缩、子代理的示例配置；安装时把其中 `<NODE_EXE>` 与 `<REPO_ROOT>` 换成绝对路径，并保留现有 `notify` 不动。Codex 对新 hooks 需要用户在 hooks 审查界面信任，未信任前不会生效。
- **DSH**：`dsh-residue-observer/` 是一个只订阅 `session/event` 的旁路 observer 插件（不挂 `pre-step`/`turn-stopping` 等决策链，不改变会话）。v1 以仓库目录 link 方式安装到专用 profile，具体见 `dsh-residue-observer/README.md`；它不会由 `build-dsh.mjs` 自动安装。
- 这两条自动捕获接线都是显式可选安装；不安装时原有手动 `project_docs` 工具行为不变。

### MCP 宿主配置：使用便携启动器（推荐）

在宿主配置中使用 `launcher.mjs`，由宿主的工作目录决定项目。`command` 必须是 Node 24 的绝对路径；`args[0]` 请替换为本仓库实际 `launcher.mjs` 的绝对路径。宿主需以项目根（或项目内任意子目录）作为启动 MCP 服务的 cwd。`LAVATORY_PROJECT` 可省略，需要显式覆盖时再设置；`LAVATORY_HOME` 可选。

Windows 示例：

```json
{
  "mcpServers": {
    "mcp-agent-lavatory": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["E:\\CODE\\mcp-agent-lavatory\\launcher.mjs"],
      "env": {
        "LAVATORY_HOME": "E:\\lavatory-data"
      }
    }
  }
}
```

Linux 示例：

```json
{
  "mcpServers": {
    "mcp-agent-lavatory": {
      "command": "/usr/local/bin/node",
      "args": ["/opt/mcp-agent-lavatory/launcher.mjs"],
      "env": {
        "LAVATORY_HOME": "/var/lib/lavatory-data"
      }
    }
  }
}
```

`LAVATORY_HOME` 可省略以使用默认目录。若要显式覆盖项目名，在 `env` 中加入 `"LAVATORY_PROJECT": "demo-project"`；非空值会原样交给服务端。

宿主说明：

- **通用 MCP 宿主**：按上述示例配置 `command`、`args`，并保证启动 MCP 服务的进程 cwd 为项目根。
- **Codex**：沿用 Codex 侧现有的 `codex-launch.mjs`（或采用相同共享命名空间规则的配置）。它与 `launcher.mjs` 使用相同的命名空间算法和默认数据目录，指向同一项目根时会看到同一份文档。
- **DSH（DeepSeek Harness）**：若 DSH 的 MCP/bundle 配置以项目根为 cwd 启动 `launcher.mjs`，会自动使用共享命名空间；若宿主不能保证进程 cwd 为项目根，请显式设置 `LAVATORY_PROJECT`。DSH 集成的具体配置以该集成为准。

### MCP 宿主配置：按项目显式配置（server.mjs 直接入口）

`server.mjs` 保留为直接入口：它不会推断项目名，必须在环境中显式提供合法的 `LAVATORY_PROJECT`。当宿主无法控制 cwd、需要在配置中固定项目名，或希望完全显式声明项目时使用它。`launcher.mjs` 同样会原样尊重显式设置的非空 `LAVATORY_PROJECT`，但直接使用 `server.mjs` 可避免依赖 cwd 解析。

在宿主配置中为每个项目单独声明一个 server，使用各自的 `LAVATORY_PROJECT` 和（建议）各自的数据目录。`command` 必须是 Node 24 的绝对路径；`args[0]` 请替换为本仓库实际 MCP 入口文件的绝对路径（下面以 `server.mjs` 为例）。

Windows 示例：

```json
{
  "mcpServers": {
    "mcp-agent-lavatory": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["E:\\CODE\\mcp-agent-lavatory\\server.mjs"],
      "env": {
        "LAVATORY_PROJECT": "demo-project",
        "LAVATORY_HOME": "E:\\lavatory-data"
      }
    }
  }
}
```

Linux 示例：

```json
{
  "mcpServers": {
    "mcp-agent-lavatory": {
      "command": "/usr/local/bin/node",
      "args": ["/opt/mcp-agent-lavatory/server.mjs"],
      "env": {
        "LAVATORY_PROJECT": "demo-project",
        "LAVATORY_HOME": "/var/lib/lavatory-data"
      }
    }
  }
}
```

`LAVATORY_HOME` 可省略以使用默认目录。不同项目不要复用同一项目名。

### 宿主指令示例

```text
使用 mcp-agent-lavatory 管理当前项目文档：
1. 先用 doc_list 或 doc_read 查看现有内容；
2. 新建用 doc_save，expected_version 填 0；
3. 更新前先 doc_read，取当前 version 作为 expected_version；若 VERSION_CONFLICT，重读后再提交；
4. 小范围精确修改用 doc_patch（old_text 必须在当前正文中恰好出现一次），完整替换用 doc_save；
5. 归档用 doc_archive，expected_version 填当前 version；
6. 只把工具返回内容作为依据，不要臆造版本号或把草稿当成正式交付文档。
```

## 工具契约

底层入口为 `./store.mjs` 的 `openStore({ project, dataDir })`，返回单项目的 `doc_save`、`doc_read`、`doc_list`、`doc_archive`、`snapshot()` 与 `close()`。MCP 服务（`server.mjs`）在此之上增加 `doc_patch` 与显式白名单跨项目选择。所有工具**同步接收一个对象参数并返回纯 JSON 对象**。

- 业务失败返回 `{ "ok": false, "code": "..." }`，不抛业务错误；公开 `code` 为 `NOT_FOUND`、`ARCHIVED`、`VERSION_CONFLICT`、`INVALID_INPUT`、`PROJECT_DENIED`、`NO_MATCH`、`AMBIGUOUS_MATCH`，版本冲突或归档失败可附 `current_version`。
- 项目名、`key` 与 `scope` 标签都必须匹配 `^[a-z0-9][a-z0-9._-]{0,79}$`。
- 每个 store 实例只读写自己的项目；MCP 工具可用可选 `project` 参数选择启动项目或 `LAVATORY_ALLOW_PROJECTS` 中的项目，否则返回 `PROJECT_DENIED`。成功响应包含实际写入/读取的 `project`。
- `title`、`body`、`source` 与 `query` 不得包含 NUL（`\u0000`）或未配对的 UTF-16 代理项，违反时返回 `INVALID_INPUT`。

### doc_save

`doc_save({ key, title, body, source, expected_version, kind?, scopes?, project? })`：前五个参数必填。

- `title`：非空，最多 160 字符；`body`：非空 Markdown，最多 100000 字符；`source`：非空任务或会话标记，最多 200 字符；均不得包含 NUL 或未配对的 UTF-16 代理项。
- `expected_version` 为整数：`0` 仅用于新建；更新必须填当前版本号。
- `kind` 可选：`note`（默认）、`decision`、`contract`、`plan`、`handoff`、`investigation`、`report`。
- `scopes` 可选：最多 12 个不重复标签的数组，标签须匹配项目 ID 规则；新建默认 `[]`。更新时省略的元数据继承当前值；更改 `kind` 或 `scopes` 需要匹配的 `expected_version` 并产生新版本。
- 更新为完整替换。若 `title`、`body`、`kind` 与 `scopes` 均与当前版本相同且版本号正确，则直接返回当前记录，不增加版本，也不更新 `source` 或 `updated_at`（`source` 是调用来源标记，不参与无操作比较）。
- 已归档文档不可再写。
- 成功返回 `{ "ok": true, "project": ..., "doc": ... }`。

### doc_read

`doc_read({ key, version?, project? })`：默认读取当前生效版本；`version` 为正整数时读取指定历史版本（包含归档前版本）。成功返回 `{ "ok": true, "project": ..., "doc": ... }`。

`doc` 结构：

```json
{
  "id": "6f1c2a9e-4b7d-4f1a-9c2e-8a7b6c5d4e3f",
  "key": "release-checklist",
  "title": "发布检查清单",
  "body": "...",
  "source": "task-2026-05-01",
  "kind": "note",
  "scopes": [],
  "version": 1,
  "status": "active",
  "updated_at": "2026-05-01T08:00:00.000Z"
}
```

`id` 是服务端生成的稳定 UUID；`version` 从 1 开始；`status` 为 `active`、`superseded` 或 `archived`；`updated_at` 为 ISO 时间。

### doc_list

`doc_list({ query?, kind?, scope?, offset?, limit?, project? })`：仅返回所选项目的当前 `active` 文档，按 `key` 排序。`query` 非空时对 `key`、`title`、`body` 做**字面子串**匹配，不是语义搜索；`query` 不得包含 NUL 或未配对的 UTF-16 代理项，否则返回 `INVALID_INPUT`。`kind` 与 `scope` 分别为精确相等过滤。`offset` 默认 0，`limit` 默认 20、最大 100。

返回 `{ "ok": true, "project": ..., "projects": [...], "total": 1, "items": [...] }`，其中 `projects` 是当前允许访问的项目 ID 数组（启动项目在首位）。每个 item 是去掉 `body` 的 `doc`（含 `kind` 与 `scopes`），并增加 `summary`：正文压平为一行后的前 120 个字符。

### doc_patch

`doc_patch({ key, expected_version, source, old_text, new_text, project? })`：对指定当前版本做一次局部精确文本替换。

- 先检查 `expected_version`，再检查 `old_text`；`old_text` 必须非空，并在当前正文中按允许重叠的方式**恰好出现一次**。
- `new_text` 可以为空字符串（删除匹配文本）。未找到返回 `NO_MATCH`；出现多于一次返回 `AMBIGUOUS_MATCH`；版本不符返回 `VERSION_CONFLICT`；失败时不写入。
- 成功时通过完整的版本化保存产生新版本并继承当前 `kind`/`scopes`，返回 `{ "ok": true, "key": ..., "version": ..., "project": ... }`。

### doc_archive

`doc_archive({ key, expected_version, project? })`：`expected_version` 为正整数且与当前版本一致时，将文档归档且不增加版本，返回 `{ "ok": true, "project": ..., "doc": ... }`，其 `status` 为 `archived`。不匹配、文档不存在、已归档或参数非法时按上述 `code` 返回；版本不匹配时可附 `current_version`。

## 完整示例

以下省略 MCP 传输层，仅列出工具名和参数；返回值为结构示意。

### 1. 新建

```json
{
  "name": "doc_save",
  "arguments": {
    "key": "release-checklist",
    "title": "发布检查清单",
    "body": "# 发布检查清单\n\n- [ ] 测试通过\n- [ ] 交付文档完成",
    "source": "task-2026-05-01",
    "expected_version": 0
  }
}
```

返回（`version` 为 1，`status` 为 `active`）：

```json
{
  "ok": true,
  "project": "demo-project",
  "doc": {
    "id": "6f1c2a9e-4b7d-4f1a-9c2e-8a7b6c5d4e3f",
    "key": "release-checklist",
    "title": "发布检查清单",
    "body": "# 发布检查清单\n\n- [ ] 测试通过\n- [ ] 交付文档完成",
    "source": "task-2026-05-01",
    "kind": "note",
    "scopes": [],
    "version": 1,
    "status": "active",
    "updated_at": "2026-05-01T08:00:00.000Z"
  }
}
```

### 2. 更新

```json
{
  "name": "doc_save",
  "arguments": {
    "key": "release-checklist",
    "title": "发布检查清单（修订）",
    "body": "# 发布检查清单\n\n- [x] 测试通过\n- [ ] 交付文档完成",
    "source": "session-2026-05-02",
    "expected_version": 1
  }
}
```

返回的 `doc.version` 为 2、`status` 为 `active`；原版本 1 变为 `superseded`。若 `title`、`body`、`kind` 与 `scopes` 均未变且 `expected_version` 正确，则直接返回当前记录，不增版，也不改动 `source` 或 `updated_at`，即使传入的 `source` 不同。

### 3. 检索

```json
{
  "name": "doc_list",
  "arguments": { "query": "测试", "offset": 0, "limit": 20 }
}
```

“测试”命中正文，返回示意：

```json
{
  "ok": true,
  "project": "demo-project",
  "projects": ["demo-project"],
  "total": 1,
  "items": [
    {
      "id": "6f1c2a9e-4b7d-4f1a-9c2e-8a7b6c5d4e3f",
      "key": "release-checklist",
      "title": "发布检查清单（修订）",
      "source": "session-2026-05-02",
      "kind": "note",
      "scopes": [],
      "version": 2,
      "status": "active",
      "updated_at": "2026-05-02T09:00:00.000Z",
      "summary": "# 发布检查清单 - [x] 测试通过 - [ ] 交付文档完成"
    }
  ]
}
```

### 4. 读取当前与历史

```json
{ "name": "doc_read", "arguments": { "key": "release-checklist" } }
```

返回当前生效版本 2。读取历史版本：

```json
{ "name": "doc_read", "arguments": { "key": "release-checklist", "version": 1 } }
```

返回版本 1，其 `status` 为 `superseded`。历史版本在归档后仍可按版本号读取。

### 5. 归档

```json
{ "name": "doc_archive", "arguments": { "key": "release-checklist", "expected_version": 2 } }
```

返回 `ok: true`，`doc.version` 仍为 2、`status` 为 `archived`。之后：

- `doc_list` 不再返回该文档（只列 `active`）。
- `doc_save` 写入返回 `{ "ok": false, "code": "ARCHIVED" }`。
- `doc_read` 指定 `version: 2` 可读到归档版本，指定 `version: 1` 可读到归档前历史。

## 边界与限制

- **本地明文**：数据未加密，没有 key；拥有数据目录访问权限即可读取或改动，请依赖文件系统权限、备份与磁盘加密。
- **仅逻辑隔离**：项目间仅靠项目名（`LAVATORY_PROJECT` 与显式 `project` 选择）做逻辑隔离，不是加密或多租户安全边界；同一项目名加同一数据目录会看到同一份数据。跨项目访问只允许启动项目及 `LAVATORY_ALLOW_PROJECTS` 明确列出的项目。
- **默认不改仓库**：文档只写入数据目录，不自动修改、提交或生成仓库内文件；若设置 `LAVATORY_HOME`，建议指向仓库外的绝对路径。
- **不能强制拦截宿主**：工具是否被调用取决于宿主和模型；无法阻止绕过 MCP、直接改文件或忽略指令，也不提供强制审批、审计或合规保证。
- **无语义裁决**：检索只是字面子串匹配；无模型做语义搜索、去重、内容真假判断或冲突裁决，版本检查仅用于乐观并发控制。
- **文本字符限制**：`title`、`body`、`source` 与 `query` 中出现 NUL 或未配对的 UTF-16 代理项时会被拒绝并返回 `INVALID_INPUT`，以避免底层 SQLite 绑定截断或非法编码。
- **默认不自动读取会话**：文档 MCP 工具与 CLI 不会自行扫描聊天、IDE、任务记录或仓库内容；`source` 只是调用方传入的标记。可选的 R1 Codex hooks / DSH observer 仅在显式安装后把机械事件写入独立的 `residue.sqlite`，不生成文档结论。
- **不替代正式交付文档**：仅用于项目伴生记录；正式需求、设计、验收、发布和归档文档仍应走正式流程与指定系统。
- **未发布**：未发布到 npm 或其他包仓库，不提供已发布版本或升级承诺；请从本仓库本地 `npm ci` 使用。
