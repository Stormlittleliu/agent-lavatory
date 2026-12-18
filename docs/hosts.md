# 多宿主接入指南（Host Integration Guide）

`mcp-agent-lavatory` 同时支持**纯 MCP 零侵入保底形态**与 **四大宿主通用插件 + 可选 R1 自动捕获形态**，前置仅需 **Node.js `>= 24`**（内置 `node:sqlite`，零原生编译与模型密钥依赖）。

## 1. 四宿主能力总览

> **验证状态**：Windows 已验证；Linux / macOS 未验证。Core 5-tool MCP 为零 Hook 通用 stdio；R1/R2 均为可选 Opt-in，默认关闭。真实 `/compact` 恢复未验证；远程 marketplace 安装未验证，Claude Code 本地 `--plugin-dir` 为已验证路径（Windows）。

| 宿主 | Core 5-tool MCP（通用 stdio） | 插件安装（本地加载 vs 远程 marketplace） | 可选 R1 捕获 / R2 历史（Opt-in） | 单项目显式生成器 |
| :--- | :--- | :--- | :--- | :--- |
| **Antigravity** | 支持：`mcp_config.json` -> `npx -y mcp-agent-lavatory` | 本地链接/复制仓库至 `.gemini/config/plugins/mcp-agent-lavatory`（Windows 已验证） | R1：`hooks.json` -> `antigravity-residue-hook.mjs`；R2：`LAVATORY_HISTORY=1`；默认关闭 | `lavatory init antigravity <proj> <out>` |
| **Claude Code** | 支持：`.mcp.json` -> `npx -y mcp-agent-lavatory` | 本地 `claude --plugin-dir <repo>`（Windows 已验证）；远程 `/plugin install mcp-agent-lavatory --marketplace Stormlittleliu/mcp-agent-lavatory`（**未验证**） | R1：`hooks/hooks.json` -> `claude-residue-hook.mjs`；R2：`LAVATORY_HISTORY=1`；默认关闭 | `lavatory init claude <proj> <out>` |
| **Codex** | 支持：`.mcp.json` | 本地 `codex plugin marketplace add <repo>` + `codex plugin add mcp-agent-lavatory`（宿主命令未单独验证） | R1：需合并到用户级 `~/.codex/hooks.json` 并指向标准 `codex-residue-hook.mjs`；R2：`LAVATORY_HISTORY=1`；默认关闭 | `lavatory init codex <proj> <out>` / `lavatory init codex [--node] [--repo]` |
| **DSH** | 支持：`dsh-bundle.patch.yml` | `dsh plugin --profile <name> add mcp-agent-lavatory`（宿主命令未单独验证） | R1：`dsh-residue-observer/`（Cordis `session/event` observer）；R2：`LAVATORY_HISTORY=1`；默认关闭 | `lavatory init dsh <proj> <out>` |

> 通用纯 MCP 宿主：执行 `lavatory init generic --npx [--enable-history]` 生成标准 `mcpServers` JSON 片段；或使用显式绝对路径模式 `lavatory init generic` 配合 `LAVATORY_ROOT=<abs-path>`。

## 2. 无插件降级路径（`.lavatory/HANDOFF.md`）

- `lavatory init --write-guide [path]`：在项目入口文件幂等写入/更新 `<!-- lavatory:guide:start -->` … `<!-- lavatory:guide:end -->` 指引区块；省略 `[path]` 时依次查找 `AGENTS.md`、`CLAUDE.md`、`README.md`，均不存在则创建 `AGENTS.md`。路径必须位于项目根内且不能位于 `.lavatory/`。
- `lavatory refresh [--dir <path>] [--json]`：从本地 SQLite 原子重建 `.lavatory/HANDOFF.md`（只读派生快照，不可反向导入；失败返回 `HANDOFF_VIEW_REFRESH_FAILED`）。
- `.lavatory/HANDOFF.md`：本地项目绑定下的 MCP 写入后自动刷新（刷新失败不阻塞文档写入，但会在结果中返回 warning），包含活跃文档索引、`decision`/`handoff` 摘要与恢复命令，供无插件会话读取。
- **入口指针**：如果未通过 `--write-guide` 写入入口指引，跳过 `.gitignore` 或点目录（dot-dir）的宿主可能不会自动发现 `.lavatory/`；请用 `--write-guide` 在入口文件放置指针，或显式将 `.lavatory/HANDOFF.md` 加入读取路径。

## 3. 项目初始化与开启多项目 R1 双写

1. **在目标项目根初始化 `.lavatory/`**（无需 Git，幂等）：
   ```bash
   lavatory init
   ```
2. **开启本机四宿主统一 R1 自动捕获注册**（写入 `<LAVATORY_HOME>/capture-roots.json`）：
   ```bash
   lavatory capture enable
   lavatory doctor --json
   ```
   停用或查看已登记项目：
   ```bash
   lavatory capture disable
   lavatory capture list
   ```
3. **仅在未开启注册表或使用单项目外置 bundle 时**：可通过 `LAVATORY_ROOT=<abs-dir>` + `LAVATORY_CAPTURE_PROJECTS=<id1,id2>` 锁定单项目门禁。

## 4. Codex 用户级 Hooks 说明

- Codex 的 `.codex-plugin/plugin.json` 不直接执行 `type: "command"` hooks。若需启用 Codex R1 自动捕获，请运行 `lavatory init codex` 将生成的 command hooks 合并到 `~/.codex/hooks.json`（保留原有 `notify` 配置），并在 Codex `/hooks` 界面审查信任。
- 请勿直接将 `~/.codex/config.toml` 或 `~/.codex/hooks.json` 指向仓库外自建的线程代理脚本；标准入口始终为包根目录的 `launcher.mjs` 与 `codex-residue-hook.mjs`（由根 shim 转发至 `src/`）。

## 5. 存量项目升级、迁移与资产同步

- **从旧版共享命名空间无损迁入 `.lavatory/`**：
  ```bash
  lavatory init
  lavatory import-legacy <source_project>          # 只读预检
  lavatory import-legacy <source_project> --apply  # 事务性幂等导入
  ```
- **维护仓库共享资产（Skills / Rules / Manifests）**：以根目录 `rules/AGENTS.md`、`skills/lavatory-workflow/SKILL.md`、`assets/logo.svg`、`plugin.json`、`mcp_config.json` 为唯一事实源：
  ```bash
  node scripts/sync-host-assets.mjs --check
  node scripts/sync-host-assets.mjs --write
  ```
