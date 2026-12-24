# Self-Contained Plugin & Ultra-Light Host Defaults

> **Decision (`shell`)**: v0.3 ships a self-contained ./plugin bundle with --mode readonly across all 4 hosts and write-only hooks.

Multi-host session residue capture hooks, history forensics, and offline bundle builders remain archived at tag 0.2.1. Mainline v0.3 hides the zero-dep engine inside .lavatory/.internal/lav-engine.mjs behind a self-documenting 4-line tools/lav.mjs shim. The ./plugin directory is 100% self-contained with md-nudge.mjs inside plugin/hooks/, rules under 220 chars, write-only PreToolUse matchers with per-session cooldown, and consistent --mode readonly defaults across Antigravity, Claude Code, Codex, and DSH bundles.

Waypoints: `md-nudge`, `lav.mjs`, `readonly`, `dsh-plugin`
