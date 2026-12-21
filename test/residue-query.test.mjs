import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from '../src/capture/residue.mjs';

const CLI_PATH = fileURLToPath(new URL('../residue-cli.mjs', import.meta.url));
const FIXTURES = [
  {
    host: 'codex',
    project: 'project-a',
    session_id: 's1',
    seq: 1,
    event_type: 'UserPromptSubmit',
    turn: 't1',
    occurred_at: 1700000001000,
    payload: { prompt: 'hi' },
  },
  {
    host: 'codex',
    project: 'project-a',
    session_id: 's1',
    seq: 2,
    event_type: 'Stop',
    turn: 't1',
    occurred_at: 1700000002000,
    payload: { last_assistant_message: 'done' },
  },
  {
    host: 'dsh',
    project: 'project-b',
    session_id: 's2',
    seq: 5,
    event_type: 'turn/start',
    turn: 1,
    occurred_at: 1700000003000,
    payload: { marker: 'dsh-event' },
  },
  {
    host: 'dsh',
    project: null,
    session_id: 's3',
    seq: 1,
    event_type: 'user/message',
    occurred_at: 1700000004000,
    payload: { text: 'hello' },
  },
];

function cleanEnv(overrides = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('LAVATORY_') && !key.startsWith('PROJECT_DOCS_')) {
      env[key] = value;
    }
  }
  return { ...env, ...overrides };
}

function setupFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lavatory-residue-query-'));
  const dataDir = path.join(root, 'data');
  const cwd = path.join(root, 'cwd');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const store = openResidueStore({ dataDir });
  try {
    const result = store.appendEvents(FIXTURES, { now: 1700000010000 });
    assert.equal(result.inserted, FIXTURES.length);
  } finally {
    store.close();
  }
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, dataDir, cwd };
}

function runCli(args, { cwd, dataDir }) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    env: cleanEnv({ LAVATORY_HOME: dataDir }),
    encoding: 'utf8',
    windowsHide: true,
  });
}

test('list returns deterministic session summaries and filters by host/project', (t) => {
  const { cwd, dataDir } = setupFixture(t);
  const all = runCli(['list'], { cwd, dataDir });
  assert.equal(all.status, 0, all.stderr);
  assert.equal(all.stderr, '');
  const sessions = JSON.parse(all.stdout);
  assert.equal(sessions.length, 3);
  const codex = sessions.find((s) => s.host === 'codex' && s.session_id === 's1');
  assert.equal(codex.project, 'project-a');
  assert.equal(codex.event_count, 2);
  assert.equal(codex.min_seq, 1);
  assert.equal(codex.max_seq, 2);
  const dsh = sessions.find((s) => s.host === 'dsh' && s.session_id === 's2');
  assert.equal(dsh.event_count, 1);
  assert.equal(dsh.max_seq, 5);
  const unscoped = sessions.find((s) => s.session_id === 's3');
  assert.equal(unscoped.project, null);

  const hostOnly = runCli(['list', '--host', 'codex'], { cwd, dataDir });
  assert.equal(hostOnly.status, 0, hostOnly.stderr);
  assert.deepEqual(JSON.parse(hostOnly.stdout).map((s) => s.session_id), ['s1']);

  const projectOnly = runCli(['list', '--project', 'project-b'], { cwd, dataDir });
  assert.equal(projectOnly.status, 0, projectOnly.stderr);
  assert.deepEqual(
    JSON.parse(projectOnly.stdout).map((s) => `${s.host}:${s.session_id}`),
    ['dsh:s2'],
  );
});

test('read returns events with fromSeq, limit and project filters', (t) => {
  const { cwd, dataDir } = setupFixture(t);
  const result = runCli(
    ['read', 'codex', 's1', '--from-seq', '2', '--limit', '10'],
    { cwd, dataDir },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const events = JSON.parse(result.stdout);
  assert.equal(events.length, 1);
  assert.equal(events[0].seq, 2);
  assert.equal(events[0].event_type, 'Stop');
  assert.deepEqual(events[0].payload, { last_assistant_message: 'done' });
  assert.equal(events[0].host, 'codex');
  assert.equal(events[0].session_id, 's1');

  const filtered = runCli(['read', 'dsh', 's2', '--project', 'project-b'], { cwd, dataDir });
  assert.equal(filtered.status, 0, filtered.stderr);
  assert.equal(JSON.parse(filtered.stdout).length, 1);

  const wrongProject = runCli(['read', 'dsh', 's2', '--project', 'project-a'], { cwd, dataDir });
  assert.equal(wrongProject.status, 0, wrongProject.stderr);
  assert.deepEqual(JSON.parse(wrongProject.stdout), []);
});

test('export writes exact newline-separated JSONL to a new external file', (t) => {
  const { root, cwd, dataDir } = setupFixture(t);
  const exportsDir = path.join(root, 'exports');
  fs.mkdirSync(exportsDir);
  const target = path.join(exportsDir, 's1.jsonl');
  const result = runCli(['export', 'codex', 's1', target], { cwd, dataDir });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  const content = fs.readFileSync(target, 'utf8');
  assert.ok(content.endsWith('\n'));
  const lines = content.trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(lines.map((event) => event.seq), [1, 2]);
  assert.deepEqual(lines[0].payload, { prompt: 'hi' });
  assert.equal(lines[1].event_type, 'Stop');
});

test('export refuses existing, relative, inside-cwd or symlinked targets without overwriting', (t) => {
  const { root, cwd, dataDir } = setupFixture(t);
  const exportsDir = path.join(root, 'exports');
  fs.mkdirSync(exportsDir);

  const existing = path.join(exportsDir, 'existing.jsonl');
  fs.writeFileSync(existing, 'keep-me\n', 'utf8');
  const existsRun = runCli(['export', 'codex', 's1', existing], { cwd, dataDir });
  assert.notEqual(existsRun.status, 0);
  assert.match(existsRun.stderr, /EXPORT_FILE_EXISTS/);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'keep-me\n');

  const relativeRun = runCli(['export', 'codex', 's1', 'relative.jsonl'], { cwd, dataDir });
  assert.notEqual(relativeRun.status, 0);
  assert.match(relativeRun.stderr, /absolute/i);
  assert.equal(fs.existsSync(path.join(cwd, 'relative.jsonl')), false);

  const inside = path.join(cwd, 'leak.jsonl');
  const insideRun = runCli(['export', 'codex', 's1', inside], { cwd, dataDir });
  assert.notEqual(insideRun.status, 0);
  assert.match(insideRun.stderr, /outside/i);
  assert.equal(fs.existsSync(inside), false);

  const linkDir = path.join(root, 'escape-link');
  let linkCreated = false;
  try {
    fs.symlinkSync(cwd, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    linkCreated = true;
  } catch {
    // Some hosts disallow links; the lexical containment check above still ran.
  }
  if (linkCreated) {
    const escaped = path.join(linkDir, 'escaped.jsonl');
    const linkRun = runCli(['export', 'codex', 's1', escaped], { cwd, dataDir });
    assert.notEqual(linkRun.status, 0);
    assert.match(linkRun.stderr, /outside/i);
    assert.equal(fs.existsSync(path.join(cwd, 'escaped.jsonl')), false);
  }
});

test('usage and invalid options exit non-zero without opening the store', (t) => {
  const { cwd, dataDir } = setupFixture(t);
  const missing = runCli([], { cwd, dataDir });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Usage: lavatory-residue/);

  const badHost = runCli(['list', '--host', 'other'], { cwd, dataDir });
  assert.equal(badHost.status, 1);
  assert.match(badHost.stderr, /host/i);

  const badLimit = runCli(['read', 'codex', 's1', '--limit', 'nope'], { cwd, dataDir });
  assert.equal(badLimit.status, 1);
  assert.match(badLimit.stderr, /limit/i);

  const unknownOption = runCli(['list', '--bogus', 'x'], { cwd, dataDir });
  assert.equal(unknownOption.status, 1);
  assert.match(unknownOption.stderr, /Unknown option/);
});
