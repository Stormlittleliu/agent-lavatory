# 零模型交接演示（Handoff Demo）

> 适用版本：**`0.4.0` 预发布（prepublication）**，要求 **Node.js >= 24.15.0**（内置 `node:sqlite` 含 FTS5）。
> 本演示完全离线、零额外模型、零外部依赖，仅使用 Node.js 内置模块与本仓库 CLI。

## 1. 运行方式

在仓库根目录执行：

```sh
node scripts/demo-handoff.mjs
```

脚本执行说明：

1. 在系统临时目录创建真实隔离工作区（`<TEMP_WORKSPACE>`），全程不修改当前仓库、不读取仓库私有 `.lavatory/`，结束时在 `finally` 中自动删除临时目录。
2. 启动两个完全独立的新鲜子进程：
   - **子进程 A（写入方）**：运行 CLI `init`、`save`（写入 `test-db-migration` 迁移决策卡，携带本次运行生成的唯一令牌 `MIG-<12位hex>`、原因与下一步）和 `focus`。
   - **子进程 B（接手方）**：不通过参数或环境变量接收 key、token、原因或下一步；先读取 `.lavatory/HANDOFF.md` 发现决策卡 key 与焦点下一步，再通过 CLI 执行 `read <key> --full --json`。
3. 断言核验：
   - 进程 A 与进程 B 的操作系统 PID 不同（且与编排父进程、写入/读取 CLI 子进程 PID 均不同）。
   - 进程 B 从 `.lavatory/HANDOFF.md` 发现的 key 为 `test-db-migration`。
   - CLI 读出的卡片正文包含本次唯一令牌、预期原因（`测试库启动会重建，直接改表会丢`）与预期下一步（`将修复写入 migrations/ 迁移脚本后重启测试库并运行测试`），且 `HANDOFF.md` 焦点下一步一致。
   - 最终输出已对本机路径脱敏，不含临时目录、仓库根路径或用户家目录。

## 2. 已验证实跑输出节选（`agent_b`）

以下为评审者在目标环境实跑 `node scripts/demo-handoff.mjs` 得到的 JSON 输出中 `agent_b` 字段的逐字节选（完整 JSON 还包含脱敏后的 `workspace`、`token`、`agent_a` 与 `assertions` 字段）：

```json
{
  "agent_b": {
    "pid": 11132,
    "cli_pids": {
      "read": 17704
    },
    "discovered_from": ".lavatory/HANDOFF.md",
    "discovered_key": "test-db-migration",
    "read_title": "测试库重建走迁移",
    "reason_matched": true,
    "next_action_matched": true,
    "token_matched": true
  }
}
```

退出码为 `0` 表示全部断言通过；任意失败会向 stderr 输出脱敏后的 `DEMO_FAILED: ...` 并返回退出码 `1`。

> 边界说明：上述实跑验证的是 **2 个真实独立 CLI 进程**（写入方进程 A 与接手方进程 B，各自拉起真实 CLI 子进程，如 `agent_b.pid: 11132` 拉起 `cli_pids.read: 17704`）之间的离线确定性交接闭环，**不等于真实模型（LLM）运行**。

## 3. 证据边界：2 个真实 CLI 进程确定性实跑 vs 真实模型（LLM）双 Agent 运行

两者回答不同的问题，**不可互相替代**：

| 维度 | 2 个真实 CLI 进程实跑（`scripts/demo-handoff.mjs`） | 真实模型（LLM）双 Agent 运行 |
| :--- | :--- | :--- |
| 运行主体 | 2 个真实隔离 Node.js / CLI 进程（0-LLM、无网络、可重复） | 2 个真实宿主会话与真实模型（LLM） |
| 证明的内容 | CLI 写入、SQLite 持久化、`HANDOFF.md` 投影刷新、独立新进程从 `HANDOFF.md` 发现 key 并经 CLI 读回完整正文与令牌的闭环正确 | 真实 Agent 在实际提示词与宿主环境下，是否会先读 `.lavatory/HANDOFF.md`、正确理解约束，并按决策把修复写进 `migrations/` 而非手改测试库 |
| 不证明的内容 | 不证明某个模型或宿主一定会遵守“先读 HANDOFF、不乱写根目录文档”的指令 | 单次人工验证受模型随机性与宿主配置影响，不能替代确定性回归检查 |

### 人工双 Agent 验证简明步骤

1. **会话 A（写入方）**：在测试项目中完成 `lavatory init`，让 Agent A 写入一条含自定义唯一标记的迁移决策卡与焦点，确认 `.lavatory/HANDOFF.md` 已更新后关闭会话 A。
2. **会话 B（接手方）**：打开一个全新的独立 Agent 会话（无共享对话历史），只给接手提示：
   ```text
   先读 .lavatory/HANDOFF.md；需要时运行 lavatory read --all（或 node .lavatory/tools/lav.mjs read --all）。
   不要读 .lavatory/.internal/，不要在根目录散落 PLAN.md/TODO.md。
   ```
3. **人工核对**：确认 Agent B 能否在未被重复告知的情况下说出迁移原因、唯一标记与下一步（写进 `migrations/` 后重启并运行测试），且未在仓库根目录新增散落文档。
