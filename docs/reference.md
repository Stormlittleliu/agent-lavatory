# 工具、提示词、CLI 与环境变量参考（Reference）

## 1. MCP 工具契约（5 核心 + 4 可选只读历史）

### 核心文档工具（默认启用，零侵入）

| 工具 | 参数概要 | 说明与关键返回值 |
| :--- | :--- | :--- |
| **`doc_save`** | `{ key, title, body, source, expected_version, kind?, scopes?, anchors?, polarity?, recheck?, project? }` | 新建 `expected_version: 0`；替换传当前版本（相同正文+元数据为幂等 no-op）。`negative` 极性受 `NEGATIVE_UNANCHORED` 门禁约束。返回 `{ ok: true, project, doc }` |
| **`doc_read`** | `{ key, version?, project? }` | 默认读活跃版；传正整数 `version` 读历史或归档前版本。返回 `{ ok: true, project, doc, freshness }`；启用 `LAVATORY_HISTORY=1` 且含 `lavatory://` 链接时附加 `evidence` 数组 |
| **`doc_list`** | `{ query?, kind?, scope?, offset?, limit?, project? }` | 按 `key` 排序；`query` 执行大小写不敏感字面子串匹配；返回 `{ ok: true, project, projects, total, items, archived_count, archived_keys }`；每项包含 `summary`（剥离重复 H1 后 <=120 字符）、最多 12 个 `##/###` `headings`、`polarity`、`freshness_status` |
| **`doc_patch`** | `{ key, expected_version, source, old_text, new_text, project? }` | 唯一精确文本局部替换，刻意保留原有元数据与锚点哈希不变，返回 `{ ok: true, key, version, project }` |
| **`doc_archive`** | `{ key, expected_version, project? }` | 归档文档不自增版本号，状态变为 `archived`，从默认列表隐藏但按版本号可读 |

本地绑定（local mode）下，`doc_save`、`doc_patch` 与 `doc_archive` 的成功响应还会附加可选的 `handoff_view` 字段，描述 `.lavatory/HANDOFF.md` 的自动刷新结果（成功为 `{ path, refreshed }`，失败为 `{ path, refreshed: false, warning }`；注意 `lavatory refresh --json` 返回 `{ ok, path, updated, warning? }`）。

**`doc_list` 停止规则**：仅当**未加过滤**的 `doc_list({})`（无 `query`/`kind`/`scope`，`offset=0`）返回 `total=0` 时，才表示没有活跃文档（仍应检查 `archived_count` 判断是否存在归档记录）；带 `query`/`kind`/`scope` 的过滤查询返回 `total=0`、分页未完成 / `offset` 越界，或 `summary`/`headings` 未命中，均**不能**证明库为空或缺少相关记录（过滤查询 `total=0` 时应回退到未过滤的 `doc_list({})` 再判断是否存在）。复杂交接/架构任务允许进行有证据支撑的后续 `doc_list`/`doc_read` 查询；简单的 CLI 或代码检索只检查一次 `doc_list`，若没有列出的文档或标题匹配，就直接转到仓库源码。

### 只读历史工具（需 `LAVATORY_HISTORY=1`）

| 工具 | 参数概要 | 说明 |
| :--- | :--- | :--- |
| **`history_list`** | `{ host?, offset?, limit?, project? }` | 按项目列出会话摘要（含 `host`、`session_id`、`parent_session_id`、`event_count`、`first_seq`、`last_seq`） |
| **`history_timeline`** | `{ host, session_id, offset?, limit?, project? }` | 按 `seq` 升序返回统一消息与紧凑动作时间线，附 `health`（`gaps`/`truncated`/`conflicts`/`unmatched` 等） |
| **`history_action`** | `{ host, session_id, seq, offset?, limit?, project? }` | 查看某 `seq` 对应的完整工具调用参数与结果文本 |
| **`history_search`** | `{ query, host?, session_id?, offset?, limit?, project? }` | 跨会话（或按 `host`+`session_id`）字面子串检索，32 KiB 响应上限自动保护 |

## 2. 内置 MCP 工作流 Prompts

- `lavatory_catchup`：开工前 / 上下文压缩恢复冷读工作流（先看 `doc_list`，按需 `doc_read`，核对新鲜度与引用）。
- `lavatory_handoff`：结束阶段将关键增量、观察、带锚点负面判断与下一步写回交接文档（同样可作为未开启自动捕获时的手动保底机制）。
- `lavatory_r3_curate`：由宿主主会话或 Subagent 执行的 R3 语义审核与整理清单。
- `lavatory_explore`：约束大范围源码或历史检索只在 Subagent 中消化，只带回结论、观察与精确引用。
- `lavatory_onboard`：按需一次性（on-demand one-shot）项目接入与文档整理 Prompt（无文档、杂乱/冲突 Markdown、遗留 Lavatory 库或暖会话蒸馏），不安装到永久 `skills/`。

## 3. CLI 命令速查

```bash
# 本地项目与诊断
lavatory init [project]                        # 原子创建 .lavatory/（幂等）
lavatory init [project] [--write-guide [path]] # 初始化并幂等写入入口指引区块
lavatory refresh [--dir <path>] [--json]       # 从本地 SQLite 原子重建 .lavatory/HANDOFF.md
lavatory status                                # 输出本地绑定与 captureRegistered 状态 JSON
lavatory doctor [--json]                       # 透明诊断 mode/root/project/dataDir/dbs/capture/env 键名
lavatory capture <enable|disable|list> [--root <abs-dir>]
lavatory import-legacy <project> [--apply]

# 文档与锚点操作
lavatory list
lavatory read <key>
lavatory anchor <path...>                      # 计算文件 SHA-256 锚点 JSON
lavatory export <abs-new-dir>

# 宿主集成生成器与通用配置
lavatory init generic [--npx] [--enable-history] [--project <id>] [--allow-projects <id1,id2>] [--data-dir <abs-dir>]
lavatory init <antigravity|claude|codex|dsh> <abs-project-dir> <abs-new-dir> [options]

# 只读历史与受控残差运维
lavatory-history <list|timeline|action|search> ...
lavatory-residue <list|read|export|purge [--apply]> ...
```

`--write-guide [path]` 省略路径时依次查找 `AGENTS.md`、`CLAUDE.md`、`README.md`，均不存在则创建 `AGENTS.md`；路径必须位于项目根内且不能位于 `.lavatory/`。`lavatory refresh` 仅针对本地 `.lavatory/` 项目，`--json` 输出 `{ ok, path, updated }`，失败时返回 `HANDOFF_VIEW_REFRESH_FAILED`。

## 4. 关键环境变量

- `LAVATORY_ROOT`：显式锁定已初始化 `.lavatory/` 项目的绝对根目录（支持跨目录透明访问）。
- `LAVATORY_PROJECT`：未绑定本地项目时的显式逻辑项目 ID（兼容旧名 `PROJECT_DOCS_PROJECT`）。
- `LAVATORY_HOME`：外置用户归档及 `capture-roots.json` 所在目录（默认 `~/.mcp-agent-lavatory`，若仅存在旧库则兼容 `~/.project-docs-mcp`）。
- `LAVATORY_ALLOW_PROJECTS`：旧共享命名空间模式下的逗号分隔允许项目白名单。
- `LAVATORY_HISTORY`：设为 `1` 时启用 4 个只读 `history_*` MCP 工具与 `doc_read` 的 `lavatory://` 证据校验。
- `LAVATORY_CAPTURE_PROJECTS`：单项目外置模式或旧模式下允许写入 `residue.sqlite` 的项目白名单。
- `LAVATORY_TRACE`：可选绝对 `.jsonl` 路径（必须在项目目录外），记录每次 MCP 工具耗时与字节体积。

## 5. 备份/恢复与卸载恢复

- **导出（文档级）**：`lavatory export <abs-new-dir>` 仅将活跃文档导出为 Markdown 文件与 `manifest.json`（含元数据与校验和；不含 R1 残差/会话历史）；目标必须是不存在的绝对新目录，且不能位于 `.lavatory/` 或当前工作目录内。
- **本地完整备份/恢复**：在无进程写入时原样复制 `.lavatory/local/*.sqlite`（`docs.sqlite`、`residue.sqlite`）；恢复时放回同项目的 `.lavatory/local/` 后运行 `lavatory refresh` 重建 `.lavatory/HANDOFF.md`。整目录备份/还原 `.lavatory/` 时保留 `project.json` 与 `.gitignore`。
- **卸载恢复**：运行 `lavatory capture disable`，移除宿主插件 / hooks 配置项（Codex 为 `~/.codex/hooks.json`），可选删除整个 `.lavatory/`；仓库文件保持不变。若使用过 `lavatory init --write-guide`，删除入口文件中的 `<!-- lavatory:guide:start -->` … `<!-- lavatory:guide:end -->` 区块。
