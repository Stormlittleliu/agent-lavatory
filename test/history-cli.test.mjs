import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from '../src/capture/residue.mjs';

const CLI = fileURLToPath(new URL('../history-cli.mjs', import.meta.url));

function setup(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lavatory-history-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = openResidueStore({ dataDir });
  const events = [
    {
      host: 'codex',
      session_id: 's1',
      seq: 1,
      project: 'alpha',
      event_type: 'UserPromptSubmit',
      payload: { prompt: 'hello alpha' },
    },
    {
      host: 'dsh',
      session_id: 's2',
      seq: 1,
      project: 'beta',
      event_type: 'user/message',
      payload: { source: { kind: 'user' }, content: [{ type: 'text', text: 'beta only' }] },
    },
    {
      host: 'dsh',
      session_id: 's3',
      seq: 1,
      project: 'alpha',
      event_type: 'user/message',
      payload: { source: { kind: 'user' }, content: [{ type: 'text', text: 'second alpha' }] },
    },
    {
      host: 'dsh',
      session_id: 's4',
      seq: 1,
      project: 'alpha',
      turn: 1,
      event_type: 'user/message',
      payload: { source: { kind: 'user' }, content: [{ type: 'text', text: 'inspect alpha file' }] },
    },
    {
      host: 'dsh',
      session_id: 's4',
      seq: 2,
      project: 'alpha',
      turn: 1,
      event_type: 'tool/call',
      payload: { callId: 'call-1', name: 'read', arguments: '{"path":"notes.md"}' },
    },
    {
      host: 'dsh',
      session_id: 's4',
      seq: 3,
      project: 'alpha',
      turn: 1,
      event_type: 'tool/result',
      payload: {
        message: {
          toolCallId: 'call-1',
          content: [{ type: 'text', text: 'alpha note body' }],
          isError: false,
        },
      },
    },
  ];
  store.appendEvents(events);
  store.close();
  return dataDir;
}

function run(dataDir, args, project = 'alpha') {
  const env = {
    ...process.env,
    LAVATORY_HOME: dataDir,
    PROJECT_DOCS_HOME: dataDir,
    LAVATORY_PROJECT: project,
    PROJECT_DOCS_PROJECT: project,
  };
  delete env.LAVATORY_ROOT;
  const cwd = fs.existsSync(dataDir) ? dataDir : os.tmpdir();
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
  let json;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    json = undefined;
  }
  return { ...res, json };
}

function assertFailure(res, expectedCode) {
  assert.notEqual(res.status, 0);
  assert.equal(res.error, undefined);
  assert.equal(res.json?.ok, false);
  assert.equal(typeof res.json?.code, 'string');
  if (expectedCode !== undefined) {
    assert.equal(res.json.code, expectedCode);
  }
}

test('list scopes by project, filters host, and paginates', (t) => {
  const dataDir = setup(t);
  let res = run(dataDir, ['list']);
  assert.equal(res.status, 0);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.project, 'alpha');
  assert.deepEqual(res.json.items.map((item) => item.session_id).sort(), ['s1', 's3', 's4']);
  assert.equal(res.json.next_offset, null);
  assert.equal(res.json.truncated, false);
  assert.equal(Object.hasOwn(res.json, 'health'), false);

  res = run(dataDir, ['list', '--limit=1']);
  assert.equal(res.status, 0);
  assert.equal(res.json.items.length, 1);
  assert.equal(res.json.next_offset, 1);
  assert.equal(res.json.truncated, false);

  res = run(dataDir, ['list', '--host', 'dsh', '--offset=0', '--limit=1']);
  assert.equal(res.status, 0);
  assert.equal(res.json.items.length, 1);
  assert.equal(res.json.items[0].session_id, 's3');
  assert.equal(res.json.items[0].host, 'dsh');
  assert.equal(res.json.next_offset, 1);
  assert.equal(res.json.truncated, false);

  res = run(dataDir, ['list', '--host', 'dsh', '--offset=1', '--limit=1']);
  assert.equal(res.status, 0);
  assert.equal(res.json.items.length, 1);
  assert.equal(res.json.items[0].session_id, 's4');
  assert.equal(res.json.items[0].host, 'dsh');
  assert.equal(res.json.next_offset, null);
  assert.equal(res.json.truncated, false);

  res = run(dataDir, ['list', '--host', 'antigravity']);
  assert.equal(res.status, 0);
  assert.deepEqual(res.json, {
    ok: true,
    project: 'alpha',
    items: [],
    next_offset: null,
    truncated: false,
  });
});

test('timeline, action, and search expose health and match refs', (t) => {
  const dataDir = setup(t);
  let res = run(dataDir, ['timeline', 'codex', 's1']);
  assert.equal(res.status, 0);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.project, 'alpha');
  assert.ok(res.json.health);
  assert.equal(res.json.items[0].kind, 'message');
  assert.equal(res.json.items[0].text, 'hello alpha');
  assert.equal(res.json.truncated, false);

  res = run(dataDir, ['search', 'codex', 's1', 'alpha']);
  assert.equal(res.status, 0);
  assert.equal(res.json.ok, true);
  assert.ok(res.json.health);
  assert.equal(res.json.items.length, 1);
  assert.deepEqual(res.json.items[0].match.ref, { host: 'codex', session_id: 's1', seq: 1 });
  assert.equal(res.json.truncated, false);

  res = run(dataDir, ['timeline', 'dsh', 's4']);
  assert.equal(res.status, 0);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.project, 'alpha');
  assert.ok(res.json.health);
  assert.equal(res.json.truncated, false);
  assert.equal(res.json.items.length, 2);
  assert.equal(res.json.items[0].kind, 'message');
  assert.equal(res.json.items[0].role, 'user');
  assert.equal(res.json.items[0].text, 'inspect alpha file');
  assert.equal(res.json.items[1].kind, 'action');
  assert.equal(res.json.items[1].name, 'read');
  assert.equal(res.json.items[1].status, 'success');
  assert.equal(res.json.items[1].call_id, 'call-1');
  assert.deepEqual(res.json.items[1].ref, { host: 'dsh', session_id: 's4', seq: 2 });

  const byCall = run(dataDir, ['action', 'dsh', 's4', '2']);
  assert.equal(byCall.status, 0);
  assert.equal(byCall.json.ok, true);
  assert.ok(byCall.json.health);
  assert.equal(byCall.json.items.length, 1);
  assert.equal(byCall.json.items[0].call_id, 'call-1');
  assert.equal(byCall.json.items[0].name, 'read');
  assert.equal(byCall.json.items[0].status, 'success');
  assert.deepEqual(byCall.json.items[0].ref, { host: 'dsh', session_id: 's4', seq: 2 });
  assert.deepEqual(byCall.json.items[0].results, [
    { text: 'alpha note body', ref: { host: 'dsh', session_id: 's4', seq: 3 } },
  ]);

  const byResult = run(dataDir, ['action', 'dsh', 's4', '3']);
  assert.equal(byResult.status, 0);
  assert.equal(byResult.json.ok, true);
  assert.ok(byResult.json.health);
  assert.deepEqual(byResult.json.items, byCall.json.items);
});

test('rejects project selection, illegal args, and illegal project while empty valid project succeeds', (t) => {
  const dataDir = setup(t);
  for (const args of [
    ['list', '--project', 'alpha'],
    ['list', '--project=alpha'],
    ['list', '-p', 'alpha'],
    ['list', '--host', 'bogus'],
    ['list', 'extra'],
    ['timeline', 'codex'],
    ['timeline', 'dsh', 's1', '--host', 'dsh'],
    ['action', 'codex', 's1', 'bad'],
    ['search', 'codex', 's1', ''],
  ]) assertFailure(run(dataDir, args));

  const emptyProject = run(dataDir, ['list'], 'gamma');
  assert.equal(emptyProject.status, 0);
  assert.deepEqual(emptyProject.json, {
    ok: true,
    project: 'gamma',
    items: [],
    next_offset: null,
    truncated: false,
  });

  assertFailure(run(dataDir, ['list'], 'Bad Project!'), 'invalid_project');
  assertFailure(run('relative/path', ['list']), 'data_dir_not_absolute');
});
