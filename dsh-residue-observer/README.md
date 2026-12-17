# DSH residue observer

`@local/dsh-residue-observer` is a passive DSH/Cordis plugin that subscribes to
`session/event` and appends deterministic residue records to Lavatory's separate
append-only `residue.sqlite`. It never subscribes to pre-step or turn-stopping
decision hooks, never edits session content, and never calls a model or network.

## Capture gate

Capture is off by default. The DSH host process must set
`LAVATORY_CAPTURE_PROJECTS` to a comma-separated list of valid project IDs; only
logical projects in that list are captured. Both capture adapters (the Codex
hook and this DSH observer) gate on the logical project ID. A non-empty
`LAVATORY_PROJECT` (or legacy `PROJECT_DOCS_PROJECT`) takes precedence over
automatic `cwd` resolution; otherwise the shared namespace is derived
mechanically from `session.header.cwd`. No capture occurs when the list is
unset, empty, or contains any invalid ID, when the event has no resolvable
project, or when the logical ID is not in the list; the store is not opened in
those cases.

Explicit project configuration must be limited to a single-project process or
dedicated profile. Do not set `LAVATORY_PROJECT` globally in a multi-project
host/plugin environment: because an explicit non-empty value overrides automatic
`cwd` resolution, every session would be attributed to that one logical project.
For multi-project hosts leave it unset and let each session resolve from its
`header.cwd`, listing the allowed logical IDs in `LAVATORY_CAPTURE_PROJECTS`.

## What it records

- `host = "dsh"`, `session.id`, `event.seq`, `event.type`, `event.time`
- `event.data.turn` / `event.data.step`, when present
- the logical project ID resolved from explicit `LAVATORY_PROJECT` first, or
  otherwise mechanically from `session.header.cwd`
- for whitelisted events only: public user/assistant text and tool inputs/results

Unknown event types are not payload-captured; only their metadata envelope is
stored. Injected content and private reasoning are excluded. Redaction covers
known secret patterns only and does not guarantee protection of business
privacy. Payload bounds, validation and `(host, session_id, seq)` idempotency are
owned by `residue-schema.mjs` and `residue.mjs`; the observer performs no
summarization, importance scoring, semantic dedupe or classification.

## Known gap

DSH `session/event` does not deliver the construction-time session seed marker.
Events before observer installation/enablement or missing segments therefore
remain gaps; the observer and history views report them as `unknown`/gap and
never guess or backfill them.

## Failure isolation

Every mapping, store-open and append error is caught by the observer. Errors are
appended to `residue-capture-errors.jsonl` in the residue data directory (and may
be reported through an injected `onError` callback); they are never thrown into
the DSH session path.

## Packaging note

For v1 this package is linked from the Lavatory repository because `index.js`
imports `../residue.mjs`, `../project.mjs`, and `../history-public.mjs` from the repository root. Do not
copy this directory away from the checkout. Installation into a DSH profile is a
separate, backed-up step performed after code acceptance; this directory is not
installed by the observer's tests. Use a dedicated `LAVATORY_HOME` outside the
repository, and stop processes and back up the complete data directory before
upgrading.
