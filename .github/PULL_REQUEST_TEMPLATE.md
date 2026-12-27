## Summary

Describe the change and its motivation. Link related issues.

## Test Evidence

- Tested Node.js version(s) (runtime minimum `>= 24.15.0`; CI covers exact
  minimum `24.15.0`, `24` series, and `current` with Git):
- [ ] `npm ci` and `node scripts/sync-host-assets.mjs --check` — result:
  ```text

  ```
- [ ] `npm test` — paste relevant result:
  ```text

  ```
- [ ] `node scripts/demo-handoff.mjs` (Node.js `>= 24.15.0`) — result:
  ```text

  ```
- [ ] `npm pack --dry-run` — result:
  ```text

  ```
- [ ] For packaging, entrypoint, MCP, DSH, or installation changes: packed tarball
      installed into a clean temp prefix and `node scripts/verify-installed.mjs <temp-prefix>`
      passed — result:
  ```text

  ```

## Backward Compatibility

- [ ] No breaking changes to existing CLI commands/flags, MCP tools, storage
      schema, `.lavatory/` layout, or `.restaurant/` static output (or
      migration/notes provided).
- [ ] Existing `.lavatory/` data remains readable.
- [ ] `CHANGELOG.md` updated under `Unreleased`; command/field/error changes also
      reflected in `docs/reference.md`.
- [ ] Host assets regenerated from single sources (not hand-edited).

## Privacy and Security Checklist

- [ ] No telemetry, external uploads, or extra model calls added; behavior stays
      local-only by default.
- [ ] `lavatory doctor --json` and diagnostics stay read-only and redacted (no
      project data, document bodies, secrets, or absolute local paths); feedback
      guidance still requires manual redaction and never asks for raw
      `.lavatory/` or SQLite uploads.
- [ ] `export` still rejects writes inside `.lavatory/`, `promote` stays
      dry-run by default with privacy/decoupling lint before `--apply`, and
      `.restaurant/` remains pure-static Markdown with no scripts.
- [ ] Symlink and path-escape guards preserved for new filesystem operations.
- [ ] No real user data, credentials, tokens, or private paths in fixtures, tests,
      logs, or this PR; tests use temporary directories only and do not write
      real project `.lavatory/` memory.
