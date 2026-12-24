/**
 * DSH/Cordis native plugin entry placeholder for Agent Lavatory v0.3.
 *
 * The full two-plugin DSH split (`reader` + `maintainer`) is scheduled for
 * v0.3 Phase 2. This Phase 1 entry keeps `plugin/dsh-bundle.patch.yml` and
 * `exports["./dsh-plugin"]` valid without referencing removed v0.2 modules.
 */

export const name = 'mcp-agent-lavatory';
export const inject = [];

export function apply(_ctx, _config = {}) {
  let disposed = false;
  return () => {
    disposed = true;
  };
}

export default { name, inject, apply };
