# mcp-agent-lavatory DSH bundle

Template and generator for a **single-project** DSH profile bundle that connects the local `mcp-agent-lavatory` server over stdio through `launcher.mjs`.

> `dsh/cordis.patch.yml` in the source template is intentionally the empty array `[]`. It is a non-installable template marker, not a ready-to-use MCP row. Do not edit it by hand and do not install `dsh/` directly.

## Generate a bundle

Requirements: a checkout of this package with `npm ci` run once, and Node.js 24.

From the package root run:

```sh
node build-dsh.mjs '<absolute path to existing project directory>' '<absolute new output directory>'
```

- Both arguments must be absolute. The project directory must already exist; the output directory must not exist.
- The output directory must be outside this source package, so generation never overwrites the template or the source tree.
- The generator copies the `dsh/` template to the output directory and replaces `cordis.patch.yml` with a JSON-compatible YAML patch.
- The generated row keeps the original `insert` structure and uses the running Node.js executable (`process.execPath`), the absolute path to this package's `launcher.mjs`, and the target project directory as `cwd`.
- `LAVATORY_PROJECT` is fixed with `resolveProject({ cwd: '<project directory>', env: {} })`, so the bundle is bound to that one target project and is not derived from the DSH session project. No data directory is hardcoded; configure the server's data directory separately if needed.
- `serverName` is `lavatory_<project-slug>`, so generated tool names (`mcp__lavatory_<project-slug>__*`) carry an explicit project suffix.

Move or regenerate the bundle if the package, Node.js installation, or target project moves; paths are recorded at build time.

## Install in the target project's dedicated profile

Install the **generated output directory**, not the source `dsh/` template directory:

- In DSH, switch to the profile dedicated to the target project, open **Plugins**, use **Add plugin**, and choose the absolute generated directory.
- Or call `plugin_manager` with `install_bundle` and that generated absolute directory.

Install it only in the profile used for that exact target project. Do not install one generated bundle in a shared/global profile and expect it to follow other projects: the patch row is profile-global while enabled and always points at the fixed project. DSH does not switch this binding automatically when the session project changes.

If an older bundle or a manual entry is already bound in that profile, remove or disable the old binding manually before installing the generated bundle. The generator never reads, modifies, or migrates installed DSH configurations.

## Verify

1. Confirm the generated profile shows the bundle entry and that the tools use the generated `mcp__lavatory_<project-slug>__*` prefix.
2. Enable the bundle and call `mcp__lavatory_<project-slug>__doc_list` (for example with `{}`) to verify the stdio server starts. `failOnStartupError: true` makes a failed launch fail activation.
3. While enabled, the five document tools (`doc_list`, `doc_read`, `doc_save`, `doc_patch`, `doc_archive`), the shared MCP resource tools, and the server instructions enter model requests. Disable the bundle and confirm those tools are removed.

The server makes no network requests. Records are local plaintext in the data directory configured for the local server; protect that directory and its backups yourself.
