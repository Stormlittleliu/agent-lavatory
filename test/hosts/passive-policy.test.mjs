import test from 'node:test';
import assert from 'node:assert/strict';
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

test('createPolicy exposes decide/stats/clear and returns only compact hits', () => {
  const policy = createPolicy();
  assert.deepEqual(Object.keys(policy).sort(), ['clear', 'decide', 'stats']);
  assert.equal(typeof policy.decide, 'function');
  assert.equal(typeof policy.stats, 'function');
  assert.equal(typeof policy.clear, 'function');
  assert.deepEqual(policy.stats(), ZERO_STATS);
  assert.deepEqual(Object.keys(policy.stats()).sort(), ['capped', 'dedupSessions', 'dedupSize', 'duplicates']);

  const res = policy.decide(evt(), [
    cand('auth-flow', 3, { depth: 9, fallback: false, body: 'SECRET_BODY' }),
  ]);
  assert.deepEqual(res, { hit: { key: 'auth-flow', version: 3 }, reason: 'selected' });
  assert.deepEqual(Object.keys(res).sort(), ['hit', 'reason']);
  assert.deepEqual(Object.keys(res.hit).sort(), ['key', 'version']);
  assert.deepEqual(policy.stats(), { dedupSize: 1, dedupSessions: 1, duplicates: 0, capped: 0 });
});

test('selects first unseen allowed candidate in order and dedupes key@version per session', () => {
  const policy = createPolicy();
  const candidates = [
    cand('a', 1),
    cand('b', 1),
    cand('c', 1),
  ];

  assert.deepEqual(policy.decide(evt(), candidates), {
    hit: { key: 'a', version: 1 },
    reason: 'selected',
  });
  assert.deepEqual(policy.decide(evt(), candidates), {
    hit: { key: 'b', version: 1 },
    reason: 'selected',
  });
  assert.deepEqual(policy.decide(evt(), candidates), {
    hit: null,
    reason: 'budget',
  });
  assert.deepEqual(policy.stats(), { dedupSize: 2, dedupSessions: 1, duplicates: 0, capped: 1 });

  // Duplicate entries and malformed entries are skipped in order.
  const p2 = createPolicy();
  assert.deepEqual(
    p2.decide(evt({ sid: 'dedupe' }), [
      null,
      { key: '../evil', version: 1, depth: 1, fallback: false },
      cand('first', 2),
      cand('first', 2),
      cand('second', 1),
    ]),
    { hit: { key: 'first', version: 2 }, reason: 'selected' },
  );
  assert.equal(p2.stats().dedupSize, 1);
  assert.deepEqual(p2.decide(evt({ sid: 'dedupe' }), [cand('first', 2)]), {
    hit: null,
    reason: 'duplicate',
  });
});

test('dedupe is by key@version, not key alone', () => {
  const policy = createPolicy();
  assert.deepEqual(
    policy.decide(evt(), [cand('a', 1)]),
    { hit: { key: 'a', version: 1 }, reason: 'selected' },
  );
  assert.deepEqual(
    policy.decide(evt(), [cand('a', 1), cand('a', 2)]),
    { hit: { key: 'a', version: 2 }, reason: 'selected' },
  );
  assert.deepEqual(policy.decide(evt(), [cand('a', 1), cand('a', 2)]), {
    hit: null,
    reason: 'duplicate',
  });
  assert.equal(policy.stats().dedupSize, 2);
});

test('strict only forbids fallback:true and reports fallback when only forbidden unseen cards remain', () => {
  const loose = createPolicy();
  assert.deepEqual(
    loose.decide(evt(), [cand('wide', 1, { fallback: true }), cand('narrow', 1)]),
    { hit: { key: 'wide', version: 1 }, reason: 'selected' },
  );

  const strict = createPolicy({ strict: true });
  assert.deepEqual(
    strict.decide(evt(), [cand('wide', 1, { fallback: true }), cand('narrow', 2)]),
    { hit: { key: 'narrow', version: 2 }, reason: 'selected' },
  );

  const p2 = createPolicy({ strict: true });
  assert.deepEqual(
    p2.decide(evt({ sid: 'only-wide' }), [cand('wide', 1, { fallback: true })]),
    { hit: null, reason: 'fallback' },
  );
  assert.deepEqual(p2.stats(), ZERO_STATS);

  // Non-boolean / absent fallback flags are not fallback:true.
  assert.deepEqual(
    p2.decide(evt({ sid: 'loose-flag' }), [
      { key: 'allowed', version: 1, depth: 1 },
      { key: 'also-allowed', version: 1, depth: 1, fallback: 1 },
    ]),
    { hit: { key: 'allowed', version: 1 }, reason: 'selected' },
  );

  // Already seen cards are duplicates; only unseen forbidden cards trigger fallback.
  const p3 = createPolicy({ strict: true });
  assert.equal(p3.decide(evt(), [cand('seen', 1)]).reason, 'selected');
  assert.deepEqual(
    p3.decide(evt(), [cand('seen', 1), cand('wide', 1, { fallback: true })]),
    { hit: null, reason: 'fallback' },
  );
  assert.deepEqual(
    p3.decide(evt(), [cand('seen', 1), cand('what', 1, { fallback: true }), cand('wide', 1, { fallback: true })]),
    { hit: null, reason: 'fallback' },
  );
  assert.deepEqual(p3.decide(evt(), [cand('seen', 1)]), {
    hit: null,
    reason: 'duplicate',
  });
  assert.equal(p3.stats().dedupSize, 1);
});

test('strict fallback reason also wins when a full session has only forbidden unseen cards left', () => {
  const policy = createPolicy({ strict: true });
  assert.equal(policy.decide(evt(), [cand('a', 1)]).reason, 'selected');
  assert.equal(policy.decide(evt(), [cand('b', 1)]).reason, 'selected');
  assert.deepEqual(
    policy.decide(evt(), [cand('a', 1), cand('wide', 1, { fallback: true })]),
    { hit: null, reason: 'fallback' },
  );
  assert.equal(policy.stats().capped, 0);
  assert.deepEqual(
    policy.decide(evt(), [cand('c', 1)]),
    { hit: null, reason: 'budget' },
  );
  assert.equal(policy.stats().capped, 1);
});

test('empty reason for invalid events and candidate lists without changing state', () => {
  const policy = createPolicy();
  const validCandidates = [cand('a', 1)];

  const badEvents = [
    null,
    undefined,
    42,
    [],
    {},
    evt({ host: 'unknown' }),
    evt({ host: '' }),
    evt({ host: 'Claude' }),
    evt({ sid: '' }),
    evt({ sid: '   ' }),
    evt({ sid: null }),
    evt({ sid: 123 }),
    evt({ sid: 'x'.repeat(513) }),
    evt({ agent: '' }),
    evt({ agent: '   ' }),
    evt({ agent: null }),
    evt({ agent: 123 }),
    evt({ agent: 'x'.repeat(513) }),
  ];
  for (const event of badEvents) {
    assert.deepEqual(policy.decide(event, validCandidates), { hit: null, reason: 'empty' });
  }

  const validEvent = evt();
  const badCandidates = [
    undefined,
    null,
    'not-array',
    {},
    [],
    [null, undefined, 42, 'x', []],
    [{ key: '../evil', version: 1, depth: 1, fallback: false }],
    [{ key: 'UPPER', version: 1, depth: 1, fallback: false }],
    [{ key: 'bad key', version: 1, depth: 1, fallback: false }],
    [{ key: 'a', version: 0, depth: 1, fallback: false }],
    [{ key: 'a', version: -1, depth: 1, fallback: false }],
    [{ key: 'a', version: 1.5, depth: 1, fallback: false }],
    [{ key: 'a', version: '1', depth: 1, fallback: false }],
    [{ key: 'a', version: NaN, depth: 1, fallback: false }],
    [{ key: 'a', version: Infinity, depth: 1, fallback: false }],
  ];
  for (const candidates of badCandidates) {
    assert.deepEqual(policy.decide(validEvent, candidates), { hit: null, reason: 'empty' });
  }
  assert.deepEqual(policy.stats(), ZERO_STATS);

  // Boundary id lengths are valid.
  assert.equal(policy.decide(evt({ sid: 's'.repeat(512), agent: 'a'.repeat(512) }), validCandidates).reason, 'selected');
});

test('agent defaults to main and sessions isolate by canonical host/sid/agent JSON key', () => {
  const policy = createPolicy();
  const noAgent = { host: 'claude', sid: 's1' };
  assert.deepEqual(policy.decide(noAgent, [cand('a', 1)]), {
    hit: { key: 'a', version: 1 },
    reason: 'selected',
  });
  assert.deepEqual(policy.decide(evt({ agent: 'main' }), [cand('a', 1)]), {
    hit: null,
    reason: 'duplicate',
  });
  assert.deepEqual(policy.decide(evt({ agent: 'worker' }), [cand('a', 1)]), {
    hit: { key: 'a', version: 1 },
    reason: 'selected',
  });

  // Delimiter-looking values stay distinct via JSON tuple key encoding.
  assert.equal(policy.decide(evt({ sid: 's|1', agent: 'main' }), [cand('a', 1)]).reason, 'selected');
  assert.equal(policy.decide(evt({ sid: 's', agent: '1|main' }), [cand('a', 1)]).reason, 'selected');
  assert.equal(policy.stats().dedupSessions, 4);

  for (const host of ['claude', 'codex', 'gemini', 'antigravity', 'dsh']) {
    assert.equal(
      policy.decide(evt({ host, sid: `host-${host}` }), [cand('a', 1)]).reason,
      'selected',
      host,
    );
  }
  assert.equal(policy.stats().dedupSessions, 9);
});

test('duplicate wins over budget when no unseen cards remain; unseen cards trigger budget first', () => {
  const policy = createPolicy();
  assert.equal(policy.decide(evt(), [cand('a', 1)]).reason, 'selected');
  assert.equal(policy.decide(evt(), [cand('b', 1)]).reason, 'selected');

  assert.deepEqual(policy.decide(evt(), [cand('a', 1), cand('b', 1)]), {
    hit: null,
    reason: 'duplicate',
  });
  assert.deepEqual(policy.decide(evt(), [cand('a', 1), cand('c', 1)]), {
    hit: null,
    reason: 'budget',
  });
  assert.deepEqual(policy.decide(evt(), [cand('c', 1)]), {
    hit: null,
    reason: 'budget',
  });
  assert.deepEqual(policy.stats(), { dedupSize: 2, dedupSessions: 1, duplicates: 0, capped: 2 });
});

test('commit:false previews every reason without mutating state or LRU', () => {
  const policy = createPolicy();
  assert.equal(policy.decide(evt(), [cand('a', 1)], { epoch: 1 }).reason, 'selected');

  assert.deepEqual(
    policy.decide(evt(), [cand('b', 1)], { commit: false, epoch: 1 }),
    { hit: { key: 'b', version: 1 }, reason: 'selected' },
  );
  assert.deepEqual(policy.stats(), { dedupSize: 1, dedupSessions: 1, duplicates: 0, capped: 0 });
  assert.deepEqual(
    policy.decide(evt(), [cand('b', 1)], { epoch: 1 }),
    { hit: { key: 'b', version: 1 }, reason: 'selected' },
  );
  assert.equal(policy.stats().dedupSize, 2);

  // Preview duplicate across a new epoch must not record the epoch or count.
  assert.deepEqual(
    policy.decide(evt(), [cand('a', 1)], { commit: false, epoch: 2 }),
    { hit: null, reason: 'duplicate' },
  );
  assert.equal(policy.stats().duplicates, 0);
  assert.deepEqual(
    policy.decide(evt(), [cand('a', 1)], { epoch: 2 }),
    { hit: null, reason: 'duplicate' },
  );
  assert.equal(policy.stats().duplicates, 1);

  // Preview budget does not count capped, and preview selection does not create a session.
  assert.deepEqual(
    policy.decide(evt(), [cand('c', 1)], { commit: false, epoch: 2 }),
    { hit: null, reason: 'budget' },
  );
  assert.equal(policy.stats().capped, 0);
  assert.deepEqual(
    policy.decide(evt({ sid: 'new' }), [cand('a', 1)], { commit: false }),
    { hit: { key: 'a', version: 1 }, reason: 'selected' },
  );
  assert.equal(policy.stats().dedupSessions, 1);
  assert.equal(policy.decide(evt({ sid: 'new' }), [cand('a', 1)]).reason, 'selected');
  assert.equal(policy.stats().dedupSessions, 2);

  // Preview fallback/empty also leaves state untouched.
  const strict = createPolicy({ strict: true });
  assert.deepEqual(
    strict.decide(evt(), [cand('wide', 1, { fallback: true })], { commit: false }),
    { hit: null, reason: 'fallback' },
  );
  assert.deepEqual(strict.decide(evt(), [], { commit: false }), { hit: null, reason: 'empty' });
  assert.deepEqual(strict.stats(), ZERO_STATS);
});

test('epoch suppresses same-generation duplicate stats and counts first repeat per tag across generations', () => {
  const policy = createPolicy();
  assert.equal(policy.decide(evt(), [cand('a', 1)], { epoch: 10 }).reason, 'selected');
  assert.deepEqual(policy.decide(evt(), [cand('a', 1)], { epoch: 10 }), {
    hit: null,
    reason: 'duplicate',
  });
  assert.deepEqual(policy.decide(evt(), [cand('a', 1)], { epoch: 10 }), {
    hit: null,
    reason: 'duplicate',
  });
  assert.equal(policy.stats().duplicates, 0);

  assert.equal(policy.decide(evt(), [cand('a', 1)], { epoch: 11 }).reason, 'duplicate');
  assert.equal(policy.stats().duplicates, 1);
  assert.equal(policy.decide(evt(), [cand('a', 1)], { epoch: 11 }).reason, 'duplicate');
  assert.equal(policy.stats().duplicates, 1);
  assert.equal(policy.decide(evt(), [cand('a', 1)], { epoch: 12 }).reason, 'duplicate');
  assert.equal(policy.stats().duplicates, 2);

  const multi = createPolicy();
  assert.equal(multi.decide(evt(), [cand('a', 1)], { epoch: 1 }).reason, 'selected');
  assert.equal(multi.decide(evt(), [cand('b', 1)], { epoch: 1 }).reason, 'selected');
  assert.equal(multi.decide(evt(), [cand('a', 1)], { epoch: 2 }).reason, 'duplicate');
  assert.equal(multi.stats().duplicates, 1);
  assert.equal(multi.decide(evt(), [cand('b', 1)], { epoch: 2 }).reason, 'duplicate');
  assert.equal(multi.stats().duplicates, 2);
  assert.equal(multi.decide(evt(), [cand('a', 1)], { epoch: 2 }).reason, 'duplicate');
  assert.equal(multi.stats().duplicates, 2);
});

test('epoch changes never reset the per-session hit budget', () => {
  const policy = createPolicy();
  assert.equal(policy.decide(evt(), [cand('a', 1)], { epoch: 1 }).reason, 'selected');
  assert.equal(policy.decide(evt(), [cand('b', 1)], { epoch: 1 }).reason, 'selected');

  for (let epoch = 2; epoch <= 5; epoch += 1) {
    assert.deepEqual(policy.decide(evt(), [cand('c', 1)], { epoch }), {
      hit: null,
      reason: 'budget',
    });
    assert.deepEqual(policy.stats(), {
      dedupSize: 2,
      dedupSessions: 1,
      duplicates: 0,
      capped: epoch - 1,
    });
  }
  assert.equal(policy.decide(evt(), [cand('a', 1)], { epoch: 6 }).reason, 'duplicate');
  assert.equal(policy.stats().duplicates, 1);
});

test('caps at 512 sessions with LRU by last selected, and empty/duplicate/preview do not evict', () => {
  const policy = createPolicy();
  for (let i = 0; i < 512; i += 1) {
    assert.deepEqual(policy.decide(evt({ sid: `s-${i}` }), [cand('a', 1)]), {
      hit: { key: 'a', version: 1 },
      reason: 'selected',
    });
  }
  assert.deepEqual(policy.stats(), { dedupSize: 512, dedupSessions: 512, duplicates: 0, capped: 0 });

  // Empty events and preview selections must not evict the oldest session.
  assert.equal(policy.decide(evt({ sid: 's-new' }), []).reason, 'empty');
  assert.equal(
    policy.decide(evt({ sid: 's-new' }), [cand('a', 1)], { commit: false }).reason,
    'selected',
  );
  assert.deepEqual(policy.stats(), { dedupSize: 512, dedupSessions: 512, duplicates: 0, capped: 0 });
  assert.equal(policy.decide(evt({ sid: 's-0' }), [cand('a', 1)]).reason, 'duplicate');

  // Duplicate does not refresh LRU either: selecting a second card for s-0 does.
  assert.equal(policy.decide(evt({ sid: 's-0' }), [cand('b', 1)]).reason, 'selected');
  assert.deepEqual(policy.stats(), { dedupSize: 513, dedupSessions: 512, duplicates: 0, capped: 0 });

  // Now s-1 is least recently selected and is evicted by s-new.
  assert.equal(policy.decide(evt({ sid: 's-new' }), [cand('a', 1)]).reason, 'selected');
  assert.deepEqual(policy.stats(), { dedupSize: 513, dedupSessions: 512, duplicates: 0, capped: 0 });
  assert.equal(policy.decide(evt({ sid: 's-0' }), [cand('a', 1)]).reason, 'duplicate');
  assert.equal(policy.decide(evt({ sid: 's-1' }), [cand('a', 1)]).reason, 'selected');
  assert.deepEqual(policy.stats(), { dedupSize: 513, dedupSessions: 512, duplicates: 0, capped: 0 });
});

test('flooding sessions stays bounded at 512 sessions and evicts dedupSize too', () => {
  const policy = createPolicy();
  for (let i = 0; i < 600; i += 1) {
    assert.equal(policy.decide(evt({ sid: `flood-${i}` }), [cand('a', 1)]).reason, 'selected');
  }
  assert.deepEqual(policy.stats(), { dedupSize: 512, dedupSessions: 512, duplicates: 0, capped: 0 });
  assert.equal(policy.decide(evt({ sid: 'flood-0' }), [cand('a', 1)]).reason, 'selected');
  assert.equal(policy.decide(evt({ sid: 'flood-599' }), [cand('a', 1)]).reason, 'duplicate');
});

test('clear resets sessions and all cumulative stats and allows reuse', () => {
  const policy = createPolicy();
  assert.equal(policy.decide(evt(), [cand('a', 1)], { epoch: 1 }).reason, 'selected');
  assert.equal(policy.decide(evt(), [cand('b', 1)], { epoch: 1 }).reason, 'selected');
  assert.equal(policy.decide(evt(), [cand('c', 1)], { epoch: 1 }).reason, 'budget');
  assert.equal(policy.decide(evt(), [cand('a', 1)], { epoch: 2 }).reason, 'duplicate');
  assert.deepEqual(policy.stats(), { dedupSize: 2, dedupSessions: 1, duplicates: 1, capped: 1 });

  assert.equal(policy.clear(), undefined);
  assert.deepEqual(policy.stats(), ZERO_STATS);
  assert.equal(policy.decide(evt(), [cand('a', 1)], { epoch: 3 }).reason, 'selected');
  assert.deepEqual(policy.stats(), { dedupSize: 1, dedupSessions: 1, duplicates: 0, capped: 0 });
  policy.clear();
  policy.clear();
  assert.deepEqual(policy.stats(), ZERO_STATS);
});

test('does not retain input objects and returns fresh hits', () => {
  const policy = createPolicy();
  const event = evt();
  const candidate = { key: 'a', version: 1, depth: 4, fallback: false, secret: 'DO_NOT_KEEP' };
  const first = policy.decide(event, [candidate]);
  assert.deepEqual(first, { hit: { key: 'a', version: 1 }, reason: 'selected' });
  first.hit.key = 'mutated';
  candidate.key = 'changed';
  event.sid = 'changed';

  assert.deepEqual(policy.decide(evt(), [cand('a', 1)]), {
    hit: null,
    reason: 'duplicate',
  });
  assert.equal(policy.decide(evt({ sid: 'changed' }), [cand('a', 1)]).reason, 'selected');
  assert.deepEqual(policy.stats(), { dedupSize: 2, dedupSessions: 2, duplicates: 0, capped: 0 });
});

test('throws from hostile getters are contained as empty decisions without partial state', () => {
  const policy = createPolicy();
  const throwingEvent = {};
  Object.defineProperty(throwingEvent, 'host', {
    get() {
      throw new Error('host getter');
    },
  });
  assert.deepEqual(policy.decide(throwingEvent, [cand('a', 1)]), {
    hit: null,
    reason: 'empty',
  });

  const throwingCandidate = {};
  Object.defineProperty(throwingCandidate, 'key', {
    get() {
      throw new Error('key getter');
    },
  });
  assert.deepEqual(policy.decide(evt(), [throwingCandidate]), {
    hit: null,
    reason: 'empty',
  });
  assert.deepEqual(policy.stats(), ZERO_STATS);
});
