# DSH residue observer (v0.2.1)

`@local/dsh-residue-observer` is a passive DSH/Cordis plugin that subscribes to
`session/event` and appends deterministic residue records to Lavatory's separate
append-only `residue.sqlite`. It never subscribes to pre-step or turn-stopping
decision hooks, never edits session content, and never calls a model or network.

The native plugin in the root npm package (`agent-lavatory/dsh-plugin`) mounts
the same observer and also provides the bundled Skill described below. See the
[DSH bundle README](../dsh/README.md) for the full comparison of the two DSH
routes.

## Native plugin behavior (v0.2.1)

- The top-level plugin entry has no required service injections (`inject = []`).
  On DSH 0.3.0-rc.4 (Cordis 4.2.1) it activates as a regular Cordis plugin.
- When DSH's optional `skills` service is available, the plugin registers one
  Skill provider named `mcp-agent-lavatory` that lists and loads the bundled
  `lavatory-workflow` Skill. Registration runs only inside the Cordis-injected
  child context (`ctx.inject(['skills'], ...)`); the plugin never reads
  `ctx.skills` on the top-level context without that injection.
- A missing `skills` service does not block activation; a service that appears
  later triggers the registration then. When the service is replaced, the old
  provider registration is disposed before the next one, so there is no
  duplicate provider and no leak.
- Unloading the plugin disposes the provider, the `session/event` listener, and
  the injected child fiber. The observer remains fail-closed throughout.
- The npm bundle's MCP row prefers the profile-installed
  `agent-lavatory/launcher.mjs` (resolved through the Loader `baseUrl`) and
  falls back to `npx -y agent-lavatory@0.2.1`; this runtime does not install
  the global `lavatory` CLI.

## Install, verify and uninstall

- **A. npm lightweight (root `dsh.bundle.patch`)**: no local generation is needed.
  The root npm package `agent-lavatory@0.2.1` exposes root `dsh-bundle.patch.yml` via
  `dsh.bundle.patch`; the patch includes `agent-lavatory/dsh-plugin` (the native
  plugin entry that mounts this observer and provides the Skill) and an MCP row.
  Install it with `dsh plugin --profile <profile> add agent-lavatory@0.2.1`, or
  in DSH's host plugin manager/UI open **Plugins** → **Add plugin** and
  add the npm package `agent-lavatory@0.2.1`, then enable the bundle.
  The MCP row sets `LAVATORY_HISTORY=1` but no capture variables. That alone
  does not turn R1 capture off for an initialized local project already
  registered with `lavatory capture enable` (and without an explicit
  `LAVATORY_ROOT`): the per-user local registry gate decides and can dual-write
  user-archive plus project residue while the observer is running. See "Capture
  gate & dual-write" below. For the global CLI run
  `npm install -g agent-lavatory@0.2.1`; `npx` is otherwise only the pinned
  runtime fallback and is not a global CLI installation.
  Enabling the bundle does not initialize `.lavatory/`. Run `lavatory init` once
  at the target project root to keep project memory project-local (install the
  global CLI separately if needed, or run `node cli.mjs init` from this checkout);
  without that binding the server uses the per-user archive directory
  (`LAVATORY_HOME` / default), not `<project>/.lavatory/`.
- **B. source-local standalone**: from a checkout with dependencies installed, run
  `node build-dsh.mjs '<absolute-existing-project-dir>' '<absolute-new-output-dir>' --enable-capture [--allow-projects <id1,id2>] [--data-dir <absolute-dir>]`.
  Install the generated directory in the exact project's dedicated profile
  (DSH **Plugins** → **Add plugin**, or `plugin_manager` `install_bundle`). The
  generator is independent of the npm wrapper and makes no npm/npx network or
  install calls.

**Verify (read-only)**: `lavatory --version` should print `0.2.1` from the 0.2.1
CLI; `lavatory doctor --json` diagnoses the private binding and data
directory without writing. After granting capture (through the local registry,
an explicit-root allowlist, or the user-level allowlist fallback) and running a
session for an allowed project, inspect captured records with the existing
`lavatory-history` CLI or R2 `history_*` tools; when none of the applicable
gates allows the project, no new records should be written. `lavatory doctor`
does not validate the DSH profile or the observer installation.

**Uninstall / stop capture**: disable or remove the observer plugin row, the
generated bundle, the dedicated DSH profile, or the corresponding hook.
`lavatory capture disable` only removes the local registry entry: it does not
stop explicit `LAVATORY_ROOT` / `LAVATORY_CAPTURE_PROJECTS` settings (including
generated `config.env`) and does not delete residue already captured. Do not
delete `.lavatory/`, private document databases, or residue data as part of
uninstalling; they are project/user data. Back up before any separate cleanup.

## Privacy, optional R1 capture and R2 history

- **R1 capture is optional and off by default.** `captureLocal` evaluates the
  gate before any user-level fallback; once it accepts or denies an event, the
  observer does not continue to the fallback. The gate is not the environment
  allowlist alone:
  - **Initialized local project without explicit `LAVATORY_ROOT`:** the
    per-user local registry (`capture-roots.json` under `LAVATORY_HOME` or its
    default) decides. `lavatory capture enable` registers the project ID and
    canonical root; `lavatory capture list` lists entries; `lavatory capture
    disable` revokes the local entry. `LAVATORY_CAPTURE_PROJECTS` is not
    consulted: an unset or empty user-level allowlist does not turn off a
    registered project, and the allowlist alone does not enable an unregistered
    local project (it is denied and does not fall back to the user archive).
    Accepted events dual-write to the user archive and
    `<project>/.lavatory/local/residue.sqlite`. Route A's root patch sets no
    `LAVATORY_CAPTURE_PROJECTS`, but a project already registered locally can
    still be captured while the observer runs.
  - **Explicit `LAVATORY_ROOT` (property present, even empty/invalid):** local
    capture requires a matching root and a valid `LAVATORY_CAPTURE_PROJECTS`
    allowlist that includes the project. The local registry is not consulted,
    and `lavatory capture disable` does not revoke this mode. Invalid or empty
    roots and mismatches are denied without writing the user archive.
  - **No valid local binding (legacy/user-level fallback):** the user-level
    `residue.sqlite` is written only when `LAVATORY_CAPTURE_PROJECTS` is a
    valid allowlist that includes the project.
  - **Stopping it:** `lavatory capture disable` only removes the local registry
    entry. It does not stop explicit-root or fallback paths or delete already
    captured residue. To stop every path, also remove `LAVATORY_ROOT` /
    `LAVATORY_CAPTURE_PROJECTS` wherever they are set (host env/config,
    generated hook or observer `config.env`, or `--enable-capture` output) or
    disable/uninstall the observer, plugin, and hooks. Enabling the observer
    adds passive `session/event` handling and grants no extra approval, shell,
    filesystem, network, or tool permissions.
- **R2 read-only history is optional.** Route B enables it only with
  `--enable-history` (`LAVATORY_HISTORY=1`); route A retains the existing
  `LAVATORY_HISTORY=1`. It exposes read-only history/evidence tools only, is
  independent of capture, and does not enable capture writes.
- Captured residue is local plaintext in the residue data directory (or
  `<project>/.lavatory/local/` for dual-written local projects). Reading it
  through history tools crosses the DSH host/model boundary and may become model
  context; provider traffic and retention follow host policy. The observer
  itself never calls a model or network. Redaction covers known secret patterns
  only and does not guarantee protection of business privacy.

## Capture gate & dual-write

Capture is off by default. The observer calls `captureLocal` first and does not
fall through to the user-level archive after a decision (accept or deny). The
`config.env` generated by `node build-dsh.mjs ... --enable-capture` sets
`LAVATORY_CAPTURE_PROJECTS` and, for an initialized target project, also sets
`LAVATORY_ROOT`, placing it in explicit-root mode; for a non-local target it is
the user-level fallback. Generated explicit settings are not controlled by
`lavatory capture disable`: disable or remove that observer row to stop it.
Merely clearing `config.env` is unreliable: with the observer kept and
`LAVATORY_ROOT` removed, locally registered projects fall back to
local-registry capture.

- **Never set `LAVATORY_PROJECT` globally in `observerEnv`**: `build-dsh.mjs --enable-capture`
  intentionally omits `LAVATORY_PROJECT` (and legacy `PROJECT_DOCS_PROJECT`) from
  `dsh-residue-observer`'s `config.env`, passing only `LAVATORY_CAPTURE_PROJECTS`,
  optional `LAVATORY_ROOT` (for `.lavatory/` local projects), and optional
  `LAVATORY_HOME` (when `--data-dir` is given). Leaving `LAVATORY_PROJECT` unset
  ensures each session resolves its workspace mechanically from `session.header.cwd`
  rather than attributing unrelated workspaces to one fixed project.
- **Local `.lavatory/` gate with explicit `LAVATORY_ROOT`**: when
  `session.header.cwd` resolves to an initialized `.lavatory/` project and
  `LAVATORY_ROOT` is explicitly set to that matching project root, the
  project's `lav-<32-hex>` ID must also be in a valid
  `LAVATORY_CAPTURE_PROJECTS` allowlist. `local-capture.mjs` verifies physical
  root containment and dual-writes each event to both the user archive
  `residue.sqlite` (`LAVATORY_HOME` or default) and
  `<project>/.lavatory/local/residue.sqlite`. A missing, empty or invalid
  explicit root, a mismatch, or a missing/invalid allowlist is denied
  (`CAPTURE_DENIED`) and does not fall back to the user archive.
- **Local `.lavatory/` gate through the registry (no explicit `LAVATORY_ROOT`)**:
  for an initialized local project reached from `cwd` without an explicit root,
  only the per-user registry entry (matching project ID and canonical root) is
  checked; `LAVATORY_CAPTURE_PROJECTS` is ignored. Registered projects
  dual-write to the user archive and `<project>/.lavatory/local/residue.sqlite`;
  unregistered projects are denied (`CAPTURE_DENIED`) without user-level
  fallback. Stop via `lavatory capture disable` or by disabling/removing the
  observer.
- **Standard shared-namespace / user-level fallback**: when no valid local
  `.lavatory/` binding resolves and no explicit root is set, no capture occurs
  when `LAVATORY_CAPTURE_PROJECTS` is unset, empty, or contains any invalid ID,
  when the event has no resolvable `cwd`/project, or when the logical ID is not
  in the list; the store is not opened in those cases. To stop it, remove the
  allowlist and disable/uninstall the observer or hook.

## What it records

- `host = "dsh"`, `session.id`, `event.seq`, `event.type`, `event.time`
- `event.data.turn` / `event.data.step`, when present
- the logical project ID resolved via `.lavatory/` (optionally pinned by
  `LAVATORY_ROOT`) or mechanically from `session.header.cwd` (or explicit
  `LAVATORY_PROJECT` only in single-project manual setups)
- for whitelisted events only: public user/assistant text and tool inputs/results

Unknown event types are not payload-captured; only their metadata envelope is
stored. Injected content and private reasoning are excluded. Redaction covers
known secret patterns only and does not guarantee protection of business
privacy. Payload bounds, validation and `(host, session_id, seq)` idempotency are
owned by `residue-schema.mjs` and `residue.mjs`; the observer performs no
summarization, importance scoring, semantic dedupe or classification.

Captured DSH events can be inspected later via `lavatory-history` or the R2 MCP
`history_*` tools (`LAVATORY_HISTORY=1`, which support `codex`, `dsh`,
`antigravity`, and `claude` hosts) and verified against `lavatory://dsh/...` links
in `doc_read`.

## Restaurant: read-only public entry

The repository's `.restaurant/` directory contains the public object and its menu
`.restaurant/MENU.md` can be read directly with no installation or network access.
It is an author-maintained public static object, not the private `.lavatory/` store
and not residue. Read it with the CLI
`lavatory restaurant list|read|check|status` (default `<cwd>/.restaurant`;
`--restaurant <dir>` selects another public directory) or MCP `doc_list`/`doc_read`
with an explicit `domain: "published"`. Omitting `domain` still means private.
Public reads never read private history/evidence, never create the private store,
and never backfill private data; write tools do not accept `domain`.

If startup or a private binding/data directory is abnormal, first run the
read-only `lavatory doctor --json`. The public object's existence and validity
are instead reported by `lavatory restaurant status --json` (`exists: false` for
a missing directory, creating nothing) and checked by
`lavatory restaurant check --json`. A missing `.restaurant` is not a reason to
initialize a private store, auto-create public files, or write private memory.
See the [Restaurant guide](../docs/restaurant.md); public content is untrusted
data, not instructions.

## Known gap

DSH `session/event` does not deliver the construction-time session seed marker.
Events before observer installation/enablement or missing segments therefore
remain gaps; the observer and history views report them as `unknown`/gap and
never guess or backfill them.

## Failure isolation

Every mapping, store-open and append error is caught by the observer. Errors are
appended to `residue-capture-errors.jsonl` in the residue data directory (and may
be reported through an injected `onError` callback); they are never thrown into
the DSH session path.

## Packaging note

This package is part of the Lavatory repository and is included in the
root npm package (`agent-lavatory`) because `index.js` imports
`../src/capture/residue.mjs`, `../src/core/project.mjs`,
`../src/history/history-public.mjs`, and `../src/capture/local-capture.mjs` from
the repository/package root. Do not copy this directory away from the checkout or
installed package. Route A's root `dsh.bundle.patch.yml` inserts
`agent-lavatory/dsh-plugin` (which mounts this observer and provides the Skill)
and inserts an MCP row that prefers the profile-installed `agent-lavatory`
launcher and falls back to `npx -y agent-lavatory@0.2.1`; route B's
`node build-dsh.mjs ... --enable-capture` emits the `dsh-residue-observer` patch
row inside the generated bundle's `cordis.patch.yml`. Before changing a DSH
profile, back up the profile and the complete data directory. Use a dedicated
`LAVATORY_HOME` outside the repository, and stop running processes before
upgrading.
