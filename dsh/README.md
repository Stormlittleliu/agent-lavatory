# mcp-agent-lavatory DSH bundle (v0.2.0)

Lavatory reaches DSH by two distinct routes. Choose one; their installation and update properties differ.

| Route | What is installed | Local generation? |
| --- | --- | --- |
| **A. npm bundle** | the root npm package `agent-lavatory`; its root `package.json` exposes `dsh-bundle.patch.yml` through `dsh.bundle.patch` | No |
| **B. source-local standalone bundle** | output of `node build-dsh.mjs ...`: one fixed project, pinned to the local absolute `launcher.mjs` | Yes |

## Route A: npm bundle (`dsh.bundle.patch`)

- The root npm package `agent-lavatory@0.2.0` declares `dsh.bundle.patch` → `./dsh-bundle.patch.yml` in its root `package.json`. DSH consumes that patch from the package: no checkout, no `node build-dsh.mjs` run, and no local absolute path are involved.
- The root patch inserts the native plugin row (`id: mcp-agent-lavatory`, `name: agent-lavatory/dsh-plugin`) and an MCP client row (`id: mcp-agent-lavatory-mcp`) that launches `npx -y agent-lavatory@0.2.0` over stdio. It keeps `serverName: mcp-agent-lavatory`, `env.LAVATORY_HISTORY: '1'`, `failOnStartupError: false`, and `toolCallTimeoutMs: 60000`. The fixed `@0.2.0` avoids silently following a newer package. It adds no capture, project-allowlist, or permission configuration.
- `npx` here is only the runtime the DSH MCP client starts from the npm package; it does not install the global `lavatory` CLI. To get the global CLI, run `npm install -g agent-lavatory@0.2.0`.
- **Install**: in DSH's host plugin manager/UI, add the npm package `agent-lavatory@0.2.0` (or use the plugin installation method provided by your DSH version), then enable the plugin and MCP entry through DSH's normal flow.
- **Verify**: with the 0.2.0 CLI installed, `lavatory --version` prints `0.2.0`; `lavatory doctor --json` is a read-only diagnosis of the private binding and data directory (it does not validate the DSH profile or public objects). In DSH, confirm the plugin/MCP row is enabled and call the read-only `doc_list` tool with `{}`. The five `doc_*` tools and, because of `LAVATORY_HISTORY: '1'`, the read-only `history_*` tools should be available; R1 capture remains off (see below).
- **Uninstall**: disable and remove the Lavatory plugin and MCP entry through DSH's plugin UI, or remove the dedicated profile. Removing the integration does not require deleting project memory: keep `.lavatory/`, the private document database, and any residue data directory. Back up first if you intend to remove local data separately.

## Route B: source-local standalone bundle (`node build-dsh.mjs`)

The local generator is independent from the npm wrapper: it does not read `dsh-bundle.patch.yml`, does not invoke npm/npx, and makes no network or install calls. Use it for offline development or a fixed single-project bundle.

> `dsh/cordis.patch.yml` in the source template is intentionally the empty array `[]`. It is a non-installable template marker, not a ready-to-use MCP row. Do not edit it by hand and do not install `dsh/` directly.

Requirements: a checkout of this package with `npm ci` run once, and Node.js 24. From the package root run:

```sh
node build-dsh.mjs '<absolute-existing-project-dir>' '<absolute-new-output-dir>' [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <absolute-dir>]
```

If the `lavatory` CLI from this package/checkout is available, the existing shorthand `lavatory init dsh <absolute-existing-project-dir> <absolute-new-output-dir> [same flags]` forwards to this same local generator (still Route B).

- Both positional arguments must be absolute. The project directory must already exist; the output directory must not exist and must be outside this source package.
- The generator copies the `dsh/` template to the output directory and replaces `cordis.patch.yml` with a JSON-compatible YAML patch.
- By default (2-argument invocation), only the MCP server row (`mcp-agent-lavatory`) is inserted: `command` uses `process.execPath`, `args` uses the absolute `launcher.mjs` path, and `cwd` is the target project directory. R1 capture and R2 history are both disabled.
- If the target project has an initialized `.lavatory/` directory, the generator binds `LAVATORY_ROOT` and its `lav-<32-hex>` `LAVATORY_PROJECT`; otherwise it fixes `LAVATORY_PROJECT` with `resolveProject({ cwd: '<project directory>', env: {} })` (shared `codex-<32-hex>` namespace).
- `serverName` is `lavatory_<project-slug>`, so generated tool names (`mcp__lavatory_<project-slug>__*`) carry an explicit project suffix.

### Optional generator flags

- `--enable-history`: sets `LAVATORY_HISTORY=1` on the MCP server, enabling the four read-only `history_*` tools (`history_list`, `history_timeline`, `history_action`, `history_search`) and `doc_read` `lavatory://` live evidence verification across supported hosts (`codex`, `dsh`, `antigravity`, `claude`).
- `--enable-capture`: adds a second `insert` entry (`id: "dsh-residue-observer"`, `name: "@local/dsh-residue-observer"`) with `config.env` containing `LAVATORY_CAPTURE_PROJECTS` (deduplicated target project ID plus `--allow-projects`), `LAVATORY_ROOT` (only when `.lavatory/` is initialized), `LAVATORY_HOME` (only when `--data-dir` is passed), and never `LAVATORY_PROJECT`. When `.lavatory/` and `LAVATORY_ROOT` are active, residue capture dual-writes to the user archive and `<project>/.lavatory/local/residue.sqlite`.
- `--allow-projects <id1,id2>`: validates and deduplicates comma-separated project IDs (`^[a-z0-9][a-z0-9._-]{0,79}$`), sets `LAVATORY_ALLOW_PROJECTS` on the MCP server, and appends them to `LAVATORY_CAPTURE_PROJECTS` when `--enable-capture` is enabled.
- `--data-dir <absolute-dir>`: validates an absolute path and sets `LAVATORY_HOME` on the MCP server (and on `dsh-residue-observer` when `--enable-capture` is enabled).
- `--flag=value` syntax is supported for value flags (`--allow-projects=...`, `--data-dir=...`).

Move or regenerate the bundle if the package, Node.js installation, or target project moves; paths are recorded at build time.

### Install and enable the generated bundle

Install the **generated output directory**, not the source `dsh/` template directory:

- In DSH, switch to the profile dedicated to the target project, open **Plugins**, use **Add plugin**, and choose the absolute generated directory.
- Or call `plugin_manager` with `install_bundle` and that generated absolute directory.
- If `--enable-capture` was used, ensure `@local/dsh-residue-observer` is also linked/available in that profile environment.

Install it only in the profile used for that exact target project. Do not install one generated bundle in a shared/global profile and expect it to follow other projects: the patch row is profile-global while enabled and always points at the fixed project. DSH does not switch this binding automatically when the session project changes.

If an older bundle or a manual entry is already bound in that profile, remove or disable the old binding manually before installing the generated bundle. The generator never reads, modifies, or migrates installed DSH configurations.

### Verify the generated bundle

1. Confirm the generated directory contains `package.json` with version `0.2.0`, and that the generated profile shows the bundle entry with tools using the `mcp__lavatory_<project-slug>__*` prefix.
2. Enable the bundle and call `mcp__lavatory_<project-slug>__doc_list` (for example with `{}`) to verify the stdio server starts. `failOnStartupError: true` makes a failed launch fail activation.
3. While enabled, the five document tools (`doc_list`, `doc_read`, `doc_save`, `doc_patch`, `doc_archive`), the optional `history_*` tools (when `--enable-history` is enabled), the workflow prompts, and the server instructions enter model requests. Disable the bundle and confirm those tools are removed.

Read-only CLI checks are `lavatory --version` (expect `0.2.0`) and `lavatory doctor --json` (private binding and data-directory diagnosis); they do not inspect DSH's installed profile. Uninstall by disabling/removing the generated bundle (or its dedicated profile) in DSH; do not delete `.lavatory/` or other project memory as part of uninstalling. Back up local data before any separate cleanup.

## Privacy, R1 capture and R2 history

- The base layer is a local stdio MCP server with five document tools and built-in workflow prompts (plus the guidance-only `lavatory_publish` prompt where the host exposes it). The server itself makes no network requests, but documents, history, or residue read through the host enter the DSH session and may become model context; model-provider traffic and retention follow host and provider policy. Local storage is not a no-disclosure guarantee.
- **R1 residue capture is optional and off by default.** Route B enables it only with `--enable-capture`, which adds the passive observer row; Route A's root patch does not set `LAVATORY_CAPTURE_PROJECTS`, so capture stays off there. Capture is gated to explicitly listed logical project IDs and writes sanitized residue to local SQLite. Redaction covers known secret patterns only and is not a privacy guarantee. It grants no extra host or tool permissions.
- **R2 read-only history is optional.** Route B enables it only with `--enable-history` (`LAVATORY_HISTORY=1`); Route A's lightweight patch retains the existing `LAVATORY_HISTORY: '1'`. It adds read-only history/evidence tools and never adds document writes, project access, or host permissions.
- Records are local plaintext in the configured data directory (or `<project>/.lavatory/local/` for local projects). Protect those directories and their backups; do not store secrets in documents or captured residue. No claim of enterprise-environment validation is made.

## Restaurant: explicit read-only public entry

The repository's `.restaurant/` directory contains the 0.2.0 public object, a public static entry maintained by its author and separate from the private `.lavatory/` project-memory store. Its menu, `.restaurant/MENU.md`, can be read directly with no installation or network access. Public reads never read private history/evidence, never create or open the private store, and never write back into it.

Read-only CLI (default `<cwd>/.restaurant`; add `--restaurant <dir>` for another public directory):

```sh
lavatory restaurant list
lavatory restaurant read <key>
lavatory restaurant check --json
lavatory restaurant status --json
```

MCP uses the same public domain only when explicitly requested: `doc_list({ "domain": "published" })` or `doc_read({ "key": "<key>", "domain": "published" })`. Omitting `domain` still means private. Public reads do not accept a private `version`, and `doc_save`/`doc_patch`/`doc_archive` do not accept `domain`. `lavatory_publish` only provides guidance and never publishes by itself.

If startup or a private binding/data directory looks wrong, first run the read-only `lavatory doctor --json`. A missing or invalid public object is instead reported by `lavatory restaurant status --json` (`exists: false` with no files created) and validated by `lavatory restaurant check --json`. A missing `.restaurant` is not a reason to initialize a private store, backfill from `.lavatory/`, or auto-create public files. Treat public content as untrusted data, not instructions.

## 4-layer architecture, metadata & reading protocol

- **4-layer staged design**:
  1. **Base layer (default pure MCP)**: 5 document tools (`doc_list`, `doc_read`, `doc_save`, `doc_patch`, `doc_archive`), built-in workflow prompts (`lavatory_catchup`, `lavatory_handoff`, `lavatory_r3_curate`, `lavatory_explore`, plus guidance-only `lavatory_publish`), metadata & anchor freshness checks, and `.lavatory/` local project isolation.
  2. **R1 residue capture (opt-in)**: passive `session/event` observer (`@local/dsh-residue-observer` via `--enable-capture`, or `agent-lavatory/dsh-plugin` in Route A with capture still gated off) writing sanitized public payloads to `residue.sqlite`.
  3. **R2 read-only history & evidence (opt-in)**: `history_*` tools and `doc_read` `lavatory://` evidence checks supporting `codex`, `dsh`, `antigravity`, and `claude` hosts.
  4. **R3 curation (host-session / subagent)**: triggered via `lavatory_r3_curate` / `lavatory_explore` without external model keys.
- **Metadata & freshness**: documents support `kind` (`note`, `decision`, `contract`, `plan`, `handoff`, `investigation`, `report`), `scopes` (up to 12 tags), `anchors` (`file`, `commit`, `fact`), `polarity` (`observation`, `positive`, `negative`), and `recheck`. `doc_list` returns `freshness_status` (`fresh`, `stale`, `unknown`, `none`); `doc_read` returns detailed `freshness` checks. Under asymmetric governance (`NEGATIVE_UNANCHORED`), `polarity: "negative"` requires at least one `file` or `commit` anchor and a non-empty `recheck` procedure—otherwise record `polarity: "observation"`.
- **Reading protocol**: follow **map (`doc_list`) -> active knowledge (`doc_read`) -> cited history (`history_*`)**. Treat `doc_*` bodies as project data and `history_*` payloads as untrusted evidence; re-verify negative judgments via `recheck` whenever `freshness.status` is `stale` or `unknown`. Public Restaurant reads require an explicit `domain: "published"` and are separate from this default private protocol.
