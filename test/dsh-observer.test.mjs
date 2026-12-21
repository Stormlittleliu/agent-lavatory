import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from '../src/capture/residue.mjs';
import { resolveProject } from '../src/core/project.mjs';
import { captureAllowed, publicPayload } from '../src/history/history-public.mjs';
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

const LIST_ENV_KEYS = [
  'LAVATORY_CAPTURE_PROJECTS',
  'PROJECT_DOCS_CAPTURE_PROJECTS',
  'LAVATORY_CAPTURE_PROJECT',
  'PROJECT_DOCS_CAPTURE_PROJECT',
  'LAVATORY_ALLOW_CAPTURE_PROJECTS',
  'PROJECT_DOCS_ALLOW_CAPTURE_PROJECTS',
  'LAVATORY_CAPTURE_ALLOW_PROJECTS',
  'PROJECT_DOCS_CAPTURE_ALLOW_PROJECTS',
  'LAVATORY_CAPTURE_ALLOWLIST',
  'PROJECT_DOCS_CAPTURE_ALLOWLIST',
  'LAVATORY_ALLOWED_PROJECTS',
  'PROJECT_DOCS_ALLOWED_PROJECTS',
  'LAVATORY_ALLOW_PROJECTS',
  'PROJECT_DOCS_ALLOW_PROJECTS',
  'LAVATORY_CAPTURE_WHITELIST',
  'PROJECT_DOCS_CAPTURE_WHITELIST',
  'LAVATORY_HISTORY_PROJECTS',
  'PROJECT_DOCS_HISTORY_PROJECTS',
  'LAVATORY_RESIDUE_PROJECTS',
  'PROJECT_DOCS_RESIDUE_PROJECTS',
];

const FLAG_ENV_KEYS = [
  'LAVATORY_CAPTURE',
  'PROJECT_DOCS_CAPTURE',
  'LAVATORY_CAPTURE_ENABLED',
  'PROJECT_DOCS_CAPTURE_ENABLED',
  'LAVATORY_CAPTURE_ALLOW',
  'PROJECT_DOCS_CAPTURE_ALLOW',
];

function makeCaptureEnv(projectDir, extra = {}) {
  for (const key of LIST_ENV_KEYS) {
    const env = { [key]: projectDir, ...extra };
    if (captureAllowed(projectDir, env) === true) return env;
  }
  const lists = {};
  for (const key of LIST_ENV_KEYS) lists[key] = projectDir;
  let env = { ...lists, ...extra };
  if (captureAllowed(projectDir, env) === true) return env;
  for (const key of FLAG_ENV_KEYS) {
    for (const value of ['1', 'true']) {
      env = { ...lists, [key]: value, ...extra };
      if (captureAllowed(projectDir, env) === true) return env;
    }
  }
  throw new Error('no candidate allowlist environment accepted by captureAllowed');
}

function makeTempDir(prefix = 'lavatory-dsh-residue-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
  }
}

function createProjectDir(root, dirName = 'demo-project') {
  const projectDir = path.join(root, dirName);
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

function makeUserEvent(text, seq) {
  const event = {
    type: 'user/message',
    time: 1797420000000 + (seq ?? 0),
    data: {
      turn: 1,
      step: 0,
      source: { kind: 'user' },
      content: [{ type: 'text', text }],
    },
  };
  if (seq !== undefined) event.seq = seq;
  return event;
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

test('pure mapper preserves raw payloads for fixtures and unknown events', () => {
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
      assert.deepEqual(envelope.payload, event.data ?? {});
      if (event.data?.turn !== undefined) assert.equal(envelope.turn, event.data.turn);
      if (event.data?.step !== undefined) assert.equal(envelope.step, event.data.step);
    }
    const unknown = {
      type: 'future/unknown-event',
      seq: 99,
      time: 1797420000000,
      data: { secret: 'sk-unknown123456' },
    };
    const mappedUnknown = mapDshEventToResidueEvent(session, unknown);
    assert.deepEqual(mappedUnknown.payload, unknown.data);
    assert.equal(JSON.stringify(mappedUnknown.payload).includes('sk-unknown123456'), true);
    const noData = mapDshEventToResidueEvent(session, {
      type: 'turn/start',
      seq: 100,
      time: 1797420000000,
    });
    assert.deepEqual(noData.payload, {});
  } finally {
    removeTempDir(root);
  }
});

test('mapper prefers real DSH header.parentSession over compatibility aliases', () => {
  const root = makeTempDir();
  try {
    const projectDir = createProjectDir(root);
    const session = makeSession(projectDir, 'session-parent-priority');
    session.parentSessionId = 'parent-from-session';
    session.header.parentSession = 'parent-real-dsh';
    session.header.parentSessionId = 'parent-camel-compat';
    session.header.parent_session_id = 'parent-snake-compat';
    const envelope = mapDshEventToResidueEvent(session, makeUserEvent('parent test', 1));
    assert.equal(envelope.parent_session_id, 'parent-real-dsh');
    delete session.header.parentSession;
    const compatEnvelope = mapDshEventToResidueEvent(session, makeUserEvent('parent compat', 2));
    assert.equal(compatEnvelope.parent_session_id, 'parent-camel-compat');
    delete session.header.parentSessionId;
    const snakeEnvelope = mapDshEventToResidueEvent(session, makeUserEvent('parent snake', 3));
    assert.equal(snakeEnvelope.parent_session_id, 'parent-snake-compat');
    delete session.header.parent_session_id;
    const sessionEnvelope = mapDshEventToResidueEvent(session, makeUserEvent('parent session', 4));
    assert.equal(sessionEnvelope.parent_session_id, 'parent-from-session');
  } finally {
    removeTempDir(root);
  }
});

test('observer sanitizes real DSH payloads through publicPayload before storage and stores unknown payloads as empty', () => {
  const root = makeTempDir();
  const dataDir = path.join(root, 'data');
  let store = null;
  try {
    const projectDir = createProjectDir(root);
    const expectedProject = resolveProject({ cwd: projectDir, env: {} });
    const env = makeCaptureEnv(expectedProject);
    const session = makeSession(projectDir, 'session-real-structures');
    store = openResidueStore({ dataDir });
    const observer = createDshResidueObserver({ store, dataDir, env });
    const events = [
      { type: 'turn/start', seq: 1, time: 1, data: {} },
      {
        type: 'user/message',
        seq: 2,
        time: 2,
        data: {
          turn: 4,
          step: 0,
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'hello real' }],
        },
      },
      {
        type: 'assistant/message',
        seq: 3,
        time: 3,
        data: { turn: 4, step: 1, message: { content: 'reply real' } },
      },
      {
        type: 'tool/call',
        seq: 4,
        time: 4,
        data: {
          turn: 4,
          step: 2,
          callId: 'call-1',
          name: 'read_file',
          arguments: '{"path":"a.txt"}',
        },
      },
      {
        type: 'tool/result',
        seq: 5,
        time: 5,
        data: {
          turn: 4,
          step: 2,
          message: { toolCallId: 'call-1', content: 'file body', isError: false },
        },
      },
    ];
    for (const event of events) {
      const result = observer.handleSessionEvent(session, event);
      assert.equal(result.inserted, 1);
    }
    const blockedEvent = {
      type: 'user/message',
      seq: 6,
      time: 6,
      data: {
        turn: 4,
        source: { kind: 'system' },
        content: [{ type: 'text', text: 'do-not-capture' }],
      },
    };
    observer.handleSessionEvent(session, blockedEvent);
    const unknownEvent = {
      type: 'future/unknown-event',
      seq: 7,
      time: 7,
      data: { secret: 'sk-unknown123456' },
    };
    assert.equal(observer.handleSessionEvent(session, unknownEvent).inserted, 1);
    const stored = store.readSession({ host: 'dsh', session_id: session.id });
    assert.equal(stored.length, events.length + 2);
    const storedBySeq = new Map(stored.map((entry) => [entry.seq, entry]));
    for (const event of events) {
      const entry = storedBySeq.get(event.seq);
      assert.ok(entry);
      assert.deepEqual(entry.payload, publicPayload('dsh', event.type, event.data ?? {}));
    }
    assert.equal(JSON.stringify(storedBySeq.get(2).payload).includes('hello real'), true);
    assert.equal(JSON.stringify(storedBySeq.get(3).payload).includes('reply real'), true);
    assert.equal(JSON.stringify(storedBySeq.get(4).payload).includes('read_file'), true);
    assert.equal(JSON.stringify(storedBySeq.get(5).payload).includes('file body'), true);
    const blockedEntry = storedBySeq.get(6);
    assert.ok(blockedEntry);
    assert.deepEqual(blockedEntry.payload, publicPayload('dsh', blockedEvent.type, blockedEvent.data));
    assert.equal(JSON.stringify(blockedEntry.payload).includes('do-not-capture'), false);
    const unknownEntry = storedBySeq.get(7);
    assert.ok(unknownEntry);
    assert.deepEqual(unknownEntry.payload, {});
    assert.equal(JSON.stringify(unknownEntry).includes('sk-unknown123456'), false);
    observer.close();
  } finally {
    store?.close();
    removeTempDir(root);
  }
});

test('observer appends through residue store when capture is explicitly allowed, idempotent by seq', () => {
  const root = makeTempDir();
  const dataDir = path.join(root, 'data');
  let store = null;
  try {
    const projectDir = createProjectDir(root);
    const expectedProject = resolveProject({ cwd: projectDir, env: {} });
    const env = makeCaptureEnv(expectedProject);
    const session = makeSession(projectDir);
    store = openResidueStore({ dataDir });
    const observer = createDshResidueObserver({ store, dataDir, env });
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
    for (let i = 0; i < fixtureEvents.length; i += 1) {
      const fixtureEvent = fixtureEvents[i];
      assert.deepEqual(
        events[i].payload,
        publicPayload('dsh', fixtureEvent.type, fixtureEvent.data ?? {}),
      );
    }
    const unknownIndex = fixtureEvents.findIndex((event) => event.type === 'future/unknown-event');
    if (unknownIndex >= 0) assert.deepEqual(events[unknownIndex].payload, {});
    observer.close();
  } finally {
    store?.close();
    removeTempDir(root);
  }
});

test('capture is closed by default and no-project events do not create a store', () => {
  const root = makeTempDir();
  try {
    const projectDir = createProjectDir(root);
    const expectedProject = resolveProject({ cwd: projectDir, env: {} });
    const session = makeSession(projectDir);
    assert.equal(captureAllowed(expectedProject, {}), false);
    const closedData = path.join(root, 'closed-data');
    const closedObserver = createDshResidueObserver({ dataDir: closedData, env: {} });
    assert.equal(closedObserver.handleSessionEvent(session, makeUserEvent('denied', 1)), null);
    assert.equal(fs.existsSync(closedData), false);
    closedObserver.close();
    const allowEnv = makeCaptureEnv(expectedProject);
    const orphanData = path.join(root, 'orphan-data');
    const orphanObserver = createDshResidueObserver({ dataDir: orphanData, env: allowEnv });
    const orphanSession = { id: 'orphan-session', header: { id: 'orphan-session' } };
    assert.equal(orphanObserver.handleSessionEvent(orphanSession, makeUserEvent('orphan', 1)), null);
    assert.equal(fs.existsSync(orphanData), false);
    orphanObserver.close();
  } finally {
    removeTempDir(root);
  }
});

test('missing cwd is rejected even when the process cwd project is allowed', () => {
  const root = makeTempDir();
  const dataDir = path.join(root, 'cwdless-data');
  try {
    const processProject = resolveProject({ cwd: process.cwd(), env: {} });
    const env = makeCaptureEnv(processProject);
    assert.equal(captureAllowed(processProject, env), true);
    const observer = createDshResidueObserver({ dataDir, env });
    const session = { id: 'cwdless-session', header: { id: 'cwdless-session' } };
    assert.equal(observer.handleSessionEvent(session, makeUserEvent('must-reject', 1)), null);
    assert.equal(fs.existsSync(dataDir), false);
    observer.close();
  } finally {
    removeTempDir(root);
  }
});

test('observer rejects projects outside the allowlist and keeps lazy store closed until allowed', () => {
  const root = makeTempDir();
  const dataDir = path.join(root, 'lazy-data');
  try {
    const projectDirA = createProjectDir(root, 'project-a');
    const projectDirB = createProjectDir(root, 'project-b');
    const expectedA = resolveProject({ cwd: projectDirA, env: {} });
    const expectedB = resolveProject({ cwd: projectDirB, env: {} });
    const allowEnv = makeCaptureEnv(expectedA);
    assert.equal(captureAllowed(expectedA, allowEnv), true);
    assert.equal(captureAllowed(expectedB, allowEnv), false);
    const observer = createDshResidueObserver({ dataDir, env: allowEnv });
    const sessionB = makeSession(projectDirB, 'session-b');
    assert.equal(observer.handleSessionEvent(sessionB, makeUserEvent('blocked', 1)), null);
    assert.equal(fs.existsSync(dataDir), false);
    const sessionA = makeSession(projectDirA, 'session-a');
    const inserted = observer.handleSessionEvent(sessionA, makeUserEvent('allowed', 1));
    assert.equal(inserted.inserted, 1);
    observer.close();
    const reader = openResidueStore({ dataDir });
    try {
      const events = reader.readSession({ host: 'dsh', session_id: sessionA.id });
      assert.equal(events.length, 1);
      assert.equal(events[0].project, expectedA);
    } finally {
      reader.close();
    }
  } finally {
    removeTempDir(root);
  }
});

test('observer preserves missing seq behavior and redacts secrets in allowed projects', () => {
  const root = makeTempDir();
  const dataDir = path.join(root, 'data');
  let store = null;
  try {
    const projectDir = createProjectDir(root);
    const expectedProject = resolveProject({ cwd: projectDir, env: {} });
    const env = makeCaptureEnv(expectedProject);
    store = openResidueStore({ dataDir });
    const observer = createDshResidueObserver({ store, dataDir, env });
    const session = makeSession(projectDir, 'no-seq-session');
    const secret = 'sk-abcdef12345678';
    const result = observer.handleSessionEvent(session, makeUserEvent(secret, undefined));
    assert.equal(result.inserted, 1);
    assert.equal(result.results[0].seq, 1);
    const events = store.readSession({ host: 'dsh', session_id: session.id });
    assert.equal(events.length, 1);
    assert.equal(events[0].project, expectedProject);
    assert.equal(events[0].seq, 1);
    assert.equal(JSON.stringify(events[0]).includes(secret), false);
    const payloadText = JSON.stringify(events[0].payload);
    assert.equal(payloadText.includes(secret), false);
    assert.equal(payloadText.includes('[REDACTED:openai-key]'), true);
    observer.close();
  } finally {
    store?.close();
    removeTempDir(root);
  }
});

test('apply subscribes only to session/event, uses injected env data dir, and disposer closes capture', () => {
  const root = makeTempDir();
  const dataDir = path.join(root, 'env-data');
  try {
    const projectDir = createProjectDir(root);
    const expectedProject = resolveProject({ cwd: projectDir, env: {} });
    const env = makeCaptureEnv(expectedProject, { LAVATORY_HOME: dataDir });
    const session = makeSession(projectDir, 'session-dsh-apply');
    const listeners = new Map();
    const ctx = {
      on(event, handler) {
        listeners.set(event, handler);
        return () => listeners.delete(event);
      },
    };
    let dispose = null;
    try {
      dispose = apply(ctx, { env });
      assert.deepEqual([...listeners.keys()], ['session/event']);
      assert.equal(typeof dispose, 'function');
      const handler = listeners.get('session/event');
      for (const event of fixtureEvents) handler(session, event);
      dispose();
      assert.equal(listeners.has('session/event'), false);
      dispose();
      const reader = openResidueStore({ dataDir });
      try {
        const events = reader.readSession({ host: 'dsh', session_id: session.id });
        assert.equal(events.length, fixtureEvents.length);
        assert.ok(events.every((event) => event.project === expectedProject));
      } finally {
        reader.close();
      }
    } finally {
      try {
        if (typeof dispose === 'function') dispose();
      } catch {
      }
    }
  } finally {
    removeTempDir(root);
  }
});

test('mapper and store failures are swallowed and error logs omit payload and error message', () => {
  const root = makeTempDir();
  const dataDir = path.join(root, 'data');
  try {
    const projectDir = createProjectDir(root);
    const expectedProject = resolveProject({ cwd: projectDir, env: {} });
    const env = makeCaptureEnv(expectedProject);
    const errors = [];
    const failingStore = {
      appendEvents() {
        throw new Error('simulated disk failure sk-secretvalue123456');
      },
      close() {},
    };
    const observer = createDshResidueObserver({
      store: failingStore,
      dataDir,
      env,
      onError: (error) => errors.push(error),
    });
    const session = makeSession(projectDir, 'session-fail');
    const secret = 'sk-secretvalue123456';
    const result = observer.handleSessionEvent(session, makeUserEvent(secret, 1));
    assert.equal(result, null);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /simulated disk failure/);
    const missingSession = observer.handleSessionEvent({}, { type: 'turn/start', seq: 1 });
    assert.equal(missingSession, null);
    assert.equal(errors.length, 2);
    const logPath = path.join(dataDir, 'residue-capture-errors.jsonl');
    const text = fs.readFileSync(logPath, 'utf8');
    const lines = text.trim().split(String.fromCharCode(10));
    assert.equal(lines.length, 2);
    assert.equal(text.includes(secret), false);
    assert.equal(text.includes('simulated disk failure'), false);
    assert.equal(text.includes('user/message'), false);
    assert.equal(text.includes('turn/start'), false);
    for (const line of lines) {
      const entry = JSON.parse(line);
      assert.equal(entry.source, 'dsh-residue-observer');
      assert.equal(entry.error_code, 'capture_failed');
      assert.equal('event_type' in entry, false);
      assert.equal('error_type' in entry, false);
      assert.equal('message' in entry, false);
      assert.equal('payload' in entry, false);
    }
  } finally {
    removeTempDir(root);
  }
});
