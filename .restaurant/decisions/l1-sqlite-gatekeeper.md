# SQLite Gatekeeper for L1 Private Memory

> **Decision (`storage`)**: L1 uses short-lived built-in node:sqlite in DELETE mode with project_meta in SQLite and zero JSON files.

Plain Markdown folders let agents append endlessly and grep archived mistakes straight into their attention window. Storing L1 cards and project_meta in a hidden SQLite database (.lavatory/.internal/lavatory.sqlite) forces reads through a gated funnel and physically hides archived or superseded entries. Using Node built-in node:sqlite (>=22.13) removes native compilation, while per-call open/close connections with DELETE journal mode and busy_timeout eliminate persistent Windows file locks.

Waypoints: `node:sqlite`, `project_meta`, `DELETE`, `busy_timeout`
