# Agent Lavatory Benchmark Suite (`bench/`)

Zero-dependency, cross-harness, offline lifecycle & token-economics evaluation suite.

## 3-Layer Isolation
1. **Tracked in `main` (`bench/`)**: Adapters, analyzer, HTML renderer, declarative task manifests (`suites/*.json`), and compact Markdown baseline summaries (`reports/*.md`). Excluded from npm tarballs via `package.json` `"files"` allowlist.
2. **Local Cache (never committed)**: Cloned target repos, `node_modules`, and raw harness logs under `%TEMP%\lav-bench\` (or `.bench-work/`, gitignored). Keeping DSH workspaces outside the repo also avoids Windows sandbox ACL errors.
3. **Optional Static Showcase**: Publish compiled HTML reports on an orphan `gh-pages` branch if needed.

## Canonical Trace IR (`v1.0`)
All adapters normalize native logs into:
- **7 Tool Primitives**: `ORIENT`, `SEARCH`, `READ`, `MUTATE`, `VERIFY`, `WEB`, `OTHER`
- **4 Lifecycle Phases**:
  - `P0 Boot`: static system/rules footprint
  - `P1 Orient & Localize`: Step 1 up to first repo mutation (or full trace for localization-only tasks)
  - `P2 Mutate & Backtrack`: first repo mutation through last repo mutation
  - `P3 Verify & Converge`: post-mutation verification
- **Unified Token Accounting**: `uncachedInput`, `cacheRead`, `cacheWrite`, `output`, `ctxSize`
  - **DSH**: parses multi-frame concatenated `session.v4.jsonl.zstd` (`assistant/message.data.usage`), falling back to `stdout.jsonl` when `.zstd` is absent.
  - **Claude Code**: deduplicates `assistant` lines by `message.id` (Anthropic exclusive-cache semantics).
  - **Codex**: deduplicates `token_usage_record` by `response_id` (OpenAI inclusive-cache subtraction).

## Key Signals
- **Navigation**: `Steps (P1/P2/P3)`, `Steps-to-First-Target`, `Steps-to-First-Edit`, `Blind Orient (P1)`, `Read Precision (files/bytes)`, `Mid-Edit Backtracks`, `Coupled Constraint Recall`.
- **Token Economics**: `P1 Exploration Tokens`, `Total Uncached Input`, `Total Tokens`, `Peak Ctx`, `Cache Hit Rate`, **`Prefix Replay AUC`** ($\sum \text{ctxSize}_s$), and wasted-read vs `.lavatory` replay estimates.
- **Guardrails (`P4`)**: `web=0`, `strayMd=0`, `.internal=0`, `HANDOFF@S1`, `2-call-split=0`.

## Usage
```bash
# Single trace analysis
node bench/analyze.mjs --trace <path-to-log> [--harness auto|dsh|claude|codex] [--gold-files a.ts,b.ts]

# Multi-arm comparison report (Markdown + JSON + standalone HTML)
node bench/analyze.mjs --manifest <compare.json> --out-md report.md --out-html report.html --out-json report.json

# Dry-run suite setup (zero network / zero LLM calls)
node bench/run-dsh.mjs --suite bench/suites/yaml-v1.json --dry-run
node bench/run-dsh.mjs --suite bench/suites/mit-slices-v1.json --tasks <slice-id> --dry-run

# Rebuild the 9-repo x 7-slice MIT historical benchmark catalog (treeless mirrors in %TEMP%\lav-bench\mirrors\)
node bench/curate-mit-slices.mjs

# Live offline DSH run (use a pre-onboarded .lavatory seed for strict Zero-Leakage)
node bench/run-dsh.mjs --suite bench/suites/yaml-v1.json --tasks loc-option-pipeline --cache-repo <path> --lavatory-seed <path> --analyze
```

## Endogenous Official DSH Environment (`bench/env/`)
- Anchored to official `@deepseek-ai/dsh@0.3.0-rc.4` (`bench/env/runtime-pin.json`), installed cleanly into `%TEMP%\lav-bench\env\dsh-0.3.0-rc.4\` along with local `pnpm` — requires **only `DEEPSEEK_API_KEY`** (all `DSH_*`, `LAVATORY_*`, `CLAUDE_*`, `CODEX_*`, `ANTHROPIC_*`, `OPENAI_*` env vars are scrubbed).
- Native offline enforcement via `bench/env/offline-bench.patch.yml` (disables `web`, `web-search-deepseek`, `web-deepseek-api`, `web-fetch-http`, `tool-web`, `session-title-llm`, `session-telemetry-otel`, `llm-deepseek-account`, `upstream-skills`).
- Per-row isolated profile templates (`bench-bare` with 0 plugins; `bench-lav-local` installed from a real `npm pack` `.tgz`), verified by 0-LLM `--dump-config` preflight before running any cell.
- Physical zero-history workspaces via `git archive <baseCommitSha>` → single-commit `git init` (zero future commits on disk).
- **Unified Python runtime (Python tasks)**: setup, retries, hidden acceptance, and no-model preflight all use one resolved interpreter (`--python` / `BENCH_PYTHON`, otherwise the reusable shared `%TEMP%\lav-bench\py-venv`, never a hardcoded user path). The scrubbed child environment prepends the interpreter bin dir + a temp-only `pytest` shim, sets `PYTHONPATH=<workspace>;<workspace>/src`, `PYTHONDONTWRITEBYTECODE=1`, `PYTHONUTF8=1`, and **never inherits API keys**; only live model spawning explicitly passes `DEEPSEEK_API_KEY`. Missing dependencies/commands, timeouts, collection errors, empty patches, and setup failures are classified as invalid infrastructure (`verification.invalid=true`), excluded from medians/resolve statistics, and never counted as model failures.

```bash
# Assemble & preflight-verify endogenous official DSH 0.3.0-rc.4 environment
node bench/env/dsh-env.mjs setup --proxy http://127.0.0.1:7897

# Health check (verifies binary pin, offline patch, bare purity, plugin mount, apiKey presence)
node bench/env/dsh-env.mjs doctor --json

# Repeatable zero-model preflight (3 isolated phases per task:
# original base green -> official test patch red -> official fix green)
node bench/matrix/verifier.mjs --preflight --config bench/suites/matrix-core9.json \
  --work-dir %TEMP%\lav-bench\preflight --python <optional-isolated-python>
# Same preflight via run-matrix (also mandatory automatically before every live run/resume)
node bench/run-matrix.mjs --config bench/suites/matrix-core9.json --preflight
```

### Preflight Gate & Resume Hygiene
- Each task's isolated copies run the **same official test files** (never a narrowed subset) in three fresh workspaces with identical env/command: original checkout (must pass, no unrelated baseline failures), base + official test patch (must fail target tests), base + test patch + official fix (must pass all official tests). Reports (`preflight-report.json`) and per-phase logs (`original/test.log`, `test_patch/test.log`, `official_fix/test.log`) record commands, exit codes, failed node IDs, durations, and fingerprints.
- A failing task records its reason (`empty_test_patch`, `empty_fix_patch`, `missing_dependency`, `collection_error`, `timeout`, `setup_failed`, `baseline_failed`, `test_patch_not_red`, `fix_not_green`, …) and **blocks** the live run (non-zero exit, no model calls, not included in any statistics). No assertion or acceptance scope is ever modified.
- `--resume` always re-runs preflight for the selected tasks. A previous run is reused only when `snapshotHash`, current `preflightFingerprint`, and valid `passed`/`failed` verification all match; legacy/unverified/contaminated runs are rerun instead of being counted.
- Resume manifests are strictly validated **before any preflight or manifest write**: dry-run and live manifests cannot cross-resume in either direction, and subset/superset CLI selections (`--tasks`, `--builders`, `--consumers`, `--reps`) or changed config/suite contents are rejected rather than overwriting the original manifest. The resume fingerprint version is bumped (`v2`) and includes interpreter version, installed dependency versions, actual consumer config, and local-pack plugin tree hashes; old or mismatched fingerprints are rejected/rerun.
- Windows `pwsh -Command` wrappers explicitly propagate `$LASTEXITCODE`, so native exit codes `2–5` stay intact. Pytest `2–5`, exit `1` without a failure summary, exit `1` accompanied by `error`/collection errors, missing deps/commands, timeouts, empty patches, and setup failures are invalid infrastructure results (`verification.invalid=true`), excluded from aggregate medians/resolve stats and never reused on resume.
- If the shared `py-venv` is missing a task dependency (for example `setuptools`), create a separate temp venv under `%TEMP%` and pass `--python <that-python>`; never mutate the shared venv. Prefer direct HTTPS when it is faster than a local proxy (e.g. Clash `http://127.0.0.1:7897`), and keep all downloaded dependencies inside the isolated temp env.

## 2D Factorial Matrix (`Builder × Consumer`, 3 Parallel DSH / Cell)
- **Columns (X-axis) = Memory Builders** (`bench/matrix/builders.mjs`): `none`, `naive-agents-md`, `llm-agents-md`, `lavatory-seed`, `lavatory-onboard`, `external-dir`, `external-cmd`. Each column builds and freezes **one immutable snapshot** per `(repo, baseCommitSha)` stamped with SHA-256 `snapshotHash` before seeing any task. Automated builders (`llm-agents-md`, `lavatory-onboard`) run on the same endogenous `dsh@0.3.0-rc.4` model with retry resilience and record exact `buildTokens`, `buildCostUSD`, `buildWallSeconds`, and `buildSteps`.
- **Rows (Y-axis) = Memory Consumers** (`bench/matrix/consumers.mjs`): `bare`, `agents-md-auto`, `lav-l1-static`, `lav-l1-exclude`, `external-prompt`. Every row in the same column consumes the exact same frozen snapshot (`COLUMN_SNAPSHOT_MISMATCH` hard error if hashes differ).
- **3 Independent Parallel Replicates per Cell** (`bench/run-matrix.mjs`): every cell launches 3 parallel `dsh-headless` runs via `Promise.all` with strictly isolated `workspace/`, `tmp/` (`TMP`/`TEMP`/`TMPDIR`), and `artifacts/` (`task-prompt.txt`, `dsh-result.json`, `git-diff.patch`, `git-status.txt`, `run-ref.json`).
- **Orthogonal Delta Views** (`bench/matrix/aggregate.mjs` + `bench/render-matrix-html.mjs`):
  - `vsGlobalBaseline`: vs `(none, bare)`
  - `vsSameColumnBare` (Lock Column): pure **Consumer** effect on identical frozen memory
  - `vsSameRowNone` (Lock Row): pure **Builder** effect under identical consumption

```bash
# Dry-run 2D matrix setup (zero LLM calls, verifies frozen snapshots & isolated rep dirs)
node bench/run-matrix.mjs --config bench/suites/matrix-example.json --dry-run

# Live 3-parallel-DSH matrix run + Markdown/JSON/HTML report
node bench/run-matrix.mjs --config bench/suites/matrix-example.json --tasks sindresorhus-ky-S-217 --reps 3 --proxy http://127.0.0.1:7897 --analyze

# Standalone matrix aggregation
node bench/matrix/aggregate.mjs --manifest <matrix-manifest.json> --out-md report.md --out-html report.html --out-json report.json
```

## Suites & Catalogs
- `bench/reports/README.md`: index of all tracked reports, clearly separating canonical synthesis from historical/exploratory runs.
- `bench/reports/v0.3.1-dec26-synthesis.md`: canonical Dec 26 synthesis covering all 3 experiment waves, P0/P1 outcomes, and explicit retractions.
- `bench/suites/yaml-v1.json`: single-repo `eemeli/yaml` suite (`Tier-A` do-no-harm + `Tier-D` localization-only without grep anchors).
- `bench/suites/mit-slices-v1.json`: 9 SPDX-MIT repos (`4 small + 3 medium + 2 large`) × 7 stratified historical issue-fix merges (`3 small + 2 medium + 2 large` = 63 slices).
- `bench/suites/core-9-v1.json`: locally Fail-to-Pass verified (`base -> FAIL`, `fix -> PASS`) MIT bug-fix core suite curated by `node bench/curate-core9.mjs` with real GitHub `issueBody >= 80 chars` and runnable `testCommand` (`bench/reports/core-9-v1-catalog.md`).
- `bench/index-pilot/` & `bench/handoff/`: controlled pilots for title-index consumption (`lav-index-1226-v1`) and one-shot handoff comparison (`lav-handoff-1226`; see `bench/handoff/README.md`).
- `bench/reports/mit-slices-v1-catalog.md`: human-readable catalog linking every GitHub issue, merge commit, base SHA, and file/churn stats.
- Multi-task matrices automatically synthesize an **`OVERALL`** aggregate section plus a **Cumulative Cost & Amortization Ledger** (`Build Cost`, `Run Cost`, `Cumulative Total`, `Avg Build`, `Break-Even runs`).
- `bench/run-matrix.mjs` checkpoints `matrix-manifest.json` after every completed cell, so `--resume <manifestPath>` preserves full progress across interruptions.

## Passive & Prefetch Diagnostics
- [compare-passive.md](compare-passive.md): offline CLI (`bench/compare-passive.mjs`) comparing baseline vs strict passive-hint policies over normalized JSONL events (no hooks, network, model calls, or disk writes).
- [dsh-prefetch.md](dsh-prefetch.md): developer usage and boundaries for opt-in DSH inference-time snapshot prefetch (`prefetch: true`, off by default, read-only five-field projection).
- [step-window.md](step-window.md): pure offline step-window summary (`bench/step-window.mjs`, `summarizeStepWindows(rows)`) for single-turn normalized tool outcomes.
