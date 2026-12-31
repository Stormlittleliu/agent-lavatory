# 宿主能力与反馈矩阵

适用 **`0.4.2`**。下表区分「主动读写」「被动提醒」「反馈注入与模型消费」以及当前验证状态，方便按宿主选择接入方式。项目本地记忆安装见 [Agent 安装手册](install-agent.md)（仅安装本地记忆，不改 MCP/Hook）。

## 1. 宿主能力矩阵

| 宿主 | 主动读写通道 | 可选被动提醒 | 反馈注入 / 模型消费 | 当前验证状态 | 接入边界与限制 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Codex** | Tier-0（`.lavatory/HANDOFF.md` + 薄垫片/CLI + `.restaurant/`）；可选隔离只读 MCP | 无原生插件 hook | 无 | 隔离只读 MCP 实测通过 | 通过 `codex mcp add --env` 显式透传 `LAVATORY_WORKSPACE` / `LAVATORY_MODE`；单项目固定根。 |
| **DSH（可选）** | Tier-0；随包只读 MCP（需 `LAVATORY_MCP=1` 或存在 `.lavatory/views/`），固定单根 | `shadow`、`prefetch`、`hitNotice` 默认关闭。工作区路径须为绝对路径，同时开启 `shadow: true` 和 `hitNotice: true` 才有命中提示。 | **无（零注入）**；未向模型回传提示或卡片正文 | 隔离只读 MCP 及插件 `add`/`list`/`remove`/`list` 数据保留实测通过 | 仅统计单个工作区。命中时仅向 TTY 的 `stderr` 写一行固定提示，每个 `apply` 实例最多一次，不含路径、卡片键名或正文。不注入上下文，命中不代表模型采纳。详见 [DSH 生态接入指南](dsh.md)。 |
| **Claude Code** | Tier-0 或可选本地只读 MCP | `PreToolUse` 软提醒（`plugin/hooks/md-nudge.mjs`），**默认关闭**，需显式设置 `LAVATORY_MD_NUDGE=1` | 开启时对高置信临时 `.md` 返回可忽略的 `jot` 一行普通笔记提示（`exit 0` 不阻断）；已在本地模拟模型端点中确认提示进入 stream 与下次请求，真实真人/付费模型消费未验证 | 插件与 marketplace 严格校验通过；Windows Claude Code `2.1.300` 实际 `--plugin-dir` 真实 `PreToolUse` + `scripts/verify-claude-local.mjs` 固定本地模拟模型端点（非真人/付费模型）实测默认 off `debug-notes.md` 不提示、开启 `debug-notes.md` stream 与下次请求收到提醒、开启 `README.md` 不提示，三次写入均成功 | 仅匹配 `write\|create\|save` 类工具名，不覆盖 shell 重定向；无状态，按规范 `realpath` 边界不跨项目。 |
| **Antigravity（AGY）** | Tier-0 或可选本地只读 MCP | 专用插件包内的原生 `PostToolUse` 软提醒，**默认关闭**，需显式设置 `LAVATORY_MD_NUDGE=1` | **不承诺任何上下文或规则注入**；仅在成功写入临时 `.md` 且结果非空时附加一行并保留原文（旧 pre `reason` 不等于模型收到）；Windows CLI `1.6.6` 已实测 `write_file` 模型逐字收到提示且正式 `README-*.md` 静默，桌面与全宿主未验证 | 专用插件包严格校验通过；Windows CLI `1.6.6` `--no-server` 已实测双单根会话 `lav_map` 与真实 `write_file` `PostToolUse` 软提醒（仅确认 CLI 链，不宣称桌面或全宿主） | 普通共享 `plugin/` 非严格 AGY 目录，须用 `scripts/verify-optional-hosts.mjs --agy-out` 生成并校验专用包；专用 `plugin/mcp_config.json` 增加 `--client-root`（保持 `--mode readonly`）。 |

## 2. 验证口径说明

- **实测通过**：已在目标宿主隔离环境中验证对应路径（当前限 Codex / DSH 只读 MCP、DSH 插件增删数据保留与 Windows AGY CLI `1.6.6` `--no-server` 双单根会话 `lav_map` 及 `write_file` `PostToolUse` 软提醒；Claude Code 另有本地模拟模型端点 `PreToolUse` 实测）。
- **本地模拟端点实测**：Windows Claude Code `2.1.300` 实际 `--plugin-dir` + `scripts/verify-claude-local.mjs` 固定本地模拟模型端点（非真人/付费模型），仅验证 hook 触发、消息传递与写入不阻断，不代表真人/付费模型行为。
- **校验/模拟通过**：插件包结构通过宿主校验器，或 hook 脚本通过本地单元测试；不代表真实宿主生命周期已验证。
- **未验证**：AGY 桌面及其他未列宿主真实 hook 未验；DSH 仍为影子观察（非注入）；尚无真实真人/付费模型下提示被采纳的闭环证据。

## 3. 默认行为与使用限制

- **默认安全与按需开启**：`plugin/hooks/md-nudge.mjs` 默认关闭，必须显式设置 `LAVATORY_MD_NUDGE=1`（精确字符串 `1`）才生效；脚本无状态，不写临时冷却标记。
- **提示语义**：仅命中高置信临时 `.md`（如 `PLAN.md`、`TODO.md`、`SCRATCH.md`、`NOTES.md`、`HANDOFF.md`、`debug-notes.md`、`session-notes.md`、`task_plan.md` 等，不含正式文档与受控目录）时，给出简短、可忽略的一行普通笔记 `jot` 提示，不阻断写入、不覆写文件、不跨项目或符号链接边界。
- **不夸大观察计数**：DSH 原生插件若显式开启 `shadow: true`，其本地计数仅表示事件观察或快照匹配，不代表模型已看到或采纳任何卡片。
- **跨宿主安装、升级与 MCP 固定根**：详见 [宿主接入与兼容矩阵](hosts.md) 与 [参考手册](reference.md)。
