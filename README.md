**简体中文** | [English](README.en.md)

# 你的 Agent 又在项目仓库里到处拉屎了？

[![DSH Market](https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-zh.svg)](https://dsh.market/?q=Stormlittleliu%2Fagent-lavatory)
[![npm](https://img.shields.io/npm/v/agent-lavatory?style=flat-square&color=cb3837)](https://www.npmjs.com/package/agent-lavatory)
[![Node](https://img.shields.io/badge/node-%3E%3D22.13-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](https://github.com/Stormlittleliu/agent-lavatory/blob/main/LICENSE)

![Agent Lavatory](assets/hero.jpg)

修个 bug，它顺手留下 `PLAN.md`、`TODO.md`；第二天上下文一压缩，又把旧文档重读一遍、把踩过的坑再踩一遍。

**Agent Lavatory v0.3.0** 给 Agent 修了个私有「公共厕所」(`.lavatory/`) 与公开菜单 (`.restaurant/`)：只留两个与代码解耦的持久事实——**「项目是什么」** 与 **「各部分是什么」**。
先看样板？直接打开 [`.restaurant/MENU.md`](.restaurant/MENU.md)（纯 Markdown，零安装）。

## 快速开始

需要 **Node.js >= 22.13**（内置 `node:sqlite`，零外部依赖、零后台模型、无需额外配置）。

```sh
dsh plugin --profile web add agent-lavatory
dsh plugin --profile desktop add agent-lavatory
npx -y agent-lavatory init
node .lavatory/tools/lav.mjs read --all
```

`.lavatory/` 自动写入 `.gitignore`；`tools/lav.mjs` 为 `248B` 自解释薄垫片，内部引擎隔离在 `.internal/`。

## 功能与两半场设计

> **「拉屎的人可能同时也是刨粪的人，但他绝对不会边拉屎边刨自己的粪。」**

**Token-ROI 定理**：常驻税 ≈ 0 + 维护税 = 0 + 日常改码 0 更新 + 无损降级 ⇒ 最坏持平，接手一次或避坑一次就是纯赚。
盲测接手（`billing-queue`，无 MCP）：**对话轮次 `9 -> 4`（`-55.6%`）| 未缓存输入 `-57.2%` | 缓存读取 `-69.4%`**。

| 维度 | 前半场：零税读取与卫生 | 后半场：按需语义维护 |
| :--- | :--- | :--- |
| **常驻税** | **0 token** | 按需触发，平时为 0 |
| **核心能力** | 自适应 `HANDOFF.md`、单次调用 `read --all --exclude-domain`、`map`/`search`/`menu`/`inspect`、`.md` 软提醒、可选只读 MCP | 原子批写 `apply --stdin`、`audit`、`onboard-prompt`、`focus`/`save`/`patch`/`archive`、`inbox`、零模型 `promote` |
| **命令入口** | `lav --help`（仅读命令） | `lav help write`（写命令） |

## 示例与宿主配置

复制下面这段发给任意 Agent（无需 MCP）：

```text
先读 .lavatory/HANDOFF.md（小项目会直接内联正文，读完即止）。
按域跳过无关内容（单次调用）：node .lavatory/tools/lav.mjs read --all --exclude-domain <d1,d2>
不要读 .lavatory/.internal/，也不要在仓库根目录散落 PLAN.md / TODO.md 等过程笔记。
日常改代码无需更新记忆；仅在概念、决策或交接焦点变化时用 apply --stdin 原子写入。
```

老仓库冷启动？运行 `node .lavatory/tools/lav.mjs onboard-prompt` 获取一次性建库提示词。

- **零 MCP 模式（默认）**：开箱支持 **DSH**、**Antigravity**、**Claude Code** 与 **Codex**，无工具描述常驻税。
- **可选只读 MCP**：默认 `--mode readonly`（`lav_map`、`lav_search`、`lav_read`），见 [宿主接入](docs/hosts.md)。
- **本地边界**：`.lavatory/` 仅留本地且忽略提交；`.restaurant/` 只放纯静态 Markdown。

> v0.2.x 会话采集钩子与 `history_*` 工具保留在 Git 标签 `0.2.1`。

---

[公开菜单](.restaurant/MENU.md) · [架构与降级](docs/architecture.md) · [参考文档](docs/reference.md) · [Restaurant 规范](docs/restaurant.md) · [宿主接入](docs/hosts.md) · [更新日志](docs/CHANGELOG.md) · [贡献](docs/CONTRIBUTING.md) · [隐私](docs/PRIVACY.md) · [安全](docs/SECURITY.md)
