import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  TEST_GROUPS,
  discoverTestFiles,
  parseArgs,
  selectTestFiles,
  validateGroups,
} from "./test-groups.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT_PATH = path.join(REPO_ROOT, "scripts", "test-groups.mjs");

function runScript(args) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    shell: false,
  });
}

test("repository TEST_GROUPS matches test/**/*.test.mjs with no gaps, duplicates, or missing files", () => {
  const discovered = discoverTestFiles(REPO_ROOT);
  const errors = validateGroups(TEST_GROUPS, discovered);
  assert.deepEqual(errors, []);
  assert.equal(selectTestFiles(["full"]).length, discovered.length);
});

test("validateGroups detects unassigned, duplicate, and missing entries", () => {
  const sample = {
    S: ["a.test.mjs"],
    A: ["b.test.mjs"],
    B: [],
    C: [],
    D: [],
    R: [],
  };

  assert.deepEqual(validateGroups(sample, ["a.test.mjs", "b.test.mjs"]), []);

  const unassigned = validateGroups(sample, ["a.test.mjs", "b.test.mjs", "extra.test.mjs"]);
  assert.ok(unassigned.some((e) => e.includes("Unassigned") && e.includes("extra.test.mjs")));

  const missing = validateGroups(sample, ["a.test.mjs"]);
  assert.ok(missing.some((e) => e.includes("Missing") && e.includes("b.test.mjs")));

  const dupCross = validateGroups({ ...sample, B: ["a.test.mjs"] }, ["a.test.mjs", "b.test.mjs"]);
  assert.ok(dupCross.some((e) => e.includes("Duplicate") && e.includes("a.test.mjs")));

  const dupSame = validateGroups({ ...sample, S: ["a.test.mjs", "a.test.mjs"] }, [
    "a.test.mjs",
    "b.test.mjs",
  ]);
  assert.ok(dupSame.some((e) => e.includes("Duplicate") && e.includes("a.test.mjs")));
});

test("parseArgs and selectTestFiles reject empty, unknown, lowercase, and X selectors", () => {
  assert.throws(() => parseArgs([]), /Missing group selector/);
  assert.throws(() => parseArgs(["--list"]), /Missing group selector/);
  assert.throws(() => parseArgs(["--unknown"]), /Unknown flag/);

  assert.throws(() => selectTestFiles([]), /Missing group selector/);
  assert.throws(() => selectTestFiles(["X"]), /Unknown group selector/);
  assert.throws(() => selectTestFiles(["s"]), /Unknown group selector/);
  assert.throws(() => selectTestFiles(["ci", "A"]), /Unknown group selector/);
  assert.throws(() => selectTestFiles(["full", "R"]), /Unknown group selector/);
  assert.throws(() => selectTestFiles(["NOPE"]), /Unknown group selector/);
});

test("uppercase tier combinations union and deduplicate deterministically", () => {
  const combined = selectTestFiles(["S", "A", "S", "D"]);
  const expected = [...new Set([...TEST_GROUPS.S, ...TEST_GROUPS.A, ...TEST_GROUPS.D])].sort();
  assert.deepEqual(combined, expected);

  const bcdr = selectTestFiles(["B", "C", "D", "R"]);
  const expectedBcdr = [
    ...new Set([...TEST_GROUPS.B, ...TEST_GROUPS.C, ...TEST_GROUPS.D, ...TEST_GROUPS.R]),
  ].sort();
  assert.deepEqual(bcdr, expectedBcdr);
});

test("ci policy selects all S, A, D and only hosts/ files from B", () => {
  const ciFiles = selectTestFiles(["ci"]);
  const bHosts = TEST_GROUPS.B.filter((f) => f.startsWith("hosts/"));
  const bNonHosts = TEST_GROUPS.B.filter((f) => !f.startsWith("hosts/"));
  const expected = [...new Set([...TEST_GROUPS.S, ...TEST_GROUPS.A, ...TEST_GROUPS.D, ...bHosts])].sort();

  assert.deepEqual(ciFiles, expected);
  assert.ok(bHosts.length > 0);
  assert.ok(bNonHosts.length > 0);
  for (const file of bNonHosts) {
    assert.ok(!ciFiles.includes(file), `ci must exclude non-hosts B file: ${file}`);
  }
  for (const file of [...TEST_GROUPS.C, ...TEST_GROUPS.R]) {
    assert.ok(!ciFiles.includes(file), `ci must exclude C/R file: ${file}`);
  }
});

test("full policy selects every group including R", () => {
  const fullFiles = selectTestFiles(["full"]);
  const all = [
    ...TEST_GROUPS.S,
    ...TEST_GROUPS.A,
    ...TEST_GROUPS.B,
    ...TEST_GROUPS.C,
    ...TEST_GROUPS.D,
    ...TEST_GROUPS.R,
  ].sort();
  assert.deepEqual(fullFiles, all);
  for (const file of TEST_GROUPS.R) {
    assert.ok(fullFiles.includes(file));
  }
});

test("CLI supports --list without running tests and fails non-zero on invalid args", () => {
  const emptyRes = runScript([]);
  assert.notEqual(emptyRes.status, 0);

  const xRes = runScript(["X", "--list"]);
  assert.notEqual(xRes.status, 0);

  const ciRes = runScript(["ci", "--list"]);
  assert.equal(ciRes.status, 0, ciRes.stderr);
  const ciLines = ciRes.stdout.trim().split(/\r?\n/).filter(Boolean);
  assert.equal(ciLines.length, selectTestFiles(["ci"]).length);
  assert.ok(ciLines.every((line) => line.startsWith("test/") && line.endsWith(".test.mjs")));

  const fullRes = runScript(["full", "--list"]);
  assert.equal(fullRes.status, 0, fullRes.stderr);
  const fullLines = fullRes.stdout.trim().split(/\r?\n/).filter(Boolean);
  assert.equal(fullLines.length, selectTestFiles(["full"]).length);
});
