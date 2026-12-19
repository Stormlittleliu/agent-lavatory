# agent-lavatory (`mcp-agent-lavatory`)

本地项目伴生文档与可选机械会话残差证据 MCP 服务：按项目保存、更新、检索和归档 Markdown 文档，并让项目持有独立于宿主生命周期的工作轨迹副本。基于 **Node.js `>= 24`**（内置 `node:sqlite`，**零原生编译依赖、零外部 API Key**）与 ESM，仅依赖 `@modelcontextprotocol/sdk` 与 `zod`。

> **核心定位**：把 Agent 易丢失的工作过程、决策、交接与可溯源轨迹留在项目内可控沉淀，不替代项目正式交付文档（`README.md`、API 参考、`docs/`）。

---

## 分段启用、非侵入与纯 MCP 保底降级

`agent-lavatory` 按**四层渐进能力**设计，保证**不启用侵入式 Hook 也能完整运转**：

| 能力层 | 开启方式 | 能力范围 | 侵入性与降级表现 |
| :--- | :--- | :--- | :--- |
| **基础层（默认 / 纯 MCP 保底）** | 仅配置 `npx -y agent-lavatory`（或 `launcher.mjs`） | 5 个 `doc_*` 工具 + `doc_list` 章节与归档投影 + 锚点新鲜度校验 + MCP `roots/list` + 4 个工作流 Prompts | **零侵入**。无需 Hook、观测器或 API Key；任意 Stdio MCP 宿主可直接运行 |
| **R1 自动残差捕获（推荐开启，Opt-in）** | `lavatory init` + `lavatory capture enable`（或宿主启用 `LAVATORY_CAPTURE_PROJECTS`） | 将允许项目的会话动作机械、脱敏、只追加写入 `residue.sqlite`（并双写至 `.lavatory/local/residue.sqlite`） | **默认关闭**。不开启不影响基础层，Agent 通过 `lavatory_handoff` 等手动维护记录 |
| **R2 只读历史与证据校验（可选）** | 设置 `LAVATORY_HISTORY=1` | 4 个只读 `history_*` 工具、`lavatory-history` CLI 与 `doc_read` 的 `lavatory://` 引用核验 | **默认关闭**。不改动任何数据库，历史文本强制作为不可信证据 |
| **R3 语义整理（宿主会话 / Subagent）** | 由宿主主会话或 Subagent 调度（支持 `lavatory_r3_curate`） | 梳理文档过期、补充证据引用与汇总上下文 | **零常驻后端模型**，由当前会话模型按需执行 |

---

## 30 秒快速开始

### 1. 作为纯 MCP 服务运行（零安装）

```bash
npx -y agent-lavatory
```

或全局安装获取 CLI 工具（`agent-lavatory`、`mcp-agent-lavatory`、`lavatory`、`lavatory-history`、`lavatory-residue`）：

```bash
npm install -g agent-lavatory
```

### 2. 为仓库开启透明的 `.lavatory/` 本地项目记忆

```bash
# 在目标仓库根目录执行一次：
lavatory init
# 可选：为本机 Antigravity / Claude Code / Codex / DSH 开启该项目的 R1 自动捕获：
lavatory capture enable
# 查看当前绑定、数据目录与环境变量状态：
lavatory doctor --json
```

### 3. 安装为四大宿主通用插件

- **Antigravity**：链接或复制本仓库至 `%USERPROFILE%\.gemini\config\plugins\mcp-agent-lavatory`（macOS/Linux：`~/.gemini/config/plugins/mcp-agent-lavatory`）。
- **Claude Code**：`claude --plugin-dir /path/to/mcp-agent-lavatory` 或 `/plugin install mcp-agent-lavatory --marketplace Stormlittleliu/mcp-agent-lavatory`。
- **Codex**：`codex plugin marketplace add /path/to/mcp-agent-lavatory` 后执行 `codex plugin add mcp-agent-lavatory`（R1 hooks 需另行参考 `docs/hosts.md` 安装到 `~/.codex/hooks.json`）。
- **DSH**：`dsh plugin --profile <name> add agent-lavatory`。

详细多宿主说明与单项目隔离生成器（`lavatory init <host>`）见 [docs/hosts.md](docs/hosts.md)。

---

## 兼容性矩阵（Compatibility Matrix）

### 操作系统（OS）

| OS | 状态 | 说明 |
| :--- | :--- | :--- |
| **Windows** | **Verified** | 全套测试通过；仅跳过 1 个仅 POSIX 测试（full test suite passes except 1 POSIX-only skipped）。 |
| **Linux** | **Unverified** | 本构建宿主无 DockerEngine/Hyper-V，需在 Linux 主机或 CI 上验证。 |
| **macOS** | **Unverified** | 尚未在 macOS 宿主验证。 |

### 能力层级（Capability Tiers）

| 层级 | 状态 | 说明 |
| :--- | :--- | :--- |
| **Core 5-tool MCP** | **Verified** | 零 Hook、通用 stdio；仅配置 `npx -y agent-lavatory` 或 `launcher.mjs` 即可使用 5 个 `doc_*` 工具。 |
| **No-Plugin Fallback** | **Verified** | 本地 MCP 写入自动刷新 `.lavatory/HANDOFF.md`；支持 `lavatory refresh` 与可选的 `lavatory init --write-guide [path]` 入口指引。 |
| **Optional R1 Capture / R2 History** | **Opt-in（按宿主）** | 需显式开启 `lavatory capture enable`（R1）与 `LAVATORY_HISTORY=1`（R2）。真实 `/compact` 恢复与远程 marketplace 安装在本构建**未验证（Unverified）**。 |

---

## 60–120 秒跨会话演练

1. 在项目根运行 `lavatory init`（可选 `lavatory init --write-guide [path]`），再运行 `lavatory doctor --json` 确认 `mode: "local"`、项目根与数据目录。
2. 会话 A 通过 MCP `doc_save` 保存 `decision` / `handoff` 文档；本地绑定下写入会自动刷新 `.lavatory/HANDOFF.md`。
3. 会话 B 有 MCP 时用 `doc_list` → `doc_read` 恢复活跃决策与理由，并按返回的 `freshness` 校验锚点是否过期；无插件时直接读取 `.lavatory/HANDOFF.md` 快照接手（快照为只读派生数据，不可反向导入；必要时用 `lavatory refresh` 重建）。

---

## 仓库目录结构（模块化组织 + 向后兼容根入口）

```text
src/
├── core/       # store.mjs, patch.mjs, freshness.mjs, project.mjs, local-project.mjs, handoff-view.mjs
├── mcp/        # launcher.mjs, server.mjs, roots.mjs, tools.mjs, prompts-mcp.mjs
├── history/    # history-{public,project,query,search,evidence,mcp,cli}.mjs
├── capture/    # residue{,-schema,-retention,-cli}.mjs, local-{capture,capture-registry,import}.mjs
├── cli/        # cli.mjs (含 doctor), init-cli.mjs
└── hosts/      # {antigravity,claude,codex}-residue-hook.mjs, dsh-plugin.mjs, build-*.mjs
docs/           # architecture.md, hosts.md, reference.md
scripts/        # sync-host-assets.mjs (SSOT 一致性检查与同步)
*.mjs (根目录)  # 保持 0.8.x 完全向后兼容的薄入口 shim
```

---

## 延伸阅读

- [架构与记忆模型](docs/architecture.md)：第 7 条原则、三大资产边界、透明 `.lavatory/` 绑定契约、`doc_list` 读取止损规则与 `NEGATIVE_UNANCHORED` 不对称治理。
- [多宿主接入指南](docs/hosts.md)：Antigravity、Claude Code、Codex、DSH 通用插件与独立 bundle 配置、R1 Opt-in 与遗留迁移。
- [工具、CLI 与环境变量参考](docs/reference.md)：9 个 MCP 工具输入输出契约、4 个工作流 Prompts、`lavatory doctor` 与 CLI 全集。

## 隐私、Git 边界、备份/恢复与卸载

- **本地明文存储与 Git 边界**：数据位于项目 `.lavatory/local/` 的 SQLite（`docs.sqlite`、`residue.sqlite`）中，请妥善保护工作区与 `LAVATORY_HOME` 权限；`.lavatory/.gitignore` 固定为 `*`，干净 clone 不含任何私有 lavatory 数据，除非显式导出或共享。
- **备份/恢复**：运行 `lavatory export <abs-new-dir>` 将活跃文档导出为 Markdown + `manifest.json`（不含 R1 残差/会话历史）；需要完整本地状态时，在无进程写入（空闲）期间原样复制 `.lavatory/local/*.sqlite`，恢复时放回同一目录并运行 `lavatory refresh` 重建 `HANDOFF.md`。
- **卸载与恢复**：运行 `lavatory capture disable` 注销自动捕获，移除宿主插件 / hooks 条目，之后可选删除整个 `.lavatory/`（仓库文件保持不变）；若曾执行 `--write-guide`，同时移除入口文件中 `<!-- lavatory:guide:start -->` 与 `<!-- lavatory:guide:end -->` 之间的区块。
- **不强制拦截宿主**：工具调用与否取决于宿主和模型策略；R1 正则脱敏尽力过滤已知密钥与推理字段，但不替代权限隔离。
- **开发与校验**：运行 `npm test` 执行全套单元测试与集成契约测试；运行 `node scripts/sync-host-assets.mjs --check` 校验跨宿主规则与清单同步。
