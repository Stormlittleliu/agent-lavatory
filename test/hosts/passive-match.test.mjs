import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatcher } from '../../src/core/passive.mjs';

const card = (key, waypoints, extra = {}) => ({
  key,
  category: 'concept',
  status: 'active',
  version: 1,
  waypoints,
  ...extra,
});

const evt = (overrides = {}) => ({
  host: 'claude',
  sid: 's1',
  agent: 'main',
  cwd: '/repo',
  paths: [],
  ...overrides,
});

test('match returns all deduped candidates in legacy order with depth and fallback', () => {
  const m = createMatcher({
    root: '/repo',
    cards: [
      card('root', ['src/']),
      card('mid', ['src/core/']),
      card('deep', ['src/core/passive.mjs']),
      card('multi', ['src/', 'src/core/', 'src/core/passive.mjs']),
    ],
  });

  const result = m.match(evt({ paths: ['src/core/passive.mjs'] }));
  assert.deepEqual(result, [
    { key: 'deep', version: 1, depth: 3, fallback: false },
    { key: 'multi', version: 1, depth: 3, fallback: false },
    { key: 'mid', version: 1, depth: 2, fallback: true },
    { key: 'root', version: 1, depth: 1, fallback: true },
  ]);
  for (const item of result) {
    assert.deepEqual(Object.keys(item), ['key', 'version', 'depth', 'fallback']);
  }
});

test('repeated pure match calls do not mutate consume state or session budget', () => {
  const m = createMatcher({
    root: '/repo',
    cards: [card('a', ['src/a.js']), card('b', ['src/b.js'])],
  });
  const event = evt({ paths: ['src/a.js'] });
  const first = m.match(event);
  for (let i = 0; i < 4; i += 1) {
    assert.deepEqual(m.match(event), first);
  }
  assert.deepEqual(m.consume(event), { key: 'a', version: 1 });
  assert.equal(m.consume(event), null);
  assert.deepEqual(m.match(event), first);
});

test('same-depth and overlapping cards are not misclassified as fallback', () => {
  const m = createMatcher({
    root: '/repo',
    cards: [
      card('alpha', ['src/shared.js']),
      card('beta', ['src/shared.js']),
      card('short', ['src/']),
    ],
  });
  assert.deepEqual(m.match(evt({ paths: ['src/shared.js'] })), [
    { key: 'alpha', version: 1, depth: 2, fallback: false },
    { key: 'beta', version: 1, depth: 2, fallback: false },
    { key: 'short', version: 1, depth: 1, fallback: true },
  ]);
});

test('fallback requires a deeper card on every valid matched path', () => {
  const m = createMatcher({
    root: '/repo',
    cards: [
      card('base', ['src/', 'lib/']),
      card('src-deep', ['src/a.js']),
      card('lib-deep', ['lib/b.js']),
      card('elsewhere', ['vendor/c.js']),
    ],
  });
  const twoPaths = evt({ paths: ['src/a.js', 'lib/b.js'] });
  assert.deepEqual(m.match(twoPaths), [
    { key: 'lib-deep', version: 1, depth: 2, fallback: false },
    { key: 'src-deep', version: 1, depth: 2, fallback: false },
    { key: 'base', version: 1, depth: 1, fallback: true },
  ]);

  const oneDeep = createMatcher({
    root: '/repo',
    cards: [card('base', ['src/', 'lib/']), card('src-deep', ['src/a.js'])],
  });
  assert.deepEqual(oneDeep.match(twoPaths), [
    { key: 'src-deep', version: 1, depth: 2, fallback: false },
    { key: 'base', version: 1, depth: 1, fallback: false },
  ]);

  const independent = createMatcher({
    root: '/repo',
    cards: [card('base', ['src/']), card('src-deep', ['src/a.js']), card('elsewhere', ['lib/b.js'])],
  });
  assert.deepEqual(independent.match(twoPaths), [
    { key: 'elsewhere', version: 1, depth: 2, fallback: false },
    { key: 'src-deep', version: 1, depth: 2, fallback: false },
    { key: 'base', version: 1, depth: 1, fallback: true },
  ]);
});

test('invalid paths and malformed events return an empty candidate list', () => {
  const m = createMatcher({ root: '/repo', cards: [card('a', ['src/a.js'])] });
  assert.deepEqual(m.match(evt({ paths: [] })), []);
  assert.deepEqual(m.match(evt({ paths: ['../src/a.js'] })), []);
  assert.deepEqual(m.match(evt({ paths: ['.lavatory/secret.md'] })), []);
  assert.deepEqual(m.match(evt({ cwd: '/other', paths: ['/repo/src/a.js'] })), []);
  assert.deepEqual(m.match(evt({ host: 'unknown', paths: ['src/a.js'] })), []);
  assert.deepEqual(m.match(evt({ sid: ' ', paths: ['src/a.js'] })), []);
  assert.deepEqual(m.match(null), []);
});

test('match and consume emit only safe hit fields without event or card privacy leakage', () => {
  const m = createMatcher({
    root: '/repo',
    cards: [
      card('safe-card', ['src/safe.js'], {
        title: 'CARD_TITLE_SENTINEL',
        summary: 'CARD_SUMMARY_SENTINEL',
        body: 'CARD_BODY_SENTINEL',
      }),
    ],
  });
  const event = evt({
    sid: 'SID_SENTINEL',
    agent: 'AGENT_SENTINEL',
    cwd: '/repo/CWD_SENTINEL',
    paths: ['/repo/src/safe.js'],
    secret: 'EVENT_SECRET_SENTINEL',
  });

  const matched = m.match(event);
  assert.deepEqual(matched, [{ key: 'safe-card', version: 1, depth: 2, fallback: false }]);
  for (const item of matched) {
    assert.deepEqual(Object.keys(item), ['key', 'version', 'depth', 'fallback']);
  }
  const hit = m.consume(event);
  assert.deepEqual(hit, { key: 'safe-card', version: 1 });
  assert.deepEqual(Object.keys(hit), ['key', 'version']);
  const serialized = JSON.stringify({ matched, hit });
  for (const sentinel of [
    'SID_SENTINEL',
    'AGENT_SENTINEL',
    'CWD_SENTINEL',
    'EVENT_SECRET_SENTINEL',
    'CARD_TITLE_SENTINEL',
    'CARD_SUMMARY_SENTINEL',
    'CARD_BODY_SENTINEL',
  ]) {
    assert.equal(serialized.includes(sentinel), false, `output leaked ${sentinel}`);
  }
});
