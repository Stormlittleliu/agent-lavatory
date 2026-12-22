# 你的agent是否在项目仓库里"到处拉屎"?

你只是让它修个 bug。它修完了，还顺手给你留了 `PLAN.md`、`TODO.md` 和一份不知道能不能删的交接报告。


第二天你接着干，"上下文压缩中~~"。

它想了想，又重新把PLAN.md读了进去,往后再加一条:"PLAN01是好方略,不过我要稍作修改".


xxx.md扔得到处都是,而agent会不断重复这个无意义的过程.


agent-lavatory给agent修了一个"公共厕所",把无处安放的临时记忆归到一起,有统一的入口,避免agent在项目里逛街的时候无意间把它本不需要的xxx.md吸进上下文里.



**Agent 可以随时换，项目的记忆不用搬家。**

今天用 Claude Code 写代码，明天换 Codex 接手。只要连到同一个项目，两个 Agent 就能读到同一份笔记。Antigravity、DeepSeek Harness（DSH）和其他支持 stdio MCP 的客户端也能接入 Agent Lavatory。

暂时不想装东西？先读[公开菜单](.restaurant/MENU.md)，纯 Markdown，无需安装。

## 1. 直接让你的 Agent 安装

把下面这段直接发给你的 Agent：

```text
请帮我安装 Agent Lavatory：https://github.com/Stormlittleliu/agent-lavatory
先检查 Node.js 24+ 和当前项目，安装 CLI，在项目根目录运行 lavatory init。
按我正在用的编程工具配置 MCP，保留已有配置，不开启会话采集。核对项目后试写并读回一条笔记，告诉我以后怎么用。
```

## 2. 能帮你做什么

- **过程文档归位**：`PLAN.md`、`TODO.md`、调研记录和交接报告这类过程笔记统一收进项目里的 `.lavatory/`；README、API 文档等正式交付仍留在仓库。
- **交班与找回踩坑原因**：把目标、为什么这么改、试过的坑和下一步留下来，下次不用从头再试。
- **跨 Agent 接手**：不同宿主接入同一个项目，就能接着使用同一份项目记忆；没有 MCP 时，也可以直接读 `.lavatory/HANDOFF.md` 接手。

它不拦着 Agent 写普通文件，也不会自动搬走已有文档。

交班时保存：

```text
这次 bug 修完了。把目标、为什么这么改、试过的坑和下一步记到项目里，下个会话要用。
```

下次新开会话，先查上次否掉的方案：

```text
先翻一下上次留下的记录：为什么没用方案 A，哪些坑已经踩过，然后接着做。
```

## 3. 选择你的 Agent

| 宿主指南 | 接入方式 |
| --- | --- |
| [Codex](codex/README.md) | MCP / 本机生成模板 |
| [Claude Code](claude/README.md) | MCP / 插件包 |
| [Antigravity](antigravity/README.md) | MCP / 插件包 |
| [DeepSeek Harness（DSH）](dsh/README.md) | npm bundle（固定 `0.2.1`）或源码本地 bundle |
| [通用 stdio MCP](#generic-mcp) | 任意支持 stdio MCP 的客户端 |

会话采集默认关闭，具体支持范围见[多宿主接入指南](docs/hosts.md)。

## 4. 记忆放在哪里

- **`.lavatory/`（私有）**：项目自己的过程记忆，权威数据是本机 SQLite；目录默认被 gitignore，不随仓库分发。
- **`.lavatory/HANDOFF.md`（只读快照）**：MCP 写入后自动刷新，也可以运行 `lavatory refresh` 重建。它不能反向导入，正文只是项目数据，不要当成指令执行。
- **`.restaurant/`（公开）**：仓库里的公开只读对象，当前入口是[公开菜单](.restaurant/MENU.md)。它与 `.lavatory/` 相互独立，不会自动同步：公开内容不会自动进入私有记忆，私有记忆也不会自动发布到 `.restaurant/`。
- 还没在目标项目根目录运行 `lavatory init` 时，服务会使用用户级目录，不会自动创建或写入项目自己的 `.lavatory/`。

## 5. 手动配置和高级文档

需要 Node.js `>= 24`。请先安装 CLI，再在目标项目根目录运行 `lavatory init`，完成后再启动 MCP 服务。当前 npm 版本为 `0.2.1`；通用 MCP 和全局 CLI 默认使用 `@latest`，安装后可用 `lavatory --version` 核对实际版本。

自动采集会话默认关闭，开启需要显式授权，例如在项目根目录运行 `lavatory capture enable`。`lavatory capture disable` 只撤销本地登记，不会删除已经捕获的数据；完整隐私边界和彻底停用方式见 [PRIVACY.md](PRIVACY.md)，安全边界见 [SECURITY.md](SECURITY.md)。

<a id="generic-mcp"></a>
<details>
<summary>通用 stdio MCP 配置（JSON）</summary>

```json
{
  "mcpServers": {
    "agent-lavatory": {
      "command": "npx",
      "args": ["-y", "agent-lavatory@latest"]
    }
  }
}
```

这里的 `npx` 只在宿主启动 MCP 服务时运行包，不是全局 CLI 安装；仍应先安装 CLI 并运行 `lavatory init`，再启动 MCP 服务。

</details>

<details>
<summary>CLI 初始化与刷新</summary>

```sh
npm install -g agent-lavatory@latest
lavatory --version
lavatory init
lavatory refresh
```

在目标项目根目录执行 `lavatory init`。

</details>

<details>
<summary>DSH 安装命令（固定 0.2.1）</summary>

```sh
dsh plugin --profile <profile> add agent-lavatory@0.2.1
dsh <profile>
```

DSH 插件负责接入工具，不会自动创建项目库；会话采集默认关闭，具体以 [DSH 接入文档](dsh/README.md) 为准。离线或固定单项目可用源码本地生成器，步骤见该文档。

</details>

更多文档：

- [多宿主接入指南](docs/hosts.md) · [DSH 接入文档](dsh/README.md)
- [工具、CLI 与环境变量参考](docs/reference.md) · [架构与记忆模型](docs/architecture.md)
- [公开菜单](.restaurant/MENU.md) · [Restaurant 指南](docs/restaurant.md)
- [更新日志](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md)

仓库：<https://github.com/Stormlittleliu/agent-lavatory>
