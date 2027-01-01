<div align="center">

[简体中文](README.md) | **English**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Stormlittleliu/agent-lavatory/main/docs/assets/handoff-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Stormlittleliu/agent-lavatory/main/docs/assets/handoff-light.svg">
  <img alt="Agent Lavatory" src="https://raw.githubusercontent.com/Stormlittleliu/agent-lavatory/main/docs/assets/handoff-dark.svg" width="100%">
</picture>

# Stop letting your agent dump shit.md all over your repo.

[![npm](https://img.shields.io/npm/v/agent-lavatory?style=flat&color=10b981)](https://www.npmjs.com/package/agent-lavatory) [![CI](https://img.shields.io/github/actions/workflow/status/Stormlittleliu/agent-lavatory/ci.yml?branch=main&style=flat)](https://github.com/Stormlittleliu/agent-lavatory/actions/workflows/ci.yml) [![Node](https://img.shields.io/badge/node-%E2%89%A524.15-339933?style=flat)](https://nodejs.org) [![MIT](https://img.shields.io/badge/license-MIT-3b82f6?style=flat)](LICENSE)

**End the endless `shit.md` sprawl — give your agent's stray cognition a real home.** Agent Lavatory is a lightweight, repo-local memory facility that turns every session's decisions and hard-won pitfalls in Git-ignored `.lavatory/` into the substrate for the next.

</div>

![Cross-session handoff terminal demo](https://raw.githubusercontent.com/Stormlittleliu/agent-lavatory/main/docs/assets/demo-terminal.svg)

<p align="center"><a href="docs/demo.md"><b>See a real cross-session handoff case &amp; blind test →</b></a></p>

## Quick Start

**Option 1: Send to your agent** (pick one intent)

- **Current host plugin + project memory (recommended)** (follows path C in `docs/install-agent.md` for your current host and repo, with item-by-item verification):

```text
Install the plugin for my current host and this project's local memory from https://github.com/Stormlittleliu/agent-lavatory following docs/install-agent.md, and verify each item.
```

- **Project-local memory only** (does not touch MCP/Hooks or install globally):

```text
Read docs/install-agent.md in the official repository https://github.com/Stormlittleliu/agent-lavatory and follow the "project-local memory only" flow for this Git project.
```

> Target version: `agent-lavatory@0.4.2` (strictly verifies existing `.lavatory/` without overwriting—back up and upgrade old stores separately; does not read target-repo scripts; see the [agent installation guide](docs/install-agent.md)).

**Option 2: Try it in 30 seconds** (Node.js >= 24.15.0 with built-in SQLite FTS5, plus Git)

```sh
npm install -g agent-lavatory@0.4.2
lavatory setup --workspace "<existing Git root absolute path>" --json
lavatory save --key test-db-migration --category decision --title "Test DB fixes go in migrations" --summary "Startup rebuild wipes edits; fix in migrations/" --body "Restart and verify the column remains."
lavatory read test-db-migration
```

> **Target version `0.4.2`**: Install via `agent-lavatory@0.4.2` or a local `.tgz`, or replace `lavatory` with `node src/cli/cli.mjs` from a trusted source checkout (see [Host matrix](docs/hosts.md) and [Changelog](docs/CHANGELOG.md)). Additions over `0.4.1`: `setup`, lightweight `jot "<text>"`, read-only `show`, and terminal receipts. The `PreToolUse` `.md` soft-nudge hook is off by default (`LAVATORY_MD_NUDGE=1` to enable); verified on Windows Claude Code `2.1.300` with a real `--plugin-dir` `PreToolUse` hook against a local mock model endpoint (`scripts/verify-claude-local.mjs`, non-human / non-paid model). AGY CLI 1.6.6 verified (CLI only); others unverified.

## How It Works

### Default Mechanisms: Hand Off What One Session Learned to the Next

Instead of making the next session dig through chat logs—or letting `PLAN.md` and `HANDOFF_v2.md` pile up in your repo root—Agent Lavatory stores explicit decisions, reasons, and next steps inside Git-ignored `.lavatory/`:

- **Easy and safe to read**: A fresh session doesn't even need a shell spawn first. It reads plain-text `.lavatory/HANDOFF.md` (inlined for small repos, automatically split into `views/*.md` for larger ones). Superseded or archived notes stay physically isolated in SQLite so stale conclusions don't sneak back in.
- **Explicit and lightweight to write**: Save notes deliberately via `lavatory save`, `patch`, or atomic `apply --stdin` with optimistic version locks—zero extra LLM calls, and `init` never silently scrapes your chats. When something is ready to share publicly, run `promote --apply` to generate pure-static `.restaurant/` docs.

> **Local test example**: In an isolated blind test on a real repo with 142 tracked files (Gemini Hydrogen Medium), Session A saved approval rule `agy-gate` as v1 and then updated it to v2 (with fictional approval ID `ZK-864` and a reviewer role). Session B—given only a domain question, with no key, path, or tool hint—followed `.lavatory/HANDOFF.md`, found v2 on its own, reported the exact rules and ID, and never resurrected v1. (Single-case observation, not a success-rate guarantee; reproduce via the [demo guide](docs/demo.md).)

### Experimental Mechanisms (Off by Default): Exploring Frictionless Help

Alongside explicit notes, we're testing quieter ways for tooling to help: an off-by-default, non-blocking `PreToolUse` `.md` soft-nudge hook (`LAVATORY_MD_NUDGE=1` to enable; verified on Windows Claude Code `2.1.300` against a local mock model endpoint with writes succeeding, AGY CLI 1.6.6 verified; others unverified) and, inside DSH, a **passive path shadow observer with inference-time prefetch** that refreshes lightweight match hints while the model is thinking. `0.4.2` also provides `lavatory features` to manage these four default-off experimental switches (explicit host switches take precedence; see [Reference](docs/reference.md)). In theory, that lets a host surface relevant pitfalls right when an agent touches a file—without extra LLM calls or blocking the main path.

> **Local test example**: Across a replay of 3 real DSH traces (43 normalized events), enabling experimental prefetch dropped TTL-expiry snapshot skips from **5 to 0** and raised policy decisions from **24 to 29**; in a shadow pass of 106 real tool calls the main path saw zero blocking. (Local telemetry only—**zero context is injected into the model**, and this is not a causal gain claim. See the [DSH guide](docs/dsh.md).)

## Vision: Semantic Scheduling to Optimize Agent Harnesses

Keeping `shit.md` out of your repo root is only step one—that solves clutter and session amnesia.

Longer term, we want to build a **semantic scheduling layer for Agent Harnesses**: turning architectural intent, boundaries, and hard-won traps into a lightweight cognitive substrate that a harness can schedule directly. Instead of blasting whole repos into context on every task, future harnesses can follow intent and path semantics to serve the smallest useful slice of cognition at the right moment and keep outdated assumptions from coming back.

## Open Discussion: Let's Figure This Out Together

Honestly, our biggest competitor might just be **good documentation habits**—but then again, isn't the whole point of using a coding agent to stay fast and skip the chores?

Context engineering—and getting the most out of AI—still has no settled playbook; we're experimenting and falsifying our own assumptions as we go. If stray temp docs, amnesiac handoffs, or dull long sessions bug you too, drop by [GitHub Issues](https://github.com/Stormlittleliu/agent-lavatory/issues) to share your workflow or poke holes in ours—even a quick rant or counterexample helps.

## Host Support

| Host | Status | Notes |
| :--- | :--- | :--- |
| **DSH** | ✅ Verified | Optional offline plugin per profile; uninstall keeps `.lavatory/` ([guide](docs/dsh.md)) |
| **Codex** | ✅ Verified | Isolated read-only MCP verified; `HANDOFF.md` + CLI also works |
| **Claude Code** | 🧪 Hook mock-endpoint verified | Plugin & marketplace validation pass; real `--plugin-dir` `PreToolUse` on Windows `2.1.300` with local mock model endpoint (non-human / non-paid) verified default-off, enabled `debug-notes.md` nudge, and enabled `README.md` silent pass (all 3 writes succeeded) |
| **Antigravity** | 🧪 CLI verified | CLI 1.6.6 `lav_map` & `PostToolUse` verified (CLI only) |

[Host matrix](docs/hosts.md) · [Reference](docs/reference.md) · [API](docs/api.md) · [Public menu](.restaurant/MENU.md) · [Architecture](docs/architecture.md) · [Changelog](docs/CHANGELOG.md) · [Privacy](docs/PRIVACY.md) · [Security](docs/SECURITY.md) · [Contributing](docs/CONTRIBUTING.md)
