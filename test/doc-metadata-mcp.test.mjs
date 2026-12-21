import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { initLocalProject } from '../src/core/local-project.mjs';

const SERVER_PATH = fileURLToPath(new URL('../server.mjs', import.meta.url));
const LAUNCHER_PATH = fileURLToPath(new URL('../launcher.mjs', import.meta.url));

function parseResult(result) {
  assert.ok(result && typeof result === 'object');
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

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function cleanBaseEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^(LAVATORY_|PROJECT_DOCS_)/.test(k)) {
      env[k] = v;
    }
  }
  return { ...env, ...extra };
}

function runGit(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initGitRepo(dir) {
  runGit(dir, ['init']);
  runGit(dir, ['config', 'user.email', 'test@example.com']);
  runGit(dir, ['config', 'user.name', 'Test User']);
}

async function createHarness(t) {
  const base = await mkdtemp(join(tmpdir(), 'lavatory-meta-mcp-'));
  const sessions = [];

  t.after(async () => {
    for (const session of sessions.reverse()) {
      await session.close().catch(() => {});
    }
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function open({ entry = SERVER_PATH, cwd = base, env = {}, roots = null } = {}) {
    const clientOptions = roots ? { capabilities: { roots: { listChanged: true } } } : {};
    const client = new Client({ name: 'lavatory-meta-mcp-test', version: '0.8.0' }, clientOptions);
    if (roots) {
      client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: roots() }));
    }
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      cwd,
      env: cleanBaseEnv(env),
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    await client.connect(transport, { timeout: 20_000 });
    const session = {
      client,
      stderr: () => stderr,
      close: () => client.close().catch(() => {}),
    };
    sessions.push(session);
    return session;
  }

  return { base, open };
}

test('doc_save exposes C1 metadata schema and updated C3 tool descriptions', async (t) => {
  const ws = await createHarness(t);
  const dataDir = join(ws.base, 'data');
  await mkdir(dataDir, { recursive: true });
  const { client } = await ws.open({
    env: { LAVATORY_PROJECT: 'meta-schema', LAVATORY_HOME: dataDir },
  });

  const { tools } = await client.listTools({}, { timeout: 20_000 });
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  const docSave = byName.get('doc_save');
  assert.ok(docSave);
  for (const prop of ['anchors', 'polarity', 'recheck']) {
    assert.ok(Object.hasOwn(docSave.inputSchema.properties, prop), `missing ${prop}`);
    assert.equal(docSave.inputSchema.required.includes(prop), false, `${prop} must be optional`);
  }
  assert.match(docSave.description, /NEGATIVE_UNANCHORED/);
  assert.match(docSave.description, /observation/);

  const docRead = byName.get('doc_read');
  assert.ok(docRead);
  assert.match(docRead.description, /freshness/);
  assert.match(docRead.description, /recheck/);

  const docList = byName.get('doc_list');
  assert.ok(docList);
  assert.match(docList.description, /freshness_status/);
  assert.match(docList.description, /polarity/);
});

test('local-bound server computes missing file sha256, tracks freshness across edits/deletes, and omits raw anchors in doc_list', async (t) => {
  const ws = await createHarness(t);
  const projectDir = join(ws.base, 'local-proj');
  const outsideDir = join(ws.base, 'outside');
  await mkdir(join(projectDir, 'src'), { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  initLocalProject(projectDir);

  const initialContent = 'export const value = 1;\n';
  await writeFile(join(projectDir, 'src', 'a.mjs'), initialContent, 'utf8');

  const { client } = await ws.open({
    cwd: outsideDir,
    env: { LAVATORY_ROOT: projectDir },
  });

  const saved = expectOk(
    await client.callTool({
      name: 'doc_save',
      arguments: {
        key: 'neg.rule',
        title: 'Avoid sync write here',
        body: 'Do not write directly without locking.',
        source: 'test-w3',
        expected_version: 0,
        kind: 'decision',
        polarity: 'negative',
        recheck: 'Inspect src/a.mjs for lock usage.',
        anchors: [{ type: 'file', path: 'src/a.mjs' }],
      },
    }),
  );
  assert.equal(saved.doc.polarity, 'negative');
  assert.equal(saved.doc.recheck, 'Inspect src/a.mjs for lock usage.');
  assert.deepEqual(saved.doc.anchors, [
    { type: 'file', path: 'src/a.mjs', sha256: sha256Hex(initialContent) },
  ]);

  expectOk(
    await client.callTool({
      name: 'doc_save',
      arguments: {
        key: 'plain.note',
        title: 'Plain note',
        body: 'No anchors attached.',
        source: 'test-w3',
        expected_version: 0,
      },
    }),
  );

  const readFresh = expectOk(
    await client.callTool({ name: 'doc_read', arguments: { key: 'neg.rule' } }),
  );
  assert.deepEqual(readFresh.freshness, {
    status: 'fresh',
    checks: [{ type: 'file', ref: 'src/a.mjs', status: 'fresh' }],
  });

  const readNone = expectOk(
    await client.callTool({ name: 'doc_read', arguments: { key: 'plain.note' } }),
  );
  assert.deepEqual(readNone.freshness, { status: 'none', checks: [] });

  const listFresh = expectOk(await client.callTool({ name: 'doc_list', arguments: {} }));
  assert.equal(listFresh.total, 2);
  const byKey = new Map(listFresh.items.map((item) => [item.key, item]));
  assert.equal(Object.hasOwn(byKey.get('neg.rule'), 'anchors'), false);
  assert.equal(byKey.get('neg.rule').polarity, 'negative');
  assert.equal(byKey.get('neg.rule').freshness_status, 'fresh');
  assert.equal(Object.hasOwn(byKey.get('plain.note'), 'anchors'), false);
  assert.equal(byKey.get('plain.note').polarity, null);
  assert.equal(byKey.get('plain.note').freshness_status, 'none');

  await writeFile(join(projectDir, 'src', 'a.mjs'), 'export const value = 2;\n', 'utf8');
  const readChanged = expectOk(
    await client.callTool({ name: 'doc_read', arguments: { key: 'neg.rule' } }),
  );
  assert.deepEqual(readChanged.freshness, {
    status: 'stale',
    checks: [{ type: 'file', ref: 'src/a.mjs', status: 'stale', detail: 'changed' }],
  });
  const listChanged = expectOk(
    await client.callTool({ name: 'doc_list', arguments: { query: 'Avoid sync' } }),
  );
  assert.equal(listChanged.items[0].freshness_status, 'stale');

  await rm(join(projectDir, 'src', 'a.mjs'));
  const readMissing = expectOk(
    await client.callTool({ name: 'doc_read', arguments: { key: 'neg.rule' } }),
  );
  assert.deepEqual(readMissing.freshness, {
    status: 'stale',
    checks: [{ type: 'file', ref: 'src/a.mjs', status: 'stale', detail: 'missing' }],
  });
});

test('explicit project mode without workspace root rejects unhashed file anchors and evaluates freshness as unknown', async (t) => {
  const ws = await createHarness(t);
  const dataDir = join(ws.base, 'data');
  await mkdir(dataDir, { recursive: true });

  const { client } = await ws.open({
    env: { LAVATORY_PROJECT: 'abstract-proj', LAVATORY_HOME: dataDir },
  });

  const missingRootErr = expectError(
    await client.callTool({
      name: 'doc_save',
      arguments: {
        key: 'no-root',
        title: 'Needs root',
        body: 'Cannot hash without root.',
        source: 'test-w3',
        expected_version: 0,
        anchors: [{ type: 'file', path: 'src/a.mjs' }],
      },
    }),
    'INVALID_INPUT',
  );
  assert.ok(typeof missingRootErr.message === 'string' && missingRootErr.message.length > 0);

  const explicitHash = 'a'.repeat(64);
  expectOk(
    await client.callTool({
      name: 'doc_save',
      arguments: {
        key: 'with-hash',
        title: 'Explicit hash',
        body: 'Saved with explicit sha256.',
        source: 'test-w3',
        expected_version: 0,
        polarity: 'positive',
        anchors: [{ type: 'file', path: 'src/a.mjs', sha256: explicitHash }],
      },
    }),
  );

  const readRes = expectOk(
    await client.callTool({ name: 'doc_read', arguments: { key: 'with-hash' } }),
  );
  assert.equal(readRes.freshness.status, 'unknown');
  assert.deepEqual(readRes.freshness.checks, [
    { type: 'file', ref: 'src/a.mjs', status: 'unknown', detail: 'no_root' },
  ]);

  const listRes = expectOk(await client.callTool({ name: 'doc_list', arguments: {} }));
  assert.equal(listRes.items[0].polarity, 'positive');
  assert.equal(listRes.items[0].freshness_status, 'unknown');
  assert.equal(Object.hasOwn(listRes.items[0], 'anchors'), false);
});

test('enforces ANCHOR_PATH_INVALID and NEGATIVE_UNANCHORED with preserved messages', async (t) => {
  const ws = await createHarness(t);
  const projectDir = join(ws.base, 'proj');
  const outsideDir = join(ws.base, 'outside');
  const outsideFile = join(outsideDir, 'secret.txt');
  await mkdir(projectDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await writeFile(outsideFile, 'secret\n', 'utf8');
  await writeFile(join(projectDir, 'real.txt'), 'ok\n', 'utf8');
  await symlink(
    outsideDir,
    join(projectDir, 'escape-dir'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  initLocalProject(projectDir);

  const { client } = await ws.open({
    cwd: projectDir,
    env: { LAVATORY_ROOT: projectDir },
  });

  for (const badPath of ['', '../outside/secret.txt', '/etc/passwd', 'dir\\file.txt', 'missing.txt', 'escape-dir/secret.txt']) {
    const err = expectError(
      await client.callTool({
        name: 'doc_save',
        arguments: {
          key: 'bad-anchor',
          title: 'Bad path',
          body: 'Should fail.',
          source: 'test-w3',
          expected_version: 0,
          anchors: [{ type: 'file', path: badPath }],
        },
      }),
      'ANCHOR_PATH_INVALID',
    );
    assert.ok(
      typeof err.message === 'string' && err.message.length > 0,
      `ANCHOR_PATH_INVALID must preserve message for ${JSON.stringify(badPath)}`,
    );
  }

  const negCases = [
    { name: 'no anchors no recheck', anchors: [], recheck: null },
    { name: 'fact anchor only', anchors: [{ type: 'fact', text: 'observed slow path' }], recheck: 'Re-run benchmark.' },
    { name: 'file anchor without recheck', anchors: [{ type: 'file', path: 'real.txt' }], recheck: null },
  ];
  for (const tc of negCases) {
    const err = expectError(
      await client.callTool({
        name: 'doc_save',
        arguments: {
          key: 'neg-fail',
          title: 'Negative unanchored',
          body: 'Should reject.',
          source: 'test-w3',
          expected_version: 0,
          polarity: 'negative',
          anchors: tc.anchors,
          recheck: tc.recheck,
        },
      }),
      'NEGATIVE_UNANCHORED',
    );
    assert.ok(
      typeof err.message === 'string' && err.message.includes('observation'),
      `NEGATIVE_UNANCHORED (${tc.name}) must preserve guidance message`,
    );
  }

  const obs = expectOk(
    await client.callTool({
      name: 'doc_save',
      arguments: {
        key: 'obs-ok',
        title: 'Observation',
        body: 'Under X, did Y, saw Z.',
        source: 'test-w3',
        expected_version: 0,
        polarity: 'observation',
      },
    }),
  );
  assert.equal(obs.doc.polarity, 'observation');
  assert.deepEqual(obs.doc.anchors, []);
});

test('dynamic cwd and MCP roots mode resolves git repo root for file and commit anchors', async (t) => {
  const ws = await createHarness(t);
  const dataDir = join(ws.base, 'home');
  const repoA = join(ws.base, 'repo-a');
  const repoASub = join(repoA, 'packages', 'core');
  const repoB = join(ws.base, 'repo-b');
  await mkdir(dataDir, { recursive: true });
  await mkdir(repoASub, { recursive: true });
  await mkdir(repoB, { recursive: true });

  initGitRepo(repoA);
  await writeFile(join(repoASub, 'index.js'), 'export const a = 1;\n', 'utf8');
  runGit(repoA, ['add', '.']);
  runGit(repoA, ['commit', '-m', 'init A']);
  const commitA = runGit(repoA, ['rev-parse', 'HEAD']);

  initGitRepo(repoB);
  await writeFile(join(repoB, 'b.txt'), 'repo B v1\n', 'utf8');
  runGit(repoB, ['add', '.']);
  runGit(repoB, ['commit', '-m', 'init B']);

  let currentRoots = [{ uri: pathToFileURL(repoASub).href, name: 'repo-a-sub' }];
  const { client } = await ws.open({
    entry: LAUNCHER_PATH,
    cwd: repoASub,
    env: { LAVATORY_HOME: dataDir },
    roots: () => currentRoots,
  });

  const savedA = expectOk(
    await client.callTool({
      name: 'doc_save',
      arguments: {
        key: 'repo-a.neg',
        title: 'Repo A constraint',
        body: 'Careful with packages/core/index.js',
        source: 'test-w3',
        expected_version: 0,
        polarity: 'negative',
        recheck: 'Check packages/core/index.js and recent commits.',
        anchors: [
          { type: 'file', path: 'packages/core/index.js' },
          { type: 'commit', sha: commitA },
        ],
      },
    }),
  );
  assert.equal(savedA.doc.anchors[0].sha256, sha256Hex('export const a = 1;\n'));

  const readA1 = expectOk(
    await client.callTool({ name: 'doc_read', arguments: { key: 'repo-a.neg' } }),
  );
  assert.equal(readA1.freshness.status, 'fresh');
  assert.deepEqual(readA1.freshness.checks, [
    { type: 'file', ref: 'packages/core/index.js', status: 'fresh' },
    { type: 'commit', ref: commitA, status: 'fresh', detail: 'commits_since:0' },
  ]);

  await writeFile(join(repoA, 'other.txt'), 'more\n', 'utf8');
  runGit(repoA, ['add', '.']);
  runGit(repoA, ['commit', '-m', 'second commit']);
  const readA2 = expectOk(
    await client.callTool({ name: 'doc_read', arguments: { key: 'repo-a.neg' } }),
  );
  assert.equal(readA2.freshness.status, 'fresh');
  assert.equal(readA2.freshness.checks[1].detail, 'commits_since:1');

  currentRoots = [{ uri: pathToFileURL(repoB).href, name: 'repo-b' }];
  await client.sendRootsListChanged();

  const savedB = expectOk(
    await client.callTool({
      name: 'doc_save',
      arguments: {
        key: 'repo-b.doc',
        title: 'Repo B doc',
        body: 'Tracks b.txt',
        source: 'test-w3',
        expected_version: 0,
        anchors: [{ type: 'file', path: 'b.txt' }],
      },
    }),
  );
  assert.equal(savedB.doc.anchors[0].sha256, sha256Hex('repo B v1\n'));
  const readB = expectOk(
    await client.callTool({ name: 'doc_read', arguments: { key: 'repo-b.doc' } }),
  );
  assert.equal(readB.freshness.status, 'fresh');
});

test('metadata inheritance, clearing, identical no-op, and doc_patch preservation work over MCP', async (t) => {
  const ws = await createHarness(t);
  const projectDir = join(ws.base, 'proj');
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'file.txt'), 'hello\n', 'utf8');
  initLocalProject(projectDir);

  const { client } = await ws.open({
    cwd: projectDir,
    env: { LAVATORY_ROOT: projectDir },
  });

  const v1 = expectOk(
    await client.callTool({
      name: 'doc_save',
      arguments: {
        key: 'meta.flow',
        title: 'Initial',
        body: 'line 1\nline 2',
        source: 's1',
        expected_version: 0,
        kind: 'decision',
        polarity: 'negative',
        recheck: 'Verify file.txt',
        anchors: [{ type: 'file', path: 'file.txt' }],
      },
    }),
  ).doc;

  const noop = expectOk(
    await client.callTool({
      name: 'doc_save',
      arguments: {
        key: 'meta.flow',
        title: 'Initial',
        body: 'line 1\nline 2',
        source: 's2-ignored',
        expected_version: 1,
      },
    }),
  ).doc;
  assert.deepEqual(noop, v1);

  const patched = expectOk(
    await client.callTool({
      name: 'doc_patch',
      arguments: {
        key: 'meta.flow',
        expected_version: 1,
        source: 's-patch',
        old_text: 'line 2',
        new_text: 'line 2 updated',
      },
    }),
  );
  assert.equal(patched.version, 2);

  const afterPatch = expectOk(
    await client.callTool({ name: 'doc_read', arguments: { key: 'meta.flow' } }),
  ).doc;
  assert.equal(afterPatch.polarity, 'negative');
  assert.equal(afterPatch.recheck, 'Verify file.txt');
  assert.deepEqual(afterPatch.anchors, v1.anchors);

  const cleared = expectOk(
    await client.callTool({
      name: 'doc_save',
      arguments: {
        key: 'meta.flow',
        title: 'Initial',
        body: 'line 1\nline 2 updated',
        source: 's-clear',
        expected_version: 2,
        polarity: null,
        recheck: null,
        anchors: [],
      },
    }),
  ).doc;
  assert.equal(cleared.version, 3);
  assert.equal(cleared.polarity, null);
  assert.equal(cleared.recheck, null);
  assert.deepEqual(cleared.anchors, []);

  const plainRes = expectOk(
    await client.callTool({
      name: 'doc_save',
      arguments: {
        key: 'guide.cli',
        title: 'CLI Guide',
        body: '# CLI Guide\n\nPrimary usage details.\n## Commands\nRun lavatory CLI.\n### Doctor\nInspect state.',
        source: 's-guide',
        expected_version: 0,
      },
    }),
  );
  assert.equal(plainRes.doc.version, 1);

  expectOk(
    await client.callTool({
      name: 'doc_archive',
      arguments: { key: 'meta.flow', expected_version: 3 },
    }),
  );

  const ciList = expectOk(
    await client.callTool({ name: 'doc_list', arguments: { query: 'cli' } }),
  );
  assert.equal(ciList.total, 1);
  assert.equal(ciList.archived_count, 1);
  assert.deepEqual(ciList.archived_keys, ['meta.flow']);
  assert.equal(ciList.items[0].summary.startsWith('Primary usage details.'), true);
  assert.deepEqual(ciList.items[0].headings, ['Commands', 'Doctor']);
});
