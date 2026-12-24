# Pure-Static Zero-Script .restaurant Storefront

> **Decision (`restaurant`)**: L2 .restaurant holds only linted static Markdown produced deterministically with 0 LLM calls.

The default public sharing artifact is .restaurant/, never a raw dump of private working notes. Promotion is 100% deterministic (no background LLM): it filters active promotable cards (hard-excluding focus and hypotheses), blocks absolute OS paths, secrets, line anchors, deep relative paths, and script tags, and atomically writes pure Markdown pages plus MENU.md.

Waypoints: `promoteRestaurant`, `PROMOTE_LINT_FAILED`, `MENU`
