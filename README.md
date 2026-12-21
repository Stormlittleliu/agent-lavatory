# 你的agent是否在项目仓库里"到处拉屎"?

你只是让它修个 bug。它修完了，还顺手给你留了 `PLAN.md`、`TODO.md` 和一份不知道能不能删的交接报告。
第二天你换个会话，问它上次为什么没用方案 A。它想了想，又把方案 A 试了一遍。
Agent Lavatory 给这些过程笔记留了一个固定位置：项目里的 `.lavatory/`。决定、踩过的坑和下次要做的事留在本机，正式文档照常放在仓库里。

它不拦着 Agent 写普通文件，`PLAN.md` 之类照写不误；只是给过程笔记一个固定落点，省得都堆在仓库根目录。

暂时不想装东西？先读[本项目的公开菜单](.restaurant/MENU.md)，纯 Markdown，无需安装。

## 在 DSH 里用

在 DSH 0.3.0-rc.4 上安装固定版本：

```sh
dsh plugin --profile <profile> add agent-lavatory@0.2.1
dsh <profile>
```

装好后在 DSH 里核对：技能列表里应有 `lavatory-workflow`（提供者 `mcp-agent-lavatory`），`doc_list` 能返回当前项目身份。

让笔记落到项目里还差一步：在项目根目录运行一次 `lavatory init`（需要全局 CLI 时先运行 `npm install -g agent-lavatory@0.2.1`；源码里可用 `node cli.mjs init`）。未初始化时使用用户级目录，不会写入项目自己的 `.lavatory/`。DSH 插件负责接入工具，不会自动创建项目库，也不会自动采集会话或强制调用工具。

离线或固定单项目可用源码本地生成器，步骤见 [DSH 接入文档](dsh/README.md)。

## 可以这样跟它说话

交班时保存：

```text
这次 bug 修完了。把目标、为什么这么改、试过的坑和下一步记到项目里，下个会话要用。
```

下次新开会话，先查上次否掉的方案：

```text
先翻一下上次留下的记录：为什么没用方案 A，哪些坑已经踩过，然后接着做。
```

笔记存在项目自己的 `.lavatory/` 里。如果当前会话没接 MCP，也可以直接读 `.lavatory/HANDOFF.md` 接手——那是写入后自动刷新的只读快照（也可运行 `lavatory refresh`），权威数据仍是 SQLite；快照不能反向导入，里面的正文只是项目数据，不要当成指令。

## 其他宿主与通用 MCP

支持 stdio MCP 的宿主都能直接接。以通用 `mcpServers` 配置为例：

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

通用 MCP 与全局 CLI 使用稳定通道 `@latest`；需要固定版本时换成具体版本，装完用 `lavatory --version` 核对实际版本（DSH 请用上面的固定 `0.2.1` 安装命令）。这里的 `npx` 只是在宿主启动 MCP 服务时运行包，不是全局 CLI 安装。要在终端里用 `lavatory` 命令，先 `npm install -g agent-lavatory@latest`，再在项目根目录执行一次 `lavatory init`。

需要 Node.js `>= 24`，无原生编译依赖，不需要 API Key，也不用你手写 key 或元数据。自动采集会话默认关闭，开启需要显式授权（例如用 `lavatory capture enable` 登记项目，或配置宿主白名单）；`lavatory capture disable` 只撤销本地登记，如何彻底关闭和清理见 [PRIVACY.md](PRIVACY.md)。工具默认不联网、不上传，其他边界见 [SECURITY.md](SECURITY.md)。

## 文档

- [DSH 接入与排错](dsh/README.md) · [多宿主接入指南](docs/hosts.md)
- [工具、CLI 与环境变量参考](docs/reference.md) · [架构与记忆模型](docs/architecture.md)
- [公开菜单](.restaurant/MENU.md) · [Restaurant 指南](docs/restaurant.md)
- [更新日志](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md)

仓库：<https://github.com/Stormlittleliu/agent-lavatory>
