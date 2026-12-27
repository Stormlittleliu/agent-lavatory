[简体中文](README.md) | **English**

![Agent Lavatory](docs/assets/handoff.svg)

[![npm](https://img.shields.io/npm/v/agent-lavatory?style=flat)](https://www.npmjs.com/package/agent-lavatory) [![CI](https://img.shields.io/github/actions/workflow/status/Stormlittleliu/agent-lavatory/ci.yml?branch=main&style=flat)](https://github.com/Stormlittleliu/agent-lavatory/actions/workflows/ci.yml) [![MIT](https://img.shields.io/badge/license-MIT-blue?style=flat)](https://github.com/Stormlittleliu/agent-lavatory/blob/main/LICENSE)

# Stop letting your agent drop shit.md all over your repo.

What one session just figured out is easy to lose in the next. Agent Lavatory keeps decisions, reasons, and next steps in `.lavatory/` inside the project. Next time you open the same working directory, have the new agent read `.lavatory/HANDOFF.md` first.

## Example handoff

> **You**: Why did the column I added by hand disappear when the test DB restarted?
>
> **Agent**: This project rebuilds the test DB on every start. Put the change in migrations/, restart, and check whether the column is still there.

To test it, open a new session and ask one standalone question without naming the key, path, or tool.

[See an example cross-session handoff](docs/demo.md)

## Prompt for your agent

```text
Please set up Agent Lavatory for this project following https://github.com/Stormlittleliu/agent-lavatory.
Confirm the project root first. If .lavatory/ already exists, stop writers, back up outside the repo, and upgrade via the repo's docs/hosts.md.
For a new project, install agent-lavatory@0.4.0, initialize it, then run lavatory doctor --json in the project to check Git ignore and snapshots.
When taking over, read .lavatory/HANDOFF.md first, record important decisions with the CLI, and don't pile handoff notes in the repo root.
```

## Try it yourself

Run this in the root of an empty Git test repo (requires Node.js >= 24.15.0 with built-in SQLite FTS5):

```sh
npm install -g agent-lavatory@0.4.0
lavatory --version
lavatory init
lavatory doctor --json
lavatory save --key test-db-migration --category decision --title "Test DB fixes go in migrations" --summary "Startup rebuild wipes table edits, so fix in migrations/" --body "Restart and confirm the column is still there."
lavatory read test-db-migration
```

Source demo (no model calls): [handoff demo](docs/demo.md). Run `node scripts/demo-handoff.mjs` from the source root.

## Boundaries

- Private `.lavatory/` is Git-ignored and not cloned. Do not read `.internal/` by hand.
- Public `.restaurant/` is tracked. Static Markdown is generated one way only by explicit `lavatory promote --apply`.
- Formal `docs/` stay in the repo, separate from the private directory.
- Writes are explicit only. `init` never auto-captures. The optional hook only soft-nudges some `.md` writes, without blocking or covering shell redirections.
- The CLI makes no model calls. MCP defaults to read-only, with writes only in explicit full mode.

## Hosts

- **DSH**: optional local plugin, registered offline per profile. Uninstalling keeps `.lavatory/`.
- **Codex**: isolated read-only MCP is verified. `HANDOFF.md` with the CLI also works.
- **Claude Code**: plugin and marketplace validation passed. Hook is simulation-tested only.
- **Antigravity**: dedicated plugin package validation passed. No injection is promised. Hook is simulation-tested only.

Real host lifecycles for Claude Code and Antigravity are untested. See [host matrix](docs/hosts.md) and [DSH guide](docs/dsh.md).

---

[Upgrade/offline](docs/hosts.md) · [Demo](docs/demo.md) · [Public menu](.restaurant/MENU.md) · [Reference](docs/reference.md) · [Contributing](docs/CONTRIBUTING.md) · [Privacy](docs/PRIVACY.md) · [Security](docs/SECURITY.md) · [Changelog](docs/CHANGELOG.md)
