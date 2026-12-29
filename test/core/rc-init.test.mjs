import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA_VERSION,
  ENGINE_VERSION,
  initWorkspace,
  saveCard,
  setFocus,
  readMap,
  readCards,
} from '../../src/core/lav-engine.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINE_PATH = path.join(REPO_ROOT, 'src', 'core', 'lav-engine.mjs');
const CLI_PATH = path.join(REPO_ROOT, 'src', 'cli', 'cli.mjs');
const LAUNCHER_PATH = path.join(REPO_ROOT, 'src', 'mcp', 'launcher.mjs');

function makeTempDir(prefix = 'lav-rc-init-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function assertNoTempOrLockFiles(workspace) {
  const dirs = [
    path.join(workspace, '.lavatory'),
    path.join(workspace, '.lavatory', '.internal'),
    path.join(workspace, '.lavatory', 'tools'),
  ];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      assert.equal(
        /(?:\.tmp\b|\.tmp-|lock)/i.test(name),
        false,
        `Unexpected leftover temp/lock entry "${name}" in ${dir}`,
      );
    }
  }
}

function runNodeSync(scriptPath, args, cwd) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function runNodeAsync(scriptPath, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (status, signal) => {
      resolve({ status, signal, stdout, stderr });
    });
  });
}

function parseJsonOutput(res, label) {
  assert.ok(res.stdout && res.stdout.trim().length > 0, `${label}: expected JSON stdout, stderr=${res.stderr}`);
  try {
    return JSON.parse(res.stdout);
  } catch (err) {
    assert.fail(`${label}: failed to parse JSON stdout (${err.message}): ${res.stdout}`);
  }
}

test('init --force replaces older built-in engine cleanly, keeps shim working, preserves cards, and leaves no temp/lock files', () => {
  const dir = makeTempDir('lav-rc-init-replace-');
  try {
    const initRes = initWorkspace({
      workspace: dir,
      projectId: 'rc-init-demo',
      projectSummary: 'RC init atomic replace test',
      domains: { core: 'Core domain' },
    });
    assert.equal(initRes.ok, true);
    assert.equal(initRes.schema_version, SCHEMA_VERSION);

    const cardRes = saveCard({
      workspace: dir,
      key: 'rc-keep',
      category: 'concept',
      domain: 'core',
      title: 'Keep across force init',
      summary: 'Existing card must survive init --force.',
      body: 'Data integrity check for forced engine replacement.',
      expectedVersion: 0,
    });
    assert.equal(cardRes.ok, true);

    const focusRes = setFocus({
      workspace: dir,
      summary: 'Verify init --force replacement',
      nextSteps: ['Check engine bytes', 'Check shim'],
    });
    assert.equal(focusRes.ok, true);

    const internalPath = path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs');
    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const olderEngine = `export const ENGINE_VERSION = '0.3.0';\n// older-engine-sentinel\n`;
    fs.writeFileSync(internalPath, olderEngine, 'utf8');

    const forceRes = runNodeSync(CLI_PATH, ['init', '--workspace', dir, '--force', '--json'], dir);
    assert.equal(forceRes.status, 0, forceRes.stderr);
    const forceJson = parseJsonOutput(forceRes, 'init --force');
    assert.equal(forceJson.ok, true);
    assert.equal(forceJson.schema_version, SCHEMA_VERSION);

    // Built-in engine matches current source verbatim.
    assert.equal(fs.readFileSync(internalPath, 'utf8'), fs.readFileSync(ENGINE_PATH, 'utf8'));

    // Thin shim is intact and functional.
    const shim = fs.readFileSync(shimPath, 'utf8');
    assert.ok(Buffer.byteLength(shim, 'utf8') <= 250, `Expected thin shim <=250B, got ${Buffer.byteLength(shim, 'utf8')}`);
    assert.ok(shim.includes('../.internal/lav-engine.mjs'));

    const mapCli = runNodeSync(shimPath, ['map', '--json'], dir);
    assert.equal(mapCli.status, 0, mapCli.stderr);
    const mapJson = parseJsonOutput(mapCli, 'shim map');
    assert.equal(mapJson.ok, true);
    assert.equal(mapJson.project.project_id, 'rc-init-demo');
    assert.equal(mapJson.focus.summary, 'Verify init --force replacement');

    const cardRead = readCards({ workspace: dir, keys: ['rc-keep'] });
    assert.equal(cardRead.ok, true);
    assert.equal(cardRead.cards[0].title, 'Keep across force init');

    assertNoTempOrLockFiles(dir);

    // Windows-safe immediate cleanup verifies no dangling handles remain.
    fs.rmSync(path.join(dir, '.lavatory'), { recursive: true, force: true });
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repeated init and init --force are idempotent and preserve metadata and .gitignore', () => {
  const dir = makeTempDir('lav-rc-init-repeat-');
  try {
    const r1 = runNodeSync(
      CLI_PATH,
      ['init', '--workspace', dir, '--project', 'repeat-demo', '--summary', 'Repeat summary', '--domain', 'ops:Operations', '--json'],
      dir,
    );
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(parseJsonOutput(r1, 'init #1').ok, true);
    assertNoTempOrLockFiles(dir);

    const r2 = runNodeSync(CLI_PATH, ['init', '--workspace', dir, '--json'], dir);
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(parseJsonOutput(r2, 'init #2').ok, true);
    assertNoTempOrLockFiles(dir);

    const r3 = runNodeSync(CLI_PATH, ['init', '--workspace', dir, '--force', '--json'], dir);
    assert.equal(r3.status, 0, r3.stderr);
    assert.equal(parseJsonOutput(r3, 'init #3 --force').ok, true);
    assertNoTempOrLockFiles(dir);

    const r4 = initWorkspace({ workspace: dir, force: true });
    assert.equal(r4.ok, true);
    assert.equal(r4.created.gitignore_updated, false);
    assertNoTempOrLockFiles(dir);

    const gi = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
    assert.equal(gi.match(/\.lavatory\//g)?.length, 1);

    const map = readMap({ workspace: dir });
    assert.equal(map.ok, true);
    assert.equal(map.project.project_id, 'repeat-demo');
    assert.equal(map.project.project_summary, 'Repeat summary');
    assert.equal(map.project.domains.ops, 'Operations');

    const internalPath = path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs');
    assert.equal(fs.readFileSync(internalPath, 'utf8'), fs.readFileSync(ENGINE_PATH, 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('concurrent init and init --force processes leave valid workspace and release locks cleanly', async () => {
  const dir = makeTempDir('lav-rc-init-concurrent-');
  try {
    // Seed an older engine so concurrent invocations race on upgrading/replacing it.
    const internalPath = path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs');
    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const seeded = initWorkspace({ workspace: dir, projectId: 'concurrent-demo' });
    assert.equal(seeded.ok, true);
    fs.writeFileSync(internalPath, `export const ENGINE_VERSION = '0.3.0';\n// race-seed\n`, 'utf8');

    const results = await Promise.all([
      runNodeAsync(CLI_PATH, ['init', '--workspace', dir, '--force', '--json'], dir),
      runNodeAsync(CLI_PATH, ['init', '--workspace', dir, '--force', '--json'], dir),
      runNodeAsync(CLI_PATH, ['init', '--workspace', dir, '--json'], dir),
      runNodeAsync(CLI_PATH, ['init', '--workspace', dir, '--force', '--json'], dir),
    ]);

    let successes = 0;
    for (const [idx, res] of results.entries()) {
      assert.equal(res.signal, null, `concurrent init #${idx + 1} terminated by signal ${res.signal}`);
      const payload = parseJsonOutput(res, `concurrent init #${idx + 1}`);
      if (res.status === 0) {
        assert.equal(payload.ok, true, `concurrent init #${idx + 1} exited 0 but ok!==true`);
        successes += 1;
      } else {
        assert.equal(payload.ok, false, `concurrent init #${idx + 1} exited ${res.status} but ok!==false`);
        assert.equal(typeof payload.code, 'string');
        assert.ok(payload.code.length > 0, `concurrent init #${idx + 1} missing error code`);
      }
    }
    assert.ok(successes >= 1, 'Expected at least one concurrent init invocation to succeed');

    // Any lock acquired during concurrency must now be released.
    assertNoTempOrLockFiles(dir);
    const followUp = initWorkspace({ workspace: dir, force: true });
    assert.equal(followUp.ok, true);
    assertNoTempOrLockFiles(dir);

    assert.equal(fs.readFileSync(internalPath, 'utf8'), fs.readFileSync(ENGINE_PATH, 'utf8'));

    const mapCli = runNodeSync(shimPath, ['map', '--json'], dir);
    assert.equal(mapCli.status, 0, mapCli.stderr);
    const mapJson = parseJsonOutput(mapCli, 'post-concurrent shim map');
    assert.equal(mapJson.ok, true);
    assert.equal(mapJson.project.project_id, 'concurrent-demo');

    fs.rmSync(path.join(dir, '.lavatory'), { recursive: true, force: true });
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init --force blocks downgrade against newer engine without destroying files or leaving locks', () => {
  const dir = makeTempDir('lav-rc-init-downgrade-');
  try {
    const seeded = initWorkspace({ workspace: dir, projectId: 'downgrade-demo', domains: { core: 'Core' } });
    assert.equal(seeded.ok, true);

    const saved = saveCard({
      workspace: dir,
      key: 'keep-card',
      category: 'decision',
      domain: 'core',
      title: 'Preserve on downgrade block',
      summary: 'Downgrade refusal must leave store intact.',
      body: 'No card loss allowed when refusing downgrade.',
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true);

    const internalPath = path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs');
    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const newerEngine = `export const ENGINE_VERSION = '99.0.0';\n// newer-engine-sentinel\n`;
    const originalShim = fs.readFileSync(shimPath, 'utf8');
    fs.writeFileSync(internalPath, newerEngine, 'utf8');

    const res = runNodeSync(CLI_PATH, ['init', '--workspace', dir, '--force', '--json'], dir);
    assert.notEqual(res.status, 0);
    const payload = parseJsonOutput(res, 'downgrade init --force');
    assert.equal(payload.ok, false);
    assert.equal(payload.code, 'ENGINE_DOWNGRADE_BLOCKED');

    assert.equal(fs.readFileSync(internalPath, 'utf8'), newerEngine);
    assert.equal(fs.readFileSync(shimPath, 'utf8'), originalShim);
    assert.equal(readCards({ workspace: dir, keys: ['keep-card'] }).ok, true);
    assertNoTempOrLockFiles(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init --force refuses unknown ENGINE_VERSION and customized shim without corrupting files or leaving locks', () => {
  const dir = makeTempDir('lav-rc-init-unknown-');
  try {
    const seeded = initWorkspace({ workspace: dir, projectId: 'unknown-ver-demo' });
    assert.equal(seeded.ok, true);

    const internalPath = path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs');
    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const originalInternal = fs.readFileSync(internalPath, 'utf8');
    const originalShim = fs.readFileSync(shimPath, 'utf8');

    // Case 1: unknown/unparseable ENGINE_VERSION in internal engine.
    const unknownEngine = `export const ENGINE_VERSION = 'not-a-semver';\n// custom-engine-sentinel\n`;
    fs.writeFileSync(internalPath, unknownEngine, 'utf8');
    const unknownRes = initWorkspace({ workspace: dir, force: true });
    assert.equal(unknownRes.ok, false);
    assert.equal(unknownRes.code, 'ENGINE_VERSION_UNKNOWN');
    assert.equal(fs.readFileSync(internalPath, 'utf8'), unknownEngine);
    assert.equal(fs.readFileSync(shimPath, 'utf8'), originalShim);
    assertNoTempOrLockFiles(dir);

    // Case 2: customized shim must not be overwritten even with --force.
    fs.writeFileSync(internalPath, originalInternal, 'utf8');
    const customShim = `#!/usr/bin/env node\n// custom-shim-sentinel\nimport { runEngineCli } from '../.internal/lav-engine.mjs';\nprocess.exitCode = runEngineCli(process.argv.slice(2));\n`;
    fs.writeFileSync(shimPath, customShim, 'utf8');
    const shimRes = runNodeSync(CLI_PATH, ['init', '--workspace', dir, '--force', '--json'], dir);
    assert.notEqual(shimRes.status, 0);
    const shimPayload = parseJsonOutput(shimRes, 'customized shim init --force');
    assert.equal(shimPayload.ok, false);
    assert.equal(shimPayload.code, 'ENGINE_SHIM_CUSTOMIZED');
    assert.equal(fs.readFileSync(shimPath, 'utf8'), customShim);
    assertNoTempOrLockFiles(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('launcher entry routes init --force cleanly and releases locks', () => {
  const dir = makeTempDir('lav-rc-init-launcher-');
  try {
    const res = runNodeSync(LAUNCHER_PATH, ['init', '--workspace', dir, '--force', '--json'], dir);
    assert.equal(res.status, 0, res.stderr);
    const payload = parseJsonOutput(res, 'launcher init --force');
    assert.equal(payload.ok, true);
    assert.equal(payload.schema_version, SCHEMA_VERSION);

    const internalPath = path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs');
    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    assert.equal(fs.readFileSync(internalPath, 'utf8'), fs.readFileSync(ENGINE_PATH, 'utf8'));

    const inspectRes = runNodeSync(shimPath, ['inspect', '--json'], dir);
    assert.equal(inspectRes.status, 0, inspectRes.stderr);
    const inspectJson = parseJsonOutput(inspectRes, 'launcher-created shim inspect');
    assert.equal(inspectJson.ok, true);
    assert.equal(inspectJson.engine_version, ENGINE_VERSION);

    assertNoTempOrLockFiles(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init --force returns retryable INIT_LOCK_BUSY for dead-PID lock without altering lock or overwriting data, then succeeds after manual cleanup', () => {
  const dir = makeTempDir('lav-rc-init-dead-lock-');
  try {
    const seeded = initWorkspace({
      workspace: dir,
      projectId: 'dead-lock-demo',
      domains: { core: 'Core' },
    });
    assert.equal(seeded.ok, true);

    const saved = saveCard({
      workspace: dir,
      key: 'lock-keep',
      category: 'decision',
      domain: 'core',
      title: 'Preserve on dead-PID lock',
      summary: 'Existing card must survive INIT_LOCK_BUSY.',
      body: 'Dead-PID lock must not be auto-removed or overwrite old data.',
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true);

    const internalPath = path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs');
    const lockPath = path.join(dir, '.lavatory', '.init.lock');
    const olderEngine = `export const ENGINE_VERSION = '0.3.0';\n// dead-lock-sentinel\n`;
    fs.writeFileSync(internalPath, olderEngine, 'utf8');

    const oldTs = Date.now() - 10 * 60 * 1000;
    const rawLock = JSON.stringify({
      pid: 9999999,
      token: 'fake-dead-pid-token',
      ts: oldTs,
      created_at: new Date(oldTs).toISOString(),
    });
    fs.writeFileSync(lockPath, rawLock, 'utf8');
    const oldTime = new Date(oldTs);
    fs.utimesSync(lockPath, oldTime, oldTime);

    const busyRes = runNodeSync(CLI_PATH, ['init', '--workspace', dir, '--force', '--json'], dir);
    assert.notEqual(busyRes.status, 0);
    const busyPayload = parseJsonOutput(busyRes, 'dead-PID lock init --force');
    assert.equal(busyPayload.ok, false);
    assert.equal(busyPayload.code, 'INIT_LOCK_BUSY');
    assert.equal(busyPayload.retryable, true);
    assert.equal(busyPayload.lock_path, '.lavatory/.init.lock');

    assert.equal(fs.readFileSync(lockPath, 'utf8'), rawLock);
    assert.equal(fs.readFileSync(internalPath, 'utf8'), olderEngine);
    const duringCard = readCards({ workspace: dir, keys: ['lock-keep'] });
    assert.equal(duringCard.ok, true);
    assert.equal(duringCard.cards[0].title, 'Preserve on dead-PID lock');

    fs.rmSync(lockPath);

    const retryRes = runNodeSync(CLI_PATH, ['init', '--workspace', dir, '--force', '--json'], dir);
    assert.equal(retryRes.status, 0, retryRes.stderr);
    const retryPayload = parseJsonOutput(retryRes, 'dead-PID lock retry init --force');
    assert.equal(retryPayload.ok, true);
    assert.equal(retryPayload.schema_version, SCHEMA_VERSION);

    assert.equal(fs.readFileSync(internalPath, 'utf8'), fs.readFileSync(ENGINE_PATH, 'utf8'));
    const afterCard = readCards({ workspace: dir, keys: ['lock-keep'] });
    assert.equal(afterCard.ok, true);
    assert.equal(afterCard.cards[0].title, 'Preserve on dead-PID lock');
    assertNoTempOrLockFiles(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init --force returns retryable INIT_LOCK_BUSY for old corrupted lock without altering lock or overwriting data, then succeeds after manual cleanup', () => {
  const dir = makeTempDir('lav-rc-init-corrupt-lock-');
  try {
    const seeded = initWorkspace({
      workspace: dir,
      projectId: 'corrupt-lock-demo',
      domains: { core: 'Core' },
    });
    assert.equal(seeded.ok, true);

    const saved = saveCard({
      workspace: dir,
      key: 'lock-keep',
      category: 'decision',
      domain: 'core',
      title: 'Preserve on corrupted lock',
      summary: 'Existing card must survive INIT_LOCK_BUSY.',
      body: 'Corrupted lock must not be auto-removed or overwrite old data.',
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true);

    const internalPath = path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs');
    const lockPath = path.join(dir, '.lavatory', '.init.lock');
    const olderEngine = `export const ENGINE_VERSION = '0.3.0';\n// corrupt-lock-sentinel\n`;
    fs.writeFileSync(internalPath, olderEngine, 'utf8');

    const rawLock = '{corrupted-init-lock-not-json\n';
    fs.writeFileSync(lockPath, rawLock, 'utf8');
    const oldTime = new Date(Date.now() - 10 * 60 * 1000);
    fs.utimesSync(lockPath, oldTime, oldTime);

    const busyRes = runNodeSync(CLI_PATH, ['init', '--workspace', dir, '--force', '--json'], dir);
    assert.notEqual(busyRes.status, 0);
    const busyPayload = parseJsonOutput(busyRes, 'corrupted lock init --force');
    assert.equal(busyPayload.ok, false);
    assert.equal(busyPayload.code, 'INIT_LOCK_BUSY');
    assert.equal(busyPayload.retryable, true);
    assert.equal(busyPayload.lock_path, '.lavatory/.init.lock');

    assert.equal(fs.readFileSync(lockPath, 'utf8'), rawLock);
    assert.equal(fs.readFileSync(internalPath, 'utf8'), olderEngine);
    const duringCard = readCards({ workspace: dir, keys: ['lock-keep'] });
    assert.equal(duringCard.ok, true);
    assert.equal(duringCard.cards[0].title, 'Preserve on corrupted lock');

    fs.rmSync(lockPath);

    const retryRes = runNodeSync(CLI_PATH, ['init', '--workspace', dir, '--force', '--json'], dir);
    assert.equal(retryRes.status, 0, retryRes.stderr);
    const retryPayload = parseJsonOutput(retryRes, 'corrupted lock retry init --force');
    assert.equal(retryPayload.ok, true);
    assert.equal(retryPayload.schema_version, SCHEMA_VERSION);

    assert.equal(fs.readFileSync(internalPath, 'utf8'), fs.readFileSync(ENGINE_PATH, 'utf8'));
    const afterCard = readCards({ workspace: dir, keys: ['lock-keep'] });
    assert.equal(afterCard.ok, true);
    assert.equal(afterCard.cards[0].title, 'Preserve on corrupted lock');
    assertNoTempOrLockFiles(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
