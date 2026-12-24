# agent-lavatory — Public Menu

Project-companion cognitive gatekeeper and repo hygiene layer: low-tax read funnel plus pure-static .restaurant.

> Static, zero-script project overview. Safe for humans and unconfigured agents.

## Concepts
- [global](concepts/global.md) (1)
- [funnel](concepts/funnel.md) (1) — 1-call exclusion read, 5-rung graceful degradation, and temporal phas…
- [semantics](concepts/semantics.md) (1) — Semantic model, decoupling rules, and 2D categories

## Decisions
- [SQLite Gatekeeper for L1 Private Memory](decisions/l1-sqlite-gatekeeper.md) — L1 uses short-lived built-in node:sqlite in DELETE mode with project_meta in SQ…
- [Pure-Static Zero-Script .restaurant Storefront](decisions/pure-static-restaurant.md) — L2 .restaurant holds only linted static Markdown produced deterministically wit…
- [Two-Half & Temporal Phase Split](decisions/temporal-phase-split.md) — Keep read/hygiene low-tax and separate from on-demand maintenance via 0-LLM pre…
- [Self-Contained Plugin & Ultra-Light Host Defaults](decisions/ultra-light-shell.md) — v0.3 ships a self-contained ./plugin bundle, 234B zero-shell AGENTS.md rule, an…

## Watchouts
- [Mechanism Watchouts](watchouts.md) (1)
