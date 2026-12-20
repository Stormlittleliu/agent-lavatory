# Changelog

All notable changes to `agent-lavatory` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[0.1.1]: https://github.com/Stormlittleliu/mcp-agent-lavatory/compare/agent-lavatory-v0.1.0...main
[0.1.0]: https://github.com/Stormlittleliu/mcp-agent-lavatory/tree/agent-lavatory-v0.1.0
