import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { queryHistory } from '../src/history/history-query.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'history-query-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createDb(t, rows) {
  const dir = tempDir(t);
  const file = path.join(dir, 'residue.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      host TEXT NOT NULL,
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      turn INTEGER,
      step INTEGER,
      payload TEXT NOT NULL,
      parent_session_id TEXT
    )
  `);
  const insert = db.prepare(`
    INSERT INTO events (project, host, session_id, seq, event_type, turn, step, payload, parent_session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  db.exec('BEGIN');
  try {
    for (const row of rows) {
      insert.run(
        row.project,
        row.host,
        row.session_id,
        row.seq,
        row.event_type,
        row.turn ?? null,
        row.step ?? null,
        typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload),
        row.parent_session_id ?? null
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  db.close();
  return { dir, file };
}

function event(base, seq, eventType, payload, turn = 1, step = null) {
  return {
    ...base,
    seq,
    event_type: eventType,
    payload,
    turn,
    step
  };
}

test('missing residue.sqlite is empty for list and NOT_FOUND otherwise', (t) => {
  const dataDir = tempDir(t);
  const options = { dataDir, project: 'alpha' };
  assert.deepEqual(queryHistory('history_list', {}, options), {
    ok: true,
    project: 'alpha',
    items: [],
    next_offset: null,
    truncated: false
  });
  assert.equal(existsSync(path.join(dataDir, 'residue.sqlite')), false);
  assert.deepEqual(
    queryHistory('history_timeline', { host: 'dsh', session_id: 's1' }, options),
    { ok: false, code: 'NOT_FOUND' }
  );
  assert.deepEqual(
    queryHistory('history_action', { host: 'dsh', session_id: 's1', seq: 1 }, options),
    { ok: false, code: 'NOT_FOUND' }
  );
  assert.deepEqual(
    queryHistory('history_search', { host: 'dsh', session_id: 's1', query: 'x' }, options),
    { ok: false, code: 'NOT_FOUND' }
  );
  assert.equal(existsSync(path.join(dataDir, 'residue.sqlite')), false);
});

test('history_list returns only requested project summaries with pagination and host filter', (t) => {
  const a = { project: 'alpha', host: 'dsh', session_id: 's1', parent_session_id: null };
  const b = { project: 'alpha', host: 'codex', session_id: 's2', parent_session_id: 'root' };
  const c = { project: 'beta', host: 'dsh', session_id: 's3', parent_session_id: null };
  const { dir } = createDb(t, [
    event(a, 1, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }),
    event(a, 3, 'assistant/message', { message: { content: [{ type: 'text', text: 'hello' }] } }),
    event(b, 1, 'UserPromptSubmit', { prompt: 'codex' }),
    event(c, 1, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'other' }] })
  ]);
  const options = { dataDir: dir, project: 'alpha' };
  const all = queryHistory('history_list', {}, options);
  assert.equal(all.ok, true);
  assert.equal(all.truncated, false);
  assert.equal('health' in all, false);
  assert.equal(all.next_offset, null);
  assert.equal(all.items.length, 2);
  const s1 = all.items.find((item) => item.session_id === 's1');
  assert.deepEqual(s1, {
    project: 'alpha',
    host: 'dsh',
    session_id: 's1',
    parent_session_id: null,
    event_count: 2,
    first_seq: 1,
    last_seq: 3
  });
  const s2 = all.items.find((item) => item.session_id === 's2');
  assert.deepEqual(s2, {
    project: 'alpha',
    host: 'codex',
    session_id: 's2',
    parent_session_id: 'root',
    event_count: 1,
    first_seq: 1,
    last_seq: 1
  });
  const first = queryHistory('history_list', { limit: 1, offset: 0 }, options);
  assert.equal(first.items.length, 1);
  assert.equal(first.next_offset, 1);
  const second = queryHistory('history_list', { limit: 1, offset: 1 }, options);
  assert.equal(second.items.length, 1);
  assert.equal(second.next_offset, null);
  assert.notEqual(second.items[0].session_id, first.items[0].session_id);
  const codexOnly = queryHistory('history_list', { host: 'codex' }, options);
  assert.equal(codexOnly.items.length, 1);
  assert.equal(codexOnly.items[0].session_id, 's2');
  const beta = queryHistory('history_list', {}, { dataDir: dir, project: 'beta' });
  assert.equal(beta.items.length, 1);
  assert.equal(beta.items[0].project, 'beta');
  assert.equal(beta.items[0].session_id, 's3');
});

test('DSH timeline, action lookup, literal search and readonly access', (t) => {
  const base = { project: 'alpha', host: 'dsh', session_id: 'dsh-1', parent_session_id: null };
  const { dir, file } = createDb(t, [
    event(base, 1, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'hello 100% done' }] }),
    event(base, 2, 'assistant/message', { message: { content: [{ type: 'text', text: 'hi there' }] } }),
    event(base, 3, 'tool/call', { callId: 'call-1', name: 'read', arguments: '{"path":"a.txt"}' }),
    event(base, 4, 'tool/result', { message: { toolCallId: 'call-1', content: [{ type: 'text', text: 'file body' }], isError: false } })
  ]);
  const before = readFileSync(file);
  const beforeFiles = readdirSync(dir).sort();
  const options = { dataDir: dir, project: 'alpha' };

  const timeline = queryHistory('history_timeline', { host: 'dsh', session_id: 'dsh-1' }, options);
  assert.equal(timeline.ok, true);
  assert.deepEqual(timeline.health, {
    gaps: [],
    truncated: [],
    duplicates: [],
    conflicts: [],
    out_of_order: false,
    unmatched: []
  });
  assert.equal(timeline.next_offset, null);
  assert.equal(timeline.items.length, 3);
  assert.deepEqual(timeline.items[0], {
    kind: 'message',
    turn: 1,
    role: 'user',
    text: 'hello 100% done',
    ref: { host: 'dsh', session_id: 'dsh-1', seq: 1 }
  });
  assert.deepEqual(timeline.items[1], {
    kind: 'message',
    turn: 1,
    role: 'assistant',
    text: 'hi there',
    ref: { host: 'dsh', session_id: 'dsh-1', seq: 2 }
  });
  assert.deepEqual(timeline.items[2], {
    kind: 'action',
    ref: { host: 'dsh', session_id: 'dsh-1', seq: 3 },
    turn: 1,
    name: 'read',
    status: 'success',
    call_id: 'call-1'
  });

  const byCall = queryHistory('history_action', { host: 'dsh', session_id: 'dsh-1', seq: 3 }, options);
  assert.equal(byCall.ok, true);
  assert.equal(byCall.items.length, 1);
  const action = byCall.items[0];
  assert.equal(action.call_id, 'call-1');
  assert.equal(action.name, 'read');
  assert.equal(action.arguments, '{"path":"a.txt"}');
  assert.equal(action.status, 'success');
  assert.deepEqual(action.ref, { host: 'dsh', session_id: 'dsh-1', seq: 3 });
  assert.deepEqual(action.results, [
    { text: 'file body', ref: { host: 'dsh', session_id: 'dsh-1', seq: 4 } }
  ]);

  const byResult = queryHistory('history_action', { host: 'dsh', session_id: 'dsh-1', seq: 4 }, options);
  assert.equal(byResult.ok, true);
  assert.deepEqual(byResult.items[0], action);
  assert.deepEqual(
    queryHistory('history_action', { host: 'dsh', session_id: 'dsh-1', seq: 99 }, options),
    { ok: false, code: 'NOT_FOUND' }
  );

  const literal = queryHistory('history_search', { host: 'dsh', session_id: 'dsh-1', query: '100%' }, options);
  assert.equal(literal.ok, true);
  assert.equal(literal.items.length, 1);
  assert.equal(literal.items[0].kind, 'message');
  assert.equal(literal.items[0].ref.seq, 1);
  assert.equal(literal.items[0].match.ref.seq, 1);
  assert.ok(literal.items[0].match.text.includes('100%'));

  const percentOnly = queryHistory('history_search', { host: 'dsh', session_id: 'dsh-1', query: '%' }, options);
  assert.equal(percentOnly.items.length, 1);
  const resultHit = queryHistory('history_search', { host: 'dsh', session_id: 'dsh-1', query: 'file' }, options);
  assert.equal(resultHit.items.length, 1);
  assert.equal(resultHit.items[0].kind, 'action');
  assert.equal(resultHit.items[0].ref.seq, 3);
  assert.equal(resultHit.items[0].match.ref.seq, 4);
  const none = queryHistory('history_search', { host: 'dsh', session_id: 'dsh-1', query: 'does-not-exist' }, options);
  assert.equal(none.ok, true);
  assert.equal(none.items.length, 0);
  assert.equal(none.next_offset, null);
  assert.deepEqual(none.health, timeline.health);

  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(readdirSync(dir).sort(), beforeFiles);
});

test('Codex prompt, stop, tool success/failure and result lookup', (t) => {
  const base = { project: 'alpha', host: 'codex', session_id: 'codex-1', parent_session_id: null };
  const { dir } = createDb(t, [
    event(base, 1, 'UserPromptSubmit', { prompt: 'run check' }, 7),
    event(base, 2, 'PreToolUse', { tool_use_id: 't1', tool_name: 'Bash', tool_input: { command: 'echo ok' } }, 7),
    event(base, 3, 'PostToolUse', { tool_use_id: 't1', tool_name: 'Bash', tool_input: { command: 'echo ok' }, tool_response: 'ok' }, 7),
    event(base, 4, 'PreToolUse', { tool_use_id: 't2', tool_name: 'Bash', tool_input: { command: 'false' } }, 8),
    event(base, 5, 'PostToolUseFailure', { tool_use_id: 't2', tool_name: 'Bash', tool_input: { command: 'false' }, error: 'boom' }, 8),
    event(base, 6, 'Stop', { last_assistant_message: 'all done' }, 8)
  ]);
  const options = { dataDir: dir, project: 'alpha' };
  const timeline = queryHistory('history_timeline', { host: 'codex', session_id: 'codex-1' }, options);
  assert.equal(timeline.ok, true);
  assert.deepEqual(timeline.items.map((item) => item.kind), ['message', 'action', 'action', 'message']);
  assert.equal(timeline.items[0].role, 'user');
  assert.equal(timeline.items[0].text, 'run check');
  assert.equal(timeline.items[1].name, 'Bash');
  assert.equal(timeline.items[1].status, 'success');
  assert.equal(timeline.items[1].call_id, 't1');
  assert.equal(timeline.items[2].name, 'Bash');
  assert.equal(timeline.items[2].status, 'error');
  assert.equal(timeline.items[2].call_id, 't2');
  assert.equal(timeline.items[3].role, 'assistant');
  assert.equal(timeline.items[3].text, 'all done');

  const failure = queryHistory('history_action', { host: 'codex', session_id: 'codex-1', seq: 5 }, options);
  assert.equal(failure.ok, true);
  assert.equal(failure.items.length, 1);
  assert.equal(failure.items[0].call_id, 't2');
  assert.equal(failure.items[0].status, 'error');
  assert.equal(failure.items[0].ref.seq, 4);
  assert.ok(failure.items[0].results.some((result) => result.ref.seq === 5));

  const search = queryHistory('history_search', { host: 'codex', session_id: 'codex-1', query: 'false' }, options);
  assert.equal(search.ok, true);
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0].kind, 'action');
  assert.equal(search.items[0].ref.seq, 4);
});

test('invalid and unknown arguments are rejected without escaping project scope', (t) => {
  const base = { project: 'alpha', host: 'dsh', session_id: 's1', parent_session_id: null };
  const { dir } = createDb(t, [
    event(base, 1, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] })
  ]);
  const options = { dataDir: dir, project: 'alpha' };
  const bad = [
    ['history_unknown', {}, options],
    ['history_list', { session_id: 's1' }, options],
    ['history_list', { limit: 0 }, options],
    ['history_list', { limit: 101 }, options],
    ['history_list', { limit: 2.5 }, options],
    ['history_list', { offset: -1 }, options],
    ['history_list', { host: 'other' }, options],
    ['history_timeline', { session_id: 's1' }, options],
    ['history_timeline', { host: 'dsh' }, options],
    ['history_timeline', { host: 'dsh', session_id: 's1', query: 'hi' }, options],
    ['history_action', { host: 'dsh', session_id: 's1' }, options],
    ['history_action', { host: 'dsh', session_id: 's1', seq: '1' }, options],
    ['history_action', { host: 'dsh', session_id: 's1', seq: -1 }, options],
    ['history_search', { host: 'dsh', session_id: 's1' }, options],
    ['history_search', { host: 'dsh', session_id: 's1', query: '' }, options],
    ['history_search', { host: 'dsh', session_id: 's1', query: 'hi', project: 'beta' }, options],
    ['history_list', {}, { dataDir: dir, project: '' }],
    ['history_list', {}, { dataDir: dir }],
    ['history_timeline', { host: 'dsh', session_id: 's1' }, { dataDir: dir, project: 42 }]
  ];
  for (const [method, args, opts] of bad) {
    const result = queryHistory(method, args, opts);
    assert.equal(result.ok, false, `${method} should fail`);
    assert.equal(result.code, 'BAD_REQUEST', `${method} code`);
  }
  assert.deepEqual(
    queryHistory('history_timeline', { host: 'codex', session_id: 's1' }, options),
    { ok: false, code: 'NOT_FOUND' }
  );
  assert.deepEqual(
    queryHistory('history_timeline', { host: 'dsh', session_id: 's1' }, { dataDir: dir, project: 'beta' }),
    { ok: false, code: 'NOT_FOUND' }
  );
  assert.deepEqual(
    queryHistory('history_action', { host: 'dsh', session_id: 's1', seq: 1 }, { dataDir: dir, project: 'beta' }),
    { ok: false, code: 'NOT_FOUND' }
  );
});

test('project, host and session filters are exact even with case-insensitive columns', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'residue.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT COLLATE NOCASE NOT NULL,
      host TEXT COLLATE NOCASE NOT NULL,
      session_id TEXT COLLATE NOCASE NOT NULL,
      seq INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      turn INTEGER,
      step INTEGER,
      payload TEXT NOT NULL
    )
  `);
  const insert = db.prepare(`
    INSERT INTO events (project, host, session_id, seq, event_type, turn, step, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const payload = JSON.stringify({ source: { kind: 'user' }, content: [{ type: 'text', text: 'secret' }] });
  insert.run('Alpha', 'dsh', 'Session-1', 1, 'user/message', 1, null, payload);
  insert.run('Beta', 'DSH', 'Other', 1, 'user/message', 1, null, payload);
  insert.run('Gamma', 'dsh', 'Case', 1, 'user/message', 1, null, payload);
  db.close();

  assert.deepEqual(
    queryHistory('history_list', {}, { dataDir: dir, project: 'alpha' }),
    { ok: true, project: 'alpha', items: [], next_offset: null, truncated: false }
  );
  assert.deepEqual(
    queryHistory('history_timeline', { host: 'dsh', session_id: 'Other' }, { dataDir: dir, project: 'Beta' }),
    { ok: false, code: 'NOT_FOUND' }
  );
  assert.deepEqual(
    queryHistory('history_timeline', { host: 'dsh', session_id: 'case' }, { dataDir: dir, project: 'Gamma' }),
    { ok: false, code: 'NOT_FOUND' }
  );
  const exact = queryHistory(
    'history_timeline',
    { host: 'dsh', session_id: 'Session-1' },
    { dataDir: dir, project: 'Alpha' }
  );
  assert.equal(exact.ok, true);
  assert.equal(exact.items.length, 1);
  assert.equal(exact.items[0].text, 'secret');
});

test('session row cap returns TOO_LARGE while list remains summary-only', (t) => {
  const payload = JSON.stringify({ message: { content: [{ type: 'text', text: 'x' }] } });
  const rows = [];
  for (let index = 1; index <= 10001; index += 1) {
    rows.push({
      project: 'alpha',
      host: 'dsh',
      session_id: 'too-many',
      seq: index,
      event_type: 'assistant/message',
      turn: 1,
      step: null,
      payload,
      parent_session_id: null
    });
  }
  const { dir } = createDb(t, rows);
  const options = { dataDir: dir, project: 'alpha' };
  const list = queryHistory('history_list', {}, options);
  assert.equal(list.ok, true);
  assert.equal(list.items.length, 1);
  assert.deepEqual(list.items[0], {
    project: 'alpha',
    host: 'dsh',
    session_id: 'too-many',
    parent_session_id: null,
    event_count: 10001,
    first_seq: 1,
    last_seq: 10001
  });
  assert.deepEqual(
    queryHistory('history_timeline', { host: 'dsh', session_id: 'too-many' }, options),
    { ok: false, code: 'TOO_LARGE' }
  );
});

test('oversized session payload returns TOO_LARGE', (t) => {
  const huge = 'z'.repeat(16 * 1024 * 1024 + 100);
  const { dir } = createDb(t, [{
    project: 'alpha',
    host: 'dsh',
    session_id: 'too-big',
    seq: 1,
    event_type: 'user/message',
    turn: 1,
    step: null,
    payload: { source: { kind: 'user' }, content: [{ type: 'text', text: huge }] },
    parent_session_id: null
  }]);
  const options = { dataDir: dir, project: 'alpha' };
  const list = queryHistory('history_list', {}, options);
  assert.equal(list.ok, true);
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].event_count, 1);
  assert.deepEqual(
    queryHistory('history_timeline', { host: 'dsh', session_id: 'too-big' }, options),
    { ok: false, code: 'TOO_LARGE' }
  );
});

test('responses stay within 32 KiB, truncate oversized items, and paginate forward', (t) => {
  const base = { project: 'alpha', host: 'dsh', session_id: 'large', parent_session_id: null };
  const { dir } = createDb(t, [
    event(base, 1, 'user/message', {
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'A'.repeat(1000000) }]
    }),
    event(base, 2, 'assistant/message', { message: { content: [{ type: 'text', text: 'tail' }] } })
  ]);
  const options = { dataDir: dir, project: 'alpha' };
  const first = queryHistory('history_timeline', { host: 'dsh', session_id: 'large', limit: 20 }, options);
  assert.equal(first.ok, true);
  assert.equal(first.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(first), 'utf8') <= 32 * 1024);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].kind, 'message');
  assert.equal(first.items[0].ref.seq, 1);
  assert.equal(first.items[0].truncated, true);
  assert.ok(first.items[0].text.length > 0);
  assert.ok(first.items[0].text.length < 1000000);
  assert.equal(first.next_offset, 1);

  const second = queryHistory('history_timeline', { host: 'dsh', session_id: 'large', offset: 1 }, options);
  assert.equal(second.ok, true);
  assert.equal(second.truncated, false);
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].text, 'tail');
  assert.equal(second.next_offset, null);
});

test('large result sets paginate forward within 32 KiB', (t) => {
  const base = { project: 'alpha', host: 'dsh', session_id: 'many', parent_session_id: null };
  const rows = [];
  for (let index = 1; index <= 100; index += 1) {
    rows.push(event(base, index, 'assistant/message', {
      message: { content: [{ type: 'text', text: String(index).padStart(3, '0') + ':' + 'B'.repeat(4096) }] }
    }));
  }
  const { dir } = createDb(t, rows);
  const options = { dataDir: dir, project: 'alpha' };
  let offset = 0;
  let seen = 0;
  let pages = 0;
  while (true) {
    const page = queryHistory('history_timeline', { host: 'dsh', session_id: 'many', offset, limit: 100 }, options);
    assert.equal(page.ok, true);
    assert.ok(Buffer.byteLength(JSON.stringify(page), 'utf8') <= 32 * 1024);
    assert.ok(page.items.length > 0);
    seen += page.items.length;
    pages += 1;
    assert.ok(pages <= 101);
    if (page.next_offset === null) {
      assert.equal(seen, 100);
      break;
    }
    assert.ok(page.next_offset > offset);
    assert.equal(page.truncated, true);
    offset = page.next_offset;
  }
  assert.ok(pages > 1);
});

test('real openResidueStore residue_events table works for all history queries and excludes truncated payload prefixes', (t) => {
  const dir = tempDir(t);
  const store = openResidueStore({ dataDir: dir });
  try {
    const base = {
      project: 'alpha',
      host: 'dsh',
      session_id: 'real-1',
      parent_session_id: 'root-0',
      turn: 1,
    };
    store.appendEvents([
      {
        ...base,
        seq: 1,
        event_type: 'user/message',
        payload: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hello real store' }] },
      },
      {
        ...base,
        seq: 2,
        event_type: 'tool/call',
        payload: { callId: 'call-real', name: 'read', arguments: '{"path":"readme.md"}' },
      },
      {
        ...base,
        seq: 3,
        event_type: 'tool/result',
        payload: {
          message: {
            toolCallId: 'call-real',
            content: [{ type: 'text', text: 'real payload result' }],
            isError: false,
          },
        },
      },
      {
        ...base,
        seq: 4,
        event_type: 'assistant/message',
        payload: { message: { content: [{ type: 'text', text: 'real assistant reply' }] } },
      },
      {
        project: 'beta',
        host: 'dsh',
        session_id: 'beta-1',
        seq: 1,
        event_type: 'user/message',
        payload: { source: { kind: 'user' }, content: [{ type: 'text', text: 'other project' }] },
      },
    ]);
    store.appendEvents(
      [
        {
          ...base,
          seq: 5,
          event_type: 'user/message',
          payload: {
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'TRUNCATED_PREFIX_MARKER ' + 'X'.repeat(200) }],
          },
        },
      ],
      { maxPayloadBytes: 64 }
    );
    const stored = store.readSession({ host: 'dsh', session_id: 'real-1', fromSeq: 5, limit: 1 });
    assert.equal(stored.length, 1);
    assert.equal(stored[0].truncated, true);
    assert.equal(stored[0].payload.__lavatory_truncated__, true);
  } finally {
    store.close();
  }

  const options = { dataDir: dir, project: 'alpha' };

  const list = queryHistory('history_list', {}, options);
  assert.equal(list.ok, true);
  assert.equal(list.truncated, false);
  assert.equal(list.next_offset, null);
  assert.deepEqual(list.items, [
    {
      project: 'alpha',
      host: 'dsh',
      session_id: 'real-1',
      parent_session_id: 'root-0',
      event_count: 5,
      first_seq: 1,
      last_seq: 5,
    },
  ]);

  const expectedHealth = {
    gaps: [],
    truncated: [5],
    duplicates: [],
    conflicts: [],
    out_of_order: false,
    unmatched: [],
  };

  const timeline = queryHistory('history_timeline', { host: 'dsh', session_id: 'real-1' }, options);
  assert.equal(timeline.ok, true);
  assert.equal(timeline.truncated, false);
  assert.deepEqual(timeline.health, expectedHealth);
  assert.equal(timeline.items.length, 3);
  assert.deepEqual(timeline.items.map((item) => [item.kind, item.ref.seq]), [
    ['message', 1],
    ['action', 2],
    ['message', 4],
  ]);
  assert.equal(
    timeline.items.some((item) => typeof item.text === 'string' && item.text.includes('TRUNCATED_PREFIX_MARKER')),
    false
  );

  const byCall = queryHistory('history_action', { host: 'dsh', session_id: 'real-1', seq: 2 }, options);
  assert.equal(byCall.ok, true);
  assert.deepEqual(byCall.health, expectedHealth);
  assert.equal(byCall.items.length, 1);
  assert.equal(byCall.items[0].call_id, 'call-real');
  assert.equal(byCall.items[0].name, 'read');
  assert.equal(byCall.items[0].status, 'success');
  assert.deepEqual(byCall.items[0].ref, { host: 'dsh', session_id: 'real-1', seq: 2 });
  assert.deepEqual(byCall.items[0].results, [
    { text: 'real payload result', ref: { host: 'dsh', session_id: 'real-1', seq: 3 } },
  ]);

  const byResult = queryHistory('history_action', { host: 'dsh', session_id: 'real-1', seq: 3 }, options);
  assert.equal(byResult.ok, true);
  assert.deepEqual(byResult.health, expectedHealth);
  assert.deepEqual(byResult.items, byCall.items);

  const searchHit = queryHistory(
    'history_search',
    { host: 'dsh', session_id: 'real-1', query: 'real payload' },
    options
  );
  assert.equal(searchHit.ok, true);
  assert.deepEqual(searchHit.health, expectedHealth);
  assert.equal(searchHit.items.length, 1);
  assert.equal(searchHit.items[0].kind, 'action');
  assert.equal(searchHit.items[0].ref.seq, 2);
  assert.equal(searchHit.items[0].match.ref.seq, 3);

  const searchTruncated = queryHistory(
    'history_search',
    { host: 'dsh', session_id: 'real-1', query: 'TRUNCATED_PREFIX_MARKER' },
    options
  );
  assert.equal(searchTruncated.ok, true);
  assert.deepEqual(searchTruncated.health, expectedHealth);
  assert.deepEqual(searchTruncated.items, []);
  assert.equal(searchTruncated.next_offset, null);
});
