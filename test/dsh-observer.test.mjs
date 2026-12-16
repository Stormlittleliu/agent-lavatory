import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from '../residue.mjs';
import { resolveProject } from '../project.mjs';
import {
  apply,
  createDshResidueObserver,
  mapDshEventToResidueEvent,
  name,
} from '../dsh-residue-observer/index.js';

const FIXTURE_PATH = fileURLToPath(
  new URL('./fixtures/dsh-residue/sample-events.json', import.meta.url),
);
const fixtureEvents = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));

function makeTempDir(prefix = 'lavatory-dsh-residue-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup on Windows if a handle is briefly held.
  }
}

function createProjectDir(root) {
  const projectDir = path.join(root, 'demo-project');
  fs.mkdirSync(path.join(projectDir, '.git'), { recursive: true });
  return projectDir;
}

function makeSession(projectDir, id = 'session-dsh-1') {
  return {
    id,
    header: {
      id,
      cwd: projectDir,
      createdAt: 1797420000000,
    },
  };
}

test('manifest declares a DSH bundle plugin that points at the observer entry', () => {
  assert.equal(name, 'dsh-residue-observer');
  const packagePath = fileURLToPath(new URL('../dsh-residue-observer/package.json', import.meta.url));
  const dir = path.dirname(packagePath);
  const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  assert.equal(packageJson.name, '@local/dsh-residue-observer');
  assert.equal(packageJson.dsh.bundle.patch, './cordis.patch.yml');
  const patch = fs.readFileSync(new URL('../dsh-residue-observer/cordis.patch.yml', import.meta.url), 'utf8');
  assert.match(patch, /session\/event|@local\/dsh-residue-observer/);
  assert.ok(fs.existsSync(path.join(dir, 'index.js')));
});

test('maps DSH events mechanically and preserves unknown event payloads', () => {
  const root = makeTempDir();
  try {
    const projectDir = createProjectDir(root);
    const expectedProject = resolveProject({ cwd: projectDir, env: {} });
    const session = makeSession(projectDir);
    for (const event of fixtureEvents) {
      const envelope = mapDshEventToResidueEvent(session, event);
      assert.equal(envelope.host, 'dsh');
      assert.equal(envelope.project, expectedProject);
      assert.equal(envelope.session_id, session.id);
      assert.equal(envelope.event_type, event.type);
      assert.equal(envelope.seq, event.seq);
      assert.equal(envelope.occurred_at, event.time);
      assert.equal(envelope.cwd, projectDir);
      assert.deepEqual(envelope.payload, event.data);
      if (event.data?.turn !== undefined) assert.equal(envelope.turn, event.data.turn);
      if (event.data?.step !== undefined) assert.equal(envelope.step, event.data.step);
    }
    const unknown = fixtureEvents.find((event) => event.type === 'future/unknown-event');
    const mappedUnknown = mapDshEventToResidueEvent(session, unknown);
    assert.deepEqual(mappedUnknown.payload, unknown.data);
  } finally {
    removeTempDir(root);
  }
});

test('observer appends through residue store, is idempotent by seq, and preserves order', () => {
  const root = makeTempDir();
  const dataDir = path.join(root, 'data');
  let store = null;
  try {
    const projectDir = createProjectDir(root);
    const expectedProject = resolveProject({ cwd: projectDir, env: {} });
    const session = makeSession(projectDir);
    store = openResidueStore({ dataDir });
    const observer = createDshResidueObserver({ store, dataDir });
    const first = observer.handleSessionEvent(session, fixtureEvents[0]);
    assert.equal(first.inserted, 1);
    const results = fixtureEvents.slice(1).map((event) => observer.handleSessionEvent(session, event));
    assert.ok(results.every((result) => result.inserted === 1));
    const replay = observer.handleSessionEvent(session, fixtureEvents[3]);
    assert.equal(replay.duplicates, 1);
    assert.equal(replay.conflicts, 0);
    const events = store.readSession({ host: 'dsh', session_id: session.id });
    assert.equal(events.length, fixtureEvents.length);
    assert.deepEqual(events.map((event) => event.seq), fixtureEvents.map((event) => event.seq));
    assert.ok(events.every((event) => event.project === expectedProject));
    assert.deepEqual(events[6].payload, fixtureEvents[6].data);
    observer.close();
  } finally {
    store?.close();
    removeTempDir(root);
  }
});

test('observer isolates secrets and tolerates missing cwd and missing seq', () => {
  const root = makeTempDir();
  const dataDir = path.join(root, 'data');
  let store = null;
  try {
    store = openResidueStore({ dataDir });
    const observer = createDshResidueObserver({ store, dataDir });
    const session = { id: 'no-cwd-session', header: { id: 'no-cwd-session' } };
    const result = observer.handleSessionEvent(session, {
      type: 'user/message',
      time: 1797420000999,
      data: { text: 'key sk-abcdef12345678 should stay private' },
    });
    assert.equal(result.inserted, 1);
    assert.equal(result.results[0].seq, 1);
    const events = store.readSession({ host: 'dsh', session_id: session.id });
    assert.equal(events.length, 1);
    assert.equal(events[0].project, null);
    assert.equal(events[0].seq, 1);
    assert.equal(JSON.stringify(events[0].payload).includes('sk-abcdef12345678'), false);
    assert.deepEqual(events[0].redactions.includes('openai-key'), true);
    observer.close();
  } finally {
    store?.close();
    removeTempDir(root);
  }
});

test('apply subscribes only to session/event and its disposer stops capture and closes store', () => {
  const root = makeTempDir();
  const dataDir = path.join(root, 'data');
  const projectDir = createProjectDir(root);
  const session = makeSession(projectDir, 'session-dsh-apply');
  const listeners = new Map();
  const ctx = {
    on(event, handler) {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    },
  };
  let observerReturnedDispose = null;
  try {
    observerReturnedDispose = apply(ctx, { dataDir });
    assert.deepEqual([...listeners.keys()], ['session/event']);
    assert.equal(typeof observerReturnedDispose, 'function');
    const handler = listeners.get('session/event');
    for (const event of fixtureEvents) handler(session, event);
    observerReturnedDispose();
    assert.equal(listeners.has('session/event'), false);
    assert.equal(typeof observerReturnedDispose, 'function');
    observerReturnedDispose();
    const reader = openResidueStore({ dataDir });
    try {
      const events = reader.readSession({ host: 'dsh', session_id: session.id });
      assert.equal(events.length, fixtureEvents.length);
    } finally {
      reader.close();
    }
  } finally {
    try {
      if (typeof observerReturnedDispose === 'function') observerReturnedDispose();
    } catch {
    }
    removeTempDir(root);
  }
});

test('mapper and store failures are swallowed, logged without payload, and never throw to DSH', () => {
  const root = makeTempDir();
  const dataDir = path.join(root, 'data');
  try {
    const errors = [];
    const failingStore = {
      appendEvents() {
        throw new Error('simulated disk failure');
      },
      close() {},
    };
    const observer = createDshResidueObserver({
      store: failingStore,
      dataDir,
      onError: (error) => errors.push(error),
    });
    const session = { id: 'session-fail', header: { id: 'session-fail' } };
    const secret = 'sk-secretvalue123456';
    const result = observer.handleSessionEvent(session, {
      type: 'user/message',
      seq: 1,
      time: 1797420001000,
      data: { text: secret },
    });
    assert.equal(result, null);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /simulated disk failure/);
    const missingSession = observer.handleSessionEvent({}, { type: 'turn/start', seq: 1 });
    assert.equal(missingSession, null);
    assert.equal(errors.length, 2);
    const logPath = path.join(dataDir, 'residue-capture-errors.jsonl');
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(lines.join('\n').includes(secret), false);
    for (const line of lines) {
      const entry = JSON.parse(line);
      assert.equal(entry.source, 'dsh-residue-observer');
    }
  } finally {
    removeTempDir(root);
  }
});
