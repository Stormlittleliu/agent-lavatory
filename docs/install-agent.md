# Agent 项目本地记忆安装手册（`0.4.2` `setup`）

本手册面向需要一次性为目标 Git 项目接入 Agent Lavatory 本地记忆的 Agent。

> **目标版本**：`agent-lavatory@0.4.2`（需确认当前环境可获取该版本包、本地 `.tgz` 或可信源码副本；详见 [README.md](../README.md) 与 [docs/hosts.md](hosts.md)）。

## 前置条件

- 可信的 Node.js `>=24.15.0`（内置 SQLite FTS5）
- 可信的 Git
- **无需**在目标项目中安装依赖；全局固定安装可选用 `npm install -g agent-lavatory@0.4.2`

## 安全与目录要求

1. **优先方式**是在目标项目目录之外的**可信空目录**（无本地 `node_modules` 或 `package.json` 依赖）中运行 `npm exec`；若使用可信源码副本或本地 `.tgz`，同样必须独立放在目标项目之外。
2. 确认目标项目是**已存在的 Git 根目录**，并使用其绝对路径。
3. 执行过程中**不执行目标项目里的任何脚本**（不信任陌生仓库脚本）；核验已有 `.lavatory/` 时会只读读取已安装的 shim（`.lavatory/tools/lav.mjs`）和引擎文件，与当前包版本及内容比对。
4. `setup` 仅安装项目本地记忆（`.lavatory/`），**不修改 MCP/Hook 或宿主配置**、**不全局安装**；新项目初始化时可能会更新目标项目的 `.gitignore`。
5. 新项目复用 `initWorkspace` 初始化；若目标项目已存在 `.lavatory/`，`setup` **仅做只读严格核验，永不覆盖、重新初始化、升级或修复**。发现版本不匹配、shim 内容不一致、权限异常或状态不完整时，**直接停止**；旧库需另行备份并手动升级。

## 执行命令

参数顺序固定（全部必需，拒绝额外参数）：`lavatory setup --workspace "<现存Git根绝对路径>" --json`。

### 方式 A（优先）：从目标外可信空目录执行 `npm exec`

```sh
npm exec --yes --ignore-scripts --package=agent-lavatory@0.4.2 -- lavatory setup --workspace "<现存Git根绝对路径>" --json
```

### 方式 B（可信源码副本）

在独立于目标项目的**可信源码副本目录**下，用 `node src/cli/cli.mjs` 代替 `lavatory`：

```sh
node src/cli/cli.mjs setup --workspace "<现存Git根绝对路径>" --json
```

## 验收与只读验证

`stdout` 固定输出单行 JSON：

- **成功（退出码 `0`）**：

```json
{"ok":true,"status":"installed","git_privacy":"ignored","handoff":"present","map":true,"host":"not_configured_by_setup"}
```

| 字段 | 取值 | 含义 |
| :--- | :--- | :--- |
| `ok` | `true` | 安装或就绪检查通过 |
| `status` | `"installed"` \| `"already_ready"` | 新建初始化完成，或已有 `.lavatory/` 只读核验已就绪 |
| `git_privacy` | `"ignored"` | Git 隐私忽略已生效 |
| `handoff` | `"present"` | `.lavatory/HANDOFF.md` 已存在 |
| `map` | `true` | 可信包读取 `map` 成功 |
| `host` | `"not_configured_by_setup"` | `setup` 未修改宿主配置 |

成功前会同时校验以下只读条件：
- **已有库核验**：已存在的 `.lavatory/` 仅做只读检查，`doctor` 返回 `initialized`、`map` 可读、`handoff` 为 `present`，不写入或覆盖现有数据。
- **版本校验**：现有库与 shim 必须与当前 `0.4.2` 引擎版本及内容匹配。
- **权限与安全边界**：目标路径须为现存 Git 根目录且具备必要读写权限（新建时）；Git 隐私为 `ignored`；shim 须为常规文件。

- **失败（非零退出码）**：

```json
{"ok":false,"code":"<error_code>"}
```

失败输出不泄漏本地路径或正文内容。

## 失败下一步

1. **先停止**：记录退出码与 `code`，不要重试覆盖、不要执行目标项目脚本，也不要直接修改或删除已有 `.lavatory/`。
2. **包不可用或拉取失败**：确认环境是否已可获取 `agent-lavatory@0.4.2`；无可用 registry 版本时，改用本地 `.tgz` 或**方式 B（可信源码副本）**。
3. **已有库版本不匹配或旧库不完整**：保持原库不动，另行备份整个 `.lavatory/` 后再按更新日志/手册单独升级。
4. **权限或目录异常**：确认 `--workspace` 为现存 Git 根目录绝对路径、当前用户有对应目录权限，且执行目录为目标外可信空目录（或可信源码目录）。

## 后续步骤

- 接手项目时先读 `.lavatory/HANDOFF.md`。
- 需要只读查看记忆索引时，在目标项目外的可信空目录执行固定版本命令（不依赖已全局安装 `lavatory`；使用可信源码副本时将 `lavatory` 替换为 `node src/cli/cli.mjs`）：

```sh
npm exec --yes --ignore-scripts --package=agent-lavatory@0.4.2 -- lavatory map --workspace "<现存Git根绝对路径>" --json
```

- **注意**：`setup` 只完成项目本地记忆安装，**不是完整宿主接入**（未注册 MCP、插件或 hooks）。如需接入宿主，请另行查阅 [docs/hosts.md](hosts.md)。
