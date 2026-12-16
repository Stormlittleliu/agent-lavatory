import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ENV_SERVER_BIN = (process.env.LAVATORY_TEST_BIN || process.env.PROJECT_DOCS_TEST_BIN)?.trim();
const SERVER_PATH = ENV_SERVER_BIN
  ? (isAbsolute(ENV_SERVER_BIN) ? ENV_SERVER_BIN : resolve(ENV_SERVER_BIN))
  : fileURLToPath(new URL('../server.mjs', import.meta.url));

const TOOL_NAMES = ['doc_archive', 'doc_list', 'doc_patch', 'doc_read', 'doc_save'];
const DOC_FIELDS = ['id', 'key', 'title', 'body', 'source', 'kind', 'scopes', 'version', 'status', 'updated_at'];
const LIST_ITEM_FIELDS = DOC_FIELDS.filter((field) => field !== 'body');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const VALID_STATUSES = new Set(['active', 'superseded', 'archived']);
const VALID_KINDS = new Set(['note', 'decision', 'contract', 'plan', 'handoff', 'investigation', 'report']);
const IDENTIFIER_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;

function preview(value) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text === undefined) return String(value);
  return text.length > 1000 ? `${text.slice(0, 1000)}...` : text;
}

function assertDocShape(doc, expected = {}, label = 'doc') {
  assert.ok(doc && typeof doc === 'object' && !Array.isArray(doc), `${label}: doc must be an object`);
  for (const field of DOC_FIELDS) {
    assert.ok(Object.hasOwn(doc, field), `${label}: doc is missing field ${field}`);
  }
  assert.equal(typeof doc.id, 'string', `${label}: id must be a string`);
  assert.match(doc.id, UUID_RE, `${label}: id must be a UUID`);
  assert.equal(typeof doc.key, 'string', `${label}: key must be a string`);
  assert.equal(typeof doc.title, 'string', `${label}: title must be a string`);
  assert.ok(doc.title.length > 0, `${label}: title must not be empty`);
  assert.equal(typeof doc.body, 'string', `${label}: body must be a string`);
  assert.ok(doc.body.length > 0, `${label}: body must not be empty`);
  assert.equal(typeof doc.source, 'string', `${label}: source must be a string`);
  assert.ok(doc.source.length > 0, `${label}: source must not be empty`);
  assert.ok(VALID_KINDS.has(doc.kind), `${label}: unexpected kind ${preview(doc.kind)}`);
  assert.ok(Array.isArray(doc.scopes), `${label}: scopes must be an array`);
  assert.ok(doc.scopes.length <= 12, `${label}: scopes must contain at most 12 tags`);
  assert.equal(new Set(doc.scopes).size, doc.scopes.length, `${label}: scopes must be unique`);
  for (const scope of doc.scopes) {
    assert.equal(typeof scope, 'string', `${label}: each scope must be a string`);
    assert.match(scope, IDENTIFIER_RE, `${label}: scope ${preview(scope)} must match the key pattern`);
  }
  assert.ok(Number.isInteger(doc.version) && doc.version >= 1, `${label}: version must be a positive integer`);
  assert.ok(VALID_STATUSES.has(doc.status), `${label}: unexpected status ${preview(doc.status)}`);
  assert.equal(typeof doc.updated_at, 'string', `${label}: updated_at must be a string`);
  assert.match(doc.updated_at, ISO_TIMESTAMP_RE, `${label}: updated_at must be an ISO timestamp`);
  assert.ok(!Number.isNaN(Date.parse(doc.updated_at)), `${label}: updated_at must be parseable as a date`);

  for (const [field, value] of Object.entries(expected)) {
    assert.deepEqual(doc[field], value, `${label}: unexpected ${field}; doc=${preview(doc)}`);
  }
}

function assertListItem(item, fullDoc, label = 'list item') {
  assert.ok(item && typeof item === 'object' && !Array.isArray(item), `${label}: item must be an object`);
  assert.equal(Object.hasOwn(item, 'body'), false, `${label}: item must not contain body`);
  for (const field of LIST_ITEM_FIELDS) {
    assert.ok(Object.hasOwn(item, field), `${label}: item is missing field ${field}`);
    if (fullDoc) {
      assert.deepEqual(item[field], fullDoc[field], `${label}: item.${field} must match the saved doc`);
    }
  }
  assert.equal(typeof item.summary, 'string', `${label}: summary must be a string`);
  assert.ok(item.summary.length > 0, `${label}: summary must not be empty`);
  assert.ok(item.summary.length <= 120, `${label}: summary must be at most 120 characters`);
  assert.equal(/[\r\n]/.test(item.summary), false, `${label}: summary must be flattened to one line`);
}

function parseJsonResult(result, label) {
  assert.ok(result && typeof result === 'object', `${label}: tool call must resolve to a result object`);
  assert.ok(Array.isArray(result.content), `${label}: result.content must be an array`);
  assert.equal(result.content.length, 1, `${label}: expected exactly one text content item; got ${preview(result.content)}`);
  const [part] = result.content;
  assert.equal(part?.type, 'text', `${label}: expected a text content item; got ${preview(part)}`);
  assert.equal(typeof part.text, 'string', `${label}: text content must be a string`);

  let parsed;
  try {
    parsed = JSON.parse(part.text);
  } catch (error) {
    assert.fail(
      `${label}: text content must be pure JSON (${error instanceof Error ? error.message : String(error)}): ${preview(part.text)}`
    );
  }
  assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed), `${label}: JSON payload must be an object`);
  assert.ok(
    result.structuredContent && typeof result.structuredContent === 'object' && !Array.isArray(result.structuredContent),
    `${label}: result.structuredContent must be an object matching the JSON text`
  );
  assert.deepEqual(result.structuredContent, parsed, `${label}: structuredContent must equal the JSON text payload`);
  return parsed;
}

function expectOk(result, label) {
  const payload = parseJsonResult(result, label);
  assert.equal(payload.ok, true, `${label}: expected ok:true, got ${preview(payload)}`);
  assert.notEqual(result.isError, true, `${label}: successful tool call must not be marked isError`);
  return payload;
}

function expectFailure(result, label, allowedCodes) {
  assert.ok(Array.isArray(allowedCodes) && allowedCodes.length > 0, `${label}: test must allow at least one code`);
  const payload = parseJsonResult(result, label);
  assert.equal(payload.ok, false, `${label}: expected ok:false, got ${preview(payload)}`);
  assert.equal(result.isError, true, `${label}: business failure must be marked isError:true`);
  assert.ok(allowedCodes.includes(payload.code), `${label}: expected code in ${allowedCodes.join('/')}, got ${preview(payload)}`);
  if (Object.hasOwn(payload, 'current_version')) {
    assert.ok(
      Number.isInteger(payload.current_version) && payload.current_version >= 1,
      `${label}: current_version must be a positive integer when present`
    );
  }
  return payload;
}

function expectRejectedInputResult(result, label) {
  assert.ok(result && typeof result === 'object', `${label}: tool call must resolve to a result object`);
  if (
    Object.hasOwn(result, 'structuredContent') &&
    result.structuredContent !== undefined &&
    result.structuredContent !== null
  ) {
    const payload = parseJsonResult(result, label);
    assert.equal(payload.ok, false, `${label}: invalid input must return ok:false, got ${preview(payload)}`);
    assert.equal(result.isError, true, `${label}: invalid input failure must be marked isError:true`);
    assert.equal(payload.code, 'INVALID_INPUT', `${label}: invalid input must use INVALID_INPUT, got ${preview(payload)}`);
    return payload;
  }

  assert.equal(result.isError, true, `${label}: invalid input must be rejected; got ${preview(result)}`);
  const text = Array.isArray(result.content)
    ? result.content
        .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('\n')
    : '';
  assert.ok(text.trim().length > 0, `${label}: rejected input must include an error message`);
  return null;
}

async function callTool(client, name, args, label = name) {
  try {
    return await client.callTool({ name, arguments: args }, undefined, { timeout: 20_000 });
  } catch (error) {
    assert.fail(
      `${label}: tools/call ${name} rejected instead of returning JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function saveDocument(client, args, label = `doc_save ${args.key}`) {
  const payload = expectOk(await callTool(client, 'doc_save', args, label), label);
  return payload.doc;
}

async function readDocument(client, args, label = `doc_read ${args.key}`) {
  const payload = expectOk(await callTool(client, 'doc_read', args, label), label);
  return payload.doc;
}

async function listDocuments(client, args = {}, label = 'doc_list') {
  const payload = expectOk(await callTool(client, 'doc_list', args, label), label);
  assert.ok(Number.isInteger(payload.total) && payload.total >= 0, `${label}: total must be a non-negative integer`);
  assert.ok(Array.isArray(payload.items), `${label}: items must be an array`);
  return payload;
}

async function archiveDocument(client, args, label = `doc_archive ${args.key}`) {
  const payload = expectOk(await callTool(client, 'doc_archive', args, label), label);
  return payload.doc;
}

function itemKeys(listPayload) {
  return listPayload.items.map((item) => item.key);
}

async function createWorkspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'mcp-agent-lavatory-test-'));
  const cwd = join(root, 'project');
  const dataDir = join(root, 'data');
  await mkdir(cwd, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const sessions = [];
  t.after(async () => {
    for (const session of sessions.slice().reverse()) {
      try {
        await session.close();
      } catch {
        // Best-effort cleanup only.
      }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function open(options = {}) {
    const project = options.project ?? `project-${randomUUID()}`;
    const sessionCwd = options.cwd ?? cwd;
    const sessionDataDir = options.dataDir ?? dataDir;

    if (!existsSync(SERVER_PATH)) {
      throw new Error(
        `MCP server entrypoint not found: ${SERVER_PATH}. Set LAVATORY_TEST_BIN (or legacy PROJECT_DOCS_TEST_BIN) to an installed absolute server.mjs path.`
      );
    }

    // The official StdioClientTransport spawns with windowsHide on win32 and never uses a shell.
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_PATH],
      cwd: sessionCwd,
      env: {
        LAVATORY_PROJECT: project,
        LAVATORY_HOME: sessionDataDir,
      },
      stderr: 'pipe',
    });

    let stderr = '';
    transport.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    const client = new Client({
      name: 'mcp-agent-lavatory-blackbox-tests',
      version: '0.2.0',
    });

    try {
      await client.connect(transport, { timeout: 20_000 });
    } catch (error) {
      try {
        await client.close();
      } catch {
        // Ignore close failures while reporting the connection failure.
      }
      const stderrText = stderr.trim();
      throw new Error(
        `Failed to connect to MCP server ${SERVER_PATH}: ${error instanceof Error ? error.message : String(error)}` +
          (stderrText ? `\nServer stderr:\n${stderrText}` : ''),
        { cause: error }
      );
    }

    let closePromise;
    const session = {
      client,
      transport,
      project,
      cwd: sessionCwd,
      dataDir: sessionDataDir,
      stderr: () => stderr,
      close() {
        if (!closePromise) {
          closePromise = client.close().catch(() => {});
        }
        return closePromise;
      },
    };
    sessions.push(session);
    return session;
  }

  return { root, cwd, dataDir, open };
}

function assertToolInputSchema(tool, requiredProperties, optionalProperties = []) {
  assert.ok(tool, 'tool must exist');
  assert.ok(tool.inputSchema && typeof tool.inputSchema === 'object', `${tool.name}: missing inputSchema`);
  assert.equal(tool.inputSchema.type, 'object', `${tool.name}: inputSchema.type must be object`);
  assert.ok(
    tool.inputSchema.properties && typeof tool.inputSchema.properties === 'object',
    `${tool.name}: missing inputSchema.properties`
  );
  for (const name of [...requiredProperties, ...optionalProperties]) {
    assert.ok(
      Object.hasOwn(tool.inputSchema.properties, name),
      `${tool.name}: inputSchema.properties is missing ${name}`
    );
  }
  const required = Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : [];
  for (const name of requiredProperties) {
    assert.ok(required.includes(name), `${tool.name}: input schema must require ${name}`);
  }
}

test('discovers the five document tools and their input fields', async (t) => {
  const ws = await createWorkspace(t);
  const { client } = await ws.open();

  let listResult;
  try {
    listResult = await client.listTools({}, { timeout: 20_000 });
  } catch (error) {
    assert.fail(`tools/list failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const tools = listResult.tools;
  assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    TOOL_NAMES,
    'server must expose exactly doc_save, doc_read, doc_list, doc_archive, and doc_patch'
  );

  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  assertToolInputSchema(byName.get('doc_save'), ['key', 'title', 'body', 'source', 'expected_version'], [
    'kind',
    'scopes',
    'project',
  ]);
  assertToolInputSchema(byName.get('doc_read'), ['key'], ['version', 'project']);
  assertToolInputSchema(byName.get('doc_list'), [], ['query', 'offset', 'limit', 'kind', 'scope', 'project']);
  assertToolInputSchema(byName.get('doc_archive'), ['key', 'expected_version'], ['project']);
  assertToolInputSchema(byName.get('doc_patch'), ['key', 'expected_version', 'source', 'old_text', 'new_text'], [
    'project',
  ]);
});

test('returns structured pure JSON and preserves Chinese content across save/read/list', async (t) => {
  const ws = await createWorkspace(t);
  const { client } = await ws.open();

  const title = '中文标题 🚀';
  const body = '# 中文正文\n\n- 第一项\n- 第二项：内容完整保留。';
  const source = '会话-中文任务-2026';

  const saved = expectOk(
    await callTool(
      client,
      'doc_save',
      {
        key: 'cn.doc',
        title,
        body,
        source,
        expected_version: 0,
      },
      'doc_save Chinese document'
    ),
    'doc_save Chinese document'
  );
  assertDocShape(saved.doc, { key: 'cn.doc', title, body, source, version: 1, status: 'active' }, 'saved doc');

  const readPayload = expectOk(
    await callTool(client, 'doc_read', { key: 'cn.doc' }, 'doc_read Chinese document'),
    'doc_read Chinese document'
  );
  assertDocShape(readPayload.doc, { key: 'cn.doc', title, body, source, version: 1, status: 'active' }, 'read doc');
  assert.deepEqual(readPayload.doc, saved.doc, 'reading the current document must return the saved document');

  const listed = await listDocuments(client, {}, 'doc_list Chinese document');
  assert.equal(listed.total, 1);
  assert.equal(listed.items.length, 1);
  assertListItem(listed.items[0], saved.doc, 'list item Chinese document');
  assert.ok(listed.items[0].summary.includes('中文正文'), 'summary must preserve Chinese body text');

  const missing = expectFailure(
    await callTool(client, 'doc_read', { key: 'missing.doc' }, 'doc_read missing document'),
    'doc_read missing document',
    ['NOT_FOUND']
  );
  assert.equal(missing.ok, false, 'business errors must be returned as structured JSON, not thrown');
});

test('persists documents across server restarts using the external data directory', async (t) => {
  const ws = await createWorkspace(t);
  const project = 'project-restart';
  const key = 'restart.doc';

  const first = await ws.open({ project });
  const v1 = await saveDocument(first.client, {
    key,
    title: '第一版标题',
    body: '第一版中文正文',
    source: 'session-restart-1',
    expected_version: 0,
  });
  const v2 = await saveDocument(first.client, {
    key,
    title: '第二版标题',
    body: '第二版中文正文',
    source: 'session-restart-2',
    expected_version: 1,
  });
  assert.equal(v2.id, v1.id, 'id must stay stable across versions');
  assert.equal(v2.version, 2);

  await first.close();

  const second = await ws.open({ project });
  const current = await readDocument(second.client, { key }, 'doc_read after restart');
  assertDocShape(
    current,
    {
      id: v1.id,
      key,
      title: '第二版标题',
      body: '第二版中文正文',
      source: 'session-restart-2',
      version: 2,
      status: 'active',
    },
    'doc after restart'
  );
  assert.deepEqual(current, v2, 'current document must survive restart unchanged');

  const old = await readDocument(second.client, { key, version: 1 }, 'doc_read old version after restart');
  assertDocShape(
    old,
    {
      id: v1.id,
      key,
      title: '第一版标题',
      body: '第一版中文正文',
      source: 'session-restart-1',
      version: 1,
      status: 'superseded',
    },
    'old version after restart'
  );

  const listed = await listDocuments(second.client, {}, 'doc_list after restart');
  assert.equal(listed.total, 1);
  assert.equal(listed.items.length, 1);
  assertListItem(listed.items[0], current, 'list item after restart');
});

test('isolates documents between projects sharing one store', async (t) => {
  const ws = await createWorkspace(t);
  const sessionA = await ws.open({ project: 'project-a' });
  const sessionB = await ws.open({ project: 'project-b' });
  const key = 'shared.key';

  const docA = await saveDocument(sessionA.client, {
    key,
    title: 'A 项目文档',
    body: 'A 项目正文',
    source: 'session-a',
    expected_version: 0,
  });
  const docB = await saveDocument(sessionB.client, {
    key,
    title: 'B 项目文档',
    body: 'B 项目正文',
    source: 'session-b',
    expected_version: 0,
  });
  const onlyB = await saveDocument(sessionB.client, {
    key: 'b.only',
    title: '仅 B 项目',
    body: '仅 B 可见正文',
    source: 'session-b',
    expected_version: 0,
  });

  assert.notEqual(docA.id, docB.id, 'same key in different projects must have distinct ids');
  assert.notEqual(docA.id, onlyB.id);

  const readA = await readDocument(sessionA.client, { key }, 'read A shared key');
  assertDocShape(readA, { id: docA.id, title: 'A 项目文档', body: 'A 项目正文', source: 'session-a', version: 1 }, 'A doc');
  const readB = await readDocument(sessionB.client, { key }, 'read B shared key');
  assertDocShape(readB, { id: docB.id, title: 'B 项目文档', body: 'B 项目正文', source: 'session-b', version: 1 }, 'B doc');

  const listA = await listDocuments(sessionA.client, {}, 'list A');
  assert.equal(listA.total, 1);
  assert.deepEqual(itemKeys(listA), [key]);
  const listB = await listDocuments(sessionB.client, {}, 'list B');
  assert.equal(listB.total, 2);
  assert.deepEqual(itemKeys(listB), ['b.only', key]);

  expectFailure(
    await callTool(sessionA.client, 'doc_read', { key: 'b.only' }, 'A reads B-only key'),
    'A reads B-only key',
    ['NOT_FOUND']
  );
  expectFailure(
    await callTool(sessionA.client, 'doc_archive', { key: 'b.only', expected_version: 1 }, 'A archives B-only key'),
    'A archives B-only key',
    ['NOT_FOUND']
  );

  const archivedA = await archiveDocument(sessionA.client, { key, expected_version: 1 }, 'archive A shared key');
  assert.equal(archivedA.status, 'archived');
  const stillActiveB = await readDocument(sessionB.client, { key }, 'B key after A archives it');
  assertDocShape(stillActiveB, { id: docB.id, version: 1, status: 'active' }, 'B doc after A archive');

  const updatedB = await saveDocument(sessionB.client, {
    key,
    title: 'B 更新文档',
    body: 'B 更新正文',
    source: 'session-b-v2',
    expected_version: 1,
  });
  assert.equal(updatedB.version, 2);
  assert.equal(updatedB.id, docB.id);
  assert.equal((await listDocuments(sessionA.client, {}, 'list A after archive')).total, 0);
});

test('generates stable unique UUIDs and preserves historical versions', async (t) => {
  const ws = await createWorkspace(t);
  const { client } = await ws.open();
  const key = 'history.doc';

  const v1 = await saveDocument(client, {
    key,
    title: '历史一',
    body: '第一版正文',
    source: 'history-s1',
    expected_version: 0,
  });
  const other = await saveDocument(client, {
    key: 'other.doc',
    title: '另一文档',
    body: '另一正文',
    source: 'history-other',
    expected_version: 0,
  });
  assert.notEqual(v1.id, other.id, 'different documents must have unique IDs');

  const v2 = await saveDocument(client, {
    key,
    title: '历史二',
    body: '第二版正文',
    source: 'history-s2',
    expected_version: 1,
  });
  const v3 = await saveDocument(client, {
    key,
    title: '历史三',
    body: '第三版正文',
    source: 'history-s3',
    expected_version: 2,
  });
  assert.equal(v2.id, v1.id);
  assert.equal(v3.id, v1.id);
  assert.equal(v3.version, 3);
  assert.notEqual(other.id, v3.id);

  const current = await readDocument(client, { key }, 'read current history doc');
  assertDocShape(
    current,
    { id: v1.id, title: '历史三', body: '第三版正文', source: 'history-s3', version: 3, status: 'active' },
    'current history doc'
  );

  const readV1 = await readDocument(client, { key, version: 1 }, 'read version 1');
  assertDocShape(
    readV1,
    { id: v1.id, title: '历史一', body: '第一版正文', source: 'history-s1', version: 1, status: 'superseded' },
    'historical version 1'
  );
  const readV2 = await readDocument(client, { key, version: 2 }, 'read version 2');
  assertDocShape(
    readV2,
    { id: v1.id, title: '历史二', body: '第二版正文', source: 'history-s2', version: 2, status: 'superseded' },
    'historical version 2'
  );
  const readV3 = await readDocument(client, { key, version: 3 }, 'read version 3');
  assertDocShape(
    readV3,
    { id: v1.id, title: '历史三', body: '第三版正文', source: 'history-s3', version: 3, status: 'active' },
    'current version 3'
  );

  expectFailure(
    await callTool(client, 'doc_read', { key, version: 4 }, 'read missing version 4'),
    'read missing version 4',
    ['NOT_FOUND']
  );
});

test('treats identical save as a no-op and prevents stale overwrites', async (t) => {
  const ws = await createWorkspace(t);
  const { client } = await ws.open();
  const key = 'overwrite.doc';

  const v1 = await saveDocument(client, {
    key,
    title: '原始标题',
    body: '原始正文',
    source: 'source-v1',
    expected_version: 0,
  });

  const repeated = await saveDocument(client, {
    key,
    title: '原始标题',
    body: '原始正文',
    source: 'source-v1',
    expected_version: 1,
  });
  assert.equal(repeated.version, 1, 'identical title/body at correct version must not increment version');
  assert.equal(repeated.id, v1.id);
  expectFailure(
    await callTool(client, 'doc_read', { key, version: 2 }, 'no-op save must not create version 2'),
    'no-op save must not create version 2',
    ['NOT_FOUND']
  );

  const v2 = await saveDocument(client, {
    key,
    title: '第二版标题',
    body: '第二版正文',
    source: 'source-v2',
    expected_version: 1,
  });
  assert.equal(v2.version, 2);
  assert.equal(v2.id, v1.id);

  const stale = expectFailure(
    await callTool(
      client,
      'doc_save',
      {
        key,
        title: '过期覆盖标题',
        body: '过期覆盖正文',
        source: 'source-stale',
        expected_version: 1,
      },
      'stale overwrite attempt'
    ),
    'stale overwrite attempt',
    ['VERSION_CONFLICT']
  );
  if (Object.hasOwn(stale, 'current_version')) {
    assert.equal(stale.current_version, 2, 'VERSION_CONFLICT current_version must match the live version');
  }

  const afterStale = await readDocument(client, { key }, 'read after stale overwrite');
  assertDocShape(
    afterStale,
    {
      id: v1.id,
      title: '第二版标题',
      body: '第二版正文',
      source: 'source-v2',
      version: 2,
      status: 'active',
    },
    'document after stale overwrite'
  );
  assert.deepEqual(afterStale, v2, 'stale write must not alter the current document');

  const readV1 = await readDocument(client, { key, version: 1 }, 'read v1 after stale overwrite');
  assertDocShape(
    readV1,
    { id: v1.id, title: '原始标题', body: '原始正文', source: 'source-v1', version: 1, status: 'superseded' },
    'v1 after stale overwrite'
  );

  const createOnExisting = expectFailure(
    await callTool(
      client,
      'doc_save',
      {
        key,
        title: '不应重建',
        body: '不应覆盖',
        source: 'source-create',
        expected_version: 0,
      },
      'expected_version 0 on existing document'
    ),
    'expected_version 0 on existing document',
    ['VERSION_CONFLICT']
  );
  assert.equal(createOnExisting.ok, false);
  assert.equal((await readDocument(client, { key }, 'read after create conflict')).version, 2);
});

test('archives without incrementing version and blocks resurrection, including after restart', async (t) => {
  const ws = await createWorkspace(t);
  const project = 'project-archive';
  const key = 'archive.doc';
  const first = await ws.open({ project });

  const v1 = await saveDocument(first.client, {
    key,
    title: '归档前一',
    body: '归档前第一版正文',
    source: 'archive-s1',
    expected_version: 0,
  });
  const v2 = await saveDocument(first.client, {
    key,
    title: '归档前标题',
    body: '归档前正文',
    source: 'archive-s2',
    expected_version: 1,
  });
  assert.equal(v2.version, 2);
  assert.equal(v2.id, v1.id);

  const staleArchive = expectFailure(
    await callTool(first.client, 'doc_archive', { key, expected_version: 1 }, 'archive with stale version'),
    'archive with stale version',
    ['VERSION_CONFLICT']
  );
  if (Object.hasOwn(staleArchive, 'current_version')) {
    assert.equal(staleArchive.current_version, 2);
  }
  const stillActive = await readDocument(first.client, { key }, 'read after stale archive');
  assertDocShape(stillActive, { id: v2.id, version: 2, status: 'active' }, 'doc after stale archive');

  const archived = await archiveDocument(first.client, { key, expected_version: 2 }, 'archive current version');
  assertDocShape(
    archived,
    {
      id: v2.id,
      key,
      title: '归档前标题',
      body: '归档前正文',
      source: 'archive-s2',
      version: 2,
      status: 'archived',
    },
    'archived doc'
  );
  assert.equal(archived.version, 2, 'archiving must not increment version');

  const defaultReadAfterArchive = expectFailure(
    await callTool(first.client, 'doc_read', { key }, 'default read of archived doc'),
    'default read of archived doc',
    ['ARCHIVED']
  );
  assert.equal(defaultReadAfterArchive.ok, false);

  const readArchivedV2 = await readDocument(first.client, { key, version: 2 }, 'read archived version 2');
  assertDocShape(
    readArchivedV2,
    {
      id: v2.id,
      key,
      title: '归档前标题',
      body: '归档前正文',
      source: 'archive-s2',
      version: 2,
      status: 'archived',
    },
    'archived version 2'
  );
  const readPreArchiveV1 = await readDocument(first.client, { key, version: 1 }, 'read pre-archive version 1');
  assertDocShape(
    readPreArchiveV1,
    {
      id: v1.id,
      key,
      title: '归档前一',
      body: '归档前第一版正文',
      source: 'archive-s1',
      version: 1,
    },
    'pre-archive version 1'
  );
  assert.ok(
    ['superseded', 'archived'].includes(readPreArchiveV1.status),
    `unexpected historical status after archive: ${readPreArchiveV1.status}`
  );

  assert.equal((await listDocuments(first.client, {}, 'list after archive')).total, 0);

  expectFailure(
    await callTool(
      first.client,
      'doc_save',
      {
        key,
        title: '试图复活标题',
        body: '试图复活正文',
        source: 'resurrect-current',
        expected_version: 2,
      },
      'save archived doc with current version'
    ),
    'save archived doc with current version',
    ['ARCHIVED']
  );
  expectFailure(
    await callTool(
      first.client,
      'doc_save',
      {
        key,
        title: '试图新建复活',
        body: '试图新建复活正文',
        source: 'resurrect-new',
        expected_version: 0,
      },
      'save archived doc with expected_version 0'
    ),
    'save archived doc with expected_version 0',
    ['ARCHIVED']
  );
  expectFailure(
    await callTool(first.client, 'doc_archive', { key, expected_version: 2 }, 'archive already archived doc'),
    'archive already archived doc',
    ['ARCHIVED']
  );
  assert.equal((await listDocuments(first.client, {}, 'list after resurrection attempts')).total, 0);
  expectFailure(
    await callTool(first.client, 'doc_read', { key }, 'default read after resurrection attempts'),
    'default read after resurrection attempts',
    ['ARCHIVED']
  );
  expectFailure(
    await callTool(first.client, 'doc_read', { key, version: 3 }, 'no version 3 after resurrection attempts'),
    'no version 3 after resurrection attempts',
    ['NOT_FOUND']
  );

  await first.close();

  const second = await ws.open({ project });
  assert.equal((await listDocuments(second.client, {}, 'list archived after restart')).total, 0);
  const readAfterRestart = await readDocument(second.client, { key, version: 2 }, 'read archived after restart');
  assertDocShape(
    readAfterRestart,
    {
      id: v2.id,
      key,
      title: '归档前标题',
      body: '归档前正文',
      source: 'archive-s2',
      version: 2,
      status: 'archived',
    },
    'archived version after restart'
  );
  expectFailure(
    await callTool(
      second.client,
      'doc_save',
      {
        key,
        title: '重启后复活',
        body: '重启后复活正文',
        source: 'resurrect-after-restart',
        expected_version: 2,
      },
      'save archived doc after restart'
    ),
    'save archived doc after restart',
    ['ARCHIVED']
  );
});

test('filters current documents literally and does not search historical revisions', async (t) => {
  const ws = await createWorkspace(t);
  const { client } = await ws.open();

  const alpha = await saveDocument(client, {
    key: 'search.alpha',
    title: '部署手册',
    body: '第一行\nliteral foo.bar 标记 alpha-only',
    source: 'query-test',
    expected_version: 0,
  });
  await saveDocument(client, {
    key: 'search.beta',
    title: '设计笔记',
    body: 'fooxbar 以及 beta-only',
    source: 'query-test',
    expected_version: 0,
  });
  await saveDocument(client, {
    key: 'search.gamma',
    title: '部署记录',
    body: 'gamma-only 普通内容',
    source: 'query-test',
    expected_version: 0,
  });

  const literal = await listDocuments(client, { query: 'foo.bar' }, 'literal query foo.bar');
  assert.equal(literal.total, 1, 'dot in query must be literal, not a regex wildcard');
  assert.deepEqual(itemKeys(literal), ['search.alpha']);

  const titleQuery = await listDocuments(client, { query: '部署' }, 'query by title');
  assert.equal(titleQuery.total, 2);
  assert.deepEqual(itemKeys(titleQuery), ['search.alpha', 'search.gamma']);

  const keyQuery = await listDocuments(client, { query: 'search.beta' }, 'query by key');
  assert.equal(keyQuery.total, 1);
  assert.deepEqual(itemKeys(keyQuery), ['search.beta']);

  const bodyQuery = await listDocuments(client, { query: 'beta-only' }, 'query by body');
  assert.equal(bodyQuery.total, 1);
  assert.deepEqual(itemKeys(bodyQuery), ['search.beta']);

  const gammaQuery = await listDocuments(client, { query: 'gamma-only' }, 'query gamma body');
  assert.equal(gammaQuery.total, 1);
  assert.deepEqual(itemKeys(gammaQuery), ['search.gamma']);

  const emptyQuery = await listDocuments(client, { query: '' }, 'empty query');
  assert.equal(emptyQuery.total, 3);
  assert.deepEqual(itemKeys(emptyQuery), ['search.alpha', 'search.beta', 'search.gamma']);

  const omittedQuery = await listDocuments(client, {}, 'omitted query');
  assert.equal(omittedQuery.total, 3);
  assert.deepEqual(itemKeys(omittedQuery), ['search.alpha', 'search.beta', 'search.gamma']);

  const noMatch = await listDocuments(client, { query: '不存在的内容' }, 'no-match query');
  assert.equal(noMatch.total, 0);
  assert.deepEqual(noMatch.items, []);

  const updatedAlpha = await saveDocument(client, {
    key: 'search.alpha',
    title: '新版标题',
    body: '新正文 current-only',
    source: 'query-test-v2',
    expected_version: 1,
  });
  assert.equal(updatedAlpha.version, 2);
  assert.equal(updatedAlpha.id, alpha.id);

  const oldBodyQuery = await listDocuments(client, { query: 'foo.bar' }, 'history-only body must not match');
  assert.equal(oldBodyQuery.total, 0);
  assert.deepEqual(oldBodyQuery.items, []);

  const oldLiteralQuery = await listDocuments(client, { query: 'literal' }, 'history-only literal must not match');
  assert.equal(oldLiteralQuery.total, 0);
  assert.deepEqual(oldLiteralQuery.items, []);

  const oldTitleQuery = await listDocuments(client, { query: '部署' }, 'history-only title must not match');
  assert.equal(oldTitleQuery.total, 1);
  assert.deepEqual(itemKeys(oldTitleQuery), ['search.gamma']);

  const currentBodyQuery = await listDocuments(client, { query: 'current-only' }, 'current body must match');
  assert.equal(currentBodyQuery.total, 1);
  assert.deepEqual(itemKeys(currentBodyQuery), ['search.alpha']);
  assert.equal(currentBodyQuery.items[0].version, 2);

  const historical = await readDocument(client, { key: 'search.alpha', version: 1 }, 'old version still readable');
  assertDocShape(
    historical,
    {
      id: alpha.id,
      title: '部署手册',
      body: '第一行\nliteral foo.bar 标记 alpha-only',
      version: 1,
      status: 'superseded',
    },
    'historical alpha version'
  );
});

test('lists active docs sorted by key with pagination defaults, limits, and summaries', async (t) => {
  const ws = await createWorkspace(t);
  const { client } = await ws.open();

  const keys = Array.from({ length: 23 }, (_, index) => `doc-${String(index).padStart(2, '0')}`);
  const saved = new Map();

  for (const key of [...keys].reverse()) {
    let title = `标题 ${key}`;
    let body = `正文 ${key}`;
    if (key === 'doc-00') {
      title = '长正文';
      body = '甲'.repeat(140);
    } else if (key === 'doc-01') {
      title = '换行正文';
      body = '# 标题\n\n第一段 内容\n第二行';
    }
    const doc = await saveDocument(client, {
      key,
      title,
      body,
      source: 'pagination-test',
      expected_version: 0,
    });
    saved.set(key, doc);
  }

  const defaultList = await listDocuments(client, {}, 'default doc_list');
  assert.equal(defaultList.total, 23);
  assert.equal(defaultList.items.length, 20, 'default limit must be 20');
  assert.deepEqual(itemKeys(defaultList), keys.slice(0, 20), 'active docs must be sorted by key');
  for (const item of defaultList.items) {
    assertListItem(item, saved.get(item.key), `default list item ${item.key}`);
  }

  const item00 = defaultList.items.find((item) => item.key === 'doc-00');
  assert.equal(item00.summary, '甲'.repeat(120), 'summary must be the first 120 characters of a flat body');
  assert.equal(item00.summary.length, 120);

  const item01 = defaultList.items.find((item) => item.key === 'doc-01');
  assert.equal(/[\r\n]/.test(item01.summary), false, 'newlines must be flattened out of summary');
  assert.ok(item01.summary.includes('标题'), 'flattened summary must retain early body text');
  assert.ok(item01.summary.includes('第一段'), 'flattened summary must retain body text');
  assert.ok(item01.summary.includes('第二行'), 'flattened summary must retain all early body lines');

  const tail = await listDocuments(client, { offset: 20 }, 'doc_list offset 20');
  assert.equal(tail.total, 23);
  assert.equal(tail.items.length, 3);
  assert.deepEqual(itemKeys(tail), ['doc-20', 'doc-21', 'doc-22']);

  const window = await listDocuments(client, { offset: 5, limit: 7 }, 'doc_list offset 5 limit 7');
  assert.equal(window.total, 23);
  assert.equal(window.items.length, 7);
  assert.deepEqual(itemKeys(window), keys.slice(5, 12));

  const firstTwo = await listDocuments(client, { limit: 2 }, 'doc_list default offset');
  assert.equal(firstTwo.total, 23);
  assert.deepEqual(itemKeys(firstTwo), ['doc-00', 'doc-01']);

  const maxLimit = await listDocuments(client, { limit: 100 }, 'doc_list max limit');
  assert.equal(maxLimit.total, 23);
  assert.equal(maxLimit.items.length, 23);
  assert.deepEqual(itemKeys(maxLimit), keys);

  const queriedPage = await listDocuments(
    client,
    { query: 'doc-0', offset: 2, limit: 3 },
    'doc_list query with pagination'
  );
  assert.equal(queriedPage.total, 10);
  assert.equal(queriedPage.items.length, 3);
  assert.deepEqual(itemKeys(queriedPage), ['doc-02', 'doc-03', 'doc-04']);
});

test('writes no project files into the project cwd and uses only the external data directory', async (t) => {
  const ws = await createWorkspace(t);
  assert.deepEqual(await readdir(ws.cwd), [], 'temp project cwd must start empty');

  const session = await ws.open({ project: 'project-no-files' });
  await saveDocument(session.client, {
    key: 'no.files',
    title: '无项目文件',
    body: '正文只应写入外部库',
    source: 'no-files-test',
    expected_version: 0,
  });
  await saveDocument(session.client, {
    key: 'no.files',
    title: '无项目文件第二版',
    body: '第二版仍不写项目文件',
    source: 'no-files-test-v2',
    expected_version: 1,
  });
  assert.equal((await listDocuments(session.client, {}, 'list no-files doc')).total, 1);
  assert.deepEqual(await readdir(ws.cwd), [], 'server must not create files in the project cwd while running');

  await session.close();
  assert.deepEqual(await readdir(ws.cwd), [], 'server must not create files in the project cwd after closing');
});

test('two concurrent clients racing one CAS allow exactly one write', async (t) => {
  const ws = await createWorkspace(t);
  const project = 'project-cas';
  const key = 'cas.doc';
  const first = await ws.open({ project });
  const second = await ws.open({ project });

  const base = await saveDocument(first.client, {
    key,
    title: '初始标题',
    body: '初始正文',
    source: 'cas-base',
    expected_version: 0,
  });

  const [resultA, resultB] = await Promise.all([
    callTool(
      first.client,
      'doc_save',
      {
        key,
        title: '并发写入 A',
        body: '来自客户端 A 的正文',
        source: 'client-a',
        expected_version: 1,
      },
      'concurrent CAS client A'
    ),
    callTool(
      second.client,
      'doc_save',
      {
        key,
        title: '并发写入 B',
        body: '来自客户端 B 的正文',
        source: 'client-b',
        expected_version: 1,
      },
      'concurrent CAS client B'
    ),
  ]);

  const payloadA = parseJsonResult(resultA, 'concurrent CAS client A');
  const payloadB = parseJsonResult(resultB, 'concurrent CAS client B');
  const payloads = [payloadA, payloadB];
  const successes = payloads.filter((payload) => payload.ok === true);
  const conflicts = payloads.filter((payload) => payload.ok === false && payload.code === 'VERSION_CONFLICT');

  assert.equal(
    successes.length,
    1,
    `exactly one concurrent CAS must succeed; payloads=${preview(payloads)}`
  );
  assert.equal(
    conflicts.length,
    1,
    `exactly one concurrent CAS must report VERSION_CONFLICT; payloads=${preview(payloads)}`
  );
  const conflict = conflicts[0];
  if (Object.hasOwn(conflict, 'current_version')) {
    assert.equal(conflict.current_version, 2, 'losing CAS current_version must match the winner version');
  }

  const winner = successes[0].doc;
  assertDocShape(winner, { id: base.id, key, version: 2, status: 'active' }, 'CAS winner');
  const candidates = [
    { title: '并发写入 A', body: '来自客户端 A 的正文', source: 'client-a' },
    { title: '并发写入 B', body: '来自客户端 B 的正文', source: 'client-b' },
  ];
  assert.ok(
    candidates.some(
      (candidate) =>
        winner.title === candidate.title &&
        winner.body === candidate.body &&
        winner.source === candidate.source
    ),
    `CAS winner must contain one complete write, not a mix: ${preview(winner)}`
  );

  const finalDoc = await readDocument(first.client, { key }, 'read final CAS document');
  assert.deepEqual(finalDoc, winner, 'final document must equal the winning write');

  const historical = await readDocument(first.client, { key, version: 1 }, 'read CAS base version');
  assertDocShape(
    historical,
    { id: base.id, title: '初始标题', body: '初始正文', source: 'cas-base', version: 1, status: 'superseded' },
    'CAS base version'
  );

  const listed = await listDocuments(first.client, {}, 'list after concurrent CAS');
  assert.equal(listed.total, 1);
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].version, 2);
  assertListItem(listed.items[0], finalDoc, 'list item after concurrent CAS');
});

test('rejects invalid keys and malformed inputs without throwing business errors', async (t) => {
  const ws = await createWorkspace(t);
  const { client } = await ws.open();

  const invalidKeys = [
    '',
    'UpperCase',
    'has space',
    '.leading',
    '-leading',
    '_leading',
    'a/b',
    '../escape',
    '中文key',
    'a'.repeat(81),
  ];

  for (const key of invalidKeys) {
    const label = `invalid doc_save key ${JSON.stringify(key)}`;
    expectRejectedInputResult(
      await callTool(
        client,
        'doc_save',
        {
          key,
          title: '标题',
          body: '正文',
          source: '来源',
          expected_version: 0,
        },
        label
      ),
      label
    );
  }

  for (const key of ['UpperCase', '../escape', '中文key']) {
    const readLabel = `invalid doc_read key ${JSON.stringify(key)}`;
    expectRejectedInputResult(await callTool(client, 'doc_read', { key }, readLabel), readLabel);
    const archiveLabel = `invalid doc_archive key ${JSON.stringify(key)}`;
    expectRejectedInputResult(
      await callTool(client, 'doc_archive', { key, expected_version: 1 }, archiveLabel),
      archiveLabel
    );
  }

  const emptyList = await listDocuments(client, {}, 'list after invalid keys');
  assert.equal(emptyList.total, 0, 'invalid keys must not create documents');
  assert.deepEqual(emptyList.items, []);

  const maxKey = 'a'.repeat(80);
  const maxTitle = '题'.repeat(160);
  const maxBody = 'B'.repeat(100000);
  const maxSource = 's'.repeat(200);
  const maxDoc = await saveDocument(
    client,
    {
      key: maxKey,
      title: maxTitle,
      body: maxBody,
      source: maxSource,
      expected_version: 0,
    },
    'save maximum-size valid document'
  );
  assertDocShape(
    maxDoc,
    { key: maxKey, title: maxTitle, body: maxBody, source: maxSource, version: 1, status: 'active' },
    'maximum-size valid doc'
  );

  const baseSave = {
    key: 'validation.doc',
    title: '合法标题',
    body: '合法正文',
    source: '合法来源',
    expected_version: 0,
  };
  const invalidSaves = [
    ['missing required fields', {}],
    ['empty title', { ...baseSave, title: '' }],
    ['title longer than 160', { ...baseSave, title: '题'.repeat(161) }],
    ['empty body', { ...baseSave, body: '' }],
    ['body longer than 100000', { ...baseSave, body: 'b'.repeat(100001) }],
    ['empty source', { ...baseSave, source: '' }],
    ['source longer than 200', { ...baseSave, source: 's'.repeat(201) }],
    ['negative expected_version', { ...baseSave, expected_version: -1 }],
    ['fractional expected_version', { ...baseSave, expected_version: 1.5 }],
    ['string expected_version', { ...baseSave, expected_version: '0' }],
  ];
  for (const [name, args] of invalidSaves) {
    const label = `invalid doc_save (${name})`;
    expectRejectedInputResult(await callTool(client, 'doc_save', args, label), label);
  }

  for (const version of [0, -1, 1.5, '1']) {
    const label = `invalid doc_read version ${JSON.stringify(version)}`;
    expectRejectedInputResult(await callTool(client, 'doc_read', { key: maxKey, version }, label), label);
  }

  for (const expectedVersion of [0, -1, 1.5, '1']) {
    const label = `invalid doc_archive expected_version ${JSON.stringify(expectedVersion)}`;
    expectRejectedInputResult(
      await callTool(client, 'doc_archive', { key: maxKey, expected_version: expectedVersion }, label),
      label
    );
  }

  const invalidLists = [
    ['negative offset', { offset: -1 }],
    ['fractional offset', { offset: 1.5 }],
    ['zero limit', { limit: 0 }],
    ['limit above 100', { limit: 101 }],
    ['fractional limit', { limit: 2.5 }],
    ['string limit', { limit: '20' }],
    ['non-string query', { query: 123 }],
  ];
  for (const [name, args] of invalidLists) {
    const label = `invalid doc_list (${name})`;
    expectRejectedInputResult(await callTool(client, 'doc_list', args, label), label);
  }

  const surviving = await readDocument(client, { key: maxKey }, 'read valid boundary doc after invalid inputs');
  assertDocShape(
    surviving,
    { key: maxKey, title: maxTitle, body: maxBody, source: maxSource, version: 1, status: 'active' },
    'valid boundary doc after invalid inputs'
  );
  const finalList = await listDocuments(client, { limit: 100 }, 'list after invalid inputs');
  assert.equal(finalList.total, 1);
  assert.deepEqual(itemKeys(finalList), [maxKey]);
});

test('re-saving identical content from another process preserves original source and time before update and v1 read', async (t) => {
  const ws = await createWorkspace(t);
  const project = 'project-resave-source';
  const key = 'resave.doc';
  const first = await ws.open({ project });
  const v1 = await saveDocument(first.client, {
    key,
    title: '原始标题',
    body: '原始正文',
    source: 'source-original',
    expected_version: 0,
  });
  await first.close();

  const second = await ws.open({ project });
  const repeated = await saveDocument(
    second.client,
    {
      key,
      title: '原始标题',
      body: '原始正文',
      source: 'source-different',
      expected_version: 1,
    },
    're-save identical content with different source'
  );
  assert.deepEqual(repeated, v1, 'identical content re-save must return the original record unchanged');
  assert.equal(repeated.source, 'source-original', 're-save must not change source');
  assert.equal(repeated.updated_at, v1.updated_at, 're-save must not change updated_at');
  const afterRepeat = await readDocument(second.client, { key }, 'read after identical content re-save');
  assert.deepEqual(afterRepeat, v1, 'stored record must remain unchanged after identical content re-save');

  const v2 = await saveDocument(second.client, {
    key,
    title: '更新标题',
    body: '更新正文',
    source: 'source-updated',
    expected_version: 1,
  });
  assert.equal(v2.id, v1.id);
  assert.equal(v2.version, 2);
  assert.equal(v2.source, 'source-updated');

  const readV1 = await readDocument(second.client, { key, version: 1 }, 'read v1 after cross-process resave and update');
  assertDocShape(
    readV1,
    { id: v1.id, key, title: '原始标题', body: '原始正文', source: 'source-original', version: 1, status: 'superseded' },
    'v1 after cross-process resave and update'
  );
  assert.equal(readV1.updated_at, v1.updated_at, 'historical v1 updated_at must remain unchanged');
});

test('rejects NUL and unpaired surrogates in title, body, source, and query without changing content or version', async (t) => {
  const ws = await createWorkspace(t);
  const { client } = await ws.open();
  const key = 'invalid-text.doc';
  const v1 = await saveDocument(client, {
    key,
    title: '合法标题',
    body: '合法正文',
    source: '合法来源',
    expected_version: 0,
  });

  const invalidUpdates = [
    ['title with NUL', { title: '标题\u0000截断' }],
    ['title with lone high surrogate', { title: '标题\uD800' }],
    ['title with lone low surrogate', { title: '\uDC00标题' }],
    ['body with NUL', { body: '正文\u0000截断' }],
    ['body with lone high surrogate', { body: '正文\uD800' }],
    ['body with lone low surrogate', { body: '\uDC00正文' }],
    ['source with NUL', { source: '来源\u0000截断' }],
    ['source with lone high surrogate', { source: '来源\uD800' }],
    ['source with lone low surrogate', { source: '\uDC00来源' }],
  ];
  for (const [name, overrides] of invalidUpdates) {
    const label = `invalid doc_save update (${name})`;
    const failure = expectFailure(
      await callTool(
        client,
        'doc_save',
        {
          key,
          title: '合法标题',
          body: '合法正文',
          source: '合法来源',
          expected_version: 1,
          ...overrides,
        },
        label
      ),
      label,
      ['INVALID_INPUT']
    );
    assert.equal(failure.ok, false);
  }

  const invalidCreates = [
    ['title with NUL', { title: '标题\u0000截断' }],
    ['body with lone high surrogate', { body: '正文\uD800' }],
    ['source with lone low surrogate', { source: '\uDC00来源' }],
  ];
  for (const [name, overrides] of invalidCreates) {
    const label = `invalid doc_save create (${name})`;
    const failure = expectFailure(
      await callTool(
        client,
        'doc_save',
        {
          key: 'rejected.doc',
          title: '合法标题',
          body: '合法正文',
          source: '合法来源',
          expected_version: 0,
          ...overrides,
        },
        label
      ),
      label,
      ['INVALID_INPUT']
    );
    assert.equal(failure.ok, false);
  }

  const invalidQueries = [
    ['NUL', '合法\u0000内容'],
    ['lone high surrogate', '合法\uD800内容'],
    ['lone low surrogate', '合法\uDC00内容'],
  ];
  for (const [name, query] of invalidQueries) {
    const label = `invalid doc_list query (${name})`;
    const failure = expectFailure(
      await callTool(client, 'doc_list', { query }, label),
      label,
      ['INVALID_INPUT']
    );
    assert.equal(failure.ok, false);
  }

  const current = await readDocument(client, { key }, 'read after invalid text attempts');
  assert.deepEqual(current, v1, 'invalid writes must not change content, version, source, or updated_at');
  expectFailure(
    await callTool(client, 'doc_read', { key, version: 2 }, 'no version 2 after invalid text attempts'),
    'no version 2 after invalid text attempts',
    ['NOT_FOUND']
  );
  const listed = await listDocuments(client, {}, 'list after invalid text attempts');
  assert.equal(listed.total, 1);
  assert.deepEqual(itemKeys(listed), [key]);
  assertListItem(listed.items[0], v1, 'list item after invalid text attempts');
});
