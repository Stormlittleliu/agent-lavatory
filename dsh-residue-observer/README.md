# DSH residue observer

`@local/dsh-residue-observer` is a passive DSH/Cordis plugin that subscribes to
`session/event` and appends deterministic residue records to Lavatory's separate
append-only `residue.sqlite`. It never subscribes to pre-step or turn-stopping
decision hooks, never edits session content, and never calls a model or network.

## What it records

- `host = "dsh"`, `session.id`, `event.seq`, `event.type`, `event.time`
- `event.data.turn` / `event.data.step`, when present
- the project derived mechanically from `session.header.cwd`
- the original `event.data` payload for every event type, including unknown types

Redaction, payload bounds, validation and `(host, session_id, seq)` idempotency
are owned by `residue-schema.mjs` and `residue.mjs`; the observer performs no
summarization, importance scoring, semantic dedupe or classification.

## Failure isolation

Every mapping, store-open and append error is caught by the observer. Errors are
appended to `residue-capture-errors.jsonl` in the residue data directory (and may
be reported through an injected `onError` callback); they are never thrown into
the DSH session path.

## Packaging note

For v1 this package is linked from the Lavatory repository because `index.js`
imports `../residue.mjs` and `../project.mjs` from the repository root. Do not
copy this directory away from the checkout. Installation into a DSH profile is a
separate, backed-up step performed after code acceptance; this directory is not
installed by the observer's tests.
