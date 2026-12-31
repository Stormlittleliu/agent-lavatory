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
请阅读官方仓库 https://github.com/Stormlittleliu/agent-lavatory 中的 docs/install-agent.md，按手册为当前 Git 项目安装本地记忆。
```

> 目标版本为 `agent-lavatory@0.4.2`（仅安装项目本地记忆；已存在 `.lavatory/` 严格核验不覆盖，旧库需另备份升级；不改 MCP/Hook，不读目标项目脚本；详见 [Agent 安装手册](docs/install-agent.md)）。

**方式二：自己试一次**（需 Node.js >= 24.15.0，内置 SQLite FTS5，以及 Git）

```sh
npm install -g agent-lavatory@0.4.2
lavatory setup --workspace "<现存Git根绝对路径>" --json
lavatory save --key test-db-migration --category decision --title "测试库重建走迁移" --summary "启动重建会丢手改表，修在 migrations/" --body "重启后确认列还在。"
lavatory read test-db-migration
```

> **目标版本 `0.4.2`**：支持 `agent-lavatory@0.4.2` 或本地 `.tgz` 安装，也可从可信源码以 `node src/cli/cli.mjs` 代替 `lavatory`（见 [宿主接入](docs/hosts.md) · [更新日志](docs/CHANGELOG.md)）。相较 `0.4.1` 新增 `setup`、轻量 `jot "文本"`、只读 `show` 及终端回执；软提醒默认关闭（AGY CLI 1.6.6 已验，仅 CLI）。

## 它是怎么运作的

### 当前默认机制：让上一轮的排查，真正接给下一位 Agent

你不用再让新会话翻几十页聊天记录，也不用把 `PLAN.md`、`HANDOFF_v2.md` 堆满根目录。Agent Lavatory 把你们在排查中拍板的理由、踩过的坑和下一步，显式收进 Git 忽略的 `.lavatory/`：

- **读的时候省事又靠谱**：新会话不用先起命令行，直接读纯文本 `.lavatory/HANDOFF.md`（小仓库直接内联全文，大仓库自动按域拆成 `views/*.md`）就能接上上下文；被新结论取代或归档的旧说法留在 SQLite 里物理隔离，避免 Agent 把过期判断又翻出来。
- **写的时候克制且可控**：通过 `lavatory save`、`patch` 或一次原子批写 `apply --stdin` 显式落盘，带版本号防止并发覆盖；全程零额外模型调用，`init` 不会偷偷抓对话。成熟且愿意公开的说明，再手动 `promote --apply` 变成纯静态 `.restaurant/`。

> **局部实测**：在一个 142 文件的仓库隔离盲测中（Gemini Hydrogen Medium），会话 A 将 `agy-gate` 从 v1 覆写到 v2（含审批号 `ZK-864` 与复核角色）；不知 key/路径/工具的新会话 B 仅顺着 `.lavatory/HANDOFF.md` 即找到 v2，未复辟 v1。（单例观察，见 [演示文档](docs/demo.md)。）

### 实验性机制（默认关闭）：为未来的“无感配合”探路

除了显式读写，我们也在尝试低打扰配合：`PreToolUse` `.md` 软提醒（默认关闭，`LAVATORY_MD_NUDGE=1` 开启，提醒但不阻断写入）；以及 DSH 里的**被动路径影子观察 + 推理期预取**——趁模型思考的空档在后台备好相关记忆线索。`0.4.2` 另提供 `lavatory features` 管理上述 4 个默认关闭的实验开关（宿主显式开关优先，见 [参考文档](docs/reference.md)）。理论上，未来 Agent 碰到某段代码时，可以不增额外模型调用、不卡主流程就把踩坑提示递到手边。

> **局部实测**：3 段真实 DSH 轨迹回放（43 条事件）开启预取后，过期跳过从 **5 降到 0**，策略决策从 **24 升到 29**；106 次工具调用影子观察零阻塞。（仅本地统计、**不注入上下文**，详见 [DSH 指南](docs/dsh.md)。）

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
| **Claude Code** | 🧪 本地模拟端点已验 | 包校验通过；Windows `2.1.300` 本地模拟端点（非真人/付费）实测默认 off、`debug-notes.md` 提醒与 `README.md` 放行，三次写入均成功 |
| **Antigravity** | 🧪 CLI 链已验 | CLI 1.6.6 双单根无参 `lav_map` 及 `PostToolUse` 已验（仅 CLI） |

详见 [宿主矩阵](docs/hosts.md) · [参考文档](docs/reference.md) · [API](docs/api.md) · [公开菜单](.restaurant/MENU.md) · [架构](docs/architecture.md) · [更新日志](docs/CHANGELOG.md) · [隐私](docs/PRIVACY.md) · [安全](docs/SECURITY.md) · [贡献](docs/CONTRIBUTING.md)
