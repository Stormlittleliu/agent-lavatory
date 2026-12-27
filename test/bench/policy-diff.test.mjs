import test from 'node:test';
import assert from 'node:assert/strict';
import { createObserver } from '../../bench/policy-diff.mjs';

function evt(sid = 's1', overrides = {}) {
  return {
    host: 'claude',
    sid,
    agent: 'main',
    cwd: '/repo',
    paths: ['src/a.js'],
    ...overrides,
  };
}

const cand = (key, version, depth, fallback = false) => ({ key, version, depth, fallback });

function reportLeaks(report, sentinels) {
  const text = JSON.stringify(report);
  for (const sentinel of sentinels) {
    assert.equal(text.includes(sentinel), false, `report leaked ${sentinel}`);
  }
}

test('concrete -> repeated fallback -> new card budget aftereffect', () => {
  const observer = createObserver();
  const candidates = [
    cand('concrete', 1, 3, false),
    cand('fallback', 1, 1, true),
  ];

  observer.observe(evt('s1'), candidates);
  observer.observe(evt('s1'), candidates);
  observer.observe(evt('s1'), [cand('fresh', 1, 3, false)]);

  const report = observer.report();
  assert.equal(report.events, 3);
  assert.equal(report.candidateEvents, 3);
  assert.equal(report.differences, 2);
  assert.equal(report.direct, 1);
  assert.equal(report.downstream, 1);
  assert.equal(report.rate, 2 / 3);
  assert.equal(report.candidateRate, 2 / 3);

  assert.deepEqual(report.baseline, {
    hits: 2,
    reasons: { selected: 2, empty: 0, duplicate: 0, budget: 1, fallback: 0 },
  });
  assert.deepEqual(report.strict, {
    hits: 2,
    reasons: { selected: 2, empty: 0, duplicate: 0, budget: 0, fallback: 1 },
  });

  assert.deepEqual(report.examples, [
    {
      seq: 2,
      baseline: { key: 'fallback', version: 1 },
      strict: null,
      baselineReason: 'selected',
      strictReason: 'fallback',
      classification: 'direct',
    },
    {
      seq: 3,
      baseline: null,
      strict: { key: 'fresh', version: 1 },
      baselineReason: 'budget',
      strictReason: 'selected',
      classification: 'downstream',
    },
  ]);
  assert.equal(report.direct + report.downstream, report.differences);
});

test('same-track policies produce no differences and zero/empty rates are safe', () => {
  const fresh = createObserver().report();
  assert.equal(fresh.rate, null);
  assert.equal(fresh.candidateRate, null);
  assert.equal(fresh.events, 0);
  assert.equal(fresh.candidateEvents, 0);
  assert.deepEqual(fresh.examples, []);

  const observer = createObserver();
  observer.observe(evt('s1'), [cand('a', 1, 2)]);
  observer.observe(evt('s1'), [cand('b', 1, 2)]);
  observer.observe(evt('s1'), [cand('c', 1, 2)]);
  observer.observe(evt('s1'), []);

  const report = observer.report();
  assert.equal(report.events, 4);
  assert.equal(report.candidateEvents, 3);
  assert.equal(report.differences, 0);
  assert.equal(report.direct, 0);
  assert.equal(report.downstream, 0);
  assert.equal(report.rate, 0);
  assert.equal(report.candidateRate, 0);
  assert.deepEqual(report.examples, []);
  assert.equal(report.baseline.hits, 2);
  assert.equal(report.strict.hits, 2);
  assert.equal(report.baseline.reasons.selected, 2);
  assert.equal(report.baseline.reasons.budget, 1);
  assert.equal(report.baseline.reasons.empty, 1);

  const emptyOnly = createObserver();
  emptyOnly.observe(evt('s1'), []);
  const emptyReport = emptyOnly.report();
  assert.equal(emptyReport.events, 1);
  assert.equal(emptyReport.candidateEvents, 0);
  assert.equal(emptyReport.rate, 0);
  assert.equal(emptyReport.candidateRate, null);
});

test('dedup and budget state stay isolated by host, session id, and agent', () => {
  const observer = createObserver();
  const candidates = [cand('x', 1, 1, false)];

  observer.observe(evt('s1', { host: 'claude' }), candidates);
  observer.observe(evt('s1', { host: 'claude' }), candidates);
  observer.observe(evt('s1', { host: 'codex' }), candidates);
  observer.observe(evt('s1', { host: 'claude', agent: 'worker' }), candidates);
  observer.observe(evt('s2', { host: 'claude' }), candidates);

  const report = observer.report();
  assert.equal(report.differences, 0);
  assert.equal(report.baseline.hits, 4);
  assert.equal(report.strict.hits, 4);
  assert.equal(report.baseline.reasons.duplicate, 1);
  assert.equal(report.strict.reasons.duplicate, 1);
});

test('a divergent fallback session does not leak into another session', () => {
  const observer = createObserver();
  const candidates = [
    cand('concrete', 1, 3, false),
    cand('fallback', 1, 1, true),
  ];

  observer.observe(evt('s1'), candidates);
  observer.observe(evt('s1'), candidates);
  observer.observe(evt('s2'), candidates);
  observer.observe(evt('s2'), candidates);

  const report = observer.report();
  assert.equal(report.events, 4);
  assert.equal(report.differences, 2);
  assert.equal(report.direct, 2);
  assert.equal(report.downstream, 0);
  assert.equal(report.baseline.hits, 4);
  assert.equal(report.strict.hits, 2);
  assert.deepEqual(
    report.examples.map((item) => item.seq),
    [2, 4],
  );
});

test('examples cap at 8 and never include raw path or session identity', () => {
  const observer = createObserver();
  const sentinels = [];
  for (let i = 0; i < 11; i += 1) {
    const sid = `SID_SECRET_${i}`;
    const cwd = `/repo/CWD_SECRET_${i}`;
    const rawPath = `${cwd}/PATH_SECRET_${i}.js`;
    sentinels.push(sid, cwd, rawPath, `PATH_SECRET_${i}`);
    observer.observe(evt(sid, { cwd, paths: [rawPath] }), [cand('fb', 1, 1, true)]);
  }

  const report = observer.report();
  assert.equal(report.events, 11);
  assert.equal(report.candidateEvents, 11);
  assert.equal(report.differences, 11);
  assert.equal(report.direct, 11);
  assert.equal(report.downstream, 0);
  assert.equal(report.baseline.hits, 11);
  assert.equal(report.strict.hits, 0);
  assert.equal(report.strict.reasons.fallback, 11);
  assert.equal(report.examples.length, 8);
  assert.deepEqual(
    report.examples.map((item) => item.seq),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  for (const example of report.examples) {
    assert.deepEqual(Object.keys(example).sort(), [
      'baseline',
      'baselineReason',
      'classification',
      'seq',
      'strict',
      'strictReason',
    ]);
    assert.deepEqual(example.baseline, { key: 'fb', version: 1 });
    assert.equal(example.strict, null);
    assert.equal(example.baselineReason, 'selected');
    assert.equal(example.strictReason, 'fallback');
    assert.equal(example.classification, 'direct');
  }
  reportLeaks(report, sentinels);
});
