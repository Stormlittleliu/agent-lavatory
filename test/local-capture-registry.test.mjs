import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initLocalProject } from '../src/core/local-project.mjs';
import { captureLocal } from '../src/capture/local-capture.mjs';
import {
  REGISTRY_FILE,
  disableLocalCapture,
  enableLocalCapture,
  isLocalCaptureRegistered,
  listLocalCapture,
  readCaptureRegistry,
} from '../src/capture/local-capture-registry.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';
import { runAntigravityHook } from '../antigravity-residue-hook.mjs';
import { runClaudeHook } from '../claude-residue-hook.mjs';
import { runCodexHook } from '../codex-residue-hook.mjs';
import { apply as applyDshPlugin } from '../dsh-plugin.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'cli.mjs');
const DENIED = { ok: false, code: 'CAPTURE_DENIED' };

function makeTempRoot(t, prefix = 'lavatory-reg-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup after SQLite stores close.
    }
  });
  return dir;
}

function cleanEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

function runCli(args, { cwd, env }) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
}

function envelope(root, overrides = {}) {
  return {
    host: 'codex',
    session_id: 'reg-sess-1',
    event_type: 'UserPromptSubmit',
    cwd: root,
    payload: { prompt: 'hello registry' },
    occurred_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function readHostSession(dataDir, host, sessionId) {
  const store = openResidueStore({ dataDir });
  try {
    return store.readSession({ host, session_id: sessionId, limit: 20 });
  } finally {
    store.close();
  }
}

test('lavatory capture enable, list, disable, and status CLI lifecycle with stale root cleanup', (t) => {
  const base = makeTempRoot(t);
  const userHome = path.join(base, 'user-home');
  const projA = path.join(base, 'proj-a');
  const projB = path.join(base, 'proj-b');
  const projStale = path.join(base, 'proj-stale');
  const uninitialized = path.join(base, 'plain-dir');
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });
  fs.mkdirSync(projStale, { recursive: true });
  fs.mkdirSync(uninitialized, { recursive: true });

  const localA = initLocalProject(projA);
  const localB = initLocalProject(projB);
  const localStale = initLocalProject(projStale);
  const env = cleanEnv({ LAVATORY_HOME: userHome });

  // Uninitialized status and enable failure.
  const uninitStatus = runCli(['status'], { cwd: uninitialized, env });
  assert.equal(uninitStatus.status, 0, uninitStatus.stderr);
  assert.deepEqual(JSON.parse(uninitStatus.stdout), { initialized: false });

  const uninitEnable = runCli(['capture', 'enable'], { cwd: uninitialized, env });
  assert.notEqual(uninitEnable.status, 0);
  assert.match(uninitEnable.stderr, /LAVATORY_NOT_INITIALIZED/);

  // Before enable, status reports captureRegistered: false.
  const statusBefore = runCli(['status'], { cwd: projA, env });
  assert.equal(statusBefore.status, 0, statusBefore.stderr);
  const statusBeforeJson = JSON.parse(statusBefore.stdout);
  assert.equal(statusBeforeJson.project, localA.project);
  assert.equal(statusBeforeJson.captureRegistered, false);

  // Enable A from cwd, and re-enable idempotently via --root=<abs>.
  const enableA = runCli(['capture', 'enable'], { cwd: projA, env });
  assert.equal(enableA.status, 0, enableA.stderr);
  const enableAJson = JSON.parse(enableA.stdout);
  assert.equal(enableAJson.ok, true);
  assert.equal(enableAJson.action, 'enabled');
  assert.equal(enableAJson.root, localA.root);
  assert.equal(enableAJson.project, localA.project);
  assert.equal(enableAJson.total, 1);

  const reenableA = runCli(['capture', 'enable', `--root=${projA}`], { cwd: base, env });
  assert.equal(reenableA.status, 0, reenableA.stderr);
  assert.equal(JSON.parse(reenableA.stdout).total, 1);

  // Enable B and stale project via --root <abs>.
  const enableB = runCli(['capture', 'enable', '--root', projB], { cwd: base, env });
  assert.equal(enableB.status, 0, enableB.stderr);
  assert.equal(JSON.parse(enableB.stdout).total, 2);

  const enableStale = runCli(['capture', 'enable', '--root', projStale], { cwd: base, env });
  assert.equal(enableStale.status, 0, enableStale.stderr);
  assert.equal(JSON.parse(enableStale.stdout).total, 3);

  const statusAfter = runCli(['status'], { cwd: projA, env });
  assert.equal(statusAfter.status, 0, statusAfter.stderr);
  assert.equal(JSON.parse(statusAfter.stdout).captureRegistered, true);

  // Mutate projB marker mismatch and delete projStale completely to inspect statuses.
  const otherTmp = initLocalProject(fs.mkdtempSync(path.join(base, 'other-id-')));
  fs.writeFileSync(
    path.join(projB, '.lavatory', 'project.json'),
    JSON.stringify({ version: 1, id: otherTmp.project }),
  );
  fs.rmSync(projStale, { recursive: true, force: true });

  const listed = runCli(['capture', 'list'], { cwd: base, env });
  assert.equal(listed.status, 0, listed.stderr);
  const listedJson = JSON.parse(listed.stdout);
  assert.equal(listedJson.ok, true);
  assert.equal(listedJson.entries.length, 3);
  const byRoot = Object.fromEntries(listedJson.entries.map((entry) => [entry.root, entry]));
  assert.equal(byRoot[localA.root].status, 'active');
  assert.equal(byRoot[localB.root].status, 'marker_mismatch');
  assert.equal(byRoot[localStale.root].status, 'missing_root');

  // Disable stale missing project cleanly without error.
  const disableStale = runCli(['capture', 'disable', '--root', localStale.root], { cwd: base, env });
  assert.equal(disableStale.status, 0, disableStale.stderr);
  const disableStaleJson = JSON.parse(disableStale.stdout);
  assert.equal(disableStaleJson.removed, true);
  assert.equal(disableStaleJson.total, 2);

  // Disable A from inside a subdirectory.
  const subA = path.join(projA, 'packages', 'sub');
  fs.mkdirSync(subA, { recursive: true });
  const disableA = runCli(['capture', 'disable'], { cwd: subA, env });
  assert.equal(disableA.status, 0, disableA.stderr);
  assert.equal(JSON.parse(disableA.stdout).removed, true);
  assert.equal(JSON.parse(disableA.stdout).total, 1);

  const statusDisabled = runCli(['status'], { cwd: projA, env });
  assert.equal(statusDisabled.status, 0, statusDisabled.stderr);
  assert.equal(JSON.parse(statusDisabled.stdout).captureRegistered, false);
});

test('capture registry enforces strict security and fail-closed invariants', (t) => {
  const base = makeTempRoot(t);
  const userHome = path.join(base, 'user-home');
  const projDir = path.join(base, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const local = initLocalProject(projDir);
  const env = cleanEnv({ LAVATORY_HOME: userHome });

  // 1. Reject LAVATORY_HOME inside project root or .lavatory.
  assert.throws(
    () =>
      enableLocalCapture({
        root: local.root,
        project: local.project,
        userDataDir: path.join(local.root, 'nested-home'),
      }),
    (error) => error.code === 'CAPTURE_HOME_INVALID',
  );
  assert.throws(
    () =>
      enableLocalCapture({
        root: local.root,
        project: local.project,
        userDataDir: path.join(local.root, '.lavatory', 'reg-home'),
      }),
    (error) => error.code === 'CAPTURE_HOME_INVALID',
  );

  // 2. Unregistered .lavatory project is denied.
  assert.deepEqual(captureLocal(envelope(local.root), env, 1000), DENIED);
  assert.equal(fs.existsSync(path.join(local.dataDir, 'residue.sqlite')), false);

  // Register valid project.
  enableLocalCapture({ root: local.root, project: local.project, userDataDir: userHome });
  assert.equal(
    isLocalCaptureRegistered({ root: local.root, project: local.project, userDataDir: userHome }),
    true,
  );

  // 3. Copied directory with identical lav-* ID is denied.
  const clone = path.join(base, 'clone');
  fs.cpSync(local.root, clone, { recursive: true });
  assert.deepEqual(captureLocal(envelope(clone), env, 1000), DENIED);
  assert.equal(fs.existsSync(path.join(clone, '.lavatory', 'local', 'residue.sqlite')), false);

  // 4. Nested .lavatory subproject inside registered outer project is denied.
  const innerDir = path.join(local.root, 'packages', 'inner');
  fs.mkdirSync(innerDir, { recursive: true });
  const inner = initLocalProject(innerDir);
  assert.deepEqual(captureLocal(envelope(inner.root), env, 1000), DENIED);
  assert.equal(fs.existsSync(path.join(inner.dataDir, 'residue.sqlite')), false);

  // 5. Symlinked cwd to registered project is denied.
  const rootLink = path.join(base, 'proj-link');
  fs.symlinkSync(local.root, rootLink, process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(captureLocal(envelope(rootLink), env, 1000), DENIED);

  // 6. Conflicting LAVATORY_PROJECT is denied even when root is registered.
  assert.deepEqual(
    captureLocal(envelope(local.root), { ...env, LAVATORY_PROJECT: 'lav-' + 'f'.repeat(32) }, 1000),
    DENIED,
  );

  // 7. Explicit LAVATORY_ROOT pin works independently of registry (using another unregistered root).
  const pinnedDir = path.join(base, 'pinned');
  fs.mkdirSync(pinnedDir, { recursive: true });
  const pinned = initLocalProject(pinnedDir);
  const pinnedEnv = cleanEnv({
    LAVATORY_HOME: userHome,
    LAVATORY_ROOT: pinned.root,
    LAVATORY_CAPTURE_PROJECTS: pinned.project,
  });
  const pinnedRes = captureLocal(envelope(pinned.root, { session_id: 'pinned-sess' }), pinnedEnv, 1000);
  assert.equal(pinnedRes.ok, true);
  assert.equal(readHostSession(pinned.dataDir, 'codex', 'pinned-sess').length, 1);

  // 8. Corrupt capture-roots.json fails closed for both registry lookups and lavatory status.
  const regPath = path.join(userHome, REGISTRY_FILE);
  const savedReg = fs.readFileSync(regPath, 'utf8');
  fs.writeFileSync(regPath, '{ invalid json', 'utf8');
  assert.throws(() => readCaptureRegistry(userHome), (err) => err.code === 'CAPTURE_REGISTRY_INVALID');
  assert.deepEqual(captureLocal(envelope(local.root), env, 2000), DENIED);

  const corruptStatus = runCli(['status'], { cwd: local.root, env });
  assert.equal(corruptStatus.status, 0, corruptStatus.stderr);
  const corruptStatusJson = JSON.parse(corruptStatus.stdout);
  assert.equal(corruptStatusJson.captureRegistered, false);
  assert.equal(corruptStatusJson.captureRegistryError, 'CAPTURE_REGISTRY_INVALID');

  // 9. Hardlinked capture-roots.json is rejected.
  fs.writeFileSync(regPath, savedReg, 'utf8');
  const regAlias = path.join(base, 'reg-alias.json');
  fs.linkSync(regPath, regAlias);
  assert.throws(() => readCaptureRegistry(userHome), (err) => err.code === 'CAPTURE_REGISTRY_INVALID');
  assert.deepEqual(captureLocal(envelope(local.root), env, 3000), DENIED);
  fs.rmSync(regAlias, { force: true });

  // 10. Symlinked capture-roots.json is rejected.
  if (process.platform !== 'win32') {
    const regTarget = path.join(base, 'reg-target.json');
    fs.renameSync(regPath, regTarget);
    fs.symlinkSync(regTarget, regPath);
    assert.throws(() => readCaptureRegistry(userHome), (err) => err.code === 'CAPTURE_REGISTRY_INVALID');
    assert.deepEqual(captureLocal(envelope(local.root), env, 4000), DENIED);
  } else {
    // Wait: disable via clean registry still works.
    disableLocalCapture({ root: local.root, userDataDir: userHome });
    assert.equal(isLocalCaptureRegistered({ root: local.root, project: local.project, userDataDir: userHome }), false);
  }
});

test('all 4 host adapters dual-write registered projects and deny unregistered ones with no LAVATORY_ROOT or allowlist', (t) => {
  const base = makeTempRoot(t);
  const userHome = path.join(base, 'user-home');
  const dirA = path.join(base, 'proj-a');
  const dirB = path.join(base, 'proj-b');
  const dirC = path.join(base, 'proj-c-unregistered');
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  fs.mkdirSync(dirC, { recursive: true });

  const localA = initLocalProject(dirA);
  const localB = initLocalProject(dirB);
  const localC = initLocalProject(dirC);

  // Only LAVATORY_HOME is present; NO LAVATORY_ROOT and NO LAVATORY_CAPTURE_PROJECTS!
  const env = cleanEnv({ LAVATORY_HOME: userHome });

  assert.equal(runCli(['capture', 'enable', '--root', dirA], { cwd: base, env }).status, 0);
  assert.equal(runCli(['capture', 'enable', '--root', dirB], { cwd: base, env }).status, 0);

  const listeners = new Map();
  const dshCtx = {
    on(eventName, handler) {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(handler);
      return () => listeners.get(eventName).delete(handler);
    },
  };
  const disposeDsh = applyDshPlugin(dshCtx, { env });
  t.after(() => disposeDsh());

  const fireAllFourHosts = (projRoot, tag) => {
    const agRes = runAntigravityHook({
      stdinText: JSON.stringify({
        hookEventName: 'PreInvocation',
        conversationId: `ag-${tag}`,
        cwd: projRoot,
        invocationNum: 0,
        lastUserInput: `ag prompt ${tag}`,
      }),
      env,
      now: 1797420001000,
    });
    const claudeRes = runClaudeHook({
      rawInput: JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        session_id: `claude-${tag}`,
        cwd: projRoot,
        prompt: `claude prompt ${tag}`,
      }),
      env,
      now: 1797420002000,
    });
    const codexRes = runCodexHook({
      rawInput: JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        session_id: `codex-${tag}`,
        cwd: projRoot,
        prompt: `codex prompt ${tag}`,
      }),
      env,
      now: 1797420003000,
    });
    for (const fn of listeners.get('session/event') ?? []) {
      fn(
        { id: `dsh-${tag}`, header: { id: `dsh-${tag}`, cwd: projRoot } },
        {
          type: 'user/message',
          seq: 0,
          time: 1797420004000,
          data: { source: { kind: 'user' }, content: [{ type: 'text', text: `dsh ${tag}` }] },
        },
      );
    }
    return { agRes, claudeRes, codexRes };
  };

  const resA = fireAllFourHosts(localA.root, 'a');
  assert.equal(resA.agRes.ok, true);
  assert.equal(resA.claudeRes.ok, true);
  assert.equal(resA.codexRes.ok, true);

  const resB = fireAllFourHosts(localB.root, 'b');
  assert.equal(resB.agRes.ok, true);
  assert.equal(resB.claudeRes.ok, true);
  assert.equal(resB.codexRes.ok, true);

  const resC = fireAllFourHosts(localC.root, 'c');
  assert.equal(resC.agRes.ok, false);
  assert.equal(resC.claudeRes.ok, false);
  assert.equal(resC.codexRes.ok, false);

  for (const [localProj, tag] of [
    [localA, 'a'],
    [localB, 'b'],
  ]) {
    for (const [host, sid] of [
      ['antigravity', `ag-${tag}`],
      ['claude', `claude-${tag}`],
      ['codex', `codex-${tag}`],
      ['dsh', `dsh-${tag}`],
    ]) {
      const projRows = readHostSession(localProj.dataDir, host, sid);
      assert.equal(projRows.length, 1, `${host} event should dual-write to project ${tag}`);
      assert.equal(projRows[0].project, localProj.project);

      const userRows = readHostSession(userHome, host, sid);
      assert.equal(userRows.length, 1, `${host} event should dual-write to userHome for ${tag}`);
      assert.equal(userRows[0].project, localProj.project);
    }
  }

  // Project C remains untouched locally and in user archive.
  assert.equal(fs.existsSync(path.join(localC.dataDir, 'residue.sqlite')), false);
  for (const [host, sid] of [
    ['antigravity', 'ag-c'],
    ['claude', 'claude-c'],
    ['codex', 'codex-c'],
    ['dsh', 'dsh-c'],
  ]) {
    assert.equal(readHostSession(userHome, host, sid).length, 0);
  }
});
