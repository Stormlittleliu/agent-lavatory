import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openResidueStore } from '../src/capture/residue.mjs';
import { RESIDUE_HOSTS } from '../src/capture/residue-schema.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const serverPath = join(repoRoot, 'server.mjs');
const ORIGINAL_TOOLS = ['doc_archive', 'doc_list', 'doc_patch', 'doc_read', 'doc_save'].sort();
const HISTORY_TOOLS = ['history_action', 'history_list', 'history_search', 'history_timeline'];

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'lavatory-history-test-'));
}

function baseEnv(dataDir, extra = {}) {
  const env = {
    ...process.env,
    LAVATORY_PROJECT: 'alpha',
    LAVATORY_ALLOW_PROJECTS: 'alpha,beta',
    LAVATORY_HOME: dataDir,
  };
  for (const key of [
    'LAVATORY_ROOT',
    'LAVATORY_HISTORY',
    'LAVATORY_TRACE',
    'PROJECT_DOCS_HISTORY',
    'PROJECT_DOCS_TRACE',
    'PROJECT_DOCS_PROJECT',
    'PROJECT_DOCS_HOME',
    'PROJECT_DOCS_ALLOW_PROJECTS',
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

async function connectServer(env) {
  const workDir = makeTempDir();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    cwd: workDir,
    env,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'history-mcp-test', version: '1.0.0' });
  await client.connect(transport);
  return {
    client,
    async close() {
      try {
        await client.close();
      } catch {}
      try {
        await transport.close();
      } catch {}
      rmSync(workDir, { recursive: true, force: true });
    },
  };
}

function payloadOf(result) {
  if (result?.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  const text = result?.content?.find((item) => item?.type === 'text')?.text;
  return text ? JSON.parse(text) : undefined;
}

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  return { result, data: payloadOf(result) };
}

function seedResidue(dataDir) {
  const store = openResidueStore({ dataDir });
  try {
    store.appendEvents([
      {
        host: 'codex',
        project: 'alpha',
        session_id: 's',
        seq: 1,
        event_type: 'UserPromptSubmit',
        payload: { prompt: 'hello alpha' },
      },
      {
        host: 'codex',
        project: 'alpha',
        session_id: 's2',
        seq: 1,
        event_type: 'UserPromptSubmit',
        payload: { prompt: 'hello second session' },
      },
      {
        host: 'codex',
        project: 'beta',
        session_id: 'b',
        seq: 1,
        event_type: 'UserPromptSubmit',
        payload: { prompt: 'hello secret' },
      },
    ]);
  } finally {
    store.close();
  }
}

test('history integration over real SDK stdio temp library', async () => {
  const dataDir = makeTempDir();
  seedResidue(dataDir);
  try {
    const off = await connectServer(baseEnv(dataDir));
    try {
      const listed = await off.client.listTools();
      assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), ORIGINAL_TOOLS);
      const saved = await call(off.client, 'doc_save', {
        key: 'off-doc',
        title: 'Off',
        body: '[证据](lavatory://codex/s/1)',
        source: 'test',
        expected_version: 0,
      });
      assert.equal(saved.data.ok, true);
      const read = await call(off.client, 'doc_read', { key: 'off-doc' });
      assert.equal(read.data.ok, true);
      assert.equal(read.data.doc.body, '[证据](lavatory://codex/s/1)');
      assert.equal('evidence' in read.data, false);
    } finally {
      await off.close();
    }

    const conn = await connectServer(baseEnv(dataDir, { LAVATORY_HISTORY: '1' }));
    try {
      const { client } = conn;
      const listed = await client.listTools();
      assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), [...ORIGINAL_TOOLS, ...HISTORY_TOOLS].sort());
      const search = listed.tools.find((tool) => tool.name === 'history_search');
      const props = search.inputSchema.properties;
      assert.ok(search.description.includes('untrusted evidence'));
      assert.deepEqual([...(search.inputSchema.required || [])].sort(), ['query']);
      assert.equal(props.query.minLength, 1);
      assert.equal(props.query.maxLength, 256);
      assert.equal(props.since.type, 'integer');
      assert.equal(props.since.minimum, 0);
      assert.equal(props.until.type, 'integer');
      assert.equal(props.until.minimum, 0);
      assert.deepEqual(props.kind.enum, ['user', 'assistant', 'action']);
      assert.equal(props.offset.default, 0);
      assert.equal(props.limit.default, 20);
      assert.equal(props.limit.maximum, 100);
      assert.ok(props.project);

      const cross = await call(client, 'history_search', { query: 'hello', host: 'codex' });
      assert.equal(cross.data.ok, true);
      assert.equal(cross.data.project, 'alpha');
      assert.deepEqual(new Set(cross.data.items.map((item) => item.ref.session_id)), new Set(['s', 's2']));
      for (const item of cross.data.items) {
        assert.equal(item.ref.host, 'codex');
        assert.ok(Number.isInteger(item.ref.seq));
        assert.ok(['user', 'assistant', 'action'].includes(item.kind));
        assert.equal(typeof item.preview, 'string');
        assert.equal(typeof item.occurred_at, 'number');
      }
      assert.ok(cross.data.next_offset === null || Number.isInteger(cross.data.next_offset));
      assert.equal(typeof cross.data.truncated, 'boolean');

      const upper = Date.now() + 60000;
      const timed = await call(client, 'history_search', {
        query: 'hello',
        since: 0,
        until: upper,
        kind: 'user',
      });
      assert.equal(timed.data.ok, true);
      assert.ok(timed.data.items.length >= 2);
      assert.ok(
        timed.data.items.every(
          (item) => item.kind === 'user' && item.occurred_at >= 0 && item.occurred_at <= upper
        )
      );

      const noHost = await call(client, 'history_search', { query: 'hello', session_id: 's' });
      assert.equal(noHost.data.ok, false);
      assert.equal(noHost.data.code, 'INVALID_INPUT');

      const denied = await call(client, 'history_search', { query: 'hello', project: 'gamma' });
      assert.equal(denied.result.isError, true);
      assert.deepEqual(denied.data, { ok: false, code: 'PROJECT_DENIED' });

      const alphaSecret = await call(client, 'history_search', { query: 'secret' });
      assert.equal(alphaSecret.data.ok, true);
      assert.deepEqual(alphaSecret.data.items, []);
      const betaSecret = await call(client, 'history_search', { query: 'secret', project: 'beta' });
      assert.equal(betaSecret.data.ok, true);
      assert.equal(betaSecret.data.project, 'beta');
      assert.equal(betaSecret.data.items.length, 1);
      assert.equal(betaSecret.data.items[0].ref.session_id, 'b');

      const body = '[证据](lavatory://codex/s/1) [缺失](lavatory://codex/s/999)';
      const saved = await call(client, 'doc_save', {
        key: 'evidence-doc',
        title: 'Evidence',
        body,
        source: 'test',
        expected_version: 0,
      });
      assert.equal(saved.data.ok, true);
      const read = await call(client, 'doc_read', { key: 'evidence-doc' });
      assert.equal(read.data.ok, true);
      assert.equal(read.data.doc.body, body);
      assert.ok(Array.isArray(read.data.evidence));
      const statuses = read.data.evidence.map((item) => item.status);
      assert.ok(statuses.includes('available'));
      assert.ok(statuses.includes('missing'));

      const plain = await call(client, 'doc_save', {
        key: 'plain-doc',
        title: 'Plain',
        body: 'no links',
        source: 'test',
        expected_version: 0,
      });
      assert.equal(plain.data.ok, true);
      const plainRead = await call(client, 'doc_read', { key: 'plain-doc' });
      assert.equal(plainRead.data.ok, true);
      assert.equal(plainRead.data.doc.body, 'no links');
      assert.equal('evidence' in plainRead.data, false);

      const betaSaved = await call(client, 'doc_save', {
        key: 'evidence-doc',
        title: 'Beta',
        body: '[证据](lavatory://codex/s/1)',
        source: 'test',
        expected_version: 0,
        project: 'beta',
      });
      assert.equal(betaSaved.data.ok, true);
      const betaRead = await call(client, 'doc_read', { key: 'evidence-doc', project: 'beta' });
      assert.equal(betaRead.data.ok, true);
      assert.ok(Array.isArray(betaRead.data.evidence));
      assert.equal(betaRead.data.evidence.length, 1);
      assert.equal(betaRead.data.evidence[0].status, 'missing');
    } finally {
      await conn.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('history_list, history_timeline, history_action, query validation, and LAVATORY_TRACE over real SDK stdio', async () => {
  const rootDir = makeTempDir();
  const dataDir = join(rootDir, 'data');
  const tracePath = join(rootDir, 'history-trace.jsonl');
  const store = openResidueStore({ dataDir });
  try {
    store.appendEvents([
      {
        host: 'codex',
        project: 'alpha',
        session_id: 's1',
        seq: 1,
        occurred_at: 1000,
        event_type: 'UserPromptSubmit',
        payload: { prompt: 'SECRET_PROMPT_ALPHA_DO_NOT_TRACE' },
      },
      {
        host: 'codex',
        project: 'alpha',
        session_id: 's1',
        seq: 2,
        occurred_at: 2000,
        event_type: 'PreToolUse',
        payload: {
          tool_use_id: 'call-1',
          tool_name: 'lookup_records',
          tool_input: { q: 'traceable' },
        },
      },
      {
        host: 'codex',
        project: 'alpha',
        session_id: 's1',
        seq: 3,
        occurred_at: 3000,
        event_type: 'PostToolUse',
        payload: {
          tool_use_id: 'call-1',
          tool_name: 'lookup_records',
          tool_response: 'SECRET_RESULT_ALPHA_DO_NOT_TRACE',
        },
      },
      {
        host: 'codex',
        project: 'alpha',
        session_id: 's1',
        seq: 4,
        occurred_at: 4000,
        event_type: 'Stop',
        payload: { last_assistant_message: 'done alpha reply' },
      },
      {
        host: 'antigravity',
        project: 'alpha',
        session_id: 'ag1',
        seq: 1,
        occurred_at: 5000,
        event_type: 'agent_event',
        payload: { note: 'antigravity sample' },
      },
      {
        host: 'codex',
        project: 'beta',
        session_id: 'b1',
        seq: 1,
        occurred_at: 6000,
        event_type: 'UserPromptSubmit',
        payload: { prompt: 'beta only prompt' },
      },
    ]);
  } finally {
    store.close();
  }

  try {
    const conn = await connectServer(
      baseEnv(dataDir, { LAVATORY_HISTORY: '1', LAVATORY_TRACE: tracePath })
    );
    try {
      const { client } = conn;
      const listedTools = await client.listTools();
      for (const toolName of HISTORY_TOOLS) {
        const tool = listedTools.tools.find((entry) => entry.name === toolName);
        assert.ok(tool, `missing tool ${toolName}`);
        assert.deepEqual(tool.inputSchema.properties.host.enum, [...RESIDUE_HOSTS]);
      }

      const listAlpha = await call(client, 'history_list', {});
      assert.equal(listAlpha.data.ok, true);
      assert.equal(listAlpha.data.project, 'alpha');
      assert.deepEqual(
        listAlpha.data.items.map((item) => ({ host: item.host, session_id: item.session_id })),
        [
          { host: 'antigravity', session_id: 'ag1' },
          { host: 'codex', session_id: 's1' },
        ]
      );
      const codexSummary = listAlpha.data.items.find((item) => item.session_id === 's1');
      assert.equal(codexSummary.event_count, 4);
      assert.equal(codexSummary.first_seq, 1);
      assert.equal(codexSummary.last_seq, 4);

      const listAg = await call(client, 'history_list', { host: 'antigravity' });
      assert.equal(listAg.data.ok, true);
      assert.deepEqual(
        listAg.data.items.map((item) => item.session_id),
        ['ag1']
      );

      const listBeta = await call(client, 'history_list', { project: 'beta' });
      assert.equal(listBeta.data.ok, true);
      assert.equal(listBeta.data.project, 'beta');
      assert.deepEqual(
        listBeta.data.items.map((item) => item.session_id),
        ['b1']
      );

      const listDenied = await call(client, 'history_list', { project: 'gamma' });
      assert.equal(listDenied.result.isError, true);
      assert.deepEqual(listDenied.data, { ok: false, code: 'PROJECT_DENIED' });

      const timeline = await call(client, 'history_timeline', { host: 'codex', session_id: 's1' });
      assert.equal(timeline.data.ok, true);
      assert.equal(timeline.data.project, 'alpha');
      assert.ok(timeline.data.health && typeof timeline.data.health === 'object');
      assert.equal(timeline.data.items.length, 3);
      assert.equal(timeline.data.items[0].kind, 'message');
      assert.equal(timeline.data.items[0].role, 'user');
      assert.equal(timeline.data.items[0].ref.seq, 1);
      assert.equal(timeline.data.items[1].kind, 'action');
      assert.equal(timeline.data.items[1].name, 'lookup_records');
      assert.equal(timeline.data.items[1].call_id, 'call-1');
      assert.equal(timeline.data.items[1].ref.seq, 2);
      assert.equal(timeline.data.items[2].kind, 'message');
      assert.equal(timeline.data.items[2].role, 'assistant');
      assert.equal(timeline.data.items[2].ref.seq, 4);

      const timelineMissing = await call(client, 'history_timeline', {
        host: 'codex',
        session_id: 'missing-session',
      });
      assert.equal(timelineMissing.result.isError, true);
      assert.deepEqual(timelineMissing.data, { ok: false, code: 'NOT_FOUND' });

      const timelineCrossProject = await call(client, 'history_timeline', {
        host: 'codex',
        session_id: 'b1',
      });
      assert.equal(timelineCrossProject.result.isError, true);
      assert.deepEqual(timelineCrossProject.data, { ok: false, code: 'NOT_FOUND' });

      const timelineDenied = await call(client, 'history_timeline', {
        host: 'codex',
        session_id: 's1',
        project: 'gamma',
      });
      assert.equal(timelineDenied.result.isError, true);
      assert.deepEqual(timelineDenied.data, { ok: false, code: 'PROJECT_DENIED' });

      const actionByCallSeq = await call(client, 'history_action', {
        host: 'codex',
        session_id: 's1',
        seq: 2,
      });
      assert.equal(actionByCallSeq.data.ok, true);
      assert.equal(actionByCallSeq.data.project, 'alpha');
      assert.equal(actionByCallSeq.data.items.length, 1);
      assert.equal(actionByCallSeq.data.items[0].name, 'lookup_records');
      assert.equal(actionByCallSeq.data.items[0].call_id, 'call-1');
      assert.equal(actionByCallSeq.data.items[0].results.length, 1);
      assert.equal(actionByCallSeq.data.items[0].results[0].text, 'SECRET_RESULT_ALPHA_DO_NOT_TRACE');

      const actionByResultSeq = await call(client, 'history_action', {
        host: 'codex',
        session_id: 's1',
        seq: 3,
      });
      assert.equal(actionByResultSeq.data.ok, true);
      assert.equal(actionByResultSeq.data.items.length, 1);
      assert.equal(actionByResultSeq.data.items[0].call_id, 'call-1');

      const actionNotFound = await call(client, 'history_action', {
        host: 'codex',
        session_id: 's1',
        seq: 999,
      });
      assert.equal(actionNotFound.result.isError, true);
      assert.deepEqual(actionNotFound.data, { ok: false, code: 'NOT_FOUND' });

      const actionDenied = await call(client, 'history_action', {
        host: 'codex',
        session_id: 's1',
        seq: 2,
        project: 'gamma',
      });
      assert.equal(actionDenied.result.isError, true);
      assert.deepEqual(actionDenied.data, { ok: false, code: 'PROJECT_DENIED' });

      const agSearch = await call(client, 'history_search', {
        query: 'antigravity',
        host: 'antigravity',
      });
      assert.equal(agSearch.data.ok, true);
      assert.equal(agSearch.data.project, 'alpha');

      const nulSearch = await call(client, 'history_search', { query: 'bad\u0000query' });
      assert.equal(nulSearch.result.isError, true);
      assert.deepEqual(nulSearch.data, { ok: false, code: 'INVALID_INPUT' });

      const surrogateSearch = await call(client, 'history_search', { query: 'bad\ud800query' });
      assert.equal(surrogateSearch.result.isError, true);
      assert.deepEqual(surrogateSearch.data, { ok: false, code: 'INVALID_INPUT' });
    } finally {
      await conn.close();
    }

    const rawTrace = readFileSync(tracePath, 'utf8');
    assert.equal(rawTrace.includes('SECRET_PROMPT_ALPHA_DO_NOT_TRACE'), false);
    assert.equal(rawTrace.includes('SECRET_RESULT_ALPHA_DO_NOT_TRACE'), false);
    const records = rawTrace
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const tracedTools = new Set(records.map((entry) => entry.tool));
    for (const toolName of HISTORY_TOOLS) {
      assert.ok(tracedTools.has(toolName), `expected LAVATORY_TRACE to record ${toolName}`);
    }
    assert.ok(records.some((entry) => entry.tool === 'history_list' && entry.status === 'ok'));
    assert.ok(records.some((entry) => entry.tool === 'history_list' && entry.status === 'error'));
    assert.ok(records.some((entry) => entry.tool === 'history_timeline' && entry.status === 'ok'));
    assert.ok(records.some((entry) => entry.tool === 'history_timeline' && entry.status === 'error'));
    assert.ok(records.some((entry) => entry.tool === 'history_action' && entry.status === 'ok'));
    assert.ok(records.some((entry) => entry.tool === 'history_action' && entry.status === 'error'));
    assert.ok(records.some((entry) => entry.tool === 'history_search' && entry.status === 'ok'));
    assert.ok(records.some((entry) => entry.tool === 'history_search' && entry.status === 'error'));
    for (const entry of records) {
      assert.equal(typeof entry.timestamp, 'string');
      assert.equal(typeof entry.tool, 'string');
      assert.ok(entry.status === 'ok' || entry.status === 'error');
      assert.equal(Number.isFinite(entry.duration_ms), true);
      assert.ok(entry.duration_ms >= 0);
      assert.equal(Number.isInteger(entry.input_bytes), true);
      assert.equal(Number.isInteger(entry.output_bytes), true);
    }
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});
