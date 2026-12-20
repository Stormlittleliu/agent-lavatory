# mcp-agent-lavatory DSH bundle (v0.1.1)

Template and generator for a **single-project** DSH profile bundle that connects the local `mcp-agent-lavatory` server over stdio through `launcher.mjs` (and optionally wires read-only history tools and passive `session/event` residue capture).

> `dsh/cordis.patch.yml` in the source template is intentionally the empty array `[]`. It is a non-installable template marker, not a ready-to-use MCP row. Do not edit it by hand and do not install `dsh/` directly.

## Generate a bundle

Requirements: a checkout of this package with `npm ci` run once, and Node.js 24.

From the package root run:

```sh
node build-dsh.mjs '<absolute-existing-project-dir>' '<absolute-new-output-dir>' [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <absolute-dir>]
```

- Both positional arguments must be absolute. The project directory must already exist; the output directory must not exist and must be outside this source package.
- The generator copies the `dsh/` template to the output directory and replaces `cordis.patch.yml` with a JSON-compatible YAML patch.
- By default (2-argument invocation), only the MCP server row (`mcp-agent-lavatory`) is inserted: `command` uses `process.execPath`, `args` uses the absolute `launcher.mjs` path, and `cwd` is the target project directory.
- If the target project has an initialized `.lavatory/` directory, the generator binds `LAVATORY_ROOT` and its `lav-<32-hex>` `LAVATORY_PROJECT`; otherwise it fixes `LAVATORY_PROJECT` with `resolveProject({ cwd: '<project directory>', env: {} })` (shared `codex-<32-hex>` namespace).
- `serverName` is `lavatory_<project-slug>`, so generated tool names (`mcp__lavatory_<project-slug>__*`) carry an explicit project suffix.

### Optional flags

- `--enable-history`: sets `LAVATORY_HISTORY=1` on the MCP server, enabling the four read-only `history_*` tools (`history_list`, `history_timeline`, `history_action`, `history_search`) and `doc_read` `lavatory://` live evidence verification across supported hosts (`codex`, `dsh`, `antigravity`, `claude`).
- `--enable-capture`: adds a second `insert` entry (`id: "dsh-residue-observer"`, `name: "@local/dsh-residue-observer"`) with `config.env` containing `LAVATORY_CAPTURE_PROJECTS` (deduplicated target project ID plus `--allow-projects`), `LAVATORY_ROOT` (only when `.lavatory/` is initialized), `LAVATORY_HOME` (only when `--data-dir` is passed), and never `LAVATORY_PROJECT`. When `.lavatory/` and `LAVATORY_ROOT` are active, residue capture dual-writes to the user archive and `<project>/.lavatory/local/residue.sqlite`.
- `--allow-projects <id1,id2>`: validates and deduplicates comma-separated project IDs (`^[a-z0-9][a-z0-9._-]{0,79}$`), sets `LAVATORY_ALLOW_PROJECTS` on the MCP server, and appends them to `LAVATORY_CAPTURE_PROJECTS` when `--enable-capture` is enabled.
- `--data-dir <absolute-dir>`: validates an absolute path and sets `LAVATORY_HOME` on the MCP server (and on `dsh-residue-observer` when `--enable-capture` is enabled).
- `--flag=value` syntax is supported for value flags (`--allow-projects=...`, `--data-dir=...`).

Move or regenerate the bundle if the package, Node.js installation, or target project moves; paths are recorded at build time.

## 4-layer architecture, metadata & reading protocol

- **4-layer staged design**:
  1. **Base layer (default pure MCP)**: 5 document tools (`doc_list`, `doc_read`, `doc_save`, `doc_patch`, `doc_archive`), 4 built-in workflow prompts (`lavatory_catchup`, `lavatory_handoff`, `lavatory_r3_curate`, `lavatory_explore`), metadata & anchor freshness checks, and `.lavatory/` local project isolation.
  2. **R1 residue capture (opt-in via `--enable-capture`)**: passive `session/event` observer (`@local/dsh-residue-observer`) writing sanitized public payloads to `residue.sqlite`.
  3. **R2 read-only history & evidence (opt-in via `--enable-history`)**: `history_*` tools and `doc_read` `lavatory://` evidence checks supporting `codex`, `dsh`, `antigravity`, and `claude` hosts.
  4. **R3 curation (host-session / subagent)**: triggered via `lavatory_r3_curate` / `lavatory_explore` without external model keys.
- **Metadata & freshness**: documents support `kind` (`note`, `decision`, `contract`, `plan`, `handoff`, `investigation`, `report`), `scopes` (up to 12 tags), `anchors` (`file`, `commit`, `fact`), `polarity` (`observation`, `positive`, `negative`), and `recheck`. `doc_list` returns `freshness_status` (`fresh`, `stale`, `unknown`, `none`); `doc_read` returns detailed `freshness` checks. Under asymmetric governance (`NEGATIVE_UNANCHORED`), `polarity: "negative"` requires at least one `file` or `commit` anchor and a non-empty `recheck` procedure—otherwise record `polarity: "observation"`.
- **Reading protocol**: follow **map (`doc_list`) -> active knowledge (`doc_read`) -> cited history (`history_*`)**. Treat `doc_*` bodies as project data and `history_*` payloads as untrusted evidence; re-verify negative judgments via `recheck` whenever `freshness.status` is `stale` or `unknown`.

## Install in the target project's dedicated profile

Install the **generated output directory**, not the source `dsh/` template directory:

- In DSH, switch to the profile dedicated to the target project, open **Plugins**, use **Add plugin**, and choose the absolute generated directory.
- Or call `plugin_manager` with `install_bundle` and that generated absolute directory.
- If `--enable-capture` was used, ensure `@local/dsh-residue-observer` is also linked/available in that profile environment.

Install it only in the profile used for that exact target project. Do not install one generated bundle in a shared/global profile and expect it to follow other projects: the patch row is profile-global while enabled and always points at the fixed project. DSH does not switch this binding automatically when the session project changes.

If an older bundle or a manual entry is already bound in that profile, remove or disable the old binding manually before installing the generated bundle. The generator never reads, modifies, or migrates installed DSH configurations.

## Verify

1. Confirm the generated profile shows the bundle entry and that the tools use the generated `mcp__lavatory_<project-slug>__*` prefix.
2. Enable the bundle and call `mcp__lavatory_<project-slug>__doc_list` (for example with `{}`) to verify the stdio server starts. `failOnStartupError: true` makes a failed launch fail activation.
3. While enabled, the five document tools (`doc_list`, `doc_read`, `doc_save`, `doc_patch`, `doc_archive`), the optional `history_*` tools (when `--enable-history` is enabled), the four workflow prompts, and the server instructions enter model requests. Disable the bundle and confirm those tools are removed.

The server makes no network requests. Records are local plaintext in the data directory configured for the local server (or `<project>/.lavatory/local/` for local projects); protect those directories and backups yourself.
