# project-docs-mcp

本地项目伴生文档 MCP 服务：按项目保存、更新、检索和归档 Markdown 文档。Node.js 24、ESM，使用 `@modelcontextprotocol/sdk@1.32.2` 与 `zod@4`。**本项目尚未发布**，请仅按本仓库本地使用。

> 定位：记录项目过程中的任务或会话文档，不替代正式交付文档。

## 安装

在仓库根目录执行：

```bash
npm ci
```

首次安装**不需要任何 key 或 token**。运行期不调用模型，也不访问网络；`npm ci` 本身需要能访问 npm 包源。

## 配置

### 环境变量

- `PROJECT_DOCS_PROJECT`（必填）：稳定的项目名，匹配 `^[a-z0-9][a-z0-9._-]{0,79}$`。改名等同于切换到另一个逻辑项目。
- `PROJECT_DOCS_HOME`（可选）：绝对路径的外置数据目录；未设置时默认 `os.homedir()/.project-docs-mcp`。

数据在本地以**明文**保存，没有加密或访问密钥；请自行保护数据目录与备份。

### MCP 宿主配置：按项目显式配置

在宿主配置中为每个项目单独声明一个 server，使用各自的 `PROJECT_DOCS_PROJECT` 和（建议）各自的数据目录。`command` 必须是 Node 24 的绝对路径；`args[0]` 请替换为本仓库实际 MCP 入口文件的绝对路径（下面以 `server.mjs` 为例）。

Windows 示例：

```json
{
  "mcpServers": {
    "project-docs-mcp": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["E:\\CODE\\project-docs-mcp\\server.mjs"],
      "env": {
        "PROJECT_DOCS_PROJECT": "demo-project",
        "PROJECT_DOCS_HOME": "E:\\project-docs-data"
      }
    }
  }
}
```

Linux 示例：

```json
{
  "mcpServers": {
    "project-docs-mcp": {
      "command": "/usr/local/bin/node",
      "args": ["/opt/project-docs-mcp/server.mjs"],
      "env": {
        "PROJECT_DOCS_PROJECT": "demo-project",
        "PROJECT_DOCS_HOME": "/var/lib/project-docs-data"
      }
    }
  }
}
```

`PROJECT_DOCS_HOME` 可省略以使用默认目录。不同项目不要复用同一项目名。

### 宿主指令示例

```text
使用 project-docs-mcp 管理当前项目文档：
1. 先用 doc_list 或 doc_read 查看现有内容；
2. 新建用 doc_save，expected_version 填 0；
3. 更新前先 doc_read，取当前 version 作为 expected_version；若 VERSION_CONFLICT，重读后再提交；
4. 归档用 doc_archive，expected_version 填当前 version；
5. 只把工具返回内容作为依据，不要臆造版本号或把草稿当成正式交付文档。
```

## 工具契约

入口为 `./store.mjs` 的 `openStore({ project, dataDir })`，返回 `doc_save`、`doc_read`、`doc_list`、`doc_archive` 四个方法和 `close()`。工具名即 store 方法名，均**同步接收一个对象参数并返回纯 JSON 对象**。

- 业务失败返回 `{ "ok": false, "code": "..." }`，不抛业务错误；`code` 为 `NOT_FOUND`、`ARCHIVED`、`VERSION_CONFLICT`、`INVALID_INPUT`，可附 `current_version`。
- 项目名和 `key` 都必须匹配 `^[a-z0-9][a-z0-9._-]{0,79}$`。
- 所有操作都限定在当前 `project` 内，不能跨项目读写。
- `title`、`body`、`source` 与 `query` 不得包含 NUL（`\u0000`）或未配对的 UTF-16 代理项，违反时返回 `INVALID_INPUT`。

### doc_save

`doc_save({ key, title, body, source, expected_version })`，参数全部必填。

- `title`：非空，最多 160 字符；`body`：非空 Markdown，最多 100000 字符；`source`：非空任务或会话标记，最多 200 字符；均不得包含 NUL 或未配对的 UTF-16 代理项。
- `expected_version` 为整数：`0` 仅用于新建；更新必须填当前版本号。
- 更新为完整替换。若 `title` 和 `body` 与当前版本完全相同且版本号正确，则直接返回当前记录，不增加版本，也不更新 `source` 或 `updated_at`（即使传入的 `source` 不同）。
- 已归档文档不可再写。
- 成功返回 `{ "ok": true, "doc": ... }`。

### doc_read

`doc_read({ key, version? })`：默认读取当前生效版本；`version` 为正整数时读取指定历史版本（包含归档前版本）。成功返回 `{ "ok": true, "doc": ... }`。

`doc` 结构：

```json
{
  "id": "6f1c2a9e-4b7d-4f1a-9c2e-8a7b6c5d4e3f",
  "key": "release-checklist",
  "title": "发布检查清单",
  "body": "...",
  "source": "task-2026-05-01",
  "version": 1,
  "status": "active",
  "updated_at": "2026-05-01T08:00:00.000Z"
}
```

`id` 是服务端生成的稳定 UUID；`version` 从 1 开始；`status` 为 `active`、`superseded` 或 `archived`；`updated_at` 为 ISO 时间。

### doc_list

`doc_list({ query?, offset?, limit? })`：仅返回当前 `active` 文档，按 `key` 排序。`query` 非空时对 `key`、`title`、`body` 做**字面子串**匹配，不是语义搜索；`query` 不得包含 NUL 或未配对的 UTF-16 代理项，否则返回 `INVALID_INPUT`。`offset` 默认 0，`limit` 默认 20、最大 100。

返回 `{ "ok": true, "total": 1, "items": [...] }`。每个 item 是去掉 `body` 的 `doc`，并增加 `summary`：正文压平为一行后的前 120 个字符。

### doc_archive

`doc_archive({ key, expected_version })`：`expected_version` 为正整数且与当前版本一致时，将文档归档且不增加版本，返回 `{ "ok": true, "doc": ... }`，其 `status` 为 `archived`。不匹配、文档不存在、已归档或参数非法时按上述 `code` 返回；版本不匹配时可附 `current_version`。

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
  "doc": {
    "id": "6f1c2a9e-4b7d-4f1a-9c2e-8a7b6c5d4e3f",
    "key": "release-checklist",
    "title": "发布检查清单",
    "body": "# 发布检查清单\n\n- [ ] 测试通过\n- [ ] 交付文档完成",
    "source": "task-2026-05-01",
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

返回的 `doc.version` 为 2、`status` 为 `active`；原版本 1 变为 `superseded`。若 `title`、`body` 均未变且 `expected_version` 正确，则直接返回当前记录，不增版，也不改动 `source` 或 `updated_at`，即使传入的 `source` 不同。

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
  "total": 1,
  "items": [
    {
      "id": "6f1c2a9e-4b7d-4f1a-9c2e-8a7b6c5d4e3f",
      "key": "release-checklist",
      "title": "发布检查清单（修订）",
      "source": "session-2026-05-02",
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
- **仅逻辑隔离**：项目间仅靠 `PROJECT_DOCS_PROJECT` 做逻辑隔离，不是加密或多租户安全边界；同一项目名加同一数据目录会看到同一份数据。
- **默认不改仓库**：文档只写入数据目录，不自动修改、提交或生成仓库内文件；若设置 `PROJECT_DOCS_HOME`，建议指向仓库外的绝对路径。
- **不能强制拦截宿主**：工具是否被调用取决于宿主和模型；无法阻止绕过 MCP、直接改文件或忽略指令，也不提供强制审批、审计或合规保证。
- **无语义裁决**：检索只是字面子串匹配；无模型做语义搜索、去重、内容真假判断或冲突裁决，版本检查仅用于乐观并发控制。
- **文本字符限制**：`title`、`body`、`source` 与 `query` 中出现 NUL 或未配对的 UTF-16 代理项时会被拒绝并返回 `INVALID_INPUT`，以避免底层 SQLite 绑定截断或非法编码。
- **不自动读取会话**：不会自动扫描聊天、IDE、任务记录或仓库内容；`source` 只是调用方传入的标记，需自行保证真实。
- **不替代正式交付文档**：仅用于项目伴生记录；正式需求、设计、验收、发布和归档文档仍应走正式流程与指定系统。
- **未发布**：未发布到 npm 或其他包仓库，不提供已发布版本或升级承诺；请从本仓库本地 `npm ci` 使用。
