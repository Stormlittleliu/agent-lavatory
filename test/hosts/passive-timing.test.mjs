import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../../src/hosts/dsh-plugin.mjs';
import { initWorkspace, saveCard } from '../../src/core/lav-engine.mjs';
import { createPolicy } from '../../src/core/passive-policy.mjs';

const cand = (key, version = 1, extra = {}) => ({
  key,
  version,
  depth: 1,
  fallback: false,
  ...extra,
});

const evt = (overrides = {}) => ({
  host: 'claude',
  sid: 's1',
  agent: 'main',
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

function makeTempDir(prefix = 'lav-dsh-timing-') {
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

function makeExec({
  cwd,
  sid = 'sid-1',
  name = 'write',
  args = { file_path: 'src/shared.js', content: 'x' },
  extra = {},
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
    ...extra,
  };
}

function initProject(dir) {
  const init = initWorkspace({
    workspace: dir,
    projectId: 'dsh-timing',
    projectSummary: 'DSH passive timing test project',
    domains: { core: 'Core behavior' },
  });
  assert.equal(init.ok, true);
  const cards = [
    ['alpha', ['src/shared.js']],
    ['beta', ['src/shared.js']],
    ['gamma', ['src/shared.js']],
    ['solo1', ['src/solo.js']],
    ['solo2', ['src/solo.js']],
  ];
  for (const [key, waypoints] of cards) {
    const saved = saveCard({
      workspace: dir,
      key,
      category: 'concept',
      domain: 'core',
      title: `CARD_TITLE_${key}`,
      summary: `SUMMARY_${key}`,
      body: `BODY_SENTINEL_${key}`,
      waypoints,
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true);
  }
}

test('timing stays additive to the legacy stats contract and tracks per-session positions', () => {
  const policy = createPolicy();
  assert.deepEqual(Object.keys(policy).sort(), ['clear', 'decide', 'stats']);
  assert.equal(typeof policy.timing, 'function');
  assert.deepEqual(policy.stats(), ZERO_STATS);
  assert.deepEqual(policy.timing(), ZERO_TIMING);

  const sessionA = evt({ sid: 'sid-a' });
  const sessionB = evt({ sid: 'sid-b' });
  assert.equal(policy.decide(sessionA, []).reason, 'empty'); // A pos 1
  assert.deepEqual(policy.decide(sessionA, [cand('x'), cand('y')]), {
    hit: { key: 'x', version: 1 },
    reason: 'selected',
  }); // A pos 2
  assert.equal(policy.decide(sessionA, [cand('x')]).reason, 'duplicate'); // A pos 3
  assert.deepEqual(policy.decide(sessionA, [cand('y')]), {
    hit: { key: 'y', version: 1 },
    reason: 'selected',
  }); // A pos 4: budget first becomes full
  assert.equal(policy.decide(sessionA, []).reason, 'empty'); // A pos 5
  assert.equal(policy.decide(sessionA, [cand('x')]).reason, 'duplicate'); // A pos 6: later filter
  assert.deepEqual(policy.decide(sessionA, [cand('z')]), {
    hit: null,
    reason: 'budget',
  }); // A pos 7: first new card blocked by budget
  assert.deepEqual(policy.decide(sessionA, [cand('w')]), {
    hit: null,
    reason: 'budget',
  }); // A pos 8: subsequent budget block, not the first

  assert.deepEqual(policy.decide(sessionB, [cand('m'), cand('n')]), {
    hit: { key: 'm', version: 1 },
    reason: 'selected',
  }); // B pos 1
  assert.deepEqual(policy.decide(sessionB, [cand('m'), cand('n')]), {
    hit: { key: 'n', version: 1 },
    reason: 'selected',
  }); // B pos 2: exhausted
  assert.deepEqual(policy.decide(sessionB, [cand('o')]), {
    hit: null,
    reason: 'budget',
  }); // B pos 3: first blocked

  assert.deepEqual(policy.stats(), {
    dedupSize: 4,
    dedupSessions: 2,
    duplicates: 0,
    capped: 3,
  });
  assert.deepEqual(policy.timing(), {
    candidateEvents: 9,
    multiCandidateEvents: 3,
    snapshotMisses: 0,
    budgetExhaustedSessions: 2,
    budgetExhaustedPositionMin: 2,
    budgetExhaustedPositionMax: 4,
    budgetExhaustedPositionSum: 6,
    budgetFirstBlockedSessions: 2,
    budgetFirstBlockedPosition: 3,
    budgetFirstBlockedPositionMin: 3,
    budgetFirstBlockedPositionMax: 7,
    budgetFirstBlockedPositionSum: 10,
  });
});

test('timing counts duplicate entries once and survives epoch/TTL changes and clear resets it', () => {
  const policy = createPolicy();
  const event = evt({ sid: 'sid-ttl' });

  assert.equal(policy.decide(event, [cand('a'), cand('a')], { epoch: 1 }).reason, 'selected');
  assert.equal(policy.timing().candidateEvents, 1);
  assert.equal(policy.timing().multiCandidateEvents, 0);
  assert.equal(policy.timing().budgetExhaustedSessions, 0);

  assert.equal(policy.decide(event, [cand('a'), cand('b')], { epoch: 2 }).reason, 'selected');
  assert.equal(policy.timing().budgetExhaustedPositionMin, 2);
  assert.equal(policy.timing().budgetExhaustedPositionMax, 2);
  assert.equal(policy.timing().budgetExhaustedPositionSum, 2);

  assert.equal(policy.decide(event, [cand('a')], { epoch: 3 }).reason, 'duplicate');
  assert.equal(policy.decide(event, [cand('c')], { epoch: 4 }).reason, 'budget');
  assert.deepEqual(policy.stats(), {
    dedupSize: 2,
    dedupSessions: 1,
    duplicates: 1,
    capped: 1,
  });
  assert.deepEqual(policy.timing(), {
    candidateEvents: 4,
    multiCandidateEvents: 1,
    snapshotMisses: 0,
    budgetExhaustedSessions: 1,
    budgetExhaustedPositionMin: 2,
    budgetExhaustedPositionMax: 2,
    budgetExhaustedPositionSum: 2,
    budgetFirstBlockedSessions: 1,
    budgetFirstBlockedPosition: 4,
    budgetFirstBlockedPositionMin: 4,
    budgetFirstBlockedPositionMax: 4,
    budgetFirstBlockedPositionSum: 4,
  });

  policy.noteSnapshotMiss();
  policy.noteSnapshotMiss();
  assert.equal(policy.timing().snapshotMisses, 2);

  assert.equal(policy.clear(), undefined);
  assert.deepEqual(policy.stats(), ZERO_STATS);
  assert.deepEqual(policy.timing(), ZERO_TIMING);

  assert.equal(policy.decide(event, []).reason, 'empty');
  assert.deepEqual(policy.timing(), ZERO_TIMING);
  assert.equal(policy.decide(event, [cand('a')]).reason, 'selected');
  assert.equal(policy.timing().candidateEvents, 1);
  assert.equal(policy.decide(event, [cand('b')]).reason, 'selected');
  assert.equal(policy.timing().budgetExhaustedPositionMin, 3);
  assert.equal(policy.timing().budgetExhaustedPositionMax, 3);
  assert.equal(policy.timing().budgetExhaustedPositionSum, 3);
});

test('commit:false previews never affect timing counts or session positions', () => {
  const policy = createPolicy();
  const event = evt({ sid: 'sid-preview' });

  assert.equal(
    policy.decide(event, [cand('a'), cand('b')], { commit: false, epoch: 1 }).reason,
    'selected',
  );
  assert.equal(policy.decide(event, [], { commit: false, epoch: 1 }).reason, 'empty');
  assert.deepEqual(policy.stats(), ZERO_STATS);
  assert.deepEqual(policy.timing(), ZERO_TIMING);

  assert.equal(policy.decide(event, [cand('a')], { epoch: 1 }).reason, 'selected'); // pos 1
  assert.equal(policy.decide(event, [cand('b')], { epoch: 1 }).reason, 'selected'); // pos 2, exhausted
  assert.equal(policy.decide(event, [cand('c')], { commit: false, epoch: 2 }).reason, 'budget');
  assert.equal(policy.decide(event, [cand('a')], { commit: false, epoch: 2 }).reason, 'duplicate');
  assert.equal(policy.decide(event, [], { commit: false, epoch: 2 }).reason, 'empty');
  assert.equal(policy.timing().candidateEvents, 2);
  assert.equal(policy.timing().budgetExhaustedSessions, 1);
  assert.equal(policy.timing().budgetFirstBlockedSessions, 0);
  assert.equal(policy.stats().capped, 0);

  assert.equal(policy.decide(event, [cand('c')], { epoch: 2 }).reason, 'budget'); // pos 3
  assert.equal(policy.timing().budgetFirstBlockedPosition, 3);

  const fresh = evt({ sid: 'sid-preview-fresh' });
  const strict = createPolicy({ strict: true });
  assert.equal(
    strict.decide(evt(), [cand('wide', 1, { fallback: true })], { commit: false }).reason,
    'fallback',
  );
  assert.deepEqual(strict.timing(), ZERO_TIMING);
  assert.equal(policy.decide(fresh, [cand('a')], { commit: false }).reason, 'selected');
  assert.equal(policy.decide(fresh, [cand('a')]).reason, 'selected'); // pos 1
  assert.equal(policy.decide(fresh, [cand('b')]).reason, 'selected'); // pos 2, not pos 3
  assert.equal(policy.timing().budgetExhaustedPositionMax, 2);
  assert.equal(policy.timing().budgetExhaustedSessions, 2);
});

test('failed or malformed decisions are skipped without consuming a session position', () => {
  const policy = createPolicy();
  const validEvent = evt({ sid: 'sid-fail' });
  const validCandidates = [cand('a')];

  const badEvents = [
    null,
    {},
    evt({ host: 'unknown' }),
    evt({ sid: '' }),
    evt({ agent: 1 }),
  ];
  for (const badEvent of badEvents) {
    assert.equal(policy.decide(badEvent, validCandidates).reason, 'empty');
  }
  assert.equal(policy.decide(validEvent, null).reason, 'empty');
  assert.equal(policy.decide(validEvent, {}).reason, 'empty');
  assert.equal(policy.decide(validEvent, [null, { key: '../evil', version: 1 }]).reason, 'empty');
  // Empty/malformed-only candidate arrays advance position but do not count candidateEvents.
  assert.equal(policy.timing().candidateEvents, 0);
  assert.deepEqual(policy.stats(), ZERO_STATS);

  const throwingEvent = {};
  Object.defineProperty(throwingEvent, 'host', {
    get() {
      throw new Error('host getter');
    },
  });
  assert.equal(policy.decide(throwingEvent, validCandidates).reason, 'empty');
  const throwingCandidate = {};
  Object.defineProperty(throwingCandidate, 'key', {
    get() {
      throw new Error('key getter');
    },
  });
  assert.equal(policy.decide(validEvent, [cand('a'), throwingCandidate]).reason, 'empty');
  assert.equal(policy.timing().candidateEvents, 0);
  assert.equal(policy.timing().budgetExhaustedSessions, 0);

  // The malformed-only decision used position 1; the two real hits land at positions 2 and 3.
  assert.equal(policy.decide(validEvent, [cand('a')]).reason, 'selected');
  assert.equal(policy.decide(validEvent, [cand('b')]).reason, 'selected');
  assert.equal(policy.timing().candidateEvents, 2);
  assert.equal(policy.timing().budgetExhaustedPositionMin, 3);
  assert.equal(policy.timing().budgetExhaustedPositionMax, 3);
  assert.equal(policy.timing().budgetExhaustedPositionSum, 3);
});

test('selected session positions stay with sessions instead of being evicted by empty sessions', () => {
  const policy = createPolicy();
  const selected = evt({ sid: 'sid-protected' });
  assert.equal(policy.decide(selected, [cand('a')]).reason, 'selected'); // pos 1
  for (let i = 0; i < 520; i += 1) {
    assert.equal(policy.decide(evt({ sid: `empty-${i}` }), []).reason, 'empty');
  }
  assert.equal(policy.decide(selected, [cand('b')]).reason, 'selected'); // pos 2, exhausted
  let timing = policy.timing();
  assert.equal(timing.candidateEvents, 2);
  assert.equal(timing.multiCandidateEvents, 0);
  assert.equal(timing.budgetExhaustedSessions, 1);
  assert.equal(timing.budgetExhaustedPositionMin, 2);
  assert.equal(timing.budgetExhaustedPositionMax, 2);
  assert.equal(timing.budgetExhaustedPositionSum, 2);

  assert.equal(policy.decide(selected, [cand('c')]).reason, 'budget'); // pos 3
  timing = policy.timing();
  assert.equal(timing.candidateEvents, 3);
  assert.equal(timing.budgetFirstBlockedPosition, 3);
});

test('real session eviction starts a fresh position instead of inheriting old counts', () => {
  const policy = createPolicy();
  const victim = evt({ sid: 'sid-victim' });
  assert.equal(policy.decide(victim, [cand('a')]).reason, 'selected'); // pos 1
  assert.equal(policy.decide(victim, []).reason, 'empty'); // pos 2
  assert.equal(policy.decide(victim, []).reason, 'empty'); // pos 3
  for (let i = 0; i < 512; i += 1) {
    assert.equal(policy.decide(evt({ sid: `filler-${i}` }), [cand('a')]).reason, 'selected');
  }
  assert.equal(policy.stats().dedupSessions, 512);

  assert.equal(policy.decide(victim, [cand('a')]).reason, 'selected'); // new pos 1
  assert.equal(policy.decide(victim, [cand('b')]).reason, 'selected'); // new pos 2, exhausted
  const timing = policy.timing();
  assert.equal(timing.budgetExhaustedSessions, 1);
  assert.equal(timing.budgetExhaustedPositionMin, 2);
  assert.equal(timing.budgetExhaustedPositionMax, 2);
  assert.equal(timing.budgetExhaustedPositionSum, 2);
});

test('DSH stats expose flat timing metrics across sessions and TTL, keep summaries after dispose, and skip failures', async () => {
  const dir = makeTempDir();
  const other = makeTempDir();
  let dispose = null;
  try {
    initProject(dir);
    const mock = makeCtx();
    dispose = apply(mock.ctx, { shadow: true, workspace: dir, ttlMs: 20 });
    await dispose.ready();

    let initial = dispose.stats();
    assert.deepEqual(Object.keys(initial).filter((key) => key.startsWith('budget') || key.endsWith('Events') || key === 'snapshotMisses').sort(), [
      'budgetExhaustedPositionMax',
      'budgetExhaustedPositionMin',
      'budgetExhaustedPositionSum',
      'budgetExhaustedSessions',
      'budgetFirstBlockedPosition',
      'budgetFirstBlockedPositionMax',
      'budgetFirstBlockedPositionMin',
      'budgetFirstBlockedPositionSum',
      'budgetFirstBlockedSessions',
      'candidateEvents',
      'multiCandidateEvents',
      'snapshotMisses',
    ]);
    for (const key of Object.keys(ZERO_TIMING)) {
      assert.equal(initial[key], 0, `${key} should start at zero`);
    }

    const [handler] = mock.list('tools/post-execute');
    const result = { isError: false, content: [] };
    const decision = { kind: 'accept' };
    const run = async (sid, file_path, { outcome = result, exec = null } = {}) => {
      let calls = 0;
      const actualExec =
        exec ?? makeExec({ cwd: dir, sid, args: { file_path, content: 'x' } });
      const got = await handler(actualExec, outcome, async () => {
        calls += 1;
        return decision;
      });
      assert.equal(got, decision);
      assert.equal(calls, 1);
    };

    // Empty candidate decision advances position 1 without counting candidateEvents.
    await run('SID_SENTINEL_1', 'src/none.js');
    let stats = dispose.stats();
    assert.equal(stats.candidateEvents, 0);
    assert.equal(stats.multiCandidateEvents, 0);
    assert.equal(stats.snapshotMisses, 0);

    // After TTL expiry, the normalized event is a snapshot miss and does not consume a position.
    await new Promise((resolve) => setTimeout(resolve, 35));
    await run('SID_SENTINEL_1', 'src/shared.js');
    stats = dispose.stats();
    assert.equal(stats.snapshotMisses, 1);
    assert.equal(stats.skipped, 1);
    assert.equal(stats.candidateEvents, 0);
    await dispose.ready();
    assert.equal(dispose.stats().reloads, 2);

    // Position resumes at 2 across TTL/reload: alpha at 2, beta at 3 (exhausted), gamma blocked at 4.
    await run('SID_SENTINEL_1', 'src/shared.js');
    await run('SID_SENTINEL_1', 'src/shared.js');
    await run('SID_SENTINEL_1', 'src/shared.js');
    await run('SID_SENTINEL_1', 'src/shared.js');
    await run('SID_SENTINEL_1', 'src/none.js');
    stats = dispose.stats();
    assert.equal(stats.candidateEvents, 4);
    assert.equal(stats.multiCandidateEvents, 4);
    assert.equal(stats.snapshotMisses, 1);
    assert.equal(stats.hits, 2);
    assert.equal(stats.capped, 2);
    assert.equal(stats.budgetExhaustedSessions, 1);
    assert.equal(stats.budgetExhaustedPositionMin, 3);
    assert.equal(stats.budgetExhaustedPositionMax, 3);
    assert.equal(stats.budgetExhaustedPositionSum, 3);
    assert.equal(stats.budgetFirstBlockedSessions, 1);
    assert.equal(stats.budgetFirstBlockedPosition, 4);
    assert.equal(stats.budgetFirstBlockedPositionMin, 4);
    assert.equal(stats.budgetFirstBlockedPositionMax, 4);
    assert.equal(stats.budgetFirstBlockedPositionSum, 4);

    // A second session has its own positions (not global event numbers).
    await run('SID_SENTINEL_2', 'src/shared.js'); // pos 1 select alpha
    await run('SID_SENTINEL_2', 'src/shared.js'); // pos 2 select beta, exhausted
    await run('SID_SENTINEL_2', 'src/shared.js'); // pos 3 first budget block
    stats = dispose.stats();
    assert.equal(stats.candidateEvents, 7);
    assert.equal(stats.multiCandidateEvents, 7);
    assert.equal(stats.hits, 4);
    assert.equal(stats.capped, 3);
    assert.equal(stats.budgetExhaustedSessions, 2);
    assert.equal(stats.budgetExhaustedPositionMin, 2);
    assert.equal(stats.budgetExhaustedPositionMax, 3);
    assert.equal(stats.budgetExhaustedPositionSum, 5);
    assert.equal(stats.budgetFirstBlockedSessions, 2);
    assert.equal(stats.budgetFirstBlockedPosition, 3);
    assert.equal(stats.budgetFirstBlockedPositionMin, 3);
    assert.equal(stats.budgetFirstBlockedPositionMax, 4);
    assert.equal(stats.budgetFirstBlockedPositionSum, 7);

    // Third session: duplicate decision is counted at pos 3, then budget blocks at pos 4.
    await run('SID_SENTINEL_3', 'src/solo.js'); // pos 1
    await run('SID_SENTINEL_3', 'src/solo.js'); // pos 2, exhausted
    await run('SID_SENTINEL_3', 'src/solo.js'); // pos 3, duplicate filtered after exhaustion
    assert.equal(dispose.stats().capped, 3);
    await run('SID_SENTINEL_3', 'src/shared.js'); // pos 4, first budget block
    stats = dispose.stats();
    assert.equal(stats.candidateEvents, 11);
    assert.equal(stats.multiCandidateEvents, 11);
    assert.equal(stats.snapshotMisses, 1);
    assert.equal(stats.hits, 6);
    assert.equal(stats.capped, 4);
    assert.equal(stats.budgetExhaustedSessions, 3);
    assert.equal(stats.budgetExhaustedPositionMin, 2);
    assert.equal(stats.budgetExhaustedPositionMax, 3);
    assert.equal(stats.budgetExhaustedPositionSum, 7);
    assert.equal(stats.budgetFirstBlockedSessions, 3);
    assert.equal(stats.budgetFirstBlockedPosition, 3);
    assert.equal(stats.budgetFirstBlockedPositionMin, 3);
    assert.equal(stats.budgetFirstBlockedPositionMax, 4);
    assert.equal(stats.budgetFirstBlockedPositionSum, 11);

    // Failed/skipped events never enter timing counts or snapshot misses.
    const failures = [
      { outcome: { isError: true, error: { message: 'failed' }, content: [] } },
      { exec: makeExec({ cwd: dir, sid: 'SID_FAIL', extra: { signal: { aborted: true } } }) },
      { exec: makeExec({ cwd: dir, sid: 'SID_FAIL', extra: { parent: { token: 'parent' } } }) },
      { exec: makeExec({ cwd: other, sid: 'SID_FAIL' }) },
      { exec: { name: '', arguments: {}, agent: { id: 'SID_FAIL', session: { id: 'SID_FAIL', header: { cwd: dir } } } } },
    ];
    for (const failure of failures) {
      await run('SID_FAIL', 'src/shared.js', failure);
    }
    stats = dispose.stats();
    assert.equal(stats.candidateEvents, 11);
    assert.equal(stats.multiCandidateEvents, 11);
    assert.equal(stats.snapshotMisses, 1);
    assert.equal(stats.hits, 6);
    assert.equal(stats.capped, 4);
    assert.equal(stats.budgetExhaustedSessions, 3);
    assert.equal(stats.budgetExhaustedPositionSum, 7);
    assert.equal(stats.budgetFirstBlockedPositionSum, 11);
    assert.equal(stats.errors, 0);

    dispose();
    const disposed = dispose.stats();
    assert.equal(disposed.registered, false);
    assert.equal(disposed.dedupSessions, 0);
    assert.equal(disposed.dedupSize, 0);
    assert.equal(disposed.candidateEvents, 11);
    assert.equal(disposed.multiCandidateEvents, 11);
    assert.equal(disposed.snapshotMisses, 1);
    assert.equal(disposed.budgetExhaustedSessions, 3);
    assert.equal(disposed.budgetExhaustedPositionMin, 2);
    assert.equal(disposed.budgetExhaustedPositionMax, 3);
    assert.equal(disposed.budgetExhaustedPositionSum, 7);
    assert.equal(disposed.budgetFirstBlockedSessions, 3);
    assert.equal(disposed.budgetFirstBlockedPosition, 3);
    assert.equal(disposed.budgetFirstBlockedPositionMin, 3);
    assert.equal(disposed.budgetFirstBlockedPositionMax, 4);
    assert.equal(disposed.budgetFirstBlockedPositionSum, 11);

    const serialized = JSON.stringify(disposed);
    for (const sentinel of [
      'SID_SENTINEL_1',
      'SID_SENTINEL_2',
      'SID_SENTINEL_3',
      'src/shared.js',
      'src/solo.js',
      'BODY_SENTINEL_alpha',
      'CARD_TITLE_alpha',
    ]) {
      assert.equal(serialized.includes(sentinel), false, `stats leaked ${sentinel}`);
    }

    await run('SID_SENTINEL_1', 'src/shared.js');
    assert.equal(dispose.stats().candidateEvents, 11);
    dispose = null;
  } finally {
    if (dispose) dispose();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('non-shadow DSH applies still expose zero-valued flat timing fields', () => {
  const dispose = apply(makeCtx().ctx, {});
  const stats = dispose.stats();
  for (const key of Object.keys(ZERO_TIMING)) {
    assert.equal(stats[key], 0);
    assert.equal(Object.hasOwn(stats, key), true);
  }
  dispose();
});
