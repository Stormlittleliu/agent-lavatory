# mcp-agent-lavatory Claude Code Plugin Template

Template directory for generating a **single-project** Claude Code plugin bundle that connects the local `mcp-agent-lavatory` MCP server over stdio through `launcher.mjs` (and optionally wires read-only session history and residue capture hooks).

> **Do not install `claude/` directly.** This directory is a static source template and intentionally omits runnable `.mcp.json` and `hooks/` files. Always generate an installable bundle outside the repository with `build-claude.mjs`.

## Template Contents

- `.claude-plugin/plugin.json` — Claude Code plugin manifest (`name`, `version`, `description`).
- `CLAUDE.md` — Concise project-agnostic instructions for safe `doc_*` and `history_*` usage, the reading protocol, and observation-vs-negative-judgment governance.
- `skills/lavatory-workflow/SKILL.md` — Structured workflow skill for the reading protocol, anchored negative judgments, handoffs, and history citations.

## Generate an Installable Bundle

Requirements: a checkout of this package with `npm ci` run once, and Node.js 24.

From the package root, run:

```sh
node build-claude.mjs <abs-project-dir> <abs-new-out-dir> [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <abs-dir>] [--plugin-name <name>]
```

- `<abs-project-dir>` must be an absolute path to an existing project directory.
- `<abs-new-out-dir>` must be an absolute path to a new output directory outside this source repository.
- `--enable-history` (optional): enables read-only `history_*` tools and `lavatory://` link validation in the generated `.mcp.json` (`LAVATORY_HISTORY=1`).
- `--enable-capture` (optional): generates `hooks/hooks.json` and `hooks/capture.mjs` for automatic project-scoped session residue capture (`LAVATORY_CAPTURE_PROJECTS` scoped to the target project and any `--allow-projects`). Without this flag, no `hooks/` directory is emitted (pure-MCP + skill + `CLAUDE.md`). For an initialized local project the generated hook also sets `LAVATORY_ROOT` explicitly, so the local registry is not consulted and `lavatory capture disable` alone does not stop it; remove/disable the hook or clear its `LAVATORY_ROOT` / `LAVATORY_CAPTURE_PROJECTS` settings. Independently enabled local-registry capture (`lavatory capture enable` / `lavatory capture disable`) or the user-level `LAVATORY_CAPTURE_PROJECTS` fallback follows the gate described in [PRIVACY.md](../PRIVACY.md#optional-residue-capture-r1).
- `--allow-projects <id1,id2>` (optional): grants read-only cross-project `doc_list`/`doc_read` and `history_*` access (and includes those project IDs in `LAVATORY_CAPTURE_PROJECTS` when `--enable-capture` is set).
- `--data-dir <abs-dir>` (optional): pins `LAVATORY_HOME` in `.mcp.json` (and `hooks/capture.mjs` when `--enable-capture` is set).
- `--plugin-name <name>` (optional): overrides the plugin name in `.claude-plugin/plugin.json` and the server key in `.mcp.json`.

If `<abs-project-dir>` contains an initialized `.lavatory/` local project (`lavatory init`), `build-claude.mjs` automatically detects it and sets `LAVATORY_ROOT` and the `lav-*` project ID in `.mcp.json` (and `LAVATORY_ROOT` in `hooks/capture.mjs` when `--enable-capture` is set).

Regenerate the bundle if this repository, Node.js, or the target project moves, because generated configs record local absolute paths at build time.

## Install and Verify in Claude Code

1. Launch Claude Code with the generated output directory:

   ```sh
   claude --plugin-dir <abs-new-out-dir>
   ```

2. Confirm the plugin loads with `CLAUDE.md`, the `lavatory-workflow` skill, and the MCP tools (`doc_list`, `doc_read`, `doc_save`, `doc_patch`, `doc_archive`, plus `history_*` if `--enable-history` was enabled).
3. MCP prompts (`lavatory_catchup`, `lavatory_handoff`, `lavatory_r3_curate`, `lavatory_explore`) are exposed by the server and available as slash commands in Claude Code.
4. Call `doc_list` (for example with `{}`) to verify the stdio server starts cleanly.

The server makes no network requests. Documents and optional session residue are stored locally in plaintext in the configured data directory (`LAVATORY_HOME`, `.lavatory/local/`, or default); protect that directory and its backups accordingly.
