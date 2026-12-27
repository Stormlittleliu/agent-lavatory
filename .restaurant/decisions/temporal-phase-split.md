# Two-Half & Temporal Phase Split

> **Decision (`funnel`)**: Optimize prefix replay: never split 1 call into 2, keep boot tax near zero, stay strictly a plugin.

Agent Lavatory operates on two decoupled tracks bounded strictly to plugin duties (inject, route, degrade, and maintain semantics — never interfering with harness internals). Track 1 (low-tax consumption & hygiene) optimizes prefix replay: start cold reads with a single-shot HANDOFF snapshot, never split one tool call into two, use 1-call exclusion reads when folded, and keep MCP off in inline mode via views gating. Track 2 (on-demand maintenance) runs outside hot reads via 0-LLM lav prep, strict apply gate, audit, and deterministic promote. Exit-0 soft nudge targets Write-only calls with per-session cooldown.

Waypoints: `readonly`, `help write`, `prepWorkspace`, `applyBatch`
