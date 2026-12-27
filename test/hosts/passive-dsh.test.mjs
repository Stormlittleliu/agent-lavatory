import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { apply } from '../../src/hosts/dsh-plugin.mjs';
import { initWorkspace, readMap, saveCard } from '../../src/core/lav-engine.mjs';

function makeTempDir(prefix = 'lav-dsh-passive-') {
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

function makeExec({
  cwd,
  sid = 'sid-1',
  name = 'write',
  args = { file_path: 'src/app.js', content: 'x' },
  agentId = sid,
} = {}) {
  return {
    name,
    arguments: args,
    agent: {
      id: agentId,
      session: {
        id: sid,
        header: { cwd },
      },
    },
  };
}

function initProject(dir) {
  const init = initWorkspace({
    workspace: dir,
    projectId: 'dsh-passive',
    projectSummary: 'DSH passive plugin test project',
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

test('apply is a non-constructible arrow export shared by named and default exports', async () => {
  const mod = await import('../../src/hosts/dsh-plugin.mjs');
  assert.equal(Object.hasOwn(mod.apply, 'prototype'), false);
  assert.equal(mod.apply.prototype, undefined);
  assert.equal(mod.default.apply, mod.apply);
  assert.equal(mod.name, 'mcp-agent-lavatory');
  assert.deepEqual(mod.inject, []);
  assert.throws(() => new mod.apply({}, {}), TypeError);
});

test('apply is a pure noop unless shadow===true and workspace is explicitly absolute', () => {
  const dir = makeTempDir();
  try {
    const configs = [
      undefined,
      {},
      { shadow: true },
      { shadow: false, workspace: dir },
      { shadow: 'true', workspace: dir },
      { shadow: true, workspace: 'relative/workspace' },
    ];
    for (const config of configs) {
      const mock = makeCtx();
      const dispose = apply(mock.ctx, config);
      assert.equal(typeof dispose, 'function');
      assert.equal(mock.list('tools/post-execute').length, 0);
      assert.equal(mock.offCalls, 0);
      const stats = dispose.stats();
      assert.equal(stats.registered, false);
      assert.equal(stats.readMapCalls, 0);
      dispose();
      dispose();
    }

    const mock = makeCtx();
    const dispose = apply(mock.ctx, { shadow: true, workspace: dir });
    assert.equal(mock.list('tools/post-execute').length, 1);
    assert.equal(dispose.stats().registered, true);
    assert.equal(dispose.stats().readMapCalls, 1);
    dispose();
    assert.equal(mock.list('tools/post-execute').length, 0);
    assert.equal(mock.offCalls, 1);
    assert.equal(dispose.stats().registered, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('delegates next once, passes result/error through unchanged, and handles no library', async () => {
  const dir = makeTempDir();
  try {
    const mock = makeCtx();
    const dispose = apply(mock.ctx, { shadow: true, workspace: dir, ttlMs: 1000 });
    await dispose.ready();
    const [handler] = mock.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept', additionalContexts: ['keep-me'] };

    let calls = 0;
    const got = await handler(makeExec({ cwd: dir }), result, async () => {
      calls += 1;
      return decision;
    });
    assert.equal(got, decision);
    assert.equal(calls, 1);

    let callsSecond = 0;
    const gotSecond = await handler(
      makeExec({ cwd: dir, sid: 'sid-2', name: 'read', args: { file_path: 'src/b.js' } }),
      result,
      async () => {
        callsSecond += 1;
        return decision;
      },
    );
    assert.equal(gotSecond, decision);
    assert.equal(callsSecond, 1);

    let stats = dispose.stats();
    assert.equal(stats.events, 2);
    assert.equal(stats.readMapCalls, 1);
    assert.equal(stats.readMapFailures, 1);
    assert.equal(stats.normalized, 2);
    assert.equal(stats.skipped, 2);
    assert.equal(stats.consumeCalls, 0);
    assert.equal(stats.snapshotMisses, 2);
    assert.equal(stats.candidateEvents, 0);
    assert.equal(stats.budgetExhaustedSessions, 0);
    assert.equal(stats.cards, 0);
    assert.equal(stats.hits, 0);
    assert.equal(stats.errors, 0);
    assert.deepEqual(stats.lastHit, null);

    const sentinel = new Error('next failure');
    let callsError = 0;
    await assert.rejects(
      () => handler(makeExec({ cwd: dir }), { isError: true, error: { message: 'x' }, content: [] }, async () => {
        callsError += 1;
        throw sentinel;
      }),
      (error) => error === sentinel,
    );
    assert.equal(callsError, 1);
    stats = dispose.stats();
    assert.equal(stats.events, 3);
    assert.equal(stats.readMapCalls, 1);
    assert.deepEqual(decision, { kind: 'accept', additionalContexts: ['keep-me'] });
    dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('skips missing sid, conflicting ids, missing/relative cwd, and cross-project events', async () => {
  const dir = makeTempDir();
  const other = makeTempDir();
  try {
    const version = initProject(dir);
    const mock = makeCtx();
    const dispose = apply(mock.ctx, { shadow: true, workspace: dir });
    await dispose.ready();
    const baselineReadMapCalls = dispose.stats().readMapCalls;
    assert.equal(baselineReadMapCalls, 1);
    const [handler] = mock.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept' };
    const base = makeExec({ cwd: dir });

    const invalid = [
      { name: 'write', arguments: {} },
      { name: 'write', arguments: {}, agent: { session: { header: { cwd: dir } } } },
      { ...base, agent: { ...base.agent, id: 'different' } },
      { ...base, agent: { ...base.agent, session: { id: 'sid-1', header: {} } } },
      { ...base, agent: { ...base.agent, session: { id: 'sid-1', header: { cwd: 'relative' } } } },
      makeExec({ cwd: other, sid: 'other-sid' }),
    ];

    for (const exec of invalid) {
      let calls = 0;
      const got = await handler(exec, result, async () => {
        calls += 1;
        return decision;
      });
      assert.equal(got, decision);
      assert.equal(calls, 1);
    }

    const stats = dispose.stats();
    assert.equal(stats.events, invalid.length);
    assert.equal(stats.skipped, invalid.length);
    assert.equal(stats.normalized, 0);
    assert.equal(stats.consumeCalls, 0);
    assert.equal(stats.readMapCalls, baselineReadMapCalls);
    assert.equal(stats.hits, 0);
    assert.equal(version, 1);
    dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('skips error results, aborted signals, and parent calls while delegating next once', async () => {
  const dir = makeTempDir();
  try {
    initProject(dir);
    const mock = makeCtx();
    const dispose = apply(mock.ctx, { shadow: true, workspace: dir });
    await dispose.ready();
    const baselineReadMapCalls = dispose.stats().readMapCalls;
    assert.equal(baselineReadMapCalls, 1);
    const [handler] = mock.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept' };
    const base = makeExec({ cwd: dir, sid: 'sid-guards' });
    const cases = [
      [base, { isError: true, error: { message: 'failed' }, content: [] }],
      [{ ...base, signal: { aborted: true } }, result],
      [{ ...base, parent: { token: 'parent-call' } }, result],
    ];

    for (const [exec, outcome] of cases) {
      let calls = 0;
      const got = await handler(exec, outcome, async () => {
        calls += 1;
        return decision;
      });
      assert.equal(got, decision);
      assert.equal(calls, 1);
    }

    const stats = dispose.stats();
    assert.equal(stats.events, cases.length);
    assert.equal(stats.skipped, cases.length);
    assert.equal(stats.normalized, 0);
    assert.equal(stats.readMapCalls, baselineReadMapCalls);
    assert.equal(stats.hits, 0);
    dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects readMap results whose workspace root differs from the explicit workspace', async () => {
  const dir = makeTempDir();
  const sub = path.join(dir, 'nested');
  try {
    initProject(dir);
    fs.mkdirSync(sub, { recursive: true });
    const mock = makeCtx();
    const dispose = apply(mock.ctx, { shadow: true, workspace: sub });
    await dispose.ready();
    const [handler] = mock.list('tools/post-execute');
    const decision = { kind: 'accept' };
    let calls = 0;
    const got = await handler(makeExec({ cwd: sub }), { isError: false, content: [] }, async () => {
      calls += 1;
      return decision;
    });
    assert.equal(got, decision);
    assert.equal(calls, 1);
    const stats = dispose.stats();
    assert.equal(stats.normalized, 1);
    assert.equal(stats.readMapCalls, 1);
    assert.equal(stats.readMapFailures, 1);
    assert.equal(stats.cards, 0);
    assert.equal(stats.hits, 0);
    assert.equal(stats.errors, 0);
    dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('contains observation exceptions while still delegating next once', async () => {
  const dir = makeTempDir();
  try {
    const mock = makeCtx();
    const dispose = apply(mock.ctx, { shadow: true, workspace: dir });
    await dispose.ready();
    const baselineReadMapCalls = dispose.stats().readMapCalls;
    assert.equal(baselineReadMapCalls, 1);
    const [handler] = mock.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept' };
    const throwingExec = {};
    Object.defineProperty(throwingExec, 'agent', {
      get() {
        throw new Error('agent getter failed');
      },
    });

    let calls = 0;
    const got = await handler(throwingExec, result, async () => {
      calls += 1;
      return decision;
    });
    assert.equal(got, decision);
    assert.equal(calls, 1);
    const stats = dispose.stats();
    assert.equal(stats.events, 1);
    assert.equal(stats.errors, 1);
    assert.equal(stats.readMapCalls, baselineReadMapCalls);

    const sentinel = new Error('downstream error');
    let callsError = 0;
    await assert.rejects(
      () => handler(makeExec({ cwd: dir }), result, async () => {
        callsError += 1;
        throw sentinel;
      }),
      (error) => error === sentinel,
    );
    assert.equal(callsError, 1);
    dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('keeps at most two key/version hits per session across reloads and bounds the session map', async () => {
  const dir = makeTempDir();
  try {
    const version = initProject(dir);
    for (const [key, waypoint] of [['card-b', 'src/b.js'], ['card-c', 'src/c.js']]) {
      const saved = saveCard({
        workspace: dir,
        key,
        category: 'concept',
        domain: 'core',
        title: key,
        summary: `Tracks ${waypoint}`,
        body: 'Extra card.',
        waypoints: [waypoint],
        expectedVersion: 0,
      });
      assert.equal(saved.ok, true);
    }

    const mock = makeCtx();
    const dispose = apply(mock.ctx, { shadow: true, workspace: dir, ttlMs: 15 });
    await dispose.ready();
    const [handler] = mock.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept' };
    const run = async (sid, file_path) => {
      let calls = 0;
      const got = await handler(
        makeExec({ cwd: dir, sid, args: { file_path, content: 'x' } }),
        result,
        async () => {
          calls += 1;
          return decision;
        },
      );
      assert.equal(got, decision);
      assert.equal(calls, 1);
    };

    await run('sid-cap', 'src/app.js');
    assert.deepEqual(dispose.stats().lastHit, { key: 'app-core', version });
    await new Promise((resolve) => setTimeout(resolve, 25));
    await run('sid-cap', 'src/b.js');
    await dispose.ready();
    await run('sid-cap', 'src/b.js');
    let stats = dispose.stats();
    assert.equal(stats.hits, 2);
    assert.equal(stats.duplicates, 0);
    assert.equal(stats.capped, 0);
    assert.equal(stats.dedupSessions, 1);
    assert.equal(stats.dedupSize, 2);
    assert.deepEqual(stats.lastHit, { key: 'card-b', version: 1 });

    await new Promise((resolve) => setTimeout(resolve, 25));
    await run('sid-cap', 'src/c.js');
    await dispose.ready();
    await run('sid-cap', 'src/c.js');
    stats = dispose.stats();
    assert.equal(stats.hits, 2);
    assert.equal(stats.capped, 1);
    assert.equal(stats.duplicates, 0);
    assert.equal(stats.dedupSize, 2);

    await new Promise((resolve) => setTimeout(resolve, 25));
    await run('sid-cap', 'src/app.js');
    await dispose.ready();
    await run('sid-cap', 'src/app.js');
    stats = dispose.stats();
    assert.equal(stats.hits, 2);
    assert.equal(stats.duplicates, 1);
    assert.equal(stats.capped, 1);

    await run('sid|special', 'src/app.js');
    await run('sid', 'src/app.js');
    stats = dispose.stats();
    assert.equal(stats.hits, 4);
    assert.equal(stats.dedupSessions, 3);

    dispose();
    assert.equal(dispose.stats().dedupSessions, 0);
    assert.equal(dispose.stats().dedupSize, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bounds the session dedup map at 512 sessions', async () => {
  const dir = makeTempDir();
  try {
    initProject(dir);
    const mock = makeCtx();
    const dispose = apply(mock.ctx, { shadow: true, workspace: dir });
    await dispose.ready();
    const [handler] = mock.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept' };
    for (let i = 0; i < 513; i += 1) {
      let calls = 0;
      const got = await handler(makeExec({ cwd: dir, sid: `flood-${i}` }), result, async () => {
        calls += 1;
        return decision;
      });
      assert.equal(got, decision);
      assert.equal(calls, 1);
    }
    const stats = dispose.stats();
    assert.equal(stats.dedupSessions, 512);
    assert.equal(stats.dedupSize, 512);
    assert.equal(stats.hits, 513);
    dispose();
    assert.equal(dispose.stats().dedupSessions, 0);
    assert.equal(dispose.stats().dedupSize, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reads map once per TTL, consumes normalized dsh event, dedupes reloaded hit, and unregisters', async () => {
  const dir = makeTempDir();
  try {
    const version = initProject(dir);
    const mock = makeCtx();
    const dispose = apply(mock.ctx, { shadow: true, workspace: dir, ttlMs: 20 });
    await dispose.ready();
    const [handler] = mock.list('tools/post-execute');
    const exec = makeExec({ cwd: dir, sid: 'sid-hit' });
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept', additionalContexts: ['unchanged'] };

    let calls = 0;
    const got = await handler(exec, result, async () => {
      calls += 1;
      return decision;
    });
    assert.equal(got, decision);
    assert.equal(calls, 1);

    let stats = dispose.stats();
    assert.equal(stats.events, 1);
    assert.equal(stats.normalized, 1);
    assert.equal(stats.consumeCalls, 1);
    assert.equal(stats.readMapCalls, 1);
    assert.equal(stats.reloads, 1);
    assert.equal(stats.hits, 1);
    assert.equal(stats.duplicates, 0);
    assert.equal(stats.dedupSize, 1);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version });

    await handler(exec, result, async () => decision);
    stats = dispose.stats();
    assert.equal(stats.readMapCalls, 1);
    assert.equal(stats.consumeCalls, 2);
    assert.equal(stats.hits, 1);
    assert.equal(stats.duplicates, 0);

    await new Promise((resolve) => setTimeout(resolve, 35));
    const burst = [0, 1, 2].map(() => handler(exec, result, async () => decision));
    await Promise.all(burst);
    stats = dispose.stats();
    assert.equal(stats.readMapCalls, 2);
    assert.equal(stats.reloads, 2);
    assert.equal(stats.consumeCalls, 2);
    assert.equal(stats.hits, 1);
    assert.equal(stats.duplicates, 0);
    assert.equal(stats.skipped, 3);
    await dispose.ready();
    await handler(exec, result, async () => decision);
    stats = dispose.stats();
    assert.equal(stats.readMapCalls, 2);
    assert.equal(stats.reloads, 2);
    assert.equal(stats.consumeCalls, 3);
    assert.equal(stats.hits, 1);
    assert.equal(stats.duplicates, 1);
    assert.equal(stats.errors, 0);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version });

    dispose();
    assert.equal(mock.list('tools/post-execute').length, 0);
    assert.equal(dispose.stats().registered, false);
    assert.equal(dispose.stats().dedupSize, 0);

    const eventsAfterDispose = dispose.stats().events;
    let postDisposeCalls = 0;
    const postDispose = await handler(exec, result, async () => {
      postDisposeCalls += 1;
      return decision;
    });
    assert.equal(postDispose, decision);
    assert.equal(postDisposeCalls, 1);
    assert.equal(dispose.stats().events, eventsAfterDispose);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('snapshot worker returns only key/version/waypoints/status/category without body', async () => {
  const dir = makeTempDir();
  try {
    initProject(dir);
    const worker = new Worker(
      new URL('../../src/hosts/passive-snapshot-worker.mjs', import.meta.url),
      { execArgv: [], workerData: { workspace: dir } },
    );
    try {
      const reply = await new Promise((resolve, reject) => {
        const cleanup = () => {
          worker.off('message', onMessage);
          worker.off('error', onError);
        };
        const onMessage = (message) => {
          if (!message || message.type !== 'snapshot') return;
          cleanup();
          resolve(message);
        };
        const onError = (error) => {
          cleanup();
          reject(error);
        };
        worker.on('message', onMessage);
        worker.on('error', onError);
        worker.postMessage({ type: 'load', id: 7 });
      });
      assert.equal(reply.id, 7);
      assert.equal(reply.ok, true);
      assert.ok(Array.isArray(reply.cards));
      const card = reply.cards.find((item) => item.key === 'app-core');
      assert.ok(card);
      assert.deepEqual(
        Object.keys(card).sort(),
        ['category', 'key', 'status', 'version', 'waypoints'],
      );
      assert.equal(card.body, undefined);
      assert.equal(card.summary, undefined);
      assert.equal(card.title, undefined);
      assert.deepEqual(card.waypoints, ['src/app.js']);
      assert.equal(card.version, 1);
      assert.equal(card.status, 'active');
      assert.equal(card.category, 'concept');
    } finally {
      await worker.terminate();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('next() stays non-blocking while the snapshot worker waits on a real SQLite lock', async () => {
  const dir = makeTempDir();
  let locker = null;
  let dispose = null;
  try {
    initProject(dir);
    const dbPath = path.join(dir, '.lavatory', '.internal', 'lavatory.sqlite');
    locker = new DatabaseSync(dbPath);
    locker.exec('BEGIN EXCLUSIVE');

    const mock = makeCtx();
    dispose = apply(mock.ctx, { shadow: true, workspace: dir, ttlMs: 15000 });
    const [handler] = mock.list('tools/post-execute');
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(dispose.stats().cards, 0);

    const decision = { kind: 'accept' };
    const started = Date.now();
    let calls = 0;
    const got = await handler(
      makeExec({ cwd: dir, sid: 'sid-lock' }),
      { isError: false, content: [] },
      async () => {
        calls += 1;
        return decision;
      },
    );
    const elapsed = Date.now() - started;
    assert.equal(got, decision);
    assert.equal(calls, 1);
    assert.ok(elapsed < 500, `next() must not wait for SQLite; took ${elapsed}ms`);
    const during = dispose.stats();
    assert.equal(during.skipped, 1);
    assert.equal(during.consumeCalls, 0);
    assert.equal(during.hits, 0);

    locker.exec('ROLLBACK');
    locker.close();
    locker = null;
    await dispose.ready();
    const after = dispose.stats();
    assert.equal(after.readMapCalls, 1);
    assert.equal(after.cards, 1);
    assert.equal(after.errors, 0);
  } finally {
    if (locker) {
      try {
        locker.exec('ROLLBACK');
      } catch {
        // Already closed.
      }
      try {
        locker.close();
      } catch {
        // Already closed.
      }
    }
    if (dispose) dispose();
    await new Promise((resolve) => setTimeout(resolve, 20));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dispose terminates prewarm worker and timer and ignores late callbacks', async () => {
  const dir = makeTempDir();
  try {
    initProject(dir);
    const mock = makeCtx();
    const dispose = apply(mock.ctx, { shadow: true, workspace: dir, ttlMs: 15 });
    const [handler] = mock.list('tools/post-execute');
    assert.equal(dispose.stats().readMapCalls, 1);
    dispose();
    await dispose.ready();
    await new Promise((resolve) => setTimeout(resolve, 60));

    const stats = dispose.stats();
    assert.equal(stats.registered, false);
    assert.equal(stats.readMapCalls, 1);
    assert.equal(stats.cards, 0);
    assert.equal(stats.errors, 0);

    const decision = { kind: 'accept' };
    let calls = 0;
    const got = await handler(makeExec({ cwd: dir }), { isError: false, content: [] }, async () => {
      calls += 1;
      return decision;
    });
    assert.equal(got, decision);
    assert.equal(calls, 1);
    assert.equal(dispose.stats().events, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('releases each per-request worker after callback and recreates on demand', async () => {
  const dir = makeTempDir();
  const noLib = makeTempDir();
  try {
    initProject(dir);
    const mock = makeCtx();
    const dispose = apply(mock.ctx, { shadow: true, workspace: dir, ttlMs: 20 });
    assert.equal(dispose.stats().workersStarted, 1);
    await dispose.ready();
    let stats = dispose.stats();
    assert.equal(stats.workersStarted, 1);
    assert.equal(stats.workersStopped, 1);
    assert.equal(stats.activeWorkers, 0);
    assert.equal(stats.cards, 1);

    const [handler] = mock.list('tools/post-execute');
    await new Promise((resolve) => setTimeout(resolve, 35));
    await handler(makeExec({ cwd: dir }), { isError: false, content: [] }, async () => {
      return { kind: 'accept' };
    });
    stats = dispose.stats();
    assert.equal(stats.workersStarted, 2);
    assert.equal(stats.readMapCalls, 2);
    await dispose.ready();
    stats = dispose.stats();
    assert.equal(stats.workersStarted, 2);
    assert.equal(stats.workersStopped, 2);
    assert.equal(stats.activeWorkers, 0);
    assert.equal(stats.cards, 1);
    dispose();

    const noLibMock = makeCtx();
    const noLibDispose = apply(noLibMock.ctx, { shadow: true, workspace: noLib });
    await noLibDispose.ready();
    const failed = noLibDispose.stats();
    assert.equal(failed.workersStarted, 1);
    assert.equal(failed.workersStopped, 1);
    assert.equal(failed.activeWorkers, 0);
    assert.equal(failed.readMapFailures, 1);
    noLibDispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(noLib, { recursive: true, force: true });
  }
});

test('uninitialized failure sentinel counts misses without consuming or advancing policy and caches the failure', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  mock.timers.setTime(1_000_000);
  const dir = makeTempDir();
  let dispose = null;
  try {
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, { shadow: true, workspace: dir, ttlMs: 20 });
    await dispose.ready();
    let stats = dispose.stats();
    assert.equal(stats.readMapCalls, 1);
    assert.equal(stats.readMapFailures, 1);
    assert.equal(stats.cards, 0);

    const [handler] = mockCtx.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept' };
    const run = async (sid, file_path) => {
      let calls = 0;
      const got = await handler(
        makeExec({ cwd: dir, sid, args: { file_path, content: 'x' } }),
        result,
        async () => {
          calls += 1;
          return decision;
        },
      );
      assert.equal(got, decision);
      assert.equal(calls, 1);
    };

    await run('sid-fail-policy', 'src/shared.js');
    await run('sid-fail-policy', 'src/shared.js');
    await run('sid-fail-policy', 'src/shared.js');
    stats = dispose.stats();
    assert.equal(stats.events, 3);
    assert.equal(stats.normalized, 3);
    assert.equal(stats.skipped, 3);
    assert.equal(stats.consumeCalls, 0);
    assert.equal(stats.hits, 0);
    assert.equal(stats.snapshotMisses, 3);
    assert.equal(stats.candidateEvents, 0);
    assert.equal(stats.multiCandidateEvents, 0);
    assert.equal(stats.dedupSize, 0);
    assert.equal(stats.dedupSessions, 0);
    assert.equal(stats.budgetExhaustedSessions, 0);
    assert.equal(stats.budgetFirstBlockedSessions, 0);
    assert.equal(stats.readMapCalls, 1);
    assert.equal(stats.readMapFailures, 1);
    assert.equal(stats.errors, 0);

    const init = initWorkspace({
      workspace: dir,
      projectId: 'dsh-passive-recover',
      projectSummary: 'DSH passive recovery project',
      domains: { core: 'Core behavior' },
    });
    assert.equal(init.ok, true);
    for (const key of ['alpha', 'beta']) {
      const saved = saveCard({
        workspace: dir,
        key,
        category: 'concept',
        domain: 'core',
        title: key,
        summary: `Tracks ${key}`,
        body: 'Card.',
        waypoints: ['src/shared.js'],
        expectedVersion: 0,
      });
      assert.equal(saved.ok, true);
    }
    mock.timers.tick(35);
    await run('sid-fail-policy', 'src/shared.js');
    stats = dispose.stats();
    assert.equal(stats.snapshotMisses, 4);
    assert.equal(stats.consumeCalls, 0);
    assert.equal(stats.readMapCalls, 2);
    await dispose.ready();

    await run('sid-fail-policy', 'src/shared.js');
    await run('sid-fail-policy', 'src/shared.js');
    stats = dispose.stats();
    assert.equal(stats.consumeCalls, 2);
    assert.equal(stats.hits, 2);
    assert.equal(stats.snapshotMisses, 4);
    assert.equal(stats.candidateEvents, 2);
    assert.equal(stats.multiCandidateEvents, 2);
    assert.equal(stats.budgetExhaustedSessions, 1);
    assert.equal(stats.budgetExhaustedPositionMin, 2);
    assert.equal(stats.budgetExhaustedPositionMax, 2);
    assert.equal(stats.budgetExhaustedPositionSum, 2);
    assert.equal(stats.capped, 0);
    assert.equal(stats.readMapCalls, 2);
    assert.equal(stats.readMapFailures, 1);
    assert.equal(stats.errors, 0);
    dispose();
    dispose = null;
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('successful zero-card snapshot still consumes and advances normal decisions', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  mock.timers.setTime(1_000_000);
  const dir = makeTempDir();
  let dispose = null;
  try {
    const init = initWorkspace({
      workspace: dir,
      projectId: 'dsh-passive-zero',
      projectSummary: 'DSH passive zero-card project',
      domains: { core: 'Core behavior' },
    });
    assert.equal(init.ok, true);
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, { shadow: true, workspace: dir, ttlMs: 20 });
    await dispose.ready();
    let stats = dispose.stats();
    assert.equal(stats.readMapCalls, 1);
    assert.equal(stats.readMapFailures, 0);
    assert.equal(stats.cards, 0);

    const [handler] = mockCtx.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept' };
    const run = async () => {
      let calls = 0;
      const got = await handler(
        makeExec({ cwd: dir, sid: 'sid-zero-cards', args: { file_path: 'src/shared.js' } }),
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
    stats = dispose.stats();
    assert.equal(stats.normalized, 1);
    assert.equal(stats.skipped, 0);
    assert.equal(stats.consumeCalls, 1);
    assert.equal(stats.hits, 0);
    assert.equal(stats.snapshotMisses, 0);
    assert.equal(stats.candidateEvents, 0);
    assert.equal(stats.readMapFailures, 0);
    assert.equal(stats.errors, 0);

    for (const key of ['alpha', 'beta']) {
      const saved = saveCard({
        workspace: dir,
        key,
        category: 'concept',
        domain: 'core',
        title: key,
        summary: `Tracks ${key}`,
        body: 'Card.',
        waypoints: ['src/shared.js'],
        expectedVersion: 0,
      });
      assert.equal(saved.ok, true);
    }
    mock.timers.tick(35);
    await run();
    await dispose.ready();
    await run();
    await run();
    stats = dispose.stats();
    assert.equal(stats.consumeCalls, 3);
    assert.equal(stats.hits, 2);
    assert.equal(stats.snapshotMisses, 1);
    assert.equal(stats.candidateEvents, 2);
    assert.equal(stats.budgetExhaustedSessions, 1);
    assert.equal(stats.budgetExhaustedPositionMin, 3);
    assert.equal(stats.budgetExhaustedPositionMax, 3);
    assert.equal(stats.budgetExhaustedPositionSum, 3);
    assert.equal(stats.readMapCalls, 2);
    assert.equal(stats.readMapFailures, 0);
    assert.equal(stats.errors, 0);
    dispose();
    dispose = null;
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prefetch failure keeps an unexpired snapshot usable, stops consuming after expiry, and caches the failure', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  mock.timers.setTime(1_000_000);
  const dir = makeTempDir();
  let dispose = null;
  try {
    const version = initProject(dir);
    const mockCtx = makeCtx();
    dispose = apply(mockCtx.ctx, {
      shadow: true,
      workspace: dir,
      prefetch: true,
      ttlMs: 1000,
    });
    await dispose.ready();
    assert.equal(dispose.stats().cards, 1);

    const session = { id: 'sid-prefetch-fail', header: { cwd: dir } };
    mockCtx.emit('session/event', session, { type: 'step/start', data: { turn: 1, step: 1 } });
    assert.equal(dispose.stats().prefetchSteps, 1);

    fs.rmSync(dir, { recursive: true, force: true });
    mock.timers.tick(750);
    assert.equal(dispose.stats().prefetchStarts, 1);
    await dispose.ready();
    let stats = dispose.stats();
    assert.equal(stats.readMapCalls, 2);
    assert.equal(stats.readMapFailures, 1);
    assert.equal(stats.prefetchStarts, 1);
    assert.equal(stats.prefetchReady, 0);
    assert.equal(stats.cards, 1);
    assert.equal(stats.errors, 0);

    const [handler] = mockCtx.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept' };
    const run = async () => {
      let calls = 0;
      const got = await handler(
        makeExec({ cwd: dir, sid: 'sid-prefetch-fail', args: { file_path: 'src/app.js' } }),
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
    stats = dispose.stats();
    assert.equal(stats.skipped, 0);
    assert.equal(stats.consumeCalls, 1);
    assert.equal(stats.hits, 1);
    assert.equal(stats.snapshotMisses, 0);
    assert.equal(stats.prefetchUsed, 0);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version });

    mockCtx.emit('session/event', session, { type: 'step/end', data: { turn: 1, step: 1 } });
    mock.timers.tick(400);
    await run();
    stats = dispose.stats();
    assert.equal(stats.skipped, 1);
    assert.equal(stats.consumeCalls, 1);
    assert.equal(stats.hits, 1);
    assert.equal(stats.snapshotMisses, 1);
    assert.equal(stats.readMapCalls, 3);
    await dispose.ready();

    await run();
    stats = dispose.stats();
    assert.equal(stats.skipped, 2);
    assert.equal(stats.consumeCalls, 1);
    assert.equal(stats.hits, 1);
    assert.equal(stats.snapshotMisses, 2);
    assert.equal(stats.readMapCalls, 3);
    assert.equal(stats.readMapFailures, 2);
    assert.equal(stats.cards, 0);
    assert.equal(stats.candidateEvents, 1);
    assert.equal(stats.budgetExhaustedSessions, 0);
    dispose();
    dispose = null;
  } finally {
    if (dispose) dispose();
    mock.timers.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
