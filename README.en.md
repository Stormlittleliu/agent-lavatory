[简体中文](README.md) | **English**

# Is Your Coding Agent Still Littering Your Repo with PLAN.md?

[![DSH Market](https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-en.svg)](https://dsh.market/?q=Stormlittleliu%2Fagent-lavatory)
[![npm](https://img.shields.io/npm/v/agent-lavatory?style=flat-square&color=cb3837)](https://www.npmjs.com/package/agent-lavatory)
[![Node](https://img.shields.io/badge/node-%3E%3D22.13-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](https://github.com/Stormlittleliu/agent-lavatory/blob/main/LICENSE)

![Agent Lavatory](assets/hero.jpg)

You asked it to fix one bug. It left behind `PLAN.md` and `TODO.md`. Next morning, context compacts, and it reads those stale files all over again—falling into the exact same traps.

**Agent Lavatory v0.3.0** gives your coding agent a **private lavatory (`.lavatory/`)** and a **public menu (`.restaurant/`)**. It keeps only two code-decoupled truths: **what this project is** and **what each part is**.
Want a preview without installing anything? Open [`.restaurant/MENU.md`](.restaurant/MENU.md) (pure static Markdown, zero deps).

## Quick Start

Requires **Node.js >= 22.13** (`node:sqlite` built-in, zero runtime dependencies, zero background LLM, zero setup required).

```sh
dsh plugin --profile web add agent-lavatory
dsh plugin --profile desktop add agent-lavatory
npx -y agent-lavatory init
node .lavatory/tools/lav.mjs read --all
```

`.lavatory/` is automatically added to `.gitignore`. `tools/lav.mjs` is a 248B self-explaining shim while the engine stays isolated inside `.internal/`.

## Features & Two-Half Split

> *"The one making the mess may later clean it up, but never in the same breath."*

**Token-ROI Theorem**: ~0 standing tax + 0 background maintenance + 0 updates on routine edits + lossless degradation = break even at worst; one smooth handoff or avoided pitfall is pure profit.
Blind takeover benchmark (`billing-queue`, no MCP): **`9 -> 4 turns (-55.6%)` | uncached input `-57.2%` | cache read `-69.4%`**.

| Aspect | First Half: Zero-Tax Read & Hygiene | Second Half: On-Demand Maintenance |
| :--- | :--- | :--- |
| **Standing Tax** | **0 tokens** | Triggered on demand; 0 otherwise |
| **Core Capabilities** | Adaptive `HANDOFF.md`, single-call `read --all --exclude-domain`, `map`/`search`/`menu`/`inspect`, soft `.md` nudge hook, optional `--mode readonly` MCP | Atomic batch write `apply --stdin`, `audit`, `onboard-prompt`, `focus`/`save`/`patch`/`archive`, `inbox`, zero-LLM `promote` |
| **Entry Point** | `lav --help` (read commands only) | `lav help write` (write commands) |

## Examples & Host Setup

Paste this short prompt into any coding agent (no MCP required):

```text
Start by reading .lavatory/HANDOFF.md (tiny repos inline everything—stop there).
To skip irrelevant areas in one call: node .lavatory/tools/lav.mjs read --all --exclude-domain <d1,d2>
Never read .lavatory/.internal/ and never scatter PLAN.md / TODO.md in the repo root.
No memory updates are needed for routine edits; use `apply --stdin` only for stable concepts, decisions, or handoff focus.
```

Onboarding a legacy repo? Run `node .lavatory/tools/lav.mjs onboard-prompt` for a one-shot bootstrap prompt.

- **Tier-0 (zero MCP schema tax)**: works out of the box on **DSH**, **Antigravity**, **Claude Code**, and **Codex**.
- **Tier-1 (optional MCP)**: defaults to `--mode readonly` (`lav_map`, `lav_search`, `lav_read`). Full matrix: [docs/hosts.md](docs/hosts.md).
- **Clean local boundary**: `.lavatory/` stays local and gitignored; `.restaurant/` contains pure static Markdown only.

> v0.2.x session capture hooks and `history_*` tools remain archived under Git tag `0.2.1`.

---

[Public Menu](.restaurant/MENU.md) · [Architecture](docs/architecture.md) · [CLI / MCP Reference](docs/reference.md) · [Restaurant Spec](docs/restaurant.md) · [Host Setup](docs/hosts.md) · [Changelog](docs/CHANGELOG.md) · [Contributing](docs/CONTRIBUTING.md) · [Privacy](docs/PRIVACY.md) · [Security](docs/SECURITY.md)
