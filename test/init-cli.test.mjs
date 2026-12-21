import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInitCommand } from '../src/cli/init-cli.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'cli.mjs');
const LAUNCHER_PATH = path.join(REPO_ROOT, 'launcher.mjs');

async function makeTempRoot(t, prefix = 'lavatory-init-') {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function controlledEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  return Object.assign(env, extra);
}

function runCli(args, { cwd, env }) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
}

function createMemoryStream() {
  let content = '';
  return {
    write(chunk) {
      content += String(chunk);
      return true;
    },
    toString() {
      return content;
    },
  };
}

test('lavatory init generic emits default local node+launcher JSON and never creates docs.sqlite', async (t) => {
  const root = await makeTempRoot(t);
  const dataDir = path.join(root, 'lavatory-data');
  const workDir = path.join(root, 'work');
  await mkdir(workDir, { recursive: true });

  const env = controlledEnv({ LAVATORY_HOME: dataDir, LAVATORY_PROJECT: 'should-not-open' });
  const res = runCli(['init', 'generic'], { cwd: workDir, env });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');

  const parsed = JSON.parse(res.stdout);
  assert.deepEqual(parsed, {
    mcpServers: {
      'mcp-agent-lavatory': {
        command: process.execPath,
        args: [LAUNCHER_PATH],
      },
    },
  });
  assert.equal(Object.hasOwn(parsed.mcpServers['mcp-agent-lavatory'], 'env'), false);
  assert.equal(existsSync(dataDir), false);
  assert.equal(existsSync(path.join(dataDir, 'should-not-open', 'docs.sqlite')), false);
});

test('lavatory init generic supports --npx and explicit env options without creating docs.sqlite', async (t) => {
  const root = await makeTempRoot(t);
  const customDataDir = path.join(root, 'custom-data');
  const env = controlledEnv({ LAVATORY_HOME: path.join(root, 'unused-home') });

  const npxOnly = runCli(['init', 'generic', '--npx'], { cwd: root, env });
  assert.equal(npxOnly.status, 0, npxOnly.stderr);
  assert.equal(npxOnly.stderr, '');
  const npxParsed = JSON.parse(npxOnly.stdout);
  assert.deepEqual(npxParsed, {
    mcpServers: {
      'mcp-agent-lavatory': {
        command: 'npx',
        args: ['-y', 'agent-lavatory'],
      },
    },
  });
  assert.equal(Object.hasOwn(npxParsed.mcpServers['mcp-agent-lavatory'], 'env'), false);

  const full = runCli(
    [
      'init',
      'generic',
      '--enable-history',
      '--project',
      'alpha',
      '--allow-projects',
      'beta,gamma,beta',
      '--data-dir',
      customDataDir,
    ],
    { cwd: root, env },
  );
  assert.equal(full.status, 0, full.stderr);
  assert.equal(full.stderr, '');
  const fullParsed = JSON.parse(full.stdout);
  assert.deepEqual(fullParsed, {
    mcpServers: {
      'mcp-agent-lavatory': {
        command: process.execPath,
        args: [LAUNCHER_PATH],
        env: {
          LAVATORY_PROJECT: 'alpha',
          LAVATORY_ALLOW_PROJECTS: 'beta,gamma',
          LAVATORY_HOME: path.resolve(customDataDir),
          LAVATORY_HISTORY: '1',
        },
      },
    },
  });
  assert.equal(existsSync(customDataDir), false);
  assert.equal(existsSync(path.join(root, 'unused-home')), false);
});

test('lavatory init codex renders valid JSON with placeholders fully replaced and PostToolUseFailure present', async (t) => {
  const root = await makeTempRoot(t);
  const dataDir = path.join(root, 'data');
  const env = controlledEnv({ LAVATORY_HOME: dataDir });

  const defaultRes = runCli(['init', 'codex'], { cwd: root, env });
  assert.equal(defaultRes.status, 0, defaultRes.stderr);
  assert.equal(defaultRes.stderr, '');
  assert.equal(defaultRes.stdout.includes('<NODE_EXE>'), false);
  assert.equal(defaultRes.stdout.includes('<REPO_ROOT>'), false);

  const parsed = JSON.parse(defaultRes.stdout);
  assert.ok(parsed.hooks && typeof parsed.hooks === 'object');
  assert.ok(Array.isArray(parsed.hooks.PostToolUseFailure));
  assert.ok(parsed.hooks.PostToolUseFailure.length > 0);

  const failureHook = parsed.hooks.PostToolUseFailure[0].hooks[0];
  assert.equal(failureHook.type, 'command');
  assert.ok(failureHook.command.includes(process.execPath));
  assert.ok(failureHook.command.includes(REPO_ROOT));
  assert.ok(failureHook.commandWindows.includes(process.execPath));
  assert.ok(failureHook.commandWindows.includes(REPO_ROOT));
  assert.equal(existsSync(dataDir), false);

  const customNode = '/opt/custom/bin/node';
  const customRepo = '/opt/custom/mcp-agent-lavatory';
  const customRes = runCli(['init', 'codex', '--node', customNode, '--repo', customRepo], {
    cwd: root,
    env,
  });
  assert.equal(customRes.status, 0, customRes.stderr);
  assert.equal(customRes.stdout.includes('<NODE_EXE>'), false);
  assert.equal(customRes.stdout.includes('<REPO_ROOT>'), false);
  const customParsed = JSON.parse(customRes.stdout);
  const startHook = customParsed.hooks.SessionStart[0].hooks[0];
  assert.equal(startHook.command, `"${customNode}" "${customRepo}/codex-residue-hook.mjs"`);
  assert.equal(startHook.commandWindows, `& "${customNode}" "${customRepo}/codex-residue-hook.mjs"`);
});

test('lavatory init without target initializes the current directory as a local project', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = path.join(root, 'project');
  const dataDir = path.join(root, 'unused-data');
  await mkdir(projectDir, { recursive: true });

  const env = controlledEnv({ LAVATORY_HOME: dataDir });
  const res = runCli(['init'], { cwd: projectDir, env });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');

  const parsed = JSON.parse(res.stdout);
  assert.match(parsed.project, /^lav-[0-9a-f]{32}$/);
  assert.equal(parsed.dataDir, path.join(parsed.root, '.lavatory', 'local'));
  const marker = JSON.parse(
    await readFile(path.join(projectDir, '.lavatory', 'project.json'), 'utf8'),
  );
  assert.deepEqual(marker, { version: 1, id: parsed.project });
  assert.equal(existsSync(dataDir), false);
});

test('lavatory init antigravity generates a complete valid plugin bundle', async (t) => {
  const root = await makeTempRoot(t);
  const tempProj = path.join(root, 'sample-proj');
  const tempOut = path.join(root, 'antigravity-out');
  const dataDir = path.join(root, 'unused-data');
  await mkdir(path.join(tempProj, '.git'), { recursive: true });

  const env = controlledEnv({ LAVATORY_HOME: dataDir });
  const res = runCli(
    ['init', 'antigravity', tempProj, tempOut, '--enable-history', '--enable-capture'],
    { cwd: root, env },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Generated Antigravity plugin/);

  const pluginJson = JSON.parse(await readFile(path.join(tempOut, 'plugin.json'), 'utf8'));
  assert.equal(pluginJson.name, 'mcp-agent-lavatory');

  const mcpConfig = JSON.parse(await readFile(path.join(tempOut, 'mcp_config.json'), 'utf8'));
  const server = mcpConfig.mcpServers['mcp-agent-lavatory'];
  assert.equal(server.command, process.execPath);
  assert.deepEqual(server.args, [LAUNCHER_PATH]);
  assert.equal(server.env.LAVATORY_HISTORY, '1');
  assert.equal(typeof server.env.LAVATORY_PROJECT, 'string');

  const hooksJson = JSON.parse(await readFile(path.join(tempOut, 'hooks.json'), 'utf8'));
  assert.ok(hooksJson['mcp-agent-lavatory-residue']);

  const captureMjs = await readFile(path.join(tempOut, 'hooks', 'capture.mjs'), 'utf8');
  assert.match(captureMjs, /LAVATORY_CAPTURE_PROJECTS/);
  assert.equal(existsSync(dataDir), false);
});

test('lavatory init dsh generates a complete valid DSH bundle', async (t) => {
  const root = await makeTempRoot(t);
  const tempProj = path.join(root, 'dsh-proj');
  const tempOut = path.join(root, 'dsh-out');
  const dataDir = path.join(root, 'unused-data');
  await mkdir(path.join(tempProj, '.git'), { recursive: true });

  const env = controlledEnv({ LAVATORY_HOME: dataDir });
  const res = runCli(['init', 'dsh', tempProj, tempOut], { cwd: root, env });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Generated DSH bundle/);

  const patch = JSON.parse(await readFile(path.join(tempOut, 'cordis.patch.yml'), 'utf8'));
  assert.ok(Array.isArray(patch));
  assert.equal(patch[0].insert[0].id, 'mcp-agent-lavatory');
  assert.equal(patch[0].insert[0].config.command, process.execPath);
  assert.deepEqual(patch[0].insert[0].config.args, [LAUNCHER_PATH]);
  assert.equal(patch[0].insert[0].config.cwd, path.resolve(tempProj));
  assert.equal(typeof patch[0].insert[0].config.env.LAVATORY_PROJECT, 'string');
  assert.equal(existsSync(dataDir), false);
});

test('lavatory init claude generates a complete valid Claude Code plugin bundle', async (t) => {
  const root = await makeTempRoot(t);
  const tempProj = path.join(root, 'claude-proj');
  const tempOut = path.join(root, 'claude-out');
  const dataDir = path.join(root, 'unused-data');
  await mkdir(path.join(tempProj, '.git'), { recursive: true });

  const env = controlledEnv({ LAVATORY_HOME: dataDir });
  const res = runCli(
    ['init', 'claude', tempProj, tempOut, '--enable-history', '--enable-capture'],
    { cwd: root, env },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Generated Claude Code plugin/);
  assert.equal(existsSync(tempOut), true);
  assert.ok(readdirSync(tempOut).length > 0);

  const pluginJson = JSON.parse(
    await readFile(path.join(tempOut, '.claude-plugin', 'plugin.json'), 'utf8'),
  );
  assert.equal(pluginJson.name, 'mcp-agent-lavatory');
  assert.equal(pluginJson.version, '0.2.1');

  const mcpJson = JSON.parse(await readFile(path.join(tempOut, '.mcp.json'), 'utf8'));
  const server = mcpJson.mcpServers['mcp-agent-lavatory'];
  assert.equal(server.command, process.execPath);
  assert.deepEqual(server.args, [LAUNCHER_PATH]);
  assert.equal(server.env.LAVATORY_HISTORY, '1');
  assert.equal(typeof server.env.LAVATORY_PROJECT, 'string');

  const hooksJson = JSON.parse(await readFile(path.join(tempOut, 'hooks', 'hooks.json'), 'utf8'));
  assert.ok(hooksJson.hooks && typeof hooksJson.hooks === 'object');
  const captureMjs = await readFile(path.join(tempOut, 'hooks', 'capture.mjs'), 'utf8');
  assert.match(captureMjs, /LAVATORY_CAPTURE_PROJECTS/);
  assert.equal(existsSync(dataDir), false);

  const invalid = runCli(['init', 'claude'], { cwd: root, env });
  assert.notEqual(invalid.status, 0);
  assert.ok(invalid.stderr.trim().length > 0);
});

test('lavatory init codex <project> <out> generates a Codex bundle while keeping stdout hooks fallback', async (t) => {
  const root = await makeTempRoot(t);
  const tempProj = path.join(root, 'codex-proj');
  const tempOut = path.join(root, 'codex-out');
  const directOut = path.join(root, 'codex-direct-out');
  const dataDir = path.join(root, 'unused-data');
  await mkdir(path.join(tempProj, '.git'), { recursive: true });

  const env = controlledEnv({ LAVATORY_HOME: dataDir });
  const res = runCli(
    ['init', 'codex', tempProj, tempOut, '--enable-history', '--enable-capture'],
    { cwd: root, env },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Generated Codex bundle/);
  assert.equal(existsSync(tempOut), true);
  assert.ok(readdirSync(tempOut).length > 0);

  const mcpToml = await readFile(path.join(tempOut, 'config.mcp.toml'), 'utf8');
  assert.match(mcpToml, /LAVATORY_HISTORY = "1"/);
  assert.match(mcpToml, /LAVATORY_PROJECT = /);

  const hooksJson = JSON.parse(await readFile(path.join(tempOut, 'hooks.json'), 'utf8'));
  assert.ok(hooksJson.hooks && typeof hooksJson.hooks === 'object');
  const captureMjs = await readFile(path.join(tempOut, 'hooks', 'capture.mjs'), 'utf8');
  assert.match(captureMjs, /LAVATORY_CAPTURE_PROJECTS/);
  assert.equal(existsSync(dataDir), false);

  const bundleStdout = createMemoryStream();
  const bundleStderr = createMemoryStream();
  const bundleCode = runInitCommand(['codex', tempProj, directOut], {
    execPath: process.execPath,
    packageRoot: REPO_ROOT,
    stdout: bundleStdout,
    stderr: bundleStderr,
  });
  assert.equal(bundleCode, 0, bundleStderr.toString());
  assert.equal(existsSync(directOut), true);

  const hooksStdout = createMemoryStream();
  const hooksStderr = createMemoryStream();
  const hooksCode = runInitCommand(['codex'], {
    execPath: process.execPath,
    packageRoot: REPO_ROOT,
    stdout: hooksStdout,
    stderr: hooksStderr,
  });
  assert.equal(hooksCode, 0, hooksStderr.toString());
  const hooksParsed = JSON.parse(hooksStdout.toString());
  assert.ok(hooksParsed.hooks && typeof hooksParsed.hooks === 'object');
});

test('lavatory init usage and validation errors exit non-zero and name lavatory init', async (t) => {
  const root = await makeTempRoot(t);
  const env = controlledEnv({ LAVATORY_HOME: path.join(root, 'data') });

  const cases = [
    { name: 'extra positional in init project', args: ['init', 'project', 'extra'] },
    { name: 'unknown target', args: ['init', 'unknown-host'] },
    { name: 'invalid --project', args: ['init', 'generic', '--project', 'BAD_PROJECT!'] },
    { name: 'invalid --allow-projects', args: ['init', 'generic', '--allow-projects', 'ok,BAD!'] },
    { name: 'relative --data-dir', args: ['init', 'generic', '--data-dir', 'relative/dir'] },
    { name: 'unknown flag in generic', args: ['init', 'generic', '--bogus'] },
    { name: 'duplicate flag in generic', args: ['init', 'generic', '--npx', '--npx'] },
    { name: 'value on boolean flag', args: ['init', 'generic', '--npx=true'] },
    { name: 'positional arg in generic', args: ['init', 'generic', 'extra'] },
    { name: 'unknown flag in codex', args: ['init', 'codex', '--bogus'] },
    { name: 'empty --node in codex', args: ['init', 'codex', '--node', ''] },
    { name: 'duplicate --repo in codex', args: ['init', 'codex', '--repo', '/a', '--repo', '/b'] },
  ];

  for (const tc of cases) {
    const res = runCli(tc.args, { cwd: root, env });
    assert.notEqual(res.status, 0, `${tc.name}: expected non-zero status`);
    assert.equal(res.stdout, '', `${tc.name}: expected empty stdout`);
    assert.match(res.stderr, /lavatory init/, `${tc.name}: stderr should name lavatory init`);
  }

  const topUsage = runCli([], { cwd: root, env });
  assert.notEqual(topUsage.status, 0);
  assert.match(topUsage.stderr, /Usage: lavatory/);
  assert.match(topUsage.stderr, /lavatory init \[project\|generic\|antigravity\|claude\|codex\|dsh\]/);

  const unknownTarget = runCli(['init', 'unknown-host'], { cwd: root, env });
  assert.notEqual(unknownTarget.status, 0);
  assert.match(
    unknownTarget.stderr,
    /Usage: lavatory init \[project\|generic\|antigravity\|claude\|codex\|dsh\] \[options\]/,
  );

  const emptyStdout = createMemoryStream();
  const emptyStderr = createMemoryStream();
  const emptyCode = runInitCommand([], {
    execPath: process.execPath,
    packageRoot: REPO_ROOT,
    stdout: emptyStdout,
    stderr: emptyStderr,
  });
  assert.equal(emptyCode, 1);
  assert.equal(emptyStdout.toString(), '');
  assert.equal(
    emptyStderr.toString(),
    'Usage: lavatory init [project|generic|antigravity|claude|codex|dsh] [options]\n',
  );
});

test('runInitCommand forwards custom streams for direct API calls', async (t) => {
  const root = await makeTempRoot(t);
  const tempProj = path.join(root, 'direct-proj');
  const tempOut = path.join(root, 'direct-dsh-out');
  await mkdir(path.join(tempProj, '.git'), { recursive: true });

  const stdout = createMemoryStream();
  const stderr = createMemoryStream();
  const code = runInitCommand(['dsh', tempProj, tempOut], {
    execPath: process.execPath,
    packageRoot: REPO_ROOT,
    stdout,
    stderr,
  });

  assert.equal(code, 0, stderr.toString());
  assert.match(stdout.toString(), /Generated DSH bundle/);
  assert.equal(existsSync(path.join(tempOut, 'cordis.patch.yml')), true);
});
