**简体中文** | [English](README.en.md)

![Agent Lavatory](docs/assets/handoff.svg)

[![npm](https://img.shields.io/npm/v/agent-lavatory?style=flat)](https://www.npmjs.com/package/agent-lavatory) [![CI](https://img.shields.io/github/actions/workflow/status/Stormlittleliu/agent-lavatory/ci.yml?branch=main&style=flat)](https://github.com/Stormlittleliu/agent-lavatory/actions/workflows/ci.yml) [![MIT](https://img.shields.io/badge/license-MIT-blue?style=flat)](https://github.com/Stormlittleliu/agent-lavatory/blob/main/LICENSE)

# 你的 Agent 又在项目仓库里到处拉 shit.md 了？

上个会话刚弄明白的事，换个 Agent 又得从头查。Agent Lavatory 把决定、原因和下一步收进项目里的 `.lavatory/`。下次打开同一份工作目录，让新 Agent 先读 `.lavatory/HANDOFF.md`。

## 交接示例

> **你**：为什么我手动加的列，重启测试库就没了？
>
> **Agent**：这个项目每次启动都会重建测试库。把改动写进 migrations/，重启后再查一次列是否还在。

想验证交接，可在新会话不提 key、路径或工具，独立提问一句。

[看一次跨会话交接示例](docs/demo.md)

## 直接发给你的 Agent

```text
请按 https://github.com/Stormlittleliu/agent-lavatory 给当前项目接入 Agent Lavatory。
先确认项目根目录。已有 .lavatory/ 就先停写、库外备份，按仓库 docs/hosts.md 升级。
新项目请安装 agent-lavatory@0.4.0，初始化后在项目中运行 lavatory doctor --json 检查 Git 忽略和快照。
接手先读 .lavatory/HANDOFF.md，重要决定用 CLI 记录，别在根目录堆交接笔记。
```

## 自己试一次

在空的 Git 测试仓库根目录运行（需 Node.js >= 24.15.0，内置 SQLite FTS5）：

```sh
npm install -g agent-lavatory@0.4.0
lavatory --version
lavatory init
lavatory doctor --json
lavatory save --key test-db-migration --category decision --title "测试库重建走迁移" --summary "启动会重建测试库，改表会丢，修在 migrations/" --body "重启后确认列还在。"
lavatory read test-db-migration
```

源码演示（不调模型）：[交接演示](docs/demo.md)。在源码根运行 `node scripts/demo-handoff.mjs`。

## 边界

- 私有 `.lavatory/` 默认被 Git 忽略，不随克隆。别手动读 `.internal/`。
- 公开 `.restaurant/` 纳入 Git，只由显式 `lavatory promote --apply` 单向生成静态 Markdown。
- 正式 `docs/` 留在仓库，与私有目录分开。
- 只显式写入，`init` 不会自动捕获。可选 Hook 只对部分 `.md` 写入发软提醒，不阻断，也不覆盖 shell 重定向。
- CLI 不调模型。MCP 默认只读，需要显式 full 模式才开放写入。

## 宿主接入

- **DSH**：可选本地插件，按 profile 离线注册，卸载保留 `.lavatory/`。
- **Codex**：隔离只读 MCP 已验证，也可用 `HANDOFF.md` 加 CLI。
- **Claude Code**：插件和 marketplace 校验通过，Hook 仅模拟验证。
- **Antigravity**：专用插件包校验通过，不承诺注入，Hook 仅模拟验证。

Claude Code 与 Antigravity 的真实生命周期未实测。详见 [宿主矩阵](docs/hosts.md) 与 [DSH 指南](docs/dsh.md)。

---

[升级/离线](docs/hosts.md) · [演示](docs/demo.md) · [公开菜单](.restaurant/MENU.md) · [参考](docs/reference.md) · [贡献](docs/CONTRIBUTING.md) · [隐私](docs/PRIVACY.md) · [安全](docs/SECURITY.md) · [更新日志](docs/CHANGELOG.md)
