# Privacy

`agent-lavatory` is designed to be local-first and private by default.

## Zero Telemetry, Zero External Upload

- **No telemetry**: We do not collect analytics, usage metrics, crash reports, or
  device identifiers.
- **No external upload**: The tool does not upload your documents, session data,
  history, logs, or configuration to any server. There is no hosted account or
  cloud sync.

## Local Data

All project memory and logs stay on your machine under the project-local
`.lavatory/` directory, with authoritative data under `.lavatory/local/`, including:

- `.lavatory/local/docs.sqlite` — active documents and versions.
- `.lavatory/local/residue.sqlite` — optional, opt-in captured session residue.
- `.lavatory/local/` logs — local diagnostic logs.
- `.lavatory/HANDOFF.md` — a derived read-only snapshot generated locally.

`.lavatory/` is ignored by git via `.lavatory/.gitignore` (`*`), so clean clones do
not contain your local memory.

## Diagnostics and Support Bundle

- **Allowlist-only diagnostics**: Diagnostic records use a fixed allowlist of
  fields and never include document bodies, secrets, credentials, or local file
  paths.
- **Opt-in support bundle**: `lavatory support-bundle` is preview-first and
  requires explicit confirmation (`--apply` plus a matching preview SHA-256). The
  bundle is anonymous by default and excludes document content, secrets, and local
  paths. Because automated redaction is best-effort, review the preview before
  sharing it.
- **Explicit share**: `lavatory share` is read-only preview by default, exports
  only allowlisted fields with best-effort redaction, and writes a file only after
  explicit `--apply` and checksum confirmation.
- **GitHub issues**: If you paste diagnostics into an issue, only include redacted
  preview output. Never paste raw secrets, private documents, or unreviewed local
  databases.

## Your Control: Exit, Export, Backup, Delete

- **Exit**: Stop using the server by removing the MCP/plugin configuration from
  your host; nothing is uploaded on exit.
- **Export**: Use `lavatory export <absolute-new-dir>` (or `lavatory share` for a
  redacted, deliberately shared summary) to take your data with you.
- **Backup**: Use `lavatory backup <outDir>` to create a verified local backup.
- **Delete**: Remove the project's `.lavatory/` directory to delete local memory
  and logs. Deletion is local and permanent, so back up first if needed.
