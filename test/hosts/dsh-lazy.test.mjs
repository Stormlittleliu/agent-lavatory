import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../../src/hosts/dsh-plugin.mjs';
import { initWorkspace, saveCard } from '../../src/core/lav-engine.mjs';

function makeTempDir(prefix = 'lav-dsh-lazy-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeCtx() {
  const listeners = new Map();
  let offCalls = 0;
  const ctx = {
    get() {
      return undefined;
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => {
        offCalls += 1;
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
    emit(event, ...args) {
      for (const listener of [...(listeners.get(event) ?? [])]) {
        listener(...args);
      }
    },
    get offCalls() {
      return offCalls;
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

function initProject(dir) {
  assert.equal(
    initWorkspace({
      workspace: dir,
      projectId: 'dsh-lazy',
      projectSummary: 'DSH lazy allocation test',
      domains: { core: 'Core behavior' },
    }).ok,
    true,
  );
  for (const [key, wp] of [
    ['card-a', 'src/a.js'],
    ['card-b', 'src/b.js'],
    ['card-c', 'src/c.js'],
  ]) {
    assert.equal(
      saveCard({
        workspace: dir,
        key,
        category: 'concept',
        domain: 'core',
        title: key,
        summary: `Tracks ${wp}`,
        body: 'Test card.',
        waypoints: [wp],
        expectedVersion: 0,
      }).ok,
      true,
    );
  }
}

test('default-off returns full stats contract and disposes safely without registering', () => {
  const dir = makeTempDir();
  try {
    const enabledMock = makeCtx();
    const enabledDispose = apply(enabledMock.ctx, { shadow: true, workspace: dir });
    const expectedKeys = Object.keys(enabledDispose.stats()).sort();
    enabledDispose();

    const cases = [
      [makeCtx().ctx, undefined],
      [makeCtx().ctx, { workspace: dir }],
      [makeCtx().ctx, { shadow: false, workspace: dir }],
      [makeCtx().ctx, { shadow: true }],
      [makeCtx().ctx, { shadow: true, workspace: 'relative/path' }],
      [{}, { shadow: true, workspace: dir }],
    ];
    for (const [ctx, config] of cases) {
      const dispose = apply(ctx, config);
      const before = dispose.stats();
      assert.deepEqual(Object.keys(before).sort(), expectedKeys);
      assert.equal(before.registered, false);
      assert.equal(before.readMapCalls, 0);
      assert.equal(before.duplicates, 0);
      assert.equal(before.capped, 0);
      assert.equal(before.dedupSize, 0);
      assert.equal(before.dedupSessions, 0);
      assert.equal(before.activeWorkers, 0);
      assert.equal(before.lastHit, null);

      dispose();
      dispose();
      const after = dispose.stats();
      assert.deepEqual(after, before);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('retains final duplicates, capped, and timing counts across dispose without prior stats()', async () => {
  const dir = makeTempDir();
  try {
    initProject(dir);
    const mockCtx = makeCtx();
    const dispose = apply(mockCtx.ctx, { shadow: true, workspace: dir, ttlMs: 15 });
    await dispose.ready();
    const [handler] = mockCtx.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const run = (filePath) =>
      handler(makeExec({ cwd: dir, sid: 'sid-retain', filePath }), result, async () => ({
        kind: 'accept',
      }));

    await run('src/a.js');
    await run('src/b.js');
    await new Promise((resolve) => setTimeout(resolve, 25));
    await run('src/c.js');
    await dispose.ready();
    await run('src/c.js');
    await run('src/a.js');

    // Call dispose directly without an intervening dispose.stats().
    dispose();
    const afterFirst = dispose.stats();
    dispose();
    const afterSecond = dispose.stats();

    assert.equal(afterFirst.hits, 2);
    assert.equal(afterFirst.capped, 1);
    assert.equal(afterFirst.duplicates, 1);
    assert.equal(afterFirst.dedupSize, 0);
    assert.equal(afterFirst.dedupSessions, 0);
    assert.equal(afterFirst.budgetExhaustedSessions, 1);
    assert.equal(afterFirst.budgetFirstBlockedSessions, 1);
    assert.equal(afterFirst.registered, false);
    assert.deepEqual(afterSecond, afterFirst);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prefetch tracks step/start and disposes session listener cleanly', async () => {
  const dir = makeTempDir();
  try {
    initProject(dir);
    const mockCtx = makeCtx();
    const dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace: dir,
      ttlMs: 100,
      prefetch: true,
    });
    await dispose.ready();
    assert.equal(mockCtx.list('tools/post-execute').length, 1);
    assert.equal(mockCtx.list('session/event').length, 1);

    mockCtx.emit(
      'session/event',
      { id: 'sid-prefetch', header: { cwd: dir } },
      { type: 'step/start', step: 1, turn: 1 },
    );
    const stats = dispose.stats();
    assert.equal(stats.prefetchSteps, 1);

    dispose();
    assert.equal(mockCtx.list('tools/post-execute').length, 0);
    assert.equal(mockCtx.list('session/event').length, 0);
    assert.equal(mockCtx.offCalls, 2);
    assert.equal(dispose.stats().prefetchSteps, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tools/post-execute registration failure closes scope, records one error, and returns idempotent unregistered dispose', async () => {
  const dir = makeTempDir();
  try {
    const onEvents = [];
    const offEvents = [];
    const ctx = {
      get() {
        return undefined;
      },
      on(event) {
        onEvents.push(event);
        if (event === 'tools/post-execute') {
          throw new Error('register failed');
        }
        return () => {
          offEvents.push(event);
        };
      },
      off(event) {
        offEvents.push(event);
      },
    };

    const dispose = apply(ctx, { shadow: true, workspace: dir, prefetch: true });
    assert.deepEqual(onEvents, ['tools/post-execute']);
    assert.deepEqual(offEvents, []);

    const before = dispose.stats();
    assert.equal(before.registered, false);
    assert.equal(before.errors, 1);
    assert.equal(before.readMapCalls, 0);
    assert.equal(before.workersStarted, 0);
    assert.equal(before.workersStopped, 0);
    assert.equal(before.activeWorkers, 0);
    assert.equal(before.prefetchStarts, 0);
    assert.equal(before.prefetchSteps, 0);
    assert.equal(before.dedupSize, 0);
    assert.equal(before.dedupSessions, 0);

    await dispose.ready();
    dispose();
    dispose();

    assert.deepEqual(offEvents, []);
    assert.deepEqual(dispose.stats(), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
