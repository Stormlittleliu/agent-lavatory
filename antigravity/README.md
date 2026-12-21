# mcp-agent-lavatory Antigravity Plugin Template

Template directory for generating a **single-project** Antigravity plugin bundle that connects the local `mcp-agent-lavatory` MCP server over stdio through `launcher.mjs` (and optionally wires read-only session history and residue capture hooks).

> **Do not install `antigravity/` directly.** This directory is a static source template and intentionally omits runnable `mcp_config.json` and `hooks.json` files. Always generate an installable bundle outside the repository with `build-antigravity.mjs`.

## Template Contents

- `plugin.json` — Antigravity plugin manifest (`name`, `displayName`, `version`, `description`, `logo`, `suggestedPrompts`).
- `assets/logo.svg` — 128x128 transparent plugin icon.
- `rules/AGENTS.md` — Always-on agent instructions for safe `doc_*` and `history_*` usage, the reading protocol, and observation-vs-negative-judgment governance.
- `skills/lavatory-workflow/SKILL.md` — Structured workflow skill for the reading protocol, anchored negative judgments, handoffs, and history citations.

## Generate an Installable Bundle

Requirements: a checkout of this package with `npm ci` run once, and Node.js 24.

From the package root, run:

```sh
node build-antigravity.mjs <abs-project-dir> <abs-new-out-dir> [--enable-history] [--enable-capture]
```

- `<abs-project-dir>` must be an absolute path to an existing project directory.
- `<abs-new-out-dir>` must be an absolute path to a new output directory outside this source repository.
- `--enable-history` (optional): enables read-only `history_*` tools and `lavatory://` link validation in the generated `mcp_config.json` (`LAVATORY_HISTORY=1`).
- `--enable-capture` (optional): generates `hooks.json` for automatic project-scoped session residue capture (`LAVATORY_CAPTURE_PROJECTS` scoped to the target project). For an initialized local project the generated hook also sets `LAVATORY_ROOT` explicitly, so the local registry is not consulted and `lavatory capture disable` alone does not stop it; remove/disable the hook or clear its `LAVATORY_ROOT` / `LAVATORY_CAPTURE_PROJECTS` settings. Independently enabled local-registry capture (`lavatory capture enable` / `lavatory capture disable`) or the user-level `LAVATORY_CAPTURE_PROJECTS` fallback follows the gate described in [PRIVACY.md](../PRIVACY.md#optional-residue-capture-r1).

The generator copies this template to `<abs-new-out-dir>` and writes the generated `mcp_config.json` (and `hooks.json` when `--enable-capture` is specified) using the local Node.js executable, this package's absolute script paths, and the resolved project ID for `<abs-project-dir>`.

Regenerate the bundle if this repository, Node.js, or the target project moves, because generated configs record local absolute paths at build time.

## Install and Verify

1. Install the **generated output directory** (`<abs-new-out-dir>`), not the raw `antigravity/` template directory, in Antigravity for the target project.
2. Confirm the plugin loads with its rules (`rules/AGENTS.md`), skill (`lavatory-workflow`), and MCP tools (`doc_list`, `doc_read`, `doc_save`, `doc_patch`, `doc_archive`, plus `history_*` if `--enable-history` was enabled).
3. Call `doc_list` (for example with `{}`) to verify the stdio server starts cleanly.

The server makes no network requests. Documents and optional session residue are stored locally in plaintext in the configured data directory (`LAVATORY_HOME` or default); protect that directory and its backups accordingly.
