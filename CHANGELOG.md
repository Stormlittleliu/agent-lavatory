# Changelog

All notable changes to `agent-lavatory` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.1] - 2026-12-21

### Fixed

- **DSH 原生 Cordis 插件**：修复 0.2.0 在 DSH 0.3.0-rc.4 上由 `apply` 未声明注入就读取 `ctx.skills` 引发的 `cannot get property "skills" without inject` 与 `1 entry did not activate` 警告。插件顶层不再读取 `ctx.skills`，而是通过 `ctx.inject(['skills'], ...)` 在可选服务可用时于注入的子上下文中注册提供者 `mcp-agent-lavatory`，暴露随包 `lavatory-workflow` 技能（支持 `list`/`get`），并在卸载时释放提供者、事件监听与注入；被动 `session/event` 残差观察器仍保持默认关闭、未获授权时不落盘的 fail-closed 行为（本地注册表、显式 root + 白名单与用户级 fallback 的判定见隐私文档）。
- **DSH 包内 MCP 行与技能文档**：MCP 行优先解析随 profile 安装的同包 `agent-lavatory/launcher.mjs`，用 `process.execPath` 与 `ELECTRON_RUN_AS_NODE: '1'` 启动，解析不到时才回退到 `npx -y agent-lavatory@0.2.1`；保留 `LAVATORY_HISTORY: '1'`、stdio 与原有超时/容错配置。同步 DSH bundle、原生插件与技能文档，明确 DSH MCP 客户端暴露工具与服务器说明但不展示 MCP prompt templates，技能由 `lavatory-workflow` / 提供者 `mcp-agent-lavatory` 承载。
- **根转发模块清理与 exports 兼容**：删除 19 个仅做转发的根目录 `.mjs` 模块，保留根目录可执行入口（`launcher.mjs`、`server.mjs`、`cli.mjs`、`history-cli.mjs`、`residue-cli.mjs`、宿主 hook/生成器入口与 DSH 插件入口）；`package.json` 用精确 `exports` 把原有 19 个 `agent-lavatory/<module>.mjs` 旧根转发路径映射到 `src/core`、`src/history`、`src/capture`、`src/cli`、`src/mcp`、`src/hosts` 下的真实实现，保留原特殊入口，并继承 0.2.0 的 `"./*": "./*"` 通配以兼容其余有效包路径；无后缀旧路径和不存在路径仍不可解析。打包文件清单、离线构建与导入断言随新布局同步。

### Changed

- **首页与用户文档**：README 以仓库根目录残留的 `PLAN.md` / `TODO.md` / 交接报告和换会话场景说明 `.lavatory/` 的用途；DSH 入口优先并固定安装 `agent-lavatory@0.2.1`，通用 MCP 与全局 CLI 使用 `@latest` 并提示用 `lavatory --version` 核对；补充 `lavatory init` 落地项目私有记忆、自动采集默认关闭且需显式授权、不强制调用的边界，详细内容链接 docs。
- **版本与文档**：版本升至 `0.2.1`；`docs/architecture.md`、`docs/reference.md`、`docs/hosts.md`、`docs/restaurant.md` 与安全/隐私文档同步 0.2.1 的 DSH 接入、真实 `src/...` 模块路径、命令与公开菜单边界。各公开文档与 locale 统一说明 R1 捕获的三种门禁（本地注册表、显式 `LAVATORY_ROOT` + 白名单、无本地绑定的用户级白名单 fallback）：`lavatory capture disable` 只撤销本地注册，彻底停用还需移除显式配置或停用 observer/hook，且不删除已捕获数据。仓库根 `.restaurant/` 更新为 revision 2 的 0.2.1 公开对象（文档 version 2、`applies_to.version: "0.2.1"`、`applies_to.commit: "target-version:0.2.1"`、`source: "maintainer"`）；0.2.0 的 revision 1 对象保留在发布标签 `agent-lavatory-v0.2.0`。版本升级与离线检查脚本同步至 `0.2.1`；DSH 文档与 locale 统一固定 0.2.1，不再给出旧固定 `@0.2.0` 安装命令。

## [0.2.0] - 2026-12-21

> Release tag: `agent-lavatory-v0.2.0` (distinct from the historical `v0.8.x` tags).

### Added

- **Restaurant public objects**: Author-maintained static `.restaurant/` objects in standard `lavatory-public/1` format plus read-only preview draft `lavatory-public/1-draft` (`PUBLIC_LEGACY_DRAFT`, always `unverified`, never a publish candidate). Strict manifest validation covers format/project/revision, `applies_to`, `entrypoint`, documents, optional file `evidence` and display-only `official_tool`; unknown fields, duplicate JSON members/keys, BOM/invalid UTF-8, size limits, unsafe paths, symlinks/junctions/hard links, missing files and unreferenced entries are rejected. Evidence freshness maps `fresh`→`current`, `stale`/`unknown`→`pending_review`, no evidence/draft→`unverified`; results are read-only, never a truth verdict and never written back.
- **Private self-description**: `lavatory init` (including repeated init) creates `.lavatory/README.md` only when missing, using exclusive `wx` creation (`0600`); existing regular files/manual edits are preserved and unsafe entries are left untouched. Read commands never create or modify it.
- **Restaurant CLI**: `lavatory restaurant init|list|read|check|status|publish`. `list`/`read`/`check`/`status` read only the public object and never open or create `.lavatory`; `init` writes a standard revision-1 unreviewed skeleton only to an absent/empty target and never overwrites. `publish` is a read-only preview by default, showing the complete candidate, per-key diff, privacy scan and approval digest; writing requires explicit `--apply --confirm-sha256`. The digest binds the canonical target path, current target tree (or absence) and candidate tree, is recomputed under an adjacent exclusive lock, and rejects stale/changed content with `PUBLIC_PREVIEW_MISMATCH`. New targets require candidate revision 1; existing targets require the same project and candidate revision = current + 1. Staged sibling install, backup-based rollback/cleanup, structured CLI/MCP error codes and a heuristic privacy preflight (blocks obvious secrets/paths/tokens but can miss them; human review required) are included. No Git, network, upload, or automatic dependency installation.
- **Read-only public domain for MCP**: Optional `domain: "private" | "published"` on `doc_list` and `doc_read`; omitted/private calls and response shapes are unchanged (no `domain` field). Published reads never include private history/evidence/projects, never create a private store, and reject `version` with `PUBLIC_NOT_PUBLISHED`; write tools and history tools do not accept `domain`. Added the `lavatory_publish` prompt alongside the existing five workflows; it is guidance only and never publishes by itself.
- **Fail-closed missing-store guard (CLI and MCP)**: When a valid local `.lavatory/` binding exists, `.lavatory/local/docs.sqlite` is missing, and `.lavatory/HANDOFF.md` mechanically suggests prior active documents, private-store CLI commands and MCP startup/dynamic-root binding fail closed with `DOCS_DB_MISSING_WITH_SNAPSHOT` instead of silently creating a new empty database or overwriting the snapshot. Read-only `lavatory doctor --json`, restore, and explicit public-domain reads remain available; a clean `lavatory init` and an empty HANDOFF snapshot are not blocked.
- **Publication lock safety and manual recovery guidance**: `restaurant publish --apply` never steals, ages out, or automatically deletes an existing lock. `PUBLIC_PUBLISH_BUSY` names the exact lock file and returns `details.manual_recovery_steps` for human-confirmed inspection and removal. A failed lock release is no longer silent: a successful apply returns `lock_released: false` with `PUBLIC_PUBLISH_LOCK_RELEASE_FAILED` in `warnings` and `lock_release` details, while a failed apply preserves the original error and surfaces the lock-release failure. Foreign locks or other objects not proven to be created by the current run are left untouched.

### Changed

- **Documentation and verification status**: README, `docs/hosts.md`, `docs/reference.md` and `docs/restaurant.md` describe the `0.2.0` release, its fixed-version install/upgrade commands and the public object shipped at the repository root under `.restaurant/`. That object is the standard `lavatory-public/1` revision-1 maintainer object (`applies_to.version: "0.2.0"`, `applies_to.commit` pointing at the `agent-lavatory-v0.2.0` release tag, document `source: "maintainer"`), distributed with both the repository and the npm package. The finalization ran the local targeted tests `test/build-claude.test.mjs`, `test/history-package.test.mjs`, `test/init-cli.test.mjs`, `test/universal-plugin.test.mjs` and `test/mcp-distribution.test.mjs` (34 tests, 34 passed). Historical GitHub Actions run `50616603910` at `b15b379` succeeded 6/6 (Windows/Linux/macOS Node 24, Linux Node current, and Ubuntu/Windows pack clean-install) and remains the prior baseline only: it does not establish `0.2.0` CI results or real enterprise on-prem/offline validation. Privacy/Security docs describe public-object publicity, explicit domains, no automatic copy/backfill, heuristic-scan limits, and the host/model data boundary for local content.
- **Security support policy**: `SECURITY.md` lists the `0.2.x` release line as currently supported with security fixes; `0.2.0` is the current version and older versions are unsupported.
- **Package contents**: npm package contents include the public-object entry files `.restaurant/MENU.md` and `.restaurant/manifest.json` as listed in `files`, shipped from the repository-root standard `lavatory-public/1` maintainer object. `test/` stays excluded from the npm package, and docs refer to repository-only test files as code or pinned Git links.

## [0.1.1] - 2026-12-20

(source version; npm package publish pending — 0.1.0 remains the published npm baseline until release)

### Added

- **S1 — Backup & restore**: `lavatory backup <outDir>` and `lavatory restore <backupDir> <targetDir>` with manifest validation, project-identity matching, preview-first restore (`--apply` required), optional residue inclusion (`--include-residue`), and symlink/path-escape guards.
- **S2 — Allowlist diagnostics & support bundle**: structured diagnostics logging and `lavatory support-bundle [--preview] [--apply]` producing an opt-in, anonymous-by-default bundle with allowlisted fields only, preview SHA-256 confirmation, and automatic redaction of secrets and local paths.
- **S3 — Storage inspection & fault/endurance checks**: `lavatory storage <status|inspect> [--json]` read-only storage inspection plus fault-injection and endurance check scripts (`node scripts/endurance-check.mjs` and the test suite).
- **S4 — Onboarding UX**: improved first-run onboarding flows, including `lavatory init --preview-guide`, `--write-guide`, and `--remove-guide` idempotent entry-point guidance, clearer `lavatory doctor --json` guidance, and the `lavatory_onboard` workflow prompt.
- **S5 — CI & offline bundle**: GitHub Actions CI workflow, deterministic host-asset sync check (`node scripts/sync-host-assets.mjs --check`), and self-contained offline bundle build/installer with SHA-256 manifest verification (`node scripts/build-offline-bundle.mjs --out <dir>`).

### Changed

- Hardened redaction in `lavatory share` and `lavatory support-bundle`; outputs remain best-effort masked and require human review before sharing.
- Expanded documentation for local-only storage, privacy boundaries, and contributor checks.

### Fixed

- Corrected and tightened path-escape and symlink rejection behavior across storage, backup/restore, and support-bundle output handling.

## [0.1.0]

### Added

- Initial `agent-lavatory` release: local project companion document MCP server with `.lavatory/` per-project storage, five `doc_*` MCP tools, workflow prompts, and read-only `HANDOFF.md` refresh.
- Optional R1 deterministic session residue capture and R2 read-only history/evidence tools (opt-in).
- `lavatory` CLI with `init`, `doctor`, `share`, `export`, `capture`, and `import-legacy` commands.
- Host integrations and generated assets for Antigravity, Claude Code, Codex, and DSH.

[Unreleased]: https://github.com/Stormlittleliu/agent-lavatory/compare/agent-lavatory-v0.2.0...main
[0.2.1]: https://github.com/Stormlittleliu/agent-lavatory/compare/agent-lavatory-v0.2.0...main
[0.2.0]: https://github.com/Stormlittleliu/agent-lavatory/compare/agent-lavatory-v0.1.0...agent-lavatory-v0.2.0
[0.1.1]: https://github.com/Stormlittleliu/agent-lavatory/compare/agent-lavatory-v0.1.0...main
[0.1.0]: https://github.com/Stormlittleliu/agent-lavatory/tree/agent-lavatory-v0.1.0
