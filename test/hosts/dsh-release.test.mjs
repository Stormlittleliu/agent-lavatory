import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { apply } from '../../src/hosts/dsh-plugin.mjs';
import { initWorkspace, readMap, saveCard } from '../../src/core/lav-engine.mjs';

const PATCH_PATH = new URL('../../plugin/dsh-bundle.patch.yml', import.meta.url);

function makeTempDir(prefix = 'lav-dsh-release-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initProject(dir, id = 'dsh-release') {
  const init = initWorkspace({
    workspace: dir,
    projectId: id,
    projectSummary: 'DSH release verification project',
    domains: { core: 'Core behavior' },
  });
  assert.equal(init.ok, true);
  const saved = saveCard({
    workspace: dir,
    key: 'app-core',
    category: 'concept',
    domain: 'core',
    title: 'App core',
    summary: 'Tracks src/app.js',
    body: 'App core behavior.',
    waypoints: ['src/app.js'],
    expectedVersion: 0,
  });
  assert.equal(saved.ok, true);
  const card = readMap({ workspace: dir }).cards.find((item) => item.key === 'app-core');
  assert.ok(card);
  return card.version;
}

function readBundlePatch() {
  const raw = fs.readFileSync(PATCH_PATH, 'utf8');
  const extract = (field) => {
    const matches = [...raw.matchAll(new RegExp(`^\\s*${field}:\\s*!!js\\s+"([^"]+)"\\s*$`, 'gm'))];
    assert.equal(matches.length, 1, `expected exactly one !!js expression for ${field}`);
    return matches[0][1];
  };
  return {
    raw,
    disabledExpr: extract('disabled'),
    commandExpr: extract('command'),
    argsExpr: extract('args'),
  };
}

function evalBundlePatch({ baseUrl, cwd, env = {} }) {
  const { disabledExpr, commandExpr, argsExpr } = readBundlePatch();
  const fakeProcess = {
    execPath: process.execPath,
    env: { ...env },
    cwd: () => cwd,
    getBuiltinModule: process.getBuiltinModule.bind(process),
  };
  const run = (expr) => new Function('baseUrl', 'process', `return (${expr});`)(baseUrl, fakeProcess);
  return {
    disabled: run(disabledExpr),
    command: run(commandExpr),
    args: run(argsExpr),
  };
}

function makeInstalledProfile(dir, { includeLauncher = true } = {}) {
  const pkgDir = path.join(dir, 'node_modules', 'agent-lavatory');
  const mcpDir = path.join(pkgDir, 'src', 'mcp');
  fs.mkdirSync(mcpDir, { recursive: true });
  fs.writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({
      name: 'agent-lavatory',
      version: '0.4.2-rc.1',
      type: 'module',
      exports: {
        './launcher.mjs': './src/mcp/launcher.mjs',
      },
    }),
    'utf8',
  );
  const launcherPath = path.join(mcpDir, 'launcher.mjs');
  if (includeLauncher) {
    fs.writeFileSync(launcherPath, '#!/usr/bin/env node\n', 'utf8');
  }
  return {
    baseUrl: `${pathToFileURL(dir).href}/`,
    launcherPath: includeLauncher ? fs.realpathSync(launcherPath) : launcherPath,
  };
}

function makeCtx(workingDirectory) {
  const listeners = new Map();
  const ctx = {
    get(service) {
      if (service === 'workingDirectory' && workingDirectory !== undefined) {
        return {
          get: (session) =>
            typeof workingDirectory === 'function' ? workingDirectory(session) : workingDirectory,
        };
      }
      return undefined;
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => {
        const current = listeners.get(event) ?? [];
        const index = current.indexOf(listener);
        if (index >= 0) current.splice(index, 1);
      };
    },
  };
  return {
    ctx,
    list(event) {
      return listeners.get(event) ?? [];
    },
  };
}

test('dsh-bundle.patch.yml prefers installed launcher with no npx or network fallback', () => {
  const { raw, disabledExpr, commandExpr, argsExpr } = readBundlePatch();
  const nonComment = raw
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  for (const snippet of [nonComment, disabledExpr, commandExpr, argsExpr]) {
    assert.equal(snippet.includes('npx'), false);
    assert.equal(snippet.includes('agent-lavatory@'), false);
  }

  const profileDir = makeTempDir('lav-dsh-profile-ok-');
  const rootA = makeTempDir('lav-dsh-root-a-');
  try {
    initProject(rootA, 'root-a');
    const { baseUrl, launcherPath } = makeInstalledProfile(profileDir);
    assert.equal(fs.existsSync(path.join(rootA, '.lavatory', 'views')), false);
    const singleCard = evalBundlePatch({ baseUrl, cwd: rootA, env: {} });
    assert.equal(singleCard.disabled, true);
    assert.equal(singleCard.command, process.execPath);
    assert.deepEqual(singleCard.args, [
      launcherPath,
      '--workspace',
      path.resolve(rootA),
      '--mode',
      'readonly',
    ]);

    fs.mkdirSync(path.join(rootA, '.lavatory', 'views'), { recursive: true });
    const resolved = evalBundlePatch({ baseUrl, cwd: rootA, env: {} });
    assert.equal(resolved.disabled, false);
    assert.equal(resolved.command, process.execPath);
    assert.deepEqual(resolved.args, [
      launcherPath,
      '--workspace',
      path.resolve(rootA),
      '--mode',
      'readonly',
    ]);
  } finally {
    fs.rmSync(profileDir, { recursive: true, force: true });
    fs.rmSync(rootA, { recursive: true, force: true });
  }
});

test('dsh-bundle.patch.yml gracefully disables on missing launcher even when views exist or LAVATORY_MCP=1', () => {
  const emptyProfile = makeTempDir('lav-dsh-profile-empty-');
  const brokenProfile = makeTempDir('lav-dsh-profile-broken-');
  const rootA = makeTempDir('lav-dsh-root-a-');
  try {
    initProject(rootA, 'root-a');
    fs.mkdirSync(path.join(rootA, '.lavatory', 'views'), { recursive: true });
    const broken = makeInstalledProfile(brokenProfile, { includeLauncher: false });
    const missingBaseUrls = [
      `${pathToFileURL(emptyProfile).href}/`,
      broken.baseUrl,
      undefined,
    ];
    for (const baseUrl of missingBaseUrls) {
      for (const env of [{}, { LAVATORY_MCP: '1' }, { LAVATORY_WORKSPACE: rootA, LAVATORY_MCP: '1' }]) {
        const resolved = evalBundlePatch({ baseUrl, cwd: rootA, env });
        assert.equal(resolved.disabled, true);
        assert.equal(resolved.command, '');
        assert.deepEqual(resolved.args, []);
      }
    }
  } finally {
    fs.rmSync(emptyProfile, { recursive: true, force: true });
    fs.rmSync(brokenProfile, { recursive: true, force: true });
    fs.rmSync(rootA, { recursive: true, force: true });
  }
});

test('dsh-bundle.patch.yml resolves MCP root consistently from LAVATORY_WORKSPACE else cwd across A/B roots', () => {
  const profileDir = makeTempDir('lav-dsh-profile-ab-');
  const rootA = makeTempDir('lav-dsh-root-a-');
  const rootB = makeTempDir('lav-dsh-root-b-');
  const rootC = makeTempDir('lav-dsh-root-c-');
  try {
    initProject(rootA, 'root-a');
    initProject(rootC, 'root-c');
    fs.mkdirSync(path.join(rootA, '.lavatory', 'views'), { recursive: true });
    fs.mkdirSync(path.join(rootC, '.lavatory', 'views'), { recursive: true });
    const { baseUrl, launcherPath } = makeInstalledProfile(profileDir);

    // cwd = rootA (views present), LAVATORY_WORKSPACE unset -> enabled on rootA.
    let resolved = evalBundlePatch({ baseUrl, cwd: rootA, env: {} });
    assert.equal(resolved.disabled, false);
    assert.deepEqual(resolved.args, [launcherPath, '--workspace', path.resolve(rootA), '--mode', 'readonly']);

    // cwd = rootB (no views), LAVATORY_WORKSPACE unset -> disabled, bound to rootB.
    resolved = evalBundlePatch({ baseUrl, cwd: rootB, env: {} });
    assert.equal(resolved.disabled, true);
    assert.deepEqual(resolved.args, [launcherPath, '--workspace', path.resolve(rootB), '--mode', 'readonly']);

    // cwd = rootA (views present), LAVATORY_WORKSPACE = rootB (no views) -> disabled (views gate uses rootB).
    resolved = evalBundlePatch({ baseUrl, cwd: rootA, env: { LAVATORY_WORKSPACE: rootB } });
    assert.equal(resolved.disabled, true);
    assert.deepEqual(resolved.args, [launcherPath, '--workspace', path.resolve(rootB), '--mode', 'readonly']);

    // cwd = rootB (no views), LAVATORY_WORKSPACE = rootA (views present) -> enabled, bound to rootA.
    resolved = evalBundlePatch({ baseUrl, cwd: rootB, env: { LAVATORY_WORKSPACE: rootA } });
    assert.equal(resolved.disabled, false);
    assert.deepEqual(resolved.args, [launcherPath, '--workspace', path.resolve(rootA), '--mode', 'readonly']);

    // cwd = rootA (views present), LAVATORY_WORKSPACE = rootC (views present) -> enabled, explicitly bound to rootC.
    resolved = evalBundlePatch({ baseUrl, cwd: rootA, env: { LAVATORY_WORKSPACE: rootC } });
    assert.equal(resolved.disabled, false);
    assert.deepEqual(resolved.args, [launcherPath, '--workspace', path.resolve(rootC), '--mode', 'readonly']);

    // Whitespace-only LAVATORY_WORKSPACE falls back to cwd.
    resolved = evalBundlePatch({ baseUrl, cwd: rootA, env: { LAVATORY_WORKSPACE: '   ' } });
    assert.equal(resolved.disabled, false);
    assert.deepEqual(resolved.args, [launcherPath, '--workspace', path.resolve(rootA), '--mode', 'readonly']);

    // Relative LAVATORY_WORKSPACE resolves against cwd for both views gate and --workspace.
    resolved = evalBundlePatch({
      baseUrl,
      cwd: path.dirname(rootA),
      env: { LAVATORY_WORKSPACE: path.basename(rootA) },
    });
    assert.equal(resolved.disabled, false);
    assert.deepEqual(resolved.args, [launcherPath, '--workspace', path.resolve(rootA), '--mode', 'readonly']);

    // Force opt-in LAVATORY_MCP=1 works when launcher is ready even without views, keeping readonly default.
    resolved = evalBundlePatch({
      baseUrl,
      cwd: rootA,
      env: { LAVATORY_WORKSPACE: rootB, LAVATORY_MCP: '1' },
    });
    assert.equal(resolved.disabled, false);
    assert.equal(resolved.command, process.execPath);
    assert.deepEqual(resolved.args, [launcherPath, '--workspace', path.resolve(rootB), '--mode', 'readonly']);
  } finally {
    fs.rmSync(profileDir, { recursive: true, force: true });
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
    fs.rmSync(rootC, { recursive: true, force: true });
  }
});

test('DSH shadow plugin skips mismatched workspace signals across A/B roots', async () => {
  const rootA = makeTempDir('lav-dsh-shadow-a-');
  const rootB = makeTempDir('lav-dsh-shadow-b-');
  let dispose = null;
  try {
    const versionA = initProject(rootA, 'shadow-a');
    initProject(rootB, 'shadow-b');
    let serviceCwd = rootA;
    const mock = makeCtx(() => serviceCwd);
    dispose = apply(mock.ctx, { shadow: true, workspace: rootA });
    await dispose.ready();
    const [handler] = mock.list('tools/post-execute');
    const decision = { kind: 'accept' };
    const result = { isError: false, content: [] };
    const run = async (headerCwd, nextServiceCwd) => {
      serviceCwd = nextServiceCwd;
      const exec = {
        name: 'write',
        arguments: { file_path: 'src/app.js', content: 'x' },
        agent: {
          id: 'sid-shadow-ab',
          session: {
            id: 'sid-shadow-ab',
            header: { cwd: headerCwd },
          },
        },
      };
      let calls = 0;
      const got = await handler(exec, result, async () => {
        calls += 1;
        return decision;
      });
      assert.equal(got, decision);
      assert.equal(calls, 1);
    };

    await run(rootB, rootA);
    await run(rootA, rootB);
    await run(rootB, rootB);
    let stats = dispose.stats();
    assert.equal(stats.events, 3);
    assert.equal(stats.skipped, 3);
    assert.equal(stats.normalized, 0);
    assert.equal(stats.consumeCalls, 0);
    assert.equal(stats.hits, 0);

    await run(rootA, rootA);
    stats = dispose.stats();
    assert.equal(stats.events, 4);
    assert.equal(stats.skipped, 3);
    assert.equal(stats.normalized, 1);
    assert.equal(stats.consumeCalls, 1);
    assert.equal(stats.hits, 1);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version: versionA });
  } finally {
    if (dispose) dispose();
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
  }
});
