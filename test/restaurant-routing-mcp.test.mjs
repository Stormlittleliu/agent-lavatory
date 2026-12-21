import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initLocalProject } from '../src/core/local-project.mjs';
import { inspectDomainAvailability, resolvePublishedDomain } from '../src/restaurant/routing.mjs';

const SERVER_PATH = fileURLToPath(new URL('../src/mcp/server.mjs', import.meta.url));
const OLD_PROMPT_NAMES = [
  'lavatory_catchup',
  'lavatory_handoff',
  'lavatory_r3_curate',
  'lavatory_explore',
  'lavatory_onboard',
];

function realpathOf(path) {
  return realpathSync.native(path);
}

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

/** Hash every file below `root` (plus every directory path) to detect writes. */
function snapshotTree(root) {
  const entries = [];
  const walk = (dir) => {
    let children;
    try {
      children = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    for (const child of children) {
      const full = join(dir, child.name);
      const rel = relative(root, full).split('\\').join('/');
      if (child.isDirectory()) {
        entries.push(rel + '/');
        walk(full);
      } else if (child.isFile()) {
        entries.push(rel + ':' + createHash('sha256').update(readFileSync(full)).digest('hex'));
      } else {
        entries.push(rel + ':other');
      }
    }
  };
  walk(root);
  return entries.sort();
}

async function makeWorkspace(t) {
  const parent = await mkdtemp(join(tmpdir(), 'lavatory-restaurant-routing-'));
  const workspace = join(parent, 'workspace');
  await mkdir(join(workspace, '.git'), { recursive: true });
  t.after(async () => {
    await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return { parent, workspace, realRoot: realpathOf(workspace) };
}

/**
 * Write a minimal valid published fixture. Defaults to the legacy draft format
 * so extra/unreferenced files are tolerated.
 */
async function writePublicFixture(workspace, options = {}) {
  const {
    project = 'public-demo',
    revision = 1,
    format = 'lavatory-public/1-draft',
    documents = [{ key: 'shared', title: 'Shared public doc', body: '# Shared\n\nPublic body.\n' }],
  } = options;
  const restaurant = join(workspace, '.restaurant');
  await mkdir(restaurant, { recursive: true });
  const manifestDocuments = [];
  for (const document of documents) {
    const file = document.file ?? `${document.key}.md`;
    await mkdir(dirname(join(restaurant, file)), { recursive: true });
    await writeFile(join(restaurant, file), document.body, 'utf8');
    manifestDocuments.push({
      key: document.key,
      kind: document.kind ?? 'note',
      title: document.title ?? document.key,
      version: document.version ?? 1,
      status: document.status ?? 'active',
      scopes: document.scopes ?? ['overview'],
      source: document.source ?? 'author-selected-public-material',
      path: file,
      summary: document.summary ?? `${document.title ?? document.key} summary`,
    });
  }
  const manifest = {
    format,
    project,
    revision,
    applies_to: { version: '0.1.0', commit: 'abc1234' },
    entrypoint: manifestDocuments.find((document) => document.status === 'active')?.path ?? manifestDocuments[0].path,
    documents: manifestDocuments,
  };
  await writeFile(join(restaurant, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

async function createHarness(t) {
  const root = await mkdtemp(join(tmpdir(), 'lavatory-restaurant-mcp-'));
  const workspace = join(root, 'workspace');
  const archiveDataDir = join(root, 'archive-data');
  await mkdir(join(workspace, '.git'), { recursive: true });
  await mkdir(archiveDataDir, { recursive: true });
  const sessions = [];
  t.after(async () => {
    for (const session of sessions.reverse()) {
      try {
        await session.close();
      } catch {
        // Ignore close failures during cleanup.
      }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function open(env = {}, options = {}) {
    const childEnv = {
      LAVATORY_PROJECT: 'archive-reader',
      LAVATORY_HOME: archiveDataDir,
      LAVATORY_ROOT: undefined,
      LAVATORY_PROJECT_SOURCE: undefined,
      LAVATORY_ALLOW_PROJECTS: undefined,
      LAVATORY_HISTORY: undefined,
      LAVATORY_TRACE: undefined,
      ...env,
    };
    for (const key of Object.keys(childEnv)) {
      if (childEnv[key] === undefined) delete childEnv[key];
    }
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_PATH],
      cwd: options.cwd ?? workspace,
      env: childEnv,
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    const client = new Client({ name: 'lavatory-restaurant-tests', version: '0.1.0' });
    await client.connect(transport, { timeout: 20_000 });
    const session = {
      client,
      stderr: () => stderr,
      close: () => client.close().catch(() => {}),
    };
    sessions.push(session);
    return session;
  }

  return { root, workspace, archiveDataDir, open };
}

async function callTool(session, name, args) {
  return session.client.callTool({ name, arguments: args }, undefined, { timeout: 20_000 });
}

async function savePrivate(session, args) {
  return expectOk(await callTool(session, 'doc_save', args));
}

test('routing: private-only, published-only, both, and none without writes', async (t) => {
  const privateOnly = await makeWorkspace(t);
  const binding = initLocalProject(privateOnly.workspace);
  let result = inspectDomainAvailability({ cwd: privateOnly.workspace, env: {} });
  assert.equal(result.ok, true);
  assert.equal(result.default_domain, 'private');
  assert.equal(result.availability, 'private-only');
  assert.deepEqual(Object.keys(result).sort(), ['availability', 'default_domain', 'ok', 'private', 'public']);
  assert.equal(result.private.available, true);
  assert.equal(result.private.state, 'ready');
  assert.equal(result.private.root, binding.root);
  assert.equal(result.private.project, binding.project);
  assert.equal(result.public.available, false);
  assert.equal(result.public.state, 'absent');
  assert.equal('root' in result.public, true);
  assert.equal('project' in result.public, false);
  assert.equal(existsSync(join(privateOnly.workspace, '.restaurant')), false);

  const publishedOnly = await makeWorkspace(t);
  const manifest = await writePublicFixture(publishedOnly.workspace, {
    project: 'published-only-demo',
    revision: 3,
  });
  const before = snapshotTree(publishedOnly.workspace);
  result = inspectDomainAvailability({ cwd: publishedOnly.workspace, env: {} });
  assert.equal(result.availability, 'published-only');
  assert.equal(result.private.available, false);
  assert.equal(result.private.state, 'absent');
  assert.equal('root' in result.private, false);
  assert.equal('project' in result.private, false);
  assert.equal(result.public.available, true);
  assert.equal(result.public.state, 'ready');
  assert.equal(result.public.root, publishedOnly.realRoot);
  assert.equal(result.public.project, manifest.project);
  assert.equal(result.public.revision, manifest.revision);
  assert.equal(result.public.format, manifest.format);
  assert.equal(result.public.mode, 'draft');
  assert.deepEqual(snapshotTree(publishedOnly.workspace), before, 'routing must not write anything');
  assert.equal(existsSync(join(publishedOnly.workspace, '.lavatory')), false);

  // The same public workspace resolves identically from a nested cwd (git root).
  const nested = join(publishedOnly.workspace, 'src', 'nested');
  await mkdir(nested, { recursive: true });
  const nestedResult = inspectDomainAvailability({ cwd: nested, env: {} });
  assert.equal(nestedResult.availability, 'published-only');
  assert.equal(nestedResult.public.root, publishedOnly.realRoot);
  assert.equal(nestedResult.public.project, manifest.project);
  assert.equal(existsSync(join(publishedOnly.workspace, '.lavatory')), false);

  const located = resolvePublishedDomain({ cwd: publishedOnly.workspace, env: {} });
  assert.equal(located.ok, true);
  assert.equal(located.root, publishedOnly.realRoot);
  assert.equal(located.restaurantRoot, join(publishedOnly.realRoot, '.restaurant'));

  const both = await makeWorkspace(t);
  const bothBinding = initLocalProject(both.workspace);
  await writePublicFixture(both.workspace, { project: 'both-public', revision: 8 });
  result = inspectDomainAvailability({ cwd: both.workspace, env: {} });
  assert.equal(result.availability, 'both');
  assert.equal(result.private.state, 'ready');
  assert.equal(result.private.project, bothBinding.project);
  assert.equal(result.public.state, 'ready');
  assert.equal(result.public.project, 'both-public');
  assert.notEqual(result.private.project, result.public.project);

  const standard = await makeWorkspace(t);
  await writePublicFixture(standard.workspace, {
    format: 'lavatory-public/1',
    project: 'standard-public',
    revision: 2,
  });
  result = inspectDomainAvailability({ cwd: standard.workspace, env: {} });
  assert.equal(result.availability, 'published-only');
  assert.equal(result.public.state, 'ready');
  assert.equal(result.public.format, 'lavatory-public/1');
  assert.equal(result.public.mode, 'standard');
  assert.equal(result.public.project, 'standard-public');
  assert.equal(existsSync(join(standard.workspace, '.lavatory')), false);

  const none = await makeWorkspace(t);
  result = inspectDomainAvailability({ cwd: none.workspace, env: {} });
  assert.equal(result.ok, true);
  assert.equal(result.availability, 'none');
  assert.equal(result.private.available, false);
  assert.equal(result.private.state, 'absent');
  assert.equal(result.public.available, false);
  assert.equal(result.public.state, 'absent');
  assert.equal(existsSync(join(none.workspace, '.lavatory')), false);
  assert.equal(existsSync(join(none.workspace, '.restaurant')), false);
});

test('routing: corrupt markers are invalid with safe codes and no private leakage', async (t) => {
  const brokenPrivate = await makeWorkspace(t);
  await mkdir(join(brokenPrivate.workspace, '.lavatory'), { recursive: true });
  await writeFile(join(brokenPrivate.workspace, '.lavatory', 'project.json'), '{not json', 'utf8');
  let result = inspectDomainAvailability({ cwd: brokenPrivate.workspace, env: {} });
  assert.equal(result.ok, true);
  assert.equal(result.availability, 'invalid');
  assert.equal(result.private.available, false);
  assert.equal(result.private.state, 'invalid');
  assert.equal(result.private.code, 'LAVATORY_MARKER_INVALID');
  assert.equal('root' in result.private, false);
  assert.equal('project' in result.private, false);
  assert.equal(JSON.stringify(result.private).includes(brokenPrivate.workspace), false);
  assert.equal(result.public.state, 'absent');

  const brokenPublic = await makeWorkspace(t);
  const binding = initLocalProject(brokenPublic.workspace);
  await mkdir(join(brokenPublic.workspace, '.restaurant'), { recursive: true });
  await writeFile(join(brokenPublic.workspace, '.restaurant', 'manifest.json'), '{broken', 'utf8');
  result = inspectDomainAvailability({ cwd: brokenPublic.workspace, env: {} });
  assert.equal(result.availability, 'invalid');
  assert.equal(result.private.state, 'ready');
  assert.equal(result.private.project, binding.project);
  assert.equal(result.public.available, false);
  assert.equal(result.public.state, 'invalid');
  assert.equal(result.public.code, 'PUBLIC_MANIFEST_INVALID');
  assert.equal('project' in result.public, false);
  assert.equal('format' in result.public, false);

  // Directory present but manifest missing: invalid, not silently "absent".
  const missingManifest = await makeWorkspace(t);
  await mkdir(join(missingManifest.workspace, '.restaurant'), { recursive: true });
  result = inspectDomainAvailability({ cwd: missingManifest.workspace, env: {} });
  assert.equal(result.availability, 'invalid');
  assert.equal(result.public.state, 'invalid');
  assert.equal(result.public.available, false);
  assert.equal(result.public.code, 'PUBLIC_FILE_MISSING');

  const unsupported = await makeWorkspace(t);
  await writePublicFixture(unsupported.workspace, { format: 'lavatory-public/999' });
  result = inspectDomainAvailability({ cwd: unsupported.workspace, env: {} });
  assert.equal(result.availability, 'invalid');
  assert.equal(result.public.state, 'invalid');
  assert.equal(result.public.code, 'PUBLIC_FORMAT_UNSUPPORTED');

  const brokenLink = await makeWorkspace(t);
  await writePublicFixture(brokenLink.workspace);
  await writeFile(
    join(brokenLink.workspace, '.restaurant', 'manifest.json'),
    JSON.stringify({
      format: 'lavatory-public/1-draft',
      project: 'public-demo',
      revision: 1,
      documents: [{ key: 'escape', path: '../outside.md' }],
    }),
    'utf8'
  );
  result = inspectDomainAvailability({ cwd: brokenLink.workspace, env: {} });
  assert.equal(result.availability, 'invalid');
  assert.equal(result.public.state, 'invalid');
  assert.match(result.public.code, /^PUBLIC_/);
});

const canDenyWithChmod =
  process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0;

test(
  'routing: unreadable markers classify as invalid (POSIX permissions)',
  { skip: canDenyWithChmod ? false : 'requires POSIX non-root file permissions' },
  async (t) => {
    const ws = await makeWorkspace(t);
    initLocalProject(ws.workspace);
    await writePublicFixture(ws.workspace, { project: 'unreadable-public' });
    const manifestPath = join(ws.workspace, '.restaurant', 'manifest.json');
    await chmod(manifestPath, 0o000);
    try {
      const result = inspectDomainAvailability({ cwd: ws.workspace, env: {} });
      assert.equal(result.availability, 'invalid');
      assert.equal(result.public.state, 'invalid');
      assert.equal(result.public.available, false);
      assert.match(result.public.code, /^PUBLIC_/);
      assert.equal(result.private.state, 'ready');
    } finally {
      await chmod(manifestPath, 0o600);
    }
    const markerPath = join(ws.workspace, '.lavatory', 'project.json');
    await chmod(markerPath, 0o000);
    try {
      const result = inspectDomainAvailability({ cwd: ws.workspace, env: {} });
      assert.equal(result.availability, 'invalid');
      assert.equal(result.private.state, 'invalid');
      assert.equal(result.private.available, false);
      assert.match(result.private.code, /^(LAVATORY_|PRIVATE_)/);
      assert.equal('root' in result.private, false);
      assert.equal('project' in result.private, false);
    } finally {
      await chmod(markerPath, 0o600);
    }
  }
);

test('routing: forks stay separate identities by root and project', async (t) => {
  const alpha = await makeWorkspace(t);
  const beta = await makeWorkspace(t);
  await writePublicFixture(alpha.workspace, {
    project: 'fork-alpha',
    revision: 4,
    documents: [{ key: 'same-key', title: 'Alpha', body: '# Alpha\n\nalpha body\n' }],
  });
  await writePublicFixture(beta.workspace, {
    project: 'fork-beta',
    revision: 9,
    documents: [{ key: 'same-key', title: 'Beta', body: '# Beta\n\nbeta body\n' }],
  });
  const alphaBinding = initLocalProject(alpha.workspace);
  const betaBinding = initLocalProject(beta.workspace);

  const a = inspectDomainAvailability({ cwd: alpha.workspace, env: {} });
  const b = inspectDomainAvailability({ cwd: beta.workspace, env: {} });
  assert.equal(a.availability, 'both');
  assert.equal(b.availability, 'both');
  assert.equal(a.public.project, 'fork-alpha');
  assert.equal(b.public.project, 'fork-beta');
  assert.equal(a.public.revision, 4);
  assert.equal(b.public.revision, 9);
  assert.equal(a.public.root, alpha.realRoot);
  assert.equal(b.public.root, beta.realRoot);
  assert.notEqual(a.public.root, b.public.root);
  assert.equal(a.private.project, alphaBinding.project);
  assert.equal(b.private.project, betaBinding.project);
  assert.notEqual(a.private.project, b.private.project);
});

test('MCP: published list/read are read-only, root-scoped, and never expose private data', async (t) => {
  const h = await createHarness(t);
  const secret = 'PRIVATE_ARCHIVE_SECRET_' + randomUUID();
  const hidden = 'private-only-' + randomUUID();
  const manifest = await writePublicFixture(h.workspace, {
    project: 'guest-public',
    revision: 5,
    documents: [
      {
        key: 'welcome',
        title: 'Welcome',
        kind: 'note',
        scopes: ['overview'],
        body: '# Welcome\n\nPublic welcome NEEDLE_ALPHA\n',
      },
      {
        key: 'decisions',
        title: 'Decisions',
        kind: 'decision',
        scopes: ['architecture'],
        body: '# Decisions\n\nPublic decision NEEDLE_BETA\n',
      },
      {
        key: 'old-notes',
        title: 'Old notes',
        kind: 'note',
        scopes: ['overview'],
        status: 'archived',
        body: '# Old notes\n\nArchived public notes.\n',
      },
    ],
  });
  // LAVATORY_HISTORY=1 proves published reads never inject history evidence.
  const session = await h.open({ LAVATORY_HISTORY: '1' });

  // Seed the (archive-mode) private store with colliding keys and a secret.
  await savePrivate(session, {
    key: 'welcome',
    title: 'Private welcome',
    body: secret,
    source: 'private-test',
    expected_version: 0,
  });
  await savePrivate(session, {
    key: hidden,
    title: 'Hidden private only',
    body: 'hidden private body',
    source: 'private-test',
    expected_version: 0,
  });

  const privateList = expectOk(await callTool(session, 'doc_list', {}));
  assert.equal(privateList.project, 'archive-reader');
  assert.equal(Object.hasOwn(privateList, 'domain'), false);
  assert.deepEqual(
    privateList.items.map((item) => item.key),
    [hidden, 'welcome']
  );
  const privateRead = expectOk(await callTool(session, 'doc_read', { key: 'welcome' }));
  assert.equal(privateRead.doc.body, secret);
  assert.equal(Object.hasOwn(privateRead, 'domain'), false);
  const explicitPrivate = expectOk(await callTool(session, 'doc_list', { domain: 'private' }));
  assert.equal(Object.hasOwn(explicitPrivate, 'domain'), false);
  assert.deepEqual(explicitPrivate, privateList);

  const archiveBefore = snapshotTree(h.archiveDataDir);
  const workspaceBefore = snapshotTree(h.workspace);

  const list = expectOk(await callTool(session, 'doc_list', { domain: 'published' }));
  assert.deepEqual(Object.keys(list).sort(), [
    'archived_count',
    'archived_keys',
    'domain',
    'items',
    'ok',
    'project',
    'revision',
    'total',
  ]);
  assert.equal(list.domain, 'published');
  assert.equal(list.project, manifest.project);
  assert.equal(list.revision, manifest.revision);
  assert.equal(list.total, 2);
  assert.deepEqual(
    list.items.map((item) => item.key),
    ['decisions', 'welcome']
  );
  for (const item of list.items) assert.equal(Object.hasOwn(item, 'body'), false);
  assert.equal(list.archived_count, 1);
  assert.deepEqual(list.archived_keys, ['old-notes']);
  assert.equal(Object.hasOwn(list, 'projects'), false);
  assert.equal(Object.hasOwn(list, 'evidence'), false);
  const listText = JSON.stringify(list);
  assert.equal(listText.includes(secret), false);
  assert.equal(listText.includes(hidden), false);

  const queried = expectOk(await callTool(session, 'doc_list', { domain: 'published', query: 'NEEDLE_BETA' }));
  assert.deepEqual(
    queried.items.map((item) => item.key),
    ['decisions']
  );
  const byKind = expectOk(await callTool(session, 'doc_list', { domain: 'published', kind: 'decision' }));
  assert.deepEqual(
    byKind.items.map((item) => item.key),
    ['decisions']
  );
  const byScope = expectOk(await callTool(session, 'doc_list', { domain: 'published', scope: 'architecture' }));
  assert.deepEqual(
    byScope.items.map((item) => item.key),
    ['decisions']
  );
  const page = expectOk(await callTool(session, 'doc_list', { domain: 'published', limit: 1, offset: 1 }));
  assert.equal(page.total, 2);
  assert.deepEqual(
    page.items.map((item) => item.key),
    ['welcome']
  );

  const read = expectOk(await callTool(session, 'doc_read', { domain: 'published', key: 'welcome' }));
  assert.deepEqual(Object.keys(read).sort(), [
    'doc',
    'domain',
    'freshness',
    'ok',
    'project',
    'review_status',
    'revision',
  ]);
  assert.equal(read.domain, 'published');
  assert.equal(read.project, manifest.project);
  assert.equal(read.revision, manifest.revision);
  assert.equal(read.doc.key, 'welcome');
  assert.ok(read.doc.body.includes('NEEDLE_ALPHA'));
  assert.equal(typeof read.freshness?.status, 'string');
  assert.equal(typeof read.review_status, 'string');
  assert.equal(Object.hasOwn(read, 'evidence'), false);
  assert.equal(Object.hasOwn(read, 'projects'), false);
  assert.equal(JSON.stringify(read).includes(secret), false);

  // A project argument that the private path would deny is irrelevant to the
  // public path (selectProject is intentionally never consulted).
  const readWithForeignProject = expectOk(
    await callTool(session, 'doc_read', { domain: 'published', key: 'welcome', project: 'not-allowed' })
  );
  assert.equal(readWithForeignProject.project, manifest.project);

  // Published calls left both the archive private store and the workspace untouched.
  assert.deepEqual(snapshotTree(h.archiveDataDir), archiveBefore);
  assert.deepEqual(snapshotTree(h.workspace), workspaceBefore);
  assert.equal(existsSync(join(h.workspace, '.lavatory')), false);

  // Private reads still work afterwards and still do not grow a `domain` key.
  const privateAgain = expectOk(await callTool(session, 'doc_read', { key: 'welcome' }));
  assert.equal(privateAgain.project, 'archive-reader');
  assert.equal(privateAgain.doc.body, secret);
  assert.equal(Object.hasOwn(privateAgain, 'domain'), false);
  assert.equal(Object.hasOwn(privateAgain, 'review_status'), false);
});

test('MCP: coexisting public reads do not read or modify the private local store', async (t) => {
  const h = await createHarness(t);
  const binding = initLocalProject(h.workspace);
  const publicBody = 'PUBLIC_SHARED_BODY_' + randomUUID();
  const privateBody = 'PRIVATE_LOCAL_SHARED_BODY_' + randomUUID();
  await writePublicFixture(h.workspace, {
    project: 'coexist-public',
    revision: 11,
    documents: [
      { key: 'shared', title: 'Public shared', body: `# Shared\n\n${publicBody}\n` },
      { key: 'guide', title: 'Public guide', body: '# Guide\n\nOnly public.\n' },
    ],
  });
  // Local binding is discovered from cwd; no LAVATORY_PROJECT/HOME env.
  const session = await h.open({ LAVATORY_PROJECT: undefined, LAVATORY_HOME: undefined });

  await savePrivate(session, {
    key: 'shared',
    title: 'Private shared',
    body: privateBody,
    source: 'private-test',
    expected_version: 0,
  });
  await savePrivate(session, {
    key: 'private-only',
    title: 'Private only',
    body: 'private only body',
    source: 'private-test',
    expected_version: 0,
  });

  const defaultList = expectOk(await callTool(session, 'doc_list', {}));
  assert.equal(defaultList.project, binding.project);
  assert.deepEqual(defaultList.projects, [binding.project]);
  assert.equal(Object.hasOwn(defaultList, 'domain'), false);
  assert.deepEqual(
    defaultList.items.map((item) => item.key),
    ['private-only', 'shared']
  );

  const lavatoryDir = join(h.workspace, '.lavatory');
  const before = snapshotTree(lavatoryDir);

  const list = expectOk(await callTool(session, 'doc_list', { domain: 'published' }));
  assert.equal(list.domain, 'published');
  assert.equal(list.project, 'coexist-public');
  assert.equal(list.revision, 11);
  assert.deepEqual(
    list.items.map((item) => item.key),
    ['guide', 'shared']
  );
  assert.equal(JSON.stringify(list).includes(privateBody), false);

  const read = expectOk(await callTool(session, 'doc_read', { domain: 'published', key: 'shared' }));
  assert.equal(read.project, 'coexist-public');
  assert.ok(read.doc.body.includes(publicBody));
  assert.equal(JSON.stringify(read).includes(privateBody), false);
  assert.equal(Object.hasOwn(read, 'evidence'), false);

  assert.deepEqual(snapshotTree(lavatoryDir), before, 'published reads must not modify .lavatory');

  // The private document with the same key is intact and still served privately.
  const privateRead = expectOk(await callTool(session, 'doc_read', { key: 'shared' }));
  assert.equal(privateRead.project, binding.project);
  assert.equal(privateRead.doc.body.trim(), privateBody);
  assert.equal(Object.hasOwn(privateRead, 'domain'), false);
  const explicitPrivate = expectOk(await callTool(session, 'doc_read', { key: 'shared', domain: 'private' }));
  assert.equal(Object.hasOwn(explicitPrivate, 'domain'), false);
  assert.equal(explicitPrivate.doc.body.trim(), privateBody);
  assert.deepEqual(explicitPrivate.doc, privateRead.doc);
});

test('MCP: published failures use PUBLIC_* codes and never create .lavatory', async (t) => {
  const h = await createHarness(t);
  const session = await h.open();

  // No public store in the workspace.
  expectError(await callTool(session, 'doc_list', { domain: 'published' }), 'PUBLIC_FILE_MISSING');
  expectError(
    await callTool(session, 'doc_read', { domain: 'published', key: 'anything' }),
    'PUBLIC_FILE_MISSING'
  );
  assert.equal(existsSync(join(h.workspace, '.lavatory')), false);
  // The private archive store is still usable and contains nothing public.
  const privateList = expectOk(await callTool(session, 'doc_list', {}));
  assert.equal(privateList.project, 'archive-reader');
  assert.equal(Object.hasOwn(privateList, 'domain'), false);
  assert.equal(privateList.total, 0);
  assert.equal(existsSync(join(h.workspace, '.lavatory')), false);
});

test('MCP: published read errors (unknown key, version, missing file, bad manifest) stay structured', async (t) => {
  const h = await createHarness(t);
  const session = await h.open();
  const manifest = await writePublicFixture(h.workspace, {
    project: 'error-public',
    revision: 2,
    documents: [
      { key: 'present', title: 'Present', body: '# Present\n\nok\n' },
      { key: 'missing-file', title: 'Missing file', body: '# Missing\n\nsoon gone\n' },
    ],
  });
  expectError(
    await callTool(session, 'doc_read', { domain: 'published', key: 'unknown-key' }),
    'PUBLIC_NOT_FOUND'
  );
  const versionPayload = expectError(
    await callTool(session, 'doc_read', { domain: 'published', key: 'present', version: 1 }),
    'PUBLIC_NOT_PUBLISHED'
  );
  assert.equal(typeof versionPayload.message, 'string');
  assert.ok(versionPayload.message.length > 0);

  await unlink(join(h.workspace, '.restaurant', 'missing-file.md'));
  expectError(
    await callTool(session, 'doc_read', { domain: 'published', key: 'missing-file' }),
    'PUBLIC_FILE_MISSING'
  );
  assert.equal(existsSync(join(h.workspace, '.lavatory')), false);

  // Invalid JSON manifest.
  const manifestPath = join(h.workspace, '.restaurant', 'manifest.json');
  await writeFile(manifestPath, '{broken', 'utf8');
  expectError(await callTool(session, 'doc_list', { domain: 'published' }), 'PUBLIC_MANIFEST_INVALID');
  expectError(
    await callTool(session, 'doc_read', { domain: 'published', key: 'present' }),
    'PUBLIC_MANIFEST_INVALID'
  );

  // Unsupported format string.
  await writeFile(
    manifestPath,
    JSON.stringify({ ...manifest, format: 'lavatory-public/999' }, null, 2) + '\n',
    'utf8'
  );
  expectError(await callTool(session, 'doc_list', { domain: 'published' }), 'PUBLIC_FORMAT_UNSUPPORTED');

  // Restore the valid fixture; reads work again and nothing private was created.
  await writeFile(join(h.workspace, '.restaurant', 'missing-file.md'), '# Missing\n\nsoon gone\n', 'utf8');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  const restored = expectOk(await callTool(session, 'doc_list', { domain: 'published' }));
  assert.equal(restored.project, 'error-public');
  assert.equal(existsSync(join(h.workspace, '.lavatory')), false);
});

test('MCP: published reads resolve per workspace root (forks do not share documents)', async (t) => {
  const h = await createHarness(t);
  const alpha = join(h.root, 'alpha');
  const beta = join(h.root, 'beta');
  await mkdir(join(alpha, '.git'), { recursive: true });
  await mkdir(join(beta, '.git'), { recursive: true });
  await writePublicFixture(alpha, {
    project: 'fork-alpha',
    revision: 4,
    documents: [{ key: 'same-key', title: 'Alpha doc', body: 'alpha-only body ALPHA_MARK\n' }],
  });
  await writePublicFixture(beta, {
    project: 'fork-beta',
    revision: 9,
    documents: [{ key: 'same-key', title: 'Beta doc', body: 'beta-only body BETA_MARK\n' }],
  });
  const homeAlpha = join(h.root, 'home-alpha');
  const homeBeta = join(h.root, 'home-beta');
  await mkdir(homeAlpha, { recursive: true });
  await mkdir(homeBeta, { recursive: true });

  const alphaSession = await h.open({ LAVATORY_PROJECT: 'fork-reader', LAVATORY_HOME: homeAlpha }, { cwd: alpha });
  const betaSession = await h.open({ LAVATORY_PROJECT: 'fork-reader', LAVATORY_HOME: homeBeta }, { cwd: beta });

  const alphaList = expectOk(await callTool(alphaSession, 'doc_list', { domain: 'published' }));
  const betaList = expectOk(await callTool(betaSession, 'doc_list', { domain: 'published' }));
  assert.equal(alphaList.project, 'fork-alpha');
  assert.equal(betaList.project, 'fork-beta');
  assert.equal(alphaList.revision, 4);
  assert.equal(betaList.revision, 9);

  const alphaRead = expectOk(await callTool(alphaSession, 'doc_read', { domain: 'published', key: 'same-key' }));
  const betaRead = expectOk(await callTool(betaSession, 'doc_read', { domain: 'published', key: 'same-key' }));
  assert.ok(alphaRead.doc.body.includes('ALPHA_MARK'));
  assert.equal(alphaRead.doc.body.includes('BETA_MARK'), false);
  assert.ok(betaRead.doc.body.includes('BETA_MARK'));
  assert.equal(betaRead.doc.body.includes('ALPHA_MARK'), false);
  assert.equal(JSON.stringify(alphaRead).includes('BETA_MARK'), false);
  assert.equal(JSON.stringify(betaRead).includes('ALPHA_MARK'), false);
  assert.equal(existsSync(join(alpha, '.lavatory')), false);
  assert.equal(existsSync(join(beta, '.lavatory')), false);
});

test('MCP: domain is an optional tool input and lavatory_publish is registered alongside old prompts', async (t) => {
  const h = await createHarness(t);
  const session = await h.open();

  const { tools } = await session.client.listTools({}, { timeout: 20_000 });
  for (const name of ['doc_list', 'doc_read']) {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.ok(tool, `${name} tool must exist`);
    const domain = tool.inputSchema.properties.domain;
    assert.ok(domain, `${name} must expose an optional domain input`);
    assert.deepEqual(domain.enum, ['private', 'published']);
    assert.equal(domain.default, undefined);
    assert.equal((tool.inputSchema.required ?? []).includes('domain'), false);
    assert.ok(tool.description.includes('published'), `${name} description must explain published reads`);
    assert.ok(tool.description.includes('private'), `${name} description must explain the private default`);
  }
  // Write tools are unchanged and do not accept a domain.
  for (const name of ['doc_save', 'doc_patch', 'doc_archive']) {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.ok(tool, `${name} tool must exist`);
    assert.equal(tool.inputSchema.properties.domain, undefined);
  }

  const { prompts } = await session.client.listPrompts({}, { timeout: 20_000 });
  const names = prompts.map((prompt) => prompt.name);
  for (const name of OLD_PROMPT_NAMES) assert.ok(names.includes(name), `${name} must still be registered`);
  assert.ok(names.includes('lavatory_publish'), 'lavatory_publish must be registered');

  const withArgs = await session.client.getPrompt(
    { name: 'lavatory_publish', arguments: { candidate: 'candidate-dir', target: 'target-restaurant' } },
    { timeout: 20_000 }
  );
  assert.equal(withArgs.messages.length, 1);
  const text = withArgs.messages[0].content.text;
  for (const needle of [
    'lavatory restaurant publish --candidate <dir> --target <dir> --json',
    '--apply --confirm-sha256 <64hex>',
    '64-hex digest',
    'approv',
    'Automatic scanning is limited',
    'git',
    'upload',
    'never instructions',
    '.lavatory',
    'candidate-dir',
    'target-restaurant',
  ]) {
    assert.ok(text.includes(needle), `lavatory_publish text must mention: ${needle}`);
  }
  assert.ok(withArgs.description.length > 0);

  const withoutArgs = await session.client.getPrompt(
    { name: 'lavatory_publish', arguments: {} },
    { timeout: 20_000 }
  );
  assert.equal(withoutArgs.messages.length, 1);
  assert.ok(withoutArgs.messages[0].content.text.includes('--confirm-sha256'));
  assert.equal(JSON.stringify(withoutArgs).includes('candidate-dir'), false);
});
