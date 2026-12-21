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
- `.lavatory/README.md` — a static self-description created only by `init` when missing; it never overwrites an existing file and read commands do not create or modify it.

`.lavatory/` is ignored by git via `.lavatory/.gitignore` (`*`), so clean clones do
not contain your local memory.

## Host and Model Boundary

“Local” describes where the tool stores data and that the tool itself does not
upload it. It does **not** mean the content never leaves the machine: when a host
reads a document (through MCP tools or a file) the text enters the host's and
model's context and may be processed by the host or the model service it calls,
according to their deployment and policies. Local plaintext storage is not a
guarantee of confidentiality from models or host logs. Protect local files and
review the host/model data boundaries before storing sensitive material.

## Public Restaurant Objects (`.restaurant/`)

- **Public by design**: `.restaurant/` is an author-maintained static object
  distributed with the repository/npm package or by explicit hand-off. Unlike
  `.lavatory/`, it is not private and is not git-ignored. Its manifest, documents,
  titles, summaries, and `source` fields are public; never put secrets, private
  project identifiers, machine-specific paths, or private memory there.
- **Explicit domains, no automatic conversion**: private is the default document
  domain. Public objects are read only with an explicit `domain: "published"` on
  MCP `doc_list`/`doc_read`, or with `lavatory restaurant list|read|check|status`.
  Public reads do not open or modify `.lavatory`, do not include private history,
  private evidence, or private project allowlists, and never create a private
  store. Private memory is never automatically copied into a public object, and
  public content is never automatically imported/backfilled into private memory.
  The `lavatory_publish` prompt is guidance only; MCP write tools cannot write
  public objects.
- **Preview, approval, and explicit apply**: `lavatory restaurant publish` is a
  read-only preview by default and displays the full candidate, diff, privacy
  findings, and a SHA-256 approval digest binding the canonical target path, the
  current target tree (or its absence), and the candidate tree. Writing requires
  a separate explicit `--apply --confirm-sha256` with the reviewed digest; any
  change to the candidate or target tree makes the digest stale
  (`PUBLIC_PREVIEW_MISMATCH`). The digest is a content-confirmation checksum, not
  a signature or an identity proof. Publishing runs no Git, network, upload, or
  automatic installation.
- **Heuristic privacy scan, not DLP**: before apply, a pattern-based preflight
  scans the candidate's manifest top-level fields, declared-document metadata,
  and document bodies (it does not read unreferenced files or evidence-file
  contents). Blocking patterns (private keys, tokens,
  credential assignments, private project IDs, concrete private/absolute paths,
  `file:` URIs, hidden Unicode) stop `--apply`, and findings do not echo the
  matched values. The scan is heuristic only: it may miss secrets that are split,
  encoded, paraphrased, or in custom formats, internal domains, or business
  data, and it may false-positive. Passing the scan is not proof of safety; a
  human must review the complete candidate preview before approving. The scan
  never replaces manual review or access controls.
- **Evidence freshness is not a truth verdict**: a matching SHA-256 for a
  declared evidence file only yields `fresh`/`current`; changed or missing
  evidence yields `stale`/`pending_review`; unreadable or unsafe paths yield
  `unknown`/`pending_review`; no evidence or a legacy draft is `unverified`.
  Results are read-only and are never written back. See
  [docs/restaurant.md](docs/restaurant.md) for the full rules.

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
- **Public objects**: Withdrawing or changing a `.restaurant/` object is an
  explicit author action (for example editing and re-publishing the repository);
  there is no automatic sync between public objects and private memory.
