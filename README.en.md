[简体中文](README.md) | **English**

# Is Your Coding Agent Still Littering Your Repo with PLAN.md?

[![DSH Market](https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-en.svg)](https://dsh.market/?q=Stormlittleliu%2Fagent-lavatory)
[![npm](https://img.shields.io/npm/v/agent-lavatory?style=flat-square&color=cb3837)](https://www.npmjs.com/package/agent-lavatory)
[![Node](https://img.shields.io/badge/node-%3E%3D22.13-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](https://github.com/Stormlittleliu/agent-lavatory/blob/main/LICENSE)

![Agent Lavatory](assets/hero.jpg)

You asked it to fix one bug. It left behind `PLAN.md` and `TODO.md`. Next morning, context compacts, and it reads those stale files all over again—falling into the exact same traps.

**Agent Lavatory v0.3.1** gives your coding agent a **private lavatory (`.lavatory/`)** and a **public menu (`.restaurant/`)**: two code-decoupled truths—**what this project is** and **what each part is**. Zero background LLM, zero external core dependencies. Want a preview? Open [`.restaurant/MENU.md`](.restaurant/MENU.md).

## Quick Start

Requires **Node.js >= 22.13** (`node:sqlite` built-in, zero core runtime dependencies, zero setup required).

```sh
dsh plugin --profile web add agent-lavatory
dsh plugin --profile desktop add agent-lavatory
npx -y -p agent-lavatory lavatory init
node .lavatory/tools/lav.mjs read --all
```

`.lavatory/` is auto-added to `.gitignore`. `tools/lav.mjs` is a `248B` (4-line) shim while the engine stays isolated inside `.internal/`.

## Features & Two-Half Split

> **Read lightly while coding; write back only when wrapping up—splitting reads from maintenance keeps everyday work fast.**

**Honest cost ledger**: In default CLI mode, MCP schema tax = 0 and background LLM cost = 0, but rules (`234B`), `HANDOFF.md`, and on-demand writes still carry small context costs—and stale cards can mislead agents. No large-sample A/B benchmark is claimed yet; test it on a real repo.

| Aspect | First Half: Low-Tax Read & Hygiene | Second Half: On-Demand Maintenance |
| :--- | :--- | :--- |
| **Cost** | 0 MCP schema tax (small rule/snapshot overhead) | Triggered on demand only |
| **Capabilities** | Adaptive `HANDOFF.md` (Index/Folded generate `.lavatory/views/<domain>.md`), `read --all --exclude-domain`, `map`/`search`/`menu`, soft `.md` nudge (`exit 0`), optional readonly MCP | `prep` pre-flight, atomic `apply --stdin [--strict]`, `audit`, `onboard-prompt`, `focus`/`save`/`patch`/`archive`, zero-LLM `promote` |
| **Entry Point** | `lav --help` (read only) | `lav help write` (write) |

## Examples & Host Setup

Paste this short prompt into any coding agent (no MCP required):

```text
Start by reading .lavatory/HANDOFF.md (tiny repos inline everything—stop there).
To skip irrelevant areas in one call: node .lavatory/tools/lav.mjs read --all --exclude-domain <d1,d2>
Never read .lavatory/.internal/ and never scatter PLAN.md / TODO.md in the repo root.
No memory updates for routine edits; use `apply --stdin` only for durable decisions or handoff focus.
```

Onboarding a legacy repo? Run `node .lavatory/tools/lav.mjs onboard-prompt` (it starts with `prep`, then writes via `apply --stdin --strict`; use `--file <path> --strict` on Windows PowerShell).

- **4-host reality**: Antigravity supports all layers; Claude Code supports Skill, `Write` nudge hook, and readonly MCP (mount `CLAUDE.md` yourself); Codex `0.167.0` removed `plugin_hooks`; DSH native split lands in Phase 2. See [docs/hosts.md](docs/hosts.md).
- **Graceful degradation (not lossless) & limits**: Without shell or MCP, repos larger than the inline limit cannot read un-inlined SQLite bodies; the `.md` hook only nudges (`exit 0`) and misses shell redirects. **Skip this tool** on Node < 22.13, throwaway scripts, or multi-agent concurrent work in one directory.

> v0.2.x session capture hooks and `history_*` tools remain archived under Git tag `0.2.1`.

---

[Public Menu](.restaurant/MENU.md) · [Architecture](docs/architecture.md) · [CLI / MCP Reference](docs/reference.md) · [Restaurant Spec](docs/restaurant.md) · [Host Setup](docs/hosts.md) · [Changelog](docs/CHANGELOG.md) · [Contributing](docs/CONTRIBUTING.md) · [Privacy](docs/PRIVACY.md) · [Security](docs/SECURITY.md)
