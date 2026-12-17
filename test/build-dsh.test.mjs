import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initLocalProject } from '../local-project.mjs';
import { resolveProject } from '../project.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const BUILD_SCRIPT = path.join(REPO_ROOT, 'build-dsh.mjs');
const LAUNCHER_PATH = path.join(REPO_ROOT, 'launcher.mjs');
const TEMPLATE_DIR = path.join(REPO_ROOT, 'dsh');

function runBuild(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BUILD_SCRIPT, ...args], {
      cwd: REPO_ROOT,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

async function makeTempRoot(t, prefix = 'lavatory-dsh-') {
  const created = await mkdtemp(path.join(tmpdir(), prefix));
  const root = await realpath(created);
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

async function makeProject(root, name = 'target-project') {
  const projectDir = path.join(root, name);
  await mkdir(path.join(projectDir, '.git'), { recursive: true });
  return projectDir;
}

test('generates a single-project bundle with the expected patch and template files', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Target Project');
  const outDir = path.join(root, 'generated bundle');

  const result = await runBuild([projectDir, outDir]);
  assert.equal(result.code, 0, result.stderr);

  const rawPatch = await readFile(path.join(outDir, 'cordis.patch.yml'), 'utf8');
  const patch = JSON.parse(rawPatch);
  assert.ok(Array.isArray(patch));
  assert.equal(patch.length, 1);
  assert.ok(Array.isArray(patch[0].insert));
  assert.equal(patch[0].insert.length, 1);

  const row = patch[0].insert[0];
  assert.equal(row.id, 'mcp-agent-lavatory');
  assert.equal(row.name, '@deepseek-ai/dsh-mcp-client');
  assert.equal(row.config.serverName, 'lavatory_target_project');
  assert.equal(row.config.transport, 'stdio');
  assert.equal(row.config.command, process.execPath);
  assert.deepEqual(row.config.args, [LAUNCHER_PATH]);
  assert.equal(row.config.cwd, path.resolve(projectDir));
  assert.deepEqual(row.config.env, {
    LAVATORY_PROJECT: resolveProject({ cwd: projectDir, env: {} }),
  });
  assert.equal(Object.hasOwn(row.config.env, 'LAVATORY_HOME'), false);
  assert.equal(row.config.failOnStartupError, true);
  assert.equal(row.config.toolCallTimeoutMs, 60000);

  assert.match(result.stdout, new RegExp(`Generated DSH bundle at ${outDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(result.stdout, /serverName: lavatory_target_project/);

  for (const relative of [
    'package.json',
    'README.md',
    'icon.svg',
    'locale/en.json',
    'locale/zh.json',
    'docs/DETAIL.md',
    'docs/DETAIL.zh.md',
    'docs/preview.svg',
  ]) {
    assert.equal(existsSync(path.join(outDir, relative)), true, `${relative} must be copied`);
  }
  const copiedPackage = JSON.parse(await readFile(path.join(outDir, 'package.json'), 'utf8'));
  assert.equal(copiedPackage.name, '@local/mcp-agent-lavatory');
  assert.equal(copiedPackage.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(
    JSON.stringify(copiedPackage.files),
    JSON.stringify(['cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg', 'README.md'])
  );
  assert.equal((await readFile(path.join(TEMPLATE_DIR, 'cordis.patch.yml'), 'utf8')).trim(), '[]');
});

test('rejects invalid arguments and existing output without overwriting it', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const freshOut = path.join(root, 'never-created');

  let result = await runBuild([]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Usage: node build-dsh\.mjs/);

  result = await runBuild([projectDir, freshOut, 'extra']);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Usage: node build-dsh\.mjs/);

  result = await runBuild(['relative-project', freshOut]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Project directory must be an absolute path/);

  result = await runBuild([projectDir, 'relative-output']);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Output directory must be an absolute path/);

  result = await runBuild([path.join(root, 'missing-project'), freshOut]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Project directory does not exist/);
  assert.equal(existsSync(freshOut), false);

  const existingOut = path.join(root, 'existing-output');
  await mkdir(existingOut);
  const sentinel = path.join(existingOut, 'sentinel.txt');
  await writeFile(sentinel, 'keep-me', 'utf8');

  result = await runBuild([projectDir, existingOut]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Output directory already exists/);
  assert.equal(await readFile(sentinel, 'utf8'), 'keep-me');
  assert.deepEqual(await readFile(path.join(TEMPLATE_DIR, 'cordis.patch.yml'), 'utf8'), '[]\n');
});

test('rejects output paths inside the source package or template', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const unique = path.basename(root).replace(/[^a-zA-Z0-9_-]/g, '_');
  const insidePackage = path.join(REPO_ROOT, `build-dsh-test-output-${unique}`);
  const insideTemplate = path.join(TEMPLATE_DIR, `build-dsh-test-output-${unique}`);
  t.after(() => rm(insidePackage, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  t.after(() => rm(insideTemplate, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  let result = await runBuild([projectDir, insidePackage]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /outside the source package directory/);
  assert.equal(existsSync(insidePackage), false);

  result = await runBuild([projectDir, insideTemplate]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /dsh template directory or inside it/);
  assert.equal(existsSync(insideTemplate), false);
  assert.equal((await readFile(path.join(TEMPLATE_DIR, 'cordis.patch.yml'), 'utf8')).trim(), '[]');
});

test('rejects an outside-looking output that reaches the source package through a link', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const linkPath = path.join(root, 'link-to-source');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    await symlink(REPO_ROOT, linkPath, linkType);
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EINVAL'].includes(error?.code)) {
      t.skip(`directory links are unavailable in this environment: ${error.code}`);
      return;
    }
    throw error;
  }

  const leaf = `build-dsh-link-output-${path.basename(root).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const outViaLink = path.join(linkPath, leaf);
  const actualInsideSource = path.join(REPO_ROOT, leaf);
  t.after(() => rm(actualInsideSource, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const result = await runBuild([projectDir, outViaLink]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /outside the source package directory/);
  assert.equal(existsSync(outViaLink), false);
  assert.equal(existsSync(actualInsideSource), false);
});

test('generates a local-project DSH bundle with LAVATORY_ROOT and lav-* project ID', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Local DSH Project');
  const local = initLocalProject(projectDir);
  const outDir = path.join(root, 'generated local dsh bundle');

  const result = await runBuild([projectDir, outDir]);
  assert.equal(result.code, 0, result.stderr);

  const patch = JSON.parse(await readFile(path.join(outDir, 'cordis.patch.yml'), 'utf8'));
  assert.ok(Array.isArray(patch));
  assert.equal(patch.length, 1);
  assert.equal(patch[0].insert.length, 1);

  const row = patch[0].insert[0];
  assert.equal(row.id, 'mcp-agent-lavatory');
  assert.equal(row.config.serverName, 'lavatory_local_dsh_project');
  assert.equal(row.config.cwd, path.resolve(projectDir));
  assert.match(local.project, /^lav-[0-9a-f]{32}$/);
  assert.deepEqual(row.config.env, {
    LAVATORY_ROOT: local.root,
    LAVATORY_PROJECT: local.project,
  });
  assert.equal(Object.hasOwn(row.config.env, 'LAVATORY_HOME'), false);
});
