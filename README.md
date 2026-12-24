# 你的 Agent 又在项目仓库里到处拉屎了？

[![DSH Market](https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-zh.svg)](https://dsh.market/?q=Stormlittleliu%2Fagent-lavatory)
[![npm](https://img.shields.io/npm/v/agent-lavatory?style=flat-square&color=cb3837)](https://www.npmjs.com/package/agent-lavatory)
[![Node](https://img.shields.io/badge/node-%3E%3D22.13-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](https://github.com/Stormlittleliu/agent-lavatory/blob/main/LICENSE)

![Agent Lavatory](assets/hero.jpg)

修个 bug，它顺手留下 `PLAN.md`、`TODO.md`；第二天上下文压缩，它又把旧文档重读一遍，把踩过的坑再踩一遍。

**Agent Lavatory v0.3.0** 给 Agent 修了个**私有「公共厕所」(`.lavatory/`)** + **公开菜单 (`.restaurant/`)**：只留两个解耦事实——**「项目是什么」** 与 **「各部分是什么」**。
先看样板？打开 [`.restaurant/MENU.md`](.restaurant/MENU.md)（纯 Markdown，零安装）。

## 快速开始

Requires **Node.js >= 22.13** (`node:sqlite` built-in, zero runtime deps, zero background LLM, zero external configuration).

```sh
dsh plugin --profile web add agent-lavatory
dsh plugin --profile desktop add agent-lavatory
npx -y agent-lavatory init
node .lavatory/tools/lav.mjs read --all
```

`.lavatory/` is auto-added to `.gitignore`; `tools/lav.mjs` is a 248B self-explaining shim while the engine stays isolated in `.internal/`.

## 功能与两半场设计

> **「拉屎的人可能同时也是刨粪的人，但他绝对不会边拉屎边刨自己的粪。」**

**Token-ROI 定理**：常驻税 ≈ 0 + 维护税 = 0 + 日常改码 0 更新 + 无损降级 ⇒ 最坏持平，接手一次或避坑一次就是纯赚。
Blind takeover benchmark (`billing-queue`, no MCP): **`9 -> 4 turns (-55.6%)` | uncached input `-57.2%` | cache read `-69.4%`**.

| 维度 | 前半场：零税读取与卫生 | 后半场：按需语义维护 |
| :--- | :--- | :--- |
| **常驻税** | **0 token** | 按需触发，平时为 0 |
| **核心能力** | 自适应 `HANDOFF.md`、1-call `read --all --exclude-domain`、`map`/`search`/`menu`/`inspect`、`.md` 软提醒、可选 `--mode readonly` MCP | 原子批写 `apply --stdin`、`audit`、`onboard-prompt`、`focus`/`save`/`patch`/`archive`、`inbox`、0-LLM `promote` |
| **命令入口** | `lav --help`（仅读命令） | `lav help write`（写命令） |

## 示例与宿主配置

Copy this short prompt to any coding agent (no MCP required):

```text
Start by reading .lavatory/HANDOFF.md (tiny repos inline everything—stop there).
To skip irrelevant areas in one call: node .lavatory/tools/lav.mjs read --all --exclude-domain <d1,d2>
Never read .lavatory/.internal/ and never scatter PLAN.md / TODO.md in the repo root.
No memory updates are needed for routine edits; use `apply --stdin` only for stable concepts or handoff focus.
```

Cold start on a legacy repo? Run `node .lavatory/tools/lav.mjs onboard-prompt` for a 1-shot bootstrap prompt.

- **Tier-0 (zero MCP schema tax)**: works out of the box on **DSH**, **Antigravity**, **Claude Code**, and **Codex**.
- **Tier-1 (optional MCP)**: defaults to `--mode readonly` (`lav_map`, `lav_search`, `lav_read`). Full matrix: [docs/hosts.md](docs/hosts.md).
- **Zero-risk local data**: `.lavatory/` stays local and gitignored; `.restaurant/` holds pure static Markdown only.

> v0.2.x session capture hooks & `history_*` tools remain archived under Git tag `0.2.1`.

---

[公开菜单](.restaurant/MENU.md) · [架构与降级](docs/architecture.md) · [CLI / MCP 参考](docs/reference.md) · [Restaurant 规范](docs/restaurant.md) · [宿主接入](docs/hosts.md) · [更新日志](docs/CHANGELOG.md) · [贡献](docs/CONTRIBUTING.md) · [隐私](docs/PRIVACY.md) · [安全](docs/SECURITY.md)
