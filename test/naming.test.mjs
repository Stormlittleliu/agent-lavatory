import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const LAUNCHER_PATH = join(REPO_ROOT, 'launcher.mjs');
const { preferredEnvValue, resolveDefaultDataDir, resolveProject } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'core', 'project.mjs')).href
);

async function makeTempDir(t, prefix = 'lavatory-naming-') {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

function cleanEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  return { ...env, ...overrides };
}

async function openLauncher(cwd, env) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [LAUNCHER_PATH],
    cwd,
    env,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'lavatory-naming-tests', version: '0.2.0' });
  await client.connect(transport, { timeout: 20_000 });
  return client;
}

test('prefers LAVATORY_* environment names while keeping legacy aliases', () => {
  assert.equal(
    preferredEnvValue(
      { LAVATORY_PROJECT: 'new-project', PROJECT_DOCS_PROJECT: 'old-project' },
      'LAVATORY_PROJECT',
      'PROJECT_DOCS_PROJECT'
    ),
    'new-project'
  );
  assert.equal(
    preferredEnvValue(
      { LAVATORY_PROJECT: '', PROJECT_DOCS_PROJECT: 'old-project' },
      'LAVATORY_PROJECT',
      'PROJECT_DOCS_PROJECT'
    ),
    'old-project'
  );
  assert.equal(
    preferredEnvValue(
      { PROJECT_DOCS_PROJECT: 'old-project' },
      'LAVATORY_PROJECT',
      'PROJECT_DOCS_PROJECT'
    ),
    'old-project'
  );
  assert.equal(
    preferredEnvValue({ LAVATORY_PROJECT: '', PROJECT_DOCS_PROJECT: '' }, 'LAVATORY_PROJECT', 'PROJECT_DOCS_PROJECT'),
    undefined
  );
});

test('resolveProject accepts canonical and legacy explicit project names', async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, '.git'), { recursive: true });
  const nested = join(root, 'nested', 'cwd');
  await mkdir(nested, { recursive: true });

  assert.equal(resolveProject({ cwd: nested, env: { LAVATORY_PROJECT: 'new-project' } }), 'new-project');
  assert.equal(
    resolveProject({ cwd: nested, env: { PROJECT_DOCS_PROJECT: 'legacy-project' } }),
    'legacy-project'
  );
  assert.equal(
    resolveProject({
      cwd: nested,
      env: { LAVATORY_PROJECT: 'new-project', PROJECT_DOCS_PROJECT: 'legacy-project' },
    }),
    'new-project'
  );
  assert.match(resolveProject({ cwd: nested, env: {} }), /^codex-[0-9a-f]{32}$/);
});

test('default data directory uses the new name unless only the legacy database exists', async (t) => {
  const home = await makeTempDir(t);
  const preferred = join(home, '.mcp-agent-lavatory');
  const legacy = join(home, '.project-docs-mcp');

  assert.equal(resolveDefaultDataDir({ home, exists: existsSync }), preferred);

  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, 'docs.sqlite'), '');
  assert.equal(resolveDefaultDataDir({ home, exists: existsSync }), legacy);

  await mkdir(preferred, { recursive: true });
  await writeFile(join(preferred, 'docs.sqlite'), '');
  assert.equal(resolveDefaultDataDir({ home, exists: existsSync }), preferred);
});

test('launcher derives the shared namespace when no project is configured', async (t) => {
  const root = await makeTempDir(t, 'lavatory-naming-launcher-');
  const projectRoot = join(root, 'project');
  const dataDir = join(root, 'data');
  await mkdir(join(projectRoot, '.git'), { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const client = await openLauncher(projectRoot, cleanEnv({ LAVATORY_HOME: dataDir }));
  try {
    const result = await client.callTool({ name: 'doc_list', arguments: {} });
    assert.equal(result.structuredContent?.ok, true);
    assert.equal(result.structuredContent.project, resolveProject({ cwd: projectRoot, env: {} }));
  } finally {
    await client.close();
  }
});

test('launcher forwards canonical project preference and legacy fallback', async (t) => {
  const root = await makeTempDir(t, 'lavatory-naming-env-');
  const projectRoot = join(root, 'project');
  const dataDir = join(root, 'data');
  await mkdir(join(projectRoot, '.git'), { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const preferredClient = await openLauncher(
    projectRoot,
    cleanEnv({
      LAVATORY_HOME: dataDir,
      LAVATORY_PROJECT: 'new-project',
      PROJECT_DOCS_PROJECT: 'legacy-project',
    })
  );
  try {
    const result = await preferredClient.callTool({ name: 'doc_list', arguments: {} });
    assert.equal(result.structuredContent?.ok, true);
    assert.equal(result.structuredContent.project, 'new-project');
  } finally {
    await preferredClient.close();
  }

  const legacyClient = await openLauncher(
    projectRoot,
    cleanEnv({ LAVATORY_HOME: dataDir, PROJECT_DOCS_PROJECT: 'legacy-project' })
  );
  try {
    const result = await legacyClient.callTool({ name: 'doc_list', arguments: {} });
    assert.equal(result.structuredContent?.ok, true);
    assert.equal(result.structuredContent.project, 'legacy-project');
  } finally {
    await legacyClient.close();
  }
});
