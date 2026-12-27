**简体中文** | [English](README.en.md)

# 你的 Agent 又在项目仓库里到处拉 shit.md 了？

把项目决策与交接笔记放进 Git 忽略的 `.lavatory/`（入口 `HANDOFF.md`），别再让临时文档铺满仓库根目录。

**先说边界：** 写入是**显式的**（`init` 不自动抓取）；可选钩子仅软提醒部分写文件工具，不阻断，不覆盖 shell 重定向；CLI 不调额外模型。

## 使用前后（示意）

```text
Before (根目录散落)         After (干净仓库 + 私有记忆)
|- PLAN.md  TODO.md        |- src/  migrations/  docs/
|- shit.md  HANDOFF_v2.md  `- .lavatory/       (Git 忽略)
`- src/  migrations/          |- HANDOFF.md    (新 Agent 先读)
                              |- tools/lav.mjs (项目垫片)
                              `- .internal/    (SQLite，勿读)
```

## 真实决策示例与新 Agent 提问

- **已存决策（`test-db-migration`）：** 测试库启动重建，直接改表会丢；修复写进 `migrations/`，重启后确认变更保留（需人工确认）。
- **新 Agent 读 `.lavatory/HANDOFF.md` 即答：** 手改表为何消失（启动重建）· 修哪（`migrations/`）· 怎么验（重启后确认迁移变更保留）。

## 安装 0.4.0（版本固定）

固定版本安装命令为 `npm install -g agent-lavatory@0.4.0`；离线或需本地产物时使用下方 tgz 方式。需 **Node.js >= 24.15.0** 且内置 **SQLite FTS5**（缺 FTS5 则 `init` 拒绝）。CLI 为 `lavatory`，垫片为 `node .lavatory/tools/lav.mjs`。

已有 .lavatory/？先停写、库外备份，按[升级指南](docs/hosts.md)隔离升级，勿照下方新装。

逐行执行（PS 5.1 不支持 `&&`）；演示需源码。首次离线安装本地 tgz 仍依赖本机 npm 缓存中已有依赖。

```sh
# 1. 固定版本安装：
npm install -g agent-lavatory@0.4.0
lavatory --version

# 离线安装（已有 .tgz 时在产物目录直接安装；从源码则先打包）：
# cd /path/to/agent-lavatory
# npm pack --ignore-scripts
# npm install -g ./agent-lavatory-0.4.0.tgz
# lavatory --version

# 2. 确认 0.4.0 后切入目标项目，先核对目录再 init：
cd /path/to/your-project
pwd
lavatory init
lavatory doctor --json

# 3. 显式写入；新会话先读 .lavatory/HANDOFF.md：
lavatory save --key test-db-migration --category decision --title "测试库重建走迁移" --summary "测试库启动重建，改表会丢；修在 migrations/" --body "验证：写迁移进 migrations/，重启后确认变更保留。" --expected-version 0
lavatory read --all
```

## 可复制助手提示

```text
如已有 .lavatory/，停写并库外备份，按 docs/hosts.md 升级，跳过下文。
安装 0.4.0（逐行，PS 5.1 无 &&）：npm install -g agent-lavatory@0.4.0。
离线安装：产物目录运行 npm install -g ./agent-lavatory-0.4.0.tgz；从源码先 cd 源码目录，npm pack --ignore-scripts，再安装该 tgz（首次离线安装仍依赖本机 npm 缓存已有依赖）。
运行 lavatory --version 确认 0.4.0；cd 目标项目并 pwd 核对，执行 lavatory init 与 lavatory doctor --json（查全部字段，勿只看 ok:true）。
后续先读 .lavatory/HANDOFF.md，按需 lavatory read --all（或 node .lavatory/tools/lav.mjs read --all）；勿读 .internal/，勿散落 PLAN.md/TODO.md，仅决策变化时写入。
```

- 详见 [演示](docs/demo.md)（需源码）、[宿主接入](docs/hosts.md) 与 [DSH 接入](docs/dsh.md)（MCP 默认 `readonly`，DSH 仅可选，卸载留数据）；v0.2.x 见标签 `0.2.1`。

---

[菜单](.restaurant/MENU.md) · [演示](docs/demo.md) · [宿主](docs/hosts.md) · [DSH](docs/dsh.md) · [架构](docs/architecture.md) · [参考](docs/reference.md) · [Restaurant](docs/restaurant.md) · [日志](docs/CHANGELOG.md) · [贡献](docs/CONTRIBUTING.md) · [隐私](docs/PRIVACY.md) · [安全](docs/SECURITY.md)
