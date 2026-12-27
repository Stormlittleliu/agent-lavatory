import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ISOLATION_PATCH_TEXT,
  buildPrompt,
  containsSessionLogDeliveryAccepted,
  evaluateRunValidity,
  parseSessionV4Jsonl,
  parseKey,
  validateComposedConfig,
  validateDshV4RunEvents,
} from '../../bench/index-pilot/run.mjs';

const PIN = { model: 'deepseek-flash', provider: 'deepseek-official' };

function minimalConfigYaml({
  sessionLogDisabled = true,
  sessionLogEnabled = false,
} = {}) {
  return [
    '- id: agent-default-model',
    "  name: '@deepseek-ai/dsh-agent-default-model'",
    '  config:',
    `    provider: ${PIN.provider}`,
    `    model: ${PIN.model}`,
    '- id: permission',
    "  name: '@deepseek-ai/dsh-permission-presets'",
    '  config:',
    '    presets:',
    '      read-only:',
    '        sandbox: read-only',
    '        approval: ask',
    '- id: session-log-deepseek',
    "  name: '@deepseek-ai/dsh-session-log-deepseek'",
    ...(sessionLogDisabled ? ['  disabled: true'] : []),
    '  config:',
    `    enabled: ${sessionLogEnabled}`,
    '',
  ].join('\n');
}

test('isolation patch explicitly disables session-log-deepseek with official switch', () => {
  assert.match(
    ISOLATION_PATCH_TEXT,
    /- id: session-log-deepseek\n  disabled: true\n  config:\n    enabled: false/,
  );
});

test('validateComposedConfig requires session-log upload disabled', () => {
  const ok = validateComposedConfig(minimalConfigYaml(), PIN);
  assert.equal(ok.ok, true);
  assert.equal(ok.sessionLog.present, true);
  assert.equal(ok.sessionLog.pluginDisabled, true);
  assert.equal(ok.sessionLog.configEnabled, 'false');
  assert.equal(ok.sessionLog.uploadDisabled, true);

  const enabled = validateComposedConfig(
    minimalConfigYaml({ sessionLogEnabled: true }),
    PIN,
  );
  assert.equal(enabled.ok, false);
  assert.ok(enabled.violations.some((v) => v.startsWith('SESSION_LOG_UPLOAD_NOT_DISABLED')));

  const pluginNotDisabled = validateComposedConfig(
    minimalConfigYaml({ sessionLogDisabled: false }),
    PIN,
  );
  assert.equal(pluginNotDisabled.ok, false);
  assert.ok(pluginNotDisabled.violations.some((v) => v.startsWith('SESSION_LOG_PLUGIN_ENABLED')));
});

test('evaluateRunValidity invalidates parse failures, missing answers, and delivery events', () => {
  const valid = evaluateRunValidity({
    processOk: true,
    traceParseOk: true,
    finalAnswerPresent: true,
  });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.invalidReasons, []);

  const parseFailed = evaluateRunValidity({
    processOk: true,
    traceParseOk: false,
    finalAnswerPresent: false,
  });
  assert.equal(parseFailed.ok, false);
  assert.ok(parseFailed.invalidReasons.includes('trace_parse_failed'));

  const missingAnswer = evaluateRunValidity({
    processOk: true,
    traceParseOk: true,
    finalAnswerPresent: false,
  });
  assert.equal(missingAnswer.ok, false);
  assert.deepEqual(missingAnswer.invalidReasons, ['final_answer_missing']);

  const delivery = evaluateRunValidity({
    processOk: true,
    traceParseOk: true,
    finalAnswerPresent: true,
    sessionLogDeliveryAccepted: true,
  });
  assert.equal(delivery.ok, false);
  assert.deepEqual(delivery.invalidReasons, ['session_log_delivery_accepted']);

  const processFailed = evaluateRunValidity({
    processOk: false,
    traceParseOk: true,
    finalAnswerPresent: true,
  });
  assert.equal(processFailed.ok, false);
  assert.deepEqual(processFailed.invalidReasons, ['process_failed']);

  const missingTurnEnd = evaluateRunValidity({
    processOk: true,
    traceParseOk: true,
    finalAnswerPresent: true,
    turnEndPresent: false,
    usagePresent: true,
    usageReal: true,
  });
  assert.equal(missingTurnEnd.ok, false);
  assert.ok(missingTurnEnd.invalidReasons.includes('turn_end_missing'));

  const fakeUsage = evaluateRunValidity({
    processOk: true,
    traceParseOk: true,
    finalAnswerPresent: true,
    turnEndPresent: true,
    turnEndCompleted: true,
    usagePresent: true,
    usageReal: false,
  });
  assert.equal(fakeUsage.ok, false);
  assert.ok(fakeUsage.invalidReasons.includes('usage_not_real'));

  const mcp = evaluateRunValidity({
    processOk: true,
    traceParseOk: true,
    finalAnswerPresent: true,
    turnEndPresent: true,
    turnEndCompleted: true,
    usagePresent: true,
    usageReal: true,
    mcpDetected: true,
  });
  assert.equal(mcp.ok, false);
  assert.ok(mcp.invalidReasons.includes('mcp_detected'));
});

function makeUsage(overrides = {}) {
  return {
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 120,
    ...overrides,
  };
}

function validDshV4Events() {
  return [
    { type: 'session', version: 4, id: 'session-1', cwd: 'E:/project' },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    {
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 1,
        message: {
          content: [
            { type: 'reasoning', text: 'intermediate reasoning' },
            { type: 'tool-call', id: 'call-1', name: 'read', arguments: '{}' },
          ],
        },
        usage: makeUsage({ outputTokens: 10, totalTokens: 110 }),
        stream: {},
      },
    },
    {
      type: 'tool/call',
      data: { turn: 1, step: 1, callId: 'call-1', name: 'read', arguments: { path: 'src/a.mjs' } },
    },
    {
      type: 'tool/result',
      data: {
        turn: 1,
        step: 1,
        callId: 'call-1',
        message: { content: [{ type: 'text', text: 'ok' }] },
        meta: {},
      },
    },
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'step/start', data: { turn: 1, step: 2 } },
    {
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 2,
        message: {
          content: [
            { type: 'reasoning', text: 'final reasoning' },
            { type: 'text', text: '答案在 src/a.mjs:1' },
          ],
        },
        usage: makeUsage({ outputTokens: 12, totalTokens: 112 }),
        stream: {},
      },
    },
    { type: 'step/end', data: { turn: 1, step: 2 } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ];
}

test('validateDshV4RunEvents accepts the actual DSH v4 final answer/turn structure', () => {
  const result = validateDshV4RunEvents(validDshV4Events());
  assert.equal(result.ok, true);
  assert.deepEqual(result.reasons, []);
  assert.equal(result.finalAnswerPresent, true);
  assert.ok(result.finalAnswerLength > 0);
  assert.equal(result.finalAssistantHasToolCalls, false);
  assert.equal(result.turnEndPresent, true);
  assert.equal(result.turnEndCompleted, true);
  assert.equal(result.turnEndIsLastEvent, true);
  assert.equal(result.stepEndAfterFinal, true);
  assert.equal(result.usagePresent, true);
  assert.equal(result.usageReal, true);
  assert.equal(result.mcpDetected, false);
});

test('validateDshV4RunEvents rejects intermediate-only text and tool-after-final-answer', () => {
  const intermediateOnly = validDshV4Events().filter((event) => (
    !(event.type === 'assistant/message' && event.data?.step === 2)
    && !(event.type === 'step/end' && event.data?.step === 2)
    && !(event.type === 'step/start' && event.data?.step === 2)
  ));
  const firstAssistant = intermediateOnly.find((event) => event.type === 'assistant/message');
  firstAssistant.data.message.content.push({ type: 'text', text: '仅中间说明' });
  const intermediateResult = validateDshV4RunEvents(intermediateOnly);
  assert.equal(intermediateResult.ok, false);
  assert.equal(intermediateResult.finalAnswerPresent, false);
  assert.ok(intermediateResult.reasons.includes('final_assistant_has_tool_call'));
  assert.ok(intermediateResult.reasons.includes('final_answer_missing'));

  const toolAfterAnswer = validDshV4Events();
  const finalAssistantIndex = toolAfterAnswer.findIndex(
    (event) => event.type === 'assistant/message' && event.data?.step === 2,
  );
  toolAfterAnswer.splice(
    finalAssistantIndex + 1,
    0,
    {
      type: 'tool/call',
      data: { turn: 1, step: 2, callId: 'call-2', name: 'read', arguments: {} },
    },
    {
      type: 'tool/result',
      data: { turn: 1, step: 2, callId: 'call-2', message: { content: [] }, meta: {} },
    },
  );
  const toolAfterResult = validateDshV4RunEvents(toolAfterAnswer);
  assert.equal(toolAfterResult.ok, false);
  assert.ok(toolAfterResult.reasons.includes('final_answer_before_last_tool'));
});

test('validateDshV4RunEvents rejects missing step/step-end and turn-end', () => {
  const noTurnEnd = validDshV4Events().filter((event) => event.type !== 'turn/end');
  const noTurnEndResult = validateDshV4RunEvents(noTurnEnd);
  assert.equal(noTurnEndResult.ok, false);
  assert.equal(noTurnEndResult.turnEndPresent, false);
  assert.ok(noTurnEndResult.reasons.includes('turn_end_missing'));

  const failedTurn = validDshV4Events();
  failedTurn[failedTurn.length - 1].data.reason = {
    kind: 'error',
    error: { message: 'boom', code: 'UNKNOWN' },
  };
  const failedTurnResult = validateDshV4RunEvents(failedTurn);
  assert.equal(failedTurnResult.ok, false);
  assert.equal(failedTurnResult.turnEndCompleted, false);
  assert.ok(failedTurnResult.reasons.includes('turn_not_completed:error'));

  const noStepEnd = validDshV4Events().filter((event) => (
    !(event.type === 'step/end' && event.data?.step === 2)
  ));
  const noStepEndResult = validateDshV4RunEvents(noStepEnd);
  assert.equal(noStepEndResult.ok, false);
  assert.equal(noStepEndResult.stepEndAfterFinal, false);
  assert.ok(noStepEndResult.reasons.includes('step_end_missing'));
});

test('validateDshV4RunEvents rejects missing or zero usage', () => {
  const missingUsage = validDshV4Events();
  const finalAssistant = [...missingUsage].reverse().find((event) => event.type === 'assistant/message');
  delete finalAssistant.data.usage;
  const missingResult = validateDshV4RunEvents(missingUsage);
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.usagePresent, false);
  assert.ok(missingResult.reasons.includes('usage_missing'));

  const zeroUsage = validDshV4Events().map((event) => {
    if (event.type !== 'assistant/message') return event;
    return {
      ...event,
      data: {
        ...event.data,
        usage: makeUsage({
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 0,
        }),
      },
    };
  });
  const zeroResult = validateDshV4RunEvents(zeroUsage);
  assert.equal(zeroResult.ok, false);
  assert.equal(zeroResult.usagePresent, true);
  assert.equal(zeroResult.usageReal, false);
  assert.ok(zeroResult.reasons.includes('usage_not_real'));
});

test('validateDshV4RunEvents rejects a trace with all step events removed', () => {
  const noSteps = validDshV4Events().filter(
    (event) => event.type !== 'step/start' && event.type !== 'step/end',
  );
  const result = validateDshV4RunEvents(noSteps);
  assert.equal(result.ok, false);
  assert.equal(result.stepEndAfterFinal, false);
  assert.ok(result.reasons.includes('step_events_missing'));
  assert.ok(result.reasons.includes('step_end_missing'));
});

test('validateDshV4RunEvents rejects zero usage on only the final assistant message', () => {
  const finalZero = validDshV4Events();
  const finalAssistant = [...finalZero].reverse().find((event) => event.type === 'assistant/message');
  finalAssistant.data.usage = makeUsage({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  });
  const result = validateDshV4RunEvents(finalZero);
  assert.equal(result.ok, false);
  assert.equal(result.usagePresent, true);
  assert.equal(result.usageEachAssistantPositive, false);
  assert.equal(result.usageReal, false);
  assert.ok(result.reasons.includes('usage_not_real'));
});

test('validateDshV4RunEvents rejects MCP tools/events and corrupt trace lines', () => {
  const withMcp = validDshV4Events().map((event) => {
    if (event.type === 'tool/call') {
      return { ...event, data: { ...event.data, name: 'mcp__lavatory__read' } };
    }
    if (event.type === 'assistant/message' && event.data?.step === 1) {
      const content = event.data.message.content.map((block) => (
        block.type === 'tool-call' ? { ...block, name: 'mcp__lavatory__read' } : block
      ));
      return { ...event, data: { ...event.data, message: { ...event.data.message, content } } };
    }
    return event;
  });
  const mcpResult = validateDshV4RunEvents(withMcp);
  assert.equal(mcpResult.ok, false);
  assert.equal(mcpResult.mcpDetected, true);
  assert.ok(mcpResult.reasons.includes('mcp_detected'));

  const parsed = parseSessionV4Jsonl('{"type":"session"}\nnot-json\n');
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.corruptLines, 1);
  const corruptResult = validateDshV4RunEvents(parsed.events, { corruptLines: parsed.corruptLines });
  assert.equal(corruptResult.ok, false);
  assert.ok(corruptResult.reasons.includes('corrupt_trace_lines:1'));
});

test('parseKey accepts new numeric rep starting at 4 and rejects invalid arms', () => {
  const key = parseKey('win:4:A');
  assert.equal(key.taskId, 'win');
  assert.equal(key.rep, '4');
  assert.equal(key.arm, 'A');
  assert.equal(key.runDirName, 'win-4-A');
  assert.throws(() => parseKey('win:4:C'));
  assert.throws(() => parseKey('win:4:a'));
});

test('buildPrompt keeps A memory-free and gives B only the same index prefix', () => {
  const task = { prompt: 'TASK_PROMPT', targets: ['should-not-appear.mjs'] };
  const index = 'INDEX_PREFIX_LINE';
  const a = buildPrompt(task, 'A', index);
  assert.ok(a.startsWith('TASK_PROMPT'));
  assert.equal(a.includes(index), false);
  assert.equal(a.includes('should-not-appear.mjs'), false);
  assert.equal(/\bmemory\b/i.test(a), false);
  const b = buildPrompt(task, 'B', index);
  assert.ok(b.startsWith(`${index}\n\nTASK_PROMPT`));
  assert.equal(b.includes('should-not-appear.mjs'), false);
});

test('containsSessionLogDeliveryAccepted detects the durable confirmation event', () => {
  assert.equal(
    containsSessionLogDeliveryAccepted(
      '{"type":"event","event":"session-log-deepseek/delivery-accepted"}',
    ),
    true,
  );
  assert.equal(containsSessionLogDeliveryAccepted('{"type":"assistant/message"}'), false);
});
