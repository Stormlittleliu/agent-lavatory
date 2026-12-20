## Summary

Describe the change and its motivation. Link related issues.

## Test Evidence

- [ ] `npm test` — paste relevant result:
  ```text

  ```
- [ ] `node scripts/sync-host-assets.mjs --check` — result:
  ```text

  ```
- [ ] `node scripts/endurance-check.mjs` (required for storage, backup/restore, or
      capture changes) — result:
  ```text

  ```

## Backward Compatibility

- [ ] No breaking changes to existing CLI flags, MCP tools, storage schema, or
      backup format (or migration/notes provided).
- [ ] Existing `.lavatory/` data remains readable.
- [ ] `CHANGELOG.md` updated under `Unreleased`.
- [ ] Host assets regenerated from single sources (not hand-edited).

## Privacy and Security Checklist

- [ ] No telemetry or external uploads added; behavior stays local-only.
- [ ] Diagnostics remain allowlist-only (no document bodies, secrets, or local
      paths).
- [ ] `share` and `support-bundle` remain private-by-default, preview-first, and
      require explicit confirmation; redaction remains effective.
- [ ] Symlink and path-escape guards preserved for new filesystem operations.
- [ ] No real user data, credentials, tokens, or private paths in fixtures, tests,
      logs, or this PR.
