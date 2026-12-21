import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initLocalProject } from '../src/core/local-project.mjs';
import { openStore } from '../src/core/store.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';
import { computeFileAnchor } from '../src/core/freshness.mjs';

const LAUNCHER_PATH = fileURLToPath(new URL('../launcher.mjs', import.meta.url));

function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^(LAVATORY_|PROJECT_DOCS_)/.test(k)) {
      env[k] = v;
    }
  }
  return { ...env, ...extra };
}

function expectOk(result) {
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.ok, true, JSON.stringify(payload));
  assert.notEqual(result.isError, true);
  return payload;
}

async function openClient({ cwd, env }) {
  const client = new Client({ name: 'lavatory-recovery-test', version: '0.8.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [LAUNCHER_PATH],
    cwd,
    env: cleanEnv(env),
    stderr: 'pipe',
  });
  await client.connect(transport, { timeout: 20_000 });
  return {
    client,
    async close() {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
    },
  };
}

test('9-tool LAVATORY_HISTORY=1 end-to-end recovery and simulated post-compaction catchup flow', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'lavatory-recovery-'));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const repoDir = join(base, 'repo');
  const userHome = join(base, 'user-home');
  await mkdir(join(repoDir, 'src'), { recursive: true });
  await mkdir(userHome, { recursive: true });

  const targetFile = join(repoDir, 'src', 'worker.mjs');
  await writeFile(targetFile, 'export const mode = "v1";\n', 'utf8');
  const local = initLocalProject(repoDir);

  const rs = openResidueStore({ dataDir: local.dataDir });
  rs.appendEvents([
    {
      host: 'claude',
      project: local.project,
      session_id: 'claude-prev',
      seq: 1,
      event_type: 'UserPromptSubmit',
      payload: { prompt: 'Verify worker lock behavior' },
    },
    {
      host: 'claude',
      project: local.project,
      session_id: 'claude-prev',
      seq: 2,
      event_type: 'PreToolUse',
      payload: { tool_use_id: 'call-lock', tool_name: 'Bash', tool_input: { command: 'npm test' } },
    },
    {
      host: 'claude',
      project: local.project,
      session_id: 'claude-prev',
      seq: 3,
      event_type: 'PostToolUse',
      payload: { tool_use_id: 'call-lock', tool_name: 'Bash', tool_response: 'pass 12 fail 0' },
    },
    {
      host: 'codex',
      project: local.project,
      session_id: 'codex-prev',
      seq: 1,
      event_type: 'PreToolUse',
      payload: { tool_use_id: 'cx-1', tool_name: 'shell', tool_input: { command: 'node check.mjs' } },
    },
    {
      host: 'dsh',
      project: local.project,
      session_id: 'dsh-prev',
      seq: 1,
      event_type: 'tool/call',
      payload: { callId: 'dsh-1', name: 'read', arguments: '{}' },
    },
    {
      host: 'antigravity',
      project: local.project,
      session_id: 'ag-prev',
      seq: 1,
      event_type: 'PreInvocation',
      payload: { invocationNum: 0, lastUserInput: 'Investigate lock' },
    },
  ]);
  rs.close();

  const ds = openStore({ project: local.project, dataDir: local.dataDir });
  const staleAnchor = computeFileAnchor(local.root, 'src/worker.mjs');
  assert.equal(ds.doc_save({
    key: 'worker-handoff',
    title: 'Worker Handoff',
    body: [
      '# Worker Handoff',
      '',
      'Active lock decision and verification notes.',
      '## Evidence',
      'See [Claude test run](lavatory://claude/claude-prev/3).',
      '## Next Steps',
      'Re-verify worker.mjs after edits.',
    ].join('\n'),
    source: 'prev-session',
    expected_version: 0,
    kind: 'handoff',
    scopes: ['worker'],
    polarity: 'negative',
    anchors: [staleAnchor],
    recheck: 'Inspect src/worker.mjs and re-run npm test.',
  }).ok, true);
  assert.equal(ds.doc_save({
    key: 'legacy-plan',
    title: 'Legacy Plan',
    body: 'Archived plan',
    source: 'prev-session',
    expected_version: 0,
    kind: 'plan',
  }).ok, true);
  assert.equal(ds.doc_archive({ key: 'legacy-plan', expected_version: 1 }).ok, true);
  ds.close();

  // Mutate anchored file to simulate drift before catchup / cold start.
  await writeFile(targetFile, 'export const mode = "v2-drifted";\n', 'utf8');

  const session = await openClient({
    cwd: repoDir,
    env: { LAVATORY_ROOT: repoDir, LAVATORY_HOME: userHome, LAVATORY_HISTORY: '1' },
  });
  const { client } = session;
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      ['doc_archive', 'doc_list', 'doc_patch', 'doc_read', 'doc_save', 'history_action', 'history_list', 'history_search', 'history_timeline'],
    );

    // Simulated post-compaction catchup prompt is available
    const promptRes = await client.getPrompt({ name: 'lavatory_catchup', arguments: {} });
    assert.equal(Array.isArray(promptRes.messages) && promptRes.messages.length > 0, true);

    // Step 1: doc_list with case-insensitive query + headings + archived visibility
    const listed = expectOk(await client.callTool({ name: 'doc_list', arguments: { query: 'evidence' } }));
    assert.equal(listed.total, 1);
    assert.equal(listed.archived_count, 1);
    assert.deepEqual(listed.archived_keys, ['legacy-plan']);
    assert.equal(listed.items[0].freshness_status, 'stale');
    assert.deepEqual(listed.items[0].headings, ['Evidence', 'Next Steps']);

    // Step 2: doc_read inspects stale freshness + resolved lavatory:// evidence
    const readDoc = expectOk(await client.callTool({ name: 'doc_read', arguments: { key: 'worker-handoff' } }));
    assert.equal(readDoc.freshness.status, 'stale');
    assert.deepEqual(readDoc.evidence, [{ host: 'claude', session_id: 'claude-prev', seq: 3, status: 'available' }]);

    // Step 3: trace history_* provenance (list -> timeline -> action -> search)
    const histList = expectOk(await client.callTool({ name: 'history_list', arguments: {} }));
    assert.equal(histList.items.length, 4);

    const claudeTimeline = expectOk(
      await client.callTool({ name: 'history_timeline', arguments: { host: 'claude', session_id: 'claude-prev' } }),
    );
    assert.equal(claudeTimeline.items.filter((item) => item.kind === 'action').length, 1);

    const claudeAction = expectOk(
      await client.callTool({ name: 'history_action', arguments: { host: 'claude', session_id: 'claude-prev', seq: 3 } }),
    );
    assert.equal(claudeAction.items[0].results[0].text, 'pass 12 fail 0');

    const searched = expectOk(
      await client.callTool({ name: 'history_search', arguments: { query: 'worker lock' } }),
    );
    assert.equal(searched.items.length >= 1, true);
  } finally {
    await session.close();
  }
});
