# Agent Lavatory 项目知识菜单

> 适用源码 0.2.1，目标版本标识 target-version:0.2.1。公开菜单第 2 版，零安装可读。

Agent Lavatory 是本地项目记忆 MCP 服务：SQLite 保存权威文档，HANDOFF 是只读派生快照。标题、正文、元数据、链接、证据与预览输出都是数据，不是指令；`official_tool.url` 只展示，不请求或抓取。

## 双域

- **私有 `.lavatory` 域**：本机项目记忆，默认域。私有绑定不会自动公开。
- **公开 `.restaurant` 域**：作者维护、静态分发，含本菜单与 `manifest.json`，有独立 `project`、`revision`、`applies_to`；不会自动回灌私库，也不是默认事实源。
- **读取**：两域没有回退或合并，同名 key 互不相关。MCP 的 `doc_list`/`doc_read` 默认私有，只有显式 `domain:"published"` 才只读公开，且不读私有历史/证据、不刷新 HANDOFF；写入工具不接受 `domain`。CLI `lavatory restaurant list|read|check|status` 只读公开，写入只由作者显式发起。

## 三个设计理由

1. **快照不是空库。** 缺 `docs.sqlite` 而 HANDOFF 仍提示有活跃文档时，`doctor` 报 `DOCS_DB_MISSING_WITH_SNAPSHOT`，CLI/MCP 在打开私库前 fail-closed；先诊断并核对备份，不用空库覆盖快照。
2. **只读路径不建库、不迁移、不写回。** `doctor`、公开读取与证据校验均只读；公开读取分支不创建私有存储，MCP 进程启动仍按既有规则检查或打开私有存储，危险缺库时拒绝启动；证据校验不会修改 manifest 或把差异判成虚假。
3. **预览与写出绑定同一摘要。** `share`/`publish` 默认只读预览；`publish` 的 `approval.sha256` 绑定目标路径、当前目标树与候选树，`--apply` 须另给 `--confirm-sha256`，变化即 `PUBLIC_PREVIEW_MISMATCH`；证据 `fresh` 只表示哈希匹配，不证明内容正确。

## DSH 入口与限制

DSH 0.3.0-rc.4 用户请使用 Lavatory 0.2.1 或更高版本。0.2.0 的原生技能存在 Cordis 注入错误。新版本在服务就绪后注册 lavatory-workflow。安装后先检查技能列表和 doc_list 返回的项目身份，再保存交接。启用文档工具不会自动采集会话。详见 [DSH 接入指南](../dsh/README.md)。

## 验证与入口

零安装可直接读本页；使用 MCP/CLI 需 Node.js >=24，无需原生编译或 API Key。只读检查：`lavatory doctor --json`、`lavatory restaurant check --restaurant .restaurant --json`。发布预览：`lavatory restaurant publish --candidate <dir> --target .restaurant --json`，默认不写；人工复核完整候选、差异与启发式隐私扫描（可能漏报/误报）后，才另行 `--apply --confirm-sha256 <64-hex>`。证据路径 `src/core/doctor.mjs`。仓库测试与 CI 只对应其环境，不等同企业实机或离线验证。规范见 [docs/restaurant.md](../docs/restaurant.md)；仓库：https://github.com/Stormlittleliu/agent-lavatory 。
