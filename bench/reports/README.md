# Benchmark Reports Index (`bench/reports/`)

Tracked compact Markdown summaries from offline evaluation runs (excluded from npm tarballs via `package.json` `"files"`).

## Suite Catalogs
- [`mit-slices-v1-catalog.md`](mit-slices-v1-catalog.md) — 9 SPDX-MIT repositories × 7 stratified historical issue-fix merges (63 slices).

## Historical / Exploratory Runs (Non-Causal)
- [`v0.3.1-core9-matrix.md`](v0.3.1-core9-matrix.md) — Clean `pytest` 2D matrix (`48` runs, `47/48 ok`). **Scope caveat**: `#3850` had `py-venv` PATH mismatch, `bare+Lav` AUC lacks body-read proof, and `M/L` had `n=1`; retained strictly as historical exploration.
- [`v0.3.1-phase1-regression-yaml.md`](v0.3.1-phase1-regression-yaml.md) — Local DSH regression checking `.lavatory/views`-gated MCP on `loc-option-pipeline` (`-952 tok/turn` Step 1 `ctxSize` in that setup).
- [`v0.3.1-taste-matrix-yaml.md`](v0.3.1-taste-matrix-yaml.md) — Early `18/18` (`3×2×3`) single-task YAML taste test before Phase 1 fixes.
- [`v0.3.1-tierA-offline.md`](v0.3.1-tierA-offline.md) — Initial offline trace-IR analysis over 4 existing DSH traces.
