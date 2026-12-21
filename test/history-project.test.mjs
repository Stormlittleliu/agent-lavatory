import test from 'node:test';
import assert from 'node:assert/strict';
import { projectSession } from '../src/history/history-project.mjs';
const P = 'test-project', S = 'sess-1', PAR = 'parent-1';
function row(seq, event_type, payload, extra = {}, host = 'dsh') {
  return { project: P, host, session_id: S, parent_session_id: PAR, seq, event_type, turn: null, step: seq, payload, ...extra };
}
const codex = (seq, type, payload, extra = {}) => row(seq, type, payload, extra, 'codex');
const ag = (seq, type, payload, extra = {}) => row(seq, type, payload, extra, 'antigravity');
const claude = (seq, type, payload, extra = {}) => row(seq, type, payload, extra, 'claude');
const ref = (seq, host = 'dsh') => ({ host, session_id: S, seq });
const userPayload = (text) => ({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
test('health: gaps, duplicates, conflicts, truncation, order and turns', () => {
  const events = [row(1, 'mystery', { v: 1 }, { turn: 1 }), row(1, 'mystery', { v: 1 }, { turn: 1 }), row(3, 'mystery', { v: 3 }, { turn: 1 }), row(4, 'mystery', { v: 4 }, { turn: 2 }), row(4, 'mystery', { v: 5 }, { turn: 2 }), row(7, 'mystery', { v: 7 }, { turn: 2, truncated: true }), row(5, 'mystery', { v: 5 }, { turn: 2 })];
  const r = projectSession(events);
  assert.deepEqual(r.summary, { project: P, host: 'dsh', session_id: S, parent_session_id: PAR, event_count: 5, first_seq: 1, last_seq: 7, subagents: [] });
  assert.deepEqual(r.turns, [{ turn: 1, first_seq: 1, last_seq: 3 }, { turn: 2, first_seq: 5, last_seq: 7 }]);
  assert.deepEqual(r.messages, []); assert.deepEqual(r.actions, []);
  assert.deepEqual(r.health, { gaps: [{ from: 2, to: 2 }, { from: 6, to: 6 }], truncated: [7], duplicates: [1, 4], conflicts: [4], out_of_order: true, unmatched: [] });
});
test('DSH messages and explicit turn boundaries', () => {
  const events = [
    row(1, 'user/message', userPayload('before')),
    row(2, 'turn/start', { turn: 1 }, { turn: 1 }),
    row(3, 'user/message', userPayload('hello')),
    row(4, 'user/message', { source: { kind: 'assistant' }, content: [{ type: 'text', text: 'ignored' }] }),
    row(5, 'assistant/message', { message: { content: [{ type: 'text', text: 'world' }] } }),
    row(6, 'turn/end', {}),
    row(7, 'user/message', userPayload('after')),
  ];
  const r = projectSession(events);
  assert.deepEqual(r.messages, [
    { turn: null, role: 'user', text: 'before', ref: ref(1) },
    { turn: 1, role: 'user', text: 'hello', ref: ref(3) },
    { turn: 1, role: 'assistant', text: 'world', ref: ref(5) },
    { turn: null, role: 'user', text: 'after', ref: ref(7) },
  ]);
  assert.deepEqual(r.turns, [{ turn: 1, first_seq: 2, last_seq: 6 }]);
  assert.deepEqual(r.actions, []);
});
test('conflicting same-seq rows are not used for inference', () => {
  const r = projectSession([row(1, 'user/message', userPayload('A'), { turn: 1 }), row(1, 'user/message', userPayload('B'), { turn: 1 })]);
  assert.deepEqual(r.messages, []); assert.deepEqual(r.turns, []);
  assert.deepEqual(r.health.duplicates, [1]);
  assert.deepEqual(r.health.conflicts, [1]);
  assert.equal(r.summary.event_count, 1);
});
test('DSH tool pairing: parallel, multiple results, errors, orphans, ambiguity and missing ids', () => {
  const events = [
    row(1, 'tool/call', { callId: 'c1', name: 'read', arguments: '{"path":"a"}' }, { turn: 1 }),
    row(2, 'tool/call', { callId: 'c2', name: 'run', arguments: '{"cmd":"ls"}' }, { turn: 1 }),
    row(3, 'tool/result', { message: { toolCallId: 'c2', content: 'out', isError: false } }, { turn: 1 }),
    row(4, 'tool/result', { message: { source: { callId: 'c1' }, content: 'boom', isError: true } }, { turn: 1 }),
    row(5, 'tool/result', { message: { toolCallId: 'c2', content: 'more', isError: false }, meta: { callId: 'c2' } }, { turn: 1 }),
    row(6, 'tool/result', { message: { toolCallId: 'orphan', content: 'lost', isError: true } }, { turn: 1 }),
    row(7, 'tool/call', { callId: 'dup', name: 'x', arguments: '{}' }, { turn: 1 }),
    row(8, 'tool/call', { callId: 'dup', name: 'y', arguments: '{}' }, { turn: 1 }),
    row(9, 'tool/result', { message: { toolCallId: 'dup', content: 'ambiguous', isError: false } }, { turn: 1 }),
    row(10, 'tool/call', { name: 'noid', arguments: '{}' }, { turn: 1 }),
    row(11, 'tool/result', { message: { content: 'noid-result', isError: false } }, { turn: 1 }),
  ];
  const r = projectSession(events);
  assert.deepEqual(r.actions.map((a) => [a.ref.seq, a.call_id, a.name, a.arguments, a.status, a.results.map((x) => x.ref.seq)]), [
    [1, 'c1', 'read', '{"path":"a"}', 'error', [4]],
    [2, 'c2', 'run', '{"cmd":"ls"}', 'success', [3, 5]],
    [6, 'orphan', null, '', 'error', [6]],
    [7, 'dup', 'x', '{}', 'unknown', []],
    [8, 'dup', 'y', '{}', 'unknown', []],
    [10, null, 'noid', '{}', 'unknown', []],
    [11, null, null, '', 'success', [11]],
  ]);
  assert.deepEqual(r.actions[1].results.map((x) => x.text), ['out', 'more']);
  assert.equal(r.actions[0].results[0].text, 'boom');
  assert.equal(r.actions[2].results[0].text, 'lost');
  assert.deepEqual(r.health.unmatched, [6, 9, 10, 11]);
  assert.deepEqual(r.turns, [{ turn: 1, first_seq: 1, last_seq: 11 }]);
});
test('Codex messages and tool hooks; Stop does not assert success', () => {
  const events = [
    codex(1, 'UserPromptSubmit', { prompt: 'do it' }, { turn: 1 }),
    codex(2, 'PreToolUse', { tool_use_id: 't1', tool_name: 'shell', tool_input: { command: 'echo hi' } }, { turn: 1 }),
    codex(3, 'PostToolUse', { tool_use_id: 't1', tool_response: 'hi' }, { turn: 1 }),
    codex(4, 'PreToolUse', { tool_use_id: 't2', tool_name: 'fail', tool_input: { x: 1 } }, { turn: 1 }),
    codex(5, 'PostToolUseFailure', { tool_use_id: 't2', error: 'boom' }, { turn: 1 }),
    codex(6, 'PreToolUse', { tool_use_id: 't3', tool_name: 'slow', tool_input: {} }, { turn: 1 }),
    codex(7, 'PostToolUseFailure', { tool_use_id: 't3', error: 'cancelled' }, { turn: 1 }),
    codex(8, 'Stop', { last_assistant_message: 'done' }, { turn: 1 }),
  ];
  const r = projectSession(events);
  assert.deepEqual(r.messages, [
    { turn: 1, role: 'user', text: 'do it', ref: ref(1, 'codex') },
    { turn: 1, role: 'assistant', text: 'done', ref: ref(8, 'codex') },
  ]);
  assert.deepEqual(r.actions.map((a) => [a.call_id, a.name, a.arguments, a.status, a.results.map((x) => [x.text, x.ref.seq])]), [
    ['t1', 'shell', '{"command":"echo hi"}', 'success', [['hi', 3]]],
    ['t2', 'fail', '{"x":1}', 'error', [['boom', 5]]],
    ['t3', 'slow', '{}', 'cancelled', [['cancelled', 7]]],
  ]);
  assert.deepEqual(r.health.unmatched, []);
  assert.deepEqual(r.turns, [{ turn: 1, first_seq: 1, last_seq: 8 }]);
});
test('truncated payload prefix is not read', () => {
  const r = projectSession([codex(1, 'UserPromptSubmit', { truncated: true, prefix: 'secret', prompt: 'secret' })]);
  assert.deepEqual(r.messages, []); assert.deepEqual(r.actions, []); assert.deepEqual(r.turns, []);
  assert.deepEqual(r.health.truncated, [1]);
  assert.equal(r.summary.event_count, 1);
});
test('rejects empty input and mixed identities', () => {
  assert.throws(() => projectSession([]), /non-empty/);
  assert.throws(() => projectSession(null), /non-empty/);
  assert.throws(() => projectSession([row(1, 'mystery', {}), codex(2, 'mystery', {})]), /mixed/);
  const other = row(3, 'mystery', {});
  other.session_id = 'other-session';
  assert.throws(() => projectSession([row(1, 'mystery', {}), other]), /mixed/);
});
test('pairing rejects explicit metadata conflicts, id conflicts, and pairs only a unique match', () => {
  const events = [
    row(1, 'tool/call', { callId: 'x', name: 'read', arguments: '{}' }, { turn: 1, agent_id: 'a' }),
    row(2, 'tool/result', { message: { toolCallId: 'x', content: 'no', isError: false } }, { turn: 2, agent_id: 'a' }),
    row(3, 'tool/call', { callId: 'y', name: 'read', arguments: '{}' }, { turn: 1, agent_id: 'a' }),
    row(4, 'tool/result', { message: { toolCallId: 'y', content: 'no', isError: false } }, { turn: 1, agent_id: 'b' }),
    row(5, 'tool/call', { callId: 'z', name: 'read', arguments: '{}' }, { turn: 1 }),
    row(6, 'tool/result', { message: { toolCallId: 'z', source: { callId: 'other' }, content: 'no', isError: false } }, { turn: 1 }),
    row(7, 'tool/call', { callId: 'u', name: 'one', arguments: '{}' }, { turn: 1 }),
    row(8, 'tool/call', { callId: 'u', name: 'two', arguments: '{}' }, { turn: 2 }),
    row(9, 'tool/result', { message: { toolCallId: 'u', content: 'yes', isError: false } }, { turn: 2 }),
  ];
  const r = projectSession(events);
  const bySeq = Object.fromEntries(r.actions.map((a) => [a.ref.seq, a]));
  assert.deepEqual(bySeq[1].results, []); assert.equal(bySeq[1].status, 'unknown');
  assert.deepEqual(bySeq[3].results, []);
  assert.deepEqual(bySeq[5].results, []);
  assert.deepEqual(bySeq[7].results, []);
  assert.equal(bySeq[8].status, 'success');
  assert.deepEqual(bySeq[8].results.map((x) => x.ref.seq), [9]);
  assert.deepEqual(r.health.unmatched, [2, 4, 6]);
});
test('parent session conflict and subagent spans', () => {
  const r = projectSession([
    row(1, 'user/message', userPayload('a'), { parent_session_id: 'p1' }),
    row(2, 'user/message', userPayload('b'), { parent_session_id: 'p2' }),
  ]);
  assert.equal(r.summary.parent_session_id, null);
  assert.deepEqual(r.health.conflicts, [1, 2]);
  const s = projectSession([
    codex(1, 'SubagentStart', { agent_id: 'a' }, { agent_id: 'a' }),
    codex(3, 'SubagentStop', { agent_id: 'a' }, { agent_id: 'a' }),
    codex(2, 'SubagentStart', { agent_id: 'b' }, { agent_id: 'b' }),
  ]);
  assert.deepEqual(s.summary.subagents, [
    { agent_id: 'a', first_seq: 1, last_seq: 3 },
    { agent_id: 'b', first_seq: 2, last_seq: 2 },
  ]);
});
test('explicit failure/cancel status, unknown without result, and mixed same-seq truncation', () => {
  const c = projectSession([
    codex(1, 'PreToolUse', { tool_use_id: 't', tool_name: 'x', tool_input: {} }, { turn: 1 }),
    codex(2, 'PostToolUse', { tool_use_id: 't', tool_response: { isError: true, error: 'fail', exit_code: 1 } }, { turn: 1 }),
  ]);
  assert.equal(c.actions[0].status, 'error');
  const d = projectSession([
    row(1, 'tool/call', { callId: 'c', name: 'x', arguments: '{}' }, { turn: 1 }),
    row(2, 'tool/result', { message: { toolCallId: 'c', content: 'stop', isError: false, status: 'cancelled' } }, { turn: 1 }),
  ]);
  assert.equal(d.actions[0].status, 'cancelled');
  const u = projectSession([row(1, 'tool/call', { callId: 'c', name: 'x', arguments: '{}' }, { turn: 1 })]);
  assert.equal(u.actions[0].status, 'unknown');
  const ok = row(2, 'tool/result', { message: { toolCallId: 'c', content: 'ok', isError: false } }, { turn: 1 });
  const bad = row(2, 'tool/result', { truncated: true, message: { toolCallId: 'c', content: 'secret', isError: false } }, { turn: 1 });
  for (const pair of [[bad, ok], [ok, bad]]) {
    const r = projectSession([row(1, 'tool/call', { callId: 'c', name: 'x', arguments: '{}' }, { turn: 1 }), ...pair]);
    assert.deepEqual(r.actions.map((a) => a.status), ['unknown']);
    assert.deepEqual(r.actions[0].results, []);
    assert.deepEqual(r.health.truncated, [2]);
    assert.deepEqual(r.health.conflicts, [2]);
    assert.deepEqual(r.health.duplicates, [2]);
  }
});
test('Antigravity session projection: PreInvocation 0 vs 1, tool pairing, Stop metadata, and __lavatory_truncated__', () => {
  const events = [
    ag(1, 'SessionStart', { modelName: 'gemini-3-pro' }, { turn: 1 }),
    ag(2, 'PreInvocation', { invocationNum: 0, initialNumSteps: 0, lastUserInput: 'ship the feature' }, { turn: 1 }),
    ag(3, 'PreToolUse', { stepIdx: 1, toolCall: { id: 'ag-1', name: 'read_file', args: { path: 'a.mjs' } } }, { turn: 1 }),
    ag(4, 'PostToolUse', { stepIdx: 1, toolCall: { id: 'ag-1', name: 'read_file' } }, { turn: 1 }),
    ag(5, 'PostInvocation', { invocationNum: 0, initialNumSteps: 0 }, { turn: 1 }),
    ag(6, 'PreInvocation', { invocationNum: 1, initialNumSteps: 2, lastUserInput: 'ship the feature' }, { turn: 1 }),
    ag(7, 'PreToolUse', { stepIdx: 2, toolCall: { id: 'ag-2', name: 'run_cmd', args: { cmd: 'false' } } }, { turn: 1 }),
    ag(8, 'PostToolUse', { stepIdx: 2, toolCall: { id: 'ag-2', name: 'run_cmd' }, error: 'exit code 1' }, { turn: 1 }),
    ag(9, 'PreToolUse', { stepIdx: 3, toolCall: { id: 'ag-3', name: 'run_cmd', args: { cmd: 'sleep 99' } } }, { turn: 1 }),
    ag(10, 'PostToolUse', { stepIdx: 3, toolCall: { id: 'ag-3', name: 'run_cmd' }, error: 'cancelled by user' }, { turn: 1 }),
    ag(11, 'Stop', { executionNum: 1, terminationReason: 'completed', fullyIdle: true, continuationActive: false, last_assistant_message: 'should not fabricate' }, { turn: 1 }),
  ];
  const r = projectSession(events);
  assert.equal(r.summary.host, 'antigravity');
  assert.deepEqual(r.messages, [
    { turn: 1, role: 'user', text: 'ship the feature', ref: ref(2, 'antigravity') },
  ]);
  assert.deepEqual(r.actions.map((a) => [a.call_id, a.name, a.arguments, a.status, a.results.map((x) => [x.text, x.ref.seq])]), [
    ['ag-1', 'read_file', '{"path":"a.mjs"}', 'success', [['', 4]]],
    ['ag-2', 'run_cmd', '{"cmd":"false"}', 'error', [['exit code 1', 8]]],
    ['ag-3', 'run_cmd', '{"cmd":"sleep 99"}', 'cancelled', [['cancelled by user', 10]]],
  ]);
  assert.deepEqual(r.health.unmatched, []);
  assert.deepEqual(r.health.truncated, []);
  assert.deepEqual(r.turns, [{ turn: 1, first_seq: 1, last_seq: 11 }]);

  const trunc = projectSession([
    ag(1, 'PreInvocation', { __lavatory_truncated__: true, original_bytes: 999999, text_prefix: '{"invocationNum":0,"lastUserInput":"secret"}', invocationNum: 0, lastUserInput: 'secret' }, { turn: 1 }),
    ag(2, 'PreToolUse', { __lavatory_truncated__: true, original_bytes: 500000, text_prefix: '{"toolCall":{"id":"t1"}}', toolCall: { id: 't1', name: 'x', args: {} } }, { turn: 1 }),
  ]);
  assert.deepEqual(trunc.messages, []);
  assert.deepEqual(trunc.actions, []);
  assert.deepEqual(trunc.health.truncated, [1, 2]);
  assert.equal(trunc.summary.event_count, 2);
});
test('Claude session projection: messages, paired tools, is_interrupt cancellation, subagents, and lifecycle', () => {
  const events = [
    claude(1, 'SessionStart', { source: 'startup', model: 'claude-sonnet-4-6' }, { turn: 't1' }),
    claude(2, 'UserPromptSubmit', { prompt: 'inspect repo' }, { turn: 't1' }),
    claude(3, 'PreToolUse', { tool_use_id: 'tu-1', tool_name: 'Read', tool_input: { file_path: 'a.mjs' } }, { turn: 't1' }),
    claude(4, 'PostToolUse', { tool_use_id: 'tu-1', tool_name: 'Read', tool_response: { content: 'ok' } }, { turn: 't1' }),
    claude(5, 'PreToolUse', { tool_use_id: 'tu-2', tool_name: 'Bash', tool_input: { command: 'false' } }, { turn: 't1' }),
    claude(6, 'PostToolUseFailure', { tool_use_id: 'tu-2', tool_name: 'Bash', error: 'exit 1', is_interrupt: false }, { turn: 't1' }),
    claude(7, 'PreToolUse', { tool_use_id: 'tu-3', tool_name: 'Bash', tool_input: { command: 'sleep 99' } }, { turn: 't1' }),
    claude(8, 'PostToolUseFailure', { tool_use_id: 'tu-3', tool_name: 'Bash', error: 'stopped', is_interrupt: true }, { turn: 't1' }),
    claude(9, 'SubagentStart', { agent_id: 'sub-1', agent_type: 'Explore' }, { turn: 't1', agent_id: 'sub-1' }),
    claude(10, 'SubagentStop', { agent_id: 'sub-1', agent_type: 'Explore', last_assistant_message: 'internal subagent note', stop_hook_active: false }, { turn: 't1', agent_id: 'sub-1' }),
    claude(11, 'Stop', { last_assistant_message: 'all done', stop_hook_active: false }, { turn: 't1' }),
    claude(12, 'PreCompact', { trigger: 'auto' }, { turn: 't1' }),
    claude(13, 'PostCompact', { trigger: 'auto' }, { turn: 't1' }),
    claude(14, 'SessionEnd', { reason: 'other' }, { turn: 't1' }),
  ];
  const r = projectSession(events);
  assert.equal(r.summary.host, 'claude');
  assert.equal(r.summary.event_count, 14);
  assert.deepEqual(r.summary.subagents, [{ agent_id: 'sub-1', first_seq: 9, last_seq: 10 }]);
  assert.deepEqual(r.messages, [
    { turn: 't1', role: 'user', text: 'inspect repo', ref: ref(2, 'claude') },
    { turn: 't1', role: 'assistant', text: 'all done', ref: ref(11, 'claude') },
  ]);
  assert.deepEqual(
    r.actions.map((a) => [a.call_id, a.name, a.arguments, a.status, a.results.map((x) => [x.text, x.ref.seq])]),
    [
      ['tu-1', 'Read', '{"file_path":"a.mjs"}', 'success', [['{"content":"ok"}', 4]]],
      ['tu-2', 'Bash', '{"command":"false"}', 'error', [['exit 1', 6]]],
      ['tu-3', 'Bash', '{"command":"sleep 99"}', 'cancelled', [['stopped', 8]]],
    ],
  );
  assert.deepEqual(r.health.unmatched, []);
  assert.deepEqual(r.turns, [{ turn: 't1', first_seq: 1, last_seq: 14 }]);
});

test('cancelText ignores zero-count summary lines (cancelled 0) while preserving real cancellations', () => {
  const events = [
    codex(1, 'PreToolUse', { tool_use_id: 'fail-run', tool_name: 'Bash', tool_input: { command: 'npm test' } }, { turn: 1 }),
    codex(2, 'PostToolUseFailure', {
      tool_use_id: 'fail-run',
      error: 'Command failed (exit 1)\nℹ tests 20\nℹ pass 9\nℹ fail 11\nℹ cancelled 0\nℹ skipped 0',
      tool_response: 'tests 20, cancelled: 0, fail 11',
    }, { turn: 1 }),
    codex(3, 'PreToolUse', { tool_use_id: 'real-cancel', tool_name: 'Bash', tool_input: { command: 'npm test' } }, { turn: 1 }),
    codex(4, 'PostToolUseFailure', {
      tool_use_id: 'real-cancel',
      error: 'Command aborted: cancelled 1 test by user',
    }, { turn: 1 }),
  ];
  const r = projectSession(events);
  assert.deepEqual(
    r.actions.map((a) => [a.call_id, a.status]),
    [
      ['fail-run', 'error'],
      ['real-cancel', 'cancelled'],
    ],
  );
});
