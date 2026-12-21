# mcp-agent-lavatory DSH bundle (v0.2.1)

Lavatory reaches DSH by two distinct routes. Choose one; their installation and update properties differ.

| Route | What is installed | Local generation? |
| --- | --- | --- |
| **A. npm bundle** | the root npm package `agent-lavatory`; its root `package.json` exposes `dsh-bundle.patch.yml` through `dsh.bundle.patch` | No |
| **B. source-local standalone bundle** | output of `node build-dsh.mjs ...`: one fixed project, pinned to the local absolute `launcher.mjs` | Yes |

## What DSH gets from the npm bundle

The root package inserts two rows: the native plugin `mcp-agent-lavatory` (`name: agent-lavatory/dsh-plugin`) and an MCP client row `mcp-agent-lavatory-mcp` (`@deepseek-ai/dsh-mcp-client`, `serverName: mcp-agent-lavatory`).

### Native plugin: bundled Skill and passive observer

- **Bundled Skill provider `mcp-agent-lavatory`.** On DSH 0.3.0-rc.4 (Cordis 4.2.1) the plugin contributes the bundled `lavatory-workflow` Skill to DSH's skill registry when the optional `skills` service is available. DSH can list the provider's candidates and get the full Skill definition; in the DSH skill catalog the entry is named `lavatory-workflow` and its provider is `mcp-agent-lavatory` (load it with DSH's `skill` tool). Registration happens only inside a Cordis-injected child context (`ctx.inject(['skills'], ...)`). The plugin never reads `ctx.skills` without declaring that injection, so activation no longer fails with `cannot get property "skills" without inject`.
- **Optional and late services are handled.** The plugin's top-level entry has no required service injections (`inject = []`). If the `skills` service is absent, the plugin still activates; if it appears later, registration runs then. If the service is replaced, the previous provider registration is disposed before the new one is made, so the provider is never registered twice. Without any `skills` service the native plugin still loads and the observer remains active.
- **Passive fail-closed residue observer.** It only listens to `session/event` and never participates in pre-step or turn-stopping decisions. Capture is off by default and `captureLocal` decides first; once it accepts or denies an event, the observer does not fall through to the user-level archive. An initialized local project without explicit `LAVATORY_ROOT` is gated by the per-user local registry (`lavatory capture enable` / `list` / `disable`), not by `LAVATORY_CAPTURE_PROJECTS`; explicit `LAVATORY_ROOT` (present, even empty) also requires a valid matching `LAVATORY_CAPTURE_PROJECTS` allowlist (a denial writes nothing); only with no valid local binding does the user-level fallback use `LAVATORY_CAPTURE_PROJECTS`. The root bundle patch sets no capture variables, but that alone does not turn off a project already registered locally. Unloading the plugin disposes the event listener, the Skill provider, and the injected child fiber. See [Privacy, R1 capture and R2 history](#privacy-r1-capture-and-r2-history).

### MCP client row

- The MCP row launches the Lavatory stdio server. It first resolves the profile-installed copy (`agent-lavatory/launcher.mjs`) from the DSH Loader row context (`baseUrl` is the profile directory, using the same `createRequire(baseUrl).resolve(...)` pattern as DSH's own bundles). When that copy exists, it runs `process.execPath` with `ELECTRON_RUN_AS_NODE: '1'`, so a local or tarball install does not need a registry download at cold start.
- If the profile copy cannot be resolved, the row falls back to the pinned npm runtime `npx -y agent-lavatory@0.2.1`. Either way, `npx` here is only the package-launched runtime for the MCP server, not a global `lavatory` CLI installation. To get the global CLI, run `npm install -g agent-lavatory@0.2.1`.
- The row keeps `serverName: mcp-agent-lavatory`, `transport: stdio`, `env.LAVATORY_HISTORY: '1'`, `failOnStartupError: false`, and `toolCallTimeoutMs: 60000`. It adds no capture, project-allowlist, or permission configuration.

### Automatic after enabling, and what stays explicit

- **Automatic once the bundle is enabled in the chosen profile:** the native plugin activates with no required service injections; the bundled Skill provider registers when DSH's `skills` service is available; the passive `session/event` observer is attached (and stays fail-closed); the MCP row resolves the profile-installed package and starts the stdio server; `LAVATORY_HISTORY: '1'` exposes the read-only history tools. No separate configuration is needed for these.
- **Project-local memory is explicit:** enabling the bundle does not create or populate a project store. At the target project root run `lavatory init` once (install the global CLI separately if needed, or run `node cli.mjs init` from this checkout). Without an initialized `.lavatory/` binding, the MCP server uses the per-user archive directory (`LAVATORY_HOME` / default), not `<project>/.lavatory/`. The plugin does not auto-create notes, auto-capture sessions by itself (R1 capture still requires the explicit authorization below; the root patch sets no capture allowlist), or force tool calls.
- **Explicit choices and configuration:** installing and enabling the bundle in the chosen profile (and installing the global `lavatory` CLI separately, if wanted); authorizing R1 capture: register an initialized local project without explicit `LAVATORY_ROOT` using `lavatory capture enable` (local-registry gate), or provide an explicit `LAVATORY_ROOT` plus a matching `LAVATORY_CAPTURE_PROJECTS` allowlist, or use that allowlist for the user-level fallback when no local binding resolves; the root npm patch sets neither capture variable. Also any project allowlist or permission configuration, and the public Restaurant domain by passing `domain: "published"` explicitly. Enabling the bundle does not create a private document store, a residue store, public files, or a publish action.

## Route A: npm bundle (`dsh.bundle.patch`)

Requirements: DSH 0.3.0-rc.4 for the native plugin behavior described above, and Node.js 24 for the CLI and MCP server.

1. **Install and enable through the DSH CLI** (DSH 0.3.0-rc.4 forwards everything after the `add` to pnpm in the profile directory):

   ```sh
   dsh plugin --profile <profile> add agent-lavatory@0.2.1
   dsh <profile>
   ```

   Keep `--profile <profile>` before the pnpm command; `dsh plugin --help` prints the exact usage. Installing the bundle adds it as a profile dependency and bundle layer; it also installs the package the MCP row prefers to resolve.
2. **Or install through the DSH host plugin manager/UI**: open **Plugins**, use **Add plugin**, add the npm package `agent-lavatory@0.2.1` (or use the plugin installation method provided by your DSH version), then enable the bundle and its rows through DSH's normal flow.
3. **Check the startup output.** In DSH 0.3.0-rc.4 the native entry should activate without `dsh: warning: 1 entry did not activate` or `cannot get property "skills" without inject`.

### Verify

- **Skill**: in DSH's skill catalog, `lavatory-workflow` is listed with provider `mcp-agent-lavatory`, and DSH's `skill` tool can load its instructions. The provider name to look for is `mcp-agent-lavatory`.
- **Tools**: after the MCP row connects, call the read-only `doc_list` tool with `{}`. Its fully qualified DSH name is `mcp__mcp-agent-lavatory__doc_list`. The five `doc_*` tools and, because of `LAVATORY_HISTORY: '1'`, the read-only `history_*` tools should be available. DSH's MCP client exposes the server's tools and instructions; MCP prompt templates are not surfaced by that client. R1 capture is off by default and follows the gates below.
- **CLI**: with the 0.2.1 CLI installed, `lavatory --version` prints `0.2.1`; `lavatory doctor --json` is a read-only diagnosis of the private binding and data directory (it does not validate the DSH profile or public objects).
- **Uninstall**: run `dsh plugin --profile <profile> remove agent-lavatory`, or disable and remove the Lavatory plugin and MCP entry through DSH's plugin manager/UI, or remove the dedicated profile. Unloading the native row disposes its Skill provider, `session/event` listener, and injected child. Removing the integration does not require deleting project memory: keep `.lavatory/`, the private document database, and any residue data directory. Back up first if you intend to remove local data separately.

## Route B: source-local standalone bundle (`node build-dsh.mjs`)

The local generator is independent of the npm wrapper: it does not read `dsh-bundle.patch.yml`, does not invoke npm/npx, and makes no network or install calls. Use it for offline development or a fixed single-project bundle.

> `dsh/cordis.patch.yml` in the source template is intentionally the empty array `[]`. It is a non-installable template marker, not a ready-to-use MCP row. Do not edit it by hand and do not install `dsh/` directly.

Requirements: a checkout of this package with `npm ci` run once, and Node.js 24. From the package root run:

```sh
node build-dsh.mjs '<absolute-existing-project-dir>' '<absolute-new-output-dir>' [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <absolute-dir>]
```

If the `lavatory` CLI from this package/checkout is available, the existing shorthand `lavatory init dsh <absolute-existing-project-dir> <absolute-new-output-dir> [same flags]` forwards to this same local generator (still Route B).

- Both positional arguments must be absolute. The project directory must already exist; the output directory must not exist and must be outside this source package.
- The generator copies the `dsh/` template to the output directory and replaces `cordis.patch.yml` with a JSON-compatible YAML patch. The generated `package.json` reports version `0.2.1`.
- By default (2-argument invocation), only the MCP server row (`mcp-agent-lavatory`) is inserted: `command` uses `process.execPath`, `args` uses the absolute `launcher.mjs` path, and `cwd` is the target project directory. R1 capture and R2 history are both disabled.
- If the target project has an initialized `.lavatory/` directory, the generator binds `LAVATORY_ROOT` and its `lav-<32-hex>` `LAVATORY_PROJECT`; otherwise it fixes `LAVATORY_PROJECT` with `resolveProject({ cwd: '<project directory>', env: {} })` (shared `codex-<32-hex>` namespace).
- `serverName` is `lavatory_<project-slug>`, so generated tool names (`mcp__lavatory_<project-slug>__*`) carry an explicit project suffix.

### Optional generator flags

- `--enable-history`: sets `LAVATORY_HISTORY=1` on the MCP server, enabling the four read-only `history_*` tools (`history_list`, `history_timeline`, `history_action`, `history_search`) and `doc_read` `lavatory://` live evidence verification across supported hosts (`codex`, `dsh`, `antigravity`, `claude`).
- `--enable-capture`: adds a second `insert` entry (`id: "dsh-residue-observer"`, `name: "@local/dsh-residue-observer"`) with `config.env` containing `LAVATORY_CAPTURE_PROJECTS` (deduplicated target project ID plus `--allow-projects`), `LAVATORY_ROOT` (only when `.lavatory/` is initialized), `LAVATORY_HOME` (only when `--data-dir` is passed), and never `LAVATORY_PROJECT`. For an initialized target this is explicit-root mode (`LAVATORY_ROOT` is included), so the local registry is not consulted and `lavatory capture disable` alone does not stop it: disable or remove that observer row. Merely clearing the generated `config.env` is unreliable: with the observer kept and `LAVATORY_ROOT` removed, locally registered projects fall back to local-registry capture. Without `LAVATORY_ROOT` (non-local target) it uses the user-level allowlist fallback. When local capture is accepted, residue dual-writes to the user archive and `<project>/.lavatory/local/residue.sqlite`.
- `--allow-projects <id1,id2>`: validates and deduplicates comma-separated project IDs (`^[a-z0-9][a-z0-9._-]{0,79}$`), sets `LAVATORY_ALLOW_PROJECTS` on the MCP server, and appends them to `LAVATORY_CAPTURE_PROJECTS` when `--enable-capture` is enabled.
- `--data-dir <absolute-dir>`: validates an absolute path and sets `LAVATORY_HOME` on the MCP server (and on `dsh-residue-observer` when `--enable-capture` is enabled).
- `--flag=value` syntax is supported for value flags (`--allow-projects=...`, `--data-dir=...`).

Move or regenerate the bundle if the package, Node.js installation, or target project moves; paths are recorded at build time.

### Install and enable the generated bundle

Install the **generated output directory**, not the source `dsh/` template directory:

- In DSH, switch to the profile dedicated to the target project, open **Plugins**, use **Add plugin**, and choose the absolute generated directory; or run `dsh plugin --profile <profile> add <absolute-generated-directory>`.
- Or call `plugin_manager` with `install_bundle` and that generated absolute directory.
- If `--enable-capture` was used, ensure `@local/dsh-residue-observer` is also linked/available in that profile environment.

Install it only in the profile used for that exact target project. Do not install one generated bundle in a shared/global profile and expect it to follow other projects: the patch row is profile-global while enabled and always points at the fixed project. DSH does not switch this binding automatically when the session project changes.

If an older bundle or a manual entry is already bound in that profile, remove or disable the old binding manually before installing the generated bundle. The generator never reads, modifies, or migrates installed DSH configurations.

### Verify the generated bundle

1. Confirm the generated directory contains `package.json` with version `0.2.1`, and that the generated profile shows the bundle entry with tools using the `mcp__lavatory_<project-slug>__*` prefix.
2. Enable the bundle and call `mcp__lavatory_<project-slug>__doc_list` (for example with `{}`) to verify the stdio server starts. `failOnStartupError: true` makes a failed launch fail activation.
3. While enabled, the five document tools (`doc_list`, `doc_read`, `doc_save`, `doc_patch`, `doc_archive`), the optional `history_*` tools (when `--enable-history` is enabled), and the server instructions enter model requests. Disable the bundle and confirm those tools are removed.

Read-only CLI checks are `lavatory --version` (expect `0.2.1`) and `lavatory doctor --json` (private binding and data-directory diagnosis); they do not inspect DSH's installed profile. Uninstall by disabling/removing the generated bundle (or its dedicated profile) in DSH; do not delete `.lavatory/` or other project memory as part of uninstalling. Back up local data before any separate cleanup.

## Privacy, R1 capture and R2 history

- The base layer is a local stdio MCP server with five document tools and built-in workflow prompts (plus the guidance-only `lavatory_publish` prompt where the host exposes it). DSH's MCP client exposes tools and server instructions; it does not surface MCP prompt templates. The server itself makes no network requests, but documents, history, or residue read through the host enter the DSH session and may become model context; model-provider traffic and retention follow host and provider policy. Local storage is not a no-disclosure guarantee.
- The bundled Skill contributes local instruction text only. It adds no host or tool permissions; loading it through DSH's `skill` tool puts its instructions into the session, where host/model policy applies as for any other Skill.
- **R1 residue capture is optional and off by default; the gate is not the environment allowlist alone.** Route B adds the passive observer row only with `--enable-capture`; Route A's native plugin mounts the observer, but the root patch sets no capture variables. `captureLocal` evaluates three gates, and once it accepts or denies an event the hook/observer does not fall back to the user archive: (a) an initialized local project without explicit `LAVATORY_ROOT` is decided by the per-user local registry (`lavatory capture enable` / `list` / `disable`); `LAVATORY_CAPTURE_PROJECTS` is not consulted, an unset or empty allowlist does not turn off a registered project, and accepted events dual-write to the user archive and `<project>/.lavatory/local/residue.sqlite`—so a Route A project registered locally can still be captured; (b) explicit `LAVATORY_ROOT` (present, even empty/invalid) requires a matching root and a valid `LAVATORY_CAPTURE_PROJECTS` allowlist containing the project; the registry is not consulted and any failure is denied without writing the user archive; (c) with no valid local binding, the user-level fallback writes only when `LAVATORY_CAPTURE_PROJECTS` is a valid allowlist containing the project. `lavatory capture disable` only removes the local registry entry; to stop every path also remove `LAVATORY_ROOT` / `LAVATORY_CAPTURE_PROJECTS` wherever they are set (host env/config, generated hook/observer `config.env`) or disable/uninstall the observer, plugin, or hook. Already captured residue is not deleted. Redaction covers known secret patterns only and is not a privacy guarantee. It grants no extra host or tool permissions.
- **R2 read-only history is optional.** Route B enables it only with `--enable-history` (`LAVATORY_HISTORY=1`); Route A's lightweight patch retains the existing `LAVATORY_HISTORY: '1'`. It adds read-only history/evidence tools and never adds document writes, project access, or host permissions; it is independent of R1 capture and does not enable capture writes.
- Records are local plaintext in the configured data directory (or `<project>/.lavatory/local/` for local projects). Protect those directories and their backups; do not store secrets in documents or captured residue. No claim of enterprise-environment validation is made.

## Restaurant: explicit read-only public entry

The repository's `.restaurant/` directory contains the public object, a public static entry maintained by its author and separate from the private `.lavatory/` project-memory store. Its menu, `.restaurant/MENU.md`, can be read directly with no installation or network access. Public reads never read private history/evidence, never create or open the private store, and never write back into it.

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
2. **R1 residue capture (opt-in)**: passive `session/event` observer (`@local/dsh-residue-observer` via `--enable-capture`, or `agent-lavatory/dsh-plugin` in Route A; capture is off by default and follows the local-registry / explicit-root / fallback gates above) writing sanitized public payloads to `residue.sqlite`.
  3. **R2 read-only history & evidence (opt-in)**: `history_*` tools and `doc_read` `lavatory://` evidence checks supporting `codex`, `dsh`, `antigravity`, and `claude` hosts.
  4. **R3 curation (host-session / subagent)**: triggered via `lavatory_r3_curate` / `lavatory_explore` without external model keys.
- **Metadata & freshness**: documents support `kind` (`note`, `decision`, `contract`, `plan`, `handoff`, `investigation`, `report`), `scopes` (up to 12 tags), `anchors` (`file`, `commit`, `fact`), `polarity` (`observation`, `positive`, `negative`), and `recheck`. `doc_list` returns `freshness_status` (`fresh`, `stale`, `unknown`, `none`); `doc_read` returns detailed `freshness` checks. Under asymmetric governance (`NEGATIVE_UNANCHORED`), `polarity: "negative"` requires at least one `file` or `commit` anchor and a non-empty `recheck` procedure—otherwise record `polarity: "observation"`.
- **Reading protocol**: follow **map (`doc_list`) -> active knowledge (`doc_read`) -> cited history (`history_*`)**. Treat `doc_*` bodies as project data and `history_*` payloads as untrusted evidence; re-verify negative judgments via `recheck` whenever `freshness.status` is `stale` or `unknown`. Public Restaurant reads require an explicit `domain: "published"` and are separate from this default private protocol.
