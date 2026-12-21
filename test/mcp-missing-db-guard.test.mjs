import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { diagnoseProject } from '../src/core/doctor.mjs';
import { refreshHandoffView } from '../src/core/handoff-view.mjs';
import { initLocalProject } from '../src/core/local-project.mjs';
import { openStore } from '../src/core/store.mjs';

const LAUNCHER_PATH = fileURLToPath(new URL('../launcher.mjs', import.meta.url));

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

async function makeTempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

/** Hash every file and record its mtime so read-only guards can be verified. */
function snapshotTree(root) {
  const entries = [];
  const walk = (dir) => {
    for (const child of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, child.name);
      const rel = relative(root, full).split('\\').join('/');
      if (child.isDirectory()) {
        entries.push(rel + '/');
        walk(full);
      } else if (child.isFile()) {
        const stat = statSync(full, { bigint: true });
        const hash = createHash('sha256').update(readFileSync(full)).digest('hex');
        entries.push(`${rel}:${stat.size}:${stat.mtimeNs}:${hash}`);
      } else {
        entries.push(`${rel}:other`);
      }
    }
  };
  walk(root);
  return entries.sort();
}

function parseResult(result) {
  assert.equal(result.content.length, 1);
  const payload = JSON.parse(result.content[0].text);
  assert.deepEqual(result.structuredContent, payload);
  return payload;
}

async function openSession(t, { cwd, env = {} }) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [LAUNCHER_PATH],
    cwd,
    env: cleanEnv(env),
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  const client = new Client({ name: 'lavatory-missing-db-guard-tests', version: '1.0.0' });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await client.close();
    } catch {
      // Best-effort cleanup only.
    }
    try {
      await transport.close();
    } catch {
      // Best-effort cleanup only.
    }
  };
  t.after(close);
  try {
    await client.connect(transport, { timeout: 20_000 });
  } catch (error) {
    await close();
    const details = stderr.trim();
    throw new Error(
      `Failed to connect to launcher: ${error instanceof Error ? error.message : String(error)}` +
        (details ? `\nServer stderr:\n${details}` : ''),
      { cause: error },
    );
  }
  return { client, transport, stderr: () => stderr, close };
}

/**
 * Build a valid local binding with an authentic active-document HANDOFF.md,
 * then remove docs.sqlite (and sidecars) to reproduce the dangerous state.
 */
async function createMissingDbFixture(t, prefix = 'lavatory-mcp-missing-db-') {
  const root = await makeTempDir(t, prefix);
  const workspace = join(root, 'workspace');
  const home = join(root, 'home');
  await mkdir(workspace, { recursive: true });
  await mkdir(home, { recursive: true });
  const binding = initLocalProject(workspace);
  const secret = 'PRIVATE_BODY_' + randomUUID();
  const store = openStore({ project: binding.project, dataDir: binding.dataDir });
  try {
    const saved = store.doc_save({
      key: 'handoff.alpha',
      title: 'Active handoff',
      body: `# Active handoff\n\n${secret}\n`,
      source: 'mcp-missing-db-guard-test',
      expected_version: 0,
      kind: 'handoff',
    });
    assert.equal(saved.ok, true, `fixture doc_save failed: ${JSON.stringify(saved)}`);
    const refreshed = refreshHandoffView({
      projectRoot: binding.root,
      project: binding.project,
      store,
      version: '0.1.1',
    });
    assert.equal(refreshed.ok, true, `fixture HANDOFF refresh failed: ${JSON.stringify(refreshed)}`);
  } finally {
    store.close();
  }
  for (const name of [
    'docs.sqlite',
    'docs.sqlite-wal',
    'docs.sqlite-shm',
    'docs.sqlite-journal',
  ]) {
    await rm(join(binding.dataDir, name), { force: true });
  }
  const docsDbPath = join(binding.dataDir, 'docs.sqlite');
  assert.equal(existsSync(docsDbPath), false, 'fixture docs.sqlite must be absent');
  const report = diagnoseProject({ cwd: workspace, env: { LAVATORY_ROOT: workspace } });
  assert.equal(
    report.reason_code,
    'DOCS_DB_MISSING_WITH_SNAPSHOT',
    'fixture must be classified as DOCS_DB_MISSING_WITH_SNAPSHOT by doctor',
  );
  return {
    root,
    workspace,
    home,
    binding,
    docsDbPath,
    secret,
    handoffPath: join(workspace, '.lavatory', 'HANDOFF.md'),
  };
}

test('MCP startup fails closed when docs.sqlite is missing and HANDOFF suggests active documents', async (t) => {
  const fixture = await createMissingDbFixture(t);
  const before = snapshotTree(fixture.workspace);
  const handoffBefore = readFileSync(fixture.handoffPath);

  const result = spawnSync(process.execPath, [LAUNCHER_PATH], {
    cwd: fixture.workspace,
    env: cleanEnv({ LAVATORY_HOME: fixture.home }),
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
  assert.equal(
    result.error,
    undefined,
    `launcher should exit on its own: ${result.error?.message ?? ''}`,
  );
  assert.equal(
    result.status,
    1,
    `launcher must fail startup with exit 1; stderr: ${result.stderr ?? ''}`,
  );
  const stderr = result.stderr ?? '';
  assert.match(stderr, /DOCS_DB_MISSING_WITH_SNAPSHOT/);
  assert.match(stderr, /lavatory doctor --json/);
  assert.match(stderr, /read-only/i);
  assert.match(stderr, /backup/i);
  assert.match(stderr, /export/i);
  assert.equal(
    stderr.includes(fixture.secret),
    false,
    'startup failure must not leak document body text',
  );
  assert.equal(existsSync(fixture.docsDbPath), false, 'docs.sqlite must not be created');
  assert.equal(
    readFileSync(fixture.handoffPath).equals(handoffBefore),
    true,
    'HANDOFF.md bytes must be unchanged',
  );
  assert.deepEqual(
    snapshotTree(fixture.workspace),
    before,
    'startup failure must not change any workspace file bytes or mtimes',
  );
});

test('clean local init without HANDOFF still starts and initializes an empty store on first use', async (t) => {
  const root = await makeTempDir(t, 'lavatory-mcp-clean-local-');
  const workspace = join(root, 'workspace');
  const home = join(root, 'home');
  await mkdir(workspace, { recursive: true });
  await mkdir(home, { recursive: true });
  const binding = initLocalProject(workspace);
  const docsDbPath = join(binding.dataDir, 'docs.sqlite');
  assert.equal(existsSync(docsDbPath), false);
  assert.equal(existsSync(join(workspace, '.lavatory', 'HANDOFF.md')), false);

  const session = await openSession(t, { cwd: workspace, env: { LAVATORY_HOME: home } });
  const listed = parseResult(
    await session.client.callTool({ name: 'doc_list', arguments: {} }, undefined, {
      timeout: 20_000,
    }),
  );
  assert.equal(listed.ok, true);
  assert.equal(listed.project, binding.project);
  assert.equal(listed.total, 0);
  assert.deepEqual(listed.items, []);
  assert.equal(
    existsSync(docsDbPath),
    true,
    'ordinary clean init must still create the empty local store on first use',
  );

  const saved = parseResult(
    await session.client.callTool(
      {
        name: 'doc_save',
        arguments: {
          key: 'fresh-doc',
          title: 'Fresh doc',
          body: 'Works after a clean init.',
          source: 'mcp-missing-db-guard-test',
          expected_version: 0,
        },
      },
      undefined,
      { timeout: 20_000 },
    ),
  );
  assert.equal(saved.ok, true);
  assert.equal(saved.project, binding.project);
  await session.close();
});

test('published-only MCP reads stay read-only and never create a local .lavatory binding', async (t) => {
  const root = await makeTempDir(t, 'lavatory-mcp-published-only-');
  const workspace = join(root, 'workspace');
  const home = join(root, 'home');
  await mkdir(join(workspace, '.git'), { recursive: true });
  await mkdir(join(workspace, '.restaurant'), { recursive: true });
  await mkdir(home, { recursive: true });
  const publicBody = 'PUBLIC_BODY_' + randomUUID();
  const manifest = {
    format: 'lavatory-public/1',
    project: 'published-only-demo',
    revision: 3,
    applies_to: { version: '0.1.1', commit: 'b15b379' },
    entrypoint: 'MENU.md',
    documents: [
      {
        key: 'welcome',
        kind: 'note',
        title: 'Welcome',
        version: 1,
        status: 'active',
        scopes: ['overview'],
        source: 'mcp-missing-db-guard-test',
        path: 'MENU.md',
        summary: 'Public welcome',
      },
    ],
  };
  await writeFile(
    join(workspace, '.restaurant', 'manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8',
  );
  await writeFile(
    join(workspace, '.restaurant', 'MENU.md'),
    `# Welcome\n\n${publicBody}\n`,
    'utf8',
  );
  const before = snapshotTree(workspace);

  const session = await openSession(t, { cwd: workspace, env: { LAVATORY_HOME: home } });
  const listed = parseResult(
    await session.client.callTool(
      { name: 'doc_list', arguments: { domain: 'published' } },
      undefined,
      { timeout: 20_000 },
    ),
  );
  assert.equal(listed.ok, true);
  assert.equal(listed.domain, 'published');
  assert.equal(listed.project, manifest.project);
  assert.equal(listed.revision, manifest.revision);
  assert.deepEqual(listed.items.map((item) => item.key), ['welcome']);

  const read = parseResult(
    await session.client.callTool(
      { name: 'doc_read', arguments: { domain: 'published', key: 'welcome' } },
      undefined,
      { timeout: 20_000 },
    ),
  );
  assert.equal(read.ok, true);
  assert.equal(read.doc.body.includes(publicBody), true);
  assert.equal(existsSync(join(workspace, '.lavatory')), false);
  assert.deepEqual(
    snapshotTree(workspace),
    before,
    'published-only MCP startup and reads must not modify the workspace',
  );
  await session.close();
});

test('dynamic roots auto-bind also fails closed before opening a dangerous missing local store', async (t) => {
  const fixture = await createMissingDbFixture(t, 'lavatory-mcp-dynamic-danger-');
  const launchDir = join(fixture.root, 'launch');
  await mkdir(join(launchDir, '.git'), { recursive: true });
  const before = snapshotTree(fixture.workspace);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [LAUNCHER_PATH],
    cwd: launchDir,
    env: cleanEnv({ LAVATORY_HOME: fixture.home }),
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  const client = new Client(
    { name: 'lavatory-missing-db-dynamic-tests', version: '1.0.0' },
    { capabilities: { roots: { listChanged: true } } },
  );
  client.setRequestHandler(ListRootsRequestSchema, async () => ({
    roots: [{ uri: pathToFileURL(fixture.workspace).href, name: 'dangerous-local' }],
  }));
  let resolveClosed;
  const closed = new Promise((resolveClosedPromise) => {
    resolveClosed = resolveClosedPromise;
  });
  client.onclose = () => resolveClosed();
  t.after(async () => {
    try {
      await client.close();
    } catch {
      // Best-effort cleanup only.
    }
    try {
      await transport.close();
    } catch {
      // Best-effort cleanup only.
    }
  });

  let connectError = null;
  try {
    await client.connect(transport, { timeout: 20_000 });
  } catch (error) {
    connectError = error;
  }
  if (connectError === null) {
    let timer;
    try {
      await Promise.race([
        closed,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('server did not exit after the dangerous roots guard')),
            15_000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  assert.match(
    stderr,
    /DOCS_DB_MISSING_WITH_SNAPSHOT/,
    `dynamic roots startup must report the guard code; connect error: ${
      connectError instanceof Error ? connectError.message : ''
    }`,
  );
  assert.equal(stderr.includes(fixture.secret), false);
  assert.equal(existsSync(fixture.docsDbPath), false, 'docs.sqlite must not be created');
  assert.deepEqual(
    snapshotTree(fixture.workspace),
    before,
    'dynamic roots startup failure must not modify the local project',
  );
});
