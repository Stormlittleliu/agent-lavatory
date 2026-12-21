import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { patchDocument } from '../src/core/patch.mjs';

const SERVER_PATH = fileURLToPath(new URL('../server.mjs', import.meta.url));

function parseResult(result) {
  assert.equal(result.content.length, 1);
  const payload = JSON.parse(result.content[0].text);
  assert.deepEqual(result.structuredContent, payload);
  return payload;
}

function expectOk(result) {
  const payload = parseResult(result);
  assert.equal(payload.ok, true);
  assert.notEqual(result.isError, true);
  return payload;
}

function expectError(result, code) {
  const payload = parseResult(result);
  assert.equal(payload.ok, false);
  assert.equal(result.isError, true);
  assert.equal(payload.code, code);
  return payload;
}

async function createHarness(t) {
  const root = await mkdtemp(join(tmpdir(), 'lavatory-mcp-v02-'));
  const cwd = join(root, 'project');
  const dataDir = join(root, 'data');
  await mkdir(join(cwd, '.git'), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  const sessions = [];
  t.after(async () => {
    for (const session of sessions.reverse()) {
      try {
        await session.close();
      } catch {
      }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function open(env = {}, options = {}) {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_PATH],
      cwd: options.cwd ?? cwd,
      env: {
        LAVATORY_PROJECT: 'project-a',
        LAVATORY_HOME: dataDir,
        ...env,
      },
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    const client = new Client({ name: 'lavatory-v02-tests', version: '0.2.0' });
    await client.connect(transport, { timeout: 20_000 });
    const session = {
      client,
      stderr: () => stderr,
      close: () => client.close().catch(() => {}),
    };
    sessions.push(session);
    return session;
  }

  return { root, cwd, dataDir, open };
}

async function save(client, args) {
  return expectOk(
    await client.callTool({ name: 'doc_save', arguments: args }, undefined, { timeout: 20_000 }),
  );
}

async function read(client, args) {
  return expectOk(
    await client.callTool({ name: 'doc_read', arguments: args }, undefined, { timeout: 20_000 }),
  );
}

async function patch(client, args) {
  return client.callTool({ name: 'doc_patch', arguments: args }, undefined, { timeout: 20_000 });
}

test('patchDocument validates arguments and version precedence without generic shape probing', () => {
  assert.deepEqual(patchDocument({}, {}), { ok: false, code: 'INVALID_INPUT' });
  assert.deepEqual(
    patchDocument({ doc_read: () => ({ ok: true, doc: { version: 3, body: 'abc' } }) }, {
      key: 'doc',
      expected_version: 2,
      old_text: 'does-not-exist',
      new_text: 'x',
    }),
    { ok: false, code: 'VERSION_CONFLICT', current_version: 3 },
  );
});

test('doc_patch applies one exact edit, supports empty replacement, and failures never write', async (t) => {
  const ws = await createHarness(t);
  const { client } = await ws.open();
  const created = await save(client, {
    key: 'patch-target',
    title: 'Patch target',
    body: 'line one\nline two\nline three',
    source: 'origin',
    expected_version: 0,
    kind: 'decision',
    scopes: ['p0', 'mcp'],
  });
  assert.equal(created.doc.version, 1);

  const firstResult = await patch(client, {
    key: 'patch-target',
    expected_version: 1,
    source: 'patch-1',
    old_text: 'line two',
    new_text: 'LINE 2',
  });
  const first = expectOk(firstResult);
  assert.deepEqual(Object.keys(first).sort(), ['key', 'ok', 'project', 'version']);
  assert.equal(first.key, 'patch-target');
  assert.equal(first.project, 'project-a');
  assert.equal(first.version, 2);
  const afterFirst = (await read(client, { key: 'patch-target' })).doc;
  assert.equal(afterFirst.body, 'line one\nLINE 2\nline three');
  assert.equal(afterFirst.source, 'patch-1');
  assert.equal(afterFirst.kind, 'decision');
  assert.deepEqual(afterFirst.scopes, ['p0', 'mcp']);
  assert.equal(afterFirst.title, 'Patch target');

  expectOk(
    await patch(client, {
      key: 'patch-target',
      expected_version: 2,
      source: 'patch-2',
      old_text: 'LINE 2\n',
      new_text: '',
    }),
  );
  const afterEmpty = (await read(client, { key: 'patch-target' })).doc;
  assert.equal(afterEmpty.version, 3);
  assert.equal(afterEmpty.body, 'line one\nline three');

  expectError(
    await patch(client, {
      key: 'patch-target',
      expected_version: 3,
      source: 'patch-miss',
      old_text: 'not present',
      new_text: 'x',
    }),
    'NO_MATCH',
  );
  const afterNoMatch = (await read(client, { key: 'patch-target' })).doc;
  assert.equal(afterNoMatch.version, 3);
  assert.equal(afterNoMatch.body, 'line one\nline three');

  const priority = expectError(
    await patch(client, {
      key: 'patch-target',
      expected_version: 2,
      source: 'stale',
      old_text: 'definitely missing',
      new_text: 'x',
    }),
    'VERSION_CONFLICT',
  );
  assert.equal(priority.current_version, 3);
  const afterConflict = (await read(client, { key: 'patch-target' })).doc;
  assert.equal(afterConflict.version, 3);
  assert.equal(afterConflict.body, 'line one\nline three');

  expectError(
    await patch(client, {
      key: 'missing-doc',
      expected_version: 1,
      source: 'missing',
      old_text: 'a',
      new_text: 'b',
    }),
    'NOT_FOUND',
  );
});

test('doc_patch detects overlapping ambiguous matches and refuses archived documents', async (t) => {
  const ws = await createHarness(t);
  const { client } = await ws.open();
  await save(client, {
    key: 'repeat',
    title: 'Repeated text',
    body: 'aaaa',
    source: 'origin',
    expected_version: 0,
  });
  expectError(
    await patch(client, {
      key: 'repeat',
      expected_version: 1,
      source: 'ambiguous',
      old_text: 'aa',
      new_text: 'b',
    }),
    'AMBIGUOUS_MATCH',
  );
  const unchanged = (await read(client, { key: 'repeat' })).doc;
  assert.equal(unchanged.version, 1);
  assert.equal(unchanged.body, 'aaaa');

  expectOk(
    await client.callTool({ name: 'doc_archive', arguments: { key: 'repeat', expected_version: 1 } }),
  );
  expectError(
    await patch(client, {
      key: 'repeat',
      expected_version: 1,
      source: 'after-archive',
      old_text: 'a',
      new_text: 'b',
    }),
    'ARCHIVED',
  );
});

test('project allowlists isolate documents, expose allowed projects, and reject others', async (t) => {
  const ws = await createHarness(t);
  const { client } = await ws.open({ LAVATORY_ALLOW_PROJECTS: 'project-b' });
  await save(client, {
    key: 'shared',
    title: 'A',
    body: 'body A',
    source: 'a',
    expected_version: 0,
  });
  await save(client, {
    key: 'shared',
    title: 'B',
    body: 'body B',
    source: 'b',
    expected_version: 0,
    project: 'project-b',
  });

  const defaultList = expectOk(await client.callTool({ name: 'doc_list', arguments: {} }));
  assert.equal(defaultList.project, 'project-a');
  assert.deepEqual(defaultList.projects, ['project-a', 'project-b']);
  assert.equal(defaultList.items.length, 1);
  assert.equal(defaultList.items[0].body, undefined);

  const bRead = (await read(client, { key: 'shared', project: 'project-b' })).doc;
  assert.equal(bRead.title, 'B');
  assert.equal(bRead.body, 'body B');

  expectError(
    await client.callTool({ name: 'doc_read', arguments: { key: 'shared', project: 'project-c' } }),
    'PROJECT_DENIED',
  );
  expectError(
    await client.callTool({ name: 'doc_list', arguments: { project: 'project-c' } }),
    'PROJECT_DENIED',
  );
});

test('legacy PROJECT_DOCS_ALLOW_PROJECTS remains accepted', async (t) => {
  const ws = await createHarness(t);
  const { client } = await ws.open({
    LAVATORY_PROJECT: 'project-a',
    PROJECT_DOCS_ALLOW_PROJECTS: 'project-b',
  });
  await save(client, {
    key: 'legacy-allow',
    title: 'B',
    body: 'legacy allow body',
    source: 'b',
    expected_version: 0,
    project: 'project-b',
  });
  const listed = expectOk(
    await client.callTool({ name: 'doc_list', arguments: { project: 'project-b' } }),
  );
  assert.deepEqual(listed.projects, ['project-a', 'project-b']);
  assert.equal(listed.items.length, 1);
});

test('trace rejects cwd and symlink escapes and writes only minimal external records', async (t) => {
  const ws = await createHarness(t);

  const inside = await ws.open({ LAVATORY_TRACE: join(ws.cwd, 'inside.jsonl') });
  expectOk(await inside.client.callTool({ name: 'doc_list', arguments: {} }));
  assert.equal(existsSync(join(ws.cwd, 'inside.jsonl')), false);
  assert.match(inside.stderr(), /LAVATORY_TRACE ignored/);

  const aliasRoot = join(ws.root, 'outside');
  await mkdir(aliasRoot, { recursive: true });
  const alias = join(aliasRoot, 'alias-to-project');
  await symlink(ws.cwd, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const symlinked = await ws.open({ LAVATORY_TRACE: join(alias, 'inside-via-link.jsonl') });
  expectOk(await symlinked.client.callTool({ name: 'doc_list', arguments: {} }));
  assert.equal(existsSync(join(ws.cwd, 'inside-via-link.jsonl')), false);

  const tracePath = join(ws.root, 'trace.jsonl');
  const traced = await ws.open({ LAVATORY_TRACE: tracePath });
  const secretBody = 'TRACE_MUST_NOT_CONTAIN_BODY_' + randomUUID();
  await save(traced.client, {
    key: 'traced',
    title: 'Trace',
    body: secretBody,
    source: 'trace-test',
    expected_version: 0,
  });
  expectOk(await traced.client.callTool({ name: 'doc_list', arguments: {} }));
  await traced.close();

  const raw = await readFile(tracePath, 'utf8');
  assert.equal(raw.includes(secretBody), false);
  const records = raw
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(records.length >= 2);
  for (const record of records) {
    assert.equal(typeof record.tool, 'string');
    assert.ok(record.status === 'ok' || record.status === 'error');
    assert.equal(Number.isInteger(record.input_bytes), true);
    assert.equal(Number.isInteger(record.output_bytes), true);
    assert.equal(Number.isFinite(record.duration_ms), true);
    assert.equal(Object.hasOwn(record, 'body'), false);
  }
});
