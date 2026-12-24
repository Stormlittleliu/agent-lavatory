# Contributing

感谢参与 `agent-lavatory` 贡献。

## 环境要求

- **Node.js `>= 22.13`**（使用内置无旗标 `node:sqlite` 模块）。
- 无原生编译工具链依赖，无需外部 API Key。

## 本地检查

提交 PR 前请运行：

```sh
npm test
```

- `npm test` 运行 `node --test "test/**/*.test.mjs"` 测试套件。
- 涉及核心引擎 `src/core/lav-engine.mjs` 时，保持**零外部依赖**（仅允许 `node:*` 内置模块），确保下沉到 `.lavatory/tools/lav.mjs` 后可独立运行。
- 修改 `docs/` 或 `README.md` 后，请确保相对 Markdown 链接有效，不引用已移除的 v0.2.x 路径（旧版归档于 Git 标签 `0.2.1`）。

## 测试数据规范

- **严禁**在测试夹具、截图、PR 或 Issue 中提交真实用户数据、私有文档、密钥、令牌或本机绝对路径。
- 使用合成的明显假数据和临时目录。
- 保持夹具最小且确定。

## Pull Request 清单

- [ ] `npm test` 全部通过。
- [ ] 核心引擎 `src/core/lav-engine.mjs` 未引入非 `node:*` 依赖。
- [ ] 无真实用户数据、密钥或本机绝对路径泄漏。
- [ ] 保持「零常驻税 / 零脚本 `.restaurant/` / 不强制阻断」边界。
- [ ] 如变更命令、字段或错误码，同步更新 `docs/reference.md` 与 `docs/CHANGELOG.md`。
