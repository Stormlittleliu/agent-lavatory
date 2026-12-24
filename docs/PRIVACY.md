# Privacy Policy

`agent-lavatory` v0.3 采用本地优先、默认私有的设计原则。

> 本文适用于 `0.3.x` 主线。已移除的 v0.2.1 R1 会话采集与隐私策略保留在 Git 标签 `0.2.1`。

## 零遥测、零上传

- **无遥测**：不收集使用统计、崩溃报告或设备标识。
- **无外部上传**：不向任何远端服务上传文档、配置或项目元数据，没有账号体系或云同步。
- **无后台会话采集**：v0.3 主线不包含 R1 自动会话采集 hooks 或 `history_*` 取证数据库。

## 本地私有数据（`.lavatory/`）

所有私有项目记忆仅保存在本机 `<project>/.lavatory/`：

- `.lavatory/.internal/lavatory.sqlite` — L1 门禁 SQLite 数据库（含 `project_meta` 元数据表、卡片正文与状态）。
- `.lavatory/.internal/lav-engine.mjs` — 零依赖单文件内部引擎（物理隔离，禁止 Agent 直接读取）。
- `.lavatory/HANDOFF.md` — 派生的 1 屏只读交接快照（`<= 50` 行）。
- `.lavatory/tools/lav.mjs` — 4 行（`248B`）自解释薄垫片，转发至 `.internal/lav-engine.mjs`。
- `.lavatory/inbox/` — 无 shell Agent 投递的待处理 Markdown 草稿。

`lavatory init` 会自动将 `.lavatory/` 加入项目 `.gitignore`，干净克隆不包含任何本地私有状态。

## 宿主与模型数据边界

「本地」仅说明工具本身把数据存在本机且不会主动上传，**不等于**内容永不离开本机。当宿主或 Agent 通过 CLI、MCP 工具或文件读取 `.lavatory/` 或 `.restaurant/` 内容时，文本会进入宿主及对应模型服务的上下文，受宿主与模型服务商的隐私策略约束。请勿在项目记忆中存放高敏感凭据。

## 公开静态对象（`.restaurant/`）

- `.restaurant/` 纳入 Git 管理，属于**公开产物**。绝不要把密钥、私有标识或本机路径晋升到 `.restaurant/`。
- `lav promote --dry-run` / `--apply` 在写入前会运行静态正则 Lint，拦截常见密钥（`sk-`、`ghp_`、`github_pat_`、`npm_`、`AKIA`、私钥块、长 `Bearer`）、本机绝对路径（Windows / POSIX）、易碎源码行号与深层路径，以及脚本内容（`<script`、`javascript:`）。
- **Lint 的局限**：正则检查属于启发式防护，并非完整 DLP，可能漏报拆分/编码/自定义格式的敏感信息。执行 `lav promote --apply` 前请先审阅 `--dry-run` 输出，并在提交前人工检查 `.restaurant/` diff。

## 退出、导出与删除

- **退出**：从宿主移除 MCP/hook 配置即可停止接入，退出过程不上传任何数据。
- **导出**：使用 `lav export --out <abs-dir>` 将活跃卡片导出为外部目录中的 Markdown 文件（拒绝写入 `.lavatory/` 内）。
- **删除**：因为 L1 SQLite 使用短期连接与 `DELETE` 日志模式，可直接删除 `<project>/.lavatory/` 彻底清除本地记忆（不可恢复，请先按需导出）。
- **撤回公开内容**：`.restaurant/` 是普通仓库文件，通过修改或移除对应文件/重新 `promote --apply` 即可更新。
