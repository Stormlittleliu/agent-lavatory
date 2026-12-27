import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeStepWindows } from '../../bench/step-window.mjs';

const FIELDS = [
  'events',
  'steps',
  'hits',
  'readHits',
  'writeHits',
  'otherHits',
  'priorStep',
  'sameStepOnly',
  'firstHere',
  'laterStep',
  'laterWrite',
  'sameStepMultiHitSteps',
];
const ZERO = Object.fromEntries(FIELDS.map((field) => [field, 0]));

function cand(key, version = 1) {
  return { key, version, depth: 1, fallback: false };
}

function row(step, kind, candidates) {
  return { step, kind, candidates };
}

function expected(overrides = {}) {
  return { ...ZERO, ...overrides };
}

function assertSummaryShape(result) {
  assert.equal(result !== null && typeof result === 'object' && !Array.isArray(result), true);
  assert.deepEqual(Object.keys(result).sort(), [...FIELDS].sort());
  for (const field of FIELDS) {
    assert.equal(Number.isSafeInteger(result[field]), true, field);
    assert.ok(result[field] >= 0, field);
  }
  assert.equal(result.readHits + result.writeHits + result.otherHits, result.hits);
  assert.equal(result.priorStep + result.sameStepOnly + result.firstHere, result.hits);
  assert.ok(result.laterWrite <= result.laterStep);
  assert.ok(result.laterStep <= result.hits);
  assert.ok(result.hits <= result.events);
  assert.ok(result.steps <= result.events);
  assert.ok(result.sameStepMultiHitSteps <= Math.floor(result.hits / 2));
}

function assertSummary(result, overrides) {
  assertSummaryShape(result);
  assert.deepEqual(result, expected(overrides));
}

test('empty input returns exact flat all-zero summary', () => {
  assertSummary(summarizeStepWindows([]), {});
});

test('counts events, steps, kind hits, and empty candidate rows', () => {
  assertSummary(
    summarizeStepWindows([
      row(0, 'read', []),
      row(1, 'write', [cand('alpha', 1)]),
    ]),
    { events: 2, steps: 2, hits: 1, writeHits: 1, firstHere: 1 },
  );

  assertSummary(
    summarizeStepWindows([
      row(1, 'read', [cand('alpha', 1)]),
      row(2, 'other', [cand('beta', 1)]),
    ]),
    { events: 2, steps: 2, hits: 2, readHits: 1, otherHits: 1, firstHere: 2 },
  );
});

test('identifies cards by key+version and ignores same-step duplicate events', () => {
  assertSummary(
    summarizeStepWindows([
      row(1, 'read', [cand('alpha', 1)]),
      row(1, 'write', [cand('alpha', 1)]),
    ]),
    { events: 2, steps: 1, hits: 1, readHits: 1, firstHere: 1 },
  );

  assertSummary(
    summarizeStepWindows([
      row(1, 'read', [cand('alpha', 1)]),
      row(2, 'write', [cand('alpha', 2)]),
    ]),
    { events: 2, steps: 2, hits: 2, readHits: 1, writeHits: 1, firstHere: 2 },
  );
});

test('classifies prior-step, same-step-only, and first-here hits exclusively', () => {
  assertSummary(
    summarizeStepWindows([
      row(1, 'read', [cand('beta', 1), cand('alpha', 1)]),
      row(2, 'read', [cand('alpha', 1)]),
    ]),
    { events: 2, steps: 2, hits: 2, readHits: 2, priorStep: 1, firstHere: 1 },
  );

  assertSummary(
    summarizeStepWindows([
      row(1, 'read', []),
      row(2, 'write', [cand('beta', 1), cand('alpha', 1)]),
      row(2, 'other', [cand('alpha', 1)]),
    ]),
    {
      events: 3,
      steps: 2,
      hits: 2,
      writeHits: 1,
      otherHits: 1,
      sameStepOnly: 1,
      firstHere: 1,
      sameStepMultiHitSteps: 1,
    },
  );

  assertSummary(
    summarizeStepWindows([
      row(1, 'read', [cand('beta', 1), cand('alpha', 1)]),
      row(2, 'read', [cand('alpha', 2)]),
    ]),
    { events: 2, steps: 2, hits: 2, readHits: 2, firstHere: 2 },
  );
});

test('counts later-step and later-write once per hit, ignoring same-step later rows', () => {
  assertSummary(
    summarizeStepWindows([
      row(1, 'read', [cand('alpha', 1)]),
      row(2, 'write', [cand('alpha', 1)]),
      row(3, 'write', [cand('alpha', 1)]),
      row(4, 'write', [cand('alpha', 1)]),
      row(5, 'write', [cand('beta', 1)]),
    ]),
    {
      events: 5,
      steps: 5,
      hits: 2,
      readHits: 1,
      writeHits: 1,
      firstHere: 2,
      laterStep: 1,
      laterWrite: 1,
    },
  );

  assertSummary(
    summarizeStepWindows([
      row(1, 'read', [cand('alpha', 1)]),
      row(1, 'write', [cand('alpha', 1)]),
      row(2, 'read', [cand('alpha', 1)]),
      row(3, 'other', [cand('beta', 1)]),
    ]),
    {
      events: 4,
      steps: 3,
      hits: 2,
      readHits: 1,
      otherHits: 1,
      firstHere: 2,
      laterStep: 1,
    },
  );
});

test('enforces policy hit budget cap within a single invocation', () => {
  assertSummary(
    summarizeStepWindows([
      row(1, 'read', [cand('alpha', 1)]),
      row(2, 'write', [cand('beta', 1)]),
      row(3, 'other', [cand('gamma', 1)]),
    ]),
    {
      events: 3,
      steps: 3,
      hits: 2,
      readHits: 1,
      writeHits: 1,
      firstHere: 2,
    },
  );
});

test('treats concurrent same-step events in order and counts multi-hit steps', () => {
  assertSummary(
    summarizeStepWindows([
      row(1, 'read', [cand('alpha', 1)]),
      row(1, 'write', [cand('beta', 1)]),
    ]),
    {
      events: 2,
      steps: 1,
      hits: 2,
      readHits: 1,
      writeHits: 1,
      firstHere: 2,
      sameStepMultiHitSteps: 1,
    },
  );
});

test('creates a fresh policy and identity per call', () => {
  const input = [
    row(1, 'read', [cand('alpha', 1)]),
    row(2, 'write', [cand('beta', 1)]),
  ];
  const first = summarizeStepWindows(input);
  const second = summarizeStepWindows(input);
  assertSummary(first, {
    events: 2,
    steps: 2,
    hits: 2,
    readHits: 1,
    writeHits: 1,
    firstHere: 2,
  });
  assert.deepEqual(second, first);

  assertSummary(
    summarizeStepWindows([row(0, 'other', [cand('alpha', 1)])]),
    { events: 1, steps: 1, hits: 1, otherHits: 1, firstHere: 1 },
  );
});

test('accepts maximum safe integer step numbers', () => {
  assertSummary(
    summarizeStepWindows([
      row(Number.MAX_SAFE_INTEGER, 'read', [cand('alpha', 1)]),
    ]),
    { events: 1, steps: 1, hits: 1, readHits: 1, firstHere: 1 },
  );
});

const SECRET_KEY = 'SECRET_KEY_SENTINEL';
const SECRET_INPUT = 'SECRET_INPUT_SENTINEL';
const SECRET_KIND = 'SECRET_KIND_SENTINEL';
const SECRET_PATH = '/repo/SECRET_PATH_SENTINEL/file.js';
const VALID_SENTINEL_KEY = 'secret-card-sentinel';
const ERROR_SENTINELS = [
  SECRET_KEY,
  SECRET_INPUT,
  SECRET_KIND,
  SECRET_PATH,
  'SECRET_PATH_SENTINEL',
  VALID_SENTINEL_KEY,
];

const INVALID_CASES = [
  ['null rows', () => summarizeStepWindows(null)],
  ['non-array rows', () => summarizeStepWindows({})],
  ['string rows', () => summarizeStepWindows(`row-${SECRET_INPUT}`)],
  ['null row', () => summarizeStepWindows([null])],
  ['array row', () => summarizeStepWindows([[row(1, 'read', [])]])],
  ['string row', () => summarizeStepWindows([SECRET_INPUT])],
  ['missing step', () => summarizeStepWindows([{ kind: 'read', candidates: [] }])],
  ['null step', () => summarizeStepWindows([row(null, 'read', [])])],
  ['negative step', () => summarizeStepWindows([row(-1, 'read', [])])],
  ['fractional step', () => summarizeStepWindows([row(1.5, 'read', [])])],
  [
    'unsafe step',
    () => summarizeStepWindows([row(Number.MAX_SAFE_INTEGER + 1, 'read', [])]),
  ],
  ['NaN step', () => summarizeStepWindows([row(Number.NaN, 'read', [])])],
  [
    'infinite step',
    () => summarizeStepWindows([row(Number.POSITIVE_INFINITY, 'read', [])]),
  ],
  ['string step', () => summarizeStepWindows([row('1', 'read', [])])],
  ['missing kind', () => summarizeStepWindows([row(1, undefined, [])])],
  ['invalid kind sentinel', () => summarizeStepWindows([row(1, SECRET_KIND, [])])],
  [
    'missing candidates',
    () => summarizeStepWindows([{ step: 1, kind: 'read' }]),
  ],
  ['non-array candidates', () => summarizeStepWindows([row(1, 'read', {})])],
  [
    'null candidate after valid',
    () =>
      summarizeStepWindows([
        row(1, 'read', [cand(VALID_SENTINEL_KEY, 1), null]),
      ]),
  ],
  [
    'string candidate',
    () => summarizeStepWindows([row(1, 'read', [SECRET_KEY])]),
  ],
  [
    'array candidate',
    () =>
      summarizeStepWindows([
        row(1, 'read', [[cand(VALID_SENTINEL_KEY, 1)]]),
      ]),
  ],
  [
    'path-like key',
    () => summarizeStepWindows([row(1, 'read', [cand(SECRET_PATH, 1)])]),
  ],
  [
    'uppercase key',
    () => summarizeStepWindows([row(1, 'read', [cand(SECRET_KEY, 1)])]),
  ],
  ['empty key', () => summarizeStepWindows([row(1, 'read', [cand('', 1)])])],
  [
    'non-string key',
    () =>
      summarizeStepWindows([
        row(1, 'read', [{ key: 7, version: 1, depth: 1, fallback: false }]),
      ]),
  ],
  [
    'missing version',
    () =>
      summarizeStepWindows([
        row(1, 'read', [{ key: VALID_SENTINEL_KEY, depth: 1, fallback: false }]),
      ]),
  ],
  [
    'zero version',
    () =>
      summarizeStepWindows([
        row(1, 'read', [cand(VALID_SENTINEL_KEY, 0)]),
      ]),
  ],
  [
    'negative version',
    () =>
      summarizeStepWindows([
        row(1, 'read', [cand(VALID_SENTINEL_KEY, -1)]),
      ]),
  ],
  [
    'fractional version',
    () =>
      summarizeStepWindows([
        row(1, 'read', [cand(VALID_SENTINEL_KEY, 1.5)]),
      ]),
  ],
  [
    'string version',
    () =>
      summarizeStepWindows([
        row(1, 'read', [cand(VALID_SENTINEL_KEY, '1')]),
      ]),
  ],
  [
    'NaN version',
    () =>
      summarizeStepWindows([
        row(1, 'read', [cand(VALID_SENTINEL_KEY, Number.NaN)]),
      ]),
  ],
  [
    'invalid candidate after earlier hit',
    () =>
      summarizeStepWindows([
        row(1, 'read', [cand('alpha', 1)]),
        row(2, 'write', [null]),
      ]),
  ],
  [
    'out-of-order step',
    () =>
      summarizeStepWindows([
        row(2, 'read', [cand(VALID_SENTINEL_KEY, 1)]),
        row(1, 'write', []),
      ]),
  ],
  [
    'out-of-order after repeat',
    () =>
      summarizeStepWindows([
        row(1, 'read', []),
        row(1, 'write', []),
        row(0, 'other', []),
      ]),
  ],
  [
    'out-of-order empty candidates',
    () =>
      summarizeStepWindows([
        row(5, 'read', []),
        row(4, 'write', []),
      ]),
  ],
];

function assertGenericError(label, fn) {
  let thrown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, `${label}: expected an error`);
  assert.ok(thrown instanceof Error, `${label}: expected an Error instance`);
  let serialized = '';
  try {
    serialized = JSON.stringify(thrown);
  } catch {
    serialized = '';
  }
  const text = [
    String(thrown),
    typeof thrown.message === 'string' ? thrown.message : '',
    typeof thrown.stack === 'string' ? thrown.stack : '',
    thrown.code === undefined ? '' : String(thrown.code),
    serialized,
  ].join('\n');
  for (const sentinel of ERROR_SENTINELS) {
    assert.equal(text.includes(sentinel), false, `${label}: error leaked ${sentinel}`);
  }
}

test('rejects malformed rows, candidates, and order regressions with redacted errors', () => {
  for (const [label, run] of INVALID_CASES) {
    assertGenericError(label, run);
  }
});

function captureError(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  assert.fail('expected an error');
}

function assertFreshGenericError(label, thrown, original, secrets) {
  assert.ok(thrown instanceof Error, `${label}: expected an Error instance`);
  assert.notEqual(thrown, original, `${label}: must not rethrow the original error`);
  assert.equal(thrown.message, 'INVALID_STEP_WINDOW_INPUT', label);
  assert.equal(Object.prototype.hasOwnProperty.call(thrown, 'cause'), false, label);
  assert.equal(thrown.cause, undefined, label);
  const text = [
    String(thrown),
    thrown.message,
    typeof thrown.stack === 'string' ? thrown.stack : '',
    JSON.stringify(thrown),
  ].join('\n');
  for (const secret of secrets) {
    assert.equal(text.includes(secret), false, `${label}: leaked ${secret}`);
  }
}

test('replaces a previously caught error mutated and rethrown by a getter', () => {
  const REUSED_SECRET = 'PRIVATE_REUSED_ERROR_MESSAGE_SENTINEL';
  const CAUSE_SECRET = 'PRIVATE_REUSED_CAUSE_SENTINEL';
  const prior = captureError(() => summarizeStepWindows(null));
  prior.message = REUSED_SECRET;
  prior.cause = new Error(CAUSE_SECRET);

  const hostileCandidate = {};
  Object.defineProperty(hostileCandidate, 'key', {
    get() {
      throw prior;
    },
  });

  const thrown = captureError(() =>
    summarizeStepWindows([row(1, 'read', [hostileCandidate])]),
  );
  assertFreshGenericError('reused error', thrown, prior, [
    REUSED_SECRET,
    CAUSE_SECRET,
  ]);
});

test('replaces a proxy whose getPrototypeOf trap throws private text', () => {
  const PROXY_SECRET = 'PRIVATE_PROXY_GET_PROTOTYPE_OF_SENTINEL';
  const hostileError = new Proxy(new Error(PROXY_SECRET), {
    getPrototypeOf() {
      throw new Error(PROXY_SECRET);
    },
  });

  const hostileCandidate = {};
  Object.defineProperty(hostileCandidate, 'key', {
    get() {
      throw hostileError;
    },
  });

  const thrown = captureError(() =>
    summarizeStepWindows([row(1, 'read', [hostileCandidate])]),
  );
  assertFreshGenericError('hostile proxy error', thrown, hostileError, [
    PROXY_SECRET,
  ]);
});
