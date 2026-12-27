import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../../src/hosts/dsh-plugin.mjs';
import { createMatcher } from '../../src/core/passive.mjs';
import { createPolicy } from '../../src/core/passive-policy.mjs';
import { initWorkspace, readMap, saveCard } from '../../src/core/lav-engine.mjs';

function makeTempDir(prefix = 'lav-dsh-passive-refresh-') {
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

function makeExec({ cwd, sid, filePath }) {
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

function initRefreshProject(dir) {
  const init = initWorkspace({
    workspace: dir,
    projectId: 'dsh-passive-refresh',
    projectSummary: 'DSH passive refresh test project',
    domains: { core: 'Core behavior' },
  });
  assert.equal(init.ok, true);

  const concrete = saveCard({
    workspace: dir,
    key: 'app-core',
    category: 'concept',
    domain: 'core',
    title: 'App core',
    summary: 'Tracks src/core/app.js',
    body: 'Concrete card.',
    waypoints: ['src/core/app.js'],
    expectedVersion: 0,
  });
  assert.equal(concrete.ok, true);

  const directory = saveCard({
    workspace: dir,
    key: 'core-dir',
    category: 'concept',
    domain: 'core',
    title: 'Source directory',
    summary: 'Tracks src/core',
    body: 'Directory fallback card.',
    waypoints: ['src/core'],
    expectedVersion: 0,
  });
  assert.equal(directory.ok, true);
}

function dshEvent(dir, sid, filePath) {
  return {
    host: 'dsh',
    sid,
    agent: 'main',
    cwd: dir,
    paths: [filePath],
  };
}

test('cross-TTL selection matches default offline order, falling back from a duplicate concrete card to the directory card', async () => {
  const dir = makeTempDir();
  let dispose = null;
  try {
    initRefreshProject(dir);
    const cards = readMap({ workspace: dir }).cards;
    const first = dshEvent(dir, 'sid-refresh', 'src/core/app.js');
    const second = dshEvent(dir, 'sid-refresh', 'src/core/app.js');
    const sequence = [first, second];

    const matcher = createMatcher({ root: dir, cards });
    const candidates = matcher.match(first);
    assert.deepEqual(
      candidates.map((item) => item.key),
      ['app-core', 'core-dir'],
    );
    const directoryCandidate = candidates.find((item) => item.key === 'core-dir');
    assert.ok(directoryCandidate);
    assert.equal(directoryCandidate.fallback, true);

    const offlinePolicy = createPolicy();
    const offlinePolicyHits = [];
    for (const event of sequence) {
      const decision = offlinePolicy.decide(event, matcher.match(event));
      if (decision.hit) offlinePolicyHits.push(decision.hit);
    }
    assert.deepEqual(offlinePolicyHits, [
      { key: 'app-core', version: 1 },
      { key: 'core-dir', version: 1 },
    ]);

    const replayMatcher = createMatcher({ root: dir, cards });
    const replayHits = [];
    for (const event of sequence) {
      const hit = replayMatcher.consume(event);
      if (hit) replayHits.push(hit);
    }
    assert.deepEqual(replayHits, offlinePolicyHits);

    const mock = makeCtx();
    dispose = apply(mock.ctx, { shadow: true, workspace: dir, ttlMs: 100 });
    await dispose.ready();
    const [handler] = mock.list('tools/post-execute');
    const decision = { kind: 'accept' };
    const pluginHits = [];
    let seenHits = 0;

    const run = async (filePath) => {
      let calls = 0;
      const got = await handler(
        makeExec({ cwd: dir, sid: 'sid-refresh', filePath }),
        { isError: false, content: [] },
        async () => {
          calls += 1;
          return decision;
        },
      );
      assert.equal(got, decision);
      assert.equal(calls, 1);
      const stats = dispose.stats();
      if (stats.hits > seenHits) {
        seenHits = stats.hits;
        pluginHits.push(stats.lastHit);
      }
    };

    await run('src/core/app.js');
    assert.deepEqual(pluginHits, [{ key: 'app-core', version: 1 }]);
    let stats = dispose.stats();
    assert.equal(stats.hits, 1);
    assert.equal(stats.dedupSessions, 1);
    assert.equal(stats.dedupSize, 1);
    assert.equal(stats.errors, 0);

    await new Promise((resolve) => setTimeout(resolve, 140));
    await run('src/core/app.js');
    assert.equal(dispose.stats().hits, 1);
    await dispose.ready();
    await run('src/core/app.js');

    stats = dispose.stats();
    assert.equal(stats.hits, 2);
    assert.equal(stats.errors, 0);
    assert.deepEqual(pluginHits, replayHits);
    assert.deepEqual(pluginHits, offlinePolicyHits);
    dispose();

    const afterDispose = dispose.stats();
    assert.equal(afterDispose.dedupSize, 0);
    assert.equal(afterDispose.dedupSessions, 0);
  } finally {
    if (dispose) dispose();
    await new Promise((resolve) => setTimeout(resolve, 20));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
