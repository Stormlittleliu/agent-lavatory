import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ENGINE_VERSION, initWorkspace, readCards, saveCard } from '../../src/core/lav-engine.mjs';
import { PACKAGE_VERSION } from '../../src/core/version.mjs';

const LAUNCHER_PATH = path.resolve('src/mcp/launcher.mjs');

function makeTempDir(prefix = 'lav-v03-mcp-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeChildEnv(overrides = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  delete env.LAVATORY_MODE;
  delete env.LAVATORY_WORKSPACE;
  delete env.LAVATORY_WORKSPACES;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function runLauncher(args, { cwd, env, timeout = 10000 } = {}) {
  return spawnSync(process.execPath, [LAUNCHER_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    env: makeChildEnv(env),
  });
}

function getToolText(result) {
  assert.ok(Array.isArray(result.content) && result.content.length === 1, 'Expected single content item');
  assert.equal(result.content[0].type, 'text');
  return result.content[0].text;
}

async function connectMcp(args, { cwd, env } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [LAUNCHER_PATH, ...args],
    cwd,
    env: makeChildEnv(env),
    stderr: 'pipe',
  });
  const client = new Client({ name: 'lav-test-client', version: '1.0.0' });
  await client.connect(transport);
  return { client, transport };
}

test('readonly mode exposes exactly 3 tools and never creates .lavatory/', async () => {
  const dir = makeTempDir();
  const { client } = await connectMcp(['--mode', 'readonly', '--workspace', dir]);
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['lav_map', 'lav_read', 'lav_search']);

    const instructions = client.getInstructions();
    assert.ok(instructions && instructions.length > 0);
    assert.match(instructions, /lav_read/);
    assert.match(instructions, /exclude_domains/);

    const mapRes = await client.callTool({ name: 'lav_map', arguments: {} });
    assert.equal(mapRes.isError, true);
    const mapText = getToolText(mapRes);
    assert.match(mapText, /^ERROR NOT_INITIALIZED:/);
    assert.doesNotMatch(mapText, /^\s*\{/);
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bare MCP without --mode defaults to readonly: 3 tools and no .lavatory/', async () => {
  const dir = makeTempDir();
  const { client } = await connectMcp([], { cwd: dir });
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['lav_map', 'lav_read', 'lav_search']);

    const mapRes = await client.callTool({ name: 'lav_map', arguments: {} });
    assert.equal(mapRes.isError, true);
    assert.match(getToolText(mapRes), /^ERROR NOT_INITIALIZED:/);
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP mode precedence: explicit --mode > LAVATORY_MODE > readonly', async () => {
  const dir = makeTempDir();
  try {
    const fromEnv = await connectMcp(['--workspace', dir], { env: { LAVATORY_MODE: 'full' } });
    try {
      const names = (await fromEnv.client.listTools()).tools.map((t) => t.name).sort();
      assert.deepEqual(names, ['lav_focus', 'lav_map', 'lav_read', 'lav_search', 'lav_write']);
    } finally {
      await fromEnv.client.close();
    }

    const explicitReadonly = await connectMcp(['--mode', 'readonly', '--workspace', dir], {
      env: { LAVATORY_MODE: 'full' },
    });
    try {
      const names = (await explicitReadonly.client.listTools()).tools.map((t) => t.name).sort();
      assert.deepEqual(names, ['lav_map', 'lav_read', 'lav_search']);
    } finally {
      await explicitReadonly.client.close();
    }

    const explicitFull = await connectMcp(['--mode', 'full', '--workspace', dir], {
      env: { LAVATORY_MODE: 'readonly' },
    });
    try {
      const names = (await explicitFull.client.listTools()).tools.map((t) => t.name).sort();
      assert.deepEqual(names, ['lav_focus', 'lav_map', 'lav_read', 'lav_search', 'lav_write']);
    } finally {
      await explicitFull.client.close();
    }
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP invalid explicit and environment modes fail fast', () => {
  const dir = makeTempDir();
  try {
    const explicit = spawnSync(process.execPath, [LAUNCHER_PATH, '--mode', 'bogus', '--workspace', dir], {
      encoding: 'utf8',
      timeout: 5000,
      env: makeChildEnv(),
    });
    assert.equal(explicit.error, undefined, 'invalid mode should not hang');
    assert.equal(explicit.status, 1);
    assert.match(explicit.stderr, /Invalid mode "bogus"/);

    const fromEnv = spawnSync(process.execPath, [LAUNCHER_PATH, '--workspace', dir], {
      encoding: 'utf8',
      timeout: 5000,
      env: makeChildEnv({ LAVATORY_MODE: 'bogus' }),
    });
    assert.equal(fromEnv.error, undefined, 'invalid environment mode should not hang');
    assert.equal(fromEnv.status, 1);
    assert.match(fromEnv.stderr, /Invalid mode "bogus"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP startup rejects unknown options, extra positional args, and duplicate workspaces without hanging', () => {
  const dir = makeTempDir('lav-v05-args-');
  try {
    const unknownCases = [
      ['--workSpace', dir],
      ['--workSpace=' + dir],
      ['--workspace', dir, '--bogus', 'value'],
    ];
    for (const args of unknownCases) {
      const res = runLauncher(args, { cwd: dir, timeout: 5000 });
      assert.equal(res.error, undefined, `unknown option should fail fast: ${JSON.stringify(args)}`);
      assert.equal(res.status, 1, res.stdout);
      assert.match(res.stderr, /Unknown option/i);
      assert.match(res.stderr, /--workSpace|--bogus/);
    }

    const positionalCases = [
      ['--workspace', dir, 'extra'],
      ['--mode', 'readonly', '--workspace', dir, 'stray-arg'],
    ];
    for (const args of positionalCases) {
      const res = runLauncher(args, { cwd: dir, timeout: 5000 });
      assert.equal(res.error, undefined, `extra positional arg should fail fast: ${JSON.stringify(args)}`);
      assert.equal(res.status, 1, res.stdout);
      assert.match(res.stderr, /Unexpected positional argument/i);
      assert.match(res.stderr, /extra|stray-arg/);
    }

    const duplicateCases = [
      ['--workspace', dir, '--workspace', dir],
      ['--workspace=' + dir, '--workspace=' + dir],
      ['--workspace', dir, '--workspace=' + dir],
      ['--workspace=' + dir, '--workspace', dir],
    ];
    for (const args of duplicateCases) {
      const res = runLauncher(args, { cwd: dir, timeout: 5000 });
      assert.equal(res.error, undefined, `duplicate workspace should fail fast: ${JSON.stringify(args)}`);
      assert.equal(res.status, 1, res.stdout);
      assert.match(res.stderr, /Duplicate --workspace/i);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lav_read with public_menu=true reads .restaurant/MENU.md when .lavatory/ is absent', async () => {
  const dir = makeTempDir();
  const restaurantDir = path.join(dir, '.restaurant');
  fs.mkdirSync(restaurantDir, { recursive: true });
  fs.writeFileSync(path.join(restaurantDir, 'MENU.md'), '# Public Menu\n\nHello from static menu.\n', 'utf8');

  const { client } = await connectMcp(['--mode', 'readonly', '--workspace', dir]);
  try {
    const res = await client.callTool({ name: 'lav_read', arguments: { public_menu: true } });
    assert.notEqual(res.isError, true);
    const text = getToolText(res);
    assert.equal(text, '# Public Menu\n\nHello from static menu.\n');
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('full mode exposes exactly 5 tools, returns compact plain text, and holds zero SQLite locks while running', async () => {
  const dir = makeTempDir();
  initWorkspace({
    workspace: dir,
    projectId: 'mcp-demo',
    projectSummary: 'MCP integration test',
    domains: { mcp: 'Stdio MCP layer' },
  });

  const { client } = await connectMcp(['--mode', 'full', '--workspace', dir]);
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['lav_focus', 'lav_map', 'lav_read', 'lav_search', 'lav_write']);

    // Focus
    const focusRes = await client.callTool({
      name: 'lav_focus',
      arguments: {
        summary: 'Verify MCP v0.3 cycle',
        next_steps: ['Check Windows handle release'],
      },
    });
    assert.notEqual(focusRes.isError, true);
    assert.equal(getToolText(focusRes), 'OK focus v1: Verify MCP v0.3 cycle');

    // Save
    const saveRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'save',
        key: 'zero-lock-mcp',
        category: 'decision',
        domain: 'mcp',
        title: 'Zero Persistent SQLite Handles',
        summary: 'Open and close SQLite per MCP tool call',
        body: 'Each MCP tool invocation runs synchronously through lav-engine and releases file handles immediately.',
        waypoints: ['src/mcp/server.mjs'],
        expected_version: 0,
      },
    });
    assert.notEqual(saveRes.isError, true);
    assert.equal(getToolText(saveRes), 'OK save zero-lock-mcp v1');

    // Patch
    const patchRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'patch',
        key: 'zero-lock-mcp',
        old_text: 'immediately.',
        new_text: 'immediately in finally blocks.',
        expected_version: 1,
      },
    });
    assert.notEqual(patchRes.isError, true);
    assert.equal(getToolText(patchRes), 'OK patch zero-lock-mcp v2');

    // Map (compact formatted text only, no duplicated JSON wrapper)
    const mapRes = await client.callTool({ name: 'lav_map', arguments: { domain: 'mcp' } });
    assert.notEqual(mapRes.isError, true);
    const mapText = getToolText(mapRes);
    assert.doesNotMatch(mapText, /^\s*\{/);
    assert.doesNotMatch(mapText, /"formatted"\s*:/);
    assert.match(mapText, /zero-lock-mcp/);

    // Search (compact formatted text only)
    const searchRes = await client.callTool({ name: 'lav_search', arguments: { query: 'finally blocks', domain: 'mcp' } });
    assert.notEqual(searchRes.isError, true);
    const searchText = getToolText(searchRes);
    assert.doesNotMatch(searchText, /^\s*\{/);
    assert.doesNotMatch(searchText, /"formatted"\s*:/);
    assert.match(searchText, /zero-lock-mcp/);

    // Read (keys mode, compact formatted text only)
    const readRes = await client.callTool({ name: 'lav_read', arguments: { keys: ['zero-lock-mcp', 'current'], full: true } });
    assert.notEqual(readRes.isError, true);
    const readText = getToolText(readRes);
    assert.doesNotMatch(readText, /^\s*\{/);
    assert.doesNotMatch(readText, /"formatted"\s*:/);
    assert.match(readText, /\[zero-lock-mcp\]/);
    assert.match(readText, /\[current\]/);

    // Error formatting: missing key, empty args, version conflict
    const missRes = await client.callTool({ name: 'lav_read', arguments: { keys: ['no-such-card'] } });
    assert.equal(missRes.isError, true);
    assert.match(getToolText(missRes), /^ERROR NOT_FOUND:.*\(missing=no-such-card\)$/);

    const emptyRes = await client.callTool({ name: 'lav_read', arguments: {} });
    assert.equal(emptyRes.isError, true);
    assert.match(getToolText(emptyRes), /^ERROR INVALID_INPUT:/);

    const conflictRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'archive',
        key: 'zero-lock-mcp',
        expected_version: 1,
      },
    });
    assert.equal(conflictRes.isError, true);
    assert.match(getToolText(conflictRes), /^ERROR VERSION_CONFLICT:.*\(current_version=2\)$/);

    // Archive
    const archRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'archive',
        key: 'zero-lock-mcp',
        expected_version: 2,
      },
    });
    assert.notEqual(archRes.isError, true);
    assert.equal(getToolText(archRes), 'OK archive zero-lock-mcp v3');

    // Critical Windows check: delete .lavatory/ while MCP server process is STILL RUNNING.
    fs.rmSync(path.join(dir, '.lavatory'), { recursive: true, force: true });
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lav_read supports exclusion layer read, max_chars deferral, and other_domains footer', async () => {
  const dir = makeTempDir();
  initWorkspace({
    workspace: dir,
    projectId: 'layer-demo',
    projectSummary: 'Layer read MCP test',
    domains: {
      mcp: 'MCP server',
      billing: 'Payments',
      legacy: 'Deprecated flows',
    },
  });

  const { client } = await connectMcp(['--mode', 'full', '--workspace', dir]);
  try {
    const filler = 'detail '.repeat(120);
    const seeds = [
      { key: 'global-rules', domain: 'global', category: 'concept', title: 'Global Rules', summary: 'Core invariants', body: `Global invariants. ${filler}` },
      { key: 'mcp-transport', domain: 'mcp', category: 'decision', title: 'MCP Transport', summary: 'Use stdio transport', body: `Stdio transport decision. ${filler}` },
      { key: 'billing-retry', domain: 'billing', category: 'note', title: 'Billing Retry', summary: 'Idempotency key required', body: `Billing retry note. ${filler}` },
      { key: 'legacy-auth', domain: 'legacy', category: 'note', title: 'Legacy Auth', summary: 'Old cookie flow', body: 'LEGACY_ONLY_SENTINEL cookie flow.' },
    ];
    for (const s of seeds) {
      const r = await client.callTool({ name: 'lav_write', arguments: { action: 'save', ...s, expected_version: 0 } });
      assert.notEqual(r.isError, true);
    }

    // all=true with exclude_domains
    const exclRes = await client.callTool({
      name: 'lav_read',
      arguments: { all: true, exclude_domains: ['legacy'] },
    });
    assert.notEqual(exclRes.isError, true);
    const exclText = getToolText(exclRes);
    assert.match(exclText, /^Layer Read: returned=3\/4 cards \| focus=0 \| excluded=1 \(domains: legacy\) \| deferred=0/);
    assert.match(exclText, /\[global-rules\]/);
    assert.match(exclText, /\[mcp-transport\]/);
    assert.match(exclText, /\[billing-retry\]/);
    assert.doesNotMatch(exclText, /LEGACY_ONLY_SENTINEL/);

    // max_chars triggers Deferred section
    const budgetRes = await client.callTool({
      name: 'lav_read',
      arguments: { all: true, max_chars: 1000 },
    });
    assert.notEqual(budgetRes.isError, true);
    const budgetText = getToolText(budgetRes);
    assert.match(budgetText, /## Deferred \(over max_chars budget\)/);

    // domain filter includes global + target domain and prints Other domains footer
    const domRes = await client.callTool({
      name: 'lav_read',
      arguments: { domain: 'mcp' },
    });
    assert.notEqual(domRes.isError, true);
    const domText = getToolText(domRes);
    assert.match(domText, /\[global-rules\]/);
    assert.match(domText, /\[mcp-transport\]/);
    assert.doesNotMatch(domText, /Billing retry note\./);
    assert.doesNotMatch(domText, /LEGACY_ONLY_SENTINEL/);
    assert.match(domText, /Other domains: billing \(1\), legacy \(1\)/);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('launcher forwards doctor/rebuild and doctor --json exposes only safe contract fields', () => {
  const dir = makeTempDir('lav-v04-doctor-');
  const projectId = 'doctor-private-project-id';
  const projectSummary = 'doctor private summary body';
  const envSecret = 'doctor-env-secret-sentinel';
  try {
    initWorkspace({
      workspace: dir,
      projectId,
      projectSummary,
      domains: { core: 'Core domain' },
    });

    const doctor = runLauncher(['doctor', '--workspace', dir, '--json'], {
      env: { LAVATORY_DOCTOR_SECRET: envSecret },
    });
    assert.equal(doctor.error, undefined, 'launcher doctor should exit instead of hanging');
    assert.equal(doctor.status, 0, doctor.stderr);
    const payload = JSON.parse(doctor.stdout);
    const contractKeys = [
      'engine_version',
      'git_privacy',
      'handoff',
      'initialized',
      'node_version',
      'ok',
      'project_engine_version',
      'schema_version',
      'version',
    ].sort();
    assert.deepEqual(Object.keys(payload).sort(), contractKeys);
    assert.equal(payload.ok, true);
    assert.equal(payload.version, PACKAGE_VERSION);
    assert.equal(payload.engine_version, ENGINE_VERSION);
    assert.ok(
      payload.project_engine_version === null || typeof payload.project_engine_version === 'string',
      'project_engine_version must be string|null',
    );
    assert.equal(typeof payload.schema_version, 'number');
    assert.equal(payload.schema_version, 3);
    assert.equal(typeof payload.node_version, 'string');
    assert.equal(payload.node_version.length > 0, true);
    assert.equal(payload.initialized, true);
    assert.ok(['ignored', 'tracked', 'not_ignored', 'not_git', 'unknown'].includes(payload.git_privacy));
    assert.equal(payload.handoff, 'present');
    assert.equal(doctor.stdout.includes(projectId), false);
    assert.equal(doctor.stdout.includes(projectSummary), false);
    assert.equal(doctor.stdout.includes(path.resolve(dir)), false);
    assert.equal(doctor.stdout.includes(envSecret), false);

    const handoffPath = path.join(dir, '.lavatory', 'HANDOFF.md');
    fs.rmSync(handoffPath, { force: true });
    const missing = runLauncher(['doctor', '--workspace', dir, '--json']);
    assert.equal(missing.status, 0, missing.stderr);
    assert.equal(JSON.parse(missing.stdout).handoff, 'missing');

    const rebuild = runLauncher(['rebuild', '--workspace', dir, '--json']);
    assert.equal(rebuild.error, undefined, 'launcher rebuild should exit instead of hanging');
    assert.equal(rebuild.status, 0, rebuild.stderr);
    assert.equal(JSON.parse(rebuild.stdout).ok, true);
    assert.equal(fs.existsSync(handoffPath), true);

    const after = runLauncher(['doctor', '--workspace', dir, '--json']);
    assert.equal(after.status, 0, after.stderr);
    assert.equal(JSON.parse(after.stdout).handoff, 'present');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sunk shim --version includes engine and package version', () => {
  const dir = makeTempDir('lav-v04-shim-version-');
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'shim-version-demo',
      projectSummary: 'Shim version test',
      domains: {},
    });
    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const res = spawnSync(process.execPath, [shimPath, '--version'], {
      encoding: 'utf8',
      timeout: 5000,
      env: makeChildEnv(),
    });
    assert.equal(res.error, undefined);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(
      res.stdout.includes(ENGINE_VERSION),
      `Expected shim --version to include engine version ${ENGINE_VERSION}, got: ${res.stdout}`,
    );
    assert.ok(
      res.stdout.includes(PACKAGE_VERSION),
      `Expected shim --version to include package version ${PACKAGE_VERSION}, got: ${res.stdout}`,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lav_focus supports optional expected_version with optimistic conflict semantics', async () => {
  const dir = makeTempDir('lav-v04-focus-version-');
  initWorkspace({
    workspace: dir,
    projectId: 'focus-version-demo',
    projectSummary: 'Focus expected_version MCP test',
    domains: { mcp: 'MCP server' },
  });
  const { client } = await connectMcp(['--mode', 'full', '--workspace', dir]);
  try {
    const first = await client.callTool({
      name: 'lav_focus',
      arguments: { summary: 'Legacy unversioned focus 1' },
    });
    assert.notEqual(first.isError, true);
    assert.equal(getToolText(first), 'OK focus v1: Legacy unversioned focus 1');

    const second = await client.callTool({
      name: 'lav_focus',
      arguments: { summary: 'Legacy unversioned focus 2' },
    });
    assert.notEqual(second.isError, true);
    assert.equal(getToolText(second), 'OK focus v2: Legacy unversioned focus 2');

    const conflict = await client.callTool({
      name: 'lav_focus',
      arguments: { summary: 'Stale focus update', expected_version: 1 },
    });
    assert.equal(conflict.isError, true);
    const conflictText = getToolText(conflict);
    assert.match(conflictText, /^ERROR VERSION_CONFLICT:/);
    assert.match(conflictText, /current_version=2/);

    const matched = await client.callTool({
      name: 'lav_focus',
      arguments: { summary: 'Expected-version focus 3', expected_version: 2 },
    });
    assert.notEqual(matched.isError, true);
    assert.equal(getToolText(matched), 'OK focus v3: Expected-version focus 3');
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP write successes surface projection_warning with committed, do-not-retry, and rebuild guidance', async () => {
  const dir = makeTempDir('lav-v04-projection-warning-');
  initWorkspace({
    workspace: dir,
    projectId: 'projection-warning-demo',
    projectSummary: 'Projection warning MCP test',
    domains: { mcp: 'MCP server' },
  });
  const handoffPath = path.join(dir, '.lavatory', 'HANDOFF.md');
  const { client } = await connectMcp(['--mode', 'full', '--workspace', dir]);
  try {
    fs.rmSync(handoffPath, { force: true });
    fs.mkdirSync(handoffPath);

    const saveRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'save',
        key: 'projection-warning-card',
        category: 'decision',
        domain: 'mcp',
        title: 'Projection Warning Card',
        summary: 'Write committed before handoff refresh failed',
        body: 'The committed card remains readable even when handoff refresh fails.',
        expected_version: 0,
      },
    });
    assert.notEqual(saveRes.isError, true);
    const saveText = getToolText(saveRes);
    assert.match(saveText, /^OK save projection-warning-card v1/);
    assert.match(saveText, /committed/i);
    assert.match(saveText, /do not retry/i);
    assert.match(saveText, /projection_warning=HANDOFF_REFRESH_FAILED/);
    assert.match(saveText, /rebuild --json/);
    assert.match(saveText, /lavatory rebuild --json --workspace <verified-absolute-project-root>/);
    assert.equal(saveText.includes(dir), false, 'rebuild guidance must not interpolate the workspace path');

    const focusRes = await client.callTool({
      name: 'lav_focus',
      arguments: { summary: 'Focus committed before refresh failed' },
    });
    assert.notEqual(focusRes.isError, true);
    const focusText = getToolText(focusRes);
    assert.match(focusText, /^OK focus v1:/);
    assert.match(focusText, /committed/i);
    assert.match(focusText, /do not retry/i);
    assert.match(focusText, /projection_warning=HANDOFF_REFRESH_FAILED/);
    assert.match(focusText, /rebuild --json/);

    const readRes = await client.callTool({
      name: 'lav_read',
      arguments: { keys: ['projection-warning-card'] },
    });
    assert.notEqual(readRes.isError, true);
    assert.match(getToolText(readRes), /\[projection-warning-card\]/);

    fs.rmSync(handoffPath, { recursive: true, force: true });
    const rebuild = runLauncher(['rebuild', '--workspace', dir, '--json']);
    assert.equal(rebuild.error, undefined);
    assert.equal(rebuild.status, 0, rebuild.stderr);
    assert.equal(JSON.parse(rebuild.stdout).ok, true);
    assert.equal(fs.existsSync(handoffPath), true);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP NOT_INITIALIZED guides workspace verification without creating .lavatory, explicit target reads right project across cwd, and whitespace --workspace is rejected', async () => {
  const wrongDir = makeTempDir('lav-v04-wrong-cwd-');
  const targetDir = makeTempDir('lav-v04-target-ws-');
  try {
    initWorkspace({
      workspace: targetDir,
      projectId: 'explicit-target-demo',
      projectSummary: 'Explicit target workspace test',
      domains: { core: 'Core domain' },
    });
    const saved = saveCard({
      workspace: targetDir,
      key: 'target-workspace-card',
      category: 'decision',
      domain: 'core',
      title: 'Target Workspace Card',
      summary: 'Explicit target sentinel',
      body: 'Card stored only in the explicit target workspace.',
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true);

    // 1. Wrong cwd -> actionable NOT_INITIALIZED guidance, no .lavatory/ created
    const wrongMcp = await connectMcp([], { cwd: wrongDir });
    try {
      const mapRes = await wrongMcp.client.callTool({ name: 'lav_map', arguments: {} });
      assert.equal(mapRes.isError, true);
      const text = getToolText(mapRes);
      assert.match(text, /^ERROR NOT_INITIALIZED:/);
      assert.equal(text.includes(fs.realpathSync.native(wrongDir)), true);
      assert.doesNotMatch(text, /Run "lavatory init" first/i);
      assert.match(text, /verify/i);
      assert.match(text, /target project/i);
      assert.match(text, /--workspace/);
      assert.match(text, /LAVATORY_WORKSPACE/);
      assert.match(text, /restart/i);
      assert.equal(fs.existsSync(path.join(wrongDir, '.lavatory')), false);
    } finally {
      await wrongMcp.client.close();
    }

    // 2. Explicit --workspace with different cwd reads the target project and never creates .lavatory/ in wrongDir
    const flagMcp = await connectMcp(['--workspace', targetDir], { cwd: wrongDir });
    try {
      const readRes = await flagMcp.client.callTool({
        name: 'lav_read',
        arguments: { keys: ['target-workspace-card'] },
      });
      assert.notEqual(readRes.isError, true);
      const readText = getToolText(readRes);
      assert.match(readText, /\[target-workspace-card\]/);
      assert.match(readText, /Explicit target sentinel/);
      assert.equal(fs.existsSync(path.join(wrongDir, '.lavatory')), false);
    } finally {
      await flagMcp.client.close();
    }

    // 3. Explicit LAVATORY_WORKSPACE with different cwd also reads the target project
    const envMcp = await connectMcp([], {
      cwd: wrongDir,
      env: { LAVATORY_WORKSPACE: targetDir },
    });
    try {
      const mapRes = await envMcp.client.callTool({ name: 'lav_map', arguments: {} });
      assert.notEqual(mapRes.isError, true);
      assert.match(getToolText(mapRes), /target-workspace-card/);
      assert.equal(fs.existsSync(path.join(wrongDir, '.lavatory')), false);
    } finally {
      await envMcp.client.close();
    }

    // 4. Whitespace-only --workspace (separate-form and equals-form) fails fast rather than falling back to cwd
    const separateWhitespace = runLauncher(['--workspace', '   '], { cwd: targetDir });
    assert.equal(separateWhitespace.error, undefined, 'whitespace --workspace should not hang');
    assert.equal(separateWhitespace.status, 1);
    assert.match(separateWhitespace.stderr, /Missing value for --workspace\./);

    const equalsWhitespace = runLauncher(['--workspace=   '], { cwd: targetDir });
    assert.equal(equalsWhitespace.error, undefined, 'whitespace --workspace= should not hang');
    assert.equal(equalsWhitespace.status, 1);
    assert.match(equalsWhitespace.stderr, /Missing value for --workspace\./);
  } finally {
    fs.rmSync(wrongDir, { recursive: true, force: true });
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
});

function initRoot(dir, projectId, label, menuText) {
  initWorkspace({ workspace: dir, projectId, projectSummary: `${projectId} summary`, domains: { core: 'Core domain' } });
  const saved = saveCard({
    workspace: dir, key: 'shared-card', category: 'decision', domain: 'core',
    title: `${label} Card`, summary: `${label} summary sentinel`, body: `${label.toUpperCase()}_UNIQUE_SENTINEL body.`, expectedVersion: 0,
  });
  assert.equal(saved.ok, true);
  if (menuText) {
    fs.mkdirSync(path.join(dir, '.restaurant'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.restaurant', 'MENU.md'), menuText, 'utf8');
  }
}

function assertStrictWorkspaceSchemas(tools) {
  for (const { name, inputSchema: s } of tools) {
    assert.equal(s?.properties?.workspace?.type, 'string', `${name}: workspace string`);
    assert.equal(s?.required?.includes('workspace') ?? false, false, `${name}: workspace optional`);
    assert.equal(s?.additionalProperties, false, `${name}: strict schema`);
  }
}

const LEAK_SENTINELS = ['ALPHA_UNIQUE_SENTINEL', 'BETA_UNIQUE_SENTINEL', 'Alpha summary sentinel', 'Beta summary sentinel', 'Alpha Menu', 'Beta Menu'];

function assertMismatch(res, label) {
  assert.equal(res.isError, true, `${label}: expected error`);
  const text = getToolText(res);
  assert.match(text, /^ERROR WORKSPACE_MISMATCH:/, `${label}: ${text}`);
  for (const s of LEAK_SENTINELS) assert.equal(text.includes(s), false, `${label}: leaked ${s}`);
}

test('RC5 one-project MCP: readonly/full all tools pin B (cwd A), reject mismatches and workSpace typo, writes only B', async () => {
  const rootA = makeTempDir('lav-v05-a-');
  const rootB = makeTempDir('lav-v05-b-');
  try {
    initRoot(rootA, 'proj-alpha', 'Alpha', '# Alpha Menu\n');
    initRoot(rootB, 'proj-beta', 'Beta', '# Beta Menu\n');
    const subdir = path.join(rootB, 'nested-child');
    fs.mkdirSync(subdir, { recursive: true });
    const realB = fs.realpathSync.native(rootB);

    // readonly: 3 tools; cwd=A, LAVATORY_WORKSPACE=A, --workspace=B pins B.
    const ro = await connectMcp(['--mode', 'readonly', '--workspace', rootB], { cwd: rootA, env: { LAVATORY_WORKSPACE: rootA } });
    try {
      const listed = await ro.client.listTools();
      assert.deepEqual(listed.tools.map((t) => t.name).sort(), ['lav_map', 'lav_read', 'lav_search']);
      assertStrictWorkspaceSchemas(listed.tools);
      const map = await ro.client.callTool({ name: 'lav_map', arguments: {} });
      assert.notEqual(map.isError, true); const mapText = getToolText(map);
      assert.match(mapText, /Beta summary sentinel/); assert.doesNotMatch(mapText, /Alpha summary sentinel/);
      const read = await ro.client.callTool({ name: 'lav_read', arguments: { keys: ['shared-card'], full: true, workspace: rootB } });
      assert.notEqual(read.isError, true); const readText = getToolText(read);
      assert.match(readText, /BETA_UNIQUE_SENTINEL/); assert.doesNotMatch(readText, /ALPHA_UNIQUE_SENTINEL/);
      const search = await ro.client.callTool({ name: 'lav_search', arguments: { query: 'BETA_UNIQUE_SENTINEL', workspace: realB } });
      assert.notEqual(search.isError, true); const searchText = getToolText(search);
      assert.match(searchText, /shared-card/); assert.doesNotMatch(searchText, /ALPHA_UNIQUE_SENTINEL/);
      const menu = await ro.client.callTool({ name: 'lav_read', arguments: { public_menu: true } });
      assert.equal(getToolText(menu), '# Beta Menu\n');
      const typoRead = await ro.client.callTool({ name: 'lav_read', arguments: { keys: ['shared-card'], workSpace: rootA } });
      assert.equal(typoRead.isError, true);
      assert.doesNotMatch(getToolText(typoRead), /ALPHA_UNIQUE_SENTINEL|BETA_UNIQUE_SENTINEL/);

      const badTargets = [rootA, subdir, '.', './nested-child', path.relative(rootA, rootB) || '.', '', '   '];
      for (const workspace of badTargets) {
        const tag = JSON.stringify(workspace);
        assertMismatch(await ro.client.callTool({ name: 'lav_map', arguments: { workspace } }), `ro lav_map ${tag}`);
        assertMismatch(await ro.client.callTool({ name: 'lav_search', arguments: { query: 'shared', workspace } }), `ro lav_search ${tag}`);
        assertMismatch(await ro.client.callTool({ name: 'lav_read', arguments: { keys: ['shared-card'], workspace } }), `ro lav_read ${tag}`);
        assertMismatch(await ro.client.callTool({ name: 'lav_read', arguments: { public_menu: true, workspace } }), `ro menu ${tag}`);
      }
    } finally {
      await ro.client.close();
    }

    // full: all 5 tools and public_menu succeed on pinned B; mismatches rejected on every tool.
    const full = await connectMcp(['--mode', 'full', '--workspace', rootB], { cwd: rootA });
    try {
      const listed = await full.client.listTools();
      assert.deepEqual(listed.tools.map((t) => t.name).sort(), ['lav_focus', 'lav_map', 'lav_read', 'lav_search', 'lav_write']);
      assertStrictWorkspaceSchemas(listed.tools);
      const map = await full.client.callTool({ name: 'lav_map', arguments: { workspace: rootB } });
      assert.notEqual(map.isError, true); assert.match(getToolText(map), /Beta summary sentinel/);
      const search = await full.client.callTool({ name: 'lav_search', arguments: { query: 'BETA_UNIQUE_SENTINEL' } });
      assert.notEqual(search.isError, true); assert.match(getToolText(search), /shared-card/);
      const menu = await full.client.callTool({ name: 'lav_read', arguments: { public_menu: true, workspace: rootB } });
      assert.equal(getToolText(menu), '# Beta Menu\n');

      const badTargets = [rootA, subdir, '.', path.relative(rootA, rootB) || '.', '', '   '];
      for (const workspace of badTargets) {
        const tag = JSON.stringify(workspace);
        assertMismatch(await full.client.callTool({ name: 'lav_map', arguments: { workspace } }), `full lav_map ${tag}`);
        assertMismatch(await full.client.callTool({ name: 'lav_search', arguments: { query: 'shared', workspace } }), `full lav_search ${tag}`);
        assertMismatch(await full.client.callTool({ name: 'lav_read', arguments: { keys: ['shared-card'], workspace } }), `full lav_read ${tag}`);
        assertMismatch(await full.client.callTool({ name: 'lav_read', arguments: { public_menu: true, workspace } }), `full menu ${tag}`);
        assertMismatch(await full.client.callTool({ name: 'lav_focus', arguments: { summary: 'Blocked focus', workspace } }), `full lav_focus ${tag}`);
        const writeArgs = { action: 'save', key: 'blocked-write', category: 'note', domain: 'core', title: 'Blocked', summary: 'No write', body: 'NO_WRITE', expected_version: 0, workspace };
        assertMismatch(await full.client.callTool({ name: 'lav_write', arguments: writeArgs }), `full lav_write ${tag}`);
      }

      const typo = await full.client.callTool({ name: 'lav_write', arguments: { workSpace: rootB, action: 'save', key: 'typo-write', category: 'note', domain: 'core', title: 'Typo', summary: 'No write', body: 'NO_WRITE', expected_version: 0 } });
      assert.equal(typo.isError, true);
      assert.match(getToolText(typo), /workSpace|unrecognized|invalid/i);

      const save = await full.client.callTool({ name: 'lav_write', arguments: { action: 'save', key: 'only-in-b', category: 'decision', domain: 'core', title: 'Only In B', summary: 'Only B', body: 'ONLY_IN_B_SENTINEL', expected_version: 0, workspace: rootB } });
      assert.equal(getToolText(save), 'OK save only-in-b v1');
      const patch = await full.client.callTool({ name: 'lav_write', arguments: { action: 'patch', key: 'shared-card', old_text: 'BETA_UNIQUE_SENTINEL body.', new_text: 'BETA_UPDATED_SENTINEL body.', expected_version: 1, workspace: realB } });
      assert.equal(getToolText(patch), 'OK patch shared-card v2');
      const focus = await full.client.callTool({ name: 'lav_focus', arguments: { summary: 'Focus B only' } });
      assert.equal(getToolText(focus), 'OK focus v1: Focus B only');

      const readB = await full.client.callTool({ name: 'lav_read', arguments: { keys: ['shared-card', 'only-in-b', 'current'], full: true } });
      assert.notEqual(readB.isError, true); const textB = getToolText(readB);
      assert.match(textB, /BETA_UPDATED_SENTINEL/); assert.match(textB, /ONLY_IN_B_SENTINEL/); assert.match(textB, /Focus B only/);
      const blocked = await full.client.callTool({ name: 'lav_read', arguments: { keys: ['blocked-write', 'typo-write'] } });
      assert.equal(blocked.isError, true); assert.match(getToolText(blocked), /^ERROR NOT_FOUND:/);
    } finally {
      await full.client.close();
    }

    // Separate pinned MCP for A proves A is unchanged by B writes or blocked calls.
    const pinnedA = await connectMcp(['--mode', 'full', '--workspace', rootA], { cwd: rootB });
    try {
      const readA = await pinnedA.client.callTool({ name: 'lav_read', arguments: { keys: ['shared-card'], full: true } });
      assert.notEqual(readA.isError, true); const readAText = getToolText(readA);
      assert.match(readAText, /ALPHA_UNIQUE_SENTINEL/); assert.doesNotMatch(readAText, /BETA_UPDATED_SENTINEL|ONLY_IN_B_SENTINEL/);
      for (const key of ['only-in-b', 'current', 'blocked-write', 'typo-write']) {
        const miss = await pinnedA.client.callTool({ name: 'lav_read', arguments: { keys: [key] } });
        assert.equal(miss.isError, true); assert.match(getToolText(miss), /^ERROR NOT_FOUND:/);
      }
    } finally {
      await pinnedA.client.close();
    }
  } finally {
    for (const dir of [rootA, rootB]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RC5 startup rejects retired LAVATORY_WORKSPACES and missing roots while existing uninitialized root stays NOT_INITIALIZED', async () => {
  const rootA = makeTempDir('lav-v05-start-a-');
  const rootB = makeTempDir('lav-v05-start-b-');
  const uninit = makeTempDir('lav-v05-uninit-');
  const scratch = makeTempDir('lav-v05-missing-');
  const missing = path.join(scratch, 'absent-root');
  try {
    initRoot(rootA, 'start-a', 'Alpha');
    initRoot(rootB, 'start-b', 'Beta');
    const retired = runLauncher(['--mode', 'readonly', '--workspace', rootA], { env: { LAVATORY_WORKSPACES: JSON.stringify([rootB]) }, timeout: 5000 });
    assert.equal(retired.error, undefined);
    assert.equal(retired.status, 1, retired.stdout);
    assert.match(retired.stderr, /LAVATORY_WORKSPACES/);
    assert.match(retired.stderr, /migrat|--workspace|single|one\b.*\bproject|separate|remove|retire/i);

    for (const [extraArgs, extraEnv] of [
      [['--workspace', missing], {}],
      [[], { LAVATORY_WORKSPACE: missing }],
    ]) {
      const res = runLauncher(['--mode', 'readonly', ...extraArgs], { cwd: rootA, env: extraEnv, timeout: 5000 });
      assert.equal(res.error, undefined, 'missing startup root should fail fast');
      assert.equal(res.status, 1, res.stdout);
      assert.match(res.stderr, /does not exist|not exist|not found|missing|not a directory|ENOENT/i);
      assert.match(res.stderr, /workspace|directory|path/i);
    }
    assert.equal(fs.existsSync(missing), false);

    const { client } = await connectMcp(['--mode', 'readonly', '--workspace', uninit]);
    try {
      const mapRes = await client.callTool({ name: 'lav_map', arguments: {} });
      assert.equal(mapRes.isError, true); assert.match(getToolText(mapRes), /^ERROR NOT_INITIALIZED:/);
      assert.equal(fs.existsSync(path.join(uninit, '.lavatory')), false);
    } finally {
      await client.close();
    }
  } finally {
    for (const dir of [rootA, rootB, uninit, scratch]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RC5 symlink boot alias accepts canonical B and rejects retargeted alias on later calls', async () => {
  const rootA = makeTempDir('lav-v05-link-a-');
  const rootB = makeTempDir('lav-v05-link-b-');
  const linkParent = makeTempDir('lav-v05-link-parent-');
  const link = path.join(linkParent, 'project-link');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    initRoot(rootA, 'link-a', 'Alpha');
    initRoot(rootB, 'link-b', 'Beta');
    fs.symlinkSync(rootB, link, linkType);
    const { client } = await connectMcp(['--mode', 'readonly', '--workspace', link]);
    try {
      const readAlias = await client.callTool({ name: 'lav_read', arguments: { keys: ['shared-card'], full: true, workspace: link } });
      assert.notEqual(readAlias.isError, true); assert.match(getToolText(readAlias), /BETA_UNIQUE_SENTINEL/);
      const readCanonical = await client.callTool({ name: 'lav_read', arguments: { keys: ['shared-card'], full: true, workspace: fs.realpathSync.native(rootB) } });
      assert.notEqual(readCanonical.isError, true); assert.match(getToolText(readCanonical), /BETA_UNIQUE_SENTINEL/);
      const readOmitted = await client.callTool({ name: 'lav_read', arguments: { keys: ['shared-card'], full: true } });
      assert.notEqual(readOmitted.isError, true); assert.match(getToolText(readOmitted), /BETA_UNIQUE_SENTINEL/);

      fs.unlinkSync(link);
      fs.symlinkSync(rootA, link, linkType);
      assertMismatch(await client.callTool({ name: 'lav_read', arguments: { keys: ['shared-card'], full: true, workspace: link } }), 'retarget alias');
      assertMismatch(await client.callTool({ name: 'lav_read', arguments: { keys: ['shared-card'], full: true } }), 'retarget omitted');
    } finally {
      await client.close();
    }
  } finally {
    try {
      fs.unlinkSync(link);
    } catch {}
    for (const dir of [rootA, rootB, linkParent]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('focus version and UTC timestamp stay consistent across lav_map, lav_read all, CLI map, and HANDOFF.md', async () => {
  const dir = makeTempDir('lav-focus-stamp-');
  const oldSummary = 'OLD_FOCUS_SUMMARY_SENTINEL';
  const latestSummary = 'LATEST_FOCUS_SUMMARY_SENTINEL';
  const stampPattern = /^(\[v2 · \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\])$/;

  try {
    initWorkspace({
      workspace: dir,
      projectId: 'focus-stamp-demo',
      projectSummary: 'Focus stamp contract test',
      domains: { core: 'Core domain' },
    });

    const full = await connectMcp(['--mode', 'full', '--workspace', dir]);
    try {
      const first = await full.client.callTool({ name: 'lav_focus', arguments: { summary: oldSummary } });
      assert.notEqual(first.isError, true);
      assert.equal(getToolText(first), `OK focus v1: ${oldSummary}`);

      const second = await full.client.callTool({ name: 'lav_focus', arguments: { summary: latestSummary } });
      assert.notEqual(second.isError, true);
      assert.equal(getToolText(second), `OK focus v2: ${latestSummary}`);
    } finally {
      await full.client.close();
    }

    let mapText;
    let readAllText;
    const ro = await connectMcp(['--workspace', dir]);
    try {
      const mapRes = await ro.client.callTool({ name: 'lav_map', arguments: {} });
      assert.notEqual(mapRes.isError, true);
      mapText = getToolText(mapRes);

      const readRes = await ro.client.callTool({ name: 'lav_read', arguments: { all: true } });
      assert.notEqual(readRes.isError, true);
      readAllText = getToolText(readRes);
    } finally {
      await ro.client.close();
    }

    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const cliRes = spawnSync(process.execPath, [shimPath, 'map'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 5000,
      env: makeChildEnv(),
    });
    assert.equal(cliRes.error, undefined);
    assert.equal(cliRes.status, 0, cliRes.stderr);
    const cliMapText = cliRes.stdout;

    const handoffText = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');

    const surfaces = [
      { name: 'lav_map', text: mapText, prefix: `Focus: ${latestSummary} ` },
      { name: 'lav_read all', text: readAllText, prefix: `Focus: ${latestSummary} ` },
      { name: 'lav.mjs map', text: cliMapText, prefix: `Focus: ${latestSummary} ` },
      { name: 'HANDOFF.md', text: handoffText, prefix: `- ${latestSummary} ` },
    ];

    let expectedStamp = null;
    for (const { name, text, prefix } of surfaces) {
      assert.equal(text.includes(oldSummary), false, `${name} must not contain old focus summary`);
      const line = text
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .find((l) => l.startsWith(prefix));
      assert.ok(line, `${name} must show latest focus line starting with ${JSON.stringify(prefix)}; got:\n${text}`);
      const suffix = line.slice(prefix.length);
      assert.match(suffix, stampPattern, `${name} focus line must end with [v2 · YYYY-MM-DD HH:mm UTC], got: ${line}`);
      if (expectedStamp === null) expectedStamp = suffix;
      else assert.equal(suffix, expectedStamp, `${name} stamp must match ${expectedStamp}, got: ${suffix}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP patch summary updates summary and body atomically, preserves when omitted, rejects invalid or stale patches, and syncs FTS and HANDOFF', async () => {
  const dir = makeTempDir('lav-mcp-patch-summary-');
  const key = 'mcp-patch-summary-card';
  const oldSummary = 'mcpsummaryoldtok initial summary';
  const newSummary = 'mcpsummarynewtok updated summary';

  initWorkspace({
    workspace: dir,
    projectId: 'mcp-patch-summary-demo',
    projectSummary: 'MCP patch summary regression test',
    domains: { core: 'Core domain' },
  });
  assert.equal(saveCard({
    workspace: dir,
    key,
    category: 'note',
    domain: 'core',
    title: 'MCP Patch Summary Card',
    summary: oldSummary,
    body: 'mcpsummarybodyold baseline body.',
    expectedVersion: 0,
  }).ok, true);

  const readCard = () => {
    const res = readCards({ workspace: dir, keys: [key], full: true });
    assert.equal(res.ok, true, res.message);
    return res.cards[0];
  };
  const { client } = await connectMcp(['--mode', 'full', '--workspace', dir]);
  const patch = (args) => client.callTool({ name: 'lav_write', arguments: { action: 'patch', key, ...args } });

  try {
    const ok1 = await patch({ old_text: 'mcpsummarybodyold', new_text: 'mcpsummarybodymid', summary: newSummary, expected_version: 1 });
    assert.notEqual(ok1.isError, true);
    assert.equal(getToolText(ok1), `OK patch ${key} v2`);
    const v2 = readCard();
    assert.equal(v2.summary, newSummary);
    assert.equal(v2.body, 'mcpsummarybodymid baseline body.');
    assert.equal(v2.version, 2);

    const ok2 = await patch({ old_text: 'mcpsummarybodymid', new_text: 'mcpsummarybodyfinal', expected_version: 2 });
    assert.notEqual(ok2.isError, true);
    assert.equal(getToolText(ok2), `OK patch ${key} v3`);
    const v3 = readCard();
    assert.equal(v3.summary, newSummary);
    assert.equal(v3.body, 'mcpsummarybodyfinal baseline body.');
    assert.equal(v3.version, 3);

    for (const [args, pattern] of [
      [{ old_text: 'mcpsummarybodyfinal', new_text: 'mcpsummarybodybad', summary: 'X'.repeat(121), expected_version: 3 }, /^ERROR INVALID_INPUT:/],
      [{ old_text: 'mcpsummarybodyfinal', new_text: 'mcpsummarybodystale', summary: 'mcpsummarystaletok', expected_version: 2 }, /^ERROR VERSION_CONFLICT:.*\(current_version=3\)$/],
    ]) {
      const err = await patch(args);
      assert.equal(err.isError, true);
      assert.match(getToolText(err), pattern);
      const after = readCard();
      assert.deepEqual([after.summary, after.body, after.version], [v3.summary, v3.body, v3.version]);
    }

    const hit = await client.callTool({ name: 'lav_search', arguments: { query: 'mcpsummarynewtok' } });
    assert.notEqual(hit.isError, true);
    assert.match(getToolText(hit), new RegExp(key));
    const miss = await client.callTool({ name: 'lav_search', arguments: { query: 'mcpsummaryoldtok' } });
    assert.notEqual(miss.isError, true);
    assert.doesNotMatch(getToolText(miss), new RegExp(key));

    const handoff = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.equal(handoff.includes(newSummary), true);
    assert.equal(handoff.includes(oldSummary), false);
    assert.equal(handoff.includes('mcpsummarybodyfinal'), true);
    assert.equal(handoff.includes('mcpsummarybodyold'), false);
    assert.equal(handoff.includes('[v3]'), true);

    const summaryOnly = 'mcpsummaryonlytok single summary';
    const ok4 = await patch({ summary: summaryOnly, expected_version: 3 });
    assert.notEqual(ok4.isError, true);
    assert.equal(getToolText(ok4), `OK patch ${key} v4`);
    const v4 = readCard();
    assert.deepEqual([v4.summary, v4.body, v4.version], [summaryOnly, v3.body, 4]);

    for (const args of [
      { old_text: 'mcpsummarybodyfinal', summary: 'mcpsummaryrejtok', expected_version: 4 },
      { new_text: 'mcpsummarynewonly', expected_version: 4 },
      { expected_version: 4 },
    ]) {
      const err = await patch(args);
      assert.equal(err.isError, true);
      assert.match(getToolText(err), /^ERROR INVALID_INPUT:/);
      const after = readCard();
      assert.deepEqual([after.summary, after.body, after.version], [v4.summary, v4.body, 4]);
    }

    const delSummary = 'mcpsummarydeltok deleted with summary';
    const ok5 = await patch({ old_text: 'mcpsummarybodyfinal ', new_text: '', summary: delSummary, expected_version: 4 });
    assert.notEqual(ok5.isError, true);
    assert.equal(getToolText(ok5), `OK patch ${key} v5`);
    const v5 = readCard();
    assert.deepEqual([v5.summary, v5.body, v5.version], [delSummary, 'baseline body.', 5]);

    const ok6 = await patch({ old_text: 'baseline ', expected_version: 5 });
    assert.notEqual(ok6.isError, true);
    assert.equal(getToolText(ok6), `OK patch ${key} v6`);
    const v6 = readCard();
    assert.deepEqual([v6.summary, v6.body, v6.version], [delSummary, 'body.', 6]);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F04 stdio: lav_read header version drives one patch summary and rejects stale tamper with VERSION_CONFLICT', async () => {
  const dir = makeTempDir('lav-mcp-f04-');
  const key = 'f04-stdio-card';
  const initialSummary = 'f04 initial summary sentinel';
  const patchedSummary = 'f04 patched summary sentinel';
  const tamperedSummary = 'f04 tampered summary sentinel';
  const body = 'F04_BODY_PRESERVED_SENTINEL original card body.';
  const headerRe = /^\[([^\]]+)\][^\r\n]*\|\s*status=([^\s|]+)\s*\|[^\r\n]*\|\s*v(\d+)\b/m;

  initWorkspace({
    workspace: dir,
    projectId: 'mcp-f04-demo',
    projectSummary: 'F04 stdio version conflict test',
    domains: { core: 'Core domain' },
  });

  const { client } = await connectMcp(['--mode', 'full', '--workspace', dir]);
  try {
    const saveRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'save',
        key,
        category: 'note',
        domain: 'core',
        title: 'F04 Stdio Card',
        summary: initialSummary,
        body,
        expected_version: 0,
      },
    });
    assert.notEqual(saveRes.isError, true);
    assert.equal(getToolText(saveRes), `OK save ${key} v1`);

    const readRes = await client.callTool({
      name: 'lav_read',
      arguments: { keys: [key], full: true },
    });
    assert.notEqual(readRes.isError, true);
    const readHeader = getToolText(readRes).match(headerRe);
    assert.ok(readHeader, `Expected card header in lav_read output:\n${getToolText(readRes)}`);
    assert.equal(readHeader[1], key);
    assert.equal(readHeader[2], 'active');
    const extractedVersion = Number(readHeader[3]);
    assert.equal(Number.isInteger(extractedVersion) && extractedVersion >= 1, true);
    const expectedNextVersion = extractedVersion + 1;

    const patchRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'patch',
        key,
        summary: patchedSummary,
        expected_version: extractedVersion,
      },
    });
    assert.notEqual(patchRes.isError, true);
    assert.equal(getToolText(patchRes), `OK patch ${key} v${expectedNextVersion}`);

    const conflictRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'patch',
        key,
        summary: tamperedSummary,
        expected_version: extractedVersion,
      },
    });
    assert.equal(conflictRes.isError, true);
    assert.match(
      getToolText(conflictRes),
      new RegExp(`^ERROR VERSION_CONFLICT:.*\\(current_version=${expectedNextVersion}\\)$`),
    );

    const finalRes = await client.callTool({
      name: 'lav_read',
      arguments: { keys: [key], full: true },
    });
    assert.notEqual(finalRes.isError, true);
    const finalText = getToolText(finalRes);
    const finalHeader = finalText.match(headerRe);
    assert.ok(finalHeader, `Expected card header in final lav_read output:\n${finalText}`);
    assert.equal(finalHeader[1], key);
    assert.equal(finalHeader[2], 'active');
    assert.equal(Number(finalHeader[3]), expectedNextVersion);
    assert.equal(finalText.includes(patchedSummary), true);
    assert.equal(finalText.includes(initialSummary), false);
    assert.equal(finalText.includes(tamperedSummary), false);
    assert.equal(finalText.includes(body), true);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
