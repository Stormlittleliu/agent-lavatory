import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openResidueStore } from '../src/capture/residue.mjs';

function openTempStore(t, prefix = 'lavatory-residue-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const store = openResidueStore({ dataDir: dir });
  t.after(() => {
    try {
      store.close();
    } catch {
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, store };
}

function base(overrides = {}) {
  return {
    host: 'codex',
    project: 'codex-test-project',
    session_id: 'session-1',
    event_type: 'UserPromptSubmit',
    turn: 'turn-1',
    payload: { text: 'hello' },
    ...overrides,
  };
}

test('assigns monotonic seq when omitted and accepts explicit seq', (t) => {
  const { store } = openTempStore(t);
  const auto = store.appendEvents([
    base({ event_type: 'a' }),
    base({ event_type: 'b' }),
  ], { now: 1000 });
  assert.deepEqual(auto.results.map((r) => r.seq), [1, 2]);
  assert.deepEqual(auto.results.map((r) => r.status), ['inserted', 'inserted']);
  assert.equal(auto.inserted, 2);

  const explicit = store.appendEvents([
    base({ session_id: 'session-2', seq: 10, event_type: 'x' }),
    base({ session_id: 'session-2', seq: 12, event_type: 'y' }),
  ], { now: 2000 });
  assert.deepEqual(explicit.results.map((r) => r.seq), [10, 12]);
  assert.deepEqual(
    store.readSession({ host: 'codex', session_id: 'session-2' }).map((e) => e.seq),
    [10, 12],
  );
});

test('replays are duplicates, conflicting seq keeps the original row', (t) => {
  const { store } = openTempStore(t);
  const s2 = { host: 'codex', session_id: 'session-2' };
  const first = store.appendEvents([base({ ...s2, seq: 1, event_type: 'a' })]);
  assert.equal(first.inserted, 1);
  const dup = store.appendEvents([base({ ...s2, seq: 1, event_type: 'a' })]);
  assert.equal(dup.inserted, 0);
  assert.equal(dup.duplicates, 1);
  assert.equal(dup.conflicts, 0);

  const conflict = store.appendEvents([base({ ...s2, seq: 1, event_type: 'a', payload: { text: 'changed' } })]);
  assert.equal(conflict.conflicts, 1);
  assert.equal(conflict.inserted, 0);
  const rows = store.readSession(s2);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].payload, { text: 'hello' });

  const replay = store.appendEvents([
    base({ ...s2, seq: 1, event_type: 'a' }),
    base({ ...s2, seq: 2, event_type: 'b', payload: { text: 'second' } }),
  ]);
  assert.deepEqual(replay.results.map((r) => r.status), ['duplicate', 'inserted']);
  assert.equal(replay.inserted, 1);
  const again = store.appendEvents([
    base({ ...s2, seq: 1, event_type: 'a' }),
    base({ ...s2, seq: 2, event_type: 'b', payload: { text: 'second' } }),
  ]);
  assert.equal(again.inserted, 0);
  assert.equal(again.duplicates, 2);
});

test('cross-project and cross-event-type same seq with identical empty payload are conflicts', (t) => {
  const { store } = openTempStore(t);
  const key = { host: 'codex', session_id: 'session-collision', seq: 1 };

  const first = store.appendEvents([
    base({ ...key, project: 'project-alpha', event_type: 'turn/start', payload: {} }),
  ]);
  assert.equal(first.inserted, 1);
  assert.equal(first.duplicates, 0);
  assert.equal(first.conflicts, 0);

  const exactDup = store.appendEvents([
    base({ ...key, project: 'project-alpha', event_type: 'turn/start', payload: {} }),
  ]);
  assert.equal(exactDup.inserted, 0);
  assert.equal(exactDup.duplicates, 1);
  assert.equal(exactDup.conflicts, 0);
  assert.equal(exactDup.results[0].status, 'duplicate');

  const crossProject = store.appendEvents([
    base({ ...key, project: 'project-beta', event_type: 'turn/start', payload: {} }),
  ]);
  assert.equal(crossProject.inserted, 0);
  assert.equal(crossProject.duplicates, 0);
  assert.equal(crossProject.conflicts, 1);
  assert.equal(crossProject.results[0].status, 'conflict');

  const crossEventType = store.appendEvents([
    base({ ...key, project: 'project-alpha', event_type: 'turn/end', payload: {} }),
  ]);
  assert.equal(crossEventType.inserted, 0);
  assert.equal(crossEventType.duplicates, 0);
  assert.equal(crossEventType.conflicts, 1);
  assert.equal(crossEventType.results[0].status, 'conflict');

  const rows = store.readSession({ host: key.host, session_id: key.session_id });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].project, 'project-alpha');
  assert.equal(rows[0].event_type, 'turn/start');
  assert.deepEqual(rows[0].payload, {});
});

test('invalid event rejects the whole batch without writing', (t) => {
  const { store } = openTempStore(t);
  assert.throws(
    () => store.appendEvents([base(), { host: 'bad', session_id: 's', event_type: 'x' }]),
    /host/,
  );
  assert.deepEqual(store.listSessions(), []);
});

test('filters, paginates, summarizes sessions and exports JSONL', (t) => {
  const { store } = openTempStore(t);
  store.appendEvents([
    base({ session_id: 's1', event_type: 'e1', payload: { n: 1 } }),
    base({ session_id: 's1', event_type: 'e2', payload: { n: 2 } }),
    base({ session_id: 's1', event_type: 'e3', payload: { n: 3 } }),
    base({ session_id: 's1', event_type: 'e4', payload: { n: 4 } }),
    base({ session_id: 's1', event_type: 'e5', payload: { n: 5 } }),
  ], { now: 1000, maxPayloadBytes: 100000 });
  store.appendEvents([
    base({ host: 'dsh', project: 'codex-other', session_id: 's2', event_type: 'd1', payload: { n: 9 } }),
  ], { now: 2000 });

  assert.deepEqual(
    store.readSession({ host: 'codex', session_id: 's1', fromSeq: 2, limit: 2 }).map((e) => e.seq),
    [2, 3],
  );
  const filtered = store.readSession({
    host: 'dsh', session_id: 's2', project: 'codex-other',
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].project, 'codex-other');

  const sessions = store.listSessions();
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].host, 'dsh');
  assert.equal(sessions[0].event_count, 1);
  assert.equal(sessions[1].host, 'codex');
  assert.equal(sessions[1].session_id, 's1');
  assert.equal(sessions[1].event_count, 5);
  assert.equal(sessions[1].min_seq, 1);
  assert.equal(sessions[1].max_seq, 5);
  const dsh = store.listSessions({ host: 'dsh', project: 'codex-other' });
  assert.equal(dsh.length, 1);
  assert.equal(store.listSessions({ host: 'codex' }).length, 1);

  const jsonl = store.exportSession({ host: 'codex', session_id: 's1' });
  assert.ok(jsonl.endsWith('\n'));
  const parsed = jsonl.trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.equal(parsed.length, 5);
  assert.deepEqual(parsed.map((e) => e.seq), [1, 2, 3, 4, 5]);
  assert.deepEqual(parsed[0].payload, { n: 1 });
  assert.equal(store.exportSession({ host: 'codex', session_id: 'missing' }), '');
});

test('secrets never reach residue.sqlite and docs.sqlite is untouched', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lavatory-residue-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const docsPath = join(dir, 'docs.sqlite');
  const dummy = Buffer.from('this is not really a sqlite file');
  writeFileSync(docsPath, dummy);
  const store = openResidueStore({ dataDir: dir });
  const secret = 'sk-abc123456789';
  store.appendEvents([
    base({
      payload: { text: `token ${secret} and Bearer abcdefgh12345678`, nested: { n: 1 } },
    }),
  ], { now: 5000 });
  store.close();
  const raw = readFileSync(join(dir, 'residue.sqlite'));
  assert.equal(raw.includes(Buffer.from(secret)), false);
  assert.equal(raw.includes(Buffer.from('abcdefgh12345678')), false);
  assert.deepEqual(readFileSync(docsPath), dummy);

  const again = openResidueStore({ dataDir: dir });
  const events = again.readSession({ host: 'codex', session_id: 'session-1' });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].redactions, ['bearer', 'openai-key']);
  assert.match(events[0].payload.text, /\[REDACTED:openai-key\]/);
  assert.equal(events[0].event_type, 'UserPromptSubmit');
  assert.equal(events[0].truncated, false);
  assert.throws(() => again.readSession({ host: 'nope', session_id: 'x' }), /host/);
  again.close();
});

test('remaining no-op cleanup and closed store guard', (t) => {
  const { store } = openTempStore(t);
  store.close();
  store.close();
  assert.throws(() => store.appendEvents([base()]), /closed/);
  assert.throws(() => store.readSession({ host: 'codex', session_id: 's1' }), /closed/);
});

test('residue.mjs contains no residue mutation statements', () => {
  const source = readFileSync(new URL('../src/capture/residue.mjs', import.meta.url), 'utf8');
  assert.equal(/\bUPDATE\s+residue_events\b|\bDELETE\s+FROM\s+residue_events\b/i.test(source), false);
});
