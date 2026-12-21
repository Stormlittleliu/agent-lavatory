import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { searchHistory } from '../src/history/history-search.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';

const tempDir = () => mkdtempSync(path.join(os.tmpdir(), 'history-search-'));

test('missing db returns empty success', () => {
  const dataDir = tempDir();
  try {
    assert.deepEqual(searchHistory({ query: 'hi' }, { dataDir, project: 'alpha' }), { ok: true, project: 'alpha', items: [], next_offset: null, truncated: false });
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('validates inputs', () => {
  const dataDir = tempDir();
  try {
    assert.equal(searchHistory({ query: '' }, { dataDir, project: 'alpha' }).code, 'INVALID_INPUT');
    assert.equal(searchHistory({ query: 'x' }, { dataDir, project: 'Alpha' }).code, 'INVALID_INPUT');
    assert.equal(searchHistory({ query: 'x', host: 'bad' }, { dataDir, project: 'alpha' }).code, 'INVALID_INPUT');
    assert.equal(searchHistory({ query: 'x', session_id: 's' }, { dataDir, project: 'alpha' }).code, 'INVALID_INPUT');
    assert.equal(searchHistory({ query: 'x', limit: 0 }, { dataDir, project: 'alpha' }).code, 'INVALID_INPUT');
    assert.equal(searchHistory({ query: 'x', since: 10, until: 5 }, { dataDir, project: 'alpha' }).code, 'INVALID_INPUT');
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('searches projected messages and tool calls/results', () => {
  const dataDir = tempDir();
  try {
    const store = openResidueStore({ dataDir });
    store.appendEvents([
      { host: 'codex', session_id: 's', seq: 1, project: 'alpha', event_type: 'UserPromptSubmit', payload: { prompt: 'needle user' } },
      { host: 'codex', session_id: 's', seq: 2, project: 'alpha', event_type: 'Stop', payload: { last_assistant_message: 'needle assistant' } },
      { host: 'codex', session_id: 's', seq: 3, project: 'alpha', event_type: 'PreToolUse', payload: { tool_use_id: 'c1', tool_name: 'lookup', tool_input: { q: 'needle' } } },
      { host: 'codex', session_id: 's', seq: 4, project: 'alpha', event_type: 'PostToolUse', payload: { tool_use_id: 'c1', tool_name: 'lookup', tool_response: 'needle result' } },
      { host: 'codex', session_id: 's', seq: 5, project: 'alpha', event_type: 'UserPromptSubmit', payload: { prompt: 'plain', hidden: 'hidden-only' } },
    ]);
    store.close();
    const all = searchHistory({ query: 'needle' }, { dataDir, project: 'alpha' });
    assert.equal(all.ok, true);
    assert.equal(all.items.length, 4);
    assert.ok(all.items.every((item) => item.preview.length <= 200));
    for (const seq of [1, 2, 3, 4]) {
      assert.ok(all.items.some((item) => item.ref.seq === seq), `missing seq ${seq}`);
    }
    assert.equal(all.items.find((item) => item.ref.seq === 1).kind, 'user');
    assert.equal(all.items.find((item) => item.ref.seq === 2).kind, 'assistant');
    assert.equal(all.items.find((item) => item.ref.seq === 3).kind, 'action');
    assert.equal(all.items.find((item) => item.ref.seq === 4).kind, 'action');
    assert.deepEqual(searchHistory({ query: 'hidden-only' }, { dataDir, project: 'alpha' }).items, []);
    const page1 = searchHistory({ query: 'needle', limit: 2 }, { dataDir, project: 'alpha' });
    assert.equal(page1.items.length, 2);
    assert.equal(page1.next_offset, 2);
    assert.equal(page1.truncated, true);
    const page2 = searchHistory({ query: 'needle', offset: 2, limit: 2 }, { dataDir, project: 'alpha' });
    assert.equal(page2.items.length, 2);
    assert.equal(page2.next_offset, null);
    assert.equal(page2.truncated, false);
    const actions = searchHistory({ query: 'needle', kind: 'action' }, { dataDir, project: 'alpha' });
    assert.deepEqual(actions.items.map((item) => item.ref.seq).sort((a, b) => a - b), [3, 4]);
    assert.equal(searchHistory({ query: 'needle', host: 'codex', session_id: 's' }, { dataDir, project: 'alpha' }).items.length, 4);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('rejects NUL and unpaired UTF-16 surrogates in query while allowing valid surrogate pairs', () => {
  const dataDir = tempDir();
  try {
    assert.deepEqual(searchHistory({ query: 'a\u0000b' }, { dataDir, project: 'alpha' }), { ok: false, code: 'INVALID_INPUT' });
    assert.deepEqual(searchHistory({ query: '\u0000' }, { dataDir, project: 'alpha' }), { ok: false, code: 'INVALID_INPUT' });
    assert.deepEqual(searchHistory({ query: 'bad\ud800high' }, { dataDir, project: 'alpha' }), { ok: false, code: 'INVALID_INPUT' });
    assert.deepEqual(searchHistory({ query: 'bad\udc00low' }, { dataDir, project: 'alpha' }), { ok: false, code: 'INVALID_INPUT' });
    assert.deepEqual(searchHistory({ query: '\ud800' }, { dataDir, project: 'alpha' }), { ok: false, code: 'INVALID_INPUT' });
    assert.equal(searchHistory({ query: '🔍' }, { dataDir, project: 'alpha' }).ok, true);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('filters by since and until inclusive bounds', () => {
  const dataDir = tempDir();
  try {
    const store = openResidueStore({ dataDir });
    store.appendEvents([
      { host: 'codex', session_id: 't', seq: 1, project: 'alpha', event_type: 'UserPromptSubmit', occurred_at: 1000, payload: { prompt: 'timed hit 1' } },
      { host: 'codex', session_id: 't', seq: 2, project: 'alpha', event_type: 'UserPromptSubmit', occurred_at: 2000, payload: { prompt: 'timed hit 2' } },
      { host: 'codex', session_id: 't', seq: 3, project: 'alpha', event_type: 'UserPromptSubmit', occurred_at: 3000, payload: { prompt: 'timed hit 3' } },
    ]);
    store.close();
    const from2000 = searchHistory({ query: 'timed hit', since: 2000 }, { dataDir, project: 'alpha' });
    assert.equal(from2000.ok, true);
    assert.deepEqual(from2000.items.map((item) => item.ref.seq), [3, 2]);
    const until2000 = searchHistory({ query: 'timed hit', until: 2000 }, { dataDir, project: 'alpha' });
    assert.equal(until2000.ok, true);
    assert.deepEqual(until2000.items.map((item) => item.ref.seq), [2, 1]);
    const mid = searchHistory({ query: 'timed hit', since: 1500, until: 2500 }, { dataDir, project: 'alpha' });
    assert.equal(mid.ok, true);
    assert.deepEqual(mid.items.map((item) => item.ref.seq), [2]);
    const empty = searchHistory({ query: 'timed hit', since: 4000 }, { dataDir, project: 'alpha' });
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.items, []);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('accepts antigravity host and enforces project isolation', () => {
  const dataDir = tempDir();
  try {
    const store = openResidueStore({ dataDir });
    store.appendEvents([
      { host: 'codex', session_id: 'a1', seq: 1, project: 'alpha', event_type: 'UserPromptSubmit', payload: { prompt: 'shared-token alpha' } },
      { host: 'codex', session_id: 'b1', seq: 1, project: 'beta', event_type: 'UserPromptSubmit', payload: { prompt: 'shared-token beta' } },
      { host: 'antigravity', session_id: 'ag1', seq: 1, project: 'alpha', event_type: 'agent_event', payload: { text: 'shared-token ag' } },
    ]);
    store.close();
    const ag = searchHistory({ query: 'shared-token', host: 'antigravity' }, { dataDir, project: 'alpha' });
    assert.equal(ag.ok, true);
    assert.equal(ag.project, 'alpha');
    assert.ok(Array.isArray(ag.items));
    const alpha = searchHistory({ query: 'shared-token' }, { dataDir, project: 'alpha' });
    assert.equal(alpha.ok, true);
    assert.ok(alpha.items.some((item) => item.ref.session_id === 'a1'));
    assert.ok(alpha.items.every((item) => item.ref.session_id !== 'b1'));
    const beta = searchHistory({ query: 'shared-token' }, { dataDir, project: 'beta' });
    assert.equal(beta.ok, true);
    assert.deepEqual(beta.items.map((item) => item.ref.session_id), ['b1']);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('accepts claude host and searches projected user, assistant, and action events', () => {
  const dataDir = tempDir();
  try {
    const store = openResidueStore({ dataDir });
    store.appendEvents([
      { host: 'claude', session_id: 'c1', seq: 1, project: 'alpha', event_type: 'UserPromptSubmit', payload: { prompt: 'claude-needle prompt' } },
      { host: 'claude', session_id: 'c1', seq: 2, project: 'alpha', event_type: 'PreToolUse', payload: { tool_use_id: 'tu1', tool_name: 'Bash', tool_input: { cmd: 'echo claude-needle' } } },
      { host: 'claude', session_id: 'c1', seq: 3, project: 'alpha', event_type: 'PostToolUse', payload: { tool_use_id: 'tu1', tool_name: 'Bash', tool_response: 'claude-needle output' } },
      { host: 'claude', session_id: 'c1', seq: 4, project: 'alpha', event_type: 'Stop', payload: { last_assistant_message: 'claude-needle answer' } },
      { host: 'claude', session_id: 'c2', seq: 1, project: 'beta', event_type: 'UserPromptSubmit', payload: { prompt: 'claude-needle beta' } },
    ]);
    store.close();
    const res = searchHistory({ query: 'claude-needle', host: 'claude' }, { dataDir, project: 'alpha' });
    assert.equal(res.ok, true);
    assert.equal(res.project, 'alpha');
    assert.equal(res.items.length, 4);
    assert.equal(res.items.find((item) => item.ref.seq === 1).kind, 'user');
    assert.equal(res.items.find((item) => item.ref.seq === 2).kind, 'action');
    assert.equal(res.items.find((item) => item.ref.seq === 3).kind, 'action');
    assert.equal(res.items.find((item) => item.ref.seq === 4).kind, 'assistant');
    assert.ok(res.items.every((item) => item.ref.host === 'claude' && item.ref.session_id === 'c1'));
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});
