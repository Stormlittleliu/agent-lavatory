# 宿主接入与路线图

Agent Lavatory v0.3 采用「**Tier-0 零 MCP 纯下沉优先、轻钩子补充、Tier-1 MCP 可选**」的接入策略。前置仅需 **Node.js `>= 22.13`**。

## 1. Tier-0（默认主推荐）：零 MCP 纯下沉 + 软拦截

任意能执行 shell 命令的 Coding Agent（Antigravity、Claude Code、Codex、DSH、Cursor 等）直接以 Tier-0 作为基线即可获得 **真正 0 Turn-0 schema 税**——完全不受 Antigravity 懒加载 MCP schema 读取开销与 Claude Code / Codex eager MCP 前缀税影响：

```sh
npm install -g agent-lavatory
lavatory init
```

- 微型库（`<= 6` 卡、正文 `<= 2500` 字符、渲染 `<= 48` 行且 `<= 3200` 字符）直接读 `.lavatory/HANDOFF.md` 即可拿全正文（0 次额外读调用）
- 首选 1-call 排除层读：`node .lavatory/tools/lav.mjs read --all --exclude-domain <d1,d2>`
- 冷启动 1-shot 建库提示词：`node .lavatory/tools/lav.mjs onboard-prompt`
- 1-call 原子批量写入：`node .lavatory/tools/lav.mjs apply --stdin`
- 0-LLM 健康检查：`node .lavatory/tools/lav.mjs audit [--stale-days <n>]`
- 查看读命令：`node .lavatory/tools/lav.mjs --help`
- 查看写命令：`node .lavatory/tools/lav.mjs help write`
- `.lavatory/tools/lav.mjs` 仅是一个 **4 行（`248B`，`<= 250B`）自解释转发薄垫片**，真正的零依赖引擎隔离在 `.lavatory/.internal/lav-engine.mjs`（约 `103KB`），项目元数据存入 SQLite `project_meta` 表（`.internal/` 无 `project.json`），误读工具文件不会撑爆上下文。

### 无 shell 降级形态

若当前环境不允许执行命令：

- **读**：直接读取 `.lavatory/HANDOFF.md`（1 屏交接快照）或 `.restaurant/MENU.md`（仅当公开菜单存在时）。
- **写**：将待整理草稿投递到 `.lavatory/inbox/<name>.md`，下次有 shell 的会话用 `lav inbox list|read|clear` 消化入库。

## 2. Tier-1（可选）：stdio MCP（Option A `--mode readonly`）

若工作流**无 shell 权限或偏好结构化 MCP 工具**，可按需挂载 `agent-lavatory` MCP 服务。随包插件 `mcp_config.json` / `.mcp.json` / `dsh-bundle.patch.yml` 均默认采用 **Option A（`--mode readonly`）**（四宿主配置完全一致），所有工具返回 **1 条紧凑纯文本 payload**（消除双份 pretty JSON 冗余体积）：

- **`--mode readonly`**（可选默认，零 Turn-0 写 schema 税）：仅暴露 3 个只读工具——`lav_map`、`lav_search`、`lav_read`。日常写入推荐走 `node .lavatory/tools/lav.mjs apply --stdin`。
- **`--mode full`**（显式开启）：暴露全部 5 个工具——在只读基础上增加 `lav_write` 与 `lav_focus`。

```json
{
  "mcpServers": {
    "agent-lavatory": {
      "command": "npx",
      "args": ["-y", "agent-lavatory", "--mode", "readonly"]
    }
  }
}
```

将 `--mode` 改为 `full` 即可开启维护写入。完整工具参数见 [参考手册](reference.md)。

## 3. 宿主特性与诚实矩阵（Host Specificity Matrix）

不同宿主的插件与钩子能力差异巨大；v0.3 不再虚构通用 hook 能力，而是按真实机制最小化常驻税：

| 宿主 | Tier-0 基线 vs Tier-1 可选 MCP | 规则 / 技能前缀 | 卫生拦截机制 |
| :--- | :--- | :--- | :--- |
| **Antigravity** | **Tier-0 主推荐**（0 schema 税，规避懒加载 schema-read 开销）；Tier-1 可选懒加载 `--mode readonly` MCP | 超精简 `plugin/rules/AGENTS.md`（`<= 220` 字符 / 3 行） | 窄匹配 `PreToolUse`：`write_file\|Write\|create_file\|save_file`（exit-0 软提醒，带每会话 1 次冷却） |
| **Claude Code** | **Tier-0 主推荐**（规避 eager MCP 前缀税）；Tier-1 可选 `--mode readonly` MCP | 按需触发技能，不塞大段常驻规则 | 窄匹配 `PreToolUse`：`Write\|Edit`（exit-0 软提醒，带每会话 1 次冷却） |
| **Codex** | **Tier-0 主推荐**（规避 eager MCP 前缀税）；Tier-1 可选 `--mode readonly` MCP | 无虚假 hook 声明 | 上游已移除 `plugin_hooks`——**诚实依赖纯静态无损回退**（`HANDOFF.md` + `tools/lav.mjs` + `.restaurant/`） |
| **DSH（Phase 2）** | 原生 Cordis 集成；`plugin/dsh-bundle.patch.yml` 亦默认 `--mode readonly`（四宿主一致） | 工作区感知动态技能（无 `.lavatory/` 时 **0 token 税**） | 原生 Cordis 进程内拦截（**0 spawn**） |

> `./plugin` 目录现已 **100% 自包含**——`PreToolUse` 软提醒脚本位于 `plugin/hooks/md-nudge.mjs`，零 `../src/` 越界引用（`src/hooks/md-nudge.mjs` 仅保留为 2 行转发器）。它对白名单外的过程性 `.md` 文件（如散落在根目录的 `PLAN.md`、`TODO.md`、`NOTES.md`）仅发出 **exit-0** 提醒，引导改存 `.lavatory/`，**绝不阻断**任何工具调用；白名单内的正式交付物（`README.md`、`docs/**`、`.restaurant/**`、`.lavatory/inbox/**`）静默放行。当 hook payload 提供会话/对话 ID 时，同一 `workspace + session` 最多提醒 **1 次**（冷却标记写入 OS 临时目录；可通过 `LAVATORY_NUDGE_NO_COOLDOWN=1` 绕过）。

## 4. Phase 2 路线图：DSH 原生 Cordis 双插件拆分

面向 DeepSeek Harness（DSH）的原生 Cordis 集成将在 **Phase 2** 按两半场拆分落地：

1. **Read & Hygiene 插件**：零税只读访问 `.restaurant/` / `HANDOFF.md` / L1 只读接口，并提供 exit-0 `.md` 软提醒。
2. **Maintain 插件**：按需启用 gated SQLite 写入、`focus` 覆写与确定性 `promote`。

## 5. 关于 v0.2.x 旧宿主集成

v0.2.1 中的四宿主重型生成器（`docs/hosts/*.md`）、R1 多宿主会话采集 hooks、`history_*` 取证工具与离线 zip bundle 均已从 v0.3 主线移除。如需查看或继续使用旧版本，请检出 Git 标签 `0.2.1`。
