# Contributing

感谢参与 `agent-lavatory` 贡献。本文档面向本次目标版本 `0.4.2`（固定安装 `npm install -g agent-lavatory@0.4.2`，保留本地 `.tgz` 与历史对比）；历史版本保留在 Git 历史与标签。

## 环境要求

运行时与开发门槛分开：

- **运行时（离线本地安装 CLI / 日常使用）**：Node.js `>= 24.15.0`（内置无旗标 `node:sqlite` 且必须包含 FTS5）与 Git；项目本地安装固定命令为 `lavatory setup --workspace "<现存Git根绝对路径>" --json`（可信源码可用 `node src/cli/cli.mjs` 代替 `lavatory`），仅安装项目本地记忆，已存在时严格核验不覆盖，旧库需另行备份升级，不修改 MCP 或 Hook。Node `22.13.0` 官方 Windows 构建不含 FTS5，实测 `init` 失败并返回 `SQLITE_FTS5_UNAVAILABLE`（拒绝且不落盘），需先停写并备份整个 `.lavatory/`，升级到 Node.js >= 24.15.0 官方构建后用本地已安装的 `lavatory init` 重试。若项目内已下沉引擎版本高于当前 CLI，`init` 返回 `ENGINE_DOWNGRADE_BLOCKED` 拒绝静默降级。无原生编译工具链依赖，无需外部 API Key，已安装 CLI/薄垫片离线运行。
- **开发与完整测试**：Node.js `24+`（最低运行时 `24.15.0`）与 Git。Git 供部分测试与仓库流程使用；CI 在 Linux、macOS、Windows 上用 Node 24 跑开发矩阵，并在最低运行时版本 `24.15.0` 上做真实打包安装验收。`init` 即使不加 `--force` 也会刷新生成的内部引擎与薄垫片，升级测试前先停写备份；`doctor --json` 的 `ok:true` 只表示诊断成功，需核对各字段。
- 支持 Linux、macOS 与 Windows；请按本机 shell 调整命令写法。

## 本地检查

在干净克隆中提交 PR 前请依次运行：

```sh
npm ci
node scripts/sync-host-assets.mjs --check
npm test
npm pack --dry-run
```

真实安装包验收只使用仓库外的临时 prefix，不得写入真实项目记忆（`.lavatory/`）：

```sh
npm pack
npm install --prefix <temp-prefix> --no-audit --no-fund <tarball-path>
node scripts/verify-installed.mjs <temp-prefix>
```

- 最后一条即 CI 使用的 `scripts/verify-installed.mjs` 路径：验证已安装的 `lavatory` 与 `agent-lavatory` 入口、版本、默认只读 MCP/DSH 声明，以及临时工作区中的 init、`doctor --json`、读写、冲突保护与项目文件边界。
- `npm test` 运行 `node --test "test/**/*.test.mjs"` 测试套件（保持全量）。

### 测试分组与 CI 矩阵

`scripts/test-groups.mjs` 维护唯一的文件级测试分组表（与模块归属正交），仅使用 Node 内置模块，独立自校验测试 `scripts/test-groups.test.mjs` 不进入 `npm test`，由 CI 显式执行 `node --test scripts/test-groups.test.mjs`。

- **分档原则**：
  - `S`：含并发写入、故障注入/恢复、Worker 退出等重点用例的文件（不是冒烟）。
  - `A`：跨组件集成与行为（含模拟宿主）。
  - `B`：逻辑策略（`ci` 策略仅选其中 `hosts/` 文件）。
  - `C`：轻量格式与冒烟。
  - `D`：静态与元数据。
  - `R`：评测工具自身测试，不证明 Agent 效果（`test/bench/`，仅在 `full` 或显式点选时执行）。
  - `X` 是运行状态而非等级，不可作为分组参数传入。
- **混合文件整文件提升**：同一测试文件若覆盖多个等级的断言，不拆分文件，而是整文件提升至所需的最高等级。注意**逐项分级**（按单条用例计）与**文件整组提升**（按整个测试文件归档）的统计口径不同。
- **常用命令**：
  ```sh
  node scripts/test-groups.mjs S A         # 运行指定大写等级的并集（自动去重）
  node scripts/test-groups.mjs B C D R     # 组合任意等级
  node scripts/test-groups.mjs ci          # 全部 S、A、D 与 B 中所有 hosts/ 文件
  node scripts/test-groups.mjs full        # 全量（含 R）
  node scripts/test-groups.mjs ci --list   # 仅列出目标文件，不执行测试
  node --test scripts/test-groups.test.mjs # 运行分组表与策略自校验
  ```
  空参数、未知参数（含 `X`、小写等级、`ci`/`full` 与其他参数混用）以及分组表漏组、重复或缺失文件均会以非零码退出。
- **自动与手动矩阵**：
  - 常规 `push` / `pull_request` 的 `verify` 仅运行 4 组合：`ubuntu-latest` Node `24`（`full`），以及 `ubuntu-latest` Node `current`、`windows-latest` Node `24.15.0`、`macos-latest` Node `24.15.0`（各 `ci`）。
  - 手动触发 `workflow_dispatch` 时运行 `verify-full`，恢复原 7 个全量 `verify` 组合（`ubuntu-latest` / `windows-latest` / `macos-latest` × `24.15.0` / `24`，加 `ubuntu-latest` × `current`）。两个作业通过作业级 `if` 互斥，避免跳过矩阵项占用执行器。
  - 原有 4 个 `pack-clean-install` 组合、`node2213-fts5-guard` 独立 FTS5 测试、`demo-handoff.mjs` 与 `npm pack --dry-run` 均保持不变。
- **新增测试归组**：新增任意 `test/**/*.test.mjs` 时，必须将其相对 `test/` 的 POSIX 路径加入 `scripts/test-groups.mjs` 中唯一一个等级；漏组、重复或删除文件未同步更新都会导致自校验和 `test-groups.mjs` 失败。
- 涉及核心引擎 `src/core/lav-engine.mjs` 时，保持**零外部依赖**（仅允许 `node:*` 内置模块），确保下沉到 `.lavatory/tools/lav.mjs` 后可独立运行。
- 修改 `docs/` 或 `README.md` 后，请确保相对 Markdown 链接有效，不引用已移除的 v0.2.x 路径（旧版归档于 Git 标签 `0.2.1`）。
- 只引用当前源码实际存在的 CLI 命令与脚本，不要恢复旧版已移除的文档命令。

### 可选本地手工验证脚本

以下脚本不随默认 `npm test` 自动执行，按需在本地手工运行：

```sh
# 使用内置合成示例数据生成 show HTML 本地预览（输出至绝对路径目录，不读私有 .lavatory/）
node scripts/preview-rc-local.mjs <absolute-output-dir>

# 在仓库外临时 prefix 中验证真实宿主（Codex / DSH）注册、模板探针与只读 MCP 验收
node scripts/verify-hosts.mjs <temp-prefix>

# 零模型 RC 交接验证：隔离临时 Git 仓库内验证 init、空 show --json、中文 jot 与去重、HANDOFF.md 及独立进程交接
node scripts/verify-rc-handoff.mjs
```

## 测试数据规范

- **严禁**在测试夹具、截图、PR 或 Issue 中提交真实用户数据、私有文档、密钥、令牌或本机绝对路径。
- 使用合成的明显假数据和系统临时目录创建夹具，并在测试结束后清理；不得写入真实项目的 `.lavatory/` 记忆。
- 保持夹具最小且确定。
- **现实用户反馈**：先运行 `lavatory doctor --json`，人工检查并脱敏（移除绝对路径、用户名、密钥、令牌、私有文档内容等）后再贴出。不要上传或粘贴原始 `.lavatory/`、SQLite 数据库、私有库或完整仓库；自动脱敏不能替代人工审阅。

## Pull Request 清单

- [ ] 干净克隆中 `npm ci`、`node scripts/sync-host-assets.mjs --check`、`npm test`、`npm pack --dry-run` 全部通过。
- [ ] 涉及打包、入口、MCP、DSH 或安装路径时，已在仓库外临时 prefix 跑通 `node scripts/verify-installed.mjs <temp-prefix>`。
- [ ] 核心引擎 `src/core/lav-engine.mjs` 未引入非 `node:*` 依赖。
- [ ] 宿主资产由单一来源同步生成，不手改派生文件。
- [ ] 无真实用户数据、密钥、令牌、本机绝对路径或私有文档泄漏；测试仅使用临时目录。
- [ ] 保持本地优先、离线本地安装 CLI、无遥测与不主动上传、无自动历史采集或上下文注入、CLI 不调用额外模型、`.restaurant/` 纯静态零脚本、软提醒不强制阻断的边界。
- [ ] 如变更命令、字段或错误码，同步更新 `docs/reference.md` 与 `docs/CHANGELOG.md`。
- [ ] 如变更外部接口、核心引擎导出或内部被动协议约定，同步更新 [API 与内部协议参考](api.md) 与对应测试。
