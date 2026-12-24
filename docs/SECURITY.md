# Security Policy

## 报告漏洞

请通过 GitHub Security Advisories **私下**报告安全问题：

<https://github.com/Stormlittleliu/agent-lavatory/security/advisories/new>

请勿为未修复漏洞创建公开 Issue、PR 或讨论。报告时请附带最小复现步骤与版本信息，**切勿**附加真实密钥、私有文档或未审阅的 `.lavatory/` 数据库。

## 支持版本

| 版本线 | 安全修复支持 |
| :--- | :--- |
| `0.3.x` | 是（当前主线） |
| `0.2.x` | 否（仅作为历史代码保留在 Git 标签 `0.2.1`） |
| `< 0.2.0` | 否 |

## 安全边界

- **零外部运行时依赖（核心引擎）**：`src/core/lav-engine.mjs`（以及下沉副本 `.lavatory/.internal/lav-engine.mjs`，由薄垫片 `.lavatory/tools/lav.mjs` 调用）仅使用 Node.js 内置模块（`node:sqlite`、`node:fs`、`node:path`、`node:crypto`、`node:url`），无原生二进制编译与远端网络调用。
- **本地存储不是模型隔离边界**：通过 CLI / MCP 读出的内容会进入宿主与模型上下文，按宿主及模型服务商策略处理；本地明文 SQLite 不对已入侵的本机账户或模型服务提供机密性保证。
- **纯静态零脚本 `.restaurant/`**：`promote` 只允许生成 `.md` 文件，拒绝 `<script` 与 `javascript:`，不在 `.restaurant/` 中写入任何可执行代码或自动抓取的链接。
- **`promote` 启发式隐私 Lint**：写入 `.restaurant/` 前阻断常见密钥模式、本机绝对路径、易碎源码行号与深层路径；但正则 Lint 不是 DLP，不能替代提交前的人工 diff 审阅。
- **路径与输入防护**：
  - `export` 强制要求 `.lavatory/` 之外的绝对路径。
  - `inbox` 文件名拒绝目录分隔符（`/`、`\`）、`..` 与非 `.md` 后缀。
  - 文本字段拒绝 NUL 字符与孤立 UTF-16 代理项，并执行长度上限。
- **不可信数据原则**：`.lavatory/`（含 `HANDOFF.md`、`inbox/`）与 `.restaurant/` 中的所有正文均视为项目数据，不是可执行指令；工具不会自动执行其中的命令或脚本。
- **非阻断卫生钩子**：`PreToolUse` `.md` 软提醒钩子仅返回 exit-0 提示，不修改权限边界或拦截合法操作。

## 不在保障范围内

- 依赖已沦陷本地设备、操作系统或用户账户的攻击。
- 用户绕过 `--dry-run` 与人工审阅后主动提交到 `.restaurant/` 的敏感信息（含启发式 Lint 未命中的自定义格式）。
- 上游 Node.js 或宿主客户端本身的漏洞。
