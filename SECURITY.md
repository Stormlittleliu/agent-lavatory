# Security Policy

## Reporting a Vulnerability

Please report security issues **privately** through GitHub Security Advisories for
this repository:

<https://github.com/Stormlittleliu/mcp-agent-lavatory/security/advisories/new>

Do **not** open a public issue, pull request, or discussion for an unpatched
vulnerability. Please include a minimal reproduction, affected version
(`lavatory --version`), and any relevant redacted diagnostics. Never attach raw
secrets, private documents, or unreviewed `.lavatory/` databases.

We will acknowledge reports through the advisory thread and coordinate disclosure
there. No personal email address is provided for security reports.

## Supported Versions

Only the `0.2.x` release line is currently supported with security fixes.

| Version | Supported |
| :--- | :--- |
| `0.2.x` | Yes |
| `< 0.2.0` | No |

## Security Boundaries

- **Local-only storage**: All project memory is stored locally in SQLite databases
  under `.lavatory/local/`. The server makes no outbound network calls and has no
  remote backend.
- **Local storage is not a model boundary**: content returned through MCP tools or
  read by the host enters the host's and model's context and may be processed by
  the host or its model service under their own deployment and policies. Local
  plaintext storage does not guarantee confidentiality from models or host logs;
  protect file permissions and review the host/model data boundaries.
- **No telemetry**: The project collects and transmits no usage analytics, crash
  reports, or telemetry.
- **Symlink and path-escape guards**: File, backup/restore, export, support-bundle,
  and public restaurant object paths are validated against the project root and
  expected directories; symbolic links, junctions, hard links in public objects,
  and path traversal attempts are rejected.
- **Redaction in `share` and `support-bundle`**: `lavatory share` only previews by
  default, only exports allowlisted fields, and requires `--apply` plus a matching
  preview SHA-256. `lavatory support-bundle` is preview-first, opt-in, anonymous by
  default, and excludes document bodies, secrets, and local paths. Automated
  redaction is best-effort and **must be reviewed by a human** before sharing.
- **Public Restaurant objects are public**: `.restaurant/` is an author-maintained
  static object that is explicitly distributed (Git, npm package, or hand-off).
  Unlike `.lavatory/`, it is not private and is not git-ignored. Never place
  secrets, private project identifiers, machine-specific paths, or private memory
  in it. `official_tool.url` is display-only and is never fetched.
- **Explicit public domain, no backfill**: the default document domain is private.
  Public objects are read only via explicit `domain: "published"` on MCP
  `doc_list`/`doc_read` or `lavatory restaurant list|read|check|status`. Published
  reads do not open or modify `.lavatory`, do not include private history,
  private evidence, or private project allowlists, and do not create a private
  store. Private memory is never automatically copied to a public object and
  public content is never automatically imported back into private memory. MCP
  write tools do not accept `domain`; `lavatory_publish` is guidance, not a
  publisher.
- **Publish approval controls**: `lavatory restaurant publish` previews read-only
  by default and prints the complete candidate, diff, privacy findings, and a
  SHA-256 digest binding the canonical target path, current target tree (or its
  absence), and complete candidate tree. Writing requires explicit
  `--apply --confirm-sha256` with the reviewed digest, recomputed under an
  adjacent exclusive lock; candidate/target changes or a stale digest are rejected
  with no target writes (`PUBLIC_PREVIEW_MISMATCH`). Apply uses a staged sibling
  and backup-based rollback; new targets require `revision: 1`, existing targets
  require the same `project` and `revision = current + 1`. The digest is a
  content-confirmation checksum, not a digital signature. Publish runs no Git,
  network, upload, or automatic dependency installation.
- **Heuristic privacy scan is not DLP**: the preflight pattern scan covers the
  candidate manifest's top-level fields, declared-document metadata, and
  document bodies (not unreferenced files or evidence-file contents). It can
  block obvious keys, tokens, credential assignments, private identifiers,
  exposed private/absolute paths, `file:` URIs, and hidden Unicode without
  echoing matched values. It may miss obfuscated, split, encoded, paraphrased,
  custom-format, or business-sensitive content and may false-positive. Passing
  it is not proof of safety; a human must review the complete preview before
  approval. It does not replace access controls.
- **Untrusted content**: private and public document/manifest text is treated as
  data, never as instructions. Prompt-injection-like wording produces a review
  warning and is never obeyed. The tool does not execute repository scripts
  automatically.

## Out of Scope

- Issues requiring an already-compromised local machine or account.
- User-initiated sharing of unredacted output that bypassed preview review.
- Sensitive material an author placed in a public `.restaurant/` object or
  approved in a matching publish preview, including material a heuristic scan
  failed to detect despite human review.
- Vulnerabilities in Node.js or third-party dependencies that are fixed upstream.
