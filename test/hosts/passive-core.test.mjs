import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatcher, createPathIndex, offerContext } from '../../src/core/passive.mjs';
import { createPolicy } from '../../src/core/passive-policy.mjs';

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

test('matches active non-focus explicit path waypoints and returns only safe key + numeric version', () => {
  const m = createMatcher({
    root: '/repo',
    cards: [
      card('core-file', ['src/core/passive.mjs'], { version: 4 }),
      card('docs-dir', ['docs/guide'], { version: 2 }),
      card('readme', ['README.md'], { version: 1 }),
      card('plain-word', ['auth']),
      card('no-ext-no-slash', ['docs']),
      card('focus-card', ['focus/file.md'], { category: 'focus' }),
      card('archived', ['src/a.js'], { status: 'archived' }),
      card('superseded', ['src/b.js'], { status: 'superseded' }),
    ],
  });

  const res = m.consume(evt({ paths: ['src/core/passive.mjs'] }));
  assert.deepEqual(res, { key: 'core-file', version: 4 });
  assert.deepEqual(Object.keys(res), ['key', 'version']);

  assert.deepEqual(
    m.consume(evt({ sid: 's2', paths: ['docs/guide/intro.md'] })),
    { key: 'docs-dir', version: 2 },
  );
  assert.deepEqual(m.consume(evt({ sid: 's3', paths: ['README.md'] })), { key: 'readme', version: 1 });
  assert.equal(m.consume(evt({ sid: 's4', paths: ['auth'] })), null);
  assert.equal(m.consume(evt({ sid: 's5', paths: ['docs/x.md'] })), null);
  assert.equal(m.consume(evt({ sid: 's6', paths: ['focus/file.md'] })), null);
  assert.equal(m.consume(evt({ sid: 's7', paths: ['src/a.js'] })), null);
  assert.equal(m.consume(evt({ sid: 's8', paths: ['src/b.js'] })), null);
});

test('longest segment-boundary prefix wins; prefix is not substring and ties are stable', () => {
  const m = createMatcher({
    root: '/repo',
    cards: [
      card('short', ['src/core']),
      card('long', ['src/core/passive.mjs']),
      card('beta', ['shared/path.js']),
      card('alpha', ['shared/path.js']),
    ],
  });

  assert.deepEqual(
    m.consume(evt({ paths: ['/repo/src/core/passive.mjs'] })),
    { key: 'long', version: 1 },
  );

  const reversed = createMatcher({
    root: '/repo',
    cards: [card('alpha', ['shared/path.js']), card('beta', ['shared/path.js'])],
  });
  assert.deepEqual(
    reversed.consume(evt({ paths: ['shared/path.js'] })),
    { key: 'alpha', version: 1 },
  );
  assert.deepEqual(
    m.consume(evt({ sid: 's2', paths: ['src/core/other.txt'] })),
    { key: 'short', version: 1 },
  );
  assert.deepEqual(
    m.consume(evt({ sid: 's3', paths: ['src/core/passive.mjs.bak'] })),
    { key: 'short', version: 1 },
  );
  assert.equal(m.consume(evt({ sid: 's5', paths: ['shared/path.js.bak'] })), null);

  const boundary = createMatcher({
    root: '/repo',
    cards: [card('partial', ['src/co']), card('stem', ['src/core/passive'])],
  });
  assert.equal(boundary.consume(evt({ paths: ['src/core/file.js'] })), null);
  assert.equal(boundary.consume(evt({ sid: 's2', paths: ['src/core/passive.mjs'] })), null);
  assert.equal(boundary.consume(evt({ sid: 's3', paths: ['src/core/passive.mjs.bak'] })), null);
  assert.deepEqual(
    boundary.consume(evt({ sid: 's4', paths: ['src/co/file.js'] })),
    { key: 'partial', version: 1 },
  );
  assert.deepEqual(
    boundary.consume(evt({ sid: 's5', paths: ['src/core/passive'] })),
    { key: 'stem', version: 1 },
  );
});

test('picks best match across all paths in one event, one result per event', () => {
  const m = createMatcher({
    root: '/repo',
    cards: [card('a-short', ['other']), card('b-long', ['src/core/a.js']), card('c-other', ['lib/b.js'])],
  });
  const res = m.consume(evt({ paths: ['src/core/other.js', 'src/core/a.js', 'lib/b.js'] }));
  assert.deepEqual(res, { key: 'b-long', version: 1 });
  assert.equal(m.consume(evt({ paths: ['src/core/a.js'] })), null); // same key@version deduped
});

test('rejects outside root, wrong drive, traversal, reserved dirs, and cwd outside root', () => {
  const m = createMatcher({
    root: '/repo',
    cards: [
      card('ok', ['src/ok.js']),
      card('reserved-lav', ['.lavatory/secret.md']),
      card('reserved-rest', ['.restaurant/MENU.md']),
    ],
  });

  assert.deepEqual(m.consume(evt({ cwd: '/repo/sub', paths: ['../sub/src/ok.js'] })), null);
  assert.deepEqual(m.consume(evt({ cwd: '/repo', paths: ['/repo/src/ok.js'] })), { key: 'ok', version: 1 });
  assert.equal(m.consume(evt({ cwd: '/repo', sid: 's2', paths: ['/other/src/ok.js'] })), null);
  assert.equal(m.consume(evt({ cwd: '/repo', sid: 's3', paths: ['src/../src/ok.js'] })), null);
  assert.equal(m.consume(evt({ cwd: '/repo', sid: 's4', paths: ['.lavatory/secret.md'] })), null);
  assert.equal(m.consume(evt({ cwd: '/repo', sid: 's5', paths: ['.restaurant/MENU.md'] })), null);
  assert.equal(m.consume(evt({ cwd: '/repo/.lavatory', sid: 's6', paths: ['src/ok.js'] })), null);
  assert.equal(m.consume(evt({ cwd: '/repo/.restaurant', sid: 's7', paths: ['src/ok.js'] })), null);
  assert.equal(m.consume(evt({ cwd: '/repo2', sid: 's8', paths: ['/repo/src/ok.js'] })), null);
  assert.equal(m.consume(evt({ cwd: 'repo', sid: 's9', paths: ['src/ok.js'] })), null);
  assert.equal(m.consume(evt({ cwd: '/repo/../outside', sid: 's10', paths: ['src/ok.js'] })), null);
});

test('handles Windows case-insensitive paths and backslashes', () => {
  const m = createMatcher({
    root: 'C:\\Repo',
    cards: [card('app', ['SRC\\Core\\App.mjs'], { version: 7 })],
  });

  assert.deepEqual(
    m.consume(evt({
      host: 'codex',
      cwd: 'c:/repo/sub',
      paths: ['C:\\REPO\\SRC\\CORE\\APP.MJS'],
    })),
    { key: 'app', version: 7 },
  );
  assert.deepEqual(
    m.consume(evt({
      host: 'codex',
      sid: 's2',
      cwd: 'c:/repo',
      paths: ['src\\core\\app.mjs'],
    })),
    { key: 'app', version: 7 },
  );
  assert.equal(
    m.consume(evt({ host: 'codex', sid: 's3', cwd: 'C:\\Repo', paths: ['D:\\Repo\\src\\core\\app.mjs'] })),
    null,
  );
  assert.equal(
    m.consume(evt({ host: 'codex', sid: 's4', cwd: 'C:\\Repo', paths: ['C:\\Other\\src\\core\\app.mjs'] })),
    null,
  );
  assert.equal(
    m.consume(evt({ host: 'codex', sid: 's5', cwd: 'C:\\Repo', paths: ['C:\\Repo\\.LAVATORY\\x.md'] })),
    null,
  );
  assert.equal(
    m.consume(evt({ host: 'codex', sid: 's6', cwd: 'C:\\Repo', paths: ['C:\\Repo\\.restaurant\\MENU.md'] })),
    null,
  );
  assert.equal(
    m.consume(evt({ host: 'codex', sid: 's7', cwd: 'D:\\Repo', paths: ['C:\\Repo\\src\\core\\app.mjs'] })),
    null,
  );
});

test('POSIX paths are case-sensitive and do not treat backslash as separator', () => {
  const m = createMatcher({
    root: '/Repo',
    cards: [card('app', ['src/App.js'])],
  });
  assert.deepEqual(
    m.consume(evt({ cwd: '/Repo', paths: ['/Repo/src/App.js'] })),
    { key: 'app', version: 1 },
  );
  assert.equal(m.consume(evt({ sid: 's2', cwd: '/Repo', paths: ['/Repo/src/app.js'] })), null);
  assert.equal(m.consume(evt({ sid: 's3', cwd: '/Repo', paths: ['src\\App.js'] })), null);
  assert.equal(m.consume(evt({ sid: 's4', cwd: '/Repo', paths: ['/repo/src/App.js'] })), null);
});

test('isolates sessions by host, sid, and agent and dedupes key@version', () => {
  const m = createMatcher({ root: '/repo', cards: [card('a', ['src/a.js'])] });
  assert.deepEqual(m.consume(evt({ paths: ['src/a.js'] })), { key: 'a', version: 1 });
  assert.equal(m.consume(evt({ paths: ['src/a.js'] })), null);
  assert.deepEqual(m.consume(evt({ host: 'codex', paths: ['src/a.js'] })), { key: 'a', version: 1 });
  assert.deepEqual(m.consume(evt({ sid: 'other', paths: ['src/a.js'] })), { key: 'a', version: 1 });
  assert.deepEqual(m.consume(evt({ agent: 'reviewer', paths: ['src/a.js'] })), { key: 'a', version: 1 });
  assert.equal(m.consume(evt({ sid: 'other', paths: ['src/a.js'] })), null);
});

test('caps at 2 emitted keys per session/agent and 1 per event', () => {
  const m = createMatcher({
    root: '/repo',
    cards: [card('a', ['src/a.js']), card('b', ['src/b.js']), card('c', ['src/c.js'])],
  });

  const first = m.consume(evt({ paths: ['src/a.js', 'src/b.js', 'src/c.js'] }));
  assert.deepEqual(first, { key: 'a', version: 1 });
  const second = m.consume(evt({ paths: ['src/b.js', 'src/c.js'] }));
  assert.deepEqual(second, { key: 'b', version: 1 });
  assert.equal(m.consume(evt({ paths: ['src/c.js'] })), null);
  assert.equal(m.consume(evt({ paths: ['src/a.js'] })), null);

  assert.deepEqual(
    m.consume(evt({ agent: 'worker', paths: ['src/c.js'] })),
    { key: 'c', version: 1 },
  );
});

test('skips invalid cards, unsafe keys, non-numeric versions, and malformed inputs', () => {
  const m = createMatcher({
    root: '/repo',
    cards: [
      null,
      { key: '../evil', status: 'active', category: 'note', version: 1, waypoints: ['src/evil.js'] },
      { key: 'bad key', status: 'active', category: 'note', version: 1, waypoints: ['src/bad.js'] },
      { key: 'UPPER', status: 'active', category: 'note', version: 1, waypoints: ['src/upper.js'] },
      { key: 'strver', status: 'active', category: 'note', version: '1', waypoints: ['src/str.js'] },
      { key: 'zerover', status: 'active', category: 'note', version: 0, waypoints: ['src/zero.js'] },
      { key: 'negver', status: 'active', category: 'note', version: -1, waypoints: ['src/neg.js'] },
      { key: 'nanver', status: 'active', category: 'note', version: NaN, waypoints: ['src/nan.js'] },
      { key: 'badwps', status: 'active', category: 'note', version: 1, waypoints: 'src/x.js' },
      { key: 'good', status: 'active', category: 'note', version: 3, waypoints: [null, '', 42, '../x.js', '.lavatory/x.md', 'src/good.js'] },
    ],
  });

  assert.equal(m.consume(evt({ paths: ['src/evil.js'] })), null);
  assert.equal(m.consume(evt({ sid: 's2', paths: ['src/bad.js'] })), null);
  assert.equal(m.consume(evt({ sid: 's3', paths: ['src/str.js'] })), null);
  assert.equal(m.consume(evt({ sid: 's4', paths: ['src/neg.js'] })), null);
  assert.deepEqual(m.consume(evt({ sid: 's5', paths: ['src/good.js'] })), { key: 'good', version: 3 });

  for (const bad of [
    null,
    undefined,
    42,
    [],
    {},
    evt({ host: 'unknown', paths: ['src/good.js'] }),
    evt({ host: '', paths: ['src/good.js'] }),
    evt({ sid: '   ', paths: ['src/good.js'] }),
    evt({ sid: 'new', agent: '', paths: ['src/good.js'] }),
    evt({ sid: 'new', cwd: '', paths: ['src/good.js'] }),
    evt({ sid: 'new', paths: 'src/good.js' }),
    evt({ sid: 'new', paths: [null, 7, '', '../x.js'] }),
  ]) {
    assert.equal(m.consume(bad), null);
  }

  const broken = createMatcher({ root: '/repo', cards: null });
  assert.equal(broken.consume(evt({ paths: ['src/good.js'] })), null);
  const noRoot = createMatcher();
  assert.equal(noRoot.consume(evt({ paths: ['src/good.js'] })), null);
});

test('agent defaults to main when omitted and session state stays bounded', () => {
  const m = createMatcher({ root: '/repo', cards: [card('a', ['src/a.js'])] });
  assert.deepEqual(
    m.consume(evt({ agent: undefined, paths: ['src/a.js'] })),
    { key: 'a', version: 1 },
  );
  assert.equal(m.consume(evt({ agent: 'main', paths: ['src/a.js'] })), null);

  const many = createMatcher({ root: '/repo', cards: [card('a', ['src/a.js'])] });
  for (let i = 0; i < 600; i++) {
    assert.deepEqual(many.consume(evt({ sid: `sid-${i}`, paths: ['src/a.js'] })), { key: 'a', version: 1 });
  }
  assert.deepEqual(many.consume(evt({ sid: 'sid-0', paths: ['src/a.js'] })), { key: 'a', version: 1 });
});

test('createPathIndex is stateless and returns only match', () => {
  const index = createPathIndex({
    root: '/repo',
    cards: [card('a', ['src/a.js'], { version: 2 })],
  });
  assert.deepEqual(Object.keys(index), ['match']);
  const first = index.match(evt({ paths: ['src/a.js'] }));
  const second = index.match(evt({ paths: ['src/a.js'] }));
  assert.deepEqual(first, [{ key: 'a', version: 2, depth: 2, fallback: false }]);
  assert.deepEqual(second, first);
});

test('offerContext shares real policy state across path-index snapshots and epochs', () => {
  const policy = createPolicy();
  const snap1 = createPathIndex({
    root: '/repo',
    cards: [card('a', ['src/a.js'], { version: 1 })],
  });
  const snap2 = createPathIndex({
    root: '/repo',
    cards: [
      card('a', ['src/a-moved.js'], { version: 1 }),
      card('b', ['src/b.js'], { version: 3 }),
      card('c', ['src/c.js'], { version: 1 }),
    ],
  });

  // First hit in snapshot 1 (epoch 1).
  assert.deepEqual(
    offerContext(snap1, policy, evt({ host: 'dsh', sid: 's1', paths: ['src/a.js'] }), { epoch: 1 }),
    { key: 'a', version: 1 },
  );
  // Same epoch duplicate is suppressed without incrementing cross-epoch duplicate count.
  assert.equal(
    offerContext(snap1, policy, evt({ host: 'dsh', sid: 's1', paths: ['src/a.js'] }), { epoch: 1 }),
    null,
  );
  assert.equal(policy.stats().duplicates, 0);

  // Cross-snapshot duplicate in snapshot 2 (epoch 2) is suppressed and counted.
  assert.equal(
    offerContext(snap2, policy, evt({ host: 'dsh', sid: 's1', paths: ['src/a-moved.js'] }), { epoch: 2 }),
    null,
  );
  assert.equal(policy.stats().duplicates, 1);

  // Second distinct card in snapshot 2 succeeds, third is blocked by budget cap.
  assert.deepEqual(
    offerContext(snap2, policy, evt({ host: 'dsh', sid: 's1', paths: ['src/b.js'] }), { epoch: 2 }),
    { key: 'b', version: 3 },
  );
  assert.equal(
    offerContext(snap2, policy, evt({ host: 'dsh', sid: 's1', paths: ['src/c.js'] }), { epoch: 2 }),
    null,
  );
  assert.equal(policy.stats().capped, 1);

  // Separate session keeps its own budget.
  assert.deepEqual(
    offerContext(snap2, policy, evt({ host: 'dsh', sid: 's2', paths: ['src/a-moved.js'] }), { epoch: 2 }),
    { key: 'a', version: 1 },
  );
});

test('offerContext projects strictly to {key, version} or null and propagates exceptions', () => {
  const index = createPathIndex({
    root: '/repo',
    cards: [card('a', ['src/a.js'], { version: 5 })],
  });
  const noisyPolicy = {
    decide(event, candidates, options) {
      assert.equal(options.epoch, 9);
      assert.equal(candidates.length, 1);
      return {
        hit: { key: 'a', version: 5, extra: 'drop-me', depth: 2 },
        reason: 'selected',
        debug: true,
      };
    },
  };
  const projected = offerContext(index, noisyPolicy, evt({ paths: ['src/a.js'] }), { epoch: 9 });
  assert.deepEqual(projected, { key: 'a', version: 5 });
  assert.deepEqual(Object.keys(projected), ['key', 'version']);

  for (const badDecision of [
    null,
    { hit: null, reason: 'empty' },
    { hit: { key: '', version: 1 } },
    { hit: { key: '   ', version: 1 } },
    { hit: { key: 123, version: 1 } },
    { hit: { key: 'a', version: '1' } },
    { hit: { key: 'a', version: 1.5 } },
  ]) {
    const res = offerContext(index, { decide: () => badDecision }, evt({ paths: ['src/a.js'] }));
    assert.equal(res, null);
  }

  const boomMatch = new Error('match boom');
  assert.throws(
    () => offerContext({ match: () => { throw boomMatch; } }, noisyPolicy, evt()),
    (err) => err === boomMatch,
  );
  const boomDecide = new Error('decide boom');
  assert.throws(
    () => offerContext(index, { decide: () => { throw boomDecide; } }, evt({ paths: ['src/a.js'] })),
    (err) => err === boomDecide,
  );
});
