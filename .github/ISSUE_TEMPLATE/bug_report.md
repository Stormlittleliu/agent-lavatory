---
name: Bug report
about: Report a reproducible problem with agent-lavatory
title: "[Bug] "
labels: bug
---

## Summary

Describe the problem clearly and concisely.

## Environment

- **`lavatory --version`**:
- **Node.js version** (`node --version`, runtime requires `>= 24.15.0`):
- **OS and architecture**:
- **Host/client** (e.g. Antigravity, Claude Code, Codex, DSH):

## Sanitized Diagnostics (`lavatory doctor --json` only)

Follow these safety steps before pasting diagnostics:

1. Run `lavatory doctor --json` locally (read-only).
2. Inspect every field and **manually redact** any local paths, usernames, hostnames, project names, secrets, tokens, or credentials.
3. Paste **sanitized `lavatory doctor --json` output only**. Never upload or paste `.lavatory/`, `.lavatory/.internal/`, SQLite databases, raw cards/document bodies, or private project data. Automated redaction is best-effort and does not replace human review.

- [ ] I ran `lavatory doctor --json` and manually reviewed/redacted the output before posting.
- [ ] No raw `.lavatory/` files, `.lavatory/.internal/`, SQLite databases, document bodies, secrets, tokens, or private local paths are included.

```json

```

## Steps to Reproduce

1.
2.
3.

## Expected Behavior

What did you expect to happen?

## Actual Behavior

What happened instead? Include any error codes or messages (sanitized of private paths, secrets, and document contents).

## Additional Context

Anything else that helps reproduce or diagnose the issue.
