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

Only the `0.1.x` release line is currently supported with security fixes.

| Version | Supported |
| :--- | :--- |
| `0.1.x` | Yes |
| `< 0.1.0` | No |

## Security Boundaries

- **Local-only storage**: All project memory is stored locally in SQLite databases
  under `.lavatory/local/`. The server makes no outbound network calls and has no
  remote backend.
- **No telemetry**: The project collects and transmits no usage analytics, crash
  reports, or telemetry.
- **Symlink and path-escape guards**: File, backup/restore, export, and support-bundle
  paths are validated against the project root and expected directories; symbolic
  links and path traversal attempts are rejected.
- **Redaction in `share` and `support-bundle`**: `lavatory share` only previews by
  default, only exports allowlisted fields, and requires `--apply` plus a matching
  preview SHA-256. `lavatory support-bundle` is preview-first, opt-in, anonymous by
  default, and excludes document bodies, secrets, and local paths. Automated
  redaction is best-effort and **must be reviewed by a human** before sharing.
- **Untrusted content**: Document and history text is treated as data, never as
  instructions. The tool does not execute repository scripts automatically.

## Out of Scope

- Issues requiring an already-compromised local machine or account.
- User-initiated sharing of unredacted output that bypassed preview review.
- Vulnerabilities in Node.js or third-party dependencies that are fixed upstream.
