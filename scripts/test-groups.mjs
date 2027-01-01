import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Single source of truth for file-level test groups (orthogonal to module ownership).
// Valid tier keys: S, A, B, C, D, R. X is a runtime status, not a group tier.
export const TEST_GROUPS = {
  R: [
    "bench/bench.test.mjs",
    "bench/compare-passive.test.mjs",
    "bench/index-pilot.test.mjs",
    "bench/index-run.test.mjs",
    "bench/passive-evidence.test.mjs",
    "bench/passive-replay.test.mjs",
    "bench/policy-diff.test.mjs",
    "bench/step-window.test.mjs",
  ],
  A: [
    "cli/cli.test.mjs",
    "cli/features.test.mjs",
    "cli/install-host.test.mjs",
    "cli/jot.test.mjs",
    "cli/rc-release.test.mjs",
    "cli/setup.test.mjs",
    "cli/show-files.test.mjs",
    "cli/show-observability.test.mjs",
    "cli/show-open.test.mjs",
    "cli/show.test.mjs",
    "cli/verify-codex-install.test.mjs",
    "core/focus-stamp.test.mjs",
    "core/handoff-domains.test.mjs",
    "core/handoff-recent.test.mjs",
    "core/lav-engine.test.mjs",
    "core/product-boundary.test.mjs",
    "core/rc-boundaries.test.mjs",
    "core/rc-budget.test.mjs",
    "core/rc-privacy.test.mjs",
    "core/rc-public-lint.test.mjs",
    "core/release-downgrade.test.mjs",
    "core/upgrade-guard.test.mjs",
    "e2e/degradation.test.mjs",
    "hooks/md-nudge.test.mjs",
    "hosts/consumption-scope.test.mjs",
    "hosts/dsh-lazy.test.mjs",
    "hosts/dsh-patch.test.mjs",
    "hosts/dsh-release.test.mjs",
    "hosts/module-charter.test.mjs",
    "hosts/passive-dsh.test.mjs",
    "hosts/passive-refresh.test.mjs",
    "hosts/passive-snapshot.test.mjs",
    "mcp/client-root.test.mjs",
    "restaurant/promote.test.mjs",
    "ci/fts5-unavailable.test.mjs",
  ],
  B: [
    "cli/show-insights.test.mjs",
    "cli/show-review.test.mjs",
    "hosts/codex-paths.test.mjs",
    "hosts/hit-notice.test.mjs",
    "hosts/passive-contract.test.mjs",
    "hosts/passive-core.test.mjs",
    "hosts/passive-match.test.mjs",
    "hosts/passive-policy.test.mjs",
    "hosts/passive-protocol.test.mjs",
    "hosts/passive-timing.test.mjs",
  ],
  S: [
    "core/maintenance.test.mjs",
    "core/rc-init.test.mjs",
    "core/rc-projection.test.mjs",
    "hosts/dsh-prefetch.test.mjs",
    "hosts/feature-settings.test.mjs",
    "mcp/mcp.test.mjs",
  ],
  C: [
    "cli/receipts.test.mjs",
  ],
  D: [
    "hosts/plugin-manifests.test.mjs",
  ],
};

export const TIER_KEYS = ["S", "A", "B", "C", "D", "R"];

function normalizeRel(p) {
  return p.split(path.sep).join("/").replaceAll("\\", "/");
}

export function discoverTestFiles(repoRoot = REPO_ROOT) {
  const testDir = path.join(repoRoot, "test");
  const files = fs
    .globSync("**/*.test.mjs", { cwd: testDir })
    .map(normalizeRel)
    .sort();
  return files;
}

export function validateGroups(groups = TEST_GROUPS, discovered = discoverTestFiles()) {
  const errors = [];
  const seen = new Map();

  for (const key of Object.keys(groups)) {
    if (!TIER_KEYS.includes(key)) {
      errors.push(`Unknown tier key in group table: ${key}`);
    }
  }

  for (const [tier, entries] of Object.entries(groups)) {
    if (!Array.isArray(entries)) {
      errors.push(`Tier ${tier} must be an array`);
      continue;
    }
    for (const raw of entries) {
      const file = normalizeRel(raw);
      if (seen.has(file)) {
        errors.push(`Duplicate test file "${file}" in tiers ${seen.get(file)} and ${tier}`);
      } else {
        seen.set(file, tier);
      }
    }
  }

  const discoveredSet = new Set(discovered.map(normalizeRel));

  for (const file of discoveredSet) {
    if (!seen.has(file)) {
      errors.push(`Unassigned test file: ${file}`);
    }
  }

  for (const [file, tier] of seen.entries()) {
    if (!discoveredSet.has(file)) {
      errors.push(`Missing test file listed in tier ${tier}: ${file}`);
    }
  }

  return errors;
}

export function parseArgs(argv) {
  let list = false;
  const selectors = [];

  for (const arg of argv) {
    if (arg === "--list") {
      list = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      selectors.push(arg);
    }
  }

  if (selectors.length === 0) {
    throw new Error(
      `Missing group selector. Use uppercase tiers (${TIER_KEYS.join(" ")}), "ci", or "full".`,
    );
  }

  return { list, selectors };
}

export function selectTestFiles(selectors, groups = TEST_GROUPS) {
  if (!Array.isArray(selectors) || selectors.length === 0) {
    throw new Error(
      `Missing group selector. Use uppercase tiers (${TIER_KEYS.join(" ")}), "ci", or "full".`,
    );
  }

  const selected = new Set();

  if (selectors.length === 1 && selectors[0] === "ci") {
    for (const tier of ["S", "A", "D"]) {
      for (const file of groups[tier] ?? []) selected.add(normalizeRel(file));
    }
    for (const file of groups.B ?? []) {
      const rel = normalizeRel(file);
      if (rel.startsWith("hosts/")) selected.add(rel);
    }
    return [...selected].sort();
  }

  if (selectors.length === 1 && selectors[0] === "full") {
    for (const tier of TIER_KEYS) {
      for (const file of groups[tier] ?? []) selected.add(normalizeRel(file));
    }
    return [...selected].sort();
  }

  for (const token of selectors) {
    if (!TIER_KEYS.includes(token)) {
      throw new Error(
        `Unknown group selector: "${token}". Expected uppercase tier (${TIER_KEYS.join(", ")}), standalone "ci", or standalone "full".`,
      );
    }
    for (const file of groups[token] ?? []) {
      selected.add(normalizeRel(file));
    }
  }

  return [...selected].sort();
}

export function runCli(argv = process.argv.slice(2), repoRoot = REPO_ROOT) {
  const { list, selectors } = parseArgs(argv);
  const discovered = discoverTestFiles(repoRoot);
  const validationErrors = validateGroups(TEST_GROUPS, discovered);

  if (validationErrors.length > 0) {
    console.error("Test group validation failed:");
    for (const err of validationErrors) {
      console.error(`  - ${err}`);
    }
    return 1;
  }

  const relFiles = selectTestFiles(selectors, TEST_GROUPS);
  const fullPaths = relFiles.map((file) => `test/${file}`);

  if (list) {
    for (const file of fullPaths) {
      console.log(file);
    }
    return 0;
  }

  const result = spawnSync(process.execPath, ["--test", ...fullPaths], {
    cwd: repoRoot,
    stdio: "inherit",
    shell: false,
  });

  if (result.error) {
    console.error(result.error.message);
    return 1;
  }
  if (result.signal) {
    process.kill(process.pid, result.signal);
    return 1;
  }
  return result.status ?? 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    process.exitCode = runCli();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
