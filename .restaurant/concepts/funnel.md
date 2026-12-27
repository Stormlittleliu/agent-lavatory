# Concepts — funnel

1-call exclusion read, 5-rung graceful degradation, and temporal phase split

## Adaptive HANDOFF, Domain Views & 5-Rung Degradation (`read-funnel-degradation`)

> Inline HANDOFF with 0-LLM Layout; larger repos fold to views/<domain>.md and gate MCP on views.

Small/medium repos (<=12 cards, <=4200 body chars, <=120L, <=6400 chars) inline full bodies plus a compact 0-LLM ## Layout directory summary inside HANDOFF.md with a stop signal and zero shell calls, emitting no views directory so views-gated MCP stays disabled with zero schema tax. When the budget overflows, HANDOFF pins Watchouts under Focus, emits static views/<domain>.md files (activating MCP when needed), and supports 1-call exclusion reads (read --all --exclude-domain) with a Deferred list. Missing context degrades gracefully across 5 rungs.

Waypoints: `readCards`, `HANDOFF`, `views`, `collectCompactLayoutLines`
