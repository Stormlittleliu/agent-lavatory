import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ENGINE_VERSION, initWorkspace, saveCard } from '../../src/core/lav-engine.mjs';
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
      assert.equal(text.includes(path.resolve(wrongDir)), true);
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

function initRoutedWorkspace(dir, { projectId, cardTitle, cardSummary, cardBody, menuText }) {
  initWorkspace({
    workspace: dir,
    projectId,
    projectSummary: `${projectId} summary`,
    domains: { core: 'Core domain' },
  });
  const saved = saveCard({
    workspace: dir,
    key: 'shared-card',
    category: 'decision',
    domain: 'core',
    title: cardTitle,
    summary: cardSummary,
    body: cardBody,
    expectedVersion: 0,
  });
  assert.equal(saved.ok, true);
  if (typeof menuText === 'string') {
    const restaurantDir = path.join(dir, '.restaurant');
    fs.mkdirSync(restaurantDir, { recursive: true });
    fs.writeFileSync(path.join(restaurantDir, 'MENU.md'), menuText, 'utf8');
  }
}

function assertOptionalWorkspaceSchema(tools) {
  for (const tool of tools) {
    assert.equal(
      tool.inputSchema?.properties?.workspace?.type,
      'string',
      `${tool.name} should declare optional string workspace`,
    );
    assert.equal(
      Array.isArray(tool.inputSchema?.required) && tool.inputSchema.required.includes('workspace'),
      false,
      `${tool.name} workspace must be optional`,
    );
  }
}

test('MCP stateless routing in readonly mode mixes map/search/read/public_menu across two roots on one connection without changing default', async () => {
  const rootA = makeTempDir('lav-v04-route-a-');
  const rootB = makeTempDir('lav-v04-route-b-');
  try {
    initRoutedWorkspace(rootA, {
      projectId: 'proj-alpha',
      cardTitle: 'Alpha Card',
      cardSummary: 'Alpha summary sentinel',
      cardBody: 'ALPHA_UNIQUE_SENTINEL body in root A.',
      menuText: '# Alpha Menu\n\nAlpha public menu.\n',
    });
    initRoutedWorkspace(rootB, {
      projectId: 'proj-beta',
      cardTitle: 'Beta Card',
      cardSummary: 'Beta summary sentinel',
      cardBody: 'BETA_UNIQUE_SENTINEL body in root B.',
      menuText: '# Beta Menu\n\nBeta public menu.\n',
    });

    const { client } = await connectMcp(['--mode', 'readonly', '--workspace', rootA], {
      env: { LAVATORY_WORKSPACES: JSON.stringify([rootB]) },
    });
    try {
      const listed = await client.listTools();
      assert.deepEqual(
        listed.tools.map((t) => t.name).sort(),
        ['lav_map', 'lav_read', 'lav_search'],
      );
      assertOptionalWorkspaceSchema(listed.tools);

      // Default (omitted workspace) -> rootA
      const mapDefault1 = await client.callTool({ name: 'lav_map', arguments: {} });
      assert.notEqual(mapDefault1.isError, true);
      const mapDefault1Text = getToolText(mapDefault1);
      assert.doesNotMatch(mapDefault1Text, /^\s*\{/);
      assert.match(mapDefault1Text, /- shared-card \(decision\): Alpha summary sentinel/);
      assert.doesNotMatch(mapDefault1Text, /Beta summary sentinel/);

      const readDefault1 = await client.callTool({
        name: 'lav_read',
        arguments: { keys: ['shared-card'], full: true },
      });
      assert.notEqual(readDefault1.isError, true);
      assert.match(getToolText(readDefault1), /ALPHA_UNIQUE_SENTINEL/);
      assert.doesNotMatch(getToolText(readDefault1), /BETA_UNIQUE_SENTINEL/);

      // Explicit rootB across map, search, read, and public_menu on the same connection
      const mapB = await client.callTool({ name: 'lav_map', arguments: { workspace: rootB } });
      assert.notEqual(mapB.isError, true);
      const mapBText = getToolText(mapB);
      assert.doesNotMatch(mapBText, /^\s*\{/);
      assert.match(mapBText, /- shared-card \(decision\): Beta summary sentinel/);
      assert.doesNotMatch(mapBText, /Alpha summary sentinel/);

      const searchB = await client.callTool({
        name: 'lav_search',
        arguments: { query: 'BETA_UNIQUE_SENTINEL', workspace: rootB },
      });
      assert.notEqual(searchB.isError, true);
      const searchBText = getToolText(searchB);
      assert.doesNotMatch(searchBText, /^\s*\{/);
      assert.match(searchBText, /- shared-card \(decision\): .*BETA_UNIQUE_SENTINEL/);
      assert.doesNotMatch(searchBText, /ALPHA_UNIQUE_SENTINEL/);

      const searchCrossB = await client.callTool({
        name: 'lav_search',
        arguments: { query: 'ALPHA_UNIQUE_SENTINEL', workspace: rootB },
      });
      assert.notEqual(searchCrossB.isError, true);
      assert.doesNotMatch(getToolText(searchCrossB), /shared-card/);

      const readB = await client.callTool({
        name: 'lav_read',
        arguments: { keys: ['shared-card'], full: true, workspace: rootB },
      });
      assert.notEqual(readB.isError, true);
      const readBText = getToolText(readB);
      assert.match(readBText, /BETA_UNIQUE_SENTINEL/);
      assert.doesNotMatch(readBText, /ALPHA_UNIQUE_SENTINEL/);

      const menuB = await client.callTool({
        name: 'lav_read',
        arguments: { public_menu: true, workspace: rootB },
      });
      assert.notEqual(menuB.isError, true);
      assert.equal(getToolText(menuB), '# Beta Menu\n\nBeta public menu.\n');

      // Windows case-insensitive canonical realpath match
      if (process.platform === 'win32') {
        const flippedB = rootB === rootB.toUpperCase() ? rootB.toLowerCase() : rootB.toUpperCase();
        const readFlippedB = await client.callTool({
          name: 'lav_read',
          arguments: { keys: ['shared-card'], full: true, workspace: flippedB },
        });
        assert.notEqual(readFlippedB.isError, true);
        assert.match(getToolText(readFlippedB), /BETA_UNIQUE_SENTINEL/);
      }

      // Stateless: omitted workspace still resolves to startup default rootA (no sticky switch)
      const mapDefault2 = await client.callTool({ name: 'lav_map', arguments: {} });
      assert.notEqual(mapDefault2.isError, true);
      const mapDefault2Text = getToolText(mapDefault2);
      assert.match(mapDefault2Text, /- shared-card \(decision\): Alpha summary sentinel/);
      assert.doesNotMatch(mapDefault2Text, /Beta summary sentinel/);

      const searchDefault2 = await client.callTool({
        name: 'lav_search',
        arguments: { query: 'ALPHA_UNIQUE_SENTINEL' },
      });
      assert.notEqual(searchDefault2.isError, true);
      const searchDefault2Text = getToolText(searchDefault2);
      assert.match(searchDefault2Text, /- shared-card \(decision\): .*ALPHA_UNIQUE_SENTINEL/);
      assert.doesNotMatch(searchDefault2Text, /BETA_UNIQUE_SENTINEL/);

      const readDefault2 = await client.callTool({
        name: 'lav_read',
        arguments: { keys: ['shared-card'], full: true },
      });
      assert.notEqual(readDefault2.isError, true);
      assert.match(getToolText(readDefault2), /ALPHA_UNIQUE_SENTINEL/);
      assert.doesNotMatch(getToolText(readDefault2), /BETA_UNIQUE_SENTINEL/);

      const menuDefault2 = await client.callTool({
        name: 'lav_read',
        arguments: { public_menu: true },
      });
      assert.notEqual(menuDefault2.isError, true);
      assert.equal(getToolText(menuDefault2), '# Alpha Menu\n\nAlpha public menu.\n');

      // Explicit startup default rootA is also selectable
      const readExplicitA = await client.callTool({
        name: 'lav_read',
        arguments: { keys: ['shared-card'], full: true, workspace: rootA },
      });
      assert.notEqual(readExplicitA.isError, true);
      assert.match(getToolText(readExplicitA), /ALPHA_UNIQUE_SENTINEL/);
    } finally {
      await client.close();
    }
  } finally {
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
  }
});

test('MCP stateless routing rejects unknown, relative, blank, descendant, and parent targets with WORKSPACE_NOT_ALLOWED before access', async () => {
  const rootA = makeTempDir('lav-v04-allow-a-');
  const rootB = makeTempDir('lav-v04-allow-b-');
  const unlistedRoot = makeTempDir('lav-v04-unlisted-');
  const unlistedEmpty = makeTempDir('lav-v04-unlisted-empty-');
  const subDir = path.join(rootB, 'nested-child');
  const parentDir = path.dirname(rootB);

  try {
    initRoutedWorkspace(rootA, {
      projectId: 'allow-a',
      cardTitle: 'Allow A',
      cardSummary: 'Allow A summary',
      cardBody: 'ALLOW_A_SENTINEL',
      menuText: '# Allow A Menu\n',
    });
    initRoutedWorkspace(rootB, {
      projectId: 'allow-b',
      cardTitle: 'Allow B',
      cardSummary: 'Allow B summary',
      cardBody: 'ALLOW_B_SENTINEL',
      menuText: '# Allow B Menu\n',
    });
    initRoutedWorkspace(unlistedRoot, {
      projectId: 'unlisted-proj',
      cardTitle: 'Unlisted Secret',
      cardSummary: 'Unlisted summary',
      cardBody: 'UNLISTED_SECRET_SENTINEL',
      menuText: '# Unlisted Secret Menu\n',
    });
    fs.mkdirSync(subDir, { recursive: true });
    initRoutedWorkspace(subDir, {
      projectId: 'nested-proj',
      cardTitle: 'Nested Child',
      cardSummary: 'Nested summary',
      cardBody: 'NESTED_CHILD_SENTINEL',
      menuText: '# Nested Menu\n',
    });

    const realA = fs.realpathSync(rootA);
    const realB = fs.realpathSync(rootB);
    const relativeToB = path.relative(rootA, rootB) || '.';
    const rejectedTargets = [
      unlistedRoot,
      unlistedEmpty,
      subDir,
      parentDir,
      '.',
      './nested-child',
      relativeToB,
      '',
      '   ',
    ];

    function assertNotAllowed(res, label) {
      assert.equal(res.isError, true, `${label} should fail`);
      const text = getToolText(res);
      assert.match(text, /^ERROR WORKSPACE_NOT_ALLOWED:/, `${label} should return WORKSPACE_NOT_ALLOWED, got: ${text}`);
      assert.doesNotMatch(text, /ALLOW_A_SENTINEL|ALLOW_B_SENTINEL|UNLISTED_SECRET_SENTINEL|NESTED_CHILD_SENTINEL/);
      assert.equal(text.includes(rootA), false, `${label} must not list allowed rootA`);
      assert.equal(text.includes(rootB), false, `${label} must not list allowed rootB`);
      assert.equal(text.includes(realA), false, `${label} must not list canonical rootA`);
      assert.equal(text.includes(realB), false, `${label} must not list canonical rootB`);
    }

    const { client } = await connectMcp(['--mode', 'full', '--workspace', rootA], {
      cwd: rootA,
      env: { LAVATORY_WORKSPACES: JSON.stringify([rootB]) },
    });
    try {
      for (const badWorkspace of rejectedTargets) {
        assertNotAllowed(
          await client.callTool({ name: 'lav_map', arguments: { workspace: badWorkspace } }),
          `lav_map(${JSON.stringify(badWorkspace)})`,
        );
        assertNotAllowed(
          await client.callTool({ name: 'lav_search', arguments: { query: 'shared', workspace: badWorkspace } }),
          `lav_search(${JSON.stringify(badWorkspace)})`,
        );
        assertNotAllowed(
          await client.callTool({
            name: 'lav_read',
            arguments: { keys: ['shared-card'], workspace: badWorkspace },
          }),
          `lav_read(${JSON.stringify(badWorkspace)})`,
        );
        assertNotAllowed(
          await client.callTool({
            name: 'lav_read',
            arguments: { public_menu: true, workspace: badWorkspace },
          }),
          `lav_read(public_menu, ${JSON.stringify(badWorkspace)})`,
        );
      }

      // Also verify write tools reject unlisted/relative targets before touching disk
      for (const badWorkspace of [unlistedRoot, unlistedEmpty, '.', '   ']) {
        assertNotAllowed(
          await client.callTool({
            name: 'lav_write',
            arguments: {
              action: 'save',
              key: 'blocked-write',
              category: 'note',
              domain: 'core',
              title: 'Blocked',
              summary: 'Should never commit',
              body: 'Blocked write body',
              expected_version: 0,
              workspace: badWorkspace,
            },
          }),
          `lav_write(${JSON.stringify(badWorkspace)})`,
        );
        assertNotAllowed(
          await client.callTool({
            name: 'lav_focus',
            arguments: { summary: 'Blocked focus', workspace: badWorkspace },
          }),
          `lav_focus(${JSON.stringify(badWorkspace)})`,
        );
      }

      assert.equal(fs.existsSync(path.join(unlistedEmpty, '.lavatory')), false);
    } finally {
      await client.close();
    }
  } finally {
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
    fs.rmSync(unlistedRoot, { recursive: true, force: true });
    fs.rmSync(unlistedEmpty, { recursive: true, force: true });
  }
});

test('MCP multi-root full mode requires explicit workspace on writes and explicit B only changes B', async () => {
  const rootA = makeTempDir('lav-v04-write-a-');
  const rootB = makeTempDir('lav-v04-write-b-');
  try {
    initRoutedWorkspace(rootA, {
      projectId: 'write-a',
      cardTitle: 'Shared A',
      cardSummary: 'Original A summary',
      cardBody: 'ALPHA_ORIGINAL_BODY',
    });
    initRoutedWorkspace(rootB, {
      projectId: 'write-b',
      cardTitle: 'Shared B',
      cardSummary: 'Original B summary',
      cardBody: 'BETA_ORIGINAL_BODY',
    });

    const { client } = await connectMcp(['--mode', 'full', '--workspace', rootA], {
      cwd: rootA,
      env: { LAVATORY_WORKSPACES: JSON.stringify([rootB]) },
    });
    try {
      const listed = await client.listTools();
      assert.deepEqual(
        listed.tools.map((t) => t.name).sort(),
        ['lav_focus', 'lav_map', 'lav_read', 'lav_search', 'lav_write'],
      );
      assertOptionalWorkspaceSchema(listed.tools);

      // Missing write target in multi-root mode -> ERROR WORKSPACE_REQUIRED
      const missingSave = await client.callTool({
        name: 'lav_write',
        arguments: {
          action: 'save',
          key: 'untargeted-card',
          category: 'note',
          domain: 'core',
          title: 'Untargeted',
          summary: 'Must fail',
          body: 'Should not write',
          expected_version: 0,
        },
      });
      assert.equal(missingSave.isError, true);
      assert.match(getToolText(missingSave), /^ERROR WORKSPACE_REQUIRED:/);

      const missingPatch = await client.callTool({
        name: 'lav_write',
        arguments: {
          action: 'patch',
          key: 'shared-card',
          old_text: 'ALPHA_ORIGINAL_BODY',
          new_text: 'MUTATED',
          expected_version: 1,
        },
      });
      assert.equal(missingPatch.isError, true);
      assert.match(getToolText(missingPatch), /^ERROR WORKSPACE_REQUIRED:/);

      const missingFocus = await client.callTool({
        name: 'lav_focus',
        arguments: { summary: 'Untargeted focus' },
      });
      assert.equal(missingFocus.isError, true);
      assert.match(getToolText(missingFocus), /^ERROR WORKSPACE_REQUIRED:/);

      // Explicit B writes only change B
      const patchB = await client.callTool({
        name: 'lav_write',
        arguments: {
          action: 'patch',
          key: 'shared-card',
          old_text: 'BETA_ORIGINAL_BODY',
          new_text: 'BETA_UPDATED_BODY',
          expected_version: 1,
          workspace: rootB,
        },
      });
      assert.notEqual(patchB.isError, true);
      assert.equal(getToolText(patchB), 'OK patch shared-card v2');

      const saveB = await client.callTool({
        name: 'lav_write',
        arguments: {
          action: 'save',
          key: 'only-in-b',
          category: 'decision',
          domain: 'core',
          title: 'Only In B',
          summary: 'Created only in root B',
          body: 'ONLY_IN_B_SENTINEL',
          expected_version: 0,
          workspace: rootB,
        },
      });
      assert.notEqual(saveB.isError, true);
      assert.equal(getToolText(saveB), 'OK save only-in-b v1');

      const focusB = await client.callTool({
        name: 'lav_focus',
        arguments: {
          summary: 'Focus updated in B only',
          workspace: rootB,
        },
      });
      assert.notEqual(focusB.isError, true);
      assert.equal(getToolText(focusB), 'OK focus v1: Focus updated in B only');

      // Verify B reflects all writes
      const readB = await client.callTool({
        name: 'lav_read',
        arguments: { keys: ['shared-card', 'only-in-b', 'current'], full: true, workspace: rootB },
      });
      assert.notEqual(readB.isError, true);
      const readBText = getToolText(readB);
      assert.match(readBText, /BETA_UPDATED_BODY/);
      assert.match(readBText, /ONLY_IN_B_SENTINEL/);
      assert.match(readBText, /Focus updated in B only/);

      // Verify A is completely unchanged (both omitted default and explicit rootA)
      const readADefault = await client.callTool({
        name: 'lav_read',
        arguments: { keys: ['shared-card'], full: true },
      });
      assert.notEqual(readADefault.isError, true);
      const readADefaultText = getToolText(readADefault);
      assert.match(readADefaultText, /ALPHA_ORIGINAL_BODY/);
      assert.doesNotMatch(readADefaultText, /BETA_UPDATED_BODY/);

      const readAMissingOnlyB = await client.callTool({
        name: 'lav_read',
        arguments: { keys: ['only-in-b'], workspace: rootA },
      });
      assert.equal(readAMissingOnlyB.isError, true);
      assert.match(getToolText(readAMissingOnlyB), /^ERROR NOT_FOUND:/);

      const readAMissingFocus = await client.callTool({
        name: 'lav_read',
        arguments: { keys: ['current'] },
      });
      assert.equal(readAMissingFocus.isError, true);
      assert.match(getToolText(readAMissingFocus), /^ERROR NOT_FOUND:/);
    } finally {
      await client.close();
    }

    // Empty LAVATORY_WORKSPACES=[] preserves single-root write behavior (omitted workspace allowed)
    const singleRootMcp = await connectMcp(['--mode', 'full', '--workspace', rootA], {
      env: { LAVATORY_WORKSPACES: '[]' },
    });
    try {
      const focusA = await singleRootMcp.client.callTool({
        name: 'lav_focus',
        arguments: { summary: 'Single-root focus on A' },
      });
      assert.notEqual(focusA.isError, true);
      assert.equal(getToolText(focusA), 'OK focus v1: Single-root focus on A');
    } finally {
      await singleRootMcp.client.close();
    }
  } finally {
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
  }
});

test('MCP LAVATORY_WORKSPACES rejects invalid or missing extra roots on startup while allowing missing startup default', async () => {
  const rootA = makeTempDir('lav-v04-env-a-');
  const rootB = makeTempDir('lav-v04-env-b-');
  const scratchDir = makeTempDir('lav-v04-env-scratch-');
  const missingExtra = path.join(scratchDir, 'does-not-exist-extra');
  const missingDefault = path.join(scratchDir, 'does-not-exist-default');
  const regularFile = path.join(scratchDir, 'not-a-dir.txt');
  fs.writeFileSync(regularFile, 'plain file', 'utf8');

  try {
    initRoutedWorkspace(rootA, {
      projectId: 'env-a',
      cardTitle: 'Env A Card',
      cardSummary: 'Env A summary',
      cardBody: 'ENV_A_SENTINEL',
    });
    initRoutedWorkspace(rootB, {
      projectId: 'env-b',
      cardTitle: 'Env B Card',
      cardSummary: 'Env B summary',
      cardBody: 'ENV_B_SENTINEL',
    });

    const invalidEnvValues = [
      '{not-json',
      '{"path":"' + rootB.replace(/\\/g, '\\\\') + '"}',
      JSON.stringify(rootB),
      JSON.stringify([123]),
      JSON.stringify(['']),
      JSON.stringify(['   ']),
      JSON.stringify(['./relative-root']),
      JSON.stringify([missingExtra]),
      JSON.stringify([regularFile]),
    ];

    for (const rawValue of invalidEnvValues) {
      const res = runLauncher(['--mode', 'readonly', '--workspace', rootA], {
        env: { LAVATORY_WORKSPACES: rawValue },
        timeout: 5000,
      });
      assert.equal(res.error, undefined, `invalid LAVATORY_WORKSPACES=${rawValue} should fail fast`);
      assert.equal(res.status, 1, `invalid LAVATORY_WORKSPACES=${rawValue} should exit 1`);
      assert.ok(res.stderr.trim().length > 0, `invalid LAVATORY_WORKSPACES=${rawValue} should write stderr`);
    }

    // Missing startup default is still allowed on startup; valid extra rootB remains reachable
    const missingDefaultMcp = await connectMcp(['--mode', 'readonly', '--workspace', missingDefault], {
      env: { LAVATORY_WORKSPACES: JSON.stringify([rootB]) },
    });
    try {
      const defaultMap = await missingDefaultMcp.client.callTool({ name: 'lav_map', arguments: {} });
      assert.equal(defaultMap.isError, true);
      assert.match(getToolText(defaultMap), /^ERROR NOT_INITIALIZED:/);
      assert.equal(fs.existsSync(path.join(missingDefault, '.lavatory')), false);

      const extraMap = await missingDefaultMcp.client.callTool({
        name: 'lav_map',
        arguments: { workspace: rootB },
      });
      assert.notEqual(extraMap.isError, true);
      const extraMapText = getToolText(extraMap);
      assert.match(extraMapText, /- shared-card \(decision\): Env B summary/);
      assert.doesNotMatch(extraMapText, /Env A summary/);
    } finally {
      await missingDefaultMcp.client.close();
    }

    // Startup default precedence (--workspace > LAVATORY_WORKSPACE > cwd) preserved with LAVATORY_WORKSPACES
    const precedenceMcp = await connectMcp(['--mode', 'readonly', '--workspace', rootA], {
      cwd: scratchDir,
      env: {
        LAVATORY_WORKSPACE: rootB,
        LAVATORY_WORKSPACES: JSON.stringify([rootB]),
      },
    });
    try {
      const mapRes = await precedenceMcp.client.callTool({ name: 'lav_map', arguments: {} });
      assert.notEqual(mapRes.isError, true);
      const mapText = getToolText(mapRes);
      assert.match(mapText, /- shared-card \(decision\): Env A summary/);
      assert.doesNotMatch(mapText, /Env B summary/);
    } finally {
      await precedenceMcp.client.close();
    }
  } finally {
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
});
