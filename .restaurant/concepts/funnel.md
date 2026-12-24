# Concepts — funnel

1-call exclusion read, 5-rung graceful degradation, and temporal phase split

## Adaptive HANDOFF, Domain Views & 5-Rung Degradation (`read-funnel-degradation`)

> Budget-driven inline HANDOFF with watchouts first; larger repos emit views/<domain>.md plus 1-call exclusion reads.

Small/medium repos (<=12 cards, <=4200 body chars, <=120L, <=6400 chars) inline full bodies in HANDOFF with a stop signal and zero shell calls. Larger repos pin Watchouts under Focus, generate static views/<domain>.md, and support 1-call exclusion reads (read --all --exclude-domain) with a Deferred list. Missing context degrades gracefully (not losslessly) across 5 rungs.

Waypoints: `readCards`, `HANDOFF`, `views`, `deferred`
