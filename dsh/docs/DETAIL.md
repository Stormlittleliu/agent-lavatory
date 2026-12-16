![An agent exchanges document operations with the local project document database](preview.svg)

## Generated single-project profile bundle

The source `dsh/` template is not a runnable installation; its `dsh/cordis.patch.yml` is intentionally the empty array `[]`. Generate a concrete bundle from the package root:

```sh
node build-dsh.mjs '<absolute-existing-project-dir>' '<absolute-new-output-dir>'
```

The generator requires an absolute, existing project directory and an absolute, new output directory outside the source package. It copies the `dsh/` template and writes a JSON-compatible YAML patch that keeps the original `insert` row structure. The generated row uses `process.execPath` as `command`, the absolute `launcher.mjs` path in `args`, the target project directory as `cwd`, and fixes `LAVATORY_PROJECT` with `resolveProject({ cwd, env: {} })`. No data directory is hardcoded, and `serverName` includes an explicit project suffix so tool names cannot be mistaken for a bundle that switches projects automatically.

Install the generated output directory only in the DSH profile dedicated to that target project. Any older binding in that profile must be removed or disabled manually; the generator never modifies installed configuration. DSH does not switch this binding when the session project changes.

The server makes no network requests. Records are local plaintext in the server's configured data directory; protect that directory and its backups yourself.
