import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/core/store.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';
import { patchDocument } from '../src/core/patch.mjs';
import { resolveEvidence } from '../src/history/history-evidence.mjs';

const link = (host, id, seq) => `[e${seq}](lavatory://${host}/${encodeURIComponent(id)}/${seq})`;

test('resolves old-version evidence with project isolation and all statuses', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lavatory-evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const store = await openStore({ project: 'alpha', dataDir });
  const bodyV1 = [
    '# A OLD',
    link('dsh', 's 1', 1),
    link('dsh', 's 1', 2),
    link('dsh', 's 1', 3),
    link('dsh', 's 1', 4),
    link('codex', 'thread', 7),
    '[bad](lavatory://evil/s/1)',
    '[seq](lavatory://dsh/s/nope)',
  ].join('\n');
  await store.doc_save({ key: 'a', title: 'A', body: bodyV1, source: 'test', expected_version: 0 });
  await patchDocument(store, { key: 'a', old_text: 'OLD', new_text: 'NEW', source: 'test', expected_version: 1 });
  const oldBody = (await store.doc_read({ key: 'a', version: 1 })).doc.body;
  await store.close();
  const rs = await openResidueStore({ dataDir });
  await rs.appendEvents([
    { host: 'dsh', session_id: 's 1', seq: 1, project: 'alpha', event_type: 'tool/call', payload: {} },
    { host: 'dsh', session_id: 's 1', seq: 2, project: 'alpha', event_type: 'tool/call', payload: { text: 'x'.repeat(2000000) }, truncated: true },
    { host: 'dsh', session_id: 's 1', seq: 4, project: 'beta', event_type: 'tool/call', payload: {} },
    { host: 'codex', session_id: 'thread', seq: 7, project: 'alpha', event_type: 'tool/call', payload: {} },
  ]);
  await rs.close();
  const refs = resolveEvidence(oldBody, { dataDir, project: 'alpha' });
  assert.ok(oldBody.includes('OLD') && !oldBody.includes('NEW'));
  assert.deepEqual(refs.map((r) => r.status), ['available', 'truncated', 'missing', 'missing', 'available', 'invalid', 'invalid']);
  assert.deepEqual(refs[0], { host: 'dsh', session_id: 's 1', seq: 1, status: 'available' });
  assert.equal(refs[1].host, 'dsh');
  assert.equal(refs[4].host, 'codex');
  assert.equal(resolveEvidence(link('dsh', 's 1', 4), { dataDir, project: 'beta' })[0].status, 'available');
});

test('handles missing database, invalid options, malformed links and corrupt database', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lavatory-evidence-none-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const body = `${link('dsh', 's', 1)} [bad](lavatory://evil/s/1) [seq](lavatory://dsh/s/x)`;
  const missing = resolveEvidence(body, { dataDir: dir, project: 'alpha' });
  assert.deepEqual(missing.map((r) => r.status), ['missing', 'invalid', 'invalid']);
  assert.equal(resolveEvidence(link('dsh', 's', 1), { dataDir: dir }).at(0).status, 'unavailable');
  assert.equal(resolveEvidence(link('dsh', 's', 1), { project: 'alpha' }).at(0).status, 'unavailable');
  assert.deepEqual(resolveEvidence('', { dataDir: dir, project: 'alpha' }), []);
  assert.deepEqual(resolveEvidence('[web](https://example.com)', { dataDir: dir, project: 'alpha' }), []);
  writeFileSync(join(dir, 'residue.sqlite'), 'not a sqlite database');
  assert.equal(resolveEvidence(link('dsh', 's', 1), { dataDir: dir, project: 'alpha' })[0].status, 'unavailable');
});

test('resolves lavatory://antigravity/<session>/<seq> alongside dsh and codex', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lavatory-evidence-ag-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const rs = openResidueStore({ dataDir });
  rs.appendEvents([
    { host: 'dsh', session_id: 'dsh-s', seq: 1, project: 'alpha', event_type: 'tool/call', payload: {} },
    { host: 'codex', session_id: 'codex-s', seq: 2, project: 'alpha', event_type: 'PreToolUse', payload: {} },
    { host: 'antigravity', session_id: 'ag s', seq: 3, project: 'alpha', event_type: 'agent_event', payload: { ok: true } },
    { host: 'antigravity', session_id: 'ag-beta', seq: 5, project: 'beta', event_type: 'agent_event', payload: {} },
  ]);
  rs.appendEvents(
    [{ host: 'antigravity', session_id: 'ag-s', seq: 4, project: 'alpha', event_type: 'agent_event', payload: { big: 'x'.repeat(256) } }],
    { maxPayloadBytes: 64 }
  );
  rs.close();
  const body = [
    link('dsh', 'dsh-s', 1),
    link('codex', 'codex-s', 2),
    link('antigravity', 'ag-s', 4),
    link('antigravity', 'ag-beta', 5),
    link('antigravity', 'ag-s', 99),
    '[encoded](lavatory://antigravity/ag%20s/3)',
  ].join('\n');
  const refs = resolveEvidence(body, { dataDir, project: 'alpha' });
  assert.deepEqual(refs, [
    { host: 'dsh', session_id: 'dsh-s', seq: 1, status: 'available' },
    { host: 'codex', session_id: 'codex-s', seq: 2, status: 'available' },
    { host: 'antigravity', session_id: 'ag-s', seq: 4, status: 'truncated' },
    { host: 'antigravity', session_id: 'ag-beta', seq: 5, status: 'missing' },
    { host: 'antigravity', session_id: 'ag-s', seq: 99, status: 'missing' },
    { host: 'antigravity', session_id: 'ag s', seq: 3, status: 'available' },
  ]);
  assert.deepEqual(
    resolveEvidence(link('antigravity', 'ag-beta', 5), { dataDir, project: 'beta' }),
    [{ host: 'antigravity', session_id: 'ag-beta', seq: 5, status: 'available' }]
  );
});

test('resolves lavatory://claude/<session>/<seq> with encoding, truncation, and project isolation', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lavatory-evidence-claude-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const rs = openResidueStore({ dataDir });
  rs.appendEvents([
    { host: 'claude', session_id: 'claude s', seq: 1, project: 'alpha', event_type: 'UserPromptSubmit', payload: { prompt: 'hi' } },
    { host: 'claude', session_id: 'claude-beta', seq: 2, project: 'beta', event_type: 'Stop', payload: { last_assistant_message: 'ok' } },
  ]);
  rs.appendEvents(
    [{ host: 'claude', session_id: 'claude-s', seq: 3, project: 'alpha', event_type: 'PostToolUse', payload: { tool_response: 'x'.repeat(256) } }],
    { maxPayloadBytes: 64 }
  );
  rs.close();
  const body = [
    '[encoded](lavatory://claude/claude%20s/1)',
    link('claude', 'claude-s', 3),
    link('claude', 'claude-beta', 2),
    link('claude', 'claude-s', 99),
  ].join('\n');
  assert.deepEqual(resolveEvidence(body, { dataDir, project: 'alpha' }), [
    { host: 'claude', session_id: 'claude s', seq: 1, status: 'available' },
    { host: 'claude', session_id: 'claude-s', seq: 3, status: 'truncated' },
    { host: 'claude', session_id: 'claude-beta', seq: 2, status: 'missing' },
    { host: 'claude', session_id: 'claude-s', seq: 99, status: 'missing' },
  ]);
  assert.deepEqual(
    resolveEvidence(link('claude', 'claude-beta', 2), { dataDir, project: 'beta' }),
    [{ host: 'claude', session_id: 'claude-beta', seq: 2, status: 'available' }]
  );
});

test('resolveEvidence succeeds under WAL concurrent writer pressure via busy_timeout', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lavatory-evidence-busy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const rs = openResidueStore({ dataDir });
  rs.appendEvents([
    { host: 'codex', session_id: 'busy-s', seq: 1, project: 'alpha', event_type: 'PreToolUse', payload: { tool_use_id: '1' } },
  ]);
  const { DatabaseSync } = await import('node:sqlite');
  const writer = new DatabaseSync(join(dataDir, 'residue.sqlite'));
  writer.exec('PRAGMA journal_mode = WAL; BEGIN IMMEDIATE;');
  try {
    const refs = resolveEvidence(link('codex', 'busy-s', 1), { dataDir, project: 'alpha' });
    assert.deepEqual(refs, [{ host: 'codex', session_id: 'busy-s', seq: 1, status: 'available' }]);
  } finally {
    try { writer.exec('ROLLBACK;'); } catch {}
    writer.close();
    rs.close();
  }
});
