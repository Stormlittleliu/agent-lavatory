import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { captureLocal } from '../src/capture/local-capture.mjs';
import { initLocalProject } from '../src/core/local-project.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';
import { normalizeResidueEvent } from '../src/capture/residue-schema.mjs';
import {
  mapAntigravityHookToResidueEvent,
  runAntigravityHook,
} from '../antigravity-residue-hook.mjs';

const HOST = 'codex';
const SESSION = 'session-1';
const DENIED = { ok: false, code: 'CAPTURE_DENIED' };

function baseEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

function envelope(root, overrides = {}) {
  return {
    host: HOST,
    session_id: SESSION,
    event_type: 'message',
    cwd: root,
    payload: { text: 'hello' },
    turn: 1,
    step: 1,
    parent_session_id: null,
    agent_id: 'agent-1',
    agent_path: 'root',
    occurred_at: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function setup(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lavatory-local-capture-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'project');
  fs.mkdirSync(root, { recursive: true });
  const local = initLocalProject(root);
  const userHome = path.join(temp, 'user-home');
  fs.mkdirSync(userHome, { recursive: true });
  const env = baseEnv({
    LAVATORY_ROOT: local.root,
    LAVATORY_HOME: userHome,
    LAVATORY_CAPTURE_PROJECTS: local.project,
  });
  return { temp, local, userHome, env };
}

function makeProject(temp, name) {
  const root = path.join(temp, name);
  fs.mkdirSync(root, { recursive: true });
  return initLocalProject(root);
}

function readEvents(dataDir, fromSeq, limit = 10) {
  const store = openResidueStore({ dataDir });
  try {
    return store.readSession({ host: HOST, session_id: SESSION, fromSeq, limit });
  } finally {
    store.close();
  }
}

function assertNoResidueDb(dir) {
  assert.equal(fs.existsSync(path.join(dir, 'residue.sqlite')), false);
}

function createDirSymlink(target, linkPath) {
  fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

test('captures with auto sequence into both stores and project copy survives user archive removal', (t) => {
  const ctx = setup(t);
  const input = envelope(ctx.local.root);
  const result = captureLocal(input, ctx.env, 1000);
  assert.equal(result.ok, true);
  assert.equal(result.results.length, 1);
  const seq = result.results[0].seq;
  assert.notEqual(seq, undefined);
  assert.notEqual(seq, null);

  const expectedHash = normalizeResidueEvent(
    { ...input, project: ctx.local.project },
    { now: 1000 },
  ).payload_sha256;

  const userRows = readEvents(ctx.userHome, seq);
  assert.equal(userRows.length, 1);
  assert.equal(String(userRows[0].seq), String(seq));
  assert.equal(userRows[0].project, ctx.local.project);
  assert.equal(userRows[0].event_type, input.event_type);
  assert.equal(userRows[0].payload_sha256, expectedHash);

  const projectRows = readEvents(ctx.local.dataDir, seq);
  assert.equal(projectRows.length, 1);
  assert.equal(String(projectRows[0].seq), String(seq));
  assert.equal(projectRows[0].project, ctx.local.project);
  assert.equal(projectRows[0].event_type, input.event_type);
  assert.equal(projectRows[0].payload_sha256, expectedHash);

  fs.rmSync(ctx.userHome, { recursive: true, force: true });
  const afterCut = readEvents(ctx.local.dataDir, seq);
  assert.equal(afterCut.length, 1);
  assert.equal(String(afterCut[0].seq), String(seq));

  const retry = captureLocal({ ...input, seq }, ctx.env, 2000);
  assert.equal(retry.ok, true);
  assert.equal(retry.duplicates, 1);
  assert.equal(String(retry.results[0].seq), String(seq));
});

test('duplicate capture is idempotent and returns project append result', (t) => {
  const ctx = setup(t);
  const input = envelope(ctx.local.root, { seq: 7 });

  const first = captureLocal(input, ctx.env, 1000);
  assert.equal(first.ok, true);
  assert.equal(first.inserted, 1);

  const second = captureLocal(input, ctx.env, 2000);
  assert.equal(second.ok, true);
  assert.equal(second.inserted, 0);
  assert.equal(second.duplicates, 1);
  assert.equal(String(second.results[0].seq), '7');

  const rows = readEvents(ctx.local.dataDir, 7);
  assert.equal(rows.length, 1);
});

test('same seq from another project is a conflict, reports seq, and preserves project archive', (t) => {
  const ctx = setup(t);
  const other = makeProject(ctx.temp, 'other');

  const seededEvent = {
    ...envelope(other.root, { seq: 1, event_type: 'other-event', payload: { text: 'other' } }),
    project: other.project,
  };
  const seedStore = openResidueStore({ dataDir: ctx.local.dataDir });
  try {
    const seeded = seedStore.appendEvents([seededEvent], { now: 1000 });
    assert.equal(seeded.ok, true);
  } finally {
    seedStore.close();
  }

  const input = envelope(ctx.local.root, { seq: 1 });
  assert.throws(() => captureLocal(input, ctx.env, 2000), (error) => {
    assert.match(String(error.message), /seq 1/);
    return true;
  });

  const projectRows = readEvents(ctx.local.dataDir, 1);
  assert.equal(projectRows.length, 1);
  assert.equal(projectRows[0].project, other.project);
  assert.equal(projectRows[0].event_type, 'other-event');

  const userRows = readEvents(ctx.userHome, 1);
  assert.equal(userRows.length, 1);
  assert.equal(userRows[0].project, ctx.local.project);
});

test('user archive duplicate conflict is not overwritten and project store stays empty', (t) => {
  const ctx = setup(t);
  const other = makeProject(ctx.temp, 'other');
  const seededEvent = {
    ...envelope(other.root, { seq: 1, event_type: 'other-event', payload: { text: 'other' } }),
    project: other.project,
  };
  const seedStore = openResidueStore({ dataDir: ctx.userHome });
  try {
    const seeded = seedStore.appendEvents([seededEvent], { now: 1000 });
    assert.equal(seeded.ok, true);
  } finally {
    seedStore.close();
  }

  const input = envelope(ctx.local.root, { seq: 1 });
  assert.throws(() => captureLocal(input, ctx.env, 2000), (error) => {
    assert.match(String(error.message), /seq 1/);
    return true;
  });

  const userRows = readEvents(ctx.userHome, 1);
  assert.equal(userRows.length, 1);
  assert.equal(userRows[0].project, other.project);
  assert.equal(userRows[0].event_type, 'other-event');

  assertNoResidueDb(ctx.local.dataDir);
});

test('denies marker without explicit ROOT and returns null only when no marker is present', (t) => {
  const ctx = setup(t);
  const env = baseEnv({
    LAVATORY_HOME: ctx.userHome,
    LAVATORY_CAPTURE_PROJECTS: ctx.local.project,
  });

  assert.deepEqual(captureLocal(envelope(ctx.local.root), env, 1000), DENIED);
  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(ctx.userHome);

  const outside = path.join(ctx.temp, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  assert.equal(captureLocal(envelope(outside), env, 1000), null);
  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(ctx.userHome);
});

test('denies missing cwd and outside cwd while keeping old null path', (t) => {
  const ctx = setup(t);
  const missingCwd = envelope(ctx.local.root);
  delete missingCwd.cwd;

  const noRootEnv = baseEnv({ LAVATORY_HOME: ctx.userHome });
  assert.equal(captureLocal(missingCwd, noRootEnv, 1000), null);
  assert.deepEqual(captureLocal(missingCwd, ctx.env, 1000), DENIED);

  const outside = path.join(ctx.temp, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  assert.deepEqual(captureLocal(envelope(outside), ctx.env, 1000), DENIED);
  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(ctx.userHome);
});

test('denies copied project directory that carries the same project id', (t) => {
  const ctx = setup(t);
  const clone = path.join(ctx.temp, 'clone');
  fs.cpSync(ctx.local.root, clone, { recursive: true });

  const marker = JSON.parse(fs.readFileSync(path.join(clone, '.lavatory', 'project.json'), 'utf8'));
  assert.equal(marker.version, 1);
  assert.equal(marker.id, ctx.local.project);

  assert.deepEqual(captureLocal(envelope(clone), ctx.env, 1000), DENIED);
  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(path.join(clone, '.lavatory', 'local'));
  assertNoResidueDb(ctx.userHome);
});

test('denies nested project when outer ROOT is explicit', (t) => {
  const ctx = setup(t);
  const innerRoot = path.join(ctx.local.root, 'inner');
  fs.mkdirSync(innerRoot, { recursive: true });
  const inner = initLocalProject(innerRoot);
  assert.notEqual(inner.project, ctx.local.project);
  const innerNested = path.join(innerRoot, 'packages', 'sub');
  fs.mkdirSync(innerNested, { recursive: true });

  assert.deepEqual(captureLocal(envelope(inner.root), ctx.env, 1000), DENIED);
  assert.deepEqual(captureLocal(envelope(innerNested), ctx.env, 1000), DENIED);
  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(inner.dataDir);
  assertNoResidueDb(ctx.userHome);
});

test('requires the capture allowlist to include the local project id', (t) => {
  const ctx = setup(t);
  const other = makeProject(ctx.temp, 'other');
  const input = envelope(ctx.local.root);
  const envWithout = baseEnv({
    LAVATORY_ROOT: ctx.local.root,
    LAVATORY_HOME: ctx.userHome,
  });
  const envOther = baseEnv({
    LAVATORY_ROOT: ctx.local.root,
    LAVATORY_HOME: ctx.userHome,
    LAVATORY_CAPTURE_PROJECTS: other.project,
  });

  assert.deepEqual(captureLocal(input, envWithout, 1000), DENIED);
  assert.deepEqual(captureLocal(input, envOther, 1000), DENIED);
  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(ctx.userHome);

  const allowed = captureLocal(input, ctx.env, 1000);
  assert.equal(allowed.ok, true);
  assert.equal(readEvents(ctx.local.dataDir, 1).length, 1);
});

test('denies relative HOME and HOME equal to the project directories', (t) => {
  const ctx = setup(t);
  const input = envelope(ctx.local.root);
  const relativeHome = baseEnv({
    LAVATORY_ROOT: ctx.local.root,
    LAVATORY_HOME: 'relative-home',
    LAVATORY_CAPTURE_PROJECTS: ctx.local.project,
  });
  const relativeLegacy = baseEnv({
    LAVATORY_ROOT: ctx.local.root,
    PROJECT_DOCS_HOME: 'relative-legacy-home',
    LAVATORY_CAPTURE_PROJECTS: ctx.local.project,
  });
  const sameAsData = baseEnv({
    LAVATORY_ROOT: ctx.local.root,
    LAVATORY_HOME: ctx.local.dataDir,
    LAVATORY_CAPTURE_PROJECTS: ctx.local.project,
  });

  assert.deepEqual(captureLocal(input, relativeHome, 1000), DENIED);
  assert.deepEqual(captureLocal(input, relativeLegacy, 1000), DENIED);
  assert.deepEqual(captureLocal(input, sameAsData, 1000), DENIED);
  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(ctx.userHome);
});

test('denies corrupt marker and mismatched explicit project id', (t) => {
  const ctx = setup(t);
  const other = makeProject(ctx.temp, 'other');
  const badRoot = path.join(ctx.temp, 'bad');
  fs.mkdirSync(path.join(badRoot, '.lavatory'), { recursive: true });
  fs.writeFileSync(path.join(badRoot, '.lavatory', 'project.json'), '{ broken');

  const corruptEnv = baseEnv({
    LAVATORY_ROOT: badRoot,
    LAVATORY_HOME: ctx.userHome,
    LAVATORY_CAPTURE_PROJECTS: ctx.local.project,
  });
  assert.deepEqual(captureLocal(envelope(badRoot), corruptEnv, 1000), DENIED);

  const mismatchEnv = baseEnv({
    LAVATORY_ROOT: ctx.local.root,
    LAVATORY_HOME: ctx.userHome,
    LAVATORY_CAPTURE_PROJECTS: ctx.local.project,
    LAVATORY_PROJECT: other.project,
  });
  assert.deepEqual(captureLocal(envelope(ctx.local.root), mismatchEnv, 1000), DENIED);

  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(ctx.userHome);
});

test('same seq and payload from another project in user archive still aborts', (t) => {
  const ctx = setup(t);
  const other = makeProject(ctx.temp, 'other');
  const input = envelope(ctx.local.root, { seq: 1 });
  const seedStore = openResidueStore({ dataDir: ctx.userHome });
  try {
    const seeded = seedStore.appendEvents(
      [{ ...input, project: other.project }],
      { now: 1000 },
    );
    assert.equal(seeded.ok, true);
  } finally {
    seedStore.close();
  }

  assert.throws(() => captureLocal(input, ctx.env, 2000), (error) => {
    assert.match(String(error.message), /seq 1/);
    return true;
  });

  const userRows = readEvents(ctx.userHome, 1);
  assert.equal(userRows.length, 1);
  assert.equal(userRows[0].project, other.project);
  assertNoResidueDb(ctx.local.dataDir);
});

test('auto sequence uses project archive floor after user archive is moved', (t) => {
  const ctx = setup(t);
  const first = captureLocal(envelope(ctx.local.root, { payload: { text: 'first' } }), ctx.env, 1000);
  assert.equal(first.ok, true);
  assert.equal(first.results[0].seq, 1);
  const second = captureLocal(envelope(ctx.local.root, { payload: { text: 'second' } }), ctx.env, 2000);
  assert.equal(second.ok, true);
  assert.equal(second.results[0].seq, 2);

  const movedUserHome = path.join(ctx.temp, 'user-home-moved');
  fs.renameSync(ctx.userHome, movedUserHome);
  fs.mkdirSync(ctx.userHome);

  const third = captureLocal(envelope(ctx.local.root, { payload: { text: 'third' } }), ctx.env, 3000);
  assert.equal(third.ok, true);
  assert.equal(third.results[0].seq, 3);

  const userRows = readEvents(ctx.userHome, 0);
  assert.equal(userRows.length, 1);
  assert.equal(userRows[0].seq, 3);
  const projectRows = readEvents(ctx.local.dataDir, 0);
  assert.deepEqual(projectRows.map((row) => row.seq), [1, 2, 3]);
});

test('auto sequence floor is isolated to matching project and session', (t) => {
  const ctx = setup(t);
  const other = makeProject(ctx.temp, 'other');
  const first = captureLocal(envelope(ctx.local.root, { payload: { text: 'first' } }), ctx.env, 1000);
  const second = captureLocal(envelope(ctx.local.root, { payload: { text: 'second' } }), ctx.env, 2000);
  assert.deepEqual([first.results[0].seq, second.results[0].seq], [1, 2]);

  const seedStore = openResidueStore({ dataDir: ctx.local.dataDir });
  try {
    assert.equal(seedStore.appendEvents([
      { ...envelope(other.root, { seq: 10, payload: { text: 'other-project' } }), project: other.project },
      { ...envelope(ctx.local.root, { session_id: 'other-session', seq: 20, payload: { text: 'other-session' } }), project: ctx.local.project },
    ], { now: 3000 }).ok, true);
  } finally {
    seedStore.close();
  }

  const movedUserHome = path.join(ctx.temp, 'user-home-moved');
  fs.renameSync(ctx.userHome, movedUserHome);
  fs.mkdirSync(ctx.userHome);

  const third = captureLocal(envelope(ctx.local.root, { payload: { text: 'third' } }), ctx.env, 4000);
  assert.equal(third.ok, true);
  assert.equal(third.results[0].seq, 3);
  const projectRows = readEvents(ctx.local.dataDir, 1);
  assert.ok(projectRows.some((row) => row.seq === 3));
  assert.equal(projectRows.some((row) => row.seq === 11), false);
  assert.equal(projectRows.some((row) => row.seq === 21), false);
});

test('appendEvents applies seqFloor only to auto sequences and validates it', (t) => {
  const ctx = setup(t);
  const dataDir = path.join(ctx.temp, 'floor-store');
  const store = openResidueStore({ dataDir });
  try {
    for (const seqFloor of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '3', null]) {
      assert.throws(
        () => store.appendEvents([envelope(ctx.local.root, { payload: { text: 'invalid-floor' } })], { seqFloor }),
        TypeError,
      );
    }

    const explicit = store.appendEvents(
      [envelope(ctx.local.root, { seq: 2, payload: { text: 'explicit' } })],
      { seqFloor: 10, now: 1000 },
    );
    assert.equal(explicit.results[0].seq, 2);

    const floored = store.appendEvents(
      [envelope(ctx.local.root, { payload: { text: 'floored' } })],
      { seqFloor: 10, now: 2000 },
    );
    assert.equal(floored.results[0].seq, 10);

    const incremented = store.appendEvents(
      [envelope(ctx.local.root, { payload: { text: 'incremented' } })],
      { seqFloor: 10, now: 3000 },
    );
    assert.equal(incremented.results[0].seq, 11);

    const defaulted = store.appendEvents(
      [envelope(ctx.local.root, { session_id: 'fresh-session', payload: { text: 'defaulted' } })],
      { now: 4000 },
    );
    assert.equal(defaulted.results[0].seq, 1);
  } finally {
    store.close();
  }
});

test('antigravity refuses capture when cwd is absent and workspacePaths is ambiguous', (t) => {
  const ctx = setup(t);
  const second = makeProject(ctx.temp, 'second');
  const input = {
    hookEventName: 'PreInvocation',
    conversationId: 'conv-ambiguous',
    workspacePaths: [ctx.local.root, second.root],
    invocationNum: 0,
    lastUserInput: 'ambiguous workspace',
  };

  const mapped = mapAntigravityHookToResidueEvent(input, { env: ctx.env, now: 5000 });
  assert.equal(mapped.cwd, null);
  assert.equal(mapped.project, null);

  const result = runAntigravityHook({
    stdinText: JSON.stringify(input),
    env: ctx.env,
    now: 5000,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'capture_disabled');
  assert.equal(result.stdout, '{}\n');

  for (const dataDir of [ctx.userHome, ctx.local.dataDir, second.dataDir]) {
    assertNoResidueDb(dataDir);
  }

  const singleMapped = mapAntigravityHookToResidueEvent(
    { ...input, workspacePaths: [ctx.local.root] },
    { env: { ...ctx.env, LAVATORY_ROOT: undefined }, now: 6000 },
  );
  assert.equal(singleMapped.cwd, ctx.local.root);
  assert.match(singleMapped.project, /^codex-[0-9a-f]{32}$/);
});

test('denies LAVATORY_HOME inside local root or .lavatory subtree without creating DB', (t) => {
  const ctx = setup(t);
  const input = envelope(ctx.local.root);
  const insideLavatorySub = path.join(ctx.local.root, '.lavatory', 'sub');
  const insideRootSub = path.join(ctx.local.root, 'nested', 'home');
  const rootLink = path.join(ctx.temp, 'root-link');
  createDirSymlink(ctx.local.root, rootLink);
  const viaSymlink = path.join(rootLink, '.lavatory', 'sub-link');

  for (const homeDir of [insideLavatorySub, insideRootSub, viaSymlink]) {
    const env = baseEnv({
      LAVATORY_ROOT: ctx.local.root,
      LAVATORY_HOME: homeDir,
      LAVATORY_CAPTURE_PROJECTS: ctx.local.project,
    });
    assert.deepEqual(captureLocal(input, env, 1000), DENIED);
    assertNoResidueDb(homeDir);
    assert.equal(fs.existsSync(homeDir), false);
  }

  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(ctx.userHome);
});

test('denies empty LAVATORY_ROOT instead of falling back to old mode', (t) => {
  const ctx = setup(t);
  const outside = path.join(ctx.temp, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  const emptyRootEnv = baseEnv({
    LAVATORY_ROOT: '',
    LAVATORY_HOME: ctx.userHome,
    LAVATORY_CAPTURE_PROJECTS: ctx.local.project,
  });

  assert.deepEqual(captureLocal(envelope(ctx.local.root), emptyRootEnv, 1000), DENIED);
  assert.deepEqual(captureLocal(envelope(outside), emptyRootEnv, 1000), DENIED);
  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(ctx.userHome);
});

test('handles relative cwd without resolving against process.cwd()', (t) => {
  const ctx = setup(t);
  const noRootEnv = baseEnv({ LAVATORY_HOME: ctx.userHome });

  assert.equal(captureLocal(envelope('relative/path'), noRootEnv, 1000), null);
  assert.deepEqual(captureLocal(envelope('relative/path'), ctx.env, 1000), DENIED);
  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(ctx.userHome);
});

test('symlinked non-local workspace preserves old mode while symlink to local project is denied', (t) => {
  const ctx = setup(t);
  const outside = path.join(ctx.temp, 'outside-workspace');
  fs.mkdirSync(outside, { recursive: true });
  const outsideLink = path.join(ctx.temp, 'outside-link');
  createDirSymlink(outside, outsideLink);

  const localSub = path.join(ctx.local.root, 'packages', 'app');
  fs.mkdirSync(localSub, { recursive: true });
  const localRootLink = path.join(ctx.temp, 'local-root-link');
  const localSubLink = path.join(ctx.temp, 'local-sub-link');
  createDirSymlink(ctx.local.root, localRootLink);
  createDirSymlink(localSub, localSubLink);

  const deletedDir = path.join(ctx.temp, 'deleted-workspace');
  fs.mkdirSync(deletedDir, { recursive: true });
  fs.rmSync(deletedDir, { recursive: true, force: true });

  const noRootEnv = baseEnv({
    LAVATORY_HOME: ctx.userHome,
    LAVATORY_CAPTURE_PROJECTS: ctx.local.project,
  });

  assert.equal(captureLocal(envelope(outsideLink), noRootEnv, 1000), null);
  assert.equal(captureLocal(envelope(deletedDir), noRootEnv, 1000), null);
  assert.deepEqual(captureLocal(envelope(localRootLink), noRootEnv, 1000), DENIED);
  assert.deepEqual(captureLocal(envelope(localSubLink), noRootEnv, 1000), DENIED);
  assert.deepEqual(captureLocal(envelope(deletedDir), ctx.env, 1000), DENIED);

  assertNoResidueDb(ctx.local.dataDir);
  assertNoResidueDb(ctx.userHome);
});
