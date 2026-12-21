import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from '../src/capture/residue.mjs';
import { resolveProject } from '../src/core/project.mjs';
import { initLocalProject } from '../src/core/local-project.mjs';
import { captureAllowed, publicPayload } from '../src/history/history-public.mjs';
import { queryHistory } from '../src/history/history-query.mjs';
import {
  appendCaptureError,
  mapClaudeHookToResidueEvent,
  runClaudeHook,
} from '../claude-residue-hook.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_PATH = path.join(REPO_ROOT, 'claude-residue-hook.mjs');
const SECRET = 'sk-abc123456789012345';
const GITHUB_SECRET = 'ghp_1234567890abcdef1234';

function makeTempRoot(t, prefix = 'lavatory-claude-hook-') {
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

function makeProject(t) {
  const root = makeTempRoot(t, 'lavatory-claude-project-');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  return { root, project };
}

function hookEnv(dataDir, extra = {}) {
  const env = { ...process.env, LAVATORY_HOME: dataDir };
  delete env.LAVATORY_PROJECT;
  delete env.PROJECT_DOCS_PROJECT;
  delete env.PROJECT_DOCS_HOME;
  delete env.LAVATORY_CAPTURE_PROJECTS;
  delete env.LAVATORY_ROOT;
  return { ...env, ...extra };
}

function allowedEnv(dataDir, project, extra = {}) {
  return hookEnv(dataDir, {
    LAVATORY_CAPTURE_PROJECTS: resolveProject({ cwd: project, env: {} }),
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
    hook_event_name: 'UserPromptSubmit',
    session_id: 'claude-sess-1',
    cwd: 'E:/placeholder',
    transcript_path: 'C:/ignored/transcript.jsonl',
    permission_mode: 'default',
    prompt: 'hello',
    ...overrides,
  };
}

function escapePowerShellPath(value) {
  return value.replaceAll('`', '``').replaceAll('$', '`$').replaceAll('"', '`"');
}

test('maps Claude hook input mechanically into a residue envelope', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-map-'), 'data');
  const input = sampleInput({
    cwd: project,
    turn_id: 'turn-1',
    prompt: 'hello claude residue',
    transcript_path: 'C:/ignored/transcript.jsonl',
    agent_transcript_path: 'C:/ignored/agent.jsonl',
    permission_mode: 'bypassPermissions',
  });
  const event = mapClaudeHookToResidueEvent(input, {
    env: hookEnv(dataDir),
    now: 1797420000123,
  });
  assert.equal(event.host, 'claude');
  assert.equal(event.project, resolveProject({ cwd: project, env: {} }));
  assert.equal(event.session_id, 'claude-sess-1');
  assert.equal(event.event_type, 'UserPromptSubmit');
  assert.equal(event.turn, 'turn-1');
  assert.equal(event.step, null);
  assert.equal(event.occurred_at, 1797420000123);
  assert.equal(event.cwd, project);
  assert.deepEqual(event.payload, input);
  assert.equal(Object.hasOwn(event, 'seq'), false);
});

test('resolves project via input.cwd -> LAVATORY_PROJECT/PROJECT_DOCS_PROJECT -> null (never process.cwd())', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-proj-'), 'data');
  const baseEnv = hookEnv(dataDir);

  // No cwd, no env project -> null (must not fall back to process.cwd())
  const noCwd = mapClaudeHookToResidueEvent(
    { hook_event_name: 'SessionStart', session_id: 's1' },
    { env: baseEnv, now: 1797420000001 },
  );
  assert.equal(noCwd.project, null);
  assert.equal(noCwd.cwd, null);
  assert.equal(noCwd.turn, null);

  // Nonexistent cwd with LAVATORY_PROJECT -> falls back to LAVATORY_PROJECT
  const envFallback = mapClaudeHookToResidueEvent(
    {
      hook_event_name: 'SessionStart',
      session_id: 's2',
      cwd: path.join(project, 'does-not-exist'),
    },
    { env: hookEnv(dataDir, { LAVATORY_PROJECT: 'explicit-proj' }), now: 1797420000002 },
  );
  assert.equal(envFallback.project, 'explicit-proj');

  // Legacy PROJECT_DOCS_PROJECT fallback when cwd is omitted
  const legacyFallback = mapClaudeHookToResidueEvent(
    { hook_event_name: 'SessionStart', session_id: 's3' },
    { env: hookEnv(dataDir, { PROJECT_DOCS_PROJECT: 'legacy-proj' }), now: 1797420000003 },
  );
  assert.equal(legacyFallback.project, 'legacy-proj');

  // Invalid inputs reject cleanly
  assert.throws(() => mapClaudeHookToResidueEvent(null), /JSON object/);
  assert.throws(
    () => mapClaudeHookToResidueEvent({ session_id: 's1' }),
    /hook_event_name/,
  );
  assert.throws(
    () => mapClaudeHookToResidueEvent({ hook_event_name: 'Stop' }),
    /session_id/,
  );
});

test('black-box hook captures all Claude event types with filtered payload and empty stdout', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-bb-'), 'data');
  const env = allowedEnv(dataDir, project);
  const events = [
    ['SessionStart', { source: 'startup', model: 'claude-sonnet-4-6' }],
    [
      'UserPromptSubmit',
      {
        prompt: `use ${SECRET}`,
        transcript_path: 'C:/ignored/transcript.jsonl',
        permission_mode: 'default',
      },
    ],
    [
      'PreToolUse',
      {
        tool_name: 'Bash',
        tool_use_id: 'tool-1',
        tool_input: { command: 'echo hi', api_key: 'secret-key' },
        agent_id: 'agent-1',
        agent_type: 'Explore',
        permission_mode: 'acceptEdits',
      },
    ],
    [
      'PostToolUse',
      {
        tool_name: 'Bash',
        tool_use_id: 'tool-1',
        tool_input: { command: 'echo hi' },
        tool_response: { stdout: 'hi', exit_code: 0 },
        agent_id: 'agent-1',
        agent_type: 'Explore',
      },
    ],
    [
      'PostToolUseFailure',
      {
        tool_name: 'Bash',
        tool_use_id: 'tool-2',
        tool_input: { command: 'sleep 99' },
        error: `interrupted with ${GITHUB_SECRET}`,
        is_interrupt: true,
        agent_transcript_path: 'C:/ignored/subagent.jsonl',
      },
    ],
    [
      'Stop',
      {
        last_assistant_message: 'done',
        stop_hook_active: false,
        transcript_path: 'C:/ignored/transcript.jsonl',
      },
    ],
    ['SubagentStart', { agent_id: 'agent-1', agent_type: 'Explore' }],
    [
      'SubagentStop',
      {
        agent_id: 'agent-1',
        agent_type: 'Explore',
        last_assistant_message: 'subagent done',
        stop_hook_active: true,
        agent_transcript_path: 'C:/ignored/subagent.jsonl',
      },
    ],
    ['PreCompact', { trigger: 'auto', custom_instructions: 'drop' }],
    ['PostCompact', { trigger: 'manual', compact_summary: 'drop' }],
    ['SessionEnd', { reason: 'prompt_input_exit' }],
  ];

  for (const [hook_event_name, extra] of events) {
    const input = sampleInput({
      hook_event_name,
      session_id: 'sess-claude-bb',
      cwd: project,
      ...extra,
      leak_probe: { nested: 'do-not-store' },
    });
    const result = spawnHook(input, env, project);
    assert.equal(result.status, 0, `${hook_event_name} status: ${result.stderr}`);
    assert.equal(result.stdout, '', `${hook_event_name} must emit empty stdout`);
  }

  const store = openResidueStore({ dataDir });
  try {
    const rows = store.readSession({ host: 'claude', session_id: 'sess-claude-bb', limit: 100 });
    assert.equal(rows.length, events.length);
    assert.deepEqual(
      rows.map((row) => row.event_type),
      events.map(([name]) => name),
    );
    assert.deepEqual(
      rows.map((row) => row.seq),
      events.map((_, index) => index + 1),
    );
    assert.equal(rows[0].project, resolveProject({ cwd: project, env: {} }));
    assert.deepEqual(rows[0].payload, { source: 'startup', model: 'claude-sonnet-4-6' });

    const promptRow = rows.find((row) => row.event_type === 'UserPromptSubmit');
    assert.match(promptRow.payload.prompt, /\[REDACTED:openai-key\]/);
    assert.equal(JSON.stringify(promptRow).includes(SECRET), false);
    assert.equal(Object.hasOwn(promptRow.payload, 'transcript_path'), false);
    assert.equal(Object.hasOwn(promptRow.payload, 'permission_mode'), false);
    assert.equal(Object.hasOwn(promptRow.payload, 'leak_probe'), false);

    const pre = rows.find((row) => row.event_type === 'PreToolUse');
    assert.equal(pre.payload.tool_name, 'Bash');
    assert.equal(pre.payload.tool_use_id, 'tool-1');
    assert.deepEqual(pre.payload.tool_input, { command: 'echo hi', api_key: '[REDACTED]' });
    assert.equal(pre.payload.agent_id, 'agent-1');
    assert.equal(pre.payload.agent_type, 'Explore');
    assert.equal(Object.hasOwn(pre.payload, 'permission_mode'), false);

    const post = rows.find((row) => row.event_type === 'PostToolUse');
    assert.deepEqual(post.payload.tool_response, { stdout: 'hi', exit_code: 0 });

    const failure = rows.find((row) => row.event_type === 'PostToolUseFailure');
    assert.equal(failure.payload.is_interrupt, true);
    assert.match(failure.payload.error, /\[REDACTED:github-token\]/);
    assert.equal(JSON.stringify(failure).includes(GITHUB_SECRET), false);
    assert.equal(Object.hasOwn(failure.payload, 'agent_transcript_path'), false);

    const stop = rows.find((row) => row.event_type === 'Stop');
    assert.equal(stop.payload.last_assistant_message, 'done');
    assert.equal(stop.payload.stop_hook_active, false);

    const subagentStart = rows.find((row) => row.event_type === 'SubagentStart');
    assert.deepEqual(subagentStart.payload, { agent_id: 'agent-1', agent_type: 'Explore' });

    const subagentStop = rows.find((row) => row.event_type === 'SubagentStop');
    assert.deepEqual(subagentStop.payload, {
      agent_id: 'agent-1',
      agent_type: 'Explore',
      last_assistant_message: 'subagent done',
      stop_hook_active: true,
    });
    assert.equal(Object.hasOwn(subagentStop.payload, 'agent_transcript_path'), false);

    const preCompact = rows.find((row) => row.event_type === 'PreCompact');
    assert.deepEqual(preCompact.payload, { trigger: 'auto' });

    const postCompact = rows.find((row) => row.event_type === 'PostCompact');
    assert.deepEqual(postCompact.payload, { trigger: 'manual' });

    const sessionEnd = rows.find((row) => row.event_type === 'SessionEnd');
    assert.deepEqual(sessionEnd.payload, { reason: 'prompt_input_exit' });

    assert.equal(
      rows.some((row) => JSON.stringify(row.payload).includes('do-not-store')),
      false,
    );
  } finally {
    store.close();
  }
});

test('identical repeated hook payloads are not deduplicated by content', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-nohash-'), 'data');
  const env = allowedEnv(dataDir, project);
  const input = sampleInput({ session_id: 'sess-repeat', cwd: project, prompt: 'same prompt' });
  for (let i = 0; i < 2; i += 1) {
    const result = spawnHook(input, env, project);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
  }
  const store = openResidueStore({ dataDir });
  try {
    const rows = store.readSession({ host: 'claude', session_id: 'sess-repeat', limit: 10 });
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row.seq), [1, 2]);
    assert.deepEqual(rows.map((row) => row.payload.prompt), ['same prompt', 'same prompt']);
  } finally {
    store.close();
  }
});

test('capture failures are isolated, keep stdout empty, and log minimal host=claude error records without secrets', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-fail-'), 'data');
  const env = allowedEnv(dataDir, project);
  const rawInput = JSON.stringify(
    sampleInput({
      hook_event_name: 'Stop',
      session_id: 'sess-fail',
      cwd: project,
      last_assistant_message: `failed after seeing ${SECRET}`,
    }),
  );
  const result = runClaudeHook({
    rawInput,
    env,
    storeFactory: () => {
      const error = new Error(`simulated store failure ${SECRET}`);
      error.code = 'EIO';
      error.raw_prompt = SECRET;
      error.details = { raw: SECRET };
      throw error;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.stdout, '');

  appendCaptureError(
    {
      captured_at: 'bad-ts',
      host: 'ignored',
      event_type: `bad ${SECRET}`,
      error_code: `BAD_${SECRET}`,
      payload: { secret: GITHUB_SECRET },
    },
    env,
  );

  const errorFile = path.join(dataDir, 'capture-errors.jsonl');
  assert.equal(fs.existsSync(errorFile), true);
  const logText = fs.readFileSync(errorFile, 'utf8');
  assert.equal(logText.includes(SECRET), false);
  assert.equal(logText.includes(GITHUB_SECRET), false);
  assert.equal(logText.includes('failed after seeing'), false);
  assert.equal(logText.includes('raw_prompt'), false);
  assert.equal(logText.includes('details'), false);

  const records = logText
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(records.length, 2);
  assert.equal(records[0].host, 'claude');
  assert.equal(records[0].event_type, 'Stop');
  assert.equal(records[0].error_code, 'EIO');
  assert.equal(records[1].host, 'claude');
  assert.equal(records[1].event_type, null);
  assert.equal(records[1].error_code, 'CAPTURE_FAILED');
});

test('malformed hook JSON exits zero, writes empty stdout, and logs SyntaxError with host=claude', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-badjson-'), 'data');
  const result = spawnHook(`{not-json "${SECRET}"`, hookEnv(dataDir), project);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  const errorFile = path.join(dataDir, 'capture-errors.jsonl');
  assert.equal(fs.existsSync(errorFile), true);
  const logText = fs.readFileSync(errorFile, 'utf8');
  assert.equal(logText.includes(SECRET), false);
  const record = JSON.parse(logText.trim());
  assert.equal(record.host, 'claude');
  assert.equal(record.event_type, null);
  assert.equal(record.error_code, 'SyntaxError');
});

test('capture is off by default, creates no store, and keeps stdout empty', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-off-'), 'data');
  const env = hookEnv(dataDir);
  const input = sampleInput({
    hook_event_name: 'Stop',
    session_id: 'sess-off',
    cwd: project,
    last_assistant_message: `secret ${SECRET}`,
  });
  let storeOpened = false;
  const api = runClaudeHook({
    rawInput: JSON.stringify(input),
    env,
    storeFactory: () => {
      storeOpened = true;
      throw new Error('store must not open');
    },
  });
  assert.equal(api.ok, false);
  assert.equal(api.stdout, '');
  assert.equal(storeOpened, false);
  assert.equal(fs.existsSync(dataDir), false);

  const cli = spawnHook(input, env, project);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout, '');
  assert.equal(fs.existsSync(dataDir), false);
});

test('unknown and adjacent prefix projects are not captured and never open the store', (t) => {
  const root = makeTempRoot(t, 'lavatory-claude-unknown-');
  const target = path.join(root, 'project-evil');
  const other = path.join(root, 'project');
  fs.mkdirSync(path.join(target, '.git'), { recursive: true });
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  const dataDir = path.join(root, 'data');
  const env = allowedEnv(dataDir, other);
  assert.equal(captureAllowed(resolveProject({ cwd: target, env: {} }), env), false);
  assert.equal(captureAllowed(resolveProject({ cwd: other, env: {} }), env), true);
  let storeOpened = false;
  const result = runClaudeHook({
    rawInput: JSON.stringify(
      sampleInput({
        hook_event_name: 'Stop',
        session_id: 'sess-unknown',
        cwd: target,
        last_assistant_message: 'nope',
      }),
    ),
    env,
    storeFactory: () => {
      storeOpened = true;
      throw new Error('store must not open');
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.stdout, '');
  assert.equal(storeOpened, false);
  assert.equal(fs.existsSync(dataDir), false);
});

test('nested working directory under an allowlisted project resolves to the project root', (t) => {
  const { project } = makeProject(t);
  const nested = path.join(project, 'packages', 'app');
  fs.mkdirSync(nested, { recursive: true });
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-nested-'), 'data');
  const env = allowedEnv(dataDir, project);
  const input = sampleInput({
    hook_event_name: 'UserPromptSubmit',
    session_id: 'sess-nested',
    cwd: nested,
    prompt: 'nested prompt',
    leak_probe: { nested: 'do-not-store' },
  });
  const result = spawnHook(input, env, nested);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  const store = openResidueStore({ dataDir });
  try {
    const rows = store.readSession({ host: 'claude', session_id: 'sess-nested', limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].project, resolveProject({ cwd: project, env: {} }));
    assert.equal(rows[0].payload.prompt, 'nested prompt');
    assert.equal(JSON.stringify(rows[0].payload).includes('do-not-store'), false);
  } finally {
    store.close();
  }
});

test('delegation fields normalize empty strings to null, preserve turn_id, and surface in queryHistory', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-delegation-'), 'data');
  const projectId = resolveProject({ cwd: project, env: {} });
  const env = allowedEnv(dataDir, project);

  const emptyDelegation = mapClaudeHookToResidueEvent(
    sampleInput({
      hook_event_name: 'SubagentStart',
      session_id: 'parent-sess',
      parent_session_id: '',
      agent_id: '',
      agent_path: '',
      cwd: '',
    }),
    { env: hookEnv(dataDir), now: 1797420000300 },
  );
  assert.equal(emptyDelegation.parent_session_id, null);
  assert.equal(emptyDelegation.agent_id, null);
  assert.equal(emptyDelegation.agent_path, null);
  assert.equal(emptyDelegation.cwd, null);
  assert.equal(emptyDelegation.turn, null);

  const explicitDelegation = mapClaudeHookToResidueEvent(
    sampleInput({
      hook_event_name: 'SubagentStart',
      session_id: 'child-sess',
      parent_session_id: 'parent-sess',
      agent_id: 'agent-child-1',
      agent_path: '/root/worker',
      turn_id: 'turn-9',
      cwd: project,
    }),
    { env: hookEnv(dataDir), now: 1797420000301 },
  );
  assert.equal(explicitDelegation.parent_session_id, 'parent-sess');
  assert.equal(explicitDelegation.agent_id, 'agent-child-1');
  assert.equal(explicitDelegation.agent_path, '/root/worker');
  assert.equal(explicitDelegation.turn, 'turn-9');

  const events = [
    sampleInput({
      hook_event_name: 'SubagentStart',
      session_id: 'parent-sess',
      agent_id: 'agent-child-1',
      agent_type: 'Plan',
      cwd: project,
    }),
    sampleInput({
      hook_event_name: 'SubagentStop',
      session_id: 'parent-sess',
      agent_id: 'agent-child-1',
      agent_type: 'Plan',
      last_assistant_message: 'planned',
      stop_hook_active: false,
      cwd: project,
    }),
    sampleInput({
      hook_event_name: 'SessionStart',
      session_id: 'child-sess',
      parent_session_id: 'parent-sess',
      agent_id: 'agent-child-2',
      agent_path: '/root/worker',
      cwd: project,
    }),
  ];
  for (const ev of events) {
    const res = spawnHook(ev, env, project);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout, '');
  }

  const store = openResidueStore({ dataDir });
  try {
    const parentRows = store.readSession({ host: 'claude', session_id: 'parent-sess', limit: 10 });
    assert.equal(parentRows.length, 2);
    assert.equal(parentRows[0].parent_session_id, null);
    assert.equal(parentRows[0].agent_id, 'agent-child-1');
    assert.equal(parentRows[1].agent_id, 'agent-child-1');

    const childRows = store.readSession({ host: 'claude', session_id: 'child-sess', limit: 10 });
    assert.equal(childRows.length, 1);
    assert.equal(childRows[0].parent_session_id, 'parent-sess');
    assert.equal(childRows[0].agent_id, 'agent-child-2');
    assert.equal(childRows[0].agent_path, '/root/worker');
  } finally {
    store.close();
  }

  const listed = queryHistory('history_list', { host: 'claude' }, { dataDir, project: projectId });
  assert.equal(listed.ok, true);
  const bySession = Object.fromEntries(listed.items.map((item) => [item.session_id, item]));
  assert.equal(bySession['parent-sess'].parent_session_id, null);
  assert.equal(bySession['child-sess'].parent_session_id, 'parent-sess');
});

test('captureLocal stores Claude events in both user and local project stores when configured', (t) => {
  const { project } = makeProject(t);
  const local = initLocalProject(project);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-local-'), 'data');
  const env = hookEnv(dataDir, {
    LAVATORY_ROOT: project,
    LAVATORY_CAPTURE_PROJECTS: local.project,
  });
  const result = runClaudeHook({
    rawInput: JSON.stringify(
      sampleInput({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'sess-local',
        cwd: project,
        prompt: `local capture ${SECRET}`,
      }),
    ),
    env,
    now: 1797420000500,
  });
  assert.equal(result.ok, true);
  assert.equal(result.stdout, '');

  const userStore = openResidueStore({ dataDir });
  const localStore = openResidueStore({ dataDir: local.dataDir });
  try {
    const userRows = userStore.readSession({ host: 'claude', session_id: 'sess-local', limit: 10 });
    const localRows = localStore.readSession({ host: 'claude', session_id: 'sess-local', limit: 10 });
    assert.equal(userRows.length, 1);
    assert.equal(localRows.length, 1);
    assert.equal(localRows[0].project, local.project);
    assert.match(localRows[0].payload.prompt, /\[REDACTED:openai-key\]/);
    assert.equal(JSON.stringify(localRows[0]).includes(SECRET), false);
  } finally {
    localStore.close();
    userStore.close();
  }
});

test('executes via Windows powershell.exe and writes to a temp store with empty stdout', (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows only');
    return;
  }
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-ps-'), 'data');
  const env = allowedEnv(dataDir, project);
  const input = sampleInput({
    hook_event_name: 'UserPromptSubmit',
    session_id: 'sess-ps',
    cwd: project,
    prompt: `use ${SECRET}`,
    leak_probe: { nested: 'do-not-store' },
  });
  const command = `& "${escapePowerShellPath(process.execPath)}" "${escapePowerShellPath(HOOK_PATH)}"`;
  const systemRoot = process.env.SystemRoot || process.env.windir || '';
  const psCandidate = systemRoot
    ? path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : '';
  const powershell =
    psCandidate && fs.existsSync(psCandidate) ? psCandidate : 'powershell.exe';
  const result = spawnSync(
    powershell,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
    {
      input: JSON.stringify(input),
      env,
      cwd: project,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  assert.equal(result.stdout, '');

  const store = openResidueStore({ dataDir });
  try {
    const rows = store.readSession({ host: 'claude', session_id: 'sess-ps', limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event_type, 'UserPromptSubmit');
    assert.match(rows[0].payload.prompt, /\[REDACTED:openai-key\]/);
    assert.equal(JSON.stringify(rows[0]).includes(SECRET), false);
    assert.equal(JSON.stringify(rows[0].payload).includes('do-not-store'), false);
  } finally {
    store.close();
  }
});
