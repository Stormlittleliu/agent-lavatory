import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initWorkspace, saveCard } from '../../src/core/lav-engine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(HERE, '../../src/cli/passive-replay.mjs');

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-passive-replay-'));
  const init = initWorkspace({ workspace: dir, projectId: 'passive-replay', domains: { core: 'Core' } });
  assert.equal(init.ok, true, init.message);
  return dir;
}

function saveOk(dir, spec) {
  const result = saveCard({
    workspace: dir,
    category: 'concept',
    domain: 'core',
    body: 'Replay test card body.',
    expectedVersion: 0,
    ...spec,
  });
  assert.equal(result.ok, true, result.message);
  return result.card;
}

function runCli(args, input = '') {
  return spawnSync(process.execPath, [CLI_PATH, ...args], { input, encoding: 'utf8' });
}

function replay(workspace, lines) {
  const input = lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n');
  return runCli(['--workspace', workspace], input ? `${input}\n` : '');
}

function parseSingleJson(stdout) {
  assert.ok(stdout.endsWith('\n'), 'stdout must end with a newline');
  const body = stdout.slice(0, -1);
  assert.equal(body.includes('\n'), false, 'stdout must contain exactly one JSON document');
  return JSON.parse(body);
}

test('replay normalizes and matches events from all five hosts', () => {
  const dir = makeProject();
  try {
    saveOk(dir, { key: 'card-claude', title: 'Claude card', summary: 'Claude', waypoints: ['src/claude.js'] });
    saveOk(dir, { key: 'card-codex', title: 'Codex card', summary: 'Codex', waypoints: ['src/codex.js'] });
    saveOk(dir, { key: 'card-gemini', title: 'Gemini card', summary: 'Gemini', waypoints: ['src/gemini.js'] });
    saveOk(dir, { key: 'card-antigravity', title: 'Antigravity card', summary: 'Antigravity', waypoints: ['src/antigravity.js'] });
    saveOk(dir, { key: 'card-dsh', title: 'DSH card', summary: 'DSH', waypoints: ['src/dsh.js'] });
    saveOk(dir, {
      key: 'card-dsh',
      title: 'DSH card',
      summary: 'DSH updated',
      body: 'Updated DSH card body.',
      waypoints: ['src/dsh.js'],
      expectedVersion: 1,
    });

    const abs = (name) => path.join(dir, 'src', name);
    const lines = [
      {
        host: 'claude',
        payload: {
          session_id: 'claude-sid',
          cwd: dir,
          tool_calls: [{ tool_name: 'Read', tool_input: { file_path: abs('claude.js') } }],
        },
      },
      {
        host: 'codex',
        payload: {
          session_id: 'codex-sid',
          cwd: dir,
          tool_name: 'write_file',
          tool_input: { file_path: abs('codex.js') },
        },
      },
      {
        host: 'gemini',
        payload: {
          session_id: 'gemini-sid',
          cwd: dir,
          tool_name: 'replace',
          tool_input: { file_path: abs('gemini.js'), old_string: 'a', new_string: 'b' },
        },
      },
      {
        host: 'antigravity',
        payload: {
          session_id: 'antigravity-sid',
          cwd: dir,
          tool_name: 'save_file',
          tool_input: { path: abs('antigravity.js') },
        },
      },
      {
        host: 'dsh',
        payload: {
          sid: 'dsh-sid',
          agent: 'dsh-agent',
          cwd: dir,
          tool_name: 'edit',
          tool_input: { filePath: abs('dsh.js') },
        },
      },
    ];

    const result = replay(dir, lines);
    assert.equal(result.status, 0, result.stderr);
    const out = parseSingleJson(result.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.events, 5);
    assert.equal(out.skipped, 0);
    assert.deepEqual(out.hits, [
      { key: 'card-claude', version: 1 },
      { key: 'card-codex', version: 1 },
      { key: 'card-gemini', version: 1 },
      { key: 'card-antigravity', version: 1 },
      { key: 'card-dsh', version: 2 },
    ]);
    assert.equal(typeof out.duration_ms, 'number');
    assert.ok(Number.isFinite(out.duration_ms) && out.duration_ms >= 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replay skips malformed and failed events without echoing raw input', () => {
  const dir = makeProject();
  try {
    saveOk(dir, { key: 'ok-card', title: 'OK card', summary: 'OK', waypoints: ['src/ok.js'] });
    const okPath = path.join(dir, 'src', 'ok.js');
    const lines = [
      '{"host":"codex","payload":{"session_id":"BROKEN_INPUT_SENTINEL"',
      {
        host: 'unknown',
        payload: {
          session_id: 's',
          cwd: dir,
          tool_name: 'read_file',
          tool_input: { file_path: okPath },
          secret: 'UNKNOWN_HOST_SENTINEL',
        },
      },
      { host: 'codex', payload: { session_id: '', cwd: dir, tool_name: 'read_file', tool_input: { file_path: okPath } } },
      { host: 'codex', payload: { session_id: 's-cwd', cwd: 'relative/cwd', tool_name: 'read_file', tool_input: { file_path: okPath } } },
      {
        host: 'codex',
        payload: {
          session_id: 's-failed',
          cwd: dir,
          tool_name: 'read_file',
          tool_input: { file_path: okPath },
          tool_response: { is_error: true },
          secret: 'FAILED_CALL_SENTINEL',
        },
      },
      {
        host: 'codex',
        payload: {
          session_id: 's-bash',
          cwd: dir,
          tool_name: 'Bash',
          tool_input: { command: 'cat /tmp/SHELL_SENTINEL' },
        },
      },
      { host: 'codex', payload: { session_id: 's-ok', cwd: dir, tool_name: 'read_file', tool_input: { file_path: okPath } } },
    ];

    const result = replay(dir, lines);
    assert.equal(result.status, 0, result.stderr);
    const out = parseSingleJson(result.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.events, 1);
    assert.equal(out.skipped, 6);
    assert.deepEqual(out.hits, [{ key: 'ok-card', version: 1 }]);
    for (const sentinel of ['BROKEN_INPUT_SENTINEL', 'UNKNOWN_HOST_SENTINEL', 'FAILED_CALL_SENTINEL', 'SHELL_SENTINEL']) {
      assert.equal(result.stdout.includes(sentinel), false, `stdout leaked ${sentinel}`);
      assert.equal(result.stderr.includes(sentinel), false, `stderr leaked ${sentinel}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replay ignores self-calls and reserved paths without consuming session budget', () => {
  const dir = makeProject();
  try {
    saveOk(dir, { key: 'live-card', title: 'Live card', summary: 'Live', waypoints: ['src/live.js'] });
    const livePath = path.join(dir, 'src', 'live.js');
    const lavPath = path.join(dir, '.lavatory', 'HANDOFF.md');
    const menuPath = path.join(dir, '.restaurant', 'MENU.md');
    const lines = [
      {
        host: 'dsh',
        payload: {
          sid: 'self-session',
          agent: 'main',
          cwd: dir,
          tool_name: 'mcp__mcp-agent-lavatory__lav_read',
          tool_input: { file_path: livePath },
        },
      },
      {
        host: 'dsh',
        payload: {
          sid: 'self-session',
          agent: 'main',
          cwd: dir,
          tool_name: 'read_file',
          tool_input: { file_path: livePath },
        },
      },
      {
        host: 'codex',
        payload: { session_id: 'reserved-session', cwd: dir, tool_name: 'Write', tool_input: { file_path: lavPath } },
      },
      {
        host: 'claude',
        payload: {
          session_id: 'reserved-session',
          cwd: dir,
          tool_calls: [{ tool_name: 'Read', tool_input: { file_path: menuPath } }],
        },
      },
      {
        host: 'codex',
        payload: { session_id: 'reserved-session', cwd: dir, tool_name: 'Read', tool_input: { file_path: livePath } },
      },
    ];

    const result = replay(dir, lines);
    assert.equal(result.status, 0, result.stderr);
    const out = parseSingleJson(result.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.events, 4);
    assert.equal(out.skipped, 1);
    assert.deepEqual(out.hits, [
      { key: 'live-card', version: 1 },
      { key: 'live-card', version: 1 },
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replay dedupes paths and repeated key@version hits within a session', () => {
  const dir = makeProject();
  try {
    saveOk(dir, { key: 'dup-card', title: 'Dup card', summary: 'Dup', waypoints: ['src/dup.js'] });
    const dupPath = path.join(dir, 'src', 'dup.js');
    const duplicateEvent = {
      host: 'codex',
      payload: {
        session_id: 'dup-session',
        cwd: dir,
        tool_name: 'read_file',
        tool_input: { paths: [dupPath, dupPath] },
      },
    };
    const lines = [
      duplicateEvent,
      duplicateEvent,
      {
        host: 'codex',
        payload: {
          session_id: 'dup-session-other',
          cwd: dir,
          tool_name: 'read_file',
          tool_input: { file_path: dupPath },
        },
      },
    ];

    const result = replay(dir, lines);
    assert.equal(result.status, 0, result.stderr);
    const out = parseSingleJson(result.stdout);
    assert.equal(out.events, 3);
    assert.equal(out.skipped, 0);
    assert.deepEqual(out.hits, [
      { key: 'dup-card', version: 1 },
      { key: 'dup-card', version: 1 },
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replay enforces the per-session hit budget and protocol path cap', () => {
  const dir = makeProject();
  try {
    saveOk(dir, { key: 'p1-card', title: 'P1', summary: 'P1', waypoints: ['src/p1.js'] });
    saveOk(dir, { key: 'p2-card', title: 'P2', summary: 'P2', waypoints: ['src/p2.js'] });
    saveOk(dir, { key: 'p3-card', title: 'P3', summary: 'P3', waypoints: ['src/p3.js'] });
    saveOk(dir, { key: 'p4-card', title: 'P4', summary: 'P4', waypoints: ['src/p4.js'] });
    const abs = (name) => path.join(dir, 'src', name);
    const misses = Array.from({ length: 16 }, (_, i) => abs(`miss-${i}.js`));
    const lines = [
      { host: 'codex', payload: { session_id: 'budget-1', cwd: dir, tool_name: 'read_file', tool_input: { file_path: abs('p1.js') } } },
      { host: 'codex', payload: { session_id: 'budget-1', cwd: dir, tool_name: 'read_file', tool_input: { file_path: abs('p2.js') } } },
      { host: 'codex', payload: { session_id: 'budget-1', cwd: dir, tool_name: 'read_file', tool_input: { file_path: abs('p3.js') } } },
      {
        host: 'dsh',
        payload: { sid: 'budget-1', agent: 'worker', cwd: dir, tool_name: 'read_file', tool_input: { file_path: abs('p3.js') } },
      },
      {
        host: 'codex',
        payload: {
          session_id: 'budget-2',
          cwd: dir,
          tool_name: 'read_file',
          tool_input: { paths: [...misses, abs('p4.js')] },
        },
      },
    ];

    const result = replay(dir, lines);
    assert.equal(result.status, 0, result.stderr);
    const out = parseSingleJson(result.stdout);
    assert.equal(out.events, 5);
    assert.equal(out.skipped, 0);
    assert.deepEqual(out.hits, [
      { key: 'p1-card', version: 1 },
      { key: 'p2-card', version: 1 },
      { key: 'p3-card', version: 1 },
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replay emits only redacted hits, counts, and timing without writing', () => {
  const dir = makeProject();
  try {
    saveOk(dir, {
      key: 'secret-card',
      title: 'CARD_TITLE_SENTINEL',
      summary: 'CARD_SUMMARY_SENTINEL',
      body: 'CARD_BODY_SENTINEL_DO_NOT_LEAK',
      waypoints: ['src/secret.js'],
    });
    const secretPath = path.join(dir, 'src', 'secret.js');
    const beforeEntries = fs.readdirSync(dir).sort();
    const lines = [
      {
        host: 'codex',
        payload: {
          session_id: 'SID_SENTINEL',
          agent_id: 'AGENT_SENTINEL',
          cwd: dir,
          tool_name: 'read_file',
          tool_input: { file_path: secretPath, content: 'TOOL_INPUT_SENTINEL' },
          tool_response: { content: 'TOOL_RESPONSE_SENTINEL' },
          extra: 'TOP_LEVEL_SENTINEL',
        },
      },
      {
        host: 'codex',
        payload: {
          session_id: 'FAILED_SESSION_SENTINEL',
          cwd: dir,
          tool_name: 'read_file',
          tool_input: { file_path: secretPath },
          error: 'FAILED_SENTINEL',
        },
      },
      '{"host":"codex","payload":{"secret":"RAW_INPUT_SENTINEL"',
    ];

    const result = replay(dir, lines);
    assert.equal(result.status, 0, result.stderr);
    const out = parseSingleJson(result.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.events, 1);
    assert.equal(out.skipped, 2);
    assert.deepEqual(out.hits, [{ key: 'secret-card', version: 1 }]);
    assert.deepEqual(Object.keys(out).sort(), ['duration_ms', 'events', 'hits', 'ok', 'skipped']);
    assert.deepEqual(Object.keys(out.hits[0]), ['key', 'version']);
    assert.equal(typeof out.duration_ms, 'number');
    assert.ok(Number.isFinite(out.duration_ms) && out.duration_ms >= 0);
    assert.deepEqual(fs.readdirSync(dir).sort(), beforeEntries);

    for (const sentinel of [
      'SID_SENTINEL',
      'AGENT_SENTINEL',
      'TOOL_INPUT_SENTINEL',
      'TOOL_RESPONSE_SENTINEL',
      'TOP_LEVEL_SENTINEL',
      'CARD_TITLE_SENTINEL',
      'CARD_SUMMARY_SENTINEL',
      'CARD_BODY_SENTINEL_DO_NOT_LEAK',
      'FAILED_SESSION_SENTINEL',
      'FAILED_SENTINEL',
      'RAW_INPUT_SENTINEL',
      secretPath,
      dir,
    ]) {
      assert.equal(result.stdout.includes(sentinel), false, `stdout leaked ${sentinel}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replay rejects missing, relative, uninitialized, and wrong workspaces cleanly', () => {
  const initDir = makeProject();
  const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-passive-replay-empty-'));
  try {
    const secretInput = JSON.stringify({
      host: 'codex',
      payload: { session_id: 'INPUT_SECRET_SESSION', secret: 'INPUT_SECRET_SENTINEL' },
    });
    const cases = [
      { args: [], input: secretInput, code: 'WORKSPACE_REQUIRED' },
      { args: ['--workspace'], input: secretInput, code: 'WORKSPACE_REQUIRED' },
      { args: ['--workspace', 'relative/workspace'], input: secretInput, code: 'WORKSPACE_NOT_ABSOLUTE' },
      { args: ['--workspace', otherDir], input: secretInput, code: 'NOT_INITIALIZED' },
      { args: ['--workspace', path.join(initDir, 'sub')], input: secretInput, code: 'NOT_INITIALIZED' },
      { args: ['--workspace', initDir, '--bogus'], input: secretInput, code: 'INVALID_ARGUMENT' },
    ];

    for (const item of cases) {
      const result = runCli(item.args, item.input);
      assert.equal(result.status, 1, `${item.code} should exit 1`);
      assert.equal(result.stderr, '');
      const out = parseSingleJson(result.stdout);
      assert.equal(out.ok, false);
      assert.equal(out.code, item.code);
      assert.equal(out.events, 0);
      assert.equal(out.skipped, 0);
      assert.deepEqual(out.hits, []);
      assert.equal(typeof out.duration_ms, 'number');
      assert.equal(result.stdout.includes('INPUT_SECRET_SESSION'), false);
      assert.equal(result.stdout.includes('INPUT_SECRET_SENTINEL'), false);
      assert.equal(result.stdout.includes(initDir), false);
    }

    assert.equal(fs.existsSync(path.join(otherDir, '.lavatory')), false);
  } finally {
    fs.rmSync(initDir, { recursive: true, force: true });
    fs.rmSync(otherDir, { recursive: true, force: true });
  }
});
