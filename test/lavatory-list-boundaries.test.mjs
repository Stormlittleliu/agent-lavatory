import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openStore } from '../src/core/store.mjs';

function setup(t, project = 'alpha') {
  const dataDir = fs.mkdtempSync(path.join(tmpdir(), 'lav-list-'));
  const store = openStore({ project, dataDir });
  t.after(() => { try { store.close(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); } });
  return { dataDir, store };
}

function save(store, key) {
  const result = store.doc_save({ key, title: `Title ${key}`, body: `Body ${key}`, source: 'test', expected_version: 0 });
  assert.equal(result.ok, true);
  return result.doc;
}

test('empty store, unmatched filter, and out-of-range offset', (t) => {
  const { store } = setup(t);
  assert.deepEqual(store.doc_list({}), { ok: true, total: 0, items: [], archived_count: 0, archived_keys: [] });

  save(store, 'a1');
  save(store, 'a2');
  const filtered = store.doc_list({ query: '__no_such_document__' });
  assert.equal(filtered.ok, true); assert.equal(filtered.total, 0); assert.deepEqual(filtered.items, []);

  const all = store.doc_list({ offset: 0, limit: 20 });
  assert.equal(all.total, 2); assert.deepEqual(all.items.map((item) => item.key), ['a1', 'a2']);

  const beyond = store.doc_list({ offset: 100, limit: 20 });
  assert.deepEqual(beyond.items, []); assert.equal(beyond.total, 2);
});

test('archived count, capped keys, filter invariant, and project isolation', (t) => {
  const { dataDir, store } = setup(t, 'alpha');
  save(store, 'active-a');
  for (let i = 1; i <= 22; i += 1) {
    const key = `arc-${String(i).padStart(2, '0')}`;
    save(store, key);
    assert.equal(store.doc_archive({ key, expected_version: 1 }).ok, true);
  }
  const expectedKeys = Array.from({ length: 20 }, (_, i) => `arc-${String(i + 1).padStart(2, '0')}`);

  const listed = store.doc_list({ offset: 0, limit: 20 });
  assert.equal(listed.total, 1); assert.deepEqual(listed.items.map((item) => item.key), ['active-a']);
  assert.equal(listed.archived_count, 22); assert.deepEqual(listed.archived_keys, expectedKeys);

  const filtered = store.doc_list({ kind: 'plan', query: '__no_such_document__' });
  assert.equal(filtered.total, 0);
  assert.deepEqual(filtered.items, []);
  assert.equal(filtered.archived_count, 22);
  assert.deepEqual(filtered.archived_keys, expectedKeys);

  const beta = openStore({ project: 'beta', dataDir });
  save(beta, 'b1');
  const betaListed = beta.doc_list({});
  beta.close();
  assert.equal(betaListed.total, 1); assert.deepEqual(betaListed.items.map((item) => item.key), ['b1']);
  assert.equal(betaListed.archived_count, 0); assert.deepEqual(betaListed.archived_keys, []);
  assert.equal(store.doc_list({}).archived_count, 22);
});
