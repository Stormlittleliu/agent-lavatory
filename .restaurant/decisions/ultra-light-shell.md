# Self-Contained Plugin & Ultra-Light Host Defaults

> **Decision (`shell`)**: v0.3 ships a self-contained ./plugin bundle, 234B zero-shell AGENTS.md rule, and --mode readonly defaults.

v0.2 capture/history code stays archived at tag 0.2.1. The zero-dep engine sits in .lavatory/.internal/ behind a 4-line 248B lav.mjs shim. ./plugin is self-contained (md-nudge inside plugin/hooks/, 234B AGENTS.md directing HANDOFF.md first, Write-only PreToolUse matcher, --mode readonly across Antigravity/Claude/Codex/DSH).

Waypoints: `md-nudge`, `lav.mjs`, `readonly`, `dsh-plugin`
