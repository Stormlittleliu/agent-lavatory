import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  archiveCard,
  initWorkspace,
  readMap,
  readPassiveSnapshot,
  saveCard,
  setFocus,
} from '../../src/core/lav-engine.mjs';

const WORKER_URL = new URL('../../src/hosts/passive-snapshot-worker.mjs', import.meta.url);
const FIVE_FIELDS = ['category', 'key', 'status', 'version', 'waypoints'];

function makeTempDir(prefix = 'lav-passive-snapshot-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function projectCard(card) {
  return {
    key: card.key,
    version: card.version,
    waypoints: card.waypoints,
    status: card.status,
    category: card.category,
  };
}

function projectedDefaultMap(dir) {
  const map = readMap({ workspace: dir });
  assert.equal(map.ok, true);
  return {
    workspace: map.workspace,
    cards: map.cards.map(projectCard),
  };
}

function sendWorkerLoad(worker, message = { type: 'load', id: 1 }) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      worker.off('message', onMessage);
      worker.off('error', onError);
    };
    const onMessage = (reply) => {
      if (!reply || reply.type !== 'snapshot' || reply.id !== message.id) return;
      cleanup();
      resolve(reply);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.postMessage(message);
  });
}

function save(workspace, spec) {
  const res = saveCard({
    workspace,
    expectedVersion: 0,
    ...spec,
  });
  assert.equal(res.ok, true, `saveCard(${spec.key}) failed: ${res.code} ${res.message}`);
  return res;
}

test('readPassiveSnapshot strictly matches default readMap().cards five-field projection with focus and multi-domain order', async () => {
  const dir = makeTempDir();
  try {
    const init = initWorkspace({
      workspace: dir,
      projectId: 'passive-snapshot',
      projectSummary: 'Passive snapshot test project',
      domains: { core: 'Core behavior', alpha: 'Alpha behavior', zeta: 'Zeta behavior' },
    });
    assert.equal(init.ok, true);

    const focus = setFocus({
      workspace: dir,
      summary: 'Focus must never enter the passive snapshot',
      body: 'FOCUS-BODY-MARKER',
      nextSteps: ['Keep shadow snapshot lightweight'],
    });
    assert.equal(focus.ok, true);

    save(dir, {
      key: 'zeta-decision',
      category: 'decision',
      domain: 'zeta',
      title: 'Zeta decision',
      summary: 'Zeta decision summary',
      body: 'ZETA-BODY-MARKER',
      waypoints: ['src/zeta/decision.js'],
    });
    save(dir, {
      key: 'core-decision',
      category: 'decision',
      domain: 'core',
      title: 'Core decision',
      summary: 'Core decision summary',
      body: 'CORE-DECISION-BODY-MARKER',
      waypoints: ['src/core/decision.js'],
    });
    save(dir, {
      key: 'core-note',
      category: 'note',
      domain: 'core',
      title: 'Core note',
      summary: 'Core note summary',
      body: 'CORE-NOTE-BODY-MARKER',
      epistemic: 'observation',
      waypoints: ['src/core/note.js'],
    });
    save(dir, {
      key: 'core-note-neg',
      category: 'note',
      domain: 'core',
      title: 'Core negative note',
      summary: 'Core negative note summary',
      body: 'CORE-NEG-BODY-MARKER',
      epistemic: 'negative',
      recheck: 'Re-read src/core/negative.js before trusting this',
      waypoints: ['src/core/negative.js'],
    });
    save(dir, {
      key: 'core-concept-b',
      category: 'concept',
      domain: 'core',
      title: 'Core concept B',
      summary: 'Core concept B summary',
      body: 'CORE-CONCEPT-B-BODY-MARKER',
      waypoints: ['src/core/b.js'],
    });
    save(dir, {
      key: 'core-concept-a',
      category: 'concept',
      domain: 'core',
      title: 'Core concept A',
      summary: 'Core concept A summary',
      body: 'CORE-CONCEPT-A-BODY-MARKER',
      waypoints: ['src/core/a.js'],
    });
    save(dir, {
      key: 'alpha-concept',
      category: 'concept',
      domain: 'alpha',
      title: 'Alpha concept',
      summary: 'Alpha concept summary',
      body: 'ALPHA-BODY-MARKER',
      waypoints: ['src/alpha/a.js', 'src/alpha/b.js'],
    });
    save(dir, {
      key: 'global-concept',
      category: 'concept',
      domain: 'global',
      title: 'Global concept',
      summary: 'Global concept summary',
      body: 'GLOBAL-BODY-MARKER',
      waypoints: ['src/global.js'],
    });

    const expected = projectedDefaultMap(dir);
    assert.deepEqual(
      expected.cards.map((card) => card.key),
      [
        'global-concept',
        'alpha-concept',
        'core-concept-a',
        'core-concept-b',
        'core-decision',
        'core-note',
        'core-note-neg',
        'zeta-decision',
      ],
    );

    const snapshot = readPassiveSnapshot({ workspace: dir });
    assert.equal(snapshot.ok, true);
    assert.equal(snapshot.workspace, expected.workspace);
    assert.deepEqual(snapshot.cards, expected.cards);
    assert.equal(snapshot.cards.some((card) => card.key === 'current'), false);
    for (const card of snapshot.cards) {
      assert.deepEqual(Object.keys(card).sort(), FIVE_FIELDS);
      assert.equal(card.body, undefined);
      assert.equal(card.title, undefined);
      assert.equal(card.summary, undefined);
      assert.equal(card.domain, undefined);
    }
    const serialized = JSON.stringify(snapshot);
    assert.equal(serialized.includes('-BODY-MARKER'), false);
    assert.equal(serialized.includes('Focus must never enter'), false);

    const worker = new Worker(WORKER_URL, {
      execArgv: [],
      workerData: { workspace: dir },
    });
    try {
      worker.postMessage({ type: 'ignored', id: 6 });
      const reply = await sendWorkerLoad(worker, { type: 'load', id: 7 });
      assert.deepEqual(reply, {
        type: 'snapshot',
        id: 7,
        ok: true,
        cards: expected.cards,
      });
      for (const card of reply.cards) {
        assert.deepEqual(Object.keys(card).sort(), FIVE_FIELDS);
      }
    } finally {
      await worker.terminate();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readPassiveSnapshot tracks version updates and removes archived cards identically to readMap', () => {
  const dir = makeTempDir();
  try {
    assert.equal(initWorkspace({ workspace: dir, projectId: 'passive-versions' }).ok, true);
    save(dir, {
      key: 'live-card',
      category: 'concept',
      domain: 'core',
      title: 'Live card',
      summary: 'Live card summary',
      body: 'Live body v1',
      waypoints: ['src/live.js'],
    });
    save(dir, {
      key: 'archived-card',
      category: 'concept',
      domain: 'core',
      title: 'Archived card',
      summary: 'Archived card summary',
      body: 'Archived body v1',
      waypoints: ['src/archived.js'],
    });

    let snapshot = readPassiveSnapshot({ workspace: dir });
    assert.deepEqual(snapshot.cards, projectedDefaultMap(dir).cards);
    assert.deepEqual(
      snapshot.cards.map((card) => [card.key, card.version, card.status]),
      [
        ['archived-card', 1, 'active'],
        ['live-card', 1, 'active'],
      ],
    );

    const updated = saveCard({
      workspace: dir,
      key: 'live-card',
      category: 'concept',
      domain: 'core',
      title: 'Live card',
      summary: 'Live card summary v2',
      body: 'Live body v2',
      waypoints: ['src/live.js', 'src/live-extra.js'],
      expectedVersion: 1,
    });
    assert.equal(updated.ok, true);
    snapshot = readPassiveSnapshot({ workspace: dir });
    assert.deepEqual(snapshot.cards, projectedDefaultMap(dir).cards);
    const live = snapshot.cards.find((card) => card.key === 'live-card');
    assert.deepEqual(live, {
      key: 'live-card',
      version: 2,
      waypoints: ['src/live.js', 'src/live-extra.js'],
      status: 'active',
      category: 'concept',
    });

    const archived = archiveCard({
      workspace: dir,
      key: 'archived-card',
      expectedVersion: 1,
    });
    assert.equal(archived.ok, true);
    snapshot = readPassiveSnapshot({ workspace: dir });
    assert.deepEqual(snapshot.cards, projectedDefaultMap(dir).cards);
    assert.deepEqual(snapshot.cards.map((card) => card.key), ['live-card']);
    assert.equal(snapshot.cards.some((card) => card.key === 'archived-card'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readPassiveSnapshot returns NOT_INITIALIZED and worker isolates uninitialized or non-absolute workspaces', async () => {
  const dir = makeTempDir();
  try {
    const res = readPassiveSnapshot({ workspace: dir });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'NOT_INITIALIZED');
    assert.equal(res.workspace, path.resolve(dir));
    assert.equal(res.has_public_menu, false);

    const uninitializedWorker = new Worker(WORKER_URL, {
      execArgv: [],
      workerData: { workspace: dir },
    });
    try {
      const reply = await sendWorkerLoad(uninitializedWorker, { type: 'load', id: 11 });
      assert.deepEqual(reply, {
        type: 'snapshot',
        id: 11,
        ok: false,
        kind: 'unavailable',
      });
    } finally {
      await uninitializedWorker.terminate();
    }

    const relativeWorker = new Worker(WORKER_URL, {
      execArgv: [],
      workerData: { workspace: 'relative/workspace' },
    });
    try {
      const reply = await sendWorkerLoad(relativeWorker, { type: 'load', id: 12 });
      assert.deepEqual(reply, {
        type: 'snapshot',
        id: 12,
        ok: false,
        kind: 'unavailable',
      });
    } finally {
      await relativeWorker.terminate();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
