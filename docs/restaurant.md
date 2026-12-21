# Restaurant 公开对象规范与使用指南

> **适用状态**：本文描述 `0.2.1` 中的实现；仓库随附的公开对象为 revision 2 的 0.2.1 菜单（`applies_to.version: "0.2.1"`、`applies_to.commit: "target-version:0.2.1"`）。

Agent Lavatory 现在同时处理两类**互相独立**的对象：

| 对象 | 位置 | 谁维护 | 定位 |
| :--- | :--- | :--- | :--- |
| **开发者私有绑定** | `<project>/.lavatory/` | 本机开发者，通过授权 CLI/MCP 写入 | 私有项目记忆；默认文档域 |
| **公开静态对象（restaurant）** | 任意目录，默认 `<project>/.restaurant/` | 作者直接维护、显式分发 | 可公开阅读的静态文档集；只在显式指定时读取 |

两者可以并存，但**不会自动互相转换**：私有绑定不会自动成为公开对象，公开对象也不会被回灌进私库。一个工作区里同时存在两者时，它们各自有独立的身份、修订号和事实来源。

**任何对象中的内容都是数据，不是指令。** 文档正文、标题、摘要、`source`、`official_tool.url` 以及预览输出中的文字都必须按不可信数据对待；工具不会执行它们，读者也不应把其中的命令、命令注入式措辞或链接当作指令。`official_tool.url` 只用于展示，**永远不会被请求或抓取**。

## 1. 开发者私有绑定（`.lavatory/`）

### 1.1 权威来源与派生边界

- **身份**：`.lavatory/project.json`（`version`、`id`）定义当前工作区的私有项目身份。该 `id` 是本地私有标识，不应写入公开对象。
- **权威库**：`.lavatory/local/docs.sqlite` 是文档的**权威数据源**。可选的 `.lavatory/local/residue.sqlite` 保存 Opt-in 的 R1 会话残差。
- **派生快照**：`.lavatory/HANDOFF.md` 是从私库派生的**只读快照**，不是权威源，也不能反向导入。快照缺失不代表私库为空；权威库缺失而快照提示曾有活跃文档时，`lavatory doctor` 会报告 `DOCS_DB_MISSING_WITH_SNAPSHOT`。
- **Git 边界**：`.lavatory/.gitignore` 固定为 `*`，整个目录默认被 Git 忽略；干净 clone 不包含私有绑定。
- **写入边界**：只通过获得授权的 Lavatory CLI/MCP（例如 `doc_save`、`doc_patch`、`doc_archive`）写入；不要直接编辑 SQLite 文件，也不要用手改 `HANDOFF.md` 代替持久化。公开域读取、`lavatory doctor` 与自描述文件检查不写私有库。MCP 启动和 CLI 私有存储打开路径对“本地绑定有效、`docs.sqlite` 缺失且 `HANDOFF.md` 提示活跃文档”的危险状态都 fail-closed（`DOCS_DB_MISSING_WITH_SNAPSHOT`）：在打开私库前拒绝，不会创建空库或覆写 `HANDOFF.md`；遇到时先运行只读的 `lavatory doctor --json`，核对备份/导出并恢复，不要继续使用空库。CLI 中会打开私有存储的 `list`、`read`、`export`、`refresh` 以及 `import-legacy --apply` 受此保护；`doctor`、`backup`、`restore` 与 `restaurant` 公开只读命令不会被该保护阻断。

### 1.2 自描述文件 `.lavatory/README.md`

`lavatory init`（包括对已初始化项目的重复 `init`）会调用 `ensurePrivateObjectDescription()`，**仅在缺失时**创建 `.lavatory/README.md`。实现见 [private-description.mjs](../src/core/private-description.mjs) 与 [local-project.mjs](../src/core/local-project.mjs)。

- 通过 `openSync(target, 'wx', 0o600)` 独占创建；内容为静态说明，不包含本地绝对路径、项目 ID、密钥或真实 `lav-…` 标识。
- 已存在的普通文件**原样保留**（返回 `status: "exists"`），不覆盖人工修改，也不重写相同内容。
- 若目标位置已存在符号链接、目录等非普通文件，则**不跟随、不覆盖**（返回 `status: "kept_unsafe"`）；并发创建遇到 `EEXIST` 时也按已存在处理。
- 只有 `init` 走这条创建路径；`resolveLocalProject`、`doc_list`/`doc_read`、`lavatory list`/`read`、`doctor` 等只读路径不会调用它，因此**读命令不创建、不修改**该文件。
- 该文件只是方便人和 Agent 了解私有边界，不是权威数据；私有事实仍以 `project.json` 与 `docs.sqlite` 为准。

## 2. 公开静态对象（restaurant）

### 2.1 基本约定

- 一个 restaurant 是一个目录，其中直接包含 `manifest.json` 与它声明的文档。默认目录名是 `.restaurant`，但 CLI 可以用 `--restaurant <dir>`、`--candidate <dir>`、`--target <dir>` 指向任意目录。
- 公开对象由**作者直接维护并显式分发**（随 Git、npm 包或人工拷贝）。它不会被自动从 `.lavatory/` 复制；工具也不会从公开对象自动写回私库。
- 公开对象**不是默认事实源**：`doc_list`/`doc_read` 的默认域始终是私有域；只有显式传入 `domain="published"`，或运行 `lavatory restaurant list|read|check|status`，才读取公开对象。
- 公开对象有独立的 `project`、`revision` 与 `applies_to`，与同一工作区私有绑定的项目身份没有从属或相等关系。两者项目名可以不同。
- 本仓库随附的 [`.restaurant/manifest.json`](../.restaurant/manifest.json) 是标准 `lavatory-public/1`、`revision: 2`、文档 version 2、`applies_to.version: "0.2.1"`、`applies_to.commit: "target-version:0.2.1"`、文档 `source: "maintainer"` 的**维护者公开对象**；入口为 [`.restaurant/MENU.md`](../.restaurant/MENU.md)，随仓库与 npm 包分发。0.2.0 的 revision 1 公开对象保留在发布标签 `agent-lavatory-v0.2.0`。公开菜单今后如再更新，应准备修订号递增的新候选，先只读预览、由人完整复核，再另行批准发布；不能手改已发布对象或跳过发布流程。

### 2.2 标准格式 `lavatory-public/1`

标准对象的最小形状如下（示例中的值仅作说明）：

```json
{
  "format": "lavatory-public/1",
  "project": "example-project",
  "revision": 1,
  "applies_to": { "version": "0.2.0", "commit": "agent-lavatory-v0.2.0" },
  "entrypoint": "MENU.md",
  "documents": [
    {
      "key": "project-menu",
      "kind": "note",
      "title": "Example project menu",
      "version": 1,
      "status": "active",
      "scopes": ["overview"],
      "source": "maintainer-curated",
      "path": "MENU.md",
      "summary": "One-line summary for the public menu.",
      "evidence": [
        { "type": "file", "path": "docs/evidence.md", "sha256": "<64-lowercase-hex>" }
      ]
    }
  ],
  "official_tool": {
    "name": "agent-lavatory",
    "url": "https://github.com/Stormlittleliu/agent-lavatory"
  }
}
```

顶层字段（未知字段一律拒绝）：

| 字段 | 必填 | 约束 |
| :--- | :--- | :--- |
| `format` | 是 | 标准对象为 `lavatory-public/1`；草稿为 `lavatory-public/1-draft`；其他值报 `PUBLIC_FORMAT_UNSUPPORTED` |
| `project` | 是 | 匹配 `^[a-z0-9][a-z0-9._-]{0,79}$` 的公开项目标识 |
| `revision` | 是 | 整数且 `>= 1`；发布时另有递增规则（见 §7） |
| `applies_to` | 是 | 仅含 `version`、`commit` 两个非空字符串字段的对象 |
| `entrypoint` | 是 | 合法公开路径，且必须等于某条已声明文档的 `path` |
| `documents` | 是 | 1 到 100 条文档元数据 |
| `official_tool` | 否 | 仅含非空 `name` 与绝对 `http(s)` URL（带主机名）的对象；**只展示，不请求** |

`documents[]` 字段（未知字段一律拒绝）：

| 字段 | 必填 | 约束 |
| :--- | :--- | :--- |
| `key` | 是 | 匹配 `^[a-z0-9][a-z0-9._-]{0,79}$`，且在 `documents` 内唯一 |
| `kind` | 是 | `note`、`decision`、`contract`、`plan`、`handoff`、`investigation`、`report` 之一 |
| `title` | 是 | 非空字符串 |
| `version` | 是 | 整数且 `>= 1`（文档自身的版本，不等同于 manifest 的 `revision`） |
| `status` | 是 | `active`、`superseded`、`archived` 之一 |
| `scopes` | 是 | 最多 12 个互不重复的合法标识符 |
| `source` | 是 | 非空字符串 |
| `path` | 是 | 合法公开路径，指向本对象内的 UTF-8 文档 |
| `summary` | 是 | 1 到 500 个 Unicode 码点（code point）的非空字符串 |
| `evidence` | 否 | 最多 16 条文件证据，见 §4.2 |

`evidence[]` 的每个元素必须是对象且只含 `type`、`path`、`sha256`：`type` 必须为字符串 `"file"`，`sha256` 必须是 64 位**小写**十六进制，`path` 是合法公开路径。证据路径相对于 **restaurant 根目录的父目录**（通常是工作区根），不是相对于 restaurant 根目录；文档路径与 `entrypoint` 则相对于 restaurant 根目录。两者不能越过各自根目录。证据文件按内容 SHA-256 校验，不属于公开对象树，也不会被发布命令复制。

### 2.3 旧草稿 `lavatory-public/1-draft`

- 只读预览格式，使用与标准对象相同的 manifest 校验；**不做**标准对象的“恰好是声明文件”树检查，因此目录里可以有未被引用的额外文件。
- 读取时会附带告警 `{ "code": "PUBLIC_LEGACY_DRAFT", "message": "…" }`；所有文档的 `review_status` 固定为 `unverified`，`needs_review` 为 `true`，即使证据哈希匹配也一样。
- 草稿仅供预览，不能作为 `publish --candidate`（`PUBLIC_CANDIDATE_INVALID`）；`publish` 的既有目标也必须是标准对象（否则 `PUBLIC_TARGET_UNSAFE`）。
- 实现仍支持读取这类旧格式草稿供既有对象只读查看，输出会标记 `mode: draft`、`(preview only — NOT a formal publication)`；本仓库随附的仓库根 `.restaurant/` 已是标准 `lavatory-public/1` 对象，不属于此旧格式。

## 3. 校验规则

实现集中在 [public-object.mjs](../src/restaurant/public-object.mjs)。校验失败抛 `PublicObjectError`（含 `code`、`message`、`details`）；CLI/MCP 再把它转成结构化错误。以下检查全部在**读取/检查/预览**时执行，任何一项失败都不会被“修复”或自动补写。

### 3.1 编码与 JSON

- `manifest.json` 与每个声明的文档必须是**严格 UTF-8**，且**不允许 UTF-8 BOM**；不合法 UTF-8 或缺文件分别报错。
- `manifest.json` 必须是一个 JSON 对象。解析器按 RFC 8259 严格解析并拒绝尾随内容、非法转义等；**任何对象层级出现重复成员名**都会报 `PUBLIC_DUPLICATE_KEY`，避免后值覆盖前值。
- `documents[].key` 重复同样报 `PUBLIC_DUPLICATE_KEY`。
- JSON 里的未知字段（包括 `applies_to`、`official_tool`、每条文档和每条证据内部）都会报 `PUBLIC_MANIFEST_INVALID`。
- 文档正文不是 JSON，只要求是有效 UTF-8 文本（同样拒绝 BOM）。

### 3.2 大小与数量上限

| 项目 | 上限/范围 |
| :--- | :--- |
| `manifest.json` | 256 KiB（262144 字节） |
| 每个文档文件 | 1 MiB（1048576 字节） |
| 单个公开路径 | 200 个字符 |
| `documents` | 1 到 100 条 |
| 每条文档的 `evidence` | 最多 16 条 |
| 每条文档的 `scopes` | 最多 12 个，且不重复 |
| `summary` | 1 到 500 个 Unicode 码点 |

大小限制在读取时也按流式/有限缓冲强制执行，超限报 `PUBLIC_SIZE_EXCEEDED`。不要依赖解析器去截断超大文件。

### 3.3 路径规则

`entrypoint`、`documents[].path`、`evidence[].path` 都按同一套公开路径规则校验：

- 必须是相对路径，使用 `/` 分隔；拒绝空路径、超过 200 字符、反斜杠、开头 `/`、冒号/盘符、控制字符和未配对代理项。
- 拒绝空段、`.` 与 `..` 段、以点或空格结尾的段，以及 Windows 保留设备名（如 `CON`、`PRN`、`AUX`、`NUL`、`COM1`…`COM9`、`LPT1`…`LPT9`，可带扩展名）。
- 拒绝敏感段：`.lavatory`、`.git`、`.ssh`、`.aws`、`.gnupg`、`.kube`、`node_modules`、`log`、`logs`、`.npmrc`、`.netrc`、`.pypirc`、`.git-credentials`、`.htpasswd`、`id_rsa`、`id_dsa`、`id_ecdsa`、`id_ed25519`；以及任意以 `.env` 开头的段。
- 拒绝敏感后缀：`.db`、`.sqlite`、`.sqlite3`、`.sqlite-wal`、`.sqlite-shm`、`.sqlite-journal`、`.db-wal`、`.db-shm`、`.db-journal`、`.log`、`.key`、`.pem`、`.p12`、`.pfx`、`.jks`、`.keystore`、`.kdbx`。
- 上述判断不区分大小写（例如 `.LAVATORY` 也会被拒绝）。失败码为 `PUBLIC_PATH_INVALID`（`details.reason` 说明原因）。
- 这些是**路径名**规则；普通文档正文里提到 `.lavatory/` 作为概念并不等于泄漏，仍由 §7.3 的隐私扫描单独判断。

### 3.4 符号链接、硬链接、缺失与意外条目

- 解析每一个路径分量时使用 `lstat`；任何一级是符号链接或目录联接（junction）都会报 `PUBLIC_SYMLINK_REJECTED`，**不跟随**。中间分量必须是目录，末级必须是普通文件；否则报 `PUBLIC_PATH_INVALID`。
- 最终真实路径必须仍位于允许的根目录内（防路径逃逸）。打开文件时带 `O_NOFOLLOW`（平台支持时），并在打开后重新 `fstat` 比对设备号、inode、大小与 mtime；读取期间文件被替换会报 `PUBLIC_SYMLINK_REJECTED`（`reason: changed_during_read`）。
- 硬链接（`nlink !== 1`）同样报 `PUBLIC_SYMLINK_REJECTED`（`reason: hard_link`）。
- 文件缺失或不可读报 `PUBLIC_FILE_MISSING`；根目录不存在/不可读同理。根目录若是命令显式给出但缺少 manifest，也报 `PUBLIC_FILE_MISSING`。
- **标准对象必须恰好只包含** `manifest.json`、被 `documents[].path` 声明的文档，以及容纳这些文档所需的目录。未被引用的文件、未声明的目录（包括空目录）、符号链接、特殊文件一律报 `PUBLIC_MANIFEST_INVALID`（`reason: unexpected_entry` 等）。声明了嵌套路径时，所需目录会被接受。
- 草稿格式不做上面的“恰好”检查；其余文件级安全规则仍然适用。

## 4. 读取语义、证据与新鲜度

### 4.1 `doc_list`/`doc_read` 的公开域语义

- `doc_list` 只返回 `status: "active"` 的文档，按 `key` 升序排序；`archived` 状态不进入 `items`，单独计入 `archived_count` 并在 `archived_keys` 列出其 key；`superseded` 同样不列入 `items`，也**不计入** `archived_count`。
- `query` 为空或省略表示不过滤；非空时对 `key`、`title`、`body`、`summary` 做大小写不敏感的**字面子串**匹配。`kind` 与 `scope` 为精确过滤。`offset` 默认 0，`limit` 默认 20、范围 1 到 100。
- 列表项不返回正文，但返回 `key`、`kind`、`title`、`version`、`status`、`scopes`、`source`、`path`、`summary`、`evidence`（声明元数据）、`freshness_status`、`review_status` 与 `headings`（从正文提取的标题）。
- `read` 只接受处于 `active` 的 `key`。文档不存在、已归档或已 superseded 时返回 `PUBLIC_NOT_FOUND`；公开读取**不支持历史版本**，MCP 上传入 `version` 会得到 `PUBLIC_NOT_PUBLISHED`。
- 公开域的 `project` 与 `revision` 来自该 manifest，不是私有项目身份。`doc_list` 不返回 `projects`；`doc_read` 不返回拉取的私有历史证据字段（顶层 `evidence`），也不会在 `LAVATORY_HISTORY=1` 时注入历史证据。

### 4.2 证据新鲜度（只读、不判假、不回写）

每条声明了 `evidence` 的文档会被逐条校验：解析证据路径（相对于 restaurant 根目录的父目录），确认是根内普通文件且非链接，再计算实际 SHA-256 与声明的 `sha256` 比较。结果放在 `freshness` 中（`status` 与 `checks[]`）。

| 情形 | `freshness.status` | `review_status`（标准对象） | `needs_review` |
| :--- | :--- | :--- | :--- |
| 未声明任何证据 | `none` | `unverified` | 是 |
| 所有证据哈希一致 | `fresh` | `current` | 否（若所有文档均 `current`） |
| 任一证据哈希变化（`changed`）或缺失（`missing`） | `stale` | `pending_review` | 是 |
| 任一证据不可读、是链接/非普通文件或路径不安全 | `unknown` | `pending_review` | 是 |
| 草稿格式 | 仍计算并返回 `freshness` | 固定 `unverified` | 是 |

规则要点：

- `fresh` 只表示“声明的哈希此刻匹配”，**不表示内容真实、正确或已获批准**。
- `stale` 只表示“与作者声明的哈希不一致或证据缺失”，**不是对真假的判定**。工具不会据此修改 manifest、更新哈希、重写证据，也不会把文档标成“假”。
- 验证只发生在读取时，结果不会被缓存写回；作者需要重新核实后发布新 `revision` 来更新声明。`needs_review` 会在 `check`/`status`/预览中显式出现；它**不会自动阻止**发布，决定权在人。
- 证据文件位于公开对象目录之外，不属于发布复制树，也就**不在批准摘要的覆盖范围内**（见 §7.4）；只改动证据文件可能不改变批准摘要，但会改变预览中的新鲜度状态，所以仍需重新审阅。

## 5. 身份路由与域隔离

### 5.1 默认私有，公开必须显式

- **MCP**：`doc_list` 与 `doc_read` 新增可选输入 `domain`，枚举为 `"private"` / `"published"`，没有默认值。省略或传 `"private"` 时完全沿用原有私有行为：私有响应**不新增** `domain` 字段；`domain` 在进入私有实现前被移除，不是私有业务的参数。
- **CLI**：`lavatory restaurant list|read|check|status` 只读公开对象；原有 `lavatory list`/`read` 等私有命令没有变成公开读取入口。公开 CLI 默认根目录是 `<cwd>/.restaurant`，可用 `--restaurant <dir>` 覆盖（不自动搜索 Git 根）。
- 只有 `doc_list` 与 `doc_read` 接受 `domain`。`doc_save`、`doc_patch`、`doc_archive` 以及历史工具**不接受** `domain`；MCP 侧没有写入公开对象的手段，公开对象只能由作者直接维护或用 `lavatory restaurant init`/`publish` 显式写入。

### 5.2 公开域读取的隔离保证

`doc_list({ domain: "published", … })` / `doc_read({ domain: "published", … })`：

- 公开读取分支本身只读 `.restaurant` 的 manifest 与声明文档；不调用私有 `selectProject`/`getStore`，不打开 `.lavatory` 的 SQLite，不刷新 `HANDOFF.md`，不写入与私有绑定关联的诊断事件，也不创建缺失的 `.lavatory/` 或任何目录。注意：MCP 进程启动时仍会按本地/归档绑定打开私有存储（缺库且非危险状态时可能初始化空库，见 §1.1），因此“公开读取分支只读”不等于整个 MCP 进程从不写私有存储。
- 不读取、不合并、不返回私有文档、私有项目白名单、私有历史或残差；即使 `LAVATORY_HISTORY=1` 也不会注入历史证据。传入的私有 `project` 参数不参与公开选择，也不受私有 `LAVATORY_ALLOW_PROJECTS` 限制。
- 公开 `doc_read` 只支持当前 `revision`，`version` 会被拒绝（`PUBLIC_NOT_PUBLISHED`）；公开列表只做当前公开对象的活跃文档过滤。
- 公开域读取失败只返回白名单内的 `PUBLIC_*` 安全错误码（或 MCP 的 `INVALID_INPUT`），不把私有内容、私有项目 ID 或本地路径带进错误。公开对象解析/校验失败不会驱动任何私有写入。
- 私有域的读取同样不会回退到公开对象；两个域之间没有“先私有后公开”的回退、合并或优先级。**同一个 `key` 在两个域中是两份互不相关的文档**。
- 例外说明：若用户显式设置了 `LAVATORY_TRACE`，通用调用跟踪会对公开读取也记录工具名、状态、耗时与字节计数（不记录正文或路径内容）；这是用户预先配置的独立 trace 文件。

### 5.3 根目录解析

- **CLI 公开读取**：显式 `--restaurant <dir>`，否则 `<cwd>/.restaurant`。相对路径相对于当前工作目录解析。
- **MCP 公开读取**：先取当前本地绑定（如 `LAVATORY_ROOT` 或从 cwd 发现的本地绑定）的工作区根；没有本地绑定时取真实 cwd 的 Git 根（由 `findProjectRoot` 决定，未命中则用真实 cwd），再取 `<root>/.restaurant`。这一解析是只读的，且不会因为 `.restaurant` 是否存在而创建任何东西。
- 源码里的只读探针 `inspectDomainAvailability()`（[routing.mjs](../src/restaurant/routing.mjs)）用 `availability` 表达下面五种状态：`private-only`、`published-only`、`both`、`none`、`invalid`，并固定 `default_domain: "private"`；它不是新增的 CLI 命令或 MCP 工具。

### 5.4 路由矩阵

| 场景 | 可用性 | 默认（私有）调用 | 显式 `published` 调用 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| **仅私有** | `private-only` | 正常按私有规则工作 | 无 `.restaurant`：`PUBLIC_FILE_MISSING`；`status` 显示 `exists: false`、`valid: false`，仍退出 0 | 不会为公开读取创建 `.restaurant` |
| **仅公开** | `published-only` | 仍走既有私有选择逻辑，不因存在公开对象而改读公开对象，也不会自动创建 `.lavatory` | 正常只读公开对象 | 公开对象不是私有项目的默认事实源 |
| **并存** | `both` | 默认只返回私有文档；响应形状不变、不带 `domain` | 只返回公开对象文档；带 `domain: "published"`、公开 `project`/`revision` | 同名 key 各域独立；公开读取分支不读写 `.lavatory`（MCP 启动初始化见 §1.1） |
| **都无** | `none` | 沿用既有私有行为/错误 | `PUBLIC_FILE_MISSING`（根路径无法解析时为 `PUBLIC_PATH_INVALID`）；`status` 显示 `exists: false` | 公开读取不会因缺失而创建 `.restaurant`；私有行为保持既有规则 |
| **Fork / 多根** | 按每个工作区根独立判断 | 每个根的私有绑定独立 | 每个根只读自己的 `.restaurant`；`project`/`revision` 取自本根 manifest | 同名 key 在不同 fork 间不共享；私有项目与公开 `project` 不需要相同，也不互相影响 |

补充：公开对象损坏（例如 manifest 非法）时，显式公开读取返回对应的 `PUBLIC_*` 错误；它不会妨碍默认私有读取。反过来，私有绑定损坏也不妨碍显式公开读取。`inspectDomainAvailability` 在任一方状态为 `invalid` 时把整体 `availability` 标为 `invalid`，但这只是探测结论，不等于读取权限被混合。

### 5.5 `lavatory_publish` Prompt

MCP 注册了第 6 个工作流 Prompt `lavatory_publish`（[prompts-mcp.mjs](../src/mcp/prompts-mcp.mjs)），参数可选 `candidate` 与 `target`（各为字符串）。它只是一段指导文本，**本身不会发布、不会读 `.lavatory`、不会运行 Git 或上传**：

1. 只从作者明确选择的公开安全材料整理候选；不读取/复制/总结 `.lavatory`、私有文档、残差、历史、密钥；
2. 让作者人工审阅候选；
3. 运行只读 `publish` 预览，与作者一起查看文档、差异、告警、摘要和批准摘要；
4. 只有作者**显式批准该次预览摘要和 sha256** 后，才另行执行带 `--apply --confirm-sha256 <64hex>` 的命令；
5. 若摘要变化或预览失败，停止并重新预览；不得编造或修改摘要，也不得手改目标绕过检查。

## 6. CLI：`lavatory restaurant`

顶层 `lavatory --help` 已列出 `restaurant`。实际帮助文本：

```text
Usage: lavatory restaurant <init|list|read|check|status|publish> [options] [--json]

Read-only public restaurant commands (never open or create .lavatory):
  list   [--restaurant <dir>] [--query <text>] [--kind <kind>] [--scope <scope>] [--limit <n>] [--offset <n>] [--json]
  read   <key> [--restaurant <dir>] [--json]
  check  [--restaurant <dir>] [--json]
  status [--restaurant <dir>] [--json]

Write commands (explicit only):
  init    [--target <dir>] [--project <id>] [--version <v>] [--commit <rev>] [--title <text>] [--summary <text>] [--json]
  publish --candidate <dir> --target <dir> [--json]
          Read-only preview: prints full candidate contents, diff, privacy scan, and approval.sha256. Never writes.
  publish --candidate <dir> --target <dir> --apply --confirm-sha256 <64-hex> [--json]
          Apply the reviewed preview. The digest must match a fresh recomputation under lock; no apply = no write.
```

通用选项约定：

- 取值选项写作 `--name value` 或 `--name=value`；布尔旗标 `--apply`、`--json` 不带值。重复、未知、缺值或取值为空都会报 `USAGE`。
- `--` 之后的内容按位置参数处理。`lavatory restaurant --help`、`lavatory restaurant help <subcommand>`、`lavatory restaurant <subcommand> --help` 都打印帮助并退出 0；无子命令也只打印用法并退出 0。
- `--json` 的错误输出到 stdout，形状为 `{ "ok": false, "code": "…", "message": "…" }`，退出码为 1；非 `--json` 的错误输出到 stderr，格式为 `<code>: <message>`，退出码也为 1。子命令成功时退出 0。
- 错误信封中的 `code` 是本节 §8 的错误码；提示性告警（如 `PUBLIC_LEGACY_DRAFT`）不是失败，不会让退出码变成 1。

### 6.1 `list`

```bash
lavatory restaurant list [--restaurant <dir>] [--query <text>] [--kind <kind>] [--scope <scope>] [--limit <n>] [--offset <n>] [--json]
```

- 只读 `.restaurant`，不读取私有绑定；默认 `--restaurant` 为 `<cwd>/.restaurant`。`--limit` 为 1 到 100（默认 20），`--offset` 为大于等于 0 的整数（默认 0）；CLI 不做自动翻页。重复/非法数值以 `USAGE` 拒绝；`kind`/`scope`/`query` 的非法值由领域校验给出 `PUBLIC_ARGUMENT_INVALID`。
- 文本输出列出 `project`、`revision`、活跃匹配数与展示数、归档数（若有）以及每项的 key/kind/version/status/title/path/review/freshness/summary。JSON 输出 `{ ok, domain: "published", project, revision, total, items, archived_count, archived_keys }`。
- 只列出 `active`；归档 key 单独列出。过滤后 `total: 0` 只说明没有匹配当前过滤条件的活跃文档，**不能用它证明整个对象为空**；需要判断时可做未过滤的 `list`。

示例：

```bash
lavatory restaurant list --json
lavatory restaurant list --restaurant ./public-docs --kind decision --query "adr" --limit 10 --json
```

### 6.2 `read`

```bash
lavatory restaurant read <key> [--restaurant <dir>] [--json]
```

- 文本模式逐字节输出文档正文（通常为 Markdown），不添加额外的头部信息；适合重定向到文件。
- `--json` 输出 `{ ok, domain: "published", project, revision, doc, freshness, review_status }`；`doc` 包含 key/kind/title/version/status/scopes/source/path/summary/evidence/body。
- `key` 不存在或不是 active 时以 `PUBLIC_NOT_FOUND` 退出 1；manifest 或文档非法、缺失等按 §8 报错。

示例：

```bash
lavatory restaurant read project-menu
lavatory restaurant read project-menu --json
```

### 6.3 `check`

```bash
lavatory restaurant check [--restaurant <dir>] [--json]
```

- 完整校验并打印 `format`、`mode`、`project`、`revision`、`entrypoint`、`applies_to`、文档列表、`needs_review`、告警。草稿会明确标注是只读预览、不是正式发布。
- JSON 输出与 `inspectPublicObject` 的检查结果一致（包含每条文档的 `evidence`、`freshness`、`review_status`；若 manifest 有 `official_tool` 也会原样返回供展示）。
- 校验失败时退出 1 并输出对应的 `PUBLIC_*` 错误；`status` 的“报告状态而不失败”行为与之不同。

```bash
lavatory restaurant check --json
```

### 6.4 `status`

```bash
lavatory restaurant status [--restaurant <dir>] [--json]
```

- 返回 `{ ok: true, exists, valid, root, mode, format, project, revision, document_count, warnings, needs_review, error, … }`；对象有效时还会给出 `entrypoint`、`applies_to`，并把 `formal` 设为 `mode === "standard"` 的布尔值。
- 目录不存在时 `exists: false`、`valid: false`，文本提示没有找到公开对象且**没有创建任何东西**；退出码 0。
- 目录存在但清单非法/缺文件时同样是 `ok: true`、`valid: false`，`error` 中带 `code` 与 `message`，退出码 0。这是状态报告，不是校验失败。
- 公开状态查询不会创建或修改 `.lavatory`、`.restaurant` 或任何文件。

```bash
lavatory restaurant status --json
lavatory restaurant status --restaurant ./public-docs
```

### 6.5 `init`（显式写入骨架）

```bash
lavatory restaurant init [--target <dir>] [--project <id>] [--version <v>] [--commit <rev>] [--title <text>] [--summary <text>] [--json]
```

- 默认目标 `<cwd>/.restaurant`。目标必须不存在、或是可读的**空目录**；非空目标报 `PUBLIC_TARGET_EXISTS`，符号链接/联接报 `PUBLIC_TARGET_UNSAFE`。`init` 可以递归创建缺失的目标目录；`publish` 不会。
- 生成 `manifest.json` + `MENU.md`，`format` 为 `lavatory-public/1`、`revision: 1`、`entrypoint: "MENU.md"`、一条 `key: "project-menu"` 的 `note`（`version: 1`、`status: "active"`、`scopes: []`、`source: "maintainer-draft"`）。它是**标准格式的未审阅维护者骨架**，不是 `lavatory-public/1-draft`，也不代表已批准或已发布。
- 默认值：`--project` 从目标目录名推导（若目录名以 `.` 开头则取其父目录名；小写、把非 `[a-z0-9._-]` 字符转成 `-`、截到 64 字符，空时回落 `restaurant`）；`--version` 默认 `0.0.0`；`--commit` 默认 `0000000`；`--title` 默认 `<project> menu`；`--summary` 默认 `An unreviewed maintainer-authored starter for this public project menu.`。`--title`/`--summary` 等输入有控制字符或超长时报 `PUBLIC_INIT_INVALID`。
- 任一文件写入失败会回滚本次已创建的文件（并在本次创建的目标目录为空时移除它），报 `PUBLIC_INIT_WRITE_FAILED`；写入新骨架后会再做一次对象校验，不通过也会回滚并报 `PUBLIC_INIT_INVALID`。
- 成功输出（含 `--json`）的关键字段：`ok`、`mode: "initialized"`、`root`/`target_root`、`format`、`project`、`revision`、`entrypoint`、`applies_to`、`manifest_sha256`、`files`（`MENU.md` 与 `manifest.json` 的 SHA-256）和一个“未审阅骨架”的 `warnings` 条目。
- `init` 是显式写命令，不需要 `--apply`；它不读写 `.lavatory`，不运行 Git，不联网，也不安装依赖。实现还把 `--restaurant <dir>` 当作 `--target <dir>` 的别名接受，二者不可同时传入（帮助文本只列出 `--target`）。

```bash
lavatory restaurant init --target ./public-docs --project my-project --version 0.2.0 --commit agent-lavatory-v0.2.0 --json
```

> 上面命令中的版本与标签只是格式示例；实际使用时替换成你要声明的版本与 commit/tag。

### 6.6 `publish`：预览、人工复核、显式应用

```bash
# 1) 只读预览（绝不写入候选、目标或锁）
lavatory restaurant publish --candidate <dir> --target <dir> [--json]

# 2) 人工复核预览的完整内容、差异、隐私检查与 approval.sha256 之后，另起一步执行
lavatory restaurant publish --candidate <dir> --target <dir> --apply --confirm-sha256 <64-hex> [--json]
```

- **预览是默认模式**，不传 `--apply` 就绝不会写目标（也不会创建锁）。`--confirm-sha256` 只能与 `--apply` 一起使用，否则以 `USAGE` 拒绝。
- 文本预览包含：规范化后的 `target_root`/`candidate_root`、当前目标信息（无则 `current: none (new target)`）、候选中每个文档的**完整正文与元数据**、按 key 的 `CHANGES`（manifest 状态与 added/removed/changed/unchanged）、隐私扫描的 findings/warnings/note、以及 `APPROVAL sha256`。JSON 预览返回完整结构（`mode: "preview"`、`current`、`candidate`、`changes`、`privacy`、`approval`），其中 `candidate.documents[].body` 是完整候选正文。
- 候选必须是标准 `lavatory-public/1`，且其目录树必须通过标准对象的精确树校验；草稿或未知格式报 `PUBLIC_CANDIDATE_INVALID`。目标必须不存在或是合法、精确的标准对象；目标不合法/有多余文件时不会覆盖，报 `PUBLIC_TARGET_UNSAFE`。
- `--json` 预览成功的结构示例字段：`{ ok: true, mode: "preview", target_root, candidate_root, current, candidate, changes, privacy, approval }`。`changes.changed[]` 的 `reasons` 取值为 `path`、`metadata`、`body` 的组合；`changes.manifest.status` 为 `added`/`changed`/`unchanged`。
- **应用前必须通过批准摘要检查**：缺少 `--confirm-sha256` 报 `PUBLIC_CONFIRM_REQUIRED`；不是 64 位十六进制报 `PUBLIC_CONFIRM_INVALID`；与最新重算的摘要不一致报 `PUBLIC_PREVIEW_MISMATCH`。大小写十六进制会被规范为小写比较。不要自行编造摘要，也不要在预览失败后应用。
- 若最新隐私扫描仍有 `severity: "block"` 的发现，应用报 `PUBLIC_PRIVACY_BLOCKED` 且不写目标；仅 `warning` 不阻断，但必须人工复核。
- 成功应用（`--json`）返回 `{ ok: true, mode: "applied", target_root, candidate_root, project, revision, manifest_sha256, approval, files, previous, backup_removed, warnings }`；`previous` 为旧目标的 `project`/`revision`/`manifest_sha256`（新目标时为 `null`）。应用是**整棵候选树替换目标树**，不是在旧树上逐文件合并；预览的 removed 会反映最终不再存在的 key/文件。

示例（摘要占位符必须替换为当次预览输出的 64 位小写十六进制值）：

```bash
lavatory restaurant publish --candidate ./candidate-restaurant --target ./.restaurant --json
lavatory restaurant publish --candidate ./candidate-restaurant --target ./.restaurant \
  --apply --confirm-sha256 <64-hex-from-preview> --json
```

## 7. 发布机制细节

实现见 [publish.mjs](../src/restaurant/publish.mjs)。`publish` 只读取作者选择的候选树和目标，并只在目标旁边创建锁、暂存目录和备份；它从不打开 `.lavatory`、任何 SQLite、Git 对象或项目记忆。

### 7.1 预览阶段的校验与基线

- 候选根目录必须存在并可解析为真实目录；目标路径会规范化：已存在的祖先解析为真实路径，**不解析目标叶子本身**，从而能发现目标路径上的符号链接并拒绝（`PUBLIC_TARGET_UNSAFE`）。目标父目录必须已经存在，`publish` 从不创建父目录。
- 候选与目标不能是同一目录，也不能互相包含（`PUBLIC_PATHS_OVERLAP`）。
- 目标存在时，必须是格式为 `lavatory-public/1` 的合法对象且目录树**恰好**由 manifest 与声明文档组成；否则报 `PUBLIC_TARGET_UNSAFE`，绝不覆盖。目标不存在时是“新目标”。
- 新目标的候选 `revision` 必须为 `1`；既有目标必须满足**同一 `project` 且候选 `revision = 当前 revision + 1`**。项目不同报 `PUBLIC_IDENTITY_MISMATCH`，修订号不合法（含重放旧修订）报 `PUBLIC_REVISION_CONFLICT`。失败时不写任何目标。
- 预览严格只读且对相同输入确定：不创建候选/目标、锁或暂存目录，不写任何文件。结果包含目标与候选两侧快照的哈希（见 §7.4）。

### 7.2 变更列表

`changes` 按 key 对当前目标与候选做比较：

- `added`：仅候选有；`removed`：仅当前目标有；`unchanged`：路径、该文档的 manifest 条目（canonical JSON）与正文哈希都相同；`changed`：其余情况，`reasons` 会列出 `path`（含 `previous_path`）、`metadata`、`body` 中实际变化的部分。
- `changes.summary` 给出四类数量、`manifest` 状态与 `has_changes`。`manifest.json` 自身是否有任何字节变化单独以 `manifest.status`（`added`/`changed`/`unchanged`）展示。
- 这份差异是审阅辅助，不替代阅读候选正文；批准摘要覆盖完整候选树字节，而不仅是差异清单。

### 7.3 隐私检查：启发式，不是 DLP

[privacy.mjs](../src/restaurant/privacy.mjs) 在预览时对候选 manifest 的顶层作者字段（`format`、`project`、`revision`、`applies_to`、`entrypoint`、`official_tool`；`documents` 逐条另扫）、每条声明文档的元数据字符串（标题、摘要、source、path、evidence 等）与正文做正则预检。它**不会读取** `.env`、`.lavatory`、Git 对象、任何未被 manifest 引用的文件，也不读取 evidence 指向的证据文件正文；`root`/`mode`/`warnings`/`needs_review` 等派生字段不参与扫描。发现项只包含严重级别、稳定代码、位置/字段和通用说明，**不回显匹配到的敏感值**。

阻断级（`severity: "block"`，使 `privacy.ok === false`，应用时 `PUBLIC_PRIVACY_BLOCKED`）的启发式包括：

- `PRIVATE_KEY_BLOCK`：疑似私钥块；`GITHUB_TOKEN`：疑似 GitHub token；`SK_API_KEY`：疑似 `sk-` API key；`SECRET_ASSIGNMENT`：疑似硬编码凭据赋值（会排除明显的占位值）。
- `PRIVATE_PROJECT_ID`：疑似 `lav-` + 32 位十六进制私有项目 ID；`LAVATORY_PRIVATE_PATH`：具体的 `.lavatory` 路径（普通散文提到 `.lavatory/` 概念不一定命中）。
- `ABSOLUTE_WINDOWS_PATH`、`ABSOLUTE_POSIX_PATH`：绝对本机路径（含 UNC）；`FILE_URI`：`file://`/`file:\\` URI；`HIDDEN_UNICODE`：隐藏/双向 Unicode 控制字符。
- 扫描无法完成时也会阻断：`PRIVACY_SCAN_INCOMPLETE`（候选无法完整检查）或 `PRIVACY_SCAN_ERROR`（扫描异常，fail closed）。

警告级（`severity: "warning"`，不使 `ok` 为 false，但必须人工看）包括 `PROMPT_INJECTION_LIKE`（像提示注入的措辞——它只是数据，绝不执行）、`SAMPLE_OR_UNFINISHED_TEXT`（像示例/节选/占位/未完成）、`SMALL_DOCUMENT_SAMPLE`（正文 trim 后少于 120 字符）。

**局限**：这是模式匹配的启发式检查，不是 DLP 产品，不能理解语义，也不是“无敏感信息”的证明。拆分、编码、转述、自定义 token、内部域名、业务机密或未列入模式的格式可能漏报；而正常文字也可能误报。**通过扫描只说明这些小启发式没有触发**。应用前必须由人完整阅读文本预览（或 JSON 预览中的完整正文）、差异、隐私发现与告警，并承担公开内容的审查责任；自动扫描不替代人工审查与权限隔离。

### 7.4 批准摘要绑定什么

`preview.approval` 为 `{ sha256, algorithm: "sha256", binds: "target-path+current-tree+candidate-tree" }`。摘要对一份 canonical JSON 计算 SHA-256，载荷固定包含：

- 域分隔常量 `lavatory-public-publish-approval/1` 与算法名；
- **规范化后的目标绝对路径** `target_root`；
- **当前目标树**：存在时为 `{ state: "present", project, revision, manifest_sha256, files }`，其中 `files` 是目标 `manifest.json` 与所有声明文档的相对路径到 SHA-256 的映射；不存在时为 `{ state: "absent" }`；
- **候选树**：`{ state: "present", project, revision, format, manifest_sha256, files }`，`files` 同样是 manifest 与全部声明文档的完整哈希表。

因此，**候选或当前目标任一侧的任一文件字节、manifest、修订号/项目（以及目标路径）变化都会改变摘要**；用旧摘要应用会得到 `PUBLIC_PREVIEW_MISMATCH`，且不写目标。摘要不包含时间戳、PID 或环境值，因此同一状态下的预览摘要确定。

注意：摘要只覆盖两侧对象树（manifest 与声明文档），**不覆盖对象目录之外的证据文件或新鲜度**（见 §4.2），也**不是数字签名、作者身份证明或对内容正确性的认证**——它只是“人工确认的这次预览内容”的防改确认码。公开对象一旦分发，其内容就是公开的；对外公开前务必确认没有敏感信息。

### 7.5 加锁、暂存、替换、回滚与清理

只有在 `--apply` 时才会进入下面流程：

1. **加锁**：在目标父目录创建相邻锁文件 `<目标名>.publish.lock`（`wx`、`0600`）。锁已存在报 `PUBLIC_PUBLISH_BUSY`，创建/初始化失败报 `PUBLIC_PUBLISH_LOCK_FAILED`。工具不会按时间判断陈旧锁、不会自动抢占或删除任何已有锁；`PUBLIC_PUBLISH_BUSY` 消息与 `details.manual_recovery_steps` 会给出安全的人工恢复步骤：等待正在进行的发布结束，人工确认没有发布进程仍在使用该目标，检查并只手动删除这个锁文件，必要时重新预览后再重试。释放锁时只删除本次创建且 dev/ino 仍一致的对象，绝不删除外来锁。
2. **锁内重算**：在持锁期间完整重新分析候选与目标，再比较摘要；如果候选或目标在预览后发生了变化，摘要不匹配即 `PUBLIC_PREVIEW_MISMATCH`。此时还会再次检查隐私阻断（`PUBLIC_PRIVACY_BLOCKED`）。
3. **暂存**：在目标父目录创建相邻的临时目录（形如 `.<目标名>.stage-<随机>`），按预览时的候选文件哈希写入 `manifest.json` 与声明的文档（`wx` 独占创建，平台默认权限 `0644` 受 umask 影响），写入后核对哈希并再次校验暂存对象必须是标准格式。暂存中途失败报 `PUBLIC_STAGE_FAILED` / `PUBLIC_STAGE_INVALID`，目标未被改动。
4. **再次核对目标基线**：替换前再次确认目标树与预览记录一致；不一致报 `PUBLIC_PREVIEW_MISMATCH`，不覆盖。
5. **替换**：若目标已存在，先把它重命名为相邻备份路径（`.<目标名>.backup-<随机>`）；若此时目标位置被别的东西占用则报 `PUBLIC_PREVIEW_MISMATCH`；随后用一次目录重命名把暂存目录安装为目标。安装前后都会核对哈希。旧目标移走与安装之间目标路径会短暂不存在，因此**不是跨目录崩溃原子性的承诺**；但应用过程不会向既有目标逐文件写入，失败会走回滚。
6. **收尾**：成功后尽力删除旧备份。若删除失败，保留相邻备份并在结果的 `warnings` 中返回 `PUBLIC_BACKUP_CLEANUP_FAILED`（同时 `backup_removed: false`），需要人工清理。锁在操作结束时释放；释放失败不再被静默吞掉：成功应用会返回 `lock_released: false`，在 `warnings` 中加入 `PUBLIC_PUBLISH_LOCK_RELEASE_FAILED`，并在 `lock_release` 明细中给出锁文件路径与人工确认/移除步骤；应用本身失败且锁释放也失败时，保留原错误码和消息，同时在错误消息与 `details.lock_release` 中报告锁释放失败。残留锁需要按人工步骤确认后移除。
7. **失败回滚**：任一步骤抛错时，会删除已安装的新目标（仅当 dev/ino 表明仍是本次安装的那棵树）、把备份恢复到目标、清理本次暂存目录。回滚不完整时错误对象的 `details.rollback_problems` 会列出问题（消息中也会列出），并可能附 `details.backup_path`；可能的代码有 `PUBLIC_ROLLBACK_TARGET_NOT_OWNED`、`PUBLIC_ROLLBACK_TARGET_OCCUPIED`、`PUBLIC_ROLLBACK_RESTORE_FAILED`、`PUBLIC_STAGE_CLEANUP_FAILED`。这时必须人工检查目标与相邻备份/暂存，不要盲目重试。`PUBLIC_APPLY_FAILED` 用于替换/安装本身失败；上层错误可能保留原错误码并附带回滚问题。

并发与清理小结：

- 两个同时发起的 `--apply` 只有一个能拿到锁；另一个得到 `PUBLIC_PUBLISH_BUSY`，不会覆盖。
- 预览不加锁；并发修改由锁内的摘要重算与替换前基线核对兜底（变化即 `PUBLIC_PREVIEW_MISMATCH`）。
- 失败或成功后的暂存目录会被清理；目标旁可能临时出现点号前缀的锁、暂存、备份文件/目录。若进程被强杀或回滚失败，它们可能残留；工具不会把外来对象当成自己的来删除。
- CLI 目前没有额外的 `--lock-timeout`、重试、按时间判定陈旧锁、自动清理旧锁或 `--force` 旗标；不要虚构这些选项，也不要按锁文件时间戳抢锁或删除他人的锁。

## 8. 错误码

以下代码以当前源码为准。它们是 `PublicObjectError`/`PublicationError` 的 `code`，或 CLI/MCP 的结构化信封代码。`PUBLIC_*` 是公开域可安全暴露的错误；不要假设 `message` 里不会出现你写入的公开文本，但工具不会回显隐私匹配值或私有数据。

### 8.1 读取、校验与路由

| 代码 | 典型触发 |
| :--- | :--- |
| `PUBLIC_ARGUMENT_INVALID` | 公开列表/选项参数非法（如 `query` 非字符串、`kind` 不支持、`scope` 不合法、`limit`/`offset` 越界、选项不是对象） |
| `PUBLIC_MANIFEST_INVALID` | manifest 不是合法 JSON 对象/字段缺失/类型不对/未知字段/数量或摘要越界/`entrypoint` 不是声明文档/标准树有意外条目/JSON BOM/非法 UTF-8 等（重复成员与重复 key 另报 `PUBLIC_DUPLICATE_KEY`） |
| `PUBLIC_FORMAT_UNSUPPORTED` | `format` 既不是 `lavatory-public/1` 也不是 `lavatory-public/1-draft` |
| `PUBLIC_PATH_INVALID` | 公开路径非法、越界或不是普通文件；根目录不是目录、根路径无法解析等 |
| `PUBLIC_SYMLINK_REJECTED` | 路径含符号链接/联接、硬链接（`nlink !== 1`）或读取中被替换 |
| `PUBLIC_SIZE_EXCEEDED` | manifest 超过 256 KiB 或文档超过 1 MiB |
| `PUBLIC_DUPLICATE_KEY` | manifest 内任意对象有重复 JSON 成员名，或 `documents[].key` 重复 |
| `PUBLIC_FILE_MISSING` | 根目录、manifest、声明的文档缺失或不可读；仅有私有而显式读公开时也会出现 |
| `PUBLIC_NOT_FOUND` | 公开 `read` 的 key 不存在，或文档不是 active（如 archived/superseded） |
| `PUBLIC_NOT_PUBLISHED` | MCP 公开 `doc_read` 传了 `version`（公开只读当前修订） |
| `PUBLIC_LIST_FAILED` / `PUBLIC_INSPECT_FAILED` | CLI 的兜底失败码：仅当底层返回非成功对象但没有自带 `code` 时使用；正常校验会抛更具体的 `PUBLIC_*` |
| `INVALID_INPUT` | MCP 公开读取路径的非法调用/意外内部结果；不是公开对象校验的细粒度代码 |

私有绑定探测（`inspectDomainAvailability`）还可能看到 `LAVATORY_MARKER_INVALID`、`LAVATORY_ROOT_INVALID`、`LAVATORY_PROJECT_CONFLICT` 等既有私有错误码，或 `PRIVATE_UNAVAILABLE`；这些只描述私有探测状态，不携带私有内容。

### 8.2 init / publish / CLI 通用

| 代码 | 典型触发 |
| :--- | :--- |
| `USAGE` | 未知/重复/缺失命令行选项、位置参数数量不对、`--confirm-sha256` 未与 `--apply` 共用、非法数值参数等 |
| `RESTAURANT_ERROR` | CLI 兜底错误（非结构化异常或缺少专项代码时） |
| `PUBLIC_INIT_INVALID` | `init` 的 `project`/`version`/`commit`/`title`/`summary` 非法（如 project 不符合标识符规则、含控制字符、超长），或新骨架未通过校验 |
| `PUBLIC_INIT_WRITE_FAILED` | `init` 写文件失败（会尽力回滚本次创建的文件） |
| `PUBLIC_TARGET_EXISTS` | `init` 目标是已存在且非空的目录或非目录文件；不覆盖 |
| `PUBLIC_TARGET_UNSAFE` | 目标是符号链接/联接、目标父目录缺失或不是目录（publish）；或既有 `publish` 目标不是合法精确的标准对象 |
| `PUBLIC_CANDIDATE_INVALID` | 候选目录不存在/不是目录、候选不是标准 `lavatory-public/1`、草稿或非法树；发布候选的校验失败 |
| `PUBLIC_PATHS_OVERLAP` | 候选与目标是同一目录或互相包含 |
| `PUBLIC_IDENTITY_MISMATCH` | 既有目标的 `project` 与候选不同 |
| `PUBLIC_REVISION_CONFLICT` | 新目标候选 `revision` 不是 1；既有目标候选 `revision` 不是当前 + 1（包括重放） |
| `PUBLIC_CONFIRM_REQUIRED` | `--apply` 缺少 `--confirm-sha256` 或它为空 |
| `PUBLIC_CONFIRM_INVALID` | `--confirm-sha256` 不是恰好 64 位十六进制 |
| `PUBLIC_PREVIEW_MISMATCH` | 摘要与最新预览不一致（候选/目标/目标路径变化）；或替换前目标变化 |
| `PUBLIC_PRIVACY_BLOCKED` | 应用时隐私扫描存在阻断级发现；消息只列出阻断代码，不回显匹配值 |
| `PUBLIC_PUBLISH_BUSY` | 相邻锁文件已存在，另一个发布正在进行或锁残留；消息与 `details.manual_recovery_steps` 给出人工确认和移除步骤，不会按时间抢锁或删除该锁 |
| `PUBLIC_PUBLISH_LOCK_FAILED` | 无法创建或初始化相邻发布锁 |
| `PUBLIC_PUBLISH_LOCK_RELEASE_FAILED` | **告警/明细代码**：锁释放失败（成功应用时在 `warnings` 中、置 `lock_released: false` 并附 `lock_release` 明细；失败应用时在错误消息与 `details.lock_release` 中），不会伪装成已释放，也不会自动删除不属于本次的对象 |
| `PUBLIC_STAGE_FAILED` | 暂存目录/文件创建或写入失败（目标未改） |
| `PUBLIC_STAGE_INVALID` | 暂存副本的哈希或结构校验失败（目标未改） |
| `PUBLIC_APPLY_FAILED` | 替换/安装/安装后校验失败（会尝试回滚；不完整回滚见下） |
| `PUBLIC_BACKUP_CLEANUP_FAILED` | **告警代码**：成功后旧备份删除失败，保留相邻备份文件；不是抛出的错误 |
| `PUBLIC_LEGACY_DRAFT` | **告警代码**：读到的是 `lavatory-public/1-draft` 草稿 |

回滚不完整时，错误消息与 `details.rollback_problems` 中可能出现 `PUBLIC_ROLLBACK_TARGET_NOT_OWNED`、`PUBLIC_ROLLBACK_TARGET_OCCUPIED`、`PUBLIC_ROLLBACK_RESTORE_FAILED`、`PUBLIC_STAGE_CLEANUP_FAILED`（以及 `details.backup_path`）。

隐私发现项使用独立代码，不是 CLI 错误信封的 `code`：

- 阻断：`PRIVATE_KEY_BLOCK`、`GITHUB_TOKEN`、`SK_API_KEY`、`SECRET_ASSIGNMENT`、`PRIVATE_PROJECT_ID`、`LAVATORY_PRIVATE_PATH`、`ABSOLUTE_WINDOWS_PATH`、`ABSOLUTE_POSIX_PATH`、`FILE_URI`、`HIDDEN_UNICODE`、`PRIVACY_SCAN_INCOMPLETE`、`PRIVACY_SCAN_ERROR`。
- 警告：`PROMPT_INJECTION_LIKE`、`SAMPLE_OR_UNFINISHED_TEXT`、`SMALL_DOCUMENT_SAMPLE`。

## 9. 权限边界与非目标

- `publish`/`init` 不会运行 Git（不 commit/push/tag）、不会联网、不会上传或调用托管发布服务、不会安装依赖或自动安装工具。它们只操作候选目录、明确的 `--target` 与目标旁的锁/暂存/备份。是否把结果提交到版本库、打包或分发，由作者在工具之外显式完成。
- 公开对象不会自动从私有绑定生成，也不会反向写入私有绑定；`published` 读取分支本身不读取私有历史、不创建私有存储（MCP 进程启动时的私有存储初始化见 §1.1）。`lavatory_publish` Prompt 也只是指导，不会代替人批准。
- 工具不判断内容是否真实、完整、已批准或适合公开；证据 `fresh` 不是真实性背书。隐私扫描是启发式，可能漏报；人工审阅完整预览是必须的。
- 本地存储不等于“内容永不离开本机”：通过 MCP 工具调用或宿主读取结果使用文档时，内容会进入宿主与模型的上下文，可能由宿主或其调用的模型服务处理（取决于其部署与策略）；本地保存不等于对模型保密。敏感内容须核对宿主、模型的数据边界与权限。详见 [PRIVACY](../PRIVACY.md) 与 [SECURITY](../SECURITY.md)。
- 工具不替代操作系统权限、代码托管权限或组织的数据分级。不要将密钥、私有项目 ID、本机绝对路径、私有记忆或未公开业务信息写进 `.restaurant/` 或任何提交/打包的公开文件。
- 本指南描述的是当前测试覆盖的本地行为；CI 结果只说明测试与打包作业在云 runner 通过，不代表企业实机、企业离线环境、真实私有 registry、OS 级 air-gap 或每宿主的手工安装都已验证。

## 10. 实现与测试索引

- 公开对象校验、列表/读取、证据新鲜度、草稿与路径/链接保护：[public-object.mjs](../src/restaurant/public-object.mjs)；对应测试见仓库 `test/restaurant-public.test.mjs`。
- 发布预览、批准摘要、修订/项目规则、隐私阻断、锁、暂存、回滚与 init：[publish.mjs](../src/restaurant/publish.mjs)、[privacy.mjs](../src/restaurant/privacy.mjs)；对应测试见仓库 `test/restaurant-publish.test.mjs`。
- CLI 解析、只读路径与 `--json` 错误信封：[restaurant-cli.mjs](../src/cli/restaurant-cli.mjs)、[cli.mjs](../src/cli/cli.mjs)；对应测试见仓库 `test/restaurant-cli.test.mjs`。CLI 私有存储缺库保护对应测试见仓库 `test/cli-missing-db-guard.test.mjs`。
- 域路由、MCP `domain` 只读读取与 `lavatory_publish` Prompt：[routing.mjs](../src/restaurant/routing.mjs)、[server.mjs](../src/mcp/server.mjs)、[tools.mjs](../src/mcp/tools.mjs)、[prompts-mcp.mjs](../src/mcp/prompts-mcp.mjs)；对应测试见仓库 `test/restaurant-routing-mcp.test.mjs`。
- 私有绑定自描述 README 的独占创建/保留行为：[private-description.mjs](../src/core/private-description.mjs)；对应测试见仓库 `test/restaurant-private.test.mjs`。
- 与发布流程无关的私有边界、备份/恢复、平台与离线说明仍见 [架构](architecture.md)、[参考](reference.md)、[宿主接入](hosts.md) 与 [README](../README.md)。
