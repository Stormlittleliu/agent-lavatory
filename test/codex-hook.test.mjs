import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from '../residue.mjs';
import { resolveProject } from '../project.mjs';
import {
  mapCodexHookToResidueEvent,
  runCodexHook,
} from '../codex-residue-hook.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_PATH = path.join(REPO_ROOT, 'codex-residue-hook.mjs');
const EXAMPLE_PATH = path.join(REPO_ROOT, 'codex-hooks.example.json');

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
  const env = { ...process.env, LAVATORY_HOME: dataDir, ...extra };
  delete env.LAVATORY_PROJECT;
  delete env.PROJECT_DOCS_PROJECT;
  delete env.PROJECT_DOCS_HOME;
  return env;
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

test('black-box hook captures all event types with silent or neutral stdout', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-bb-'), 'data');
  const env = hookEnv(dataDir);
  const events = [
    ['SessionStart', { source: 'startup' }],
    ['UserPromptSubmit', { prompt: 'use sk-abc123456789012345' }],
    ['PreToolUse', { tool_name: 'Bash', tool_use_id: 'tool-1', tool_input: { command: 'echo hi' } }],
    ['PostToolUse', { tool_name: 'Bash', tool_use_id: 'tool-1', tool_input: { command: 'echo hi' }, tool_response: 'hi' }],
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
    assert.equal(JSON.stringify(promptRow).includes('sk-abc123456789012345'), false);
    assert.equal(rows.find((row) => row.event_type === 'PreToolUse').payload.tool_name, 'Bash');
    assert.equal(rows.find((row) => row.event_type === 'Stop').turn, 'turn-1');
    assert.equal(rows.find((row) => row.event_type === 'SubagentStop').payload.agent_id, 'agent-1');
  } finally {
    store.close();
  }
});

test('identical repeated hook payloads are not deduplicated by content', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-nohash-'), 'data');
  const env = hookEnv(dataDir);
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

test('capture failures are isolated, keep host output neutral, and do not log secrets', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-fail-'), 'data');
  const secret = 'sk-verysecret1234567890';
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
    env: hookEnv(dataDir),
    storeFactory: () => {
      const error = new Error('simulated store failure');
      error.code = 'EIO';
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
});

test('malformed hook JSON exits zero and writes no stdout', (t) => {
  const { project } = makeProject(t);
  const dataDir = path.join(makeTempRoot(t, 'lavatory-codex-badjson-'), 'data');
  const result = spawnHook('{not-json', hookEnv(dataDir), project);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
});

test('example hooks config covers all capture events without injecting context', () => {
  const config = JSON.parse(fs.readFileSync(EXAMPLE_PATH, 'utf8'));
  const required = [
    'SessionStart',
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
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
    assert.equal(Object.hasOwn(capture, 'additionalContext'), false);
    assert.equal(Object.hasOwn(capture, 'systemMessage'), false);
  }
  assert.match(JSON.stringify(config), /<NODE_EXE>/);
  assert.match(JSON.stringify(config), /<REPO_ROOT>/);
});
