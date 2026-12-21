# mcp-agent-lavatory Codex Template

Template directory for generating a **single-project** Codex integration bundle that configures the local `mcp-agent-lavatory` MCP server over stdio through `launcher.mjs` (and optionally wires read-only session history and residue capture hooks).

> **Do not use `codex/` directly.** This directory is a static source template and intentionally omits runnable `config.mcp.toml` and `hooks.json` files. Always generate a bundle outside the repository with `build-codex.mjs`.

## Template Contents

- `AGENTS.md` — Codex instructions for safe `doc_*` and `history_*` usage, the reading protocol, observation-vs-negative-judgment governance, and `lavatory://` citations.
- `skills/lavatory-workflow/SKILL.md` — Workflow skill covering the reading protocol, `freshness` / `recheck` / `NEGATIVE_UNANCHORED`, `lavatory anchor`, `lavatory_explore`, and history citations.

## Generate a Codex Bundle

Requirements: a checkout of this package with `npm ci` run once, and Node.js 24+.

From the package root, run:

```sh
node build-codex.mjs <abs-project-dir> <abs-new-out-dir> [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <absolute-dir>] [--server-name <name>]
```

- `<abs-project-dir>` must be an absolute path to an existing project directory. If `<abs-project-dir>/.lavatory` is initialized, `build-codex.mjs` automatically binds `LAVATORY_ROOT` and the `lav-*` project ID.
- `<abs-new-out-dir>` must be an absolute path to a new output directory outside this source repository.
- `--enable-history` (optional): enables read-only `history_*` tools and `lavatory://` link validation in `config.mcp.toml` (`LAVATORY_HISTORY=1`).
- `--enable-capture` (optional): emits `hooks/capture.mjs` and `hooks.json` for project-scoped Codex residue capture (`LAVATORY_CAPTURE_PROJECTS`). Omitted by default for pure-MCP usage. For an initialized local project the generated hook also sets `LAVATORY_ROOT` explicitly, so the local registry is not consulted and `lavatory capture disable` alone does not stop it; remove/disable the hook or clear its `LAVATORY_ROOT` / `LAVATORY_CAPTURE_PROJECTS` settings. Independently enabled local-registry capture (`lavatory capture enable` / `lavatory capture disable`) or the user-level `LAVATORY_CAPTURE_PROJECTS` fallback follows the gate described in [PRIVACY.md](../PRIVACY.md#optional-residue-capture-r1).
- `--allow-projects <id1,id2>` (optional): sets `LAVATORY_ALLOW_PROJECTS` (and adds those IDs to `LAVATORY_CAPTURE_PROJECTS` when `--enable-capture` is set).
- `--data-dir <absolute-dir>` (optional): sets `LAVATORY_HOME` for user-level document/residue storage (and user-archive dual-write alongside `.lavatory/local/`).
- `--server-name <name>` (optional): custom `[mcp_servers.<name>]` table name in `config.mcp.toml` (defaults to `mcp-agent-lavatory`).

Regenerate the bundle if this repository, Node.js, or the target project moves, because generated configs record local absolute paths at build time.

## Apply in Codex and Verify

1. **MCP server (`config.mcp.toml`)**: Merge the generated `[mcp_servers.<serverName>]` section from `config.mcp.toml` into `<project>/.codex/config.toml` (or `~/.codex/config.toml`).
2. **Instructions (`AGENTS.md`)**: Copy or merge `AGENTS.md` into `<project>/AGENTS.md` (or `~/.codex/AGENTS.md`).
3. **Skill (`skills/lavatory-workflow/SKILL.md`)**: Copy `skills/lavatory-workflow/SKILL.md` into `<project>/.agents/skills/lavatory-workflow/SKILL.md` (or `~/.agents/skills/lavatory-workflow/SKILL.md`).
4. **Optional capture hooks (`hooks.json` + `hooks/capture.mjs`)**: Only generated when `--enable-capture` is passed. Merge the `hooks` entries from `hooks.json` into `~/.codex/hooks.json` (keep any existing `notify` setting unchanged), keep `hooks/capture.mjs` at its referenced path, and review/trust the hooks in Codex with `/hooks`.
5. **Verify**: Start Codex in `<abs-project-dir>` and call `doc_list` (for example with `{}`) to confirm the stdio server starts cleanly.

The server makes no network requests. Documents and optional session residue are stored locally in plaintext in `.lavatory/local/` and/or the configured `LAVATORY_HOME` directory; protect those directories and their backups accordingly.
