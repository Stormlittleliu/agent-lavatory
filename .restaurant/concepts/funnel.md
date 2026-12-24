# Concepts — funnel

1-call exclusion read, 5-rung graceful degradation, and temporal phase split

## Adaptive HANDOFF, 1-Call Exclusion Read & 5-Rung Graceful Degradation (`read-funnel-degradation`)

> Tiny repos inline in HANDOFF with a stop signal; larger repos use 1-call exclusion reads with graceful degradation.

Tiny repos inline full bodies right inside HANDOFF with an explicit stop signal so cold takeovers need zero extra lav reads. Normal-sized repos list sibling keys for 1-call exclusion reads (read --all --exclude-domain or --domain) with a character budget and Deferred overflow list. Large repos fold back to domain counts. All commands report unified non-focus card counts separately from single-slot focus. Missing context degrades gracefully (not losslessly) across 5 rungs: unknown domain, thin 4-line shim, static HANDOFF/MENU/inbox (large repos lose un-inlined SQLite bodies without shell or MCP), waypoints+recheck, and exit-0 soft nudge.

Waypoints: `readCards`, `HANDOFF`, `deferred`, `applyBatch`
