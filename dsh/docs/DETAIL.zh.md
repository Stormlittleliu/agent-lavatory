![Agent 通过 MCP 工具读写本地项目文档数据库](preview.svg)

## 单项目 profile bundle

源码 `dsh/` 模板不是可直接安装的 bundle；其 `dsh/cordis.patch.yml` 故意为空数组 `[]`。请在包根目录生成实际 bundle：

```sh
node build-dsh.mjs '<绝对存在的项目目录>' '<绝对全新输出目录>'
```

生成器要求项目目录为绝对路径且已存在，输出目录为绝对路径且尚未存在，并位于源码包之外。生成器复制 `dsh/` 模板，并写入 JSON 兼容 YAML patch，保留原有 `insert` 行结构。生成行的 `command` 为 `process.execPath`，`args` 为 `launcher.mjs` 的绝对路径，`cwd` 为目标项目目录，并通过 `resolveProject({ cwd, env: {} })` 固定 `LAVATORY_PROJECT`。patch 不写死数据目录；`serverName` 带明确的项目后缀，避免用户误以为该绑定会跨项目自动切换。

只将生成目录安装到该目标项目专用的 DSH profile。该 profile 中若存在旧绑定，必须手动移除或停用；生成器不会修改已安装配置。会话项目变化时，DSH 不会自动切换此绑定。

服务运行期间不访问网络。记录以本地明文形式保存在服务自身配置的数据目录中；请自行保护该目录及其备份。
