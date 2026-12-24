**简体中文** | [English](README.en.md)

# 你的 Agent 又在项目仓库里到处拉屎了？

[![DSH Market](https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-zh.svg)](https://dsh.market/?q=Stormlittleliu%2Fagent-lavatory)
[![npm](https://img.shields.io/npm/v/agent-lavatory?style=flat-square&color=cb3837)](https://www.npmjs.com/package/agent-lavatory)
[![Node](https://img.shields.io/badge/node-%3E%3D22.13-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](https://github.com/Stormlittleliu/agent-lavatory/blob/main/LICENSE)

![Agent Lavatory](assets/hero.jpg)

修个 bug，它顺手留下 `PLAN.md`、`TODO.md`；第二天上下文压缩，又把旧文档重读一遍、把踩过的坑再踩一遍。

**Agent Lavatory v0.3.1** 给 Agent 修了个私有「公共厕所」(`.lavatory/`) 与公开菜单 (`.restaurant/`)：只留两个解耦事实——**「项目是什么」** 与 **「各部分是什么」**。零后台模型，零核心外部依赖。先看样板？打开 [`.restaurant/MENU.md`](.restaurant/MENU.md)。

## 快速开始

需要 **Node.js >= 22.13**（内置 `node:sqlite`，核心引擎零外部依赖、无需额外配置）。

```sh
dsh plugin --profile web add agent-lavatory
dsh plugin --profile desktop add agent-lavatory
npx -y -p agent-lavatory lavatory init
node .lavatory/tools/lav.mjs read --all
```

`.lavatory/` 自动写入 `.gitignore`；`tools/lav.mjs` 仅 `248B`（4 行薄垫片），引擎隔离在 `.internal/`。

## 功能与两半场设计

> **干活时轻装读记忆，收尾时再按需写记录——读写拆成两半场，日常改码不背维护负担。**

**真实账本**：纯 CLI 下 MCP 税与后台模型为 0，规则（`234B`）、`HANDOFF.md` 与维护写入仍有小额开销；卡片腐烂会误导 Agent。尚无大样本基准，建议实仓试用。

| 维度 | 前半场：低税读取与卫生 | 后半场：按需维护 |
| :--- | :--- | :--- |
| **开销** | MCP 税 0（规则与快照按需小额） | 仅维护时触发 |
| **能力** | 自适应 `HANDOFF.md`（大仓生成 `views/<domain>.md`）、`read --all --exclude-domain`、`map`/`search`/`menu`、`.md` 软提醒（`exit 0`）、可选只读 MCP | `prep`、原子 `apply --stdin [--strict]`、`audit`、`onboard-prompt`、`focus`/`save`/`patch`/`archive`、`promote` |
| **入口** | `lav --help`（仅读） | `lav help write`（写） |

## 示例与宿主配置

复制下面这段发给任意 Agent（无需 MCP）：

```text
先读 .lavatory/HANDOFF.md（小项目已内联正文，读完即止）。
按域跳过无关内容：node .lavatory/tools/lav.mjs read --all --exclude-domain <d1,d2>
不要读 .lavatory/.internal/，也不要在仓库根目录散落 PLAN.md / TODO.md。
日常改代码无需更新记忆；仅在决策或交接焦点变化时用 apply --stdin 原子写入。
```

老仓库冷启动：`node .lavatory/tools/lav.mjs onboard-prompt`（先 `prep`，再 `apply --stdin --strict`）。

- **4 宿主差异**：Antigravity 全通；Claude Code 支持 Skill/Hook(`Write`)/只读 MCP（规则自挂 `CLAUDE.md`）；Codex `0.167.0` 已移除插件 Hook；DSH 原生双插件在 Phase 2。详见 [宿主接入](docs/hosts.md)。
- **平滑降级（非无损）与边界**：无 Shell 且超出内联阈值时读不到 SQLite 正文；`.md` Hook 为事中软提醒（不拦重定向写文件）；**别用场景**：Node < 22.13、短命脚本、多 Agent 同目录并发写焦点。

> v0.2.x 会话采集与 `history_*` 保留在标签 `0.2.1`。

---

[公开菜单](.restaurant/MENU.md) · [架构与降级](docs/architecture.md) · [参考文档](docs/reference.md) · [Restaurant 规范](docs/restaurant.md) · [宿主接入](docs/hosts.md) · [更新日志](docs/CHANGELOG.md) · [贡献](docs/CONTRIBUTING.md) · [隐私](docs/PRIVACY.md) · [安全](docs/SECURITY.md)
