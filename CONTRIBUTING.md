# Contributing

Thanks for contributing to `agent-lavatory`.

## Requirements

- **Node.js `>= 24`** (the project relies on the built-in `node:sqlite` module).
- No native build toolchain or external API keys are required.

## Local Checks

Before opening a pull request, run:

```bash
npm test
node scripts/sync-host-assets.mjs --check
node scripts/endurance-check.mjs
```

- `npm test` runs the full `node --test` suite.
- `node scripts/sync-host-assets.mjs --check` verifies that generated host assets
  match their single sources.
- `node scripts/endurance-check.mjs` exercises repeated init/open cycles, read/write
  volume, backup/restore, and storage inspection in a temporary workspace.

## Single Sources of Truth

Do not hand-edit generated host copies. Edit the canonical source and regenerate
with `node scripts/sync-host-assets.mjs`:

- `rules/AGENTS.md` → host rule copies.
- `skills/lavatory-workflow/SKILL.md` → host skill copies.
- `assets/logo.svg` → host logo copies.
- `plugin.json` → host plugin copies.
- `mcp_config.json` → `.mcp.json`.

Generated assets must stay in sync; CI enforces `sync-host-assets.mjs --check`.

## Fixtures and Test Data

- **Never** commit real user data, private documents, credentials, tokens, API
  keys, or personal paths in fixtures, tests, screenshots, or issue/PR text.
- Use synthetic, obviously fake values and temporary directories created by tests.
- Keep fixtures minimal and deterministic.

## Pull Request Checklist

- [ ] Tests pass (`npm test`).
- [ ] Host assets are in sync (`node scripts/sync-host-assets.mjs --check`).
- [ ] Endurance check passes (`node scripts/endurance-check.mjs`) for storage,
      backup/restore, or capture changes.
- [ ] Single-source-of-truth rules followed; no generated copies hand-edited.
- [ ] No real user data, secrets, or private paths in fixtures or logs.
- [ ] Privacy and security boundaries preserved (local-only, no telemetry,
      allowlisted diagnostics, preview-first opt-in output).
- [ ] Backward compatibility considered and documented in `CHANGELOG.md` under
      `Unreleased`.
- [ ] Docs updated where behavior or commands changed.
