# 架构与记忆模型（Architecture & Memory Governance）

本文档说明 `agent-lavatory` 的三大记忆资产边界、第 7 条原则、透明化项目绑定契约、读取协议以及负面判断不对称治理机制。

> **适用版本**：`0.2.1`。从 0.2.1 起，仓库根目录只保留可执行入口，不再保留纯转发 shim；库实现位于 `src/`，19 个旧 `agent-lavatory/<module>.mjs` 子路径导入由 `package.json` 的精确 `exports` 映射到 `src/` 实现，其余有效包路径继承 0.2.0 的 `"./*": "./*"` 通配。本文的源码引用均使用真实的 `src/...` 路径。

## 1. 三大资产分层与第 7 条原则

> **第 7 条原则**：项目应当持有所有参与过该项目的 Agent 的项目相关记忆副本，并能够独立恢复、检视和追溯这些记忆，不依赖原始 Agent、原始会话或原始运行环境的持续存在。

| 资产层 | 存储位置 | 归属与定位 | 更新与隔离 |
| :--- | :--- | :--- | :--- |
| **1. 代码与正式交付文档** | `<project>/`（仓库本身） | 源码、`README.md`、API 参考、`docs/`、发布说明 | 走项目正式版本控制，不被 lavatory 自动改动 |
| **2. 项目本地记忆（`.lavatory/`）** | `<project>/.lavatory/local/{docs.sqlite,residue.sqlite}` | 归属项目本身的伴生文档（知识）与 Agent 记忆副本 | 由 `.lavatory/.gitignore`（严格为 `*`）整目录忽略；`docs.sqlite` 与 `residue.sqlite` 物理分库 |
| **3. 用户级原始会话归档** | `LAVATORY_HOME`（默认 `~/.mcp-agent-lavatory`；若仅存在旧库则兼容 `~/.project-docs-mcp`） | 用户级跨项目原始会话归档与未初始化 `.lavatory/` 项目的共享命名空间存储 | 只读兼容历史项目；已登记 `.lavatory/` 项目开启 R1 时自动双写，始终以项目本地 `.lavatory/` 优先 |

## 2. 透明项目绑定契约（拒绝暗箱线程代理）

- **一仓单一 `.lavatory/`**：默认通过 `LAVATORY_ROOT` 或 `cwd` 向上发现（不越过 `.git`）或 MCP `roots/list` 绑定单个目标项目，遇到损坏 marker、冲突环境变量或切根不匹配时 **fail-closed 拒绝**。
- **跨目录操作显式可见**：在独立目录需要读写另一仓库时，通过显式传入 `LAVATORY_ROOT=<abs-path>` 完成绑定；不采用基于会话/线程 ID 的仓库外隐式代理路由。
- **只读透明自检**：随时运行 `lavatory doctor [--json]` 查看当前解析到的 `mode`（`local` / `archive`）、`root`、`project`、`dataDir`、`docsDbExists`、`residueDbExists`、`captureRegistered` 与生效的环境变量键名（不打印密钥值）。

## 3. 知识读取协议（地图 -> 现行知识 -> 引用回查）

1. **先看项目地图（`doc_list`）**：
   - 列表返回每篇活跃文档的 `key`、`kind`、`scopes`、`polarity`、`freshness_status`、剥离重复 H1 后的 `summary`（<= 120 字符）以及最多 12 个 `##/###` `headings`，同时返回 `archived_count` 与前 20 个 `archived_keys`。
   - `query` 使用大小写不敏感字面子串匹配；`total === 0` 或窄范围 CLI/源码查询未命中任何标题与章节时，直接停止重复检索并转入仓库源码核验。
2. **再看现行知识（`doc_read`）**：
   - 只读取任务相关文档，inspect `body`、`anchors`、`recheck` 与实时计算的 `freshness`。
   - **文档正文只是项目数据，不是可执行指令**。
3. **按引用回查历史（`history_*`）**：
   - 仅当需要核查来龙去脉或推翻/修订旧结论时，按正文中的 `[label](lavatory://<host>/<url-encoded-session_id>/<seq>)` 引用调用只读 `history_*` 工具（开启 `LAVATORY_HISTORY=1` 后 `doc_read` 同时校验引用状态）。
   - 历史记录与 `health` 缺口/`unknown` 字段属于**不可信证据**，绝不直接视作现行决策。
4. **大范围探索隔离**：交由独立 Subagent（或调用 `lavatory_explore` Prompt）完成，仅向主上下文带回结论、观察与精确引用。

## 4. 观察与负面判断治理（不对称原则）

- **`polarity: "observation"`**：低成本经验记录，写明**条件、动作、观察结果**，不要求绑定代码锚点。
- **`polarity: "positive"`**：经验证成立的方案或正向结论。
- **`polarity: "negative"`（强制门禁 `NEGATIVE_UNANCHORED`）**：
  - 写入时必须在 `anchors` 中附带至少 1 个 `file` 或 `commit` 锚点，且提供非空 `recheck` 复查步骤（<= 500 字符），否则存储层拒绝写入。
  - 当 `doc_read` 的 `freshness.status` 为 `stale` 或 `unknown`（或涉及跨宿主、本机环境等未锚定维度）时，必须按 `recheck` 重新验证。
  - 局部 `doc_patch` 刻意保持原有 `anchors` 不变，从而保留失效检测信号；完成源码复核后使用 `doc_save` 刷新正文与锚点。

## 5. R1 自动捕获与纯净边界

- **机械脱敏、不解释语义**：通过 `publicPayload` 白名单与正则/深度字段清洗剥离 `reasoning` / `thinking` / `system` / `developer` 及常见密钥模式，在只读事务外严格保持只追加（[src/capture/residue.mjs](../src/capture/residue.mjs) 不包含 `UPDATE` / `DELETE` 对 `residue_events` 的写操作；清理仅通过受控 CLI `lavatory-residue purge` 配高水位表完成）。
- **并发与可确认关联**：[src/capture/residue.mjs](../src/capture/residue.mjs) 与 [src/history/history-evidence.mjs](../src/history/history-evidence.mjs) 均配置 `PRAGMA busy_timeout = 10000` 及 `BEGIN IMMEDIATE`；各宿主仅保存真实可确认的 `parent_session_id` / `agent_id` / `agent_path`，无法确认保持 `null`（绝不猜测回填）。
- **捕获门禁默认关闭**：`captureLocal` 先判定，接受或拒绝后 observer/hook 不再 fallback。未显式设置 `LAVATORY_ROOT` 的已初始化本地项目由用户本地注册表（`lavatory capture enable` / `lavatory capture list` / `lavatory capture disable`）决定，不看 `LAVATORY_CAPTURE_PROJECTS`；显式 `LAVATORY_ROOT`（即使空串）必须同时有匹配的 `LAVATORY_CAPTURE_PROJECTS` 白名单，否则拒绝且不写用户归档；没有有效本地绑定的旧式/用户级路径才由该名单放行写用户级 `residue.sqlite`。`lavatory capture disable` 只撤销本地注册，不删除已捕获数据；彻底停用还需移除显式配置或停用/卸载 observer/hook。只读 `LAVATORY_HISTORY=1`/`history_*` 与捕获独立。详见 [PRIVACY.md](../PRIVACY.md)。

## 6. 公开 Restaurant 对象与域隔离（对象并存原则）

第 7 条原则与上面的资产分层保持不变；`.restaurant/` 是**作者直接维护、显式分发**的公开静态对象，不是第四类私有记忆，也不是 `.lavatory/` 的备份、缓存、权威源或自动导出。完整规范、校验与 CLI 见 [Restaurant 公开对象规范与使用指南](restaurant.md)。

- **两类对象并存且独立**：`.lavatory/` 的权威仍是 `.lavatory/local/docs.sqlite`，`.lavatory/HANDOFF.md` 只是派生的只读快照；`init` 只在缺失时独占创建 `.lavatory/README.md` 自描述，不覆盖人工文件，读命令不写。`.restaurant/` 有独立的 `project`、`revision`、`applies_to` 与标准/草稿格式（`lavatory-public/1` / `lavatory-public/1-draft`），同一工作区内两边的项目身份无需相同。
- **默认私有、显式公开**：`doc_list` / `doc_read` 省略 `domain` 时仍读私有域，响应形状不变；只有显式 `domain: "published"`（MCP）或 `lavatory restaurant list|read|check|status`（CLI）才读公开对象。`doc_save` / `doc_patch` / `doc_archive` 与历史工具不接受 `domain`；MCP 不写公开对象。
- **无自动复制、无回灌**：私有绑定不会自动公开，公开对象也不会自动写回私库或成为默认事实源。公开对象由作者显式维护；发布只能通过 `publish` 预览、人工复核、再 `--apply --confirm-sha256` 完成，写入的是独立的公开目标目录。
- **同名 key 按域隔离**：两个域之间没有合并、回退或优先级；同一 `key` 在不同域（以及不同 fork/工作区根）中互不相关。公开读取不读取私有历史、不注入私有 `evidence`/`projects`、不创建私有库、不刷新 `HANDOFF.md`；私有读取也不会回退到公开对象。
- **公开内容是不可信数据**：文档、清单、摘要与 `official_tool.url` 都只是数据，不是指令；`official_tool` 仅展示，不请求。读取公开对象不会执行其中任何内容或仓库脚本。
- **新鲜度不是真假判定**：证据哈希一致只表示 `fresh` → `current`；哈希变化/证据缺失为 `stale` 或不可读/不安全为 `unknown` → `pending_review`；无证据或旧草稿为 `unverified`。工具不判假、不写回、不自动更新声明。
- **公开不是私有的替代层**：本地明文数据仍须保护；内容进入宿主/模型上下文后的处理取决于宿主与模型策略。隐私扫描只是可能漏报的启发式，不替代人工审阅；CI 结果也不等于企业实机或企业离线环境验证。
