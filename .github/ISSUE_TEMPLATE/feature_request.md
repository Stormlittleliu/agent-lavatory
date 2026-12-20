---
name: Feature request
about: Suggest a new capability or improvement for agent-lavatory
title: "[Feature] "
labels: enhancement
---

## Problem

What problem are you trying to solve? Who is affected, and when does it occur?

## Proposed Behavior

Describe the behavior you would like, including example commands or flows if
helpful. How does it fit the local-first, opt-in, preview-first design?

## Compatibility Impact

- Does this require changes to existing CLI flags, MCP tools, storage schema, or
  backup format?
- Would existing `.lavatory/` data remain readable, or is a migration needed?
- Any impact on supported platforms or Node.js `>= 24`?

## Privacy and Security Impact

- Does this change local-only storage, telemetry, or any network behavior?
- Does it introduce new data that could be logged, shared, exported, or included
  in diagnostics? How should secrets/paths be redacted?
- Does it require new filesystem access, and are symlink/path-escape guards
  preserved?

## Alternatives Considered

What other approaches did you consider, and why might they be worse?
