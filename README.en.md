[简体中文](README.md) | **English**

# Is Your Coding Agent Still Dumping shit.md in Your Repo?

Store private decisions and handoffs in Git-ignored `.lavatory/HANDOFF.md` instead of cluttering your repo root.

**Limits:** explicit writes only (`init` never auto-captures); partial reminders (optional hooks soft-nudge some writes, never block, miss shell redirects/other hosts). No extra LLM calls.

## Before / After

```text
Before (cluttered)        After (clean + private)
|- PLAN.md  TODO.md       |- src/  migrations/  docs/
|- shit.md  HANDOFF_v2.md `- .lavatory/       (Git-ignored)
`- src/  migrations/         |- HANDOFF.md    (read first)
                             |- tools/lav.mjs (shim)
                             `- .internal/    (SQLite)
```

## Sample Decision & Questions

- **Decision (`test-db-migration`):** Test DB rebuilds on startup, wiping direct edits; fix in `migrations/`, verify after restart (human review).
- **New agent (`HANDOFF.md`):** *"Why did my edit vanish?"* (startup rebuild) | *"Where to fix?"* (`migrations/`) | *"How to verify?"* (restart & confirm).

## 0.4.0 Setup (Pinned Version)

Install the pinned version with `npm install -g agent-lavatory@0.4.0`; for offline installs or local artifacts use the tarball route below. Requires **Node >= 24.15.0** + **SQLite FTS5** (`init` fails closed without it). CLI: `lavatory`; shim: `node .lavatory/tools/lav.mjs`. Run lines separately (no `&&` in PS 5.1). First offline install from a local tarball still requires dependencies already available in the local npm cache.

Existing `.lavatory/`? Stop writers, back it up outside the repo, and follow the [upgrade guide](docs/hosts.md) instead of fresh setup below.

```sh
# 1. Pinned install:
npm install -g agent-lavatory@0.4.0
lavatory --version

# Offline (artifact .tgz: install it from the artifact dir; from source: pack first):
# cd /path/to/agent-lavatory
# npm pack --ignore-scripts
# npm install -g ./agent-lavatory-0.4.0.tgz
# lavatory --version

# 2. Verify 0.4.0, cd to target project, check dir, then init:
cd /path/to/your-project
pwd
lavatory init
lavatory doctor --json

# 3. Save explicitly; new agents read HANDOFF.md first:
lavatory save --key test-db-migration --category decision --title "Test DB resets" --summary "Startup rebuilds DB; direct edits vanish. Fix in migrations/." --body "Verify: fix in migrations/, restart, confirm persistence." --expected-version 0
lavatory read --all
```

## Assistant Prompt

```text
If .lavatory/ already exists, stop writers, back it up outside the repo, upgrade via docs/hosts.md, and skip below.
Install 0.4.0 (run lines separately; no && in PS 5.1): `npm install -g agent-lavatory@0.4.0`.
Offline: in the artifact dir run `npm install -g ./agent-lavatory-0.4.0.tgz`; from source, `cd` to source, `npm pack --ignore-scripts`, then install that tarball (first offline install still needs dependencies in the local npm cache).
Verify `lavatory --version` is 0.4.0, `cd` to target project, check `pwd` before `lavatory init`, and check all `lavatory doctor --json` fields (not just ok:true).
Read .lavatory/HANDOFF.md first; use `lavatory read --all` (or `node .lavatory/tools/lav.mjs read --all`) as needed. Never read .lavatory/.internal/ or scatter PLAN.md/TODO.md; write explicitly only when decisions change.
```

Demo needs source repo; Hosts: `readonly` MCP default; DSH: optional limits/recovery; legacy v0.2.x: tag `0.2.1`.

[Menu](.restaurant/MENU.md) | [Demo](docs/demo.md) | [Hosts](docs/hosts.md) | [DSH](docs/dsh.md) | [Architecture](docs/architecture.md) | [CLI/MCP](docs/reference.md) | [Restaurant](docs/restaurant.md) | [Changelog](docs/CHANGELOG.md) | [Contributing](docs/CONTRIBUTING.md) | [Privacy](docs/PRIVACY.md) | [Security](docs/SECURITY.md)
