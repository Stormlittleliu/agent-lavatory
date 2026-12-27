import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initWorkspace, saveCard } from '../../src/core/lav-engine.mjs';
import { createObserver } from '../../bench/policy-diff.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(HERE, '../../bench/compare-passive.mjs');
const DEFAULT_FIELDS = [
  'events',
  'candidateEvents',
  'differences',
  'direct',
  'downstream',
  'rate',
  'candidateRate',
  'baseline',
  'strict',
  'examples',
];
const TIMING_FIELDS = [
  'candidateEvents',
  'multiCandidateEvents',
  'snapshotMisses',
  'budgetExhaustedSessions',
  'budgetExhaustedPositionMin',
  'budgetExhaustedPositionMax',
  'budgetExhaustedPositionSum',
  'budgetFirstBlockedSessions',
  'budgetFirstBlockedPosition',
  'budgetFirstBlockedPositionMin',
  'budgetFirstBlockedPositionMax',
  'budgetFirstBlockedPositionSum',
];

function makeProject(prefix = 'lav-passive-evidence-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const init = initWorkspace({
    workspace: dir,
    projectId: 'passive-evidence',
    domains: { core: 'Core' },
  });
  assert.equal(init.ok, true, init.message);
  return dir;
}

function saveOk(dir, spec) {
  const result = saveCard({
    workspace: dir,
    category: 'concept',
    domain: 'core',
    body: 'Passive evidence test card body.',
    expectedVersion: 0,
    ...spec,
  });
  assert.equal(result.ok, true, result.message);
  return result;
}

function toInput(lines) {
  return `${lines
    .map((line) => (typeof line === 'string' ? line : JSON.stringify(line)))
    .join('\n')}\n`;
}

function run(dir, lines, extraArgs = []) {
  return spawnSync(
    process.execPath,
    [CLI_PATH, '--workspace', dir, ...extraArgs],
    { input: toInput(lines), encoding: 'utf8' },
  );
}

function parseOut(result) {
  assert.equal(result.stderr, '');
  assert.ok(result.stdout.endsWith('\n'));
  const body = result.stdout.slice(0, -1);
  assert.equal(body.includes('\n'), false);
  return JSON.parse(body);
}

function readEvent(dir, sid, relPath) {
  return {
    host: 'codex',
    payload: {
      session_id: sid,
      cwd: dir,
      tool_name: 'read_file',
      tool_input: { file_path: path.join(dir, relPath) },
    },
  };
}

test('evidence is opt-in on success and default output stays unchanged', () => {
  const dir = makeProject();
  try {
    saveOk(dir, {
      key: 'compat-card',
      title: 'Compat',
      summary: 'Compat',
      waypoints: ['src/compat.js'],
    });
    const lines = [readEvent(dir, 'compat-sid', 'src/compat.js')];

    const plain = run(dir, lines);
    assert.equal(plain.status, 0);
    const plainOut = parseOut(plain);
    assert.equal(plainOut.ok, true);
    assert.equal(Object.hasOwn(plainOut, 'evidence'), false);
    assert.deepEqual(Object.keys(plainOut).sort(), ['ok', 'skipped', ...DEFAULT_FIELDS].sort());
    assert.deepEqual(Object.keys(createObserver().report()).sort(), DEFAULT_FIELDS.sort());

    const withEvidence = run(dir, lines, ['--evidence']);
    assert.equal(withEvidence.status, 0);
    const evidenceOut = parseOut(withEvidence);
    assert.equal(evidenceOut.ok, true);
    const { evidence, ...stats } = evidenceOut;
    assert.deepEqual(stats, plainOut);
    assert.deepEqual(
      Object.keys(evidence).sort(),
      ['baselineTiming', 'cardCount', 'indexId', 'strictTiming'].sort(),
    );
    assert.match(evidence.indexId, /^[0-9a-f]{64}$/);
    assert.equal(evidence.cardCount, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('failed --evidence run keeps legacy failure output without evidence', () => {
  const dir = makeProject();
  try {
    const result = run(dir, [], ['--evidence', '--bogus']);
    assert.equal(result.status, 1);
    const out = parseOut(result);
    assert.equal(out.ok, false);
    assert.equal(out.code, 'INVALID_ARGUMENT');
    assert.equal(Object.hasOwn(out, 'evidence'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('indexId is stable for the same input data and changes when a card changes; no raw data leaks', () => {
  const dirA = makeProject();
  const dirB = makeProject();
  try {
    const sentinels = [
      'CARD_TITLE_SENTINEL_ALPHA',
      'CARD_SUMMARY_SENTINEL_ALPHA',
      'CARD_BODY_SENTINEL_ALPHA',
      'SECRET_WAYPOINT_SENTINEL_ALPHA.js',
      'INPUT_SESSION_SENTINEL_ALPHA',
    ];
    const alpha = {
      key: 'alpha-card',
      title: sentinels[0],
      summary: sentinels[1],
      body: sentinels[2],
      waypoints: ['src/SECRET_WAYPOINT_SENTINEL_ALPHA.js', 'src/shared.js'],
    };
    const beta = {
      key: 'beta-card',
      title: 'Beta',
      summary: 'Beta',
      body: 'Beta body.',
      waypoints: ['src/beta.js'],
    };
    saveOk(dirA, alpha);
    saveOk(dirA, beta);
    saveOk(dirB, beta);
    saveOk(dirB, alpha);

    const lineA = [readEvent(dirA, sentinels[4], 'src/shared.js')];
    const eventB = [readEvent(dirB, 'other-sid', 'src/shared.js')];
    const first = parseOut(run(dirA, lineA, ['--evidence']));
    const second = parseOut(run(dirA, lineA, ['--evidence']));
    const reordered = parseOut(run(dirB, eventB, ['--evidence']));

    assert.match(first.evidence.indexId, /^[0-9a-f]{64}$/);
    assert.equal(first.evidence.cardCount, 2);
    assert.equal(second.evidence.indexId, first.evidence.indexId);
    assert.equal(second.evidence.cardCount, first.evidence.cardCount);
    assert.equal(reordered.evidence.indexId, first.evidence.indexId);
    assert.equal(reordered.evidence.cardCount, 2);

    const stdoutText = run(dirA, lineA, ['--evidence']).stdout;
    for (const sentinel of [...sentinels, 'alpha-card', 'beta-card', dirA]) {
      assert.equal(stdoutText.includes(sentinel), false, `leaked ${sentinel}`);
    }

    saveOk(dirA, {
      key: 'alpha-card',
      title: sentinels[0],
      summary: sentinels[1],
      body: sentinels[2],
      waypoints: ['src/SECRET_WAYPOINT_SENTINEL_ALPHA.js', 'src/shared.js', 'src/extra.js'],
      expectedVersion: 1,
    });
    const changed = parseOut(run(dirA, lineA, ['--evidence']));
    assert.equal(changed.evidence.cardCount, 2);
    assert.notEqual(changed.evidence.indexId, first.evidence.indexId);

    saveOk(dirA, {
      key: 'gamma-card',
      title: 'Gamma',
      summary: 'Gamma',
      body: 'Gamma body.',
      waypoints: ['src/shared.js'],
    });
    const added = parseOut(run(dirA, lineA, ['--evidence']));
    assert.equal(added.evidence.cardCount, 3);
    assert.notEqual(added.evidence.indexId, changed.evidence.indexId);
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('evidence reuses both policy timings and reports timing denominators and offline snapshot misses', () => {
  const dir = makeProject();
  try {
    saveOk(dir, { key: 'broad', title: 'Broad', summary: 'Broad', waypoints: ['src/app'] });
    saveOk(dir, {
      key: 'narrow',
      title: 'Narrow',
      summary: 'Narrow',
      waypoints: ['src/app/feature.js'],
    });
    saveOk(dir, { key: 'other', title: 'Other', summary: 'Other', waypoints: ['src/other.js'] });
    const lines = [
      readEvent(dir, 's1', 'src/app/feature.js'),
      readEvent(dir, 's1', 'src/app/feature.js'),
      readEvent(dir, 's1', 'src/app/other.js'),
      readEvent(dir, 's1', 'src/other.js'),
      readEvent(dir, 's1', 'src/app/feature.js'),
      readEvent(dir, 's1', 'src/none.js'),
      '{"host":"codex","payload":{"secret":"BAD_LINE_SENTINEL"',
    ];

    const result = run(dir, lines, ['--evidence']);
    assert.equal(result.status, 0);
    const out = parseOut(result);
    assert.equal(out.events, 6);
    assert.equal(out.skipped, 1);
    assert.equal(out.candidateEvents, 5);
    assert.equal(out.differences, 2);
    assert.equal(out.rate, 2 / 6);
    assert.equal(out.candidateRate, 2 / 5);
    assert.equal(result.stdout.includes('BAD_LINE_SENTINEL'), false);
    assert.equal(result.stdout.includes(dir), false);

    assert.deepEqual(
      Object.keys(out.evidence).sort(),
      ['baselineTiming', 'cardCount', 'indexId', 'strictTiming'].sort(),
    );
    for (const side of ['baselineTiming', 'strictTiming']) {
      const timing = out.evidence[side];
      assert.deepEqual(Object.keys(timing).sort(), TIMING_FIELDS.sort());
      assert.equal(timing.candidateEvents, out.candidateEvents);
      assert.equal(timing.multiCandidateEvents, 3);
      assert.equal(timing.snapshotMisses, 0);
      assert.equal(timing.budgetExhaustedSessions, 1);
      assert.equal(timing.budgetExhaustedPositionMin === timing.budgetExhaustedPositionMax, true);
      assert.equal(timing.budgetExhaustedPositionSum, timing.budgetExhaustedPositionMin);
      assert.equal(timing.budgetFirstBlockedSessions, 1);
      assert.equal(timing.budgetFirstBlockedPosition, 4);
      assert.equal(timing.budgetFirstBlockedPositionMin, 4);
      assert.equal(timing.budgetFirstBlockedPositionMax, 4);
      assert.equal(timing.budgetFirstBlockedPositionSum, 4);
    }
    assert.equal(out.evidence.baselineTiming.budgetExhaustedPositionMin, 2);
    assert.equal(out.evidence.strictTiming.budgetExhaustedPositionMin, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
