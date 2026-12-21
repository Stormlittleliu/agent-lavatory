import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from '../src/capture/residue.mjs';
import { resolveProject } from '../src/core/project.mjs';
import { captureAllowed } from '../src/history/history-public.mjs';
import { queryHistory } from '../src/history/history-query.mjs';
import {
  appendCaptureError,
  mapAntigravityHookToResidueEvent,
  neutralJsonFor,
  runAntigravityHook,
} from '../antigravity-residue-hook.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_PATH = path.join(REPO_ROOT, 'antigravity-residue-hook.mjs');
const OPENAI_SECRET = 'sk-abc123456789012345';
const GITHUB_SECRET = 'ghp_1234567890abcdef1234';
const BEARER_SECRET = 'supersecrettoken1234567890';

function makeTempRoot(t, prefix = 'lavatory-ag-hook-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup after all stores have been closed.
    }
  });
  return root;
}

function makeProject(t, name = 'project') {
  const root = makeTempRoot(t, 'lavatory-ag-project-');
  const project = path.join(root, name);
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  return { root, project };
}

function hookEnv(dataDir, extra = {}) {
  const env = { ...process.env, LAVATORY_HOME: dataDir };
  delete env.LAVATORY_PROJECT;
  delete env.PROJECT_DOCS_PROJECT;
  delete env.PROJECT_DOCS_HOME;
  delete env.LAVATORY_CAPTURE_PROJECTS;
  return { ...env, ...extra };
}

function allowedEnv(dataDir, projectDirOrId, extra = {}) {
  const projectId =
    fs.existsSync(projectDirOrId)
      ? resolveProject({ cwd: projectDirOrId, env: {} })
      : projectDirOrId;
  return hookEnv(dataDir, {
    LAVATORY_CAPTURE_PROJECTS: projectId,
    ...extra,
  });
}

function spawnHook(input, env, cwd) {
  return spawnSync(process.execPath, [HOOK_PATH], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env,
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
}

function sampleInput(overrides = {}) {
  return {
    hookEventName: 'SessionStart',
    conversationId: 'conv-1',
    cwd: 'E:/placeholder',
    modelName: 'gemini-3-pro',
    ...overrides,
  };
}

test('neutralJsonFor returns strict protojson for every event class', () => {
  assert.equal(neutralJsonFor('PreToolUse'), '{"decision":"allow"}\n');
  assert.equal(neutralJsonFor('Stop'), '{"decision":"allow"}\n');
  for (const eventType of [
    'SessionStart',
    'PreInvocation',
    'PostInvocation',
    'PostToolUse',
    'UnknownEvent',
    '',
    null,
    undefined,
  ]) {
    const out = neutralJsonFor(eventType);
    assert.equal(out, '{}\n', `unexpected neutral json for ${String(eventType)}`);
    assert.deepEqual(JSON.parse(out), {});
  }
  assert.equal(neutralJsonFor('Stop').includes('continue'), false);
  assert.equal(neutralJsonFor('PreToolUse').includes('additionalContext'), false);
});

test('mapAntigravityHookToResidueEvent maps envelope fields and resolves project precedence', (t) => {
  const { project } = makeProject(t);
  const nested = path.join(project, 'packages', 'sub');
  fs.mkdirSync(nested, { recursive: true });
  const dataDir = path.join(makeTempRoot(t, 'lavatory-ag-map-'), 'data');
  const expectedProject = resolveProject({ cwd: project, env: {} });

  // 1. Standard cwd mapping with stepIdx
  const preTool = sampleInput({
    hookEventName: 'PreToolUse',
    conversationId: 'conv-map',
    cwd: project,
    stepIdx: 4,
    toolCall: { id: 'tc-1', name: 'read_file', args: { path: 'a.txt' } },
  });
  const mapped = mapAntigravityHookToResidueEvent(preTool, {
    env: hookEnv(dataDir),
    now: 1797420000123,
  });
  assert.deepEqual(mapped, {
    host: 'antigravity',
    project: expectedProject,
    session_id: 'conv-map',
    seq: null,
    parent_session_id: null,
    agent_id: null,
    agent_path: null,
    event_type: 'PreToolUse',
    turn: null,
    step: '4',
    occurred_at: 1797420000123,
    cwd: project,
    payload: preTool,
  });

  // 2. Nested git subdir resolves to git repo root
  const nestedEvent = mapAntigravityHookToResidueEvent(
    sampleInput({ cwd: nested, stepIdx: Number.NaN }),
    { env: hookEnv(dataDir), now: 1797420000124 },
  );
  assert.equal(nestedEvent.project, expectedProject);
  assert.equal(nestedEvent.cwd, nested);
  assert.equal(nestedEvent.step, null);

  // 3. LAVATORY_PROJECT override wins over cwd and workspacePaths
  const overrideEvent = mapAntigravityHookToResidueEvent(
    sampleInput({ cwd: project, workspacePaths: [nested] }),
    { env: hookEnv(dataDir, { LAVATORY_PROJECT: 'custom-proj' }), now: 1797420000125 },
  );
  assert.equal(overrideEvent.project, 'custom-proj');

  // 4. Legacy PROJECT_DOCS_PROJECT works when LAVATORY_PROJECT is absent
  const legacyOverride = mapAntigravityHookToResidueEvent(
    sampleInput({ cwd: project }),
    { env: hookEnv(dataDir, { PROJECT_DOCS_PROJECT: 'legacy-proj' }), now: 1797420000126 },
  );
  assert.equal(legacyOverride.project, 'legacy-proj');

  // 5. Explicit projectOverride option wins over env and cwd
  const explicitOverride = mapAntigravityHookToResidueEvent(
    sampleInput({ cwd: project }),
    {
      env: hookEnv(dataDir, { LAVATORY_PROJECT: 'custom-proj' }),
      now: 1797420000127,
      projectOverride: null,
    },
  );
  assert.equal(explicitOverride.project, null);

  // 6. workspacePaths[0] fallback when cwd is missing or unresolvable
  const wsOnly = mapAntigravityHookToResidueEvent(
    {
      hookEventName: 'SessionStart',
      conversationId: 'conv-ws',
      workspacePaths: [nested],
    },
    { env: hookEnv(dataDir), now: 1797420000128 },
  );
  assert.equal(wsOnly.project, expectedProject);
  assert.equal(wsOnly.cwd, nested);

  const missingCwdPath = path.join(project, 'does-not-exist-subdir');
  const badCwdFallback = mapAntigravityHookToResidueEvent(
    {
      hookEventName: 'SessionStart',
      conversationId: 'conv-bad-cwd',
      cwd: missingCwdPath,
      workspacePaths: [project],
    },
    { env: hookEnv(dataDir), now: 1797420000129 },
  );
  assert.equal(badCwdFallback.project, expectedProject);
  assert.equal(badCwdFallback.cwd, missingCwdPath);

  // 7. Missing both cwd and workspacePaths returns null, NEVER falls back to process.cwd()
  const unscoped = mapAntigravityHookToResidueEvent(
    { hookEventName: 'SessionStart', conversationId: 'conv-unscoped' },
    { env: hookEnv(dataDir), now: 1797420000130 },
  );
  assert.equal(unscoped.project, null);
  assert.equal(unscoped.cwd, null);
  assert.notEqual(unscoped.project, resolveProject({ cwd: process.cwd(), env: {} }));

  // 8. Unresolvable cwd and workspacePaths also returns null
  const unresolvable = mapAntigravityHookToResidueEvent(
    {
      hookEventName: 'SessionStart',
      conversationId: 'conv-unresolvable',
      cwd: missingCwdPath,
      workspacePaths: [path.join(project, 'also-missing')],
    },
    { env: hookEnv(dataDir), now: 1797420000131 },
  );
  assert.equal(unresolvable.project, null);

  // 9. Input validation rejects non-object or missing required fields
  assert.throws(() => mapAntigravityHookToResidueEvent(null), TypeError);
  assert.throws(() => mapAntigravityHookToResidueEvent([]), TypeError);
  assert.throws(
    () => mapAntigravityHookToResidueEvent({ hookEventName: '', conversationId: 'c' }),
    TypeError,
  );
  assert.throws(
    () => mapAntigravityHookToResidueEvent({ hookEventName: 'Stop', conversationId: '' }),
    TypeError,
  );
});

test('capture gate is closed by default, never opens or creates store, and keeps stdout neutral', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-ag-off-'), 'data');
  const env = hookEnv(dataDir);

  for (const [hookEventName, expectedStdout] of [
    ['PreToolUse', '{"decision":"allow"}\n'],
    ['Stop', '{"decision":"allow"}\n'],
    ['SessionStart', '{}\n'],
  ]) {
    const input = sampleInput({
      hookEventName,
      conversationId: 'conv-off',
      cwd: project,
    });
    let storeOpened = false;
    const api = runAntigravityHook({
      stdinText: JSON.stringify(input),
      env,
      storeFactory: () => {
        storeOpened = true;
        throw new Error('store must not open');
      },
    });
    assert.equal(api.ok, false);
    assert.equal(api.reason, 'capture_disabled');
    assert.equal(api.stdout, expectedStdout);
    assert.equal(storeOpened, false);
    assert.equal(fs.existsSync(dataDir), false);

    const cli = spawnHook(input, env, project);
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(cli.stdout, expectedStdout);
    assert.equal(fs.existsSync(dataDir), false);
  }
});

test('denied projects, adjacent prefix paths, and unscoped events never open or create store', (t) => {
  const { root, project } = makeProject(t, 'project');
  const other = path.join(root, 'other');
  const adjacent = path.join(root, 'project-evil');
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  fs.mkdirSync(path.join(adjacent, '.git'), { recursive: true });
  const dataDir = path.join(root, 'data');
  const env = allowedEnv(dataDir, project);

  assert.equal(captureAllowed(resolveProject({ cwd: project, env: {} }), env), true);
  assert.equal(captureAllowed(resolveProject({ cwd: other, env: {} }), env), false);
  assert.equal(captureAllowed(resolveProject({ cwd: adjacent, env: {} }), env), false);

  for (const candidate of [
    sampleInput({ hookEventName: 'PreToolUse', conversationId: 'conv-other', cwd: other }),
    sampleInput({ hookEventName: 'Stop', conversationId: 'conv-adjacent', cwd: adjacent }),
    { hookEventName: 'SessionStart', conversationId: 'conv-null-project' },
  ]) {
    let storeOpened = false;
    const result = runAntigravityHook({
      stdinText: JSON.stringify(candidate),
      env,
      storeFactory: () => {
        storeOpened = true;
        throw new Error('store must not open');
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'capture_disabled');
    assert.equal(result.stdout, neutralJsonFor(candidate.hookEventName));
    assert.equal(storeOpened, false);
    assert.equal(fs.existsSync(dataDir), false);
  }
});

test('black-box hook captures all 6 events, strips secrets/reasoning, and projects via queryHistory', (t) => {
  const { project } = makeProject(t);
  const nested = path.join(project, 'src', 'feature');
  fs.mkdirSync(nested, { recursive: true });
  const dataDir = path.join(makeTempRoot(t, 'lavatory-ag-bb-'), 'data');
  const projectId = resolveProject({ cwd: project, env: {} });
  const env = allowedEnv(dataDir, project);
  const sessionId = 'conv-e2e-1';

  const events = [
    {
      hookEventName: 'SessionStart',
      conversationId: sessionId,
      cwd: nested,
      workspacePaths: [project],
      modelName: 'gemini-3-pro',
      transcriptPath: 'C:/private/transcript.jsonl',
      artifactDirectoryPath: 'C:/private/artifacts',
      thinking: 'hidden startup thought',
      leak_probe: { nested: 'do-not-store' },
    },
    {
      hookEventName: 'PreInvocation',
      conversationId: sessionId,
      workspacePaths: [project],
      invocationNum: 0,
      initialNumSteps: 0,
      lastUserInput: `Please inspect key ${OPENAI_SECRET}`,
      reasoning: 'hidden reasoning',
      leak_probe: 'do-not-store',
    },
    {
      hookEventName: 'PreToolUse',
      conversationId: sessionId,
      cwd: project,
      stepIdx: 1,
      toolCall: {
        id: 'call-1',
        name: 'read_file',
        args: {
          path: 'README.md',
          apiKey: 'secret-api-value',
          note: `token ${GITHUB_SECRET}`,
          reasoning: 'hidden tool reasoning',
        },
      },
      leak_probe: 'do-not-store',
    },
    {
      hookEventName: 'PostToolUse',
      conversationId: sessionId,
      cwd: project,
      stepIdx: 1,
      toolCall: {
        id: 'call-1',
        name: 'read_file',
        args: { path: 'README.md', extra: 'should-be-stripped-in-post' },
      },
      leak_probe: 'do-not-store',
    },
    {
      hookEventName: 'PreInvocation',
      conversationId: sessionId,
      cwd: project,
      invocationNum: 1,
      initialNumSteps: 2,
      lastUserInput: `Please inspect key ${OPENAI_SECRET}`,
      leak_probe: 'do-not-store',
    },
    {
      hookEventName: 'PreToolUse',
      conversationId: sessionId,
      cwd: project,
      stepIdx: 2,
      toolCall: {
        id: 'call-2',
        name: 'run_command',
        args: { command: 'npm test' },
      },
    },
    {
      hookEventName: 'PostToolUse',
      conversationId: sessionId,
      cwd: project,
      stepIdx: 2,
      toolCall: {
        id: 'call-2',
        name: 'run_command',
      },
      error: `Command failed: Authorization: Bearer ${BEARER_SECRET}`,
    },
    {
      hookEventName: 'PostInvocation',
      conversationId: sessionId,
      cwd: project,
      invocationNum: 1,
      initialNumSteps: 2,
      lastUserInput: 'must not be stored in PostInvocation',
      leak_probe: 'do-not-store',
    },
    {
      hookEventName: 'Stop',
      conversationId: sessionId,
      cwd: project,
      executionNum: 1,
      terminationReason: 'completed',
      fullyIdle: true,
      continuationActive: false,
      lastUserInput: 'must not be stored in Stop',
      thinking: 'hidden stop thought',
      leak_probe: 'do-not-store',
    },
  ];

  for (const event of events) {
    const result = spawnHook(event, env, project);
    assert.equal(result.status, 0, `${event.hookEventName} failed: ${result.stderr}`);
    const expectedStdout =
      event.hookEventName === 'PreToolUse' || event.hookEventName === 'Stop'
        ? '{"decision":"allow"}\n'
        : '{}\n';
    assert.equal(result.stdout, expectedStdout, `${event.hookEventName} stdout mismatch`);
    const parsedStdout = JSON.parse(result.stdout);
    assert.equal(Object.hasOwn(parsedStdout, 'additionalContext'), false);
    assert.equal(parsedStdout.decision === 'continue', false);
  }

  // Verify raw residue store contents and sanitization
  const store = openResidueStore({ dataDir });
  try {
    const rows = store.readSession({ host: 'antigravity', session_id: sessionId, limit: 100 });
    assert.equal(rows.length, events.length);
    assert.deepEqual(
      rows.map((row) => row.event_type),
      events.map((event) => event.hookEventName),
    );
    assert.deepEqual(
      rows.map((row) => row.seq),
      events.map((_, index) => index + 1),
    );
    assert.equal(rows.every((row) => row.project === projectId), true);
    assert.equal(rows[0].cwd, nested);
    assert.equal(rows[1].cwd, project);
    assert.equal(rows[2].step, '1');
    assert.equal(rows[3].step, '1');
    assert.equal(rows[5].step, '2');
    assert.equal(rows[6].step, '2');
    assert.equal(rows[0].step, null);

    const allJson = JSON.stringify(rows);
    assert.equal(allJson.includes(OPENAI_SECRET), false);
    assert.equal(allJson.includes(GITHUB_SECRET), false);
    assert.equal(allJson.includes(BEARER_SECRET), false);
    assert.equal(allJson.includes('secret-api-value'), false);
    assert.equal(allJson.includes('do-not-store'), false);
    assert.equal(allJson.includes('transcriptPath'), false);
    assert.equal(allJson.includes('artifactDirectoryPath'), false);
    assert.equal(allJson.includes('hidden startup thought'), false);
    assert.equal(allJson.includes('hidden reasoning'), false);
    assert.equal(allJson.includes('hidden tool reasoning'), false);
    assert.equal(allJson.includes('hidden stop thought'), false);
    assert.equal(allJson.includes('should-be-stripped-in-post'), false);

    assert.deepEqual(rows[0].payload, { modelName: 'gemini-3-pro' });
    assert.match(rows[1].payload.lastUserInput, /\[REDACTED:openai-key\]/);
    assert.equal(Object.hasOwn(rows[4].payload, 'lastUserInput'), false);
    assert.equal(rows[2].payload.toolCall.args.apiKey, '[REDACTED]');
    assert.match(rows[2].payload.toolCall.args.note, /\[REDACTED:github-token\]/);
    assert.equal(Object.hasOwn(rows[2].payload.toolCall.args, 'reasoning'), false);
    assert.deepEqual(rows[3].payload, {
      stepIdx: 1,
      toolCall: { id: 'call-1', name: 'read_file' },
    });
    assert.match(rows[6].payload.error, /\[REDACTED/);
    assert.deepEqual(rows[7].payload, { invocationNum: 1, initialNumSteps: 2 });
    assert.deepEqual(rows[8].payload, {
      executionNum: 1,
      terminationReason: 'completed',
      fullyIdle: true,
      continuationActive: false,
    });
  } finally {
    store.close();
  }

  // Verify end-to-end projection through queryHistory
  const list = queryHistory('history_list', { host: 'antigravity' }, { dataDir, project: projectId });
  assert.equal(list.ok, true);
  assert.equal(list.items.length, 1);
  assert.deepEqual(list.items[0], {
    project: projectId,
    host: 'antigravity',
    session_id: sessionId,
    parent_session_id: null,
    event_count: 9,
    first_seq: 1,
    last_seq: 9,
  });

  const timeline = queryHistory(
    'history_timeline',
    { host: 'antigravity', session_id: sessionId },
    { dataDir, project: projectId },
  );
  assert.equal(timeline.ok, true);
  assert.equal(timeline.items.length, 3);

  const messages = timeline.items.filter((item) => item.kind === 'message');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].role, 'user');
  assert.match(messages[0].text, /Please inspect key \[REDACTED:openai-key\]/);
  assert.equal(messages[0].ref.seq, 2);

  const actions = timeline.items.filter((item) => item.kind === 'action');
  assert.equal(actions.length, 2);
  assert.equal(actions[0].call_id, 'call-1');
  assert.equal(actions[0].name, 'read_file');
  assert.equal(actions[0].status, 'success');
  assert.equal(actions[0].ref.seq, 3);
  assert.equal(actions[1].call_id, 'call-2');
  assert.equal(actions[1].name, 'run_command');
  assert.equal(actions[1].status, 'error');
  assert.equal(actions[1].ref.seq, 6);

  const action1 = queryHistory(
    'history_action',
    { host: 'antigravity', session_id: sessionId, seq: 3 },
    { dataDir, project: projectId },
  );
  assert.equal(action1.ok, true);
  assert.equal(action1.items.length, 1);
  assert.equal(action1.items[0].call_id, 'call-1');
  assert.equal(action1.items[0].status, 'success');
  assert.equal(action1.items[0].arguments.includes('secret-api-value'), false);
  assert.equal(action1.items[0].arguments.includes(GITHUB_SECRET), false);
  assert.equal(action1.items[0].results.length, 1);
  assert.equal(action1.items[0].results[0].ref.seq, 4);

  const action2 = queryHistory(
    'history_action',
    { host: 'antigravity', session_id: sessionId, seq: 7 },
    { dataDir, project: projectId },
  );
  assert.equal(action2.ok, true);
  assert.equal(action2.items.length, 1);
  assert.equal(action2.items[0].call_id, 'call-2');
  assert.equal(action2.items[0].status, 'error');
  assert.equal(action2.items[0].results.length, 1);
  assert.equal(action2.items[0].results[0].ref.seq, 7);
  assert.match(action2.items[0].results[0].text, /Command failed/);
  assert.equal(action2.items[0].results[0].text.includes(BEARER_SECRET), false);
});

test('identical repeated hook payloads are not deduplicated by content', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-ag-repeat-'), 'data');
  const env = allowedEnv(dataDir, project);
  const input = sampleInput({
    hookEventName: 'PreInvocation',
    conversationId: 'conv-repeat',
    cwd: project,
    invocationNum: 0,
    initialNumSteps: 0,
    lastUserInput: 'same prompt',
  });
  for (let i = 0; i < 2; i += 1) {
    const result = spawnHook(input, env, project);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '{}\n');
  }
  const store = openResidueStore({ dataDir });
  try {
    const rows = store.readSession({ host: 'antigravity', session_id: 'conv-repeat', limit: 10 });
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row.seq), [1, 2]);
    assert.deepEqual(
      rows.map((row) => row.payload.lastUserInput),
      ['same prompt', 'same prompt'],
    );
  } finally {
    store.close();
  }
});

test('malformed JSON, invalid inputs, and store failures are isolated with neutral stdout and safe error log', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-ag-fail-'), 'data');
  const env = allowedEnv(dataDir, project);
  const errorFile = path.join(dataDir, 'capture-errors.jsonl');

  // 1. Malformed JSON via black-box child process
  const badJsonCli = spawnHook(`{not-json "${OPENAI_SECRET}"`, env, project);
  assert.equal(badJsonCli.status, 0);
  assert.equal(badJsonCli.stdout, '{}\n');
  assert.equal(fs.existsSync(errorFile), true);

  // 2. Valid JSON missing conversationId on PreToolUse preserves allow decision
  const missingConv = runAntigravityHook({
    stdinText: JSON.stringify({
      hookEventName: 'PreToolUse',
      cwd: project,
      toolCall: { id: 'tc-bad', name: 'bash', args: { secret: OPENAI_SECRET } },
    }),
    env,
  });
  assert.equal(missingConv.ok, false);
  assert.equal(missingConv.stdout, '{"decision":"allow"}\n');
  assert.equal(missingConv.error_code, 'TypeError');

  // 3. Store factory failure on Stop preserves allow decision and isolates secrets
  const factoryFail = runAntigravityHook({
    stdinText: JSON.stringify(
      sampleInput({
        hookEventName: 'Stop',
        conversationId: 'conv-fail-1',
        cwd: project,
        terminationReason: `stopped after ${OPENAI_SECRET}`,
      }),
    ),
    env,
    storeFactory: () => {
      const err = new Error(`simulated store failure ${OPENAI_SECRET}`);
      err.code = 'EIO';
      err.raw_prompt = OPENAI_SECRET;
      err.details = { secret: GITHUB_SECRET };
      throw err;
    },
  });
  assert.equal(factoryFail.ok, false);
  assert.equal(factoryFail.stdout, '{"decision":"allow"}\n');
  assert.equal(factoryFail.error_code, 'EIO');

  // 4. appendEvents failure closes the store in finally
  let closed = false;
  const appendFail = runAntigravityHook({
    stdinText: JSON.stringify(
      sampleInput({
        hookEventName: 'PostToolUse',
        conversationId: 'conv-fail-2',
        cwd: project,
        toolCall: { id: 'tc-2', name: 'bash' },
      }),
    ),
    env,
    storeFactory: () => ({
      appendEvents() {
        const err = new Error(`write failed ${BEARER_SECRET}`);
        err.code = 'ERR_SQLITE_ERROR';
        throw err;
      },
      close() {
        closed = true;
      },
    }),
  });
  assert.equal(appendFail.ok, false);
  assert.equal(appendFail.stdout, '{}\n');
  assert.equal(appendFail.error_code, 'ERR_SQLITE_ERROR');
  assert.equal(closed, true);

  // 5. Direct appendCaptureError strips custom fields and unsafe codes/event_types
  appendCaptureError(
    {
      captured_at: 'not-a-timestamp',
      host: 'ignored',
      event_type: `bad event ${OPENAI_SECRET}`,
      error_code: `SECRET_${OPENAI_SECRET}`,
      payload: { secret: GITHUB_SECRET },
      extra: BEARER_SECRET,
    },
    env,
  );

  // Verify every logged line in capture-errors.jsonl is minimal and secret-free
  const logText = fs.readFileSync(errorFile, 'utf8');
  assert.equal(logText.includes(OPENAI_SECRET), false);
  assert.equal(logText.includes(GITHUB_SECRET), false);
  assert.equal(logText.includes(BEARER_SECRET), false);
  assert.equal(logText.includes('raw_prompt'), false);
  assert.equal(logText.includes('details'), false);
  assert.equal(logText.includes('stopped after'), false);

  const records = logText
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(records.length, 5);
  for (const record of records) {
    assert.deepEqual(Object.keys(record).sort(), [
      'captured_at',
      'error_code',
      'event_type',
      'host',
    ]);
    assert.equal(record.host, 'antigravity');
    assert.match(
      record.captured_at,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/,
    );
  }
  assert.equal(records[0].event_type, null);
  assert.equal(records[0].error_code, 'SyntaxError');
  assert.equal(records[1].event_type, 'PreToolUse');
  assert.equal(records[1].error_code, 'TypeError');
  assert.equal(records[2].event_type, 'Stop');
  assert.equal(records[2].error_code, 'EIO');
  assert.equal(records[3].event_type, 'PostToolUse');
  assert.equal(records[3].error_code, 'ERR_SQLITE_ERROR');
  assert.equal(records[4].event_type, null);
  assert.equal(records[4].error_code, 'CAPTURE_FAILED');
});

test('antigravity hook keeps parent_session_id null without guessing from env or unverified fields', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-ag-parent-'), 'data');
  const env = allowedEnv(dataDir, project, {
    ANTIGRAVITY_CONVERSATION_ID: 'child-conv-1',
    ANTIGRAVITY_ROOT_CONVERSATION_ID: 'root-conv-0',
  });
  const input = sampleInput({
    hookEventName: 'SessionStart',
    conversationId: 'child-conv-1',
    parentConversationId: 'guessed-parent-1',
    cwd: project,
  });

  const mapped = mapAntigravityHookToResidueEvent(input, { env, now: 1797420000200 });
  assert.equal(mapped.session_id, 'child-conv-1');
  assert.equal(mapped.parent_session_id, null);
  assert.equal(mapped.agent_id, null);
  assert.equal(mapped.agent_path, null);

  const result = spawnHook(input, env, project);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '{}\n');

  const store = openResidueStore({ dataDir });
  try {
    const rows = store.readSession({ host: 'antigravity', session_id: 'child-conv-1', limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].parent_session_id, null);
    assert.equal(rows[0].agent_id, null);
    assert.equal(rows[0].agent_path, null);
  } finally {
    store.close();
  }
});
