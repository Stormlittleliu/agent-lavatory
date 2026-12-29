#!/usr/bin/env node
/**
 * Zero-LLM RC handoff verification script (M8).
 *
 * Exercises an isolated temporary Git repository using ONLY Node.js built-ins
 * and the absolute source CLI path (<repo>/src/cli/cli.mjs):
 *   1. init
 *   2. empty show --json
 *   3. jot "<中文文本>" registration & duplicate call
 *   4. reading .lavatory/HANDOFF.md entry
 *   5. independent process handoff & re-running show --json to verify the card
 *   6. verifying .lavatory/ is ignored and untracked by Git
 *   7. safe cleanup of the temporary directory
 *
 * Never reads private data from the source repository and does not hardcode
 * unpromised JSON fields from command responses.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const CLI_PATH = path.resolve(REPO_ROOT, 'src', 'cli', 'cli.mjs');

const TEMP_PREFIX = 'lav-rc-handoff-';
const FIXTURE_PROJECT = 'rc-handoff-fixture';
const NOTE_TEXT = '验证零模型中文交接记录与去重逻辑';
const CMD_TIMEOUT_MS = 30_000;

function run(cmd, args, { cwd, label }) {
  const result = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    timeout: CMD_TIMEOUT_MS,
    windowsHide: true,
  });
  if (result.error) {
    throw new Error(`${label} failed to spawn: ${result.error.message}`);
  }
  return result;
}

function runGit(args, cwd, label = `git ${args.join(' ')}`) {
  return run('git', args, { cwd, label });
}

function runCli(args, cwd, label = `cli ${args[0] ?? ''}`) {
  return run(process.execPath, [CLI_PATH, ...args], { cwd, label });
}

function parseJsonStrict(raw, label) {
  const trimmed = String(raw ?? '').trim();
  assert.ok(trimmed.length > 0, `${label}: expected JSON stdout, got empty output`);
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    const preview = trimmed.slice(0, 300);
    throw new Error(`${label}: invalid JSON output (${err.message}): ${preview}`);
  }
}

function assertOkJsonIfPresent(result, label) {
  assert.equal(
    result.status,
    0,
    `${label}: expected exit code 0, got ${result.status}\nstderr: ${result.stderr}\nstdout: ${result.stdout}`,
  );
  const trimmed = String(result.stdout ?? '').trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(`${label}: expected valid JSON stdout, got: ${trimmed.slice(0, 300)}`);
  }
  assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed), `${label}: JSON must be an object`);
  assert.equal(parsed.ok, true, `${label}: expected ok === true, got ${JSON.stringify(parsed)}`);
  return parsed;
}

function isSafeTempDir(candidate, baseTmpDir) {
  if (!candidate || typeof candidate !== 'string') return false;
  const resolvedCandidate = path.resolve(candidate);
  const resolvedBase = path.resolve(baseTmpDir);
  const resolvedRepo = path.resolve(REPO_ROOT);

  const normalize = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const normCandidate = normalize(resolvedCandidate);
  const normBase = normalize(resolvedBase);
  const normRepo = normalize(resolvedRepo);

  if (normCandidate === normBase || normCandidate === normRepo) return false;
  const relFromBase = path.relative(normBase, normCandidate);
  if (!relFromBase || relFromBase === '..' || relFromBase.startsWith(`..${path.sep}`) || path.isAbsolute(relFromBase)) {
    return false;
  }
  const baseName = path.basename(resolvedCandidate);
  return baseName.startsWith(TEMP_PREFIX);
}

function cleanupTempDir(dir, baseTmpDir) {
  if (!dir || !existsSync(dir)) return;
  if (!isSafeTempDir(dir, baseTmpDir)) {
    throw new Error(`Refusing to delete unsafe temp path: ${dir}`);
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

function runIndependentHandoffCheck(tempDir) {
  const handoffScript = [
    "import { readFileSync } from 'node:fs';",
    "import { spawnSync } from 'node:child_process';",
    "import path from 'node:path';",
    'const [cliPath, workspace] = process.argv.slice(1);',
    "const handoffText = readFileSync(path.join(workspace, '.lavatory', 'HANDOFF.md'), 'utf8');",
    "const showRes = spawnSync(process.execPath, [cliPath, 'show', '--workspace', workspace, '--json'], {",
    "  cwd: workspace, encoding: 'utf8', timeout: 30000, windowsHide: true,",
    '});',
    'const payload = {',
    '  handoffBytes: Buffer.byteLength(handoffText, "utf8"),',
    '  handoffText,',
    '  showStatus: showRes.status,',
    '  showStdout: showRes.stdout,',
    '  showStderr: showRes.stderr,',
    '  spawnError: showRes.error ? showRes.error.message : null,',
    '};',
    'process.stdout.write(JSON.stringify(payload));',
  ].join('\n');

  const res = run(
    process.execPath,
    ['--input-type=module', '-e', handoffScript, CLI_PATH, tempDir],
    { cwd: tempDir, label: 'independent handoff process' },
  );
  assert.equal(
    res.status,
    0,
    `independent handoff process failed with code ${res.status}\nstderr: ${res.stderr}`,
  );
  return parseJsonStrict(res.stdout, 'independent handoff process');
}

function main() {
  assert.ok(path.isAbsolute(CLI_PATH), `CLI_PATH must be absolute: ${CLI_PATH}`);
  assert.ok(existsSync(CLI_PATH), `CLI source not found at ${CLI_PATH}`);

  const baseTmpDir = path.resolve(tmpdir());
  let tempDir = null;

  try {
    tempDir = mkdtempSync(path.join(baseTmpDir, TEMP_PREFIX));
    assert.ok(isSafeTempDir(tempDir, baseTmpDir), `Unsafe temp directory generated: ${tempDir}`);

    // Minimal synthetic fixture repo — zero reads from source repo private files.
    writeFileSync(
      path.join(tempDir, 'package.json'),
      `${JSON.stringify({ name: FIXTURE_PROJECT, version: '0.1.0', private: true }, null, 2)}\n`,
      'utf8',
    );
    writeFileSync(path.join(tempDir, 'README.md'), `# ${FIXTURE_PROJECT}\n`, 'utf8');

    const gitInit = runGit(['init', '-q'], tempDir, 'git init');
    assert.equal(gitInit.status, 0, `git init failed: ${gitInit.stderr}`);

    // 1. init
    const initRes = runCli(
      ['init', '--workspace', tempDir, '--project', FIXTURE_PROJECT, '--summary', 'RC handoff verification', '--json'],
      tempDir,
      'init',
    );
    assertOkJsonIfPresent(initRes, 'init');
    const handoffPath = path.join(tempDir, '.lavatory', 'HANDOFF.md');
    assert.ok(existsSync(handoffPath), 'init must create .lavatory/HANDOFF.md');
    console.log('[PASS] init');

    // 2. empty show --json
    const emptyShowRes = runCli(['show', '--workspace', tempDir, '--json'], tempDir, 'empty show --json');
    assert.equal(
      emptyShowRes.status,
      0,
      `empty show --json failed with code ${emptyShowRes.status}\nstderr: ${emptyShowRes.stderr}\nstdout: ${emptyShowRes.stdout}`,
    );
    const emptyReport = parseJsonStrict(emptyShowRes.stdout, 'empty show --json');
    assert.equal(emptyReport.ok, true, 'empty show --json: ok must be true');
    assert.ok(Array.isArray(emptyReport.cards), 'empty show --json: cards must be an array');
    assert.equal(emptyReport.cards.length, 0, `empty show --json: expected 0 cards, got ${emptyReport.cards.length}`);
    assert.ok(emptyReport.counts && typeof emptyReport.counts === 'object', 'empty show --json: counts must be an object');
    assert.equal(emptyReport.counts.active, 0, `empty show --json: expected counts.active === 0, got ${emptyReport.counts.active}`);
    console.log('[PASS] empty show --json');

    // 3. jot "<中文文本>" registration & duplicate
    const jotFirst = runCli(['jot', NOTE_TEXT, '--workspace', tempDir, '--json'], tempDir, 'jot (first)');
    assertOkJsonIfPresent(jotFirst, 'jot (first)');

    const jotDup = runCli(['jot', NOTE_TEXT, '--workspace', tempDir, '--json'], tempDir, 'jot (duplicate)');
    assertOkJsonIfPresent(jotDup, 'jot (duplicate)');
    console.log('[PASS] jot registration & duplicate');

    // 4. read HANDOFF.md entry
    const handoffContent = readFileSync(handoffPath, 'utf8');
    assert.ok(handoffContent.trim().length > 0, 'HANDOFF.md must not be empty');
    assert.ok(
      handoffContent.includes(FIXTURE_PROJECT),
      `HANDOFF.md should reference project "${FIXTURE_PROJECT}"`,
    );
    assert.ok(
      handoffContent.includes(NOTE_TEXT),
      `HANDOFF.md should surface the registered Chinese note "${NOTE_TEXT}"`,
    );
    console.log('[PASS] HANDOFF.md entry readable');

    // 5. independent process handoff & re-show confirmation
    const handoffResult = runIndependentHandoffCheck(tempDir);
    assert.equal(handoffResult.spawnError, null, `independent show spawn error: ${handoffResult.spawnError}`);
    assert.equal(
      handoffResult.showStatus,
      0,
      `independent show --json failed with code ${handoffResult.showStatus}\nstderr: ${handoffResult.showStderr}\nstdout: ${handoffResult.showStdout}`,
    );
    assert.ok(handoffResult.handoffBytes > 0, 'independent process read empty HANDOFF.md');
    assert.ok(
      handoffResult.handoffText.includes(NOTE_TEXT),
      'independent process HANDOFF.md missing registered Chinese note',
    );

    const reportAfter = parseJsonStrict(handoffResult.showStdout, 'independent show --json');
    assert.equal(reportAfter.ok, true, 'independent show --json: ok must be true');
    assert.ok(Array.isArray(reportAfter.cards), 'independent show --json: cards must be an array');
    assert.equal(
      reportAfter.cards.length,
      1,
      `expected exactly 1 active card after jot + duplicate, got ${reportAfter.cards.length}`,
    );
    assert.ok(reportAfter.counts && typeof reportAfter.counts === 'object', 'independent show --json: counts must be an object');
    assert.equal(
      reportAfter.counts.active,
      1,
      `expected counts.active === 1 after jot + duplicate, got ${reportAfter.counts.active}`,
    );
    const matchingCard = reportAfter.cards.find((card) => JSON.stringify(card).includes(NOTE_TEXT));
    assert.ok(matchingCard, `re-show did not return a card containing "${NOTE_TEXT}"`);
    console.log('[PASS] independent handoff & re-show confirmed deduplicated card');

    // 6. check git ignore & untracked status
    const ignoreDir = runGit(['check-ignore', '-q', '--no-index', '--', '.lavatory/'], tempDir, 'git check-ignore .lavatory/');
    assert.equal(ignoreDir.status, 0, '.lavatory/ is not ignored by Git');

    const ignoreDb = runGit(
      ['check-ignore', '-q', '--no-index', '--', '.lavatory/.internal/lavatory.sqlite'],
      tempDir,
      'git check-ignore db',
    );
    assert.equal(ignoreDb.status, 0, '.lavatory/.internal/lavatory.sqlite is not ignored by Git');

    const lsFiles = runGit(['ls-files', '--', '.lavatory'], tempDir, 'git ls-files .lavatory');
    assert.equal(lsFiles.status, 0, `git ls-files failed: ${lsFiles.stderr}`);
    assert.equal(lsFiles.stdout.trim(), '', `unexpected tracked files under .lavatory/: ${lsFiles.stdout}`);

    const statusRes = runGit(['status', '--porcelain'], tempDir, 'git status --porcelain');
    assert.equal(statusRes.status, 0, `git status failed: ${statusRes.stderr}`);
    const leaked = statusRes.stdout
      .split(/\r?\n/)
      .filter((line) => line.includes('.lavatory'));
    assert.equal(leaked.length, 0, `git status leaked .lavatory entries: ${leaked.join('; ')}`);
    console.log('[PASS] git ignore verified');

    console.log('[OK] RC handoff verification passed.');
  } finally {
    cleanupTempDir(tempDir, baseTmpDir);
  }
}

try {
  main();
} catch (err) {
  console.error(`[FAIL] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
