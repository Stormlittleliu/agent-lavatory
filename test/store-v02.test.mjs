import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { openStore } from '../src/core/store.mjs';

const PROJECT = 'store-v02-test';

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lavatory-store-v02-'));
  return dir;
}

function cleanupDir(dir, close) {
  try {
    if (close) close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function createV01Database(dataDir) {
  const db = new DatabaseSync(join(dataDir, 'docs.sqlite'));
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
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project, [key], version)
    );
    CREATE INDEX idx_docs_project_status_key
      ON docs (project, status, [key]);
    CREATE UNIQUE INDEX idx_docs_one_active
      ON docs (project, [key]) WHERE status = 'active';
  `);
  const insert = db.prepare(`
    INSERT INTO docs (project, [key], version, id, title, body, source, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insert.run(PROJECT, 'legacy-active', 1, '11111111-1111-4111-8111-111111111111', '旧标题', '旧正文', '旧来源', 'active', '2026-12-14T15:08:03.575Z');
  insert.run(PROJECT, 'legacy-history', 1, '22222222-2222-4222-8222-222222222222', '历史', '旧版', '旧来源', 'superseded', '2026-12-14T15:08:03.575Z');
  insert.run(PROJECT, 'legacy-history', 2, '22222222-2222-4222-8222-222222222222', '历史', '新版', '新来源', 'active', '2026-12-14T15:08:04.575Z');
  insert.run(PROJECT, 'legacy-archived', 1, '33333333-3333-4333-8333-333333333333', '归档', '保留内容', '旧来源', 'archived', '2026-12-14T15:08:05.575Z');
  db.close();
}

test('upgrades a v0.1 database without losing docs and defaults new metadata', (t) => {
  const dataDir = makeTempDir(t);
  createV01Database(dataDir);

  const store = openStore({ project: PROJECT, dataDir });
  t.after(() => cleanupDir(dataDir, () => store.close()));

  const active = store.doc_read({ key: 'legacy-active' });
  assert.equal(active.ok, true);
  assert.equal(active.doc.title, '旧标题');
  assert.equal(active.doc.body, '旧正文');
  assert.equal(active.doc.source, '旧来源');
  assert.equal(active.doc.version, 1);
  assert.equal(active.doc.status, 'active');
  assert.equal(active.doc.updated_at, '2026-12-14T15:08:03.575Z');
  assert.equal(active.doc.kind, 'note');
  assert.deepEqual(active.doc.scopes, []);

  const current = store.doc_read({ key: 'legacy-history' });
  assert.equal(current.ok, true);
  assert.equal(current.doc.version, 2);
  assert.equal(current.doc.body, '新版');
  assert.equal(current.doc.kind, 'note');
  assert.deepEqual(current.doc.scopes, []);

  const oldVersion = store.doc_read({ key: 'legacy-history', version: 1 });
  assert.equal(oldVersion.ok, true);
  assert.equal(oldVersion.doc.status, 'superseded');
  assert.equal(oldVersion.doc.body, '旧版');
  assert.equal(oldVersion.doc.kind, 'note');
  assert.deepEqual(oldVersion.doc.scopes, []);

  const archived = store.doc_read({ key: 'legacy-archived' });
  assert.deepEqual(archived, { ok: false, code: 'ARCHIVED', current_version: 1 });
  const archivedVersion = store.doc_read({ key: 'legacy-archived', version: 1 });
  assert.equal(archivedVersion.ok, true);
  assert.equal(archivedVersion.doc.status, 'archived');
  assert.equal(archivedVersion.doc.body, '保留内容');
  assert.equal(archivedVersion.doc.kind, 'note');
  assert.deepEqual(archivedVersion.doc.scopes, []);

  const listed = store.doc_list({ limit: 100 });
  assert.equal(listed.total, 2);
  assert.deepEqual(listed.items.map((item) => item.key), ['legacy-active', 'legacy-history']);
  for (const item of listed.items) {
    assert.equal(item.kind, 'note');
    assert.deepEqual(item.scopes, []);
    assert.equal(Object.hasOwn(item, 'body'), false);
  }

  const saved = store.doc_save({
    key: 'after-migration',
    title: '迁移后',
    body: '可以继续写入',
    source: 'v0.2',
    expected_version: 0,
    kind: 'plan',
    scopes: ['migration'],
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.doc.kind, 'plan');
  assert.deepEqual(saved.doc.scopes, ['migration']);
});

test('defaults, validates, inherits and versions kind and scopes as specified', (t) => {
  const dataDir = makeTempDir(t);
  const store = openStore({ project: PROJECT, dataDir });
  t.after(() => cleanupDir(dataDir, () => store.close()));

  const created = store.doc_save({
    key: 'metadata',
    title: '元数据',
    body: '正文',
    source: 'v1',
    expected_version: 0,
  });
  assert.equal(created.ok, true);
  assert.equal(created.doc.kind, 'note');
  assert.deepEqual(created.doc.scopes, []);
  assert.equal(created.doc.version, 1);

  for (const [index, bad] of [
    { kind: 'not-a-kind' },
    { scopes: ['valid', 'valid'] },
    { scopes: Array.from({ length: 13 }, (_, i) => `scope-${i}`) },
    { scopes: ['Upper'] },
    { scopes: ['bad scope'] },
    { scopes: 'not-an-array' },
  ].entries()) {
    const result = store.doc_save({
      key: `invalid-${index}`,
      title: '无效',
      body: '正文',
      source: 'v1',
      expected_version: 0,
      ...bad,
    });
    assert.deepEqual(result, { ok: false, code: 'INVALID_INPUT' });
    assert.deepEqual(store.doc_read({ key: `invalid-${index}` }), { ok: false, code: 'NOT_FOUND' });
  }

  const explicit = store.doc_save({
    key: 'explicit',
    title: '显式',
    body: '正文',
    source: 'v1',
    expected_version: 0,
    kind: 'decision',
    scopes: ['alpha', 'beta'],
  });
  assert.equal(explicit.ok, true);
  assert.equal(explicit.doc.kind, 'decision');
  assert.deepEqual(explicit.doc.scopes, ['alpha', 'beta']);

  const sourceOnly = store.doc_save({
    key: 'metadata',
    title: '元数据',
    body: '正文',
    source: 'new-source-only',
    expected_version: 1,
  });
  assert.equal(sourceOnly.ok, true);
  assert.equal(sourceOnly.doc.version, 1, 'source must not participate in the no-op comparison');
  assert.equal(sourceOnly.doc.source, 'v1', 'source-only re-save must preserve the original source');

  const bodyChanged = store.doc_save({
    key: 'metadata',
    title: '元数据',
    body: '正文 v2',
    source: 'v2',
    expected_version: 1,
  });
  assert.equal(bodyChanged.ok, true);
  assert.equal(bodyChanged.doc.version, 2);
  assert.equal(bodyChanged.doc.kind, 'note');
  assert.deepEqual(bodyChanged.doc.scopes, []);

  const kindChanged = store.doc_save({
    key: 'metadata',
    title: '元数据',
    body: '正文 v2',
    source: 'v2',
    expected_version: 2,
    kind: 'decision',
  });
  assert.equal(kindChanged.ok, true);
  assert.equal(kindChanged.doc.version, 3);
  assert.equal(kindChanged.doc.kind, 'decision');
  assert.deepEqual(kindChanged.doc.scopes, []);

  const scopesChanged = store.doc_save({
    key: 'metadata',
    title: '元数据',
    body: '正文 v2',
    source: 'v2',
    expected_version: 3,
    scopes: ['topic-a', 'topic-b'],
  });
  assert.equal(scopesChanged.ok, true);
  assert.equal(scopesChanged.doc.version, 4);
  assert.equal(scopesChanged.doc.kind, 'decision');
  assert.deepEqual(scopesChanged.doc.scopes, ['topic-a', 'topic-b']);

  const identical = store.doc_save({
    key: 'metadata',
    title: '元数据',
    body: '正文 v2',
    source: 'another-source',
    expected_version: 4,
    kind: 'decision',
    scopes: ['topic-a', 'topic-b'],
  });
  assert.equal(identical.ok, true);
  assert.equal(identical.doc.version, 4);
  assert.equal(identical.doc.source, 'v2');
  assert.equal(identical.doc.updated_at, scopesChanged.doc.updated_at);

  const invalidUpdate = store.doc_save({
    key: 'metadata',
    title: '元数据',
    body: '正文 v2',
    source: 'v2',
    expected_version: 4,
    kind: 'bad-kind',
  });
  assert.deepEqual(invalidUpdate, { ok: false, code: 'INVALID_INPUT' });
  assert.equal(store.doc_read({ key: 'metadata' }).doc.version, 4);
});

test('filters lists by kind, scope, literal query and pagination', (t) => {
  const dataDir = makeTempDir(t);
  const store = openStore({ project: PROJECT, dataDir });
  t.after(() => cleanupDir(dataDir, () => store.close()));

  const defs = [
    ['dec-arch-api', '设计决策一', 'needle 共享 正文', 'decision', ['arch', 'api']],
    ['dec-api', '设计决策二', 'other api body', 'decision', ['api']],
    ['plan-arch', '实施计划', 'needle 计划正文', 'plan', ['arch']],
    ['note-plain', '普通记录', 'plain body', 'note', []],
    ['report-ops', '运行报告', 'needle 报告正文', 'report', ['ops']],
  ];
  for (const [key, title, body, kind, scopes] of defs) {
    const result = store.doc_save({
      key,
      title,
      body,
      source: 'filters',
      expected_version: 0,
      kind,
      scopes,
    });
    assert.equal(result.ok, true);
  }

  const decisions = store.doc_list({ kind: 'decision', limit: 100 });
  assert.equal(decisions.ok, true);
  assert.equal(decisions.total, 2);
  assert.deepEqual(decisions.items.map((item) => item.key), ['dec-api', 'dec-arch-api']);

  const arch = store.doc_list({ scope: 'arch', limit: 100 });
  assert.equal(arch.ok, true);
  assert.equal(arch.total, 2);
  assert.deepEqual(arch.items.map((item) => item.key), ['dec-arch-api', 'plan-arch']);

  const combined = store.doc_list({ kind: 'decision', scope: 'arch', limit: 100 });
  assert.equal(combined.ok, true);
  assert.equal(combined.total, 1);
  assert.equal(combined.items[0].key, 'dec-arch-api');
  assert.equal(combined.items[0].kind, 'decision');
  assert.deepEqual(combined.items[0].scopes, ['arch', 'api']);
  assert.equal(Object.hasOwn(combined.items[0], 'body'), false);

  const queried = store.doc_list({ query: 'needle', limit: 100 });
  assert.equal(queried.ok, true);
  assert.equal(queried.total, 3);
  assert.deepEqual(queried.items.map((item) => item.key), ['dec-arch-api', 'plan-arch', 'report-ops']);

  const paged = store.doc_list({ query: 'needle', limit: 1, offset: 1 });
  assert.equal(paged.ok, true);
  assert.equal(paged.total, 3);
  assert.deepEqual(paged.items.map((item) => item.key), ['plan-arch']);

  for (const args of [
    { kind: 'bad' },
    { scope: 'Bad Scope' },
    { limit: 0 },
    { limit: 101 },
    { offset: -1 },
  ]) {
    assert.deepEqual(store.doc_list(args), { ok: false, code: 'INVALID_INPUT' });
  }
});

test('summaries truncate by Unicode code point and normalize whitespace', (t) => {
  const dataDir = makeTempDir(t);
  const store = openStore({ project: PROJECT, dataDir });
  t.after(() => cleanupDir(dataDir, () => store.close()));

  const emojiBody = '😀'.repeat(130);
  assert.equal(store.doc_save({
    key: 'emoji',
    title: '表情',
    body: emojiBody,
    source: 'summary',
    expected_version: 0,
  }).ok, true);

  const flat = store.doc_save({
    key: 'flat',
    title: '换行',
    body: '  第一段\n\n第二段\t第三段  ',
    source: 'summary',
    expected_version: 0,
  });
  assert.equal(flat.ok, true);

  const listed = store.doc_list({ limit: 100 });
  assert.equal(listed.ok, true);
  const emoji = listed.items.find((item) => item.key === 'emoji');
  assert.ok(emoji);
  assert.equal([...emoji.summary].length, 120);
  assert.equal(emoji.summary, '😀'.repeat(120));
  assert.equal(emoji.summary.length, 240, 'UTF-16 length may exceed 120 when astral characters are present');

  const flatItem = listed.items.find((item) => item.key === 'flat');
  assert.ok(flatItem);
  assert.equal(flatItem.summary, '第一段 第二段 第三段');
});

test('snapshot returns complete active docs for the project only', (t) => {
  const dataDir = makeTempDir(t);
  const first = openStore({ project: PROJECT, dataDir });
  const second = openStore({ project: 'store-v02-other', dataDir });
  t.after(() => cleanupDir(dataDir, () => {
    first.close();
    second.close();
  }));

  const docs = [
    ['b-doc', 'B', 'B body', 'plan', ['b']],
    ['a-doc', 'A', 'A body', 'decision', ['a', 'shared']],
    ['c-doc', 'C', 'C body', 'note', []],
  ];
  for (const [key, title, body, kind, scopes] of docs) {
    assert.equal(first.doc_save({ key, title, body, source: 'snap', expected_version: 0, kind, scopes }).ok, true);
  }
  assert.equal(second.doc_save({ key: 'other', title: 'Other', body: 'Other', source: 'snap', expected_version: 0 }).ok, true);

  const snapshot = first.snapshot();
  assert.deepEqual(snapshot.map((doc) => doc.key), ['a-doc', 'b-doc', 'c-doc']);
  assert.deepEqual(snapshot[0].scopes, ['a', 'shared']);
  assert.equal(snapshot[0].kind, 'decision');
  assert.equal(snapshot[0].body, 'A body');
  assert.deepEqual(snapshot[1].scopes, ['b']);
  assert.equal(snapshot[2].kind, 'note');
  assert.deepEqual(second.snapshot().map((doc) => doc.key), ['other']);

  const archived = first.doc_archive({ key: 'b-doc', expected_version: 1 });
  assert.equal(archived.ok, true);
  assert.deepEqual(first.snapshot().map((doc) => doc.key), ['a-doc', 'c-doc']);
});
