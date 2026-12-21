import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TEST_ROOT = (process.env.LAVATORY_TEST_ROOT || process.env.PROJECT_DOCS_TEST_ROOT)
  ? resolve(process.env.LAVATORY_TEST_ROOT || process.env.PROJECT_DOCS_TEST_ROOT)
  : REPO_ROOT;
const { resolveProject } = await import(
  pathToFileURL(join(TEST_ROOT, 'src', 'core', 'project.mjs')).href
);

const NAMESPACE_RE = /^codex-[0-9a-f]{32}$/;
const LAUNCHER_PATH = join(TEST_ROOT, 'launcher.mjs');
const SERVER_PATH = join(TEST_ROOT, 'server.mjs');

function expectedNamespace(rootPath) {
  const hashInput = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath;
  const hash = createHash('sha256').update(hashInput, 'utf8').digest('hex').slice(0, 32);
  return `codex-${hash}`;
}

function realpathOf(path) {
  return realpathSync.native(path);
}

async function makeTempDir(t, prefix = 'lavatory-launcher-') {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

test('uses an explicit LAVATORY_PROJECT unchanged', async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, '.git'), { recursive: true });
  const nested = join(root, 'nested', 'cwd');
  await mkdir(nested, { recursive: true });

  const computed = resolveProject({ cwd: nested, env: {} });
  assert.equal(computed, expectedNamespace(realpathOf(root)));

  assert.equal(
    resolveProject({ cwd: nested, env: { LAVATORY_PROJECT: 'explicit-project' } }),
    'explicit-project'
  );
  assert.equal(
    resolveProject({ cwd: nested, env: { LAVATORY_PROJECT: 'Mixed.Case_Name' } }),
    'Mixed.Case_Name',
    'explicit value must not be normalized or validated by the resolver'
  );
  assert.equal(resolveProject({ cwd: nested, env: { LAVATORY_PROJECT: '' } }), computed);
  assert.equal(resolveProject({ cwd: nested, env: {} }), computed);
});

test('finds the nearest .git directory from nested cwd values', async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, '.git'), { recursive: true });
  const nested = join(root, 'packages', 'deep', 'app');
  await mkdir(nested, { recursive: true });

  const expected = expectedNamespace(realpathOf(root));
  assert.equal(resolveProject({ cwd: nested, env: {} }), expected);
  assert.equal(resolveProject({ cwd: root, env: {} }), expected);

  const inner = join(root, 'inner-repo');
  await mkdir(join(inner, '.git'), { recursive: true });
  const innerNested = join(inner, 'src', 'feature');
  await mkdir(innerNested, { recursive: true });
  assert.equal(
    resolveProject({ cwd: innerNested, env: {} }),
    expectedNamespace(realpathOf(inner)),
    'a nearer repository must win over an outer repository'
  );
});

test('treats a .git file as a repository marker and keeps nearest-repo precedence', async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, '.git'), { recursive: true });
  const worktree = join(root, 'worktree');
  await mkdir(worktree, { recursive: true });
  await writeFile(join(worktree, '.git'), 'gitdir: ../.git/worktrees/worktree\n', 'utf8');
  const nested = join(worktree, 'src', 'nested');
  await mkdir(nested, { recursive: true });

  assert.equal(
    resolveProject({ cwd: nested, env: {} }),
    expectedNamespace(realpathOf(worktree)),
    'a .git file identifies its containing directory as the project root'
  );
  assert.equal(
    resolveProject({ cwd: root, env: {} }),
    expectedNamespace(realpathOf(root)),
    'the parent repository still resolves to itself'
  );
});

test('falls back to the resolved cwd when no .git exists', async (t) => {
  const root = await makeTempDir(t);
  const nested = join(root, 'plain', 'project');
  await mkdir(nested, { recursive: true });

  const expected = expectedNamespace(realpathOf(nested));
  assert.equal(resolveProject({ cwd: nested, env: {} }), expected);
  assert.equal(resolveProject({ cwd: root, env: {} }), expectedNamespace(realpathOf(root)));
});

test('hashes project root paths with platform-specific casing', async (t) => {
  const root = await makeTempDir(t, 'LAVATORY-LAUNCHER-CASE-');
  const mixedCaseRoot = join(root, 'MixedCaseRoot');
  await mkdir(join(mixedCaseRoot, '.git'), { recursive: true });
  const nested = join(mixedCaseRoot, 'NestedCWD');
  await mkdir(nested, { recursive: true });

  const resolvedRoot = realpathOf(mixedCaseRoot);
  const actual = resolveProject({ cwd: nested, env: {} });
  const originalCaseNamespace =
    'codex-' +
    createHash('sha256').update(resolvedRoot, 'utf8').digest('hex').slice(0, 32);
  const lowerCaseNamespace =
    'codex-' +
    createHash('sha256')
      .update(resolvedRoot.toLowerCase(), 'utf8')
      .digest('hex')
      .slice(0, 32);

  assert.match(actual, NAMESPACE_RE);
  assert.equal(actual, expectedNamespace(resolvedRoot));

  if (process.platform === 'win32') {
    assert.equal(actual, lowerCaseNamespace, 'win32 hashing must use the lowercased path');
    if (resolvedRoot !== resolvedRoot.toLowerCase()) {
      assert.notEqual(actual, originalCaseNamespace, 'win32 hashing must not preserve path case');
    }
  } else {
    assert.equal(actual, originalCaseNamespace, 'non-win32 hashing must preserve path case');
    if (resolvedRoot !== resolvedRoot.toLowerCase()) {
      assert.notEqual(actual, lowerCaseNamespace, 'non-win32 hashing must not lowercase the path');
    }
  }
});

test(
  'isolates real Foo and foo project roots on POSIX',
  { skip: process.platform === 'win32' },
  async (t) => {
  const root = await makeTempDir(t, 'lavatory-launcher-posix-case-');
    const upperRoot = join(root, 'Foo');
    const lowerRoot = join(root, 'foo');
    await mkdir(join(upperRoot, '.git'), { recursive: true });
    await mkdir(join(lowerRoot, '.git'), { recursive: true });
    const upperNested = join(upperRoot, 'Nested');
    const lowerNested = join(lowerRoot, 'Nested');
    await mkdir(upperNested, { recursive: true });
    await mkdir(lowerNested, { recursive: true });

    const upperStat = statSync(upperRoot, { bigint: true });
    const lowerStat = statSync(lowerRoot, { bigint: true });
    if (upperStat.dev === lowerStat.dev && upperStat.ino === lowerStat.ino) {
      t.skip('filesystem is case-insensitive and cannot host distinct Foo/foo roots');
      return;
    }

    const actualUpper = resolveProject({ cwd: upperNested, env: {} });
    const actualLower = resolveProject({ cwd: lowerNested, env: {} });

    assert.equal(actualUpper, expectedNamespace(realpathOf(upperRoot)));
    assert.equal(actualLower, expectedNamespace(realpathOf(lowerRoot)));
    assert.notEqual(actualUpper, actualLower, 'Foo and foo must resolve to distinct namespaces');
  }
);

test('resolves the current repository to the shared codex namespace', () => {
  const expected = expectedNamespace(realpathOf(REPO_ROOT));
  assert.match(expected, NAMESPACE_RE);
  assert.equal(resolveProject({ cwd: REPO_ROOT, env: {} }), expected);
  assert.equal(resolveProject({ cwd: join(REPO_ROOT, 'test'), env: {} }), expected);
});

test('launcher shares its resolved namespace with an explicitly configured server', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lavatory-launcher-e2e-'));
  const projectRoot = join(root, 'ProjectRoot');
  const nestedCwd = join(projectRoot, 'packages', 'app');
  const dataDir = join(root, 'data');
  await mkdir(join(projectRoot, '.git'), { recursive: true });
  await mkdir(nestedCwd, { recursive: true });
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

  async function open(entryPath, env) {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entryPath],
      cwd: nestedCwd,
      env,
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    const client = new Client({ name: 'mcp-agent-lavatory-launcher-tests', version: '0.1.0' });
    await client.connect(transport, { timeout: 20_000 });

    let closePromise;
    const session = {
      client,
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

  try {
    const launcher = await open(LAUNCHER_PATH, { LAVATORY_HOME: dataDir });
    const saved = await launcher.client.callTool(
      {
        name: 'doc_save',
        arguments: {
          key: 'launcher.doc',
          title: '启动器文档',
          body: '通过便携启动器写入的正文',
          source: 'launcher-integration-test',
          expected_version: 0,
        },
      },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(saved.structuredContent?.ok, true, 'launcher must be able to save a document');
    assert.equal(launcher.stderr(), '', 'launcher must not write stdout/stderr noise');
    await launcher.close();

    const project = expectedNamespace(realpathOf(projectRoot));
    const explicit = await open(SERVER_PATH, {
      LAVATORY_PROJECT: project,
      LAVATORY_HOME: dataDir,
    });
    const read = await explicit.client.callTool(
      { name: 'doc_read', arguments: { key: 'launcher.doc' } },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(read.structuredContent?.ok, true, 'server must see docs saved through the launcher');
    assert.equal(read.structuredContent?.doc?.title, '启动器文档');
  } catch (error) {
    const details = sessions
      .map((session) => session.stderr().trim())
      .filter((text) => text.length > 0)
      .join('\n');
    if (details) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\nServer stderr:\n${details}`, {
        cause: error,
      });
    }
    throw error;
  }
});

test('launcher honors an explicit LAVATORY_PROJECT end to end', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lavatory-launcher-explicit-'));
  const projectRoot = join(root, 'ProjectRoot');
  const dataDir = join(root, 'data');
  await mkdir(join(projectRoot, '.git'), { recursive: true });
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

  async function open(entryPath, env) {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entryPath],
      cwd: projectRoot,
      env,
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    const client = new Client({ name: 'mcp-agent-lavatory-launcher-explicit-tests', version: '0.1.0' });
    await client.connect(transport, { timeout: 20_000 });

    let closePromise;
    const session = {
      client,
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

  const explicitProject = 'explicit-launcher-project';
  try {
    const launcher = await open(LAUNCHER_PATH, {
      LAVATORY_PROJECT: explicitProject,
      LAVATORY_HOME: dataDir,
    });
    const saved = await launcher.client.callTool(
      {
        name: 'doc_save',
        arguments: {
          key: 'explicit.doc',
          title: '显式项目',
          body: '通过显式项目名写入',
          source: 'explicit-launcher-test',
          expected_version: 0,
        },
      },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(saved.structuredContent?.ok, true, 'launcher must save under the explicit project');
    assert.equal(launcher.stderr(), '', 'launcher must not write stdout/stderr noise');
    await launcher.close();

    const explicit = await open(SERVER_PATH, {
      LAVATORY_PROJECT: explicitProject,
      LAVATORY_HOME: dataDir,
    });
    const read = await explicit.client.callTool(
      { name: 'doc_read', arguments: { key: 'explicit.doc' } },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(read.structuredContent?.ok, true, 'explicit project must read the saved document');
    assert.equal(read.structuredContent?.doc?.title, '显式项目');
    await explicit.close();

    const auto = await open(LAUNCHER_PATH, { LAVATORY_HOME: dataDir });
    const hidden = await auto.client.callTool(
      { name: 'doc_read', arguments: { key: 'explicit.doc' } },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(hidden.structuredContent?.ok, false, 'the cwd-derived namespace must not see the explicit project');
    assert.equal(hidden.structuredContent?.code, 'NOT_FOUND');
    await auto.close();
  } catch (error) {
    const details = sessions
      .map((session) => session.stderr().trim())
      .filter((text) => text.length > 0)
      .join('\n');
    if (details) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\nServer stderr:\n${details}`, {
        cause: error,
      });
    }
    throw error;
  }
});
