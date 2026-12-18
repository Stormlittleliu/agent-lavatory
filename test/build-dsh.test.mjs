import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply as applyObserver } from '../dsh-residue-observer/index.js';
import { initLocalProject } from '../local-project.mjs';
import { resolveProject } from '../project.mjs';
import { openResidueStore } from '../residue.mjs';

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

function makeObserverContext() {
  const listeners = new Map();
  const ctx = {
    on(eventName, handler) {
      listeners.set(eventName, handler);
      return () => listeners.delete(eventName);
    },
  };
  return { ctx, listeners };
}

test('generates a single-project bundle with the expected patch and template files', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Target Project');
  const outDir = path.join(root, 'generated bundle');

  const result = await runBuild([projectDir, outDir]);
  assert.equal(result.code, 0, result.stderr);

  const expectedProject = resolveProject({ cwd: projectDir, env: {} });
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
    LAVATORY_PROJECT: expectedProject,
  });
  assert.equal(Object.hasOwn(row.config.env, 'LAVATORY_HOME'), false);
  assert.equal(Object.hasOwn(row.config.env, 'LAVATORY_HISTORY'), false);
  assert.equal(Object.hasOwn(row.config.env, 'LAVATORY_ALLOW_PROJECTS'), false);
  assert.equal(Object.hasOwn(row.config.env, 'LAVATORY_ROOT'), false);
  assert.equal(row.config.failOnStartupError, true);
  assert.equal(row.config.toolCallTimeoutMs, 60000);

  assert.match(
    result.stdout,
    new RegExp(`Generated DSH bundle at ${outDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  );
  assert.match(result.stdout, new RegExp(`project: ${expectedProject}`));
  assert.match(result.stdout, /serverName: lavatory_target_project/);
  assert.match(result.stdout, /history: disabled/);
  assert.match(result.stdout, /capture: disabled/);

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
  assert.equal(copiedPackage.version, '0.7.0');
  assert.equal(copiedPackage.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(
    JSON.stringify(copiedPackage.files),
    JSON.stringify(['cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg', 'README.md']),
  );
  const observerPkg = JSON.parse(
    await readFile(path.join(REPO_ROOT, 'dsh-residue-observer', 'package.json'), 'utf8'),
  );
  assert.equal(observerPkg.version, '0.7.0');
  assert.equal(await readFile(path.join(TEMPLATE_DIR, 'cordis.patch.yml'), 'utf8'), '[]\n');
});

test('supports --enable-history, --enable-capture, --allow-projects, and --data-dir for shared-namespace projects', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Primary DSH Repo');
  const otherProjectDir = await makeProject(root, 'Unrelated DSH Repo');
  const outDir = path.join(root, 'full options bundle');
  const dataDir = path.join(root, 'dsh data');
  const expectedProject = resolveProject({ cwd: projectDir, env: {} });
  const otherProject = resolveProject({ cwd: otherProjectDir, env: {} });
  assert.notEqual(expectedProject, otherProject);

  const result = await runBuild([
    projectDir,
    outDir,
    '--enable-history',
    '--enable-capture',
    '--allow-projects',
    'beta,gamma',
    '--data-dir',
    dataDir,
  ]);
  assert.equal(result.code, 0, result.stderr);

  assert.match(result.stdout, new RegExp(`project: ${expectedProject}`));
  assert.match(result.stdout, /serverName: lavatory_primary_dsh_repo/);
  assert.match(result.stdout, /history: enabled/);
  assert.match(result.stdout, /capture: enabled/);

  const patch = JSON.parse(await readFile(path.join(outDir, 'cordis.patch.yml'), 'utf8'));
  assert.equal(patch.length, 1);
  assert.equal(patch[0].insert.length, 2);

  const mcpRow = patch[0].insert[0];
  assert.equal(mcpRow.id, 'mcp-agent-lavatory');
  assert.deepEqual(mcpRow.config.env, {
    LAVATORY_PROJECT: expectedProject,
    LAVATORY_HISTORY: '1',
    LAVATORY_ALLOW_PROJECTS: 'beta,gamma',
    LAVATORY_HOME: path.resolve(dataDir),
  });

  const observerRow = patch[0].insert[1];
  assert.deepEqual(observerRow, {
    id: 'dsh-residue-observer',
    name: '@local/dsh-residue-observer',
    config: {
      env: {
        LAVATORY_CAPTURE_PROJECTS: `${expectedProject},beta,gamma`,
        LAVATORY_HOME: path.resolve(dataDir),
      },
    },
  });
  assert.equal(Object.hasOwn(observerRow.config.env, 'LAVATORY_PROJECT'), false);
  assert.equal(Object.hasOwn(observerRow.config.env, 'LAVATORY_ROOT'), false);

  const { ctx, listeners } = makeObserverContext();
  const dispose = applyObserver(ctx, observerRow.config);
  t.after(() => dispose());

  assert.deepEqual([...listeners.keys()], ['session/event']);
  const handler = listeners.get('session/event');

  handler(
    { id: 'dsh-shared-session', header: { id: 'dsh-shared-session', cwd: projectDir } },
    {
      type: 'user/message',
      seq: 1,
      time: 1797420000001,
      data: { turn: 1, step: 0, source: { kind: 'user' }, content: [{ type: 'text', text: 'capture me' }] },
    },
  );
  handler(
    { id: 'dsh-unrelated-session', header: { id: 'dsh-unrelated-session', cwd: otherProjectDir } },
    {
      type: 'user/message',
      seq: 1,
      time: 1797420000002,
      data: { turn: 1, step: 0, source: { kind: 'user' }, content: [{ type: 'text', text: 'skip me' }] },
    },
  );
  dispose();

  const store = openResidueStore({ dataDir });
  try {
    const allowedSessions = store.listSessions({ host: 'dsh', project: expectedProject });
    assert.equal(allowedSessions.length, 1);
    assert.equal(allowedSessions[0].session_id, 'dsh-shared-session');
    assert.equal(store.listSessions({ host: 'dsh', project: otherProject }).length, 0);
  } finally {
    store.close();
  }
  assert.equal(existsSync(path.join(dataDir, 'residue-capture-errors.jsonl')), false);

  // Without --data-dir or --allow-projects, observer env omits LAVATORY_HOME and LAVATORY_ROOT
  const minimalCaptureOut = path.join(root, 'minimal-capture');
  const minimalRes = await runBuild([projectDir, minimalCaptureOut, '--enable-capture']);
  assert.equal(minimalRes.code, 0, minimalRes.stderr);
  const minimalPatch = JSON.parse(await readFile(path.join(minimalCaptureOut, 'cordis.patch.yml'), 'utf8'));
  assert.equal(minimalPatch[0].insert.length, 2);
  assert.deepEqual(minimalPatch[0].insert[1], {
    id: 'dsh-residue-observer',
    name: '@local/dsh-residue-observer',
    config: {
      env: {
        LAVATORY_CAPTURE_PROJECTS: expectedProject,
      },
    },
  });
});

test('supports --flag=value syntax and deduplicates allow-projects across MCP and observer envs', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'eq-project');
  const outDir = path.join(root, 'eq-out');
  const dataDir = path.join(root, 'eq-data');
  const resolvedProject = resolveProject({ cwd: projectDir, env: {} });

  const result = await runBuild([
    projectDir,
    outDir,
    '--enable-capture',
    `--allow-projects=${resolvedProject},beta,gamma,beta`,
    `--data-dir=${dataDir}`,
  ]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /history: disabled/);
  assert.match(result.stdout, /capture: enabled/);

  const patch = JSON.parse(await readFile(path.join(outDir, 'cordis.patch.yml'), 'utf8'));
  assert.equal(patch[0].insert.length, 2);
  assert.deepEqual(patch[0].insert[0].config.env, {
    LAVATORY_PROJECT: resolvedProject,
    LAVATORY_ALLOW_PROJECTS: `${resolvedProject},beta,gamma`,
    LAVATORY_HOME: path.resolve(dataDir),
  });
  assert.deepEqual(patch[0].insert[1].config.env, {
    LAVATORY_CAPTURE_PROJECTS: `${resolvedProject},beta,gamma`,
    LAVATORY_HOME: path.resolve(dataDir),
  });
});

test('rejects invalid arguments, unknown/duplicate flags, missing values, and existing output without overwriting', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const freshOut = path.join(root, 'never-created');
  const fileAsProject = path.join(root, 'not-a-dir.txt');
  await writeFile(fileAsProject, 'file', 'utf8');

  const cases = [
    { args: [], pattern: /Usage: node build-dsh\.mjs/ },
    { args: [projectDir], pattern: /Usage: node build-dsh\.mjs/ },
    { args: [projectDir, freshOut, 'extra'], pattern: /Usage: node build-dsh\.mjs/ },
    { args: [projectDir, freshOut, '--unknown'], pattern: /Unknown option: --unknown/ },
    { args: [projectDir, freshOut, '--unknown=1'], pattern: /Unknown option: --unknown/ },
    { args: [projectDir, freshOut, '-x'], pattern: /Unknown option: -x/ },
    { args: [projectDir, freshOut, '--enable-history=1'], pattern: /does not accept a value/ },
    { args: [projectDir, freshOut, '--enable-capture=true'], pattern: /does not accept a value/ },
    {
      args: [projectDir, freshOut, '--enable-history', '--enable-history'],
      pattern: /Duplicate option: --enable-history/,
    },
    {
      args: [projectDir, freshOut, '--enable-capture', '--enable-capture'],
      pattern: /Duplicate option: --enable-capture/,
    },
    {
      args: [projectDir, freshOut, '--allow-projects', 'alpha', '--allow-projects=beta'],
      pattern: /Duplicate option: --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--data-dir', path.join(root, 'd1'), `--data-dir=${path.join(root, 'd2')}`],
      pattern: /Duplicate option: --data-dir/,
    },
    { args: [projectDir, freshOut, '--data-dir'], pattern: /Missing value for --data-dir/ },
    { args: [projectDir, freshOut, '--data-dir='], pattern: /Missing value for --data-dir/ },
    { args: [projectDir, freshOut, '--allow-projects'], pattern: /Missing value for --allow-projects/ },
    { args: [projectDir, freshOut, '--allow-projects='], pattern: /Missing value for --allow-projects/ },
    {
      args: [projectDir, freshOut, '--allow-projects', '--enable-history'],
      pattern: /Missing value for --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--allow-projects', 'beta,'],
      pattern: /Invalid project ID in --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--allow-projects', 'UPPER'],
      pattern: /Invalid project ID in --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--allow-projects=-bad'],
      pattern: /Invalid project ID in --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--data-dir', 'relative-data'],
      pattern: /Data directory must be an absolute path/,
    },
    { args: ['relative-project', freshOut], pattern: /Project directory must be an absolute path/ },
    { args: [projectDir, 'relative-output'], pattern: /Output directory must be an absolute path/ },
    {
      args: [path.join(root, 'missing-project'), freshOut],
      pattern: /Project directory does not exist/,
    },
    { args: [fileAsProject, freshOut], pattern: /Project directory is not a directory/ },
  ];

  for (const { args, pattern } of cases) {
    const result = await runBuild(args);
    assert.notEqual(result.code, 0, `expected failure for args: ${args.join(' ')}`);
    assert.match(result.stderr, pattern, `unexpected stderr for args: ${args.join(' ')}`);
    assert.equal(existsSync(freshOut), false);
  }

  const existingOut = path.join(root, 'existing-output');
  await mkdir(existingOut);
  const sentinel = path.join(existingOut, 'sentinel.txt');
  await writeFile(sentinel, 'keep-me', 'utf8');

  const result = await runBuild([projectDir, existingOut]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Output directory already exists/);
  assert.equal(await readFile(sentinel, 'utf8'), 'keep-me');
  assert.equal(await readFile(path.join(TEMPLATE_DIR, 'cordis.patch.yml'), 'utf8'), '[]\n');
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
  assert.equal(await readFile(path.join(TEMPLATE_DIR, 'cordis.patch.yml'), 'utf8'), '[]\n');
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

  assert.match(result.stdout, /mode: local/);
  assert.match(result.stdout, new RegExp(`root: ${local.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(result.stdout, new RegExp(`project: ${local.project}`));
  assert.match(result.stdout, /serverName: lavatory_local_dsh_project/);
  assert.match(result.stdout, /history: disabled/);
  assert.match(result.stdout, /capture: disabled/);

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

test('local .lavatory project with --enable-capture wires observerInsert and dual-writes residue while denying unrelated workspaces', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Local Capture DSH');
  const otherGitDir = await makeProject(root, 'Other Git Repo');
  const otherLocalDir = await makeProject(root, 'Other Local Repo');
  const local = initLocalProject(projectDir);
  const otherLocal = initLocalProject(otherLocalDir);
  const outDir = path.join(root, 'local capture dsh bundle');
  const archiveDir = path.join(root, 'archive data');

  const result = await runBuild([
    projectDir,
    outDir,
    '--enable-history',
    '--enable-capture',
    '--allow-projects',
    'extra-proj',
    '--data-dir',
    archiveDir,
  ]);
  assert.equal(result.code, 0, result.stderr);

  assert.match(result.stdout, /mode: local/);
  assert.match(result.stdout, new RegExp(`project: ${local.project}`));
  assert.match(result.stdout, /history: enabled/);
  assert.match(result.stdout, /capture: enabled/);

  const patch = JSON.parse(await readFile(path.join(outDir, 'cordis.patch.yml'), 'utf8'));
  assert.equal(patch.length, 1);
  assert.equal(patch[0].insert.length, 2);

  const mcpRow = patch[0].insert[0];
  assert.deepEqual(mcpRow.config.env, {
    LAVATORY_ROOT: local.root,
    LAVATORY_PROJECT: local.project,
    LAVATORY_HISTORY: '1',
    LAVATORY_ALLOW_PROJECTS: 'extra-proj',
    LAVATORY_HOME: path.resolve(archiveDir),
  });

  const observerInsert = patch[0].insert[1];
  assert.deepEqual(observerInsert, {
    id: 'dsh-residue-observer',
    name: '@local/dsh-residue-observer',
    config: {
      env: {
        LAVATORY_CAPTURE_PROJECTS: `${local.project},extra-proj`,
        LAVATORY_ROOT: local.root,
        LAVATORY_HOME: path.resolve(archiveDir),
      },
    },
  });
  assert.equal(Object.hasOwn(observerInsert.config.env, 'LAVATORY_PROJECT'), false);

  const { ctx, listeners } = makeObserverContext();
  const dispose = applyObserver(ctx, observerInsert.config);
  t.after(() => dispose());

  assert.deepEqual([...listeners.keys()], ['session/event']);
  const handler = listeners.get('session/event');
  const sessionId = 'dsh-local-dual-write';

  handler(
    { id: sessionId, header: { id: sessionId, cwd: projectDir } },
    {
      type: 'user/message',
      seq: 1,
      time: 1797420000010,
      data: {
        turn: 1,
        step: 0,
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'inspect local dsh residue' }],
      },
    },
  );
  handler(
    { id: sessionId, header: { id: sessionId, cwd: projectDir } },
    {
      type: 'tool/call',
      seq: 2,
      time: 1797420000011,
      data: {
        turn: 1,
        step: 1,
        callId: 'call-dsh-1',
        name: 'doc_list',
        arguments: '{}',
      },
    },
  );
  handler(
    { id: 'unrelated-git-session', header: { id: 'unrelated-git-session', cwd: otherGitDir } },
    {
      type: 'user/message',
      seq: 1,
      time: 1797420000012,
      data: {
        turn: 1,
        step: 0,
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'must not capture git' }],
      },
    },
  );
  handler(
    { id: 'unrelated-local-session', header: { id: 'unrelated-local-session', cwd: otherLocalDir } },
    {
      type: 'user/message',
      seq: 1,
      time: 1797420000013,
      data: {
        turn: 1,
        step: 0,
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'must not capture other local' }],
      },
    },
  );
  dispose();

  const archiveDb = path.join(archiveDir, 'residue.sqlite');
  const localDb = path.join(projectDir, '.lavatory', 'local', 'residue.sqlite');
  const otherLocalDb = path.join(otherLocal.dataDir, 'residue.sqlite');
  assert.equal(existsSync(archiveDb), true, 'archive residue.sqlite must exist');
  assert.equal(existsSync(localDb), true, 'project local residue.sqlite must exist');
  assert.equal(existsSync(otherLocalDb), false, 'unrelated local residue.sqlite must not be created');
  assert.equal(existsSync(path.join(archiveDir, 'residue-capture-errors.jsonl')), false);

  for (const dir of [archiveDir, path.join(projectDir, '.lavatory', 'local')]) {
    const store = openResidueStore({ dataDir: dir });
    try {
      const sessions = store.listSessions({ host: 'dsh' });
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0].project, local.project);
      assert.equal(sessions[0].session_id, sessionId);
      assert.equal(sessions[0].event_count, 2);

      const events = store.readSession({
        host: 'dsh',
        session_id: sessionId,
        project: local.project,
      });
      assert.equal(events.length, 2);
      assert.equal(events[0].event_type, 'user/message');
      assert.equal(events[0].payload.content[0].text, 'inspect local dsh residue');
      assert.equal(events[1].event_type, 'tool/call');
      assert.equal(events[1].payload.name, 'doc_list');
    } finally {
      store.close();
    }
  }

  // Local project with --enable-capture and no --data-dir sets LAVATORY_ROOT without LAVATORY_HOME
  const noDataOut = path.join(root, 'local-capture-no-data');
  const noDataRes = await runBuild([projectDir, noDataOut, '--enable-capture']);
  assert.equal(noDataRes.code, 0, noDataRes.stderr);
  const noDataPatch = JSON.parse(await readFile(path.join(noDataOut, 'cordis.patch.yml'), 'utf8'));
  assert.deepEqual(noDataPatch[0].insert[1], {
    id: 'dsh-residue-observer',
    name: '@local/dsh-residue-observer',
    config: {
      env: {
        LAVATORY_CAPTURE_PROJECTS: local.project,
        LAVATORY_ROOT: local.root,
      },
    },
  });
});
