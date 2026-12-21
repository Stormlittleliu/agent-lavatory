import test from 'node:test';
import assert from 'node:assert/strict';
import { publicPayload, captureAllowed } from '../src/history/history-public.mjs';
const run = (host, event, payload) => {
  const once = publicPayload(host, event, payload);
  assert.deepEqual(publicPayload(host, event, once), once);
  return once;
};
const SECRET = 'sk-abc123456789012345', TYPED = '[REDACTED:openai-key]';
test('DSH user/message: real user only, text only, redacted', () => {
  const out = run('DSH', 'user/message', {
    source: { kind: 'user', token: SECRET }, role: 'user', extra: 'drop',
    content: [{ type: 'text', text: `hello ${SECRET}` }, { type: 'thinking', text: 'hidden-thought' }, { type: 'text', text: 'token=hidden-value password=hunter2 Bearer abcdef123456' }, { type: 'image', text: 'drop' }],
  });
  assert.deepEqual(Object.keys(out).sort(), ['content', 'role', 'source']);
  assert.deepEqual(out.source, { kind: 'user' });
  assert.equal(out.role, 'user');
  assert.equal(out.content.length, 2);
  assert.equal(out.content[0].text, `hello ${TYPED}`);
  for (const secret of ['hidden-value', 'hunter2', 'abcdef123456']) assert.equal(out.content[1].text.includes(secret), false);
  assert.equal(JSON.stringify(out).includes(SECRET), false);
  for (const bad of [{ role: 'user', content: 'x' }, { source: { kind: 'system' }, content: 'x' }, { source: { kind: 'user' }, role: 'assistant', content: 'x' }]) assert.deepEqual(publicPayload('dsh', 'user/message', bad), {});
});
test('DSH assistant/message: only message.content text', () => {
  const out = run('dsh', 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: `answer ${SECRET}` }, { type: 'thinking', text: 'think-secret' }, { type: 'reasoning', text: 'reason-secret' }, { type: 'text', text: 'password=hunter2' }], source: { kind: 'assistant', secret: 'drop' } }, content: 'top-level-drop' });
  assert.deepEqual(Object.keys(out), ['message']);
  assert.equal(out.message.content.length, 2);
  assert.equal(out.message.content[0].text, `answer ${TYPED}`);
  assert.equal(out.message.content[1].text.includes('hunter2'), false);
  assert.equal(JSON.stringify(out).includes('think-secret') || JSON.stringify(out).includes('reason-secret'), false);
  assert.deepEqual(publicPayload('dsh', 'assistant/message', { content: 'no-message' }), {});
});
test('DSH tool/call and tool/result: nested privacy, ids, status', () => {
  const call = run('dsh', 'tool/call', { callId: 'call-1', name: 'shell', extra: 'drop', arguments: JSON.stringify({ cmd: 'ls', token: 'top-secret', note: `key ${SECRET}`, nested: { api_key: 'nested-secret', reasoning: 'private-reasoning', thinking: 'private-thinking', system: 'private-system', private: 'private-value', ok: true }, blocks: [{ type: 'text', text: 'visible' }, { type: 'reasoning', text: 'block-reasoning' }, { type: 'thinking', text: 'block-thinking' }] }) });
  assert.deepEqual(Object.keys(call).sort(), ['arguments', 'callId', 'name']);
  for (const secret of ['top-secret', 'nested-secret', 'private-reasoning', 'private-thinking', 'private-system', 'private-value', 'block-reasoning', 'block-thinking', SECRET]) assert.equal(call.arguments.includes(secret), false);
  const args = JSON.parse(call.arguments);
  assert.equal(args.token, '[REDACTED]');
  assert.equal(args.nested.api_key, '[REDACTED]');
  for (const key of ['reasoning', 'thinking', 'system', 'private']) assert.equal(args.nested[key], undefined);
  assert.equal(args.blocks.length, 1);
  assert.equal(args.note.includes(TYPED), true);
  const result = run('dsh', 'tool/result', { message: { toolCallId: 'call-1', isError: true, extra: 'drop', content: [{ type: 'text', text: `failed password=result-secret ${SECRET}` }, { type: 'thinking', text: 'result-thinking' }, { type: 'image', text: 'drop' }] }, meta: { callId: 'call-1', token: 'drop' } });
  assert.equal(result.message.toolCallId, 'call-1');
  assert.equal(result.message.isError, true);
  assert.deepEqual(result.meta, { callId: 'call-1' });
  assert.equal(result.message.content.length, 1);
  assert.equal(result.message.content[0].text.includes('result-secret'), false);
  assert.equal(result.message.content[0].text.includes('result-thinking'), false);
  const second = run('dsh', 'tool/result', { message: { source: { callId: 'call-2', extra: 'drop' }, content: JSON.stringify({ ok: true, password: 'p', reasoning: 'hidden', nested: { api_key: 'x' } }), isError: false } });
  assert.deepEqual(second.message.source, { callId: 'call-2' });
  assert.equal(second.message.isError, false);
  assert.deepEqual(JSON.parse(second.message.content), { ok: true, password: '[REDACTED]', nested: { api_key: '[REDACTED]' } });
});
test('Codex hooks whitelist and redact; subagent events keep only agent_id', () => {
  const prompt = run('codex', 'UserPromptSubmit', { prompt: `hi token=prompt-secret ${SECRET}`, agent_id: 'agent-7', extra: 'drop' });
  assert.deepEqual(Object.keys(prompt).sort(), ['agent_id', 'prompt']);
  assert.equal(prompt.prompt.includes('prompt-secret') || prompt.prompt.includes(SECRET), false);
  const stop = run('codex', 'Stop', { last_assistant_message: `done Authorization: Bearer abcdef123456 ${SECRET}`, agent_id: 'agent-8', extra: 'drop' });
  assert.deepEqual(Object.keys(stop).sort(), ['agent_id', 'last_assistant_message']);
  assert.equal(stop.last_assistant_message.includes('abcdef123456') || stop.last_assistant_message.includes(SECRET), false);
  const pre = run('codex', 'PreToolUse', { tool_use_id: 'tool-1', tool_name: 'shell', tool_input: { cmd: 'ls', api_key: 'key-secret', nested: { reasoning: 'hidden', thinking: 'hidden2' }, system: 'hidden3' }, agent_id: 'agent-1', extra: 'drop' });
  assert.deepEqual(Object.keys(pre).sort(), ['agent_id', 'tool_input', 'tool_name', 'tool_use_id']);
  assert.equal(pre.tool_input.api_key, '[REDACTED]');
  assert.equal(pre.tool_input.nested.reasoning === undefined && pre.tool_input.nested.thinking === undefined && pre.tool_input.system === undefined, true);
  for (const event of ['PostToolUse', 'PostToolUseFailure']) {
    const out = run('codex', event, { tool_use_id: 'tool-2', tool_name: 'shell', tool_input: JSON.stringify({ token: 'input-secret', content: [{ type: 'text', text: 'ok' }, { type: 'reasoning', text: 'input-reasoning' }] }), tool_response: JSON.stringify({ password: 'response-secret', reasoning: 'response-reasoning', keep: 1 }), error: `failed ${SECRET}` });
    assert.equal(JSON.stringify(out).includes('input-secret') || JSON.stringify(out).includes('response-secret') || JSON.stringify(out).includes('input-reasoning') || JSON.stringify(out).includes('response-reasoning') || JSON.stringify(out).includes(SECRET), false);
    assert.equal(out.tool_response.includes('keep'), true);
  }
  const subStart = run('codex', 'SubagentStart', { agent_id: 'agent-9', prompt: 'raw', extra: 'drop' });
  const subStop = run('codex', 'SubagentStop', { agent_id: 'agent-9', last_assistant_message: 'raw', extra: 'drop' });
  assert.deepEqual(subStart, { agent_id: 'agent-9' });
  assert.deepEqual(subStop, { agent_id: 'agent-9' });
});
test('P0: reasoning JSON strings never fall back to raw canary in tool call, result, or codex output', () => {
  const CANARY = 'SYNTHETIC_CANARY';
  const x = JSON.stringify({ type: 'reasoning', text: CANARY });
  const outputs = {
    call: run('dsh', 'tool/call', { arguments: x }),
    result: run('dsh', 'tool/result', { message: { content: x } }),
    resultBlock: run('dsh', 'tool/result', { message: { content: [{ type: 'text', text: x }] } }),
    codexString: run('codex', 'PostToolUse', { tool_response: x }),
    codexObject: run('codex', 'PostToolUse', { tool_response: { output: x } }),
  };
  for (const [name, out] of Object.entries(outputs)) {
    assert.equal(JSON.stringify(out).includes(CANARY), false, name);
  }
  assert.deepEqual(outputs.call, { arguments: '' });
  assert.deepEqual(outputs.result, { message: { content: '' } });
  assert.deepEqual(outputs.resultBlock, { message: { content: [{ type: 'text', text: '' }] } });
  assert.deepEqual(outputs.codexString, { tool_response: '' });
  assert.deepEqual(outputs.codexObject, { tool_response: { output: '' } });
});
test('nested JSON strings in tool args and outputs are sanitized recursively, including text blocks and double encoding', () => {
  const CANARY = 'SYNTHETIC_CANARY';
  const reasoning = JSON.stringify({ type: 'reasoning', text: CANARY });
  const inner = JSON.stringify({
    keep: 'inner-visible',
    note: 'token=inner-secret',
    textBlock: [{ type: 'text', text: reasoning }],
    nested: JSON.stringify({ token: 'nested-secret', reasoning: 'nested-reasoning', keep: 2 }),
  });
  const doubly = JSON.stringify(inner);
  const call = run('dsh', 'tool/call', {
    arguments: JSON.stringify({ cmd: 'ls', output: inner, double: doubly, block: [{ type: 'text', text: reasoning }] }),
  });
  assert.equal(JSON.stringify(call).includes(CANARY), false);
  for (const secret of ['inner-secret', 'nested-secret', 'nested-reasoning']) assert.equal(call.arguments.includes(secret), false, secret);
  const args = JSON.parse(call.arguments);
  assert.equal(args.cmd, 'ls');
  assert.equal(args.block[0].text, '');
  assert.equal(args.output.includes('inner-visible'), true);
  const innerOut = JSON.parse(args.output);
  assert.equal(innerOut.note.includes('inner-secret'), false);
  assert.equal(innerOut.textBlock[0].text, '');
  assert.deepEqual(JSON.parse(innerOut.nested), { token: '[REDACTED]', keep: 2 });
  assert.equal(typeof JSON.parse(args.double), 'string');
  const doubleOut = JSON.parse(JSON.parse(args.double));
  assert.equal(doubleOut.keep, 'inner-visible');
  assert.equal(doubleOut.note.includes('inner-secret'), false);
  assert.deepEqual(JSON.parse(doubleOut.nested), { token: '[REDACTED]', keep: 2 });
  const post = run('codex', 'PostToolUse', { tool_response: { output: inner, double: doubly, block: [{ type: 'text', text: reasoning }] } });
  assert.equal(JSON.stringify(post).includes(CANARY), false);
  assert.equal(JSON.stringify(post).includes('inner-secret'), false);
  const result = run('dsh', 'tool/result', { message: { content: [{ type: 'text', text: reasoning }, { type: 'text', text: doubly }] } });
  assert.equal(JSON.stringify(result).includes(CANARY), false);
  assert.equal(JSON.stringify(result).includes('inner-secret'), false);
});
test('depth limit redacts deep nested values and nested JSON strings without raw fallback', () => {
  const CANARY = 'SYNTHETIC_CANARY';
  let deep = { leaf: CANARY };
  for (let i = 0; i < 40; i++) deep = { next: deep };
  const fromJson = run('dsh', 'tool/call', { arguments: JSON.stringify(deep) });
  assert.equal(fromJson.arguments.includes(CANARY), false);
  assert.equal(fromJson.arguments.includes('[REDACTED]'), true);
  const fromObject = run('dsh', 'tool/call', { arguments: deep });
  assert.equal(fromObject.arguments.includes(CANARY), false);
  assert.equal(fromObject.arguments.includes('[REDACTED]'), true);
  const nestedString = run('codex', 'PostToolUse', { tool_response: { output: JSON.stringify(deep) } });
  assert.equal(JSON.stringify(nestedString).includes(CANARY), false);
  assert.equal(JSON.stringify(nestedString).includes('[REDACTED]'), true);
});
test('recursive JSON sanitization preserves normal source output', () => {
  const source = "export function add(a, b) {\n  const result = { total: a + b, nested: { ok: true } };\n  return result;\n}\n";
  const out = run('codex', 'PostToolUse', { tool_response: source });
  assert.equal(out.tool_response, source);
  const jsonSource = '{ "keep": 1, "items": [2, 3] }';
  const out2 = run('codex', 'PostToolUse', { tool_response: jsonSource });
  assert.equal(out2.tool_response, jsonSource);
});
test('DSH user/message ignores nested spoofing and only reads top-level fields', () => {
  const nested = { message: { source: { kind: 'user' }, role: 'user', content: 'nested-spoof' }, role: 'user', content: 'top' };
  assert.deepEqual(publicPayload('dsh', 'user/message', nested), {});
  const top = run('dsh', 'user/message', {
    source: { kind: 'user', extra: 'drop' },
    role: 'user',
    content: [{ type: 'text', text: 'top-content' }],
    message: { source: { kind: 'assistant' }, role: 'assistant', content: 'nested-content' },
  });
  assert.deepEqual(top, { source: { kind: 'user' }, role: 'user', content: [{ type: 'text', text: 'top-content' }] });
  assert.deepEqual(publicPayload('dsh', 'user/message', { source: { kind: 'user' }, message: { source: { kind: 'user' }, role: 'user' }, role: 'admin', content: 'x' }), {});
  assert.deepEqual(publicPayload('dsh', 'user/message', { source: { kind: 'user' }, role: null, content: 'x' }), {});
  assert.deepEqual(publicPayload('dsh', 'user/message', { source: { kind: 'user' }, message: { content: 'nested-only' } }), { source: { kind: 'user' }, role: 'user', content: [] });
});
test('DSH tool/result keeps independent call ids for conflict detection', () => {
  const out = run('dsh', 'tool/result', {
    message: { toolCallId: 'call-msg', source: { callId: 'call-source', token: 'drop' }, content: 'ok', extra: 'drop' },
    meta: { callId: 'call-meta', token: 'drop' },
  });
  assert.deepEqual(out, {
    message: { toolCallId: 'call-msg', source: { callId: 'call-source' }, content: 'ok' },
    meta: { callId: 'call-meta' },
  });
});
test('unknown hosts, old spellings and malformed payloads are rejected', () => {
  for (const [host, event] of [['web', 'Stop'], ['dsh', 'user_message'], ['dsh', 'tool_call'], ['dsh', 'tool_result'], ['dsh', 'turn/start'], ['codex', 'userpromptsubmitted'], ['codex', 'Notification']]) assert.deepEqual(publicPayload(host, event, { source: { kind: 'user' }, prompt: 'x', agent_id: 'a', meta: { callId: 'c' }, message: { content: 'x' }, extra: 'x' }), {});
  for (const bad of [null, [], 'text', 42]) assert.deepEqual(publicPayload('dsh', 'tool/call', bad), {});
});
test('P1: system/developer roles, reasoning/thinking type variants, and replayState are blocked in nested JSON and strings', () => {
  const CANARY = 'SYNTHETIC_CANARY';
  const hiddenItems = [
    { role: 'system', content: CANARY },
    { role: 'developer', content: CANARY },
    { role: 'System', content: CANARY },
    { type: 'reasoning_content', text: CANARY },
    { type: 'thinking_content', text: CANARY },
    { type: 'redacted_thinking', text: CANARY },
    { replayState: { response: { signature: CANARY } } },
  ];
  for (const item of hiddenItems) {
    const encoded = JSON.stringify(item);
    const doubly = JSON.stringify(encoded);
    const nested = JSON.stringify({
      keep: 'visible',
      item,
      blocks: [{ type: 'text', text: encoded }, { type: 'text', text: doubly }],
    });
    const outputs = {
      callString: run('dsh', 'tool/call', { arguments: encoded }),
      callNested: run('dsh', 'tool/call', { arguments: nested }),
      callObject: run('dsh', 'tool/call', { arguments: { outer: { inner: item }, keep: 'visible' } }),
      resultString: run('dsh', 'tool/result', { message: { content: encoded } }),
      resultBlock: run('dsh', 'tool/result', { message: { content: [{ type: 'text', text: encoded }, { type: 'text', text: doubly }] } }),
      codexString: run('codex', 'PostToolUse', { tool_response: encoded }),
      codexObject: run('codex', 'PostToolUse', { tool_response: { safe: 'visible', outer: { inner: item } } }),
      codexFailure: run('codex', 'PostToolUseFailure', { error: nested }),
    };
    for (const [name, out] of Object.entries(outputs)) {
      assert.equal(JSON.stringify(out).includes(CANARY), false, `${name}:${JSON.stringify(item)}`);
    }
    assert.equal(outputs.callNested.arguments.includes('visible'), true);
    assert.equal(outputs.codexObject.tool_response.safe, 'visible');
  }
  const mixed = run('dsh', 'tool/call', {
    arguments: JSON.stringify({
      keep: 'visible',
      hiddenRole: { role: 'system', content: CANARY },
      hiddenType: { type: 'reasoning_content', text: CANARY },
      hiddenReplay: { replayState: { response: { signature: CANARY } } },
      nested: { replayState: { response: { signature: CANARY } }, keep: 2 },
    }),
  });
  assert.equal(mixed.arguments.includes(CANARY), false);
  const mixedArgs = JSON.parse(mixed.arguments);
  assert.equal(mixedArgs.keep, 'visible');
  assert.equal('hiddenRole' in mixedArgs, false);
  assert.equal('hiddenType' in mixedArgs, false);
  assert.deepEqual(mixedArgs.hiddenReplay, {});
  assert.deepEqual(mixedArgs.nested, { keep: 2 });
});
test('P1: DSH tool/result status whitelist and explicit cancellation beats isError:false', () => {
  for (const status of ['cancelled', 'canceled', 'error', 'failed', 'success', 'completed']) {
    const out = run('dsh', 'tool/result', { message: { status, isError: status === 'error' || status === 'failed' } });
    assert.equal(out.message.status, status);
  }
  const cancelled = run('dsh', 'tool/result', { message: { status: 'cancelled', isError: false, content: 'stopped' } });
  assert.deepEqual(cancelled, { message: { content: 'stopped', isError: true, status: 'cancelled' } });
  const canceled = run('dsh', 'tool/result', { message: { status: 'canceled', isError: false } });
  assert.deepEqual(canceled, { message: { isError: true, status: 'canceled' } });
  const success = run('dsh', 'tool/result', { message: { status: 'success', isError: false } });
  assert.deepEqual(success, { message: { isError: false, status: 'success' } });
  for (const status of ['queued', 'running', 'unknown', '', null, 1, {}, ['cancelled']]) {
    const out = run('dsh', 'tool/result', { message: { status, isError: false, content: 'ok' } });
    assert.deepEqual(out, { message: { content: 'ok', isError: false } });
  }
});
test('captureAllowed enforces exact project grammar and all-or-nothing list', () => {
  const env = (value) => ({ LAVATORY_CAPTURE_PROJECTS: value });
  assert.equal(captureAllowed('proj-1', env('proj-1, proj_2 ')), true);
  assert.equal(captureAllowed('proj_2', env(' proj-1 , proj_2 ')), true);
  assert.equal(captureAllowed('proj.1', env('proj.1')), true);
  assert.equal(captureAllowed('a'.repeat(80), env('a'.repeat(80))), true);
  assert.equal(captureAllowed('a'.repeat(81), env('a'.repeat(81))), false);
  for (const [project, list] of [['proj-1', 'proj-1,*'], ['proj-1', 'proj-1,../evil'], ['proj-1', 'proj-1,'], ['proj-1', 'proj-2'], ['proj-1', ''], ['proj-1', '   '], ['Project', 'project'], ['*', '*'], ['../proj', '../proj'], ['proj/1', 'proj/1'], ['a b', 'a b'], ['proj_1', 'proj-1']]) assert.equal(captureAllowed(project, env(list)), false, `${project}:${list}`);
  assert.equal(captureAllowed('proj-1', {}), false);
  assert.equal(captureAllowed('proj-1', env(null)), false);
  assert.equal(captureAllowed('', env('proj-1')), false);
});
test('Antigravity hooks whitelist all 6 events, deduplicate PreInvocation, strip secrets/meta, and remain idempotent', () => {
  const start = run('Antigravity', 'SessionStart', { modelName: `gemini-3-pro ${SECRET}`, systemPrompt: 'secret-sys', extra: 'drop' });
  assert.deepEqual(start, { modelName: `gemini-3-pro ${TYPED}` });
  assert.deepEqual(publicPayload('antigravity', 'SessionStart', { modelName: '', extra: 'drop' }), {});
  assert.deepEqual(publicPayload('antigravity', 'SessionStart', { modelName: 123 }), {});

  const preInv0 = run('antigravity', 'PreInvocation', {
    invocationNum: 0,
    initialNumSteps: 2,
    lastUserInput: `fix bug token=inv-secret ${SECRET}`,
    system: 'drop-sys',
    extra: 'drop',
  });
  assert.deepEqual(Object.keys(preInv0).sort(), ['initialNumSteps', 'invocationNum', 'lastUserInput']);
  assert.equal(preInv0.invocationNum, 0);
  assert.equal(preInv0.initialNumSteps, 2);
  assert.equal(preInv0.lastUserInput.includes('inv-secret') || preInv0.lastUserInput.includes(SECRET), false);
  assert.equal(preInv0.lastUserInput.includes(TYPED), true);

  const preInv1 = run('antigravity', 'PreInvocation', {
    invocationNum: 1,
    initialNumSteps: 5,
    lastUserInput: 'repeated user message must be dropped',
    extra: 'drop',
  });
  assert.deepEqual(preInv1, { invocationNum: 1, initialNumSteps: 5 });
  assert.equal('lastUserInput' in preInv1, false);
  assert.deepEqual(run('antigravity', 'PreInvocation', { invocationNum: 2, lastUserInput: 'also dropped' }), { invocationNum: 2 });
  assert.deepEqual(run('antigravity', 'PreInvocation', { invocationNum: 1.5, initialNumSteps: NaN, lastUserInput: 'dropped' }), {});

  const preTool = run('antigravity', 'PreToolUse', {
    stepIdx: 4,
    extra: 'drop',
    toolCall: {
      id: 'tc-1',
      name: 'run_command',
      extra: 'drop',
      args: {
        cmd: 'ls',
        api_key: 'top-secret',
        note: `use ${SECRET}`,
        reasoning: 'hidden-reasoning',
        thinking: 'hidden-thinking',
        system: 'hidden-system',
        nested: { password: 'nested-password', replayState: { sig: 'hidden-sig' }, ok: true },
        blocks: [{ type: 'text', text: 'visible' }, { type: 'reasoning', text: 'block-reasoning' }, { role: 'system', content: 'block-system' }],
      },
    },
  });
  assert.deepEqual(Object.keys(preTool).sort(), ['stepIdx', 'toolCall']);
  assert.equal(preTool.stepIdx, 4);
  assert.deepEqual(Object.keys(preTool.toolCall).sort(), ['args', 'id', 'name']);
  assert.equal(preTool.toolCall.id, 'tc-1');
  assert.equal(preTool.toolCall.name, 'run_command');
  const preToolJson = JSON.stringify(preTool);
  for (const leak of ['top-secret', SECRET, 'hidden-reasoning', 'hidden-thinking', 'hidden-system', 'nested-password', 'hidden-sig', 'block-reasoning', 'block-system']) {
    assert.equal(preToolJson.includes(leak), false, leak);
  }
  assert.equal(preTool.toolCall.args.api_key, '[REDACTED]');
  assert.equal(preTool.toolCall.args.nested.password, '[REDACTED]');
  assert.equal(preTool.toolCall.args.nested.ok, true);
  assert.equal(preTool.toolCall.args.blocks.length, 1);
  assert.deepEqual(run('antigravity', 'PreToolUse', { stepIdx: 1, toolCall: {} }), { stepIdx: 1 });
  assert.deepEqual(run('antigravity', 'PreToolUse', { stepIdx: 1, toolCall: { args: { type: 'reasoning', text: 'drop' } } }), { stepIdx: 1 });

  const postToolOk = run('antigravity', 'PostToolUse', {
    stepIdx: 5,
    toolCall: { id: 'tc-1', name: 'run_command', args: { cmd: 'should-be-omitted', token: 'secret' } },
    error: '',
    extra: 'drop',
  });
  assert.deepEqual(postToolOk, { stepIdx: 5, toolCall: { id: 'tc-1', name: 'run_command' } });
  assert.equal('args' in postToolOk.toolCall, false);
  assert.equal('error' in postToolOk, false);

  const postToolErr = run('antigravity', 'PostToolUse', {
    stepIdx: 6,
    toolCall: { id: 'tc-2', name: 'write_file', args: { content: 'omit' } },
    error: { message: `boom token=err-secret ${SECRET}`, reasoning: 'hidden-err-reasoning', system: 'hidden-err-system', code: 'EACCES' },
  });
  assert.equal(postToolErr.stepIdx, 6);
  assert.deepEqual(postToolErr.toolCall, { id: 'tc-2', name: 'write_file' });
  assert.equal(postToolErr.error.code, 'EACCES');
  for (const leak of ['err-secret', SECRET, 'hidden-err-reasoning', 'hidden-err-system']) {
    assert.equal(JSON.stringify(postToolErr).includes(leak), false, leak);
  }
  assert.deepEqual(run('antigravity', 'PostToolUse', { stepIdx: 7, toolCall: {}, error: JSON.stringify({ type: 'reasoning', text: 'drop' }) }), { stepIdx: 7 });

  const postInv = run('antigravity', 'PostInvocation', { invocationNum: 1, initialNumSteps: 5, reasoning: 'drop', extra: 'drop' });
  assert.deepEqual(postInv, { invocationNum: 1, initialNumSteps: 5 });
  assert.deepEqual(run('antigravity', 'PostInvocation', { invocationNum: '1', initialNumSteps: 2.5 }), {});

  const stop = run('antigravity', 'Stop', {
    executionNum: 3,
    terminationReason: `completed token=stop-secret ${SECRET}`,
    error: { message: `failed ${SECRET}`, reasoning: 'stop-reasoning', password: 'pw' },
    fullyIdle: true,
    continuationActive: false,
    last_assistant_message: 'must-be-dropped',
    extra: 'drop',
  });
  assert.deepEqual(Object.keys(stop).sort(), ['continuationActive', 'error', 'executionNum', 'fullyIdle', 'terminationReason']);
  assert.equal(stop.executionNum, 3);
  assert.equal(stop.fullyIdle, true);
  assert.equal(stop.continuationActive, false);
  for (const leak of ['stop-secret', SECRET, 'stop-reasoning', 'pw', 'must-be-dropped']) {
    assert.equal(JSON.stringify(stop).includes(leak), false, leak);
  }
  assert.equal(stop.error.password, '[REDACTED]');
  assert.deepEqual(run('antigravity', 'Stop', { executionNum: 0, terminationReason: '', error: null, fullyIdle: 'yes', continuationActive: 0 }), { executionNum: 0 });

  for (const unknown of ['UnknownEvent', 'UserPromptSubmit', 'user/message', 'PostToolUseFailure']) {
    assert.deepEqual(publicPayload('antigravity', unknown, { invocationNum: 0, lastUserInput: 'x', prompt: 'x', toolCall: { id: '1' } }), {});
  }
});
test('Claude hooks whitelist all 11 events, strip private fields/secrets/meta, and remain idempotent', () => {
  const start = run('Claude', 'SessionStart', {
    source: `startup token=start-secret ${SECRET}`,
    model: 'claude-sonnet-4-6',
    transcript_path: 'C:/ignored/transcript.jsonl',
    permission_mode: 'default',
    extra: 'drop',
  });
  assert.deepEqual(Object.keys(start).sort(), ['model', 'source']);
  assert.equal(start.model, 'claude-sonnet-4-6');
  assert.equal(start.source.includes('start-secret') || start.source.includes(SECRET), false);
  assert.equal(start.source.includes(TYPED), true);
  assert.deepEqual(publicPayload('claude', 'SessionStart', { source: '', model: 123 }), {});

  const prompt = run('claude', 'UserPromptSubmit', {
    prompt: `hi token=prompt-secret ${SECRET}`,
    agent_id: 'agent-1',
    transcript_path: 'C:/ignored.jsonl',
    permission_mode: 'default',
    extra: 'drop',
  });
  assert.deepEqual(Object.keys(prompt).sort(), ['agent_id', 'prompt']);
  assert.equal(prompt.prompt.includes('prompt-secret') || prompt.prompt.includes(SECRET), false);
  assert.equal(prompt.prompt.includes(TYPED), true);

  const pre = run('claude', 'PreToolUse', {
    tool_use_id: 'tool-1',
    tool_name: 'Bash',
    tool_input: {
      command: 'ls',
      api_key: 'key-secret',
      nested: { reasoning: 'hidden-r', thinking: 'hidden-t', replayState: { sig: 'hidden-sig' }, ok: true },
      blocks: [{ type: 'text', text: 'visible' }, { type: 'thinking', text: 'block-t' }, { role: 'system', content: 'block-s' }],
    },
    agent_id: 'agent-2',
    agent_type: 'Explore',
    transcript_path: 'C:/ignored.jsonl',
    agent_transcript_path: 'C:/ignored-agent.jsonl',
    permission_mode: 'acceptEdits',
    extra: 'drop',
  });
  assert.deepEqual(Object.keys(pre).sort(), ['agent_id', 'agent_type', 'tool_input', 'tool_name', 'tool_use_id']);
  assert.equal(pre.tool_input.api_key, '[REDACTED]');
  assert.equal(pre.tool_input.nested.ok, true);
  assert.equal(pre.tool_input.blocks.length, 1);
  for (const leak of ['key-secret', 'hidden-r', 'hidden-t', 'hidden-sig', 'block-t', 'block-s', 'transcript_path', 'agent_transcript_path', 'permission_mode']) {
    assert.equal(JSON.stringify(pre).includes(leak), false, leak);
  }

  const post = run('claude', 'PostToolUse', {
    tool_use_id: 'tool-1',
    tool_name: 'Bash',
    tool_input: JSON.stringify({ token: 'input-secret', keep: 1 }),
    tool_response: JSON.stringify({ password: 'response-secret', reasoning: 'resp-r', output: 'ok' }),
    is_interrupt: false,
    agent_id: 'agent-2',
    agent_type: 'Explore',
    transcript_path: 'C:/ignored.jsonl',
  });
  assert.equal(post.is_interrupt, false);
  assert.equal(JSON.stringify(post).includes('input-secret') || JSON.stringify(post).includes('response-secret') || JSON.stringify(post).includes('resp-r'), false);
  assert.equal(post.tool_response.includes('ok'), true);

  const failure = run('claude', 'PostToolUseFailure', {
    tool_use_id: 'tool-2',
    tool_name: 'Bash',
    tool_input: { command: 'sleep 99' },
    error: `interrupted ${SECRET}`,
    is_interrupt: true,
    agent_id: 'agent-3',
    agent_type: 'general-purpose',
    agent_transcript_path: 'C:/ignored-agent.jsonl',
    permission_mode: 'default',
  });
  assert.equal(failure.is_interrupt, true);
  assert.equal(failure.agent_id, 'agent-3');
  assert.equal(failure.agent_type, 'general-purpose');
  assert.equal(failure.error.includes(SECRET), false);
  assert.equal(failure.error.includes(TYPED), true);
  assert.deepEqual(run('claude', 'PreToolUse', { is_interrupt: 'true', tool_use_id: 't-str' }), { tool_use_id: 't-str' });

  const stop = run('claude', 'Stop', {
    last_assistant_message: `done Bearer abcdef123456 ${SECRET}`,
    stop_hook_active: true,
    agent_id: 'agent-4',
    transcript_path: 'C:/ignored.jsonl',
    extra: 'drop',
  });
  assert.deepEqual(Object.keys(stop).sort(), ['agent_id', 'last_assistant_message', 'stop_hook_active']);
  assert.equal(stop.stop_hook_active, true);
  assert.equal(stop.last_assistant_message.includes('abcdef123456') || stop.last_assistant_message.includes(SECRET), false);

  const subStart = run('claude', 'SubagentStart', { agent_id: 'agent-5', agent_type: 'Explore', prompt: 'raw', extra: 'drop' });
  assert.deepEqual(subStart, { agent_id: 'agent-5', agent_type: 'Explore' });

  const subStop = run('claude', 'SubagentStop', {
    agent_id: 'agent-5',
    agent_type: 'Explore',
    last_assistant_message: `subagent done ${SECRET}`,
    stop_hook_active: false,
    agent_transcript_path: 'C:/ignored-agent.jsonl',
    extra: 'drop',
  });
  assert.deepEqual(Object.keys(subStop).sort(), ['agent_id', 'agent_type', 'last_assistant_message', 'stop_hook_active']);
  assert.equal(subStop.stop_hook_active, false);
  assert.equal(subStop.last_assistant_message.includes(SECRET), false);

  const preCompact = run('claude', 'PreCompact', { trigger: 'auto', custom_instructions: 'drop' });
  const postCompact = run('claude', 'PostCompact', { trigger: 'manual', compact_summary: 'drop' });
  const sessionEnd = run('claude', 'SessionEnd', { reason: 'prompt_input_exit', extra: 'drop' });
  assert.deepEqual(preCompact, { trigger: 'auto' });
  assert.deepEqual(postCompact, { trigger: 'manual' });
  assert.deepEqual(sessionEnd, { reason: 'prompt_input_exit' });

  for (const unknown of ['NoSuchClaudeEvent', 'PreInvocation', 'user/message']) {
    assert.deepEqual(publicPayload('claude', unknown, { prompt: 'x', tool_use_id: 't1' }), {});
  }
});
