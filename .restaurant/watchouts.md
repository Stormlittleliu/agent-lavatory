# Mechanism Watchouts

> Durable mechanism-level pitfalls. Verify with `recheck` before treating as permanent bans.

## Unconditional MCP Loading Adds Prefix Schema Overhead (`dsh-mcp-tax-watchout` · `funnel` · negative)

> Unconditional MCP adds schema/prefix overhead in inline mode; gate on .lavatory/views and skip foreign AGENTS.md.

Mounting mcp-agent-lavatory-mcp unconditionally adds MCP schema and prefix overhead on inline-mode repos where agents read the static HANDOFF.md snapshot and never call lav_* tools. The DSH bundle patch disables the MCP row by default when .lavatory/views is absent (overridable with LAVATORY_MCP=1) and enables it when views exist. Separately, consumer harnesses must never append Lavatory rules onto a pre-existing foreign AGENTS.md when .lavatory/ is absent.

**Recheck**: DSH doctor JSON should report mcp-agent-lavatory-mcp as disabled by default when views are absent and enabled when views are present.

## Windows Deletes Fail on Open SQLite Handles (`windows-sqlite-lock-watchout` · `storage` · negative)

> Never keep a persistent SQLite connection open across idle MCP or CLI calls on Windows.

Unlike POSIX systems, Windows rejects deleting or moving a directory containing an open database handle (especially alongside WAL/SHM files). Every engine operation opens SQLite locally, runs synchronously, closes it before returning, and uses DELETE journal mode; no connection is kept across idle MCP or CLI calls.

**Recheck**: Deleting .lavatory/ immediately after an MCP full-mode cycle on Windows, while the server remains alive, should succeed without lock errors.

## Git-Tracked Private Store Risk (`git-private-boundary-watchout` · `privacy` · negative)

> Never rely on .gitignore alone: tracked private files or negation rules fail init, and committed private data can leak.

`init` checks whether `.lavatory/` is ignored. If private files are already tracked by Git, explicit negation rules re-include `.lavatory/`, or the ignore rule cannot be written, `init` returns `ok:false` with `code:GIT_PRIVACY_UNSAFE` and does not create private files or modify an existing library. `.gitignore` is not encryption: manual force-add or commit can still expose private bodies and metadata. `doctor --json` reports only `git_privacy` (`ignored` / `tracked` / `not_ignored` / `not_git` / `unknown`) without project identifiers, paths, bodies, or environment variables. No cloud or concurrent multi-machine sync is promised.

**Recheck**: `doctor --json` should report `git_privacy=ignored` for an initialized ignored project, and repository status should show no tracked `.lavatory/` files.
