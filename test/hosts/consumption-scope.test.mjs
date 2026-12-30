import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createConsumptionScope,
  createMatcher,
  createPathIndex,
  offerContext,
} from '../../src/core/passive.mjs';
import { initWorkspace, saveCard } from '../../src/core/lav-engine.mjs';
import { apply } from '../../src/hosts/dsh-plugin.mjs';

const card = (key, waypoints, extra = {}) => ({
  key,
  category: 'concept',
  status: 'active',
  version: 1,
  waypoints,
  ...extra,
});

const evt = (overrides = {}) => ({
  host: 'dsh',
  sid: 's1',
  agent: 'main',
  cwd: '/repo',
  paths: [],
  ...overrides,
});

const ZERO_STATS = { dedupSize: 0, dedupSessions: 0, duplicates: 0, capped: 0 };

const ZERO_TIMING = {
  candidateEvents: 0,
  multiCandidateEvents: 0,
  snapshotMisses: 0,
  budgetExhaustedSessions: 0,
  budgetExhaustedPositionMin: 0,
  budgetExhaustedPositionMax: 0,
  budgetExhaustedPositionSum: 0,
  budgetFirstBlockedSessions: 0,
  budgetFirstBlockedPosition: 0,
  budgetFirstBlockedPositionMin: 0,
  budgetFirstBlockedPositionMax: 0,
  budgetFirstBlockedPositionSum: 0,
};

function makeTempDir(prefix = 'lav-scope-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeCtx() {
  const listeners = new Map();
  const ctx = {
    get() {
      return undefined;
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => {
        const current = listeners.get(event) ?? [];
        const index = current.indexOf(listener);
        if (index >= 0) current.splice(index, 1);
      };
    },
  };
  return {
    ctx,
    list(event) {
      return listeners.get(event) ?? [];
    },
  };
}

function makeExec({ cwd, sid = 'sid-1', filePath = 'src/a.js' }) {
  return {
    name: 'write',
    arguments: { file_path: filePath, content: 'x' },
    agent: {
      id: sid,
      session: {
        id: sid,
        header: { cwd },
      },
    },
  };
}

test('createConsumptionScope deduplicates and enforces budget across refreshed indexes', () => {
  const scope = createConsumptionScope();
  const indexA = createPathIndex({
    root: '/repo',
    cards: [card('alpha', ['src/a.js'], { version: 2 })],
  });
  const indexB = createPathIndex({
    root: '/repo',
    cards: [
      card('alpha', ['src/a.js'], { version: 2 }),
      card('beta', ['src/b.js'], { version: 1 }),
      card('gamma', ['src/c.js'], { version: 1 }),
    ],
  });

  assert.deepEqual(Object.keys(indexA), ['match']);
  assert.deepEqual(scope.offer(indexA, evt({ paths: ['src/a.js'] }), { epoch: 1 }), {
    key: 'alpha',
    version: 2,
  });
  assert.equal(scope.offer(indexB, evt({ paths: ['src/a.js'] }), { epoch: 2 }), null);
  assert.equal(scope.stats().duplicates, 1);

  assert.deepEqual(scope.offer(indexB, evt({ paths: ['src/b.js'] }), { epoch: 2 }), {
    key: 'beta',
    version: 1,
  });
  assert.equal(scope.offer(indexB, evt({ paths: ['src/c.js'] }), { epoch: 2 }), null);

  assert.deepEqual(scope.stats(), {
    dedupSize: 2,
    dedupSessions: 1,
    duplicates: 1,
    capped: 1,
  });
  const timing = scope.timing();
  assert.equal(timing.candidateEvents, 4);
  assert.equal(timing.budgetExhaustedSessions, 1);
  assert.equal(timing.budgetExhaustedPositionMin, 3);
  assert.equal(timing.budgetFirstBlockedSessions, 1);
  assert.equal(timing.budgetFirstBlockedPosition, 4);
});

test('createConsumptionScope instances keep state isolated', () => {
  const first = createConsumptionScope();
  const second = createConsumptionScope();
  const index = createPathIndex({
    root: '/repo',
    cards: [card('alpha', ['src/a.js'])],
  });

  assert.deepEqual(first.offer(index, evt({ paths: ['src/a.js'] })), { key: 'alpha', version: 1 });
  assert.equal(first.offer(index, evt({ paths: ['src/a.js'] })), null);
  first.noteSnapshotMiss();

  assert.deepEqual(second.stats(), ZERO_STATS);
  assert.deepEqual(second.timing(), ZERO_TIMING);
  assert.deepEqual(second.offer(index, evt({ paths: ['src/a.js'] })), { key: 'alpha', version: 1 });

  first.close();
  assert.equal(first.offer(index, evt({ sid: 'other', paths: ['src/a.js'] })), null);
  assert.deepEqual(
    second.offer(index, evt({ sid: 'other', paths: ['src/a.js'] })),
    { key: 'alpha', version: 1 },
  );
  assert.equal(second.stats().dedupSize, 2);
});

test('close is idempotent, clears stats/timing, disables offer and noteSnapshotMiss', () => {
  const scope = createConsumptionScope();
  let matchCalls = 0;
  const index = {
    match() {
      matchCalls += 1;
      return [{ key: 'alpha', version: 1, depth: 1, fallback: false }];
    },
  };

  assert.deepEqual(scope.offer(index, evt({ paths: ['src/a.js'] })), { key: 'alpha', version: 1 });
  scope.noteSnapshotMiss();
  assert.equal(scope.stats().dedupSize, 1);
  assert.equal(scope.timing().snapshotMisses, 1);
  assert.equal(matchCalls, 1);

  assert.equal(scope.close(), undefined);
  assert.equal(scope.close(), undefined);
  assert.deepEqual(scope.stats(), ZERO_STATS);
  assert.deepEqual(scope.timing(), ZERO_TIMING);

  assert.equal(scope.offer(index, evt({ sid: 's2', paths: ['src/a.js'] })), null);
  assert.equal(matchCalls, 1);
  scope.noteSnapshotMiss();
  assert.deepEqual(scope.stats(), ZERO_STATS);
  assert.deepEqual(scope.timing(), ZERO_TIMING);
});

test('offerContext rejects unsafe keys and non-positive or non-integer versions', () => {
  const index = { match: () => [] };
  const badHits = [
    null,
    undefined,
    {},
    { key: '', version: 1 },
    { key: '   ', version: 1 },
    { key: '../evil', version: 1 },
    { key: 'bad key', version: 1 },
    { key: 'UPPER', version: 1 },
    { key: '-lead', version: 1 },
    { key: 'a'.repeat(81), version: 1 },
    { key: 123, version: 1 },
    { key: 'valid-key', version: 0 },
    { key: 'valid-key', version: -1 },
    { key: 'valid-key', version: 1.5 },
    { key: 'valid-key', version: NaN },
    { key: 'valid-key', version: Infinity },
    { key: 'valid-key', version: '1' },
    { key: 'valid-key', version: null },
  ];

  for (const hit of badHits) {
    const policy = { decide: () => ({ hit, reason: 'selected' }) };
    assert.equal(offerContext(index, policy, evt()), null);
  }

  const goodPolicy = {
    decide: () => ({ hit: { key: 'safe_card.1-a', version: 3, extra: 'ignored' }, reason: 'selected' }),
  };
  const accepted = offerContext(index, goodPolicy, evt());
  assert.deepEqual(accepted, { key: 'safe_card.1-a', version: 3 });
  assert.deepEqual(Object.keys(accepted), ['key', 'version']);

  const throwingIndex = {
    match() {
      throw new Error('match boom');
    },
  };
  assert.throws(() => offerContext(throwingIndex, goodPolicy, evt()), /match boom/);

  const scope = createConsumptionScope();
  assert.throws(() => scope.offer(throwingIndex, evt()), /match boom/);
});

test('createMatcher preserves consume error boundary and exposes match', () => {
  const matcher = createMatcher({
    root: '/repo',
    cards: [card('alpha', ['src/a.js'])],
  });
  assert.equal(typeof matcher.match, 'function');
  assert.equal(typeof matcher.consume, 'function');

  const throwingEvent = {};
  Object.defineProperty(throwingEvent, 'host', {
    get() {
      throw new Error('event boom');
    },
  });
  assert.equal(matcher.consume(throwingEvent), null);
  assert.deepEqual(matcher.consume(evt({ paths: ['src/a.js'] })), { key: 'alpha', version: 1 });
  assert.equal(matcher.consume(evt({ paths: ['src/a.js'] })), null);
});

test('DSH keeps one scope across index refresh, emits hitNotice once on TTY, and retains timing on dispose', async () => {
  const dir = makeTempDir();
  const originalIsTTY = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
  const originalWrite = process.stderr.write;
  const writes = [];
  let dispose = null;

  try {
    const init = initWorkspace({
      workspace: dir,
      projectId: 'scope-dsh',
      projectSummary: 'DSH scope lifecycle test',
      domains: { core: 'Core behavior' },
    });
    assert.equal(init.ok, true);
    assert.equal(
      saveCard({
        workspace: dir,
        key: 'alpha',
        category: 'concept',
        domain: 'core',
        title: 'Alpha',
        summary: 'Tracks src/a.js',
        body: 'Alpha body.',
        waypoints: ['src/a.js'],
        expectedVersion: 0,
      }).ok,
      true,
    );
    assert.equal(
      saveCard({
        workspace: dir,
        key: 'beta',
        category: 'concept',
        domain: 'core',
        title: 'Beta',
        summary: 'Tracks src/b.js',
        body: 'Beta body.',
        waypoints: ['src/b.js'],
        expectedVersion: 0,
      }).ok,
      true,
    );

    Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true });
    process.stderr.write = (chunk) => {
      writes.push(String(chunk));
      return true;
    };

    const mock = makeCtx();
    dispose = apply(mock.ctx, { shadow: true, workspace: dir, ttlMs: 20, hitNotice: true });
    await dispose.ready();
    const [handler] = mock.list('tools/post-execute');
    const decision = { kind: 'accept', additionalContexts: ['keep'] };

    assert.equal(await handler(makeExec({ cwd: dir, filePath: 'src/a.js' }), { isError: false }, async () => decision), decision);
    assert.equal(writes.length, 1);
    assert.equal(dispose.stats().hits, 1);

    // Wait for TTL expiry to trigger snapshot refresh and rebuild index.
    await new Promise((resolve) => setTimeout(resolve, 35));
    assert.equal(await handler(makeExec({ cwd: dir, filePath: 'src/a.js' }), { isError: false }, async () => decision), decision);
    await dispose.ready();
    assert.equal(dispose.stats().reloads, 2);
    assert.equal(dispose.stats().snapshotMisses, 1);

    // Same card on refreshed index must be deduped by the same scope.
    assert.equal(await handler(makeExec({ cwd: dir, filePath: 'src/a.js' }), { isError: false }, async () => decision), decision);
    assert.equal(dispose.stats().hits, 1);
    assert.equal(dispose.stats().duplicates, 1);

    // Second distinct card hits, still only one hitNotice emitted.
    assert.equal(await handler(makeExec({ cwd: dir, filePath: 'src/b.js' }), { isError: false }, async () => decision), decision);
    assert.equal(dispose.stats().hits, 2);
    assert.equal(writes.length, 1);
    assert.deepEqual(decision, { kind: 'accept', additionalContexts: ['keep'] });

    const beforeDispose = dispose.stats();
    assert.equal(beforeDispose.candidateEvents, 3);
    assert.equal(beforeDispose.budgetExhaustedSessions, 1);
    assert.equal(beforeDispose.dedupSize, 2);

    dispose();
    dispose();
    const afterDispose = dispose.stats();
    assert.equal(afterDispose.registered, false);
    assert.equal(afterDispose.dedupSize, 0);
    assert.equal(afterDispose.dedupSessions, 0);
    assert.equal(afterDispose.candidateEvents, 3);
    assert.equal(afterDispose.snapshotMisses, 1);
    assert.equal(afterDispose.budgetExhaustedSessions, 1);

    // Events after dispose do not change retained stats/timing.
    await handler(makeExec({ cwd: dir, filePath: 'src/b.js' }), { isError: false }, async () => decision);
    assert.equal(dispose.stats().candidateEvents, 3);
    assert.equal(dispose.stats().snapshotMisses, 1);
    dispose = null;
  } finally {
    if (dispose) dispose();
    process.stderr.write = originalWrite;
    if (originalIsTTY) {
      Object.defineProperty(process.stderr, 'isTTY', originalIsTTY);
    } else {
      delete process.stderr.isTTY;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
