# SQLite Gatekeeper for L1 Private Memory

> **Decision (`storage`)**: L1 uses short-lived built-in node:sqlite in DELETE mode with project_meta in SQLite and zero JSON files.

Plain Markdown folders let agents append endlessly and grep archived mistakes straight into their attention window. Storing L1 cards and project_meta in a hidden SQLite database (.lavatory/.internal/lavatory.sqlite) forces reads through a gated funnel and physically hides archived or superseded entries. Using Node built-in node:sqlite (initially >=22.13) removes native compilation, while per-call open/close connections with DELETE journal mode and busy_timeout eliminate persistent Windows file locks.

> **Update (current requirement)**: Minimum runtime is now Node.js >= 24.15.0 with built-in SQLite FTS5. The official Windows Node 22.13.0 build lacks FTS5 and `init` fails in practice. If FTS5 is unavailable, `init` is fail-closed: it returns `ok:false` with `code:"SQLITE_FTS5_UNAVAILABLE"`, refuses before writing anything, creates no private files, and leaves the old `.lavatory/` store/database untouched. Upgrade path: stop all writers, back up the entire `.lavatory/` outside the repository, upgrade to Node.js >= 24.15.0 (official build with FTS5), reopen the process, and run the installed `lavatory init`; even without `--force`, `init` refreshes the generated `.lavatory/.internal/lav-engine.mjs` and `.lavatory/tools/lav.mjs` when they differ. `doctor --json` `ok:true` only means diagnostics ran; verify each field.

Waypoints: `node:sqlite`, `FTS5`, `SQLITE_FTS5_UNAVAILABLE`, `Node >=24.15.0`, `project_meta`, `DELETE`, `busy_timeout`
