import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initLocalProject } from '../src/core/local-project.mjs';
import { resolveProject } from '../src/core/project.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const BUILD_SCRIPT = path.join(REPO_ROOT, 'build-antigravity.mjs');
const LAUNCHER_PATH = path.join(REPO_ROOT, 'launcher.mjs');
const HOOK_SCRIPT_PATH = path.join(REPO_ROOT, 'antigravity-residue-hook.mjs');
const TEMPLATE_DIR = path.join(REPO_ROOT, 'antigravity');

const ALLOWED_PLUGIN_KEYS = new Set([
  'name',
  'displayName',
  'version',
  'description',
  'logo',
  'suggestedPrompts',
]);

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

function cleanHookEnv(extra = {}) {
  const env = { ...process.env };
  delete env.LAVATORY_HOME;
  delete env.PROJECT_DOCS_HOME;
  delete env.LAVATORY_ROOT;
  delete env.LAVATORY_PROJECT;
  delete env.PROJECT_DOCS_PROJECT;
  delete env.LAVATORY_CAPTURE_PROJECTS;
  delete env.LAVATORY_HISTORY;
  delete env.LAVATORY_ALLOW_PROJECTS;
  return { ...env, ...extra };
}

function runShellHookCommand(command, { cwd, env, stdinText }) {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === 'win32';
    const child = isWin
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
          cwd,
          env,
          windowsVerbatimArguments: true,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      : spawn('/bin/sh', ['-c', command], {
          cwd,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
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
    child.stdin.end(stdinText, 'utf8');
  });
}

async function makeTempRoot(t, prefix = 'lavatory-ag-') {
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

function assertHooksSchema(hooksJson, pluginName) {
  const expectedTopKey = `${pluginName}-residue`;
  assert.deepEqual(Object.keys(hooksJson), [expectedTopKey]);

  const hookConfig = hooksJson[expectedTopKey];
  const expectedCommand = `"${process.execPath}" "./hooks/capture.mjs"`;
  assert.deepEqual(Object.keys(hookConfig).sort(), [
    'PostInvocation',
    'PostToolUse',
    'PreInvocation',
    'PreToolUse',
    'SessionStart',
    'Stop',
  ]);

  for (const eventName of ['SessionStart', 'PreInvocation', 'PostInvocation', 'Stop']) {
    assert.deepEqual(hookConfig[eventName], [
      {
        type: 'command',
        command: expectedCommand,
        timeout: 10,
      },
    ]);
  }

  for (const eventName of ['PreToolUse', 'PostToolUse']) {
    assert.deepEqual(hookConfig[eventName], [
      {
        matcher: '*',
        hooks: [
          {
            type: 'command',
            command: expectedCommand,
            timeout: 10,
          },
        ],
      },
    ]);
  }

  return expectedCommand;
}

test('default generation copies template, writes valid configs, and keeps capture disabled by default', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Target Project');
  const outDir = path.join(root, 'generated plugin');
  const isolatedDataDir = path.join(root, 'isolated-data');

  const result = await runBuild([projectDir, outDir]);
  assert.equal(result.code, 0, result.stderr);

  const expectedProject = resolveProject({ cwd: projectDir, env: {} });
  const escapedOutDir = outDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(result.stdout, new RegExp(`Generated Antigravity plugin at ${escapedOutDir}`));
  assert.match(result.stdout, new RegExp(`project: ${expectedProject}`));
  assert.match(result.stdout, /plugin: mcp-agent-lavatory/);
  assert.match(result.stdout, /history: disabled/);
  assert.match(result.stdout, /capture: disabled/);

  for (const relative of [
    'plugin.json',
    'assets/logo.svg',
    'rules/AGENTS.md',
    'skills/lavatory-workflow/SKILL.md',
    'README.md',
    'mcp_config.json',
    'hooks.json',
    'hooks/capture.mjs',
  ]) {
    assert.equal(existsSync(path.join(outDir, relative)), true, `${relative} must exist`);
  }

  const pluginJson = JSON.parse(await readFile(path.join(outDir, 'plugin.json'), 'utf8'));
  assert.equal(pluginJson.name, 'mcp-agent-lavatory');
  for (const key of Object.keys(pluginJson)) {
    assert.equal(ALLOWED_PLUGIN_KEYS.has(key), true, `unexpected plugin.json key: ${key}`);
  }

  const copiedRules = await readFile(path.join(outDir, 'rules', 'AGENTS.md'), 'utf8');
  assert.equal(copiedRules.includes('NEGATIVE_UNANCHORED'), true);
  assert.equal(copiedRules.includes('freshness_status'), true);
  assert.equal(copiedRules.includes('recheck'), true);

  const copiedSkill = await readFile(
    path.join(outDir, 'skills', 'lavatory-workflow', 'SKILL.md'),
    'utf8',
  );
  assert.equal(copiedSkill.includes('NEGATIVE_UNANCHORED'), true);
  assert.equal(copiedSkill.includes('lavatory_explore'), true);
  assert.equal(copiedSkill.includes('lavatory anchor'), true);

  const mcpConfig = JSON.parse(await readFile(path.join(outDir, 'mcp_config.json'), 'utf8'));
  assert.deepEqual(mcpConfig, {
    mcpServers: {
      'mcp-agent-lavatory': {
        command: process.execPath,
        args: [LAUNCHER_PATH],
        env: {
          LAVATORY_PROJECT: expectedProject,
        },
      },
    },
  });
  assert.equal(Object.hasOwn(mcpConfig.mcpServers['mcp-agent-lavatory'].env, 'LAVATORY_HOME'), false);
  assert.equal(Object.hasOwn(mcpConfig.mcpServers['mcp-agent-lavatory'].env, 'LAVATORY_HISTORY'), false);
  assert.equal(
    Object.hasOwn(mcpConfig.mcpServers['mcp-agent-lavatory'].env, 'LAVATORY_ALLOW_PROJECTS'),
    false,
  );

  const hooksJson = JSON.parse(await readFile(path.join(outDir, 'hooks.json'), 'utf8'));
  const hookCommand = assertHooksSchema(hooksJson, 'mcp-agent-lavatory');

  const captureWrapper = await readFile(path.join(outDir, 'hooks', 'capture.mjs'), 'utf8');
  assert.equal(captureWrapper.includes('\r\n'), false, 'hooks/capture.mjs must use LF');
  assert.equal(captureWrapper.endsWith('\n'), true, 'hooks/capture.mjs must end with newline');
  assert.equal(captureWrapper.includes(pathToFileURL(HOOK_SCRIPT_PATH).href), true);
  assert.equal(captureWrapper.includes('LAVATORY_PROJECT'), false);
  assert.equal(captureWrapper.includes('LAVATORY_CAPTURE_PROJECTS'), false);
  assert.equal(captureWrapper.includes('LAVATORY_HOME'), false);

  const hookRun = await runShellHookCommand(hookCommand, {
    cwd: outDir,
    env: cleanHookEnv({ LAVATORY_HOME: isolatedDataDir }),
    stdinText: JSON.stringify({
      hookEventName: 'PreInvocation',
      conversationId: 'conv-default-disabled',
      invocationNum: 0,
      lastUserInput: 'hello',
      cwd: projectDir,
    }),
  });
  assert.equal(hookRun.code, 0, hookRun.stderr);
  assert.equal(hookRun.stdout, '{}\n');
  assert.equal(
    existsSync(path.join(isolatedDataDir, 'residue.sqlite')),
    false,
    'default build must not open or create residue.sqlite',
  );
  assert.equal(existsSync(path.join(isolatedDataDir, 'capture-errors.jsonl')), false);
});

test('full options bundle executes hooks via real shell and enforces strict multi-workspace capture gate', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Primary Repo');
  const otherProjectDir = await makeProject(root, 'Unrelated Repo');
  const outDir = path.join(root, 'custom plugin out');
  const tempDataDir = path.join(root, 'lavatory data');

  const result = await runBuild([
    projectDir,
    outDir,
    '--enable-history',
    '--enable-capture',
    '--allow-projects',
    'beta',
    '--data-dir',
    tempDataDir,
    '--plugin-name',
    'custom-lav',
  ]);
  assert.equal(result.code, 0, result.stderr);

  const expectedProject = resolveProject({ cwd: projectDir, env: {} });
  const otherProject = resolveProject({ cwd: otherProjectDir, env: {} });
  assert.notEqual(expectedProject, otherProject);

  assert.match(result.stdout, /plugin: custom-lav/);
  assert.match(result.stdout, /history: enabled/);
  assert.match(result.stdout, /capture: enabled/);

  const pluginJson = JSON.parse(await readFile(path.join(outDir, 'plugin.json'), 'utf8'));
  assert.equal(pluginJson.name, 'custom-lav');
  assert.equal(pluginJson.displayName, 'MCP Agent Lavatory');
  for (const key of Object.keys(pluginJson)) {
    assert.equal(ALLOWED_PLUGIN_KEYS.has(key), true, `unexpected plugin.json key: ${key}`);
  }

  // Template plugin.json must remain untouched
  const templatePluginJson = JSON.parse(
    await readFile(path.join(TEMPLATE_DIR, 'plugin.json'), 'utf8'),
  );
  assert.equal(templatePluginJson.name, 'mcp-agent-lavatory');

  const mcpConfig = JSON.parse(await readFile(path.join(outDir, 'mcp_config.json'), 'utf8'));
  assert.deepEqual(mcpConfig, {
    mcpServers: {
      'custom-lav': {
        command: process.execPath,
        args: [LAUNCHER_PATH],
        env: {
          LAVATORY_PROJECT: expectedProject,
          LAVATORY_HISTORY: '1',
          LAVATORY_ALLOW_PROJECTS: 'beta',
          LAVATORY_HOME: path.resolve(tempDataDir),
        },
      },
    },
  });

  const hooksJson = JSON.parse(await readFile(path.join(outDir, 'hooks.json'), 'utf8'));
  const hookCommand = assertHooksSchema(hooksJson, 'custom-lav');

  const captureWrapper = await readFile(path.join(outDir, 'hooks', 'capture.mjs'), 'utf8');
  assert.equal(captureWrapper.includes('\r\n'), false);
  assert.equal(captureWrapper.endsWith('\n'), true);
  assert.equal(captureWrapper.includes('LAVATORY_PROJECT'), false);

  const childEnv = cleanHookEnv();
  const sessionId = 'conv-shell-e2e';

  const preInvRun = await runShellHookCommand(hookCommand, {
    cwd: outDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hookEventName: 'PreInvocation',
      conversationId: sessionId,
      invocationNum: 0,
      initialNumSteps: 0,
      lastUserInput: 'check project docs',
      cwd: projectDir,
    }),
  });
  assert.equal(preInvRun.code, 0, preInvRun.stderr);
  assert.equal(preInvRun.stdout, '{}\n');

  const preToolRun = await runShellHookCommand(hookCommand, {
    cwd: outDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hookEventName: 'PreToolUse',
      conversationId: sessionId,
      stepIdx: 1,
      toolCall: { id: 'call-1', name: 'doc_list', args: {} },
      cwd: projectDir,
    }),
  });
  assert.equal(preToolRun.code, 0, preToolRun.stderr);
  assert.equal(preToolRun.stdout, '{"decision":"allow"}\n');

  const otherRepoRun = await runShellHookCommand(hookCommand, {
    cwd: outDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hookEventName: 'PreToolUse',
      conversationId: 'conv-other-workspace',
      stepIdx: 0,
      toolCall: { id: 'call-other', name: 'read_file', args: { path: 'README.md' } },
      cwd: otherProjectDir,
    }),
  });
  assert.equal(otherRepoRun.code, 0, otherRepoRun.stderr);
  assert.equal(otherRepoRun.stdout, '{"decision":"allow"}\n');

  assert.equal(existsSync(path.join(tempDataDir, 'residue.sqlite')), true);
  assert.equal(existsSync(path.join(tempDataDir, 'capture-errors.jsonl')), false);

  const store = openResidueStore({ dataDir: tempDataDir });
  try {
    const allSessions = store.listSessions({ host: 'antigravity' });
    assert.equal(allSessions.length, 1);
    assert.equal(allSessions[0].project, expectedProject);
    assert.equal(allSessions[0].session_id, sessionId);
    assert.equal(allSessions[0].event_count, 2);

    const otherSessions = store.listSessions({ host: 'antigravity', project: otherProject });
    assert.equal(otherSessions.length, 0);

    const events = store.readSession({
      host: 'antigravity',
      session_id: sessionId,
      project: expectedProject,
    });
    assert.equal(events.length, 2);
    assert.equal(events[0].event_type, 'PreInvocation');
    assert.equal(events[0].payload.lastUserInput, 'check project docs');
    assert.equal(events[1].event_type, 'PreToolUse');
    assert.equal(events[1].payload.toolCall.name, 'doc_list');
  } finally {
    store.close();
  }
});

test('supports --flag=value syntax and deduplicates allow-projects in capture CSV', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'eq-project');
  const outDir = path.join(root, 'eq-out');
  const dataDir = path.join(root, 'eq-data');
  const resolvedProject = resolveProject({ cwd: projectDir, env: {} });

  const result = await runBuild([
    projectDir,
    outDir,
    '--enable-capture',
    `--allow-projects=${resolvedProject},beta,gamma`,
    `--data-dir=${dataDir}`,
    '--plugin-name=eq-plugin',
  ]);
  assert.equal(result.code, 0, result.stderr);

  const mcpConfig = JSON.parse(await readFile(path.join(outDir, 'mcp_config.json'), 'utf8'));
  assert.equal(
    mcpConfig.mcpServers['eq-plugin'].env.LAVATORY_ALLOW_PROJECTS,
    `${resolvedProject},beta,gamma`,
  );
  assert.equal(mcpConfig.mcpServers['eq-plugin'].env.LAVATORY_HOME, path.resolve(dataDir));
  assert.equal(
    Object.hasOwn(mcpConfig.mcpServers['eq-plugin'].env, 'LAVATORY_HISTORY'),
    false,
  );

  const captureWrapper = await readFile(path.join(outDir, 'hooks', 'capture.mjs'), 'utf8');
  assert.equal(
    captureWrapper.includes(
      `env.LAVATORY_CAPTURE_PROJECTS = ${JSON.stringify(`${resolvedProject},beta,gamma`)};`,
    ),
    true,
  );
});

test('rejects invalid arguments, unknown/duplicate flags, missing values, and existing output', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const freshOut = path.join(root, 'never-created');
  const fileAsProject = path.join(root, 'not-a-dir.txt');
  await writeFile(fileAsProject, 'file', 'utf8');

  const cases = [
    { args: [], pattern: /Usage: node build-antigravity\.mjs/ },
    { args: [projectDir], pattern: /Usage: node build-antigravity\.mjs/ },
    { args: [projectDir, freshOut, 'extra'], pattern: /Usage: node build-antigravity\.mjs/ },
    { args: [projectDir, freshOut, '--unknown'], pattern: /Unknown option: --unknown/ },
    { args: [projectDir, freshOut, '-x'], pattern: /Unknown option: -x/ },
    { args: [projectDir, freshOut, '--enable-history=1'], pattern: /does not accept a value/ },
    {
      args: [projectDir, freshOut, '--enable-history', '--enable-history'],
      pattern: /Duplicate option: --enable-history/,
    },
    {
      args: [projectDir, freshOut, '--plugin-name', 'alpha', '--plugin-name=beta'],
      pattern: /Duplicate option: --plugin-name/,
    },
    { args: [projectDir, freshOut, '--data-dir'], pattern: /Missing value for --data-dir/ },
    { args: [projectDir, freshOut, '--data-dir='], pattern: /Missing value for --data-dir/ },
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
    {
      args: [projectDir, freshOut, '--plugin-name', 'Bad_Name'],
      pattern: /Invalid --plugin-name/,
    },
    {
      args: [projectDir, freshOut, '--plugin-name', 'a'.repeat(65)],
      pattern: /Invalid --plugin-name/,
    },
    {
      args: ['relative-project', freshOut],
      pattern: /Project directory must be an absolute path/,
    },
    {
      args: [projectDir, 'relative-output'],
      pattern: /Output directory must be an absolute path/,
    },
    {
      args: [path.join(root, 'missing-project'), freshOut],
      pattern: /Project directory does not exist/,
    },
    {
      args: [fileAsProject, freshOut],
      pattern: /Project directory is not a directory/,
    },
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

  const existingResult = await runBuild([projectDir, existingOut]);
  assert.notEqual(existingResult.code, 0);
  assert.match(existingResult.stderr, /Output directory already exists/);
  assert.equal(await readFile(sentinel, 'utf8'), 'keep-me');
});

test('rejects output paths equal to or inside the source package or antigravity template', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const unique = path.basename(root).replace(/[^a-zA-Z0-9_-]/g, '_');
  const insidePackage = path.join(REPO_ROOT, `build-ag-test-output-${unique}`);
  const insideTemplate = path.join(TEMPLATE_DIR, `build-ag-test-output-${unique}`);
  t.after(() => rm(insidePackage, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  t.after(() => rm(insideTemplate, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  let result = await runBuild([projectDir, REPO_ROOT]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /outside the source package directory/);

  result = await runBuild([projectDir, insidePackage]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /outside the source package directory/);
  assert.equal(existsSync(insidePackage), false);

  result = await runBuild([projectDir, TEMPLATE_DIR]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /antigravity template directory or inside it/);

  result = await runBuild([projectDir, insideTemplate]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /antigravity template directory or inside it/);
  assert.equal(existsSync(insideTemplate), false);
});

test('rejects an outside-looking output that reaches the source package or template through a link', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const repoLink = path.join(root, 'link-to-repo');
  const templateLink = path.join(root, 'link-to-template');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';

  try {
    await symlink(REPO_ROOT, repoLink, linkType);
    await symlink(TEMPLATE_DIR, templateLink, linkType);
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EINVAL'].includes(error?.code)) {
      t.skip(`directory links are unavailable in this environment: ${error.code}`);
      return;
    }
    throw error;
  }

  const leaf = `build-ag-link-output-${path.basename(root).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const outViaRepoLink = path.join(repoLink, leaf);
  const actualInsideRepo = path.join(REPO_ROOT, leaf);
  const outViaTemplateLink = path.join(templateLink, leaf);
  const actualInsideTemplate = path.join(TEMPLATE_DIR, leaf);
  t.after(() => rm(actualInsideRepo, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  t.after(() =>
    rm(actualInsideTemplate, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );

  let result = await runBuild([projectDir, outViaRepoLink]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /outside the source package directory/);
  assert.equal(existsSync(outViaRepoLink), false);
  assert.equal(existsSync(actualInsideRepo), false);

  result = await runBuild([projectDir, outViaTemplateLink]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /antigravity template directory or inside it/);
  assert.equal(existsSync(outViaTemplateLink), false);
  assert.equal(existsSync(actualInsideTemplate), false);
});

test('local .lavatory project emits LAVATORY_ROOT and dual-writes residue while denying unrelated workspaces', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Local Repo');
  const otherGitDir = await makeProject(root, 'Other Git Repo');
  const otherLocalDir = await makeProject(root, 'Other Local Repo');
  const local = initLocalProject(projectDir);
  const otherLocal = initLocalProject(otherLocalDir);
  const outDir = path.join(root, 'local plugin out');
  const archiveDir = path.join(root, 'archive data');

  const result = await runBuild([
    projectDir,
    outDir,
    '--enable-history',
    '--enable-capture',
    '--data-dir',
    archiveDir,
  ]);
  assert.equal(result.code, 0, result.stderr);

  assert.match(local.project, /^lav-[0-9a-f]{32}$/);
  assert.match(result.stdout, /mode: local/);
  assert.match(result.stdout, new RegExp(`root: ${local.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(result.stdout, new RegExp(`project: ${local.project}`));
  assert.match(result.stdout, /plugin: mcp-agent-lavatory/);
  assert.match(result.stdout, /history: enabled/);
  assert.match(result.stdout, /capture: enabled/);

  const mcpConfig = JSON.parse(await readFile(path.join(outDir, 'mcp_config.json'), 'utf8'));
  assert.deepEqual(mcpConfig, {
    mcpServers: {
      'mcp-agent-lavatory': {
        command: process.execPath,
        args: [LAUNCHER_PATH],
        env: {
          LAVATORY_ROOT: local.root,
          LAVATORY_PROJECT: local.project,
          LAVATORY_HISTORY: '1',
          LAVATORY_HOME: path.resolve(archiveDir),
        },
      },
    },
  });

  const hooksJson = JSON.parse(await readFile(path.join(outDir, 'hooks.json'), 'utf8'));
  const hookCommand = assertHooksSchema(hooksJson, 'mcp-agent-lavatory');

  const captureWrapper = await readFile(path.join(outDir, 'hooks', 'capture.mjs'), 'utf8');
  assert.equal(captureWrapper.includes('\r\n'), false);
  assert.equal(captureWrapper.endsWith('\n'), true);
  assert.equal(captureWrapper.includes('LAVATORY_PROJECT'), false);
  assert.equal(
    captureWrapper.includes(`if (!env.LAVATORY_ROOT) env.LAVATORY_ROOT = ${JSON.stringify(local.root)};`),
    true,
  );
  assert.equal(
    captureWrapper.includes(
      `if (!env.LAVATORY_CAPTURE_PROJECTS) env.LAVATORY_CAPTURE_PROJECTS = ${JSON.stringify(local.project)};`,
    ),
    true,
  );

  const childEnv = cleanHookEnv();
  const sessionId = 'conv-local-dual-write';

  const preInvRun = await runShellHookCommand(hookCommand, {
    cwd: outDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hookEventName: 'PreInvocation',
      conversationId: sessionId,
      invocationNum: 0,
      initialNumSteps: 0,
      lastUserInput: 'inspect local project',
      cwd: projectDir,
    }),
  });
  assert.equal(preInvRun.code, 0, preInvRun.stderr);
  assert.equal(preInvRun.stdout, '{}\n');

  const preToolRun = await runShellHookCommand(hookCommand, {
    cwd: outDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hookEventName: 'PreToolUse',
      conversationId: sessionId,
      stepIdx: 1,
      toolCall: { id: 'call-local-1', name: 'doc_list', args: {} },
      cwd: projectDir,
    }),
  });
  assert.equal(preToolRun.code, 0, preToolRun.stderr);
  assert.equal(preToolRun.stdout, '{"decision":"allow"}\n');

  const unrelatedGitRun = await runShellHookCommand(hookCommand, {
    cwd: outDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hookEventName: 'PreToolUse',
      conversationId: 'conv-unrelated-git',
      stepIdx: 0,
      toolCall: { id: 'call-git', name: 'read_file', args: { path: 'README.md' } },
      cwd: otherGitDir,
    }),
  });
  assert.equal(unrelatedGitRun.code, 0, unrelatedGitRun.stderr);
  assert.equal(unrelatedGitRun.stdout, '{"decision":"allow"}\n');

  const unrelatedLocalRun = await runShellHookCommand(hookCommand, {
    cwd: outDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hookEventName: 'PreToolUse',
      conversationId: 'conv-unrelated-local',
      stepIdx: 0,
      toolCall: { id: 'call-other-local', name: 'read_file', args: { path: 'README.md' } },
      cwd: otherLocalDir,
    }),
  });
  assert.equal(unrelatedLocalRun.code, 0, unrelatedLocalRun.stderr);
  assert.equal(unrelatedLocalRun.stdout, '{"decision":"allow"}\n');

  const archiveDb = path.join(archiveDir, 'residue.sqlite');
  const localDb = path.join(projectDir, '.lavatory', 'local', 'residue.sqlite');
  const otherLocalDb = path.join(otherLocal.dataDir, 'residue.sqlite');
  assert.equal(existsSync(archiveDb), true, 'archive residue.sqlite must exist');
  assert.equal(existsSync(localDb), true, 'project local residue.sqlite must exist');
  assert.equal(existsSync(otherLocalDb), false, 'unrelated local residue.sqlite must not be created');
  assert.equal(existsSync(path.join(archiveDir, 'capture-errors.jsonl')), false);

  for (const dataDir of [archiveDir, path.join(projectDir, '.lavatory', 'local')]) {
    const store = openResidueStore({ dataDir });
    try {
      const sessions = store.listSessions({ host: 'antigravity' });
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0].project, local.project);
      assert.equal(sessions[0].session_id, sessionId);
      assert.equal(sessions[0].event_count, 2);

      const events = store.readSession({
        host: 'antigravity',
        session_id: sessionId,
        project: local.project,
      });
      assert.equal(events.length, 2);
      assert.equal(events[0].event_type, 'PreInvocation');
      assert.equal(events[0].payload.lastUserInput, 'inspect local project');
      assert.equal(events[1].event_type, 'PreToolUse');
      assert.equal(events[1].payload.toolCall.name, 'doc_list');
    } finally {
      store.close();
    }
  }

  // Without --enable-capture, local project still keeps capture closed by default
  const defaultOutDir = path.join(root, 'local plugin default');
  const defaultRes = await runBuild([projectDir, defaultOutDir]);
  assert.equal(defaultRes.code, 0, defaultRes.stderr);
  const defaultWrapper = await readFile(path.join(defaultOutDir, 'hooks', 'capture.mjs'), 'utf8');
  assert.equal(defaultWrapper.includes('LAVATORY_CAPTURE_PROJECTS'), false);
  assert.equal(defaultWrapper.includes('LAVATORY_ROOT'), false);
  const defaultMcp = JSON.parse(await readFile(path.join(defaultOutDir, 'mcp_config.json'), 'utf8'));
  assert.deepEqual(defaultMcp.mcpServers['mcp-agent-lavatory'].env, {
    LAVATORY_ROOT: local.root,
    LAVATORY_PROJECT: local.project,
  });
});
