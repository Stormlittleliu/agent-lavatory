import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../../src/hosts/dsh-plugin.mjs';
import { initWorkspace, readMap, saveCard } from '../../src/core/lav-engine.mjs';

const START_TIME = 1_000_000;
const TTL_MS = 1000;

let workspace;
let wrongRoot;
let cardVersion;

function makeTempDir(prefix = 'lav-dsh-prefetch-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initProject(dir) {
  const init = initWorkspace({
    workspace: dir,
    projectId: 'dsh-prefetch',
    projectSummary: 'DSH prefetch regression test project',
    domains: { core: 'Core behavior' },
  });
  assert.equal(init.ok, true);
  const saved = saveCard({
    workspace: dir,
    key: 'app-core',
    category: 'concept',
    domain: 'core',
    title: 'App core',
    summary: 'Tracks src/app.js',
    body: 'App core behavior.',
    waypoints: ['src/app.js'],
    expectedVersion: 0,
  });
  assert.equal(saved.ok, true);
  const card = readMap({ workspace: dir }).cards.find((item) => item.key === 'app-core');
  assert.ok(card);
  return card.version;
}

function enableFakeClock() {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  mock.timers.setTime(START_TIME);
}

function makeCtx(workingDirectory) {
  const listeners = new Map();
  let offCalls = 0;
  const ctx = {
    get(service) {
      if (service === 'workingDirectory' && workingDirectory !== undefined) {
        return { get: () => workingDirectory };
      }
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

function makeSession(id, cwd = workspace) {
  return {
    id,
    header: { cwd },
  };
}

function makeEvent(type, turn, step) {
  return {
    type,
    data: { turn, step },
  };
}

function makeExec({
  cwd = workspace,
  sid = 'sid-prefetch',
  name = 'write',
  args = { file_path: 'src/app.js', content: 'x' },
} = {}) {
  return {
    name,
    arguments: args,
    agent: {
      id: sid,
      session: {
        id: sid,
        header: { cwd },
      },
    },
  };
}

test.before(() => {
  workspace = makeTempDir();
  wrongRoot = path.join(workspace, 'wrong-root');
  fs.mkdirSync(wrongRoot, { recursive: true });
  cardVersion = initProject(workspace);
});

test.after(() => {
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true });
});

test('prefetch is off by default and requires explicit boolean opt-in', async () => {
  enableFakeClock();
  let dispose = null;
  try {
    for (const config of [{}, { prefetch: false }, { prefetch: 'true' }]) {
      const mockCtx = makeCtx();
      dispose = apply(mockCtx.ctx, { shadow: true, workspace, ttlMs: TTL_MS, ...config });
      await dispose.ready();
      assert.equal(mockCtx.list('tools/post-execute').length, 1);
      assert.equal(mockCtx.list('session/event').length, 0);
      const before = dispose.stats();
      assert.equal(before.registered, true);
      mockCtx.emit(
        'session/event',
        makeSession('sid-default-off'),
        makeEvent('step/start', 1, 1),
      );
      mock.timers.tick(TTL_MS * 5);
      const after = dispose.stats();
      assert.equal(after.prefetchSteps, 0);
      assert.equal(after.prefetchStarts, 0);
      assert.equal(after.prefetchReady, 0);
      assert.equal(after.readMapCalls, before.readMapCalls);
      dispose();
      dispose = null;
      assert.equal(mockCtx.list('tools/post-execute').length, 0);
    }
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
  }
});

test('wrong-root session events and invalid workspace roots do not prefetch', async () => {
  enableFakeClock();
  let dispose = null;
  try {
    const mockCtx = makeCtx(wrongRoot);
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();
    const baseline = dispose.stats();
    assert.equal(baseline.readMapCalls, 1);
    assert.equal(baseline.reloads, 1);

    mockCtx.emit(
      'session/event',
      makeSession('sid-wrong-header', wrongRoot),
      makeEvent('step/start', 1, 1),
    );
    mockCtx.emit(
      'session/event',
      makeSession('sid-wrong-service', workspace),
      makeEvent('step/start', 1, 1),
    );
    mock.timers.tick(TTL_MS * 5);
    assert.equal(dispose.stats().prefetchSteps, 0);
    assert.equal(dispose.stats().prefetchStarts, 0);
    assert.equal(dispose.stats().prefetchReady, 0);
    assert.equal(dispose.stats().readMapCalls, baseline.readMapCalls);
    assert.equal(dispose.stats().reloads, baseline.reloads);
    dispose();
    dispose = null;

    const relativeCtx = makeCtx();
    const relativeDispose = apply(relativeCtx.ctx, {
      shadow: true,
      workspace: 'relative/root',
      prefetch: true,
      ttlMs: TTL_MS,
    });
    assert.equal(relativeDispose.stats().registered, false);
    assert.equal(relativeCtx.list('tools/post-execute').length, 0);
    assert.equal(relativeCtx.list('session/event').length, 0);
    relativeDispose();
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
  }
});

test('prefetch lets a tool use the snapshot after the original TTL while awaiting a long model response', async () => {
  enableFakeClock();
  let dispose = null;
  try {
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();
    assert.equal(dispose.stats().cards, 1);

    const session = makeSession('sid-long-wait');
    mockCtx.emit('session/event', session, makeEvent('step/start', 1, 1));
    assert.equal(dispose.stats().prefetchSteps, 1);

    // Cross the prefetch lead but not the original expiry; the model response is still pending.
    mock.timers.tick(TTL_MS - 100);
    assert.equal(dispose.stats().prefetchStarts, 1);
    await dispose.ready();
    const warmed = dispose.stats();
    assert.equal(warmed.prefetchReady, 1);
    assert.equal(warmed.prefetchUsed, 0);
    assert.equal(warmed.readMapCalls, 2);
    assert.equal(warmed.reloads, 2);

    // Cross the original expiry but stay inside the prefetched snapshot's freshness.
    mock.timers.tick(200);
    const [handler] = mockCtx.list('tools/post-execute');
    const decision = { kind: 'accept', additionalContexts: ['unchanged'] };
    let nextCalls = 0;
    const got = await handler(
      makeExec({ sid: 'sid-long-wait', args: { file_path: 'src/app.js', content: 'x' } }),
      { isError: false, content: [] },
      async () => {
        nextCalls += 1;
        return decision;
      },
    );
    assert.equal(got, decision);
    assert.equal(nextCalls, 1);

    const stats = dispose.stats();
    assert.equal(stats.skipped, 0);
    assert.equal(stats.consumeCalls, 1);
    assert.equal(stats.hits, 1);
    assert.equal(stats.prefetchUsed, 1);
    assert.equal(stats.prefetchConsumed, 1);
    assert.equal(stats.readMapCalls, 2);
    assert.equal(stats.reloads, 2);
    assert.equal(stats.snapshotMisses, 0);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version: cardVersion });
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
  }
});

test('short requests ending early do not leave prefetch polling active', async () => {
  enableFakeClock();
  let dispose = null;
  try {
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();

    const session = makeSession('sid-short');
    mockCtx.emit('session/event', session, makeEvent('step/start', 1, 1));
    mockCtx.emit('session/event', session, makeEvent('turn/end', 1, 1));
    mock.timers.tick(TTL_MS * 5);

    const stats = dispose.stats();
    assert.equal(stats.prefetchSteps, 1);
    assert.equal(stats.prefetchStarts, 0);
    assert.equal(stats.prefetchReady, 0);
    assert.equal(stats.readMapCalls, 1);
    assert.equal(stats.reloads, 1);
    assert.equal(stats.workersStarted, 1);
    assert.equal(stats.activeWorkers, 0);
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
  }
});

test('a late old step/end does not stop prefetch for the new step in the same session', async () => {
  enableFakeClock();
  let dispose = null;
  try {
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();
    const session = makeSession('sid-late-step');

    // Strict DSH session/event shape: the step number lives in data.step, not event.step.
    const start1 = makeEvent('step/start', 1, 1);
    const start2 = makeEvent('step/start', 1, 2);
    const lateEnd1 = makeEvent('step/end', 1, 1);
    assert.deepEqual(start1, { type: 'step/start', data: { turn: 1, step: 1 } });
    assert.deepEqual(start2, { type: 'step/start', data: { turn: 1, step: 2 } });
    assert.deepEqual(lateEnd1, { type: 'step/end', data: { turn: 1, step: 1 } });
    assert.equal(Object.hasOwn(start1, 'step'), false);
    assert.equal(Object.hasOwn(lateEnd1, 'step'), false);

    mockCtx.emit('session/event', session, start1);
    mockCtx.emit('session/event', session, start2);
    mockCtx.emit('session/event', session, lateEnd1);
    assert.equal(dispose.stats().prefetchSteps, 2);

    mock.timers.tick(TTL_MS - 100);
    assert.equal(dispose.stats().prefetchStarts, 1);
    await dispose.ready();
    assert.equal(dispose.stats().prefetchReady, 1);

    // The matching end for step 2 still ends the active session.
    mockCtx.emit('session/event', session, makeEvent('step/end', 1, 2));
    mock.timers.tick(TTL_MS * 5);
    assert.equal(dispose.stats().prefetchStarts, 1);
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
  }
});

test('multiple sessions stay independent and dispose unregisters both listeners', async () => {
  enableFakeClock();
  let dispose = null;
  try {
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();
    const sessionA = makeSession('sid-a');
    const sessionB = makeSession('sid-b');

    mockCtx.emit('session/event', sessionA, makeEvent('step/start', 1, 1));
    mockCtx.emit('session/event', sessionB, makeEvent('step/start', 1, 1));
    assert.equal(dispose.stats().prefetchSteps, 2);
    mockCtx.emit('session/event', sessionA, makeEvent('step/end', 1, 1));

    mock.timers.tick(TTL_MS - 100);
    assert.equal(dispose.stats().prefetchStarts, 1);
    await dispose.ready();
    assert.equal(dispose.stats().prefetchReady, 1);

    dispose();
    const retained = dispose.stats();
    assert.equal(retained.registered, false);
    assert.equal(mockCtx.list('tools/post-execute').length, 0);
    assert.equal(mockCtx.list('session/event').length, 0);
    assert.equal(mockCtx.offCalls, 2);

    mockCtx.emit('session/event', sessionB, makeEvent('step/start', 2, 1));
    mock.timers.tick(TTL_MS * 5);
    const afterDispose = dispose.stats();
    assert.equal(afterDispose.registered, false);
    assert.equal(afterDispose.prefetchSteps, retained.prefetchSteps);
    assert.equal(afterDispose.prefetchStarts, retained.prefetchStarts);
    assert.equal(afterDispose.readMapCalls, retained.readMapCalls);
    assert.equal(afterDispose.workersStarted, retained.workersStarted);
    dispose = null;
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
  }
});

test('post-execute calls next once and passes result or error through unchanged', async () => {
  enableFakeClock();
  let dispose = null;
  try {
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();
    mockCtx.emit(
      'session/event',
      makeSession('sid-pass'),
      makeEvent('step/start', 1, 1),
    );
    const [handler] = mockCtx.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept', additionalContexts: ['keep-me'] };

    let calls = 0;
    const got = await handler(makeExec({ sid: 'sid-pass' }), result, async () => {
      calls += 1;
      return decision;
    });
    assert.equal(got, decision);
    assert.equal(calls, 1);

    const sentinel = new Error('next failure');
    let errorCalls = 0;
    await assert.rejects(
      () =>
        handler(makeExec({ sid: 'sid-pass' }), result, async () => {
          errorCalls += 1;
          throw sentinel;
        }),
      (error) => error === sentinel,
    );
    assert.equal(errorCalls, 1);
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
  }
});

test('in-flight prefetch is single-flight for concurrent events and tool calls', async () => {
  enableFakeClock();
  let dispose = null;
  try {
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();
    const sessionA = makeSession('sid-flight-a');
    const sessionB = makeSession('sid-flight-b');
    mockCtx.emit('session/event', sessionA, makeEvent('step/start', 1, 1));

    mock.timers.tick(TTL_MS - 250);
    const started = dispose.stats();
    assert.equal(started.prefetchStarts, 1);
    assert.equal(started.prefetchReady, 0);
    assert.equal(started.readMapCalls, 2);
    assert.equal(started.reloads, 2);
    assert.equal(started.workersStarted, 2);
    assert.equal(started.activeWorkers, 1);

    mockCtx.emit('session/event', sessionB, makeEvent('step/start', 2, 2));
    assert.equal(dispose.stats().prefetchSteps, 2);
    assert.equal(dispose.stats().prefetchStarts, 1);
    assert.equal(dispose.stats().readMapCalls, 2);
    assert.equal(dispose.stats().workersStarted, 2);

    // Move past the original cache expiry while the prefetch worker is still in flight.
    mock.timers.tick(250);
    const [handler] = mockCtx.list('tools/post-execute');
    const decision = { kind: 'accept' };
    let nextCalls = 0;
    const pending = handler(
      makeExec({ sid: 'sid-flight-tool' }),
      { isError: false, content: [] },
      async () => {
        nextCalls += 1;
        return decision;
      },
    );
    const during = dispose.stats();
    assert.equal(during.prefetchStarts, 1);
    assert.equal(during.readMapCalls, 2);
    assert.equal(during.reloads, 2);
    assert.equal(during.workersStarted, 2);
    assert.equal(during.activeWorkers, 1);
    assert.equal(during.skipped, 1);

    const got = await pending;
    assert.equal(got, decision);
    assert.equal(nextCalls, 1);
    await dispose.ready();
    const settled = dispose.stats();
    assert.equal(settled.prefetchStarts, 1);
    assert.equal(settled.prefetchReady, 1);
    assert.equal(settled.readMapCalls, 2);
    assert.equal(settled.reloads, 2);
    assert.equal(settled.workersStarted, 2);
    assert.equal(settled.workersStopped, 2);
    assert.equal(settled.activeWorkers, 0);
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
  }
});

test('data.turn and data.step take precedence over top-level event fields', async () => {
  enableFakeClock();
  let dispose = null;
  try {
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();
    const session = makeSession('sid-data-priority');

    mockCtx.emit('session/event', session, {
      type: 'step/start',
      turn: 9,
      step: 9,
      data: { turn: 1, step: 1 },
    });
    assert.equal(dispose.stats().prefetchSteps, 1);

    // If top-level step=1 were used, this would be rejected as a duplicate start.
    mockCtx.emit('session/event', session, {
      type: 'step/start',
      turn: 1,
      step: 1,
      data: { turn: 1, step: 2 },
    });
    assert.equal(dispose.stats().prefetchSteps, 2);

    // Matching data.step ends the session; the next same-step start is accepted again.
    mockCtx.emit('session/event', session, {
      type: 'step/end',
      turn: 1,
      step: 1,
      data: { turn: 1, step: 2 },
    });
    mockCtx.emit('session/event', session, {
      type: 'step/start',
      turn: 1,
      step: 1,
      data: { turn: 1, step: 2 },
    });
    assert.equal(dispose.stats().prefetchSteps, 3);

    const turnSession = makeSession('sid-turn-priority');
    mockCtx.emit('session/event', turnSession, {
      type: 'step/start',
      turn: 1,
      step: 1,
      data: { turn: 2, step: 1 },
    });
    assert.equal(dispose.stats().prefetchSteps, 4);

    // Top-level turn=1 must not match the active data.turn=2 session.
    mockCtx.emit('session/event', turnSession, {
      type: 'turn/end',
      turn: 1,
      data: { turn: 1 },
    });
    mockCtx.emit('session/event', turnSession, {
      type: 'step/start',
      turn: 1,
      step: 1,
      data: { turn: 1, step: 1 },
    });
    assert.equal(dispose.stats().prefetchSteps, 4);
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
  }
});

test('late old-turn end events with the same step do not stop prefetch, while matching ends stop even after cwd change', async () => {
  enableFakeClock();
  let dispose = null;
  try {
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();
    const session = makeSession('sid-cross-turn');

    mockCtx.emit('session/event', session, makeEvent('step/start', 2, 1));
    mockCtx.emit('session/event', session, makeEvent('turn/end', 1, 1));
    mockCtx.emit('session/event', session, makeEvent('assistant/message', 1, 1));
    mockCtx.emit('session/event', session, makeEvent('step/start', 2, 1));
    assert.equal(dispose.stats().prefetchSteps, 1);

    // Matching step/end still stops the active session when the session cwd changed.
    mockCtx.emit(
      'session/event',
      makeSession('sid-cross-turn', wrongRoot),
      makeEvent('step/end', 2, 1),
    );
    mockCtx.emit('session/event', session, makeEvent('step/start', 2, 1));
    assert.equal(dispose.stats().prefetchSteps, 2);

    const assistantSession = makeSession('sid-cross-turn-assistant');
    mockCtx.emit('session/event', assistantSession, makeEvent('step/start', 3, 1));
    assert.equal(dispose.stats().prefetchSteps, 3);
    mockCtx.emit(
      'session/event',
      makeSession('sid-cross-turn-assistant', wrongRoot),
      makeEvent('assistant/message', 3, 1),
    );
    mockCtx.emit('session/event', assistantSession, makeEvent('step/start', 3, 1));
    assert.equal(dispose.stats().prefetchSteps, 4);
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
  }
});

test('repeated same-step start does not extend the 120s prefetch session deadline', async () => {
  enableFakeClock();
  const longTtlMs = 131_000;
  let dispose = null;
  try {
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace,
      prefetch: true,
      ttlMs: longTtlMs,
    });
    await dispose.ready();
    const session = makeSession('sid-deadline');

    mockCtx.emit('session/event', session, makeEvent('step/start', 1, 1));
    assert.equal(dispose.stats().prefetchSteps, 1);

    mock.timers.tick(30_000);
    mockCtx.emit('session/event', session, makeEvent('step/start', 1, 1));
    assert.equal(dispose.stats().prefetchSteps, 1);

    // Past the original 120s deadline (but before the cache TTL prefetch due):
    // an incorrectly extended deadline would allow a prefetch to start.
    mock.timers.tick(100_000);
    const stats = dispose.stats();
    assert.equal(stats.prefetchSteps, 1);
    assert.equal(stats.prefetchStarts, 0);
    assert.equal(stats.prefetchReady, 0);
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
  }
});

test('policy epoch follows published snapshots rather than in-flight or failed request counts', async () => {
  enableFakeClock();
  const dir = makeTempDir();
  let dispose = null;
  try {
    const version = initProject(dir);
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace: dir,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();
    assert.equal(dispose.stats().cards, 1);

    const session = makeSession('sid-epoch', dir);
    mockCtx.emit('session/event', session, makeEvent('step/start', 1, 1));
    assert.equal(dispose.stats().prefetchSteps, 1);
    const [handler] = mockCtx.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept' };
    const run = async (sid = 'sid-epoch') => {
      let calls = 0;
      const got = await handler(
        makeExec({ cwd: dir, sid, args: { file_path: 'src/app.js', content: 'x' } }),
        result,
        async () => {
          calls += 1;
          return decision;
        },
      );
      assert.equal(got, decision);
      assert.equal(calls, 1);
    };

    await run();
    await run();
    let stats = dispose.stats();
    assert.equal(stats.hits, 1);
    assert.equal(stats.duplicates, 0);
    assert.equal(stats.consumeCalls, 2);
    assert.equal(stats.readMapCalls, 1);

    mock.timers.tick(TTL_MS - 250);
    stats = dispose.stats();
    assert.equal(stats.prefetchStarts, 1);
    assert.equal(stats.reloads, 2);
    assert.equal(stats.activeWorkers, 1);
    assert.equal(stats.prefetchReady, 0);

    let inflightNextCalls = 0;
    const inFlightRun = handler(
      makeExec({ cwd: dir, sid: 'sid-epoch', args: { file_path: 'src/app.js', content: 'x' } }),
      result,
      async () => {
        inflightNextCalls += 1;
        return decision;
      },
    );
    stats = dispose.stats();
    assert.equal(stats.duplicates, 0);
    assert.equal(stats.hits, 1);
    assert.equal(stats.consumeCalls, 3);
    assert.equal(stats.snapshotMisses, 0);
    assert.equal(stats.readMapCalls, 2);
    assert.equal(await inFlightRun, decision);
    assert.equal(inflightNextCalls, 1);

    await dispose.ready();
    stats = dispose.stats();
    assert.equal(stats.prefetchReady, 1);
    assert.equal(stats.reloads, 2);
    assert.equal(stats.cards, 1);

    await run();
    stats = dispose.stats();
    assert.equal(stats.consumeCalls, 4);
    assert.equal(stats.duplicates, 1);
    await run();
    stats = dispose.stats();
    assert.equal(stats.consumeCalls, 5);
    assert.equal(stats.duplicates, 1);
    assert.equal(stats.readMapCalls, 2);

    fs.rmSync(dir, { recursive: true, force: true });
    mock.timers.tick(TTL_MS - 250);
    stats = dispose.stats();
    assert.equal(stats.prefetchStarts, 2);
    assert.equal(stats.reloads, 3);
    assert.equal(stats.activeWorkers, 1);
    await dispose.ready();
    stats = dispose.stats();
    assert.equal(stats.readMapFailures, 1);
    assert.equal(stats.prefetchReady, 1);
    assert.equal(stats.cards, 1);
    assert.equal(stats.errors, 0);

    await run();
    stats = dispose.stats();
    assert.equal(stats.consumeCalls, 6);
    assert.equal(stats.hits, 1);
    assert.equal(stats.duplicates, 1);
    assert.equal(stats.snapshotMisses, 0);
    assert.equal(stats.prefetchUsed, 1);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version });
    dispose();
    dispose = null;
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('expired prefetch timeout sentinel retries after backoff with growth, while idle sessions do not poll', async () => {
  enableFakeClock();
  const dir = makeTempDir();
  let dispose = null;
  try {
    initProject(dir);
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace: dir,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();

    const session = makeSession('sid-retry', dir);
    mockCtx.emit('session/event', session, makeEvent('step/start', 1, 1));
    mock.timers.tick(TTL_MS - 250);
    let stats = dispose.stats();
    assert.equal(stats.prefetchStarts, 1);
    assert.equal(stats.activeWorkers, 1);
    assert.equal(stats.cards, 1);

    mock.timers.tick(10_000);
    stats = dispose.stats();
    assert.equal(stats.prefetchStarts, 1);
    assert.equal(stats.prefetchReady, 0);
    assert.equal(stats.readMapFailures, 1);
    assert.equal(stats.errors, 1);
    assert.equal(stats.cards, 0);
    assert.equal(stats.activeWorkers, 0);

    mock.timers.tick(249);
    assert.equal(dispose.stats().prefetchStarts, 1);
    mock.timers.tick(1);
    stats = dispose.stats();
    assert.equal(stats.prefetchStarts, 2);
    assert.equal(stats.readMapCalls, 3);
    assert.equal(stats.activeWorkers, 1);

    mock.timers.tick(10_000);
    stats = dispose.stats();
    assert.equal(stats.prefetchStarts, 2);
    assert.equal(stats.readMapFailures, 2);
    assert.equal(stats.errors, 2);
    assert.equal(stats.activeWorkers, 0);

    mock.timers.tick(499);
    assert.equal(dispose.stats().prefetchStarts, 2);
    mock.timers.tick(1);
    stats = dispose.stats();
    assert.equal(stats.prefetchStarts, 3);
    assert.equal(stats.readMapCalls, 4);
    assert.equal(stats.activeWorkers, 1);

    dispose();
    dispose = null;

    const idleCtx = makeCtx();
    dispose = apply(idleCtx.ctx, {
      shadow: true,
      workspace: dir,
      prefetch: true,
      ttlMs: TTL_MS,
    });
    await dispose.ready();
    const baseline = dispose.stats();
    mock.timers.tick(TTL_MS * 10);
    const idle = dispose.stats();
    assert.equal(idle.prefetchSteps, 0);
    assert.equal(idle.prefetchStarts, 0);
    assert.equal(idle.readMapCalls, baseline.readMapCalls);
    dispose();
    dispose = null;
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prefetchConsumed tracks any consumed prefetch snapshot while prefetchUsed keeps the previous cache TTL boundary', async () => {
  enableFakeClock();
  const dir = makeTempDir();
  let dispose = null;
  try {
    const version = initProject(dir);
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace: dir,
      prefetch: true,
    });
    await dispose.ready();
    const session = makeSession('sid-consumed', dir);
    mockCtx.emit('session/event', session, makeEvent('step/start', 1, 1));

    mock.timers.tick(14_000);
    let stats = dispose.stats();
    assert.equal(stats.prefetchStarts, 1);
    await dispose.ready();
    stats = dispose.stats();
    assert.equal(stats.prefetchReady, 1);
    assert.equal(stats.prefetchConsumed, 0);
    assert.equal(stats.prefetchUsed, 0);

    mock.timers.tick(14_000);
    stats = dispose.stats();
    assert.equal(stats.prefetchStarts, 2);
    await dispose.ready();
    stats = dispose.stats();
    assert.equal(stats.prefetchReady, 2);
    assert.equal(stats.prefetchConsumed, 0);
    assert.equal(stats.prefetchUsed, 0);

    const [handler] = mockCtx.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept' };
    const run = async () => {
      let calls = 0;
      const got = await handler(
        makeExec({ cwd: dir, sid: 'sid-consumed', args: { file_path: 'src/app.js', content: 'x' } }),
        result,
        async () => {
          calls += 1;
          return decision;
        },
      );
      assert.equal(got, decision);
      assert.equal(calls, 1);
    };

    mock.timers.tick(100);
    await run();
    stats = dispose.stats();
    assert.equal(stats.consumeCalls, 1);
    assert.equal(stats.hits, 1);
    assert.equal(stats.prefetchConsumed, 1);
    assert.equal(stats.prefetchUsed, 0);
    assert.ok(stats.prefetchUsed <= stats.prefetchConsumed);
    assert.ok(stats.prefetchConsumed <= stats.prefetchReady);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version });

    mock.timers.tick(1000);
    await run();
    stats = dispose.stats();
    assert.equal(stats.consumeCalls, 2);
    assert.equal(stats.prefetchConsumed, 1);
    assert.equal(stats.prefetchUsed, 1);
    assert.equal(stats.prefetchReady, 2);
    assert.ok(stats.prefetchUsed <= stats.prefetchConsumed);
    assert.ok(stats.prefetchConsumed <= stats.prefetchReady);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version });
    dispose();
    dispose = null;
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function childPrefetchScript(mode) {
  const pluginUrl = new URL('../../src/hosts/dsh-plugin.mjs', import.meta.url).href;
  const hangFirst = mode === 'initial-unref' || mode === 'initial-ready';
  const isInitial = hangFirst;
  return `
import { EventEmitter } from 'node:events';
import os from 'node:os';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { MessageChannel } from 'node:worker_threads';
import { mock } from 'node:test';

const require = createRequire(import.meta.url);
const wt = require('node:worker_threads');
const HANG_FIRST = ${hangFirst};
class FakeWorker extends EventEmitter {
  constructor() {
    super();
    const channel = new MessageChannel();
    this.port = channel.port1;
    this.peer = channel.port2;
    this.port.on('message', () => {});
    this.port.start();
    this.loads = 0;
    this.unrefCalls = 0;
    this.refCalls = 0;
    FakeWorker.instances.push(this);
  }
  postMessage(message) {
    FakeWorker.totalLoads += 1;
    this.loads += 1;
    this.lastId = message.id;
    if (!HANG_FIRST && FakeWorker.totalLoads === 1) {
      this.emit('message', { type: 'snapshot', id: message.id, ok: true, cards: [] });
    }
  }
  unref() {
    this.unrefCalls += 1;
    this.port.unref();
  }
  ref() {
    this.refCalls += 1;
    this.port.ref();
    if (!this.releaseScheduled) {
      this.releaseScheduled = true;
      setImmediate(() => {
        this.emit('message', { type: 'snapshot', id: this.lastId, ok: true, cards: [] });
      });
    }
  }
  terminate() {
    this.port.close();
    this.peer.close();
    return Promise.resolve(0);
  }
}
FakeWorker.instances = [];
FakeWorker.totalLoads = 0;
wt.Worker = FakeWorker;
syncBuiltinESMExports();

mock.timers.enable({ apis: ['setTimeout', 'Date'] });
mock.timers.setTime(1_000_000);
const { apply } = await import(${JSON.stringify(pluginUrl)});
const workspace = os.tmpdir();
const listeners = new Map();
const ctx = {
  get() {
    return undefined;
  },
  on(event, listener) {
    const list = listeners.get(event) ?? [];
    list.push(listener);
    listeners.set(event, list);
    return () => {};
  },
};
const emit = (event, ...args) => {
  for (const listener of [...(listeners.get(event) ?? [])]) listener(...args);
};
const dispose = apply(ctx, {
  shadow: true,
  workspace,
  prefetch: true,
  ttlMs: 1000,
});
${
  isInitial
    ? `
const initial = FakeWorker.instances[0];
if (FakeWorker.totalLoads !== 1 || initial.unrefCalls !== 1) {
  console.error('unexpected initial worker state');
  process.exit(1);
}
${
  mode === 'initial-unref'
    ? `
if (initial.refCalls !== 0) {
  console.error('background initial load was unexpectedly refed');
  process.exit(1);
}
console.log(JSON.stringify({
  phase: 'initial-unref',
  totalLoads: FakeWorker.totalLoads,
  initialUnrefCalls: initial.unrefCalls,
  initialRefCalls: initial.refCalls,
  activeWorkers: dispose.stats().activeWorkers,
}));
`
    : `
await dispose.ready();
if (initial.refCalls < 1) {
  console.error('explicit ready did not ref the in-flight initial worker');
  process.exit(1);
}
const stats = dispose.stats();
if (stats.cards !== 0 || stats.readMapFailures !== 0 || stats.activeWorkers !== 0) {
  console.error('explicit ready did not wait for the initial load');
  process.exit(1);
}
console.log(JSON.stringify({
  phase: 'initial-ready',
  totalLoads: FakeWorker.totalLoads,
  initialUnrefCalls: initial.unrefCalls,
  initialRefCalls: initial.refCalls,
  cards: stats.cards,
  activeWorkers: stats.activeWorkers,
}));
mock.timers.reset();
dispose();
`
}
`
    : `
await dispose.ready();
emit('session/event', { id: 'sid-child', header: { cwd: workspace } }, {
  type: 'step/start',
  data: { turn: 1, step: 1 },
});
mock.timers.tick(750);
const initial = FakeWorker.instances[0];
const prefetch = FakeWorker.instances.at(-1);
if (FakeWorker.totalLoads !== 2 || initial.unrefCalls !== 1) {
  console.error('unexpected initial worker state');
  process.exit(1);
}
if (prefetch.loads !== 1 || prefetch.unrefCalls !== 1) {
  console.error('prefetch worker was not unrefed');
  process.exit(1);
}
${
  mode === 'unref'
    ? `
if (prefetch.refCalls !== 0) {
  console.error('background prefetch was unexpectedly refed');
  process.exit(1);
}
console.log(JSON.stringify({
  phase: 'unref',
  totalLoads: FakeWorker.totalLoads,
  initialUnrefCalls: initial.unrefCalls,
  prefetchUnrefCalls: prefetch.unrefCalls,
  prefetchRefCalls: prefetch.refCalls,
  activeWorkers: dispose.stats().activeWorkers,
}));
`
    : `
await dispose.ready();
if (prefetch.refCalls < 1) {
  console.error('explicit ready did not ref the in-flight prefetch worker');
  process.exit(1);
}
if (dispose.stats().prefetchReady !== 1) {
  console.error('explicit ready resolved before the prefetch snapshot settled');
  process.exit(1);
}
console.log(JSON.stringify({
  phase: 'ready',
  totalLoads: FakeWorker.totalLoads,
  initialUnrefCalls: initial.unrefCalls,
  prefetchUnrefCalls: prefetch.unrefCalls,
  prefetchRefCalls: prefetch.refCalls,
  prefetchReady: dispose.stats().prefetchReady,
}));
mock.timers.reset();
dispose();
`
}
`
}
`;
}

test('all shadow workers are background and explicit dispose.ready refs any in-flight load', () => {
  const cases = [
    [
      'unref',
      {
        phase: 'unref',
        totalLoads: 2,
        initialUnrefCalls: 1,
        prefetchUnrefCalls: 1,
        prefetchRefCalls: 0,
        activeWorkers: 1,
      },
    ],
    [
      'ready',
      {
        phase: 'ready',
        totalLoads: 2,
        initialUnrefCalls: 1,
        prefetchUnrefCalls: 1,
        prefetchRefCalls: 1,
        prefetchReady: 1,
      },
    ],
    [
      'initial-unref',
      {
        phase: 'initial-unref',
        totalLoads: 1,
        initialUnrefCalls: 1,
        initialRefCalls: 0,
        activeWorkers: 1,
      },
    ],
    [
      'initial-ready',
      {
        phase: 'initial-ready',
        totalLoads: 1,
        initialUnrefCalls: 1,
        initialRefCalls: 1,
        cards: 0,
        activeWorkers: 0,
      },
    ],
  ];
  for (const [mode, expected] of cases) {
    const run = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', childPrefetchScript(mode)],
      {
        encoding: 'utf8',
        timeout: 5000,
      },
    );
    assert.equal(run.error, undefined, String(run.error));
    assert.equal(run.stderr, '');
    assert.equal(run.status, 0);
    assert.deepEqual(JSON.parse(run.stdout.trim()), expected);
  }
});

function childFailureScript(scenario) {
  const pluginUrl = new URL('../../src/hosts/dsh-plugin.mjs', import.meta.url).href;
  return `
import { EventEmitter } from 'node:events';
import os from 'node:os';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { MessageChannel } from 'node:worker_threads';
import { mock } from 'node:test';

const require = createRequire(import.meta.url);
const wt = require('node:worker_threads');
const SCENARIO = ${JSON.stringify(scenario)};
let ctorCount = 0;
let totalLoads = 0;
class FakeWorker extends EventEmitter {
  constructor() {
    super();
    ctorCount += 1;
    if (SCENARIO === 'ctor-throw' || (SCENARIO === 'prefetch-ctor-throw' && ctorCount > 1)) {
      throw new Error('worker constructor failed');
    }
    const channel = new MessageChannel();
    this.port = channel.port1;
    this.peer = channel.port2;
    this.port.on('message', () => {});
    this.port.start();
    this.unrefCalls = 0;
    this.refCalls = 0;
  }
  postMessage(message) {
    totalLoads += 1;
    const shouldThrow =
      SCENARIO === 'postmessage-throw' ||
      ((SCENARIO === 'prefetch-postmessage-throw' || SCENARIO === 'prefetch-ctor-throw') &&
        totalLoads > 1);
    if (shouldThrow) throw new Error('postMessage failed');
    this.emit('message', { type: 'snapshot', id: message.id, ok: true, cards: [] });
  }
  unref() {
    this.unrefCalls += 1;
    this.port.unref();
  }
  ref() {
    this.refCalls += 1;
    this.port.ref();
  }
  terminate() {
    this.port.close();
    this.peer.close();
    return Promise.resolve(0);
  }
}
wt.Worker = FakeWorker;
syncBuiltinESMExports();
mock.timers.enable({ apis: ['setTimeout', 'Date'] });
mock.timers.setTime(1_000_000);
const { apply } = await import(${JSON.stringify(pluginUrl)});
const workspace = os.tmpdir();
const listeners = new Map();
const ctx = {
  get() {
    return undefined;
  },
  on(event, listener) {
    const list = listeners.get(event) ?? [];
    list.push(listener);
    listeners.set(event, list);
    return () => {};
  },
};
const emit = (event, ...args) => {
  for (const listener of [...(listeners.get(event) ?? [])]) listener(...args);
};
const dispose = apply(ctx, {
  shadow: true,
  workspace,
  prefetch: true,
  ttlMs: 1000,
});
const pick = () => {
  const stats = dispose.stats();
  return {
    readMapCalls: stats.readMapCalls,
    reloads: stats.reloads,
    prefetchStarts: stats.prefetchStarts,
    prefetchReady: stats.prefetchReady,
    readMapFailures: stats.readMapFailures,
    errors: stats.errors,
    workersStarted: stats.workersStarted,
    workersStopped: stats.workersStopped,
    activeWorkers: stats.activeWorkers,
    cards: stats.cards,
  };
};
const isPrefetchScenario = SCENARIO.startsWith('prefetch-');
if (isPrefetchScenario) {
  await dispose.ready();
  emit('session/event', { id: 'sid-failure', header: { cwd: workspace } }, {
    type: 'step/start',
    data: { turn: 1, step: 1 },
  });
  mock.timers.tick(750);
}
const before = pick();
if (!isPrefetchScenario) mock.timers.tick(10_000);
const after = pick();
console.log(JSON.stringify({ scenario: SCENARIO, before, after, totalLoads, ctorCount }));
mock.timers.reset();
dispose();
`;
}

test('postMessage sync errors and Worker construction failures count one attempt and one failure', () => {
  const cases = [
    [
      'postmessage-throw',
      {
        readMapCalls: 1,
        reloads: 1,
        prefetchStarts: 0,
        prefetchReady: 0,
        readMapFailures: 1,
        errors: 1,
        workersStarted: 1,
        workersStopped: 1,
        activeWorkers: 0,
        cards: 0,
      },
      { totalLoads: 1, ctorCount: 1 },
    ],
    [
      'ctor-throw',
      {
        readMapCalls: 1,
        reloads: 1,
        prefetchStarts: 0,
        prefetchReady: 0,
        readMapFailures: 1,
        errors: 1,
        workersStarted: 0,
        workersStopped: 0,
        activeWorkers: 0,
        cards: 0,
      },
      { totalLoads: 0, ctorCount: 1 },
    ],
    [
      'prefetch-postmessage-throw',
      {
        readMapCalls: 2,
        reloads: 2,
        prefetchStarts: 1,
        prefetchReady: 0,
        readMapFailures: 1,
        errors: 1,
        workersStarted: 2,
        workersStopped: 2,
        activeWorkers: 0,
        cards: 0,
      },
      { totalLoads: 2, ctorCount: 2 },
    ],
    [
      'prefetch-ctor-throw',
      {
        readMapCalls: 2,
        reloads: 2,
        prefetchStarts: 1,
        prefetchReady: 0,
        readMapFailures: 1,
        errors: 1,
        workersStarted: 1,
        workersStopped: 1,
        activeWorkers: 0,
        cards: 0,
      },
      { totalLoads: 1, ctorCount: 2 },
    ],
  ];
  for (const [scenario, expected, counts] of cases) {
    const run = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', childFailureScript(scenario)],
      {
        encoding: 'utf8',
        timeout: 5000,
      },
    );
    assert.equal(run.error, undefined, String(run.error));
    assert.equal(run.stderr, '');
    assert.equal(run.status, 0);
    const out = JSON.parse(run.stdout.trim());
    assert.equal(out.scenario, scenario);
    assert.deepEqual(out.before, expected);
    assert.deepEqual(out.after, expected);
    assert.equal(out.totalLoads, counts.totalLoads);
    assert.equal(out.ctorCount, counts.ctorCount);
  }
});
