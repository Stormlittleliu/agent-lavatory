# Mechanism Watchouts

> Durable mechanism-level pitfalls. Verify with `recheck` before treating as permanent bans.

## Windows Deletes Fail on Open SQLite Handles (`windows-sqlite-lock-watchout` · `storage` · negative)

> Never keep a persistent SQLite connection open across idle MCP or CLI calls on Windows.

Unlike POSIX systems, Windows rejects deleting or moving a directory containing an open database handle (especially alongside WAL/SHM files). Every engine operation must open SQLite locally, run synchronously, and close it inside a finally block.

**Recheck**: Run MCP full-mode cycle and immediately delete .lavatory/ on Windows while the server process remains alive.
