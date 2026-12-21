import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeResidueEvent,
  prepareResiduePayload,
  RESIDUE_HOSTS,
  RESIDUE_SCHEMA_VERSION,
} from '../src/capture/residue-schema.mjs';

test('normalizes a v1 envelope with mechanical defaults', () => {
  const event = normalizeResidueEvent(
    {
      host: 'codex',
      project: 'codex-4b62d99a196d48bcf26d06187498cad7',
      session_id: 's1',
      event_type: 'UserPromptSubmit',
      turn: 't1',
      occurred_at: '2026-12-16T12:00:00.000Z',
      cwd: 'E:/example',
      payload: { prompt: 'hello' },
    },
    { now: 1797420000000 },
  );
  assert.equal(event.schema_version, RESIDUE_SCHEMA_VERSION);
  assert.equal(event.seq, null);
  assert.equal(event.turn, 't1');
  assert.equal(event.occurred_at, Date.parse('2026-12-16T12:00:00.000Z'));
  assert.equal(event.captured_at, 1797420000000);
  assert.deepEqual(event.payload, { prompt: 'hello' });
  assert.equal(event.truncated, false);
  assert.deepEqual(event.redactions, []);
});

test('redacts deterministic secret patterns recursively and removes raw secrets', () => {
  const rawSecret = 'sk-abc123456789';
  const payload = {
    prompt: `use ${rawSecret} and Bearer abcdefgh12345678`,
    nested: [{ token: 'ghp_abcdefgh12345678' }],
  };
  const first = prepareResiduePayload(payload);
  const second = prepareResiduePayload(payload);
  assert.equal(first.json, second.json);
  assert.equal(first.sha256, second.sha256);
  assert.equal(first.json.includes(rawSecret), false);
  assert.equal(first.json.includes('abcdefgh12345678'), false);
  assert.equal(first.json.includes('ghp_abcdefgh12345678'), false);
  assert.match(first.value.prompt, /\[REDACTED:openai-key\]/);
  assert.match(first.value.prompt, /Bearer \[REDACTED:bearer\]/);
  assert.deepEqual(first.redactions, ['bearer', 'github-token', 'openai-key']);
});

test('oversized payloads produce a valid bounded JSON marker', () => {
  const prepared = prepareResiduePayload({ text: 'x'.repeat(500) }, { maxPayloadBytes: 64 });
  assert.equal(prepared.truncated, true);
  assert.ok(prepared.original_bytes > 500);
  assert.equal(prepared.value.__lavatory_truncated__, true);
  assert.equal(prepared.value.original_bytes, prepared.original_bytes);
  assert.equal(JSON.parse(prepared.json).__lavatory_truncated__, true);
  assert.ok(Buffer.byteLength(prepared.value.text_prefix, 'utf8') <= 64);
});

test('rejects invalid envelope fields and non-JSON payloads', () => {
  const valid = { host: 'dsh', session_id: 's', event_type: 'turn/start' };
  assert.throws(() => normalizeResidueEvent({ ...valid, host: 'other' }), /host/);
  assert.throws(() => normalizeResidueEvent({ ...valid, session_id: '' }), /session_id/);
  assert.throws(() => normalizeResidueEvent({ ...valid, event_type: '' }), /event_type/);
  assert.throws(() => normalizeResidueEvent({ ...valid, seq: -1 }), /seq/);
  assert.throws(() => normalizeResidueEvent({ ...valid, seq: 1.2 }), /seq/);
  assert.throws(() => normalizeResidueEvent({ ...valid, project: 'Bad Project' }), /project/);
  assert.throws(() => normalizeResidueEvent({ ...valid, payload: { n: 1n } }), /JSON/);
  const circular = {};
  circular.self = circular;
  assert.throws(() => normalizeResidueEvent({ ...valid, payload: circular }), /JSON/);
  const nul = { ...valid, payload: { bad: 'a\u0000b' } };
  assert.doesNotThrow(() => normalizeResidueEvent(nul));
});

test('accepts antigravity host in RESIDUE_HOSTS and normalizeResidueEvent while rejecting unknown hosts', () => {
  assert.equal(RESIDUE_HOSTS.includes('antigravity'), true);
  const event = normalizeResidueEvent(
    {
      host: 'antigravity',
      project: 'demo-project',
      session_id: 'ag-sess-1',
      event_type: 'PreInvocation',
      payload: { invocationNum: 0, initialNumSteps: 1, lastUserInput: 'hello' },
    },
    { now: 1797420000000 },
  );
  assert.equal(event.host, 'antigravity');
  assert.equal(event.session_id, 'ag-sess-1');
  assert.equal(event.event_type, 'PreInvocation');
  assert.deepEqual(event.payload, { invocationNum: 0, initialNumSteps: 1, lastUserInput: 'hello' });
  assert.throws(
    () => normalizeResidueEvent({ host: 'evil', session_id: 's', event_type: 'Stop' }),
    /host/,
  );
});

test('accepts claude host in RESIDUE_HOSTS and normalizeResidueEvent', () => {
  assert.equal(RESIDUE_HOSTS.includes('claude'), true);
  const event = normalizeResidueEvent(
    {
      host: 'claude',
      project: 'demo-project',
      session_id: 'claude-sess-1',
      event_type: 'UserPromptSubmit',
      payload: { prompt: 'hello claude' },
    },
    { now: 1797420000000 },
  );
  assert.equal(event.host, 'claude');
  assert.equal(event.session_id, 'claude-sess-1');
  assert.equal(event.event_type, 'UserPromptSubmit');
  assert.deepEqual(event.payload, { prompt: 'hello claude' });
});

test('normalizes delegation and cwd fields: empty strings become null, valid strings are preserved, invalid values throw', () => {
  const base = { host: 'codex', session_id: 'child-1', event_type: 'SessionStart' };

  const defaulted = normalizeResidueEvent(base, { now: 1797420000000 });
  assert.equal(defaulted.parent_session_id, null);
  assert.equal(defaulted.agent_id, null);
  assert.equal(defaulted.agent_path, null);
  assert.equal(defaulted.cwd, null);

  const emptyStrings = normalizeResidueEvent(
    { ...base, parent_session_id: '', agent_id: '', agent_path: '', cwd: '' },
    { now: 1797420000000 },
  );
  assert.equal(emptyStrings.parent_session_id, null);
  assert.equal(emptyStrings.agent_id, null);
  assert.equal(emptyStrings.agent_path, null);
  assert.equal(emptyStrings.cwd, null);

  const populated = normalizeResidueEvent(
    {
      ...base,
      parent_session_id: 'parent-0',
      agent_id: 'agent-1',
      agent_path: '/root/worker',
      cwd: 'E:/repo',
    },
    { now: 1797420000000 },
  );
  assert.equal(populated.parent_session_id, 'parent-0');
  assert.equal(populated.agent_id, 'agent-1');
  assert.equal(populated.agent_path, '/root/worker');
  assert.equal(populated.cwd, 'E:/repo');

  assert.throws(
    () => normalizeResidueEvent({ ...base, parent_session_id: 123 }),
    /parent_session_id/,
  );
  assert.throws(
    () => normalizeResidueEvent({ ...base, parent_session_id: 'bad\u0000id' }),
    /parent_session_id/,
  );
  assert.throws(
    () => normalizeResidueEvent({ ...base, agent_id: 'bad\uD800id' }),
    /agent_id/,
  );
});
