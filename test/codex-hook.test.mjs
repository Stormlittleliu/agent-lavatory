import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from '../src/capture/residue.mjs';
import { resolveProject } from '../src/core/project.mjs';
import { captureAllowed, publicPayload } from '../src/history/history-public.mjs';
import { queryHistory } from '../src/history/history-query.mjs';
import {
  mapCodexHookToResidueEvent,
  runCodexHook,
} from '../codex-residue-hook.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_PATH = path.join(REPO_ROOT, 'codex-residue-hook.mjs');
const EXAMPLE_PATH = path.join(REPO_ROOT, 'codex-hooks.example.json');
const SECRET = 'sk-abc123456789012345';

function makeTempRoot(t, prefix = 'lavatory-codex-hook-') {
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
  const root = makeTempRoot(t, 'lavatory-codex-project-');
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
    session_id: 'sess-1',
    turn_id: 'turn-1',
    cwd: 'E:/placeholder',
    prompt: 'hello',
    ...overrides,
  };
}

function escapePowerShellPath(value) {
  return value.replaceAll('`', '``').replaceAll('$', '`$').replaceAll('"', '`"');
}

test('maps Codex hook input mechanically into a residue envelope', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-map-'), 'data');
  const input = sampleInput({
    cwd: project,
    prompt: 'hello residue',
    transcript_path: 'C:/ignored/transcript.jsonl',
  });
  const event = mapCodexHookToResidueEvent(input, {
    env: hookEnv(dataDir),
    now: 1797420000123,
  });
  assert.equal(event.host, 'codex');
  assert.equal(event.project, resolveProject({ cwd: project, env: {} }));
  assert.equal(event.session_id, 'sess-1');
  assert.equal(event.event_type, 'UserPromptSubmit');
  assert.equal(event.turn, 'turn-1');
  assert.equal(event.step, null);
  assert.equal(event.occurred_at, 1797420000123);
  assert.equal(event.cwd, project);
  assert.deepEqual(event.payload, input);
  assert.equal(Object.hasOwn(event, 'seq'), false);
});

test('black-box hook captures all event types with filtered payload and neutral stdout', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-bb-'), 'data');
  const env = allowedEnv(dataDir, project);
  const events = [
    ['SessionStart', { source: 'startup' }],
    ['UserPromptSubmit', { prompt: `use ${SECRET}`, transcript_path: 'C:/ignored/transcript.jsonl' }],
    ['PreToolUse', { tool_name: 'Bash', tool_use_id: 'tool-1', tool_input: { command: 'echo hi' } }],
    ['PostToolUse', { tool_name: 'Bash', tool_use_id: 'tool-1', tool_input: { command: 'echo hi' }, tool_response: 'hi' }],
    ['PostToolUseFailure', { tool_name: 'Bash', tool_use_id: 'tool-1', tool_input: { command: 'false' }, error: 'failed' }],
    ['Stop', { last_assistant_message: 'done', stop_hook_active: false }],
    ['SubagentStart', { agent_id: 'agent-1', agent_type: 'explore' }],
    ['SubagentStop', { agent_id: 'agent-1', last_assistant_message: 'done' }],
    ['PreCompact', { trigger: 'auto' }],
    ['PostCompact', { trigger: 'auto' }],
    ['Interrupt', { permission_mode: 'default' }],
    ['SessionEnd', { reason: 'other' }],
  ];

  for (const [hook_event_name, extra] of events) {
    const input = sampleInput({
      hook_event_name,
      session_id: 'sess-bb',
      cwd: project,
      ...extra,
      leak_probe: { nested: 'do-not-store' },
    });
    const result = spawnHook(input, env, project);
    assert.equal(result.status, 0, `${hook_event_name} status: ${result.stderr}`);
    if (hook_event_name === 'Stop' || hook_event_name === 'SubagentStop') {
      assert.deepEqual(JSON.parse(result.stdout), {});
    } else {
      assert.equal(result.stdout, '', `${hook_event_name} must be silent`);
    }
  }

  const store = openResidueStore({ dataDir });
  try {
    const rows = store.readSession({ host: 'codex', session_id: 'sess-bb', limit: 100 });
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
    const promptRow = rows.find((row) => row.event_type === 'UserPromptSubmit');
    assert.match(promptRow.payload.prompt, /\[REDACTED:openai-key\]/);
    assert.equal(JSON.stringify(promptRow).includes(SECRET), false);
    assert.equal(Object.hasOwn(promptRow.payload, 'transcript_path'), false);
    assert.equal(Object.hasOwn(promptRow.payload, 'leak_probe'), false);
    const pre = rows.find((row) => row.event_type === 'PreToolUse');
    assert.equal(pre.payload.tool_name, 'Bash');
    assert.equal(pre.payload.tool_use_id, 'tool-1');
    assert.deepEqual(pre.payload.tool_input, { command: 'echo hi' });
    const post = rows.find((row) => row.event_type === 'PostToolUse');
    assert.equal(post.payload.tool_response, 'hi');
    const stop = rows.find((row) => row.event_type === 'Stop');
    assert.equal(stop.payload.last_assistant_message, 'done');
    assert.equal(Object.hasOwn(stop.payload, 'stop_hook_active'), false);
    assert.equal(stop.turn, 'turn-1');
    const subagentStop = rows.find((row) => row.event_type === 'SubagentStop');
    assert.deepEqual(subagentStop.payload, { agent_id: 'agent-1' });
    assert.equal(Object.hasOwn(subagentStop.payload, 'leak_probe'), false);
    assert.equal(Object.hasOwn(subagentStop.payload, 'last_assistant_message'), false);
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
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-nohash-'), 'data');
  const env = allowedEnv(dataDir, project);
  const input = sampleInput({ session_id: 'sess-repeat', cwd: project, prompt: 'same prompt' });
  for (let i = 0; i < 2; i += 1) {
    const result = spawnHook(input, env, project);
    assert.equal(result.status, 0);
  }
  const store = openResidueStore({ dataDir });
  try {
    const rows = store.readSession({ host: 'codex', session_id: 'sess-repeat', limit: 10 });
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row.seq), [1, 2]);
    assert.deepEqual(rows.map((row) => row.payload.prompt), ['same prompt', 'same prompt']);
  } finally {
    store.close();
  }
});

test('capture failures are isolated, keep host output neutral, and do not log secrets or custom fields', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-fail-'), 'data');
  const secret = SECRET;
  const rawInput = JSON.stringify(
    sampleInput({
      hook_event_name: 'Stop',
      session_id: 'sess-fail',
      cwd: project,
      last_assistant_message: `failed after seeing ${secret}`,
    }),
  );
  const result = runCodexHook({
    rawInput,
    env: allowedEnv(dataDir, project),
    storeFactory: () => {
      const error = new Error(`simulated store failure ${secret}`);
      error.code = 'EIO';
      error.raw_prompt = secret;
      error.details = { raw: secret };
      throw error;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.stdout, '{}');
  const errorFile = path.join(dataDir, 'capture-errors.jsonl');
  assert.equal(fs.existsSync(errorFile), true);
  const logText = fs.readFileSync(errorFile, 'utf8');
  assert.match(logText, /EIO/);
  assert.equal(logText.includes(secret), false);
  assert.equal(logText.includes('failed after seeing'), false);
  assert.equal(logText.includes('raw_prompt'), false);
  assert.equal(logText.includes('details'), false);
});

test('malformed hook JSON exits zero and writes no stdout', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-badjson-'), 'data');
  const result = spawnHook('{not-json', hookEnv(dataDir), project);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
});

test('publicPayload returns safe Codex whitelists and empty objects for unknown events', () => {
  assert.deepEqual(
    publicPayload('codex', 'NoSuchCodexEvent', { prompt: 'secret', nested: { a: 1 } }),
    {},
  );
  assert.deepEqual(
    publicPayload('unknown-host', 'UserPromptSubmit', { prompt: 'secret' }),
    {},
  );

  const prompt = publicPayload('codex', 'UserPromptSubmit', {
    prompt: 'hello',
    transcript_path: 'C:/ignored.jsonl',
    leak_probe: { nested: 'do-not-store' },
  });
  assert.equal(prompt.prompt, 'hello');
  assert.equal(Object.hasOwn(prompt, 'transcript_path'), false);
  assert.equal(Object.hasOwn(prompt, 'leak_probe'), false);

  const stop = publicPayload('codex', 'Stop', {
    last_assistant_message: 'done',
    stop_hook_active: false,
    leak_probe: { nested: 'do-not-store' },
  });
  assert.equal(stop.last_assistant_message, 'done');
  assert.equal(Object.hasOwn(stop, 'stop_hook_active'), false);
  assert.equal(Object.hasOwn(stop, 'leak_probe'), false);

  const pre = publicPayload('codex', 'PreToolUse', {
    tool_use_id: 'tool-1',
    tool_name: 'Bash',
    tool_input: { command: 'echo hi', nested: { arg: true } },
    leak_probe: { nested: 'do-not-store' },
  });
  assert.equal(pre.tool_use_id, 'tool-1');
  assert.equal(pre.tool_name, 'Bash');
  assert.deepEqual(pre.tool_input, { command: 'echo hi', nested: { arg: true } });
  assert.equal(Object.hasOwn(pre, 'leak_probe'), false);

  const post = publicPayload('codex', 'PostToolUse', {
    tool_use_id: 'tool-1',
    tool_name: 'Bash',
    tool_input: { command: 'echo hi' },
    tool_response: { output: 'hi' },
    leak_probe: { nested: 'do-not-store' },
  });
  assert.equal(post.tool_use_id, 'tool-1');
  assert.equal(post.tool_name, 'Bash');
  assert.deepEqual(post.tool_response, { output: 'hi' });
  assert.equal(Object.hasOwn(post, 'leak_probe'), false);

  const failure = publicPayload('codex', 'PostToolUseFailure', {
    tool_use_id: 'tool-2',
    tool_name: 'Bash',
    tool_input: { command: 'false' },
    error: 'command failed',
    leak_probe: { nested: 'do-not-store' },
  });
  assert.equal(failure.tool_use_id, 'tool-2');
  assert.equal(failure.tool_name, 'Bash');
  assert.equal(failure.error, 'command failed');
  assert.equal(Object.hasOwn(failure, 'leak_probe'), false);
});

test('capture is off by default, creates no store, and keeps stdout neutral', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-off-'), 'data');
  const env = hookEnv(dataDir);
  const input = sampleInput({
    hook_event_name: 'Stop',
    session_id: 'sess-off',
    cwd: project,
    last_assistant_message: `secret ${SECRET}`,
  });
  let storeOpened = false;
  const api = runCodexHook({
    rawInput: JSON.stringify(input),
    env,
    storeFactory: () => {
      storeOpened = true;
      throw new Error('store must not open');
    },
  });
  assert.equal(api.ok, false);
  assert.equal(api.stdout, '{}');
  assert.equal(storeOpened, false);
  assert.equal(fs.existsSync(dataDir), false);

  const cli = spawnHook(input, env, project);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout, '{}');
  assert.equal(fs.existsSync(dataDir), false);
});

test('unknown projects are not captured and never open the store', (t) => {
  const root = makeTempRoot(t, 'lavatory-codex-unknown-');
  const target = path.join(root, 'target');
  const other = path.join(root, 'other');
  fs.mkdirSync(path.join(target, '.git'), { recursive: true });
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  const dataDir = path.join(root, 'data');
  const env = allowedEnv(dataDir, other);
  assert.equal(captureAllowed(resolveProject({ cwd: target, env: {} }), env), false);
  assert.equal(captureAllowed(resolveProject({ cwd: other, env: {} }), env), true);
  let storeOpened = false;
  const result = runCodexHook({
    rawInput: JSON.stringify(
      sampleInput({ session_id: 'sess-unknown', cwd: target, prompt: 'hello' }),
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
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-nested-'), 'data');
  const env = allowedEnv(dataDir, project);
  assert.equal(captureAllowed(resolveProject({ cwd: project, env: {} }), env), true);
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
    const rows = store.readSession({ host: 'codex', session_id: 'sess-nested', limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].project, resolveProject({ cwd: project, env: {} }));
    assert.equal(rows[0].payload.prompt, 'nested prompt');
    assert.equal(JSON.stringify(rows[0].payload).includes('do-not-store'), false);
  } finally {
    store.close();
  }
});

test('runCodexHook rejects adjacent prefix paths and never opens the store', (t) => {
  const { root, project } = makeProject(t);
  const adjacent = path.join(root, 'project-evil');
  fs.mkdirSync(path.join(adjacent, '.git'), { recursive: true });
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-adjacent-'), 'data');
  const env = allowedEnv(dataDir, project);
  assert.equal(captureAllowed(resolveProject({ cwd: adjacent, env: {} }), env), false);
  let storeOpened = false;
  const result = runCodexHook({
    rawInput: JSON.stringify(
      sampleInput({
        hook_event_name: 'Stop',
        session_id: 'sess-adjacent',
        cwd: adjacent,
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
  assert.equal(result.stdout, '{}');
  assert.equal(storeOpened, false);
  assert.equal(fs.existsSync(dataDir), false);
});

test('example hooks config covers all capture events and provides both POSIX and Windows commands', () => {
  const config = JSON.parse(fs.readFileSync(EXAMPLE_PATH, 'utf8'));
  const required = [
    'SessionStart',
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
    'PostToolUseFailure',
    'Stop',
    'SubagentStart',
    'SubagentStop',
    'PreCompact',
    'PostCompact',
    'Interrupt',
    'SessionEnd',
  ];
  for (const eventName of required) {
    const groups = config.hooks[eventName];
    assert.ok(Array.isArray(groups) && groups.length > 0, `${eventName} missing`);
    const handlers = groups.flatMap((group) => group.hooks || []);
    const capture = handlers.find((handler) => handler.command.includes('codex-residue-hook.mjs'));
    assert.ok(capture, `${eventName} capture handler missing`);
    assert.equal(capture.type, 'command');
    assert.equal(capture.command, '"<NODE_EXE>" "<REPO_ROOT>/codex-residue-hook.mjs"');
    assert.equal(
      capture.commandWindows,
      '& "<NODE_EXE>" "<REPO_ROOT>/codex-residue-hook.mjs"',
    );
    assert.equal(Object.hasOwn(capture, 'additionalContext'), false);
    assert.equal(Object.hasOwn(capture, 'systemMessage'), false);
  }
  assert.match(JSON.stringify(config), /<NODE_EXE>/);
  assert.match(JSON.stringify(config), /<REPO_ROOT>/);
});

test('rendered commandWindows executes through real powershell.exe and writes to a temp store', (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows only');
    return;
  }
  const config = JSON.parse(fs.readFileSync(EXAMPLE_PATH, 'utf8'));
  const handlers = config.hooks.UserPromptSubmit.flatMap((group) => group.hooks || []);
  const handler = handlers.find(
    (candidate) =>
      typeof candidate.commandWindows === 'string' &&
      candidate.commandWindows.includes('codex-residue-hook.mjs'),
  );
  assert.ok(handler, 'UserPromptSubmit commandWindows missing');

  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-powershell-'), 'data');
  const env = allowedEnv(dataDir, project);
  const input = sampleInput({
    hook_event_name: 'UserPromptSubmit',
    session_id: 'sess-powershell',
    cwd: project,
    prompt: `use ${SECRET}`,
    leak_probe: { nested: 'do-not-store' },
  });
  const command = handler.commandWindows
    .replaceAll('<NODE_EXE>', escapePowerShellPath(process.execPath))
    .replaceAll('<REPO_ROOT>', escapePowerShellPath(REPO_ROOT));
  const systemRoot = process.env.SystemRoot || process.env.windir || '';
  const psCandidate = systemRoot
    ? path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : '';
  const powershell =
    psCandidate && fs.existsSync(psCandidate) ? psCandidate : 'powershell.exe';
  const result = spawnSync(
    powershell,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      command,
    ],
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
    const rows = store.readSession({ host: 'codex', session_id: 'sess-powershell', limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event_type, 'UserPromptSubmit');
    assert.equal(rows[0].project, resolveProject({ cwd: project, env: {} }));
    assert.match(rows[0].payload.prompt, /\[REDACTED:openai-key\]/);
    assert.equal(JSON.stringify(rows[0]).includes(SECRET), false);
    assert.equal(JSON.stringify(rows[0].payload).includes('do-not-store'), false);
  } finally {
    store.close();
  }
});

test('delegation fields normalize empty strings to null and preserve explicit parent_session_id, agent_id, agent_path', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-delegation-'), 'data');
  const projectId = resolveProject({ cwd: project, env: {} });
  const env = allowedEnv(dataDir, project);

  const emptyDelegation = mapCodexHookToResidueEvent(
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

  const explicitDelegation = mapCodexHookToResidueEvent(
    sampleInput({
      hook_event_name: 'SubagentStart',
      session_id: 'child-sess',
      parent_session_id: 'parent-sess',
      agent_id: 'agent-child-1',
      agent_path: '/root/worker',
      cwd: project,
    }),
    { env: hookEnv(dataDir), now: 1797420000301 },
  );
  assert.equal(explicitDelegation.parent_session_id, 'parent-sess');
  assert.equal(explicitDelegation.agent_id, 'agent-child-1');
  assert.equal(explicitDelegation.agent_path, '/root/worker');

  const events = [
    sampleInput({
      hook_event_name: 'SubagentStart',
      session_id: 'parent-sess',
      agent_id: 'agent-child-1',
      cwd: project,
    }),
    sampleInput({
      hook_event_name: 'SubagentStop',
      session_id: 'parent-sess',
      agent_id: 'agent-child-1',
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
  }

  const store = openResidueStore({ dataDir });
  try {
    const parentRows = store.readSession({ host: 'codex', session_id: 'parent-sess', limit: 10 });
    assert.equal(parentRows.length, 2);
    assert.equal(parentRows[0].parent_session_id, null);
    assert.equal(parentRows[0].agent_id, 'agent-child-1');
    assert.equal(parentRows[1].agent_id, 'agent-child-1');

    const childRows = store.readSession({ host: 'codex', session_id: 'child-sess', limit: 10 });
    assert.equal(childRows.length, 1);
    assert.equal(childRows[0].parent_session_id, 'parent-sess');
    assert.equal(childRows[0].agent_id, 'agent-child-2');
    assert.equal(childRows[0].agent_path, '/root/worker');
  } finally {
    store.close();
  }

  const listed = queryHistory('history_list', { host: 'codex' }, { dataDir, project: projectId });
  assert.equal(listed.ok, true);
  const bySession = Object.fromEntries(listed.items.map((item) => [item.session_id, item]));
  assert.equal(bySession['parent-sess'].parent_session_id, null);
  assert.equal(bySession['child-sess'].parent_session_id, 'parent-sess');
});

test('runCodexHook respects env.LAVATORY_HOME when storeFactory is omitted', (t) => {
  const { project } = makeProject(t);
  const customDir = path.join(makeTempRoot(t, 'lavatory-codex-envhome-'), 'custom-home');
  const projectId = resolveProject({ cwd: project, env: {} });
  const env = hookEnv(customDir, {
    LAVATORY_HOME: customDir,
    LAVATORY_CAPTURE_PROJECTS: projectId,
  });

  const result = runCodexHook({
    rawInput: JSON.stringify(
      sampleInput({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'env-home-sess',
        cwd: project,
        prompt: 'respect LAVATORY_HOME in direct call',
      }),
    ),
    env,
    now: 1797420000400,
  });

  assert.equal(result.ok, true);
  assert.equal(result.stdout, '');
  assert.equal(fs.existsSync(path.join(customDir, 'residue.sqlite')), true);

  const store = openResidueStore({ dataDir: customDir });
  try {
    const rows = store.readSession({ host: 'codex', session_id: 'env-home-sess', limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].project, projectId);
    assert.equal(rows[0].payload.prompt, 'respect LAVATORY_HOME in direct call');
  } finally {
    store.close();
  }
});
