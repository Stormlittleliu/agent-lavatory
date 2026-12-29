<div align="center">

**简体中文** | [English](README.en.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Stormlittleliu/agent-lavatory/main/docs/assets/handoff-zh-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Stormlittleliu/agent-lavatory/main/docs/assets/handoff-zh-light.svg">
  <img alt="Agent Lavatory" src="https://raw.githubusercontent.com/Stormlittleliu/agent-lavatory/main/docs/assets/handoff-zh-dark.svg" width="100%">
</picture>

# 你的 Agent 又在项目仓库里到处拉 shit.md 了？

[![npm](https://img.shields.io/npm/v/agent-lavatory?style=flat&color=10b981)](https://www.npmjs.com/package/agent-lavatory) [![CI](https://img.shields.io/github/actions/workflow/status/Stormlittleliu/agent-lavatory/ci.yml?branch=main&style=flat)](https://github.com/Stormlittleliu/agent-lavatory/actions/workflows/ci.yml) [![Node](https://img.shields.io/badge/node-%E2%89%A524.15-339933?style=flat)](https://nodejs.org) [![MIT](https://img.shields.io/badge/license-MIT-3b82f6?style=flat)](LICENSE)

**阻止无休止的 `shit.md`，给 Agent 无处安放的记忆与认知一个去处。** Agent Lavatory 提供了一套隔离、轻量的项目认知设施，让每次排查留下的判断与踩坑沉淀进 Git 忽略的 `.lavatory/`，成为下一轮认知继续生长的基底。

</div>

![跨会话交接终端演示](https://raw.githubusercontent.com/Stormlittleliu/agent-lavatory/main/docs/assets/demo-terminal.svg)

<p align="center"><a href="docs/demo.md"><b>查看真实跨会话交接案例与盲测复现 →</b></a></p>

## 30 秒上手

**方式一：直接发给你的 Agent**

```text
请按 https://github.com/Stormlittleliu/agent-lavatory 为当前项目接入 Agent Lavatory。
先确认根目录；如已有 .lavatory/，停写并库外备份，按 docs/hosts.md 升级。
新项目安装 agent-lavatory@0.4.1，初始化后运行 lavatory doctor --json 检查 Git 忽略。
接手先读 .lavatory/HANDOFF.md，重要决定用 CLI 记录，别在根目录堆临时文档。
```

**方式二：自己试一次**（需 Node.js >= 24.15.0，内置 SQLite FTS5）

```sh
npm install -g agent-lavatory@0.4.1
lavatory init && lavatory doctor --json
lavatory save --key test-db-migration --category decision --title "测试库重建走迁移" --summary "启动重建会丢手改表，修在 migrations/" --body "重启后确认列还在。"
lavatory read test-db-migration
```

> **本地 RC（`0.4.2-rc.1`，未发布 npm）**：公网安装继续指向已发布 `agent-lavatory@0.4.1`；当前源码与本地 RC 仅通过本地打包 `.tgz` 安装（见 [宿主接入](docs/hosts.md) 与 [更新日志](docs/CHANGELOG.md)）。最近变化：新增轻量普通 `note` 快捷写入 `jot "文本"`、本地只读检视 `show` 入口（源码 / 本地 RC 提供，未进 `0.4.1` 已发布包）及终端回执；`PreToolUse` `.md` 软提醒 Hook 默认关闭（`LAVATORY_MD_NUDGE=1` 启用），已在 Windows Claude Code `2.1.300` 实际 `--plugin-dir` + 本地模拟模型端点（`scripts/verify-claude-local.mjs`，非真人/付费模型）实测通过，AGY 及其他宿主真实 hook 仍未验。

## 它是怎么运作的

### 当前默认机制：让上一轮的排查，真正接给下一位 Agent

你不用再让新会话翻几十页聊天记录，也不用把 `PLAN.md`、`HANDOFF_v2.md` 堆满根目录。Agent Lavatory 把你们在排查中拍板的理由、踩过的坑和下一步，显式收进 Git 忽略的 `.lavatory/`：

- **读的时候省事又靠谱**：新会话不用先起命令行，直接读纯文本 `.lavatory/HANDOFF.md`（小仓库直接内联全文，大仓库自动按域拆成 `views/*.md`）就能接上上下文；被新结论取代或归档的旧说法留在 SQLite 里物理隔离，避免 Agent 把过期判断又翻出来。
- **写的时候克制且可控**：通过 `lavatory save`、`patch` 或一次原子批写 `apply --stdin` 显式落盘，带版本号防止并发覆盖；全程零额外模型调用，`init` 不会偷偷抓对话。成熟且愿意公开的说明，再手动 `promote --apply` 变成纯静态 `.restaurant/`。

> **局部实测例子**：在一个 142 个跟踪文件的真实仓库隔离盲测里（Gemini Hydrogen Medium），会话 A 先后把审批规则 `agy-gate` 从 v1 覆写到 v2（含虚构审批号 `ZK-864` 与复核角色）；完全不知 key、路径和工具的新会话 B 只被问了一句业务问题，就顺着 `.lavatory/HANDOFF.md` 自己找到 v2，完整答出边界与编号，且没有复辟旧版 v1。（单例观察，不代表成功率承诺，复现步骤见 [演示文档](docs/demo.md)。）

### 实验性机制（默认关闭）：为未来的“无感配合”探路

除了显式读写，我们也在尝试更低打扰的配合方式：比如默认关闭、写临时 `.md` 时温和提醒但不阻断工作的 `PreToolUse` 软提醒（`LAVATORY_MD_NUDGE=1` 开启，已在 Windows Claude Code `2.1.300` 本地模拟模型端点实测触发并保留写入，AGY 等其他真实 hook 未验）；以及在 DSH 宿主里做**被动路径影子观察 + 推理期预取**——趁模型还在思考的空档，后台把当前模块相关的记忆线索先备好。理论上，未来 Agent 碰到某段代码时，可以不增额外模型调用、不卡主流程就把踩坑提示递到手边。

> **局部实测例子**：在本地 3 段真实 DSH 轨迹回放（43 条归一化事件）中，开启实验性推理期预取后，因快照过期被跳过的事件从 **5 次降到 0 次**，进入策略决策的事件从 **24 次升到 29 次**；在 106 次真实工具调用的影子观察里主路径零阻塞。（当前仍只做本地统计、**绝不向模型注入上下文**，不构成真实收益结论，详见 [DSH 指南](docs/dsh.md)。）

## 远景：从语义层面调度，优化 Harness 行为

把满地 `shit.md` 收进 `.lavatory/` 只是第一步——它解决的是“仓库别变脏、会话别失忆”。

更长远地看，我们想做的是**面向未来 Agent Harness 的语义调度层**：把项目里沉淀下来的架构意图、边界约束和反直觉踩坑，变成 Harness 能直接消费的轻量认知底座。未来的 Harness 不必每次都盲目全仓搜索、把无关文件塞爆上下文，而是顺着当前任务意图与路径语义，在恰当的节点按需调度最小关键上下文、拦住旧结论复辟——让每一次排查留下的认知，真正成为优化下一轮 Harness 行为的杠杆。

## 抛砖引玉：一起来聊

坦白说，我们最大的对手可能就是**良好的文档管理习惯**——但话又说回来，我用 Agent 本来不就是图个省事、图个高效吗？

上下文工程和“怎么把 AI 用顺手”远没有标准答案，我们自己也一直在试错、证伪、推翻重来。如果你也被散落的临时文档、跨会话失忆或长对话变钝困扰过，欢迎来 [GitHub Issues](https://github.com/Stormlittleliu/agent-lavatory/issues) 聊聊你的做法，或者直接来挑刺——哪怕一句吐槽或一个反例，都很珍贵。

## 宿主支持

| 宿主 | 状态 | 说明 |
| :--- | :--- | :--- |
| **DSH** | ✅ 已实测 | 可选本地插件，按 profile 离线注册，卸载保留 `.lavatory/`（[指南](docs/dsh.md)） |
| **Codex** | ✅ 已实测 | 隔离只读 MCP 通过；也支持零 MCP 的 `HANDOFF.md` + CLI |
| **Claude Code** | 🧪 本地模拟端点 Hook 已验 | 插件与 marketplace 校验通过；Windows `2.1.300` 实际 `--plugin-dir` 真实 `PreToolUse` + 本地模拟模型端点（非真人/付费模型）实测默认 off、开启 `debug-notes.md` 提醒与 `README.md` 放行，三次写入均成功 |
| **Antigravity** | 🧪 包校验通过 | 专用插件包校验通过；不承诺注入，真实 hook 未验 |

详见 [宿主矩阵](docs/hosts.md) · [参考文档](docs/reference.md) · [公开菜单](.restaurant/MENU.md) · [架构](docs/architecture.md) · [更新日志](docs/CHANGELOG.md) · [隐私](docs/PRIVACY.md) · [安全](docs/SECURITY.md) · [贡献](docs/CONTRIBUTING.md)
