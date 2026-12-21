import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { importLegacy } from '../src/capture/local-import.mjs';
import { initLocalProject } from '../src/core/local-project.mjs';
import { patchDocument } from '../src/core/patch.mjs';
import { openStore } from '../src/core/store.mjs';

const PROJECT = 'store-metadata-test';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const NEGATIVE_MSG =
  'Negative judgments require at least one file or commit anchor and a non-empty recheck procedure; record an observation instead.';

function makeTempDir(prefix = 'lavatory-store-meta-') {
  return fs.mkdtempSync(path.join(tmpdir(), prefix));
}

function cleanupDir(dir, close) {
  try {
    if (close) close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function createPre07Database(dataDir, { withKindScopes = true } = {}) {
  const db = new DatabaseSync(path.join(dataDir, 'docs.sqlite'));
  try {
    const extraCols = withKindScopes
      ? `, kind TEXT NOT NULL DEFAULT 'note', scopes TEXT NOT NULL DEFAULT '[]'`
      : '';
    db.exec(`
      CREATE TABLE docs (
        project TEXT NOT NULL,
        [key] TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version >= 1),
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        source TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'superseded', 'archived')),
        updated_at TEXT NOT NULL
        ${extraCols}
      );
      CREATE INDEX idx_docs_project_status_key
        ON docs (project, status, [key]);
      CREATE UNIQUE INDEX idx_docs_one_active
        ON docs (project, [key]) WHERE status = 'active';
    `);
    if (withKindScopes) {
      db.prepare(`
        INSERT INTO docs (project, [key], version, id, title, body, source, status, updated_at, kind, scopes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        PROJECT,
        'legacy-v06',
        1,
        '11111111-1111-4111-8111-111111111111',
        'Legacy 0.6',
        'Legacy body',
        'legacy-src',
        'active',
        '2026-12-15T10:00:00.000Z',
        'decision',
        '["arch"]',
      );
    } else {
      db.prepare(`
        INSERT INTO docs (project, [key], version, id, title, body, source, status, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        PROJECT,
        'legacy-v01',
        1,
        '22222222-2222-4222-8222-222222222222',
        'Legacy 0.1',
        'Legacy 0.1 body',
        'legacy-src',
        'active',
        '2026-12-14T10:00:00.000Z',
      );
    }
  } finally {
    db.close();
  }
}

test('schema migration upgrades v0.1 and v0.6 databases and enforces polarity CHECK', (t) => {
  for (const [label, withKindScopes, key] of [
    ['v0.1', false, 'legacy-v01'],
    ['v0.6', true, 'legacy-v06'],
  ]) {
    const dir = makeTempDir(`lav-meta-${label}-`);
    createPre07Database(dir, { withKindScopes });
    const store = openStore({ project: PROJECT, dataDir: dir });
    t.after(() => cleanupDir(dir, () => store.close()));

    const read = store.doc_read({ key });
    assert.equal(read.ok, true);
    assert.deepEqual(read.doc.anchors, []);
    assert.equal(read.doc.polarity, null);
    assert.equal(read.doc.recheck, null);

    const listed = store.doc_list({ limit: 10 });
    assert.equal(listed.ok, true);
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].polarity, null);
    assert.deepEqual(listed.items[0].anchors, []);
  }

  const checkDir = makeTempDir('lav-meta-check-');
  const store = openStore({ project: PROJECT, dataDir: checkDir });
  store.close();
  const db = new DatabaseSync(path.join(checkDir, 'docs.sqlite'));
  t.after(() => cleanupDir(checkDir, () => db.close()));

  const cols = new Set(db.prepare('PRAGMA table_info(docs)').all().map((r) => r.name));
  assert.equal(cols.has('anchors'), true);
  assert.equal(cols.has('polarity'), true);
  assert.equal(cols.has('recheck'), true);

  assert.throws(() => {
    db.prepare(`
      INSERT INTO docs (project, [key], version, id, title, body, source, status, updated_at, polarity)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(PROJECT, 'bad', 1, 'id-1', 'T', 'B', 'S', 'active', '2026-12-18T00:00:00.000Z', 'neutral');
  });
});

test('toDoc and toListItem expose exact fields and creation defaults', (t) => {
  const dir = makeTempDir();
  const store = openStore({ project: PROJECT, dataDir: dir });
  t.after(() => cleanupDir(dir, () => store.close()));

  const created = store.doc_save({
    key: 'defaults-doc',
    title: 'Defaults',
    body: 'Body text',
    source: 'test',
    expected_version: 0,
  });
  assert.equal(created.ok, true);
  assert.deepEqual(Object.keys(created.doc).sort(), [
    'anchors',
    'body',
    'id',
    'key',
    'kind',
    'polarity',
    'recheck',
    'scopes',
    'source',
    'status',
    'title',
    'updated_at',
    'version',
  ]);
  assert.deepEqual(created.doc.anchors, []);
  assert.equal(created.doc.polarity, null);
  assert.equal(created.doc.recheck, null);

  const listed = store.doc_list({});
  assert.equal(listed.ok, true);
  assert.deepEqual(Object.keys(listed.items[0]).sort(), [
    'anchors',
    'headings',
    'id',
    'key',
    'kind',
    'polarity',
    'scopes',
    'source',
    'status',
    'summary',
    'title',
    'updated_at',
    'version',
  ]);

  const saved = store.doc_save({
    key: 'anchored-doc',
    title: 'Anchored',
    body: 'Body',
    source: 'test',
    expected_version: 0,
    polarity: 'positive',
    recheck: '  re-run unit tests  ',
    anchors: [
      { type: 'file', path: 'src/foo..bar.mjs', sha256: HASH_A },
      { type: 'commit', sha: '0123456' },
      { type: 'commit', sha: '0123456789abcdef0123456789abcdef01234567' },
      { type: 'fact', text: '  node v24 required  ' },
    ],
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.doc.polarity, 'positive');
  assert.equal(saved.doc.recheck, 're-run unit tests');
  assert.deepEqual(saved.doc.anchors, [
    { type: 'file', path: 'src/foo..bar.mjs', sha256: HASH_A },
    { type: 'commit', sha: '0123456' },
    { type: 'commit', sha: '0123456789abcdef0123456789abcdef01234567' },
    { type: 'fact', text: 'node v24 required' },
  ]);
  assert.deepEqual(store.snapshot().map((d) => d.key), ['anchored-doc', 'defaults-doc']);
  assert.equal(store.snapshot()[0].recheck, 're-run unit tests');

  const archived = store.doc_archive({ key: 'anchored-doc', expected_version: 1 });
  assert.equal(archived.ok, true);
  assert.equal(archived.doc.polarity, 'positive');
  assert.equal(archived.doc.recheck, 're-run unit tests');
  assert.equal(archived.doc.anchors.length, 4);
});

test('validates anchors, polarity, and recheck strictly', (t) => {
  const dir = makeTempDir();
  const store = openStore({ project: PROJECT, dataDir: dir });
  t.after(() => cleanupDir(dir, () => store.close()));

  const tooManyAnchors = Array.from({ length: 17 }, (_, i) => ({
    type: 'fact',
    text: `fact ${i}`,
  }));

  const invalidCases = [
    { anchors: null },
    { anchors: 'not-array' },
    { anchors: tooManyAnchors },
    { anchors: [null] },
    { anchors: [{ type: 'unknown' }] },
    { anchors: [{ type: 'file', path: '', sha256: HASH_A }] },
    { anchors: [{ type: 'file', path: '   ', sha256: HASH_A }] },
    { anchors: [{ type: 'file', path: '/abs/file.mjs', sha256: HASH_A }] },
    { anchors: [{ type: 'file', path: '..', sha256: HASH_A }] },
    { anchors: [{ type: 'file', path: '../escape.mjs', sha256: HASH_A }] },
    { anchors: [{ type: 'file', path: 'a/../b.mjs', sha256: HASH_A }] },
    { anchors: [{ type: 'file', path: 'a/..', sha256: HASH_A }] },
    { anchors: [{ type: 'file', path: 'a\\b.mjs', sha256: HASH_A }] },
    { anchors: [{ type: 'file', path: 'a\u0000b.mjs', sha256: HASH_A }] },
    { anchors: [{ type: 'file', path: 'a\ud800b.mjs', sha256: HASH_A }] },
    { anchors: [{ type: 'file', path: 'a.mjs' }] },
    { anchors: [{ type: 'file', path: 'a.mjs', sha256: 'a'.repeat(63) }] },
    { anchors: [{ type: 'file', path: 'a.mjs', sha256: 'A'.repeat(64) }] },
    { anchors: [{ type: 'file', path: 'a.mjs', sha256: 'g'.repeat(64) }] },
    { anchors: [{ type: 'commit', sha: '123456' }] },
    { anchors: [{ type: 'commit', sha: 'a'.repeat(41) }] },
    { anchors: [{ type: 'commit', sha: 'ABCDEF1' }] },
    { anchors: [{ type: 'commit', sha: '123456z' }] },
    { anchors: [{ type: 'fact', text: '' }] },
    { anchors: [{ type: 'fact', text: '   ' }] },
    { anchors: [{ type: 'fact', text: 'x'.repeat(201) }] },
    { anchors: [{ type: 'fact', text: 'bad\u0000fact' }] },
    { anchors: [{ type: 'fact', text: 'bad\udc00fact' }] },
    { polarity: 'neutral' },
    { polarity: '' },
    { polarity: 123 },
    { recheck: '' },
    { recheck: '   ' },
    { recheck: 'x'.repeat(501) },
    { recheck: 'bad\u0000recheck' },
    { recheck: 'bad\ud800recheck' },
    { recheck: 42 },
  ];

  for (const [index, bad] of invalidCases.entries()) {
    const result = store.doc_save({
      key: `bad-${index}`,
      title: 'Invalid',
      body: 'Body',
      source: 'test',
      expected_version: 0,
      ...bad,
    });
    assert.deepEqual(result, { ok: false, code: 'INVALID_INPUT' }, `case ${index}: ${JSON.stringify(bad)}`);
    assert.deepEqual(store.doc_read({ key: `bad-${index}` }), { ok: false, code: 'NOT_FOUND' });
  }

  const maxAnchors = Array.from({ length: 16 }, (_, i) => ({
    type: 'fact',
    text: `fact ${i}`,
  }));
  const validBoundary = store.doc_save({
    key: 'boundary-valid',
    title: 'Boundary',
    body: 'Body',
    source: 'test',
    expected_version: 0,
    anchors: maxAnchors,
    recheck: 'r'.repeat(500),
    polarity: 'observation',
  });
  assert.equal(validBoundary.ok, true);
  assert.equal(validBoundary.doc.anchors.length, 16);
  assert.equal(validBoundary.doc.recheck.length, 500);
});

test('enforces NEGATIVE_UNANCHORED on create and update', (t) => {
  const dir = makeTempDir();
  const store = openStore({ project: PROJECT, dataDir: dir });
  t.after(() => cleanupDir(dir, () => store.close()));

  const rejectCases = [
    { key: 'neg-empty', polarity: 'negative' },
    {
      key: 'neg-fact-only',
      polarity: 'negative',
      anchors: [{ type: 'fact', text: 'some fact' }],
      recheck: 'recheck step',
    },
    {
      key: 'neg-no-recheck',
      polarity: 'negative',
      anchors: [{ type: 'file', path: 'a.mjs', sha256: HASH_A }],
    },
    {
      key: 'neg-null-recheck',
      polarity: 'negative',
      anchors: [{ type: 'commit', sha: '1234567' }],
      recheck: null,
    },
  ];

  for (const args of rejectCases) {
    const res = store.doc_save({
      title: 'Neg',
      body: 'Do not do X',
      source: 'test',
      expected_version: 0,
      ...args,
    });
    assert.deepEqual(res, {
      ok: false,
      code: 'NEGATIVE_UNANCHORED',
      message: NEGATIVE_MSG,
    });
    assert.deepEqual(store.doc_read({ key: args.key }), { ok: false, code: 'NOT_FOUND' });
  }

  const obs = store.doc_save({
    key: 'obs-ok',
    title: 'Observation',
    body: 'Observed failure under condition X',
    source: 'test',
    expected_version: 0,
    polarity: 'observation',
  });
  assert.equal(obs.ok, true);

  const negCommit = store.doc_save({
    key: 'neg-commit-ok',
    title: 'Negative Commit',
    body: 'Broken approach',
    source: 'test',
    expected_version: 0,
    polarity: 'negative',
    anchors: [{ type: 'commit', sha: 'abcdef1' }],
    recheck: 'Re-run after refactor',
  });
  assert.equal(negCommit.ok, true);

  // Clearing anchors or recheck on an active negative doc must fail
  assert.deepEqual(
    store.doc_save({
      key: 'neg-commit-ok',
      title: 'Negative Commit',
      body: 'Broken approach',
      source: 'test',
      expected_version: 1,
      anchors: [],
    }),
    { ok: false, code: 'NEGATIVE_UNANCHORED', message: NEGATIVE_MSG },
  );
  assert.deepEqual(
    store.doc_save({
      key: 'neg-commit-ok',
      title: 'Negative Commit',
      body: 'Broken approach',
      source: 'test',
      expected_version: 1,
      recheck: null,
    }),
    { ok: false, code: 'NEGATIVE_UNANCHORED', message: NEGATIVE_MSG },
  );
  assert.equal(store.doc_read({ key: 'neg-commit-ok' }).doc.version, 1);

  // Updating polarity away from negative allows clearing anchors and recheck
  const downgraded = store.doc_save({
    key: 'neg-commit-ok',
    title: 'Negative Commit',
    body: 'Now just an observation',
    source: 'test',
    expected_version: 1,
    polarity: 'observation',
    anchors: [],
    recheck: null,
  });
  assert.equal(downgraded.ok, true);
  assert.equal(downgraded.doc.version, 2);
  assert.deepEqual(downgraded.doc.anchors, []);
  assert.equal(downgraded.doc.polarity, 'observation');
  assert.equal(downgraded.doc.recheck, null);

  // Upgrading to negative inherits existing file anchor and recheck
  const preAnchored = store.doc_save({
    key: 'upgrade-neg',
    title: 'Pre-anchored',
    body: 'Initial note',
    source: 'test',
    expected_version: 0,
    anchors: [{ type: 'file', path: 'store.mjs', sha256: HASH_A }],
    recheck: 'Check store.mjs',
  });
  assert.equal(preAnchored.ok, true);
  const upgraded = store.doc_save({
    key: 'upgrade-neg',
    title: 'Pre-anchored',
    body: 'Confirmed negative',
    source: 'test',
    expected_version: 1,
    polarity: 'negative',
  });
  assert.equal(upgraded.ok, true);
  assert.equal(upgraded.doc.version, 2);
  assert.equal(upgraded.doc.polarity, 'negative');
  assert.equal(upgraded.doc.recheck, 'Check store.mjs');
  assert.deepEqual(upgraded.doc.anchors, [{ type: 'file', path: 'store.mjs', sha256: HASH_A }]);
});

test('inherits, clears, patches, and performs identical-save no-op with metadata', (t) => {
  const dir = makeTempDir();
  const store = openStore({ project: PROJECT, dataDir: dir });
  t.after(() => cleanupDir(dir, () => store.close()));

  const v1 = store.doc_save({
    key: 'meta-lifecycle',
    title: 'Lifecycle',
    body: 'Line one\nLine two',
    source: 's1',
    expected_version: 0,
    kind: 'decision',
    scopes: ['core'],
    anchors: [{ type: 'file', path: 'store.mjs', sha256: HASH_A }],
    polarity: 'positive',
    recheck: 'Check store.mjs hash',
  });
  assert.equal(v1.ok, true);
  assert.equal(v1.doc.version, 1);

  // Identical save (including omitted metadata inheriting active values, different source) -> no-op
  const noop1 = store.doc_save({
    key: 'meta-lifecycle',
    title: 'Lifecycle',
    body: 'Line one\nLine two',
    source: 's2',
    expected_version: 1,
  });
  assert.equal(noop1.ok, true);
  assert.equal(noop1.doc.version, 1);
  assert.equal(noop1.doc.updated_at, v1.doc.updated_at);

  // Identical save with explicit matching metadata -> no-op
  const noop2 = store.doc_save({
    key: 'meta-lifecycle',
    title: 'Lifecycle',
    body: 'Line one\nLine two',
    source: 's3',
    expected_version: 1,
    anchors: [{ type: 'file', path: 'store.mjs', sha256: HASH_A }],
    polarity: 'positive',
    recheck: '  Check store.mjs hash  ',
  });
  assert.equal(noop2.ok, true);
  assert.equal(noop2.doc.version, 1);

  // patchDocument preserves anchors, polarity, recheck
  const patched = patchDocument(store, {
    key: 'meta-lifecycle',
    expected_version: 1,
    old_text: 'Line two',
    new_text: 'Line two updated',
    source: 'patch',
  });
  assert.equal(patched.ok, true);
  assert.equal(patched.doc.version, 2);
  assert.deepEqual(patched.doc.anchors, [{ type: 'file', path: 'store.mjs', sha256: HASH_A }]);
  assert.equal(patched.doc.polarity, 'positive');
  assert.equal(patched.doc.recheck, 'Check store.mjs hash');

  // Changing only anchor creates v3 while preserving polarity and recheck
  const v3 = store.doc_save({
    key: 'meta-lifecycle',
    title: 'Lifecycle',
    body: 'Line one\nLine two updated',
    source: 's4',
    expected_version: 2,
    anchors: [{ type: 'file', path: 'store.mjs', sha256: HASH_B }],
  });
  assert.equal(v3.ok, true);
  assert.equal(v3.doc.version, 3);
  assert.equal(v3.doc.polarity, 'positive');
  assert.equal(v3.doc.recheck, 'Check store.mjs hash');

  // Changing only polarity or recheck creates v4, v5
  const v4 = store.doc_save({
    key: 'meta-lifecycle',
    title: 'Lifecycle',
    body: 'Line one\nLine two updated',
    source: 's5',
    expected_version: 3,
    polarity: null,
  });
  assert.equal(v4.ok, true);
  assert.equal(v4.doc.version, 4);
  assert.equal(v4.doc.polarity, null);
  assert.equal(v4.doc.recheck, 'Check store.mjs hash');

  const v5 = store.doc_save({
    key: 'meta-lifecycle',
    title: 'Lifecycle',
    body: 'Line one\nLine two updated',
    source: 's6',
    expected_version: 4,
    recheck: null,
    anchors: [],
  });
  assert.equal(v5.ok, true);
  assert.equal(v5.doc.version, 5);
  assert.equal(v5.doc.polarity, null);
  assert.equal(v5.doc.recheck, null);
  assert.deepEqual(v5.doc.anchors, []);

  // Historical version retains old metadata
  const histV1 = store.doc_read({ key: 'meta-lifecycle', version: 1 });
  assert.equal(histV1.ok, true);
  assert.equal(histV1.doc.polarity, 'positive');
  assert.deepEqual(histV1.doc.anchors, [{ type: 'file', path: 'store.mjs', sha256: HASH_A }]);
});

test('local-import handles pre-0.7 source/target DBs and preserves/compares 0.7 metadata', (t) => {
  const tmp = makeTempDir('lav-meta-import-');
  t.after(() => cleanupDir(tmp));

  // 1. Pre-0.7 (0.6) source DB without anchors/polarity/recheck
  const pre07Source = path.join(tmp, 'source-pre07');
  fs.mkdirSync(pre07Source, { recursive: true });
  createPre07Database(pre07Source, { withKindScopes: true });

  const targetRoot1 = path.join(tmp, 'target-1');
  fs.mkdirSync(targetRoot1, { recursive: true });
  const local1 = initLocalProject(targetRoot1);

  const resPre07 = importLegacy({
    local: local1,
    sourceProject: PROJECT,
    apply: true,
    env: { LAVATORY_HOME: pre07Source },
  });
  assert.equal(resPre07.ok, true);
  assert.equal(resPre07.addedDocs, 1);

  const importedStore1 = openStore({ project: local1.project, dataDir: local1.dataDir });
  try {
    const read1 = importedStore1.doc_read({ key: 'legacy-v06' });
    assert.equal(read1.ok, true);
    assert.equal(read1.doc.kind, 'decision');
    assert.deepEqual(read1.doc.scopes, ['arch']);
    assert.deepEqual(read1.doc.anchors, []);
    assert.equal(read1.doc.polarity, null);
    assert.equal(read1.doc.recheck, null);
  } finally {
    importedStore1.close();
  }

  // Verify source DB was not modified
  const srcDb = new DatabaseSync(path.join(pre07Source, 'docs.sqlite'), { readOnly: true });
  try {
    const srcCols = srcDb.prepare('PRAGMA table_info(docs)').all().map((r) => r.name);
    assert.equal(srcCols.includes('anchors'), false);
    assert.equal(srcCols.includes('polarity'), false);
    assert.equal(srcCols.includes('recheck'), false);
  } finally {
    srcDb.close();
  }

  // 2. 0.7 source DB preserves anchors, polarity, recheck and detects metadata conflicts
  const v07Source = path.join(tmp, 'source-v07');
  fs.mkdirSync(v07Source, { recursive: true });
  const srcStore = openStore({ project: PROJECT, dataDir: v07Source });
  try {
    assert.equal(
      srcStore.doc_save({
        key: 'neg-doc',
        title: 'Neg Doc',
        body: 'Do not use X',
        source: 'src',
        expected_version: 0,
        polarity: 'negative',
        anchors: [{ type: 'file', path: 'store.mjs', sha256: HASH_A }],
        recheck: 'Check store.mjs',
      }).ok,
      true,
    );
  } finally {
    srcStore.close();
  }

  const targetRoot2 = path.join(tmp, 'target-2');
  fs.mkdirSync(targetRoot2, { recursive: true });
  const local2 = initLocalProject(targetRoot2);

  const resV07 = importLegacy({
    local: local2,
    sourceProject: PROJECT,
    apply: true,
    env: { LAVATORY_HOME: v07Source },
  });
  assert.equal(resV07.ok, true);
  assert.equal(resV07.addedDocs, 1);

  const targetStore2 = openStore({ project: local2.project, dataDir: local2.dataDir });
  try {
    const read2 = targetStore2.doc_read({ key: 'neg-doc' });
    assert.equal(read2.ok, true);
    assert.equal(read2.doc.polarity, 'negative');
    assert.equal(read2.doc.recheck, 'Check store.mjs');
    assert.deepEqual(read2.doc.anchors, [{ type: 'file', path: 'store.mjs', sha256: HASH_A }]);
  } finally {
    targetStore2.close();
  }

  // Re-run is idempotent
  const rerunV07 = importLegacy({
    local: local2,
    sourceProject: PROJECT,
    apply: true,
    env: { LAVATORY_HOME: v07Source },
  });
  assert.equal(rerunV07.addedDocs, 0);

  // Conflict when metadata differs on same key/version
  const v07ConflictSource = path.join(tmp, 'source-v07-conflict');
  fs.mkdirSync(v07ConflictSource, { recursive: true });
  const conflictStore = openStore({ project: PROJECT, dataDir: v07ConflictSource });
  try {
    assert.equal(
      conflictStore.doc_save({
        key: 'neg-doc',
        title: 'Neg Doc',
        body: 'Do not use X',
        source: 'src',
        expected_version: 0,
        polarity: 'negative',
        anchors: [{ type: 'file', path: 'store.mjs', sha256: HASH_B }],
        recheck: 'Check store.mjs',
      }).ok,
      true,
    );
  } finally {
    conflictStore.close();
  }

  assert.throws(
    () =>
      importLegacy({
        local: local2,
        sourceProject: PROJECT,
        apply: false,
        env: { LAVATORY_HOME: v07ConflictSource },
      }),
    /conflict/i,
  );

  // 3. Preflight (apply: false) against a pre-0.7 target DB succeeds
  const targetRoot3 = path.join(tmp, 'target-pre07');
  fs.mkdirSync(targetRoot3, { recursive: true });
  const local3 = initLocalProject(targetRoot3);
  fs.mkdirSync(local3.dataDir, { recursive: true });
  createPre07Database(local3.dataDir, { withKindScopes: true });
  const targetPre07Db = new DatabaseSync(path.join(local3.dataDir, 'docs.sqlite'));
  try {
    targetPre07Db.prepare('UPDATE docs SET project = ?').run(local3.project);
  } finally {
    targetPre07Db.close();
  }

  const preflightPre07Target = importLegacy({
    local: local3,
    sourceProject: PROJECT,
    apply: false,
    env: { LAVATORY_HOME: v07Source },
  });
  assert.equal(preflightPre07Target.ok, true);
  assert.equal(preflightPre07Target.addedDocs, 1);
});

test('doc_list strips leading H1 in summary, extracts headings skipping fences, searches case-insensitively, and exposes archived metadata', (t) => {
  const dataDir = makeTempDir();
  const store = openStore({ project: PROJECT, dataDir });
  t.after(() => cleanupDir(dataDir, () => store.close()));

  const manyHeadings = Array.from({ length: 15 }, (_, i) => `## Section ${i + 1}\ntext ${i + 1}`).join('\n');
  const dupTitle = 'Very Long Duplicated H1 Title That Would Otherwise Consume The Summary Budget';
  const richBody = [
    `# ${dupTitle}`,
    '',
    'Actual first paragraph summary content.',
    '',
    '```md',
    '## Fake Fence Heading',
    '```',
    '~~~',
    '### Fake Tilde Heading',
    '~~~',
    '### Sub Topic ###',
    manyHeadings,
    'Uses CLI command.',
  ].join('\n');

  assert.equal(store.doc_save({
    key: 'rich-doc',
    title: dupTitle,
    body: richBody,
    source: 'test',
    expected_version: 0,
  }).ok, true);

  assert.equal(store.doc_save({
    key: 'only-h1',
    title: 'Only H1',
    body: '# Single Heading Line',
    source: 'test',
    expected_version: 0,
  }).ok, true);

  assert.equal(store.doc_save({
    key: 'old-note',
    title: 'Old Note',
    body: 'Retired info',
    source: 'test',
    expected_version: 0,
  }).ok, true);
  assert.equal(store.doc_archive({ key: 'old-note', expected_version: 1 }).ok, true);

  const all = store.doc_list({});
  assert.equal(all.ok, true);
  assert.equal(all.total, 2);
  assert.equal(all.archived_count, 1);
  assert.deepEqual(all.archived_keys, ['old-note']);

  const richItem = all.items.find((i) => i.key === 'rich-doc');
  assert.ok(richItem);
  assert.equal(richItem.summary.startsWith('Actual first paragraph summary content.'), true);
  assert.equal(richItem.headings.length, 12);
  assert.equal(richItem.headings[0], 'Sub Topic');
  assert.equal(richItem.headings.includes('Fake Fence Heading'), false);
  assert.equal(richItem.headings.includes('Fake Tilde Heading'), false);

  const onlyH1Item = all.items.find((i) => i.key === 'only-h1');
  assert.equal(onlyH1Item.summary, '# Single Heading Line');
  assert.deepEqual(onlyH1Item.headings, []);

  const ci = store.doc_list({ query: 'cli' });
  assert.equal(ci.total, 1);
  assert.deepEqual(ci.items.map((i) => i.key), ['rich-doc']);
});
