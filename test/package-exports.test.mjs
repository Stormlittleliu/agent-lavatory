import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// 0.2.0 shipped these one-line root forwarding modules. They are deleted in
// 0.2.1, but every old `agent-lavatory/<name>.mjs` subpath remains a public
// alias mapped explicitly to the original src implementation. Other valid
// package paths keep the 0.2.0 `"./*": "./*"` wildcard for compatibility.
const OLD_SHIM_TO_SRC = {
  'freshness.mjs': 'src/core/freshness.mjs',
  'history-evidence.mjs': 'src/history/history-evidence.mjs',
  'history-mcp.mjs': 'src/history/history-mcp.mjs',
  'history-project.mjs': 'src/history/history-project.mjs',
  'history-public.mjs': 'src/history/history-public.mjs',
  'history-query.mjs': 'src/history/history-query.mjs',
  'history-search.mjs': 'src/history/history-search.mjs',
  'init-cli.mjs': 'src/cli/init-cli.mjs',
  'local-capture.mjs': 'src/capture/local-capture.mjs',
  'local-capture-registry.mjs': 'src/capture/local-capture-registry.mjs',
  'local-import.mjs': 'src/capture/local-import.mjs',
  'local-project.mjs': 'src/core/local-project.mjs',
  'patch.mjs': 'src/core/patch.mjs',
  'project.mjs': 'src/core/project.mjs',
  'prompts-mcp.mjs': 'src/mcp/prompts-mcp.mjs',
  'residue.mjs': 'src/capture/residue.mjs',
  'residue-retention.mjs': 'src/capture/residue-retention.mjs',
  'residue-schema.mjs': 'src/capture/residue-schema.mjs',
  'store.mjs': 'src/core/store.mjs',
};

// Root entries that keep their own shebang/direct-execution wrapper and
// therefore stay as real files. Their exported bindings still come from src.
const RETAINED_ROOT_ENTRY_TO_SRC = {
  'cli.mjs': 'src/cli/cli.mjs',
  'build-antigravity.mjs': 'src/hosts/build-antigravity.mjs',
  'build-claude.mjs': 'src/hosts/build-claude.mjs',
  'build-codex.mjs': 'src/hosts/build-codex.mjs',
  'build-dsh.mjs': 'src/hosts/build-dsh.mjs',
  'antigravity-residue-hook.mjs': 'src/hosts/antigravity-residue-hook.mjs',
  'claude-residue-hook.mjs': 'src/hosts/claude-residue-hook.mjs',
  'codex-residue-hook.mjs': 'src/hosts/codex-residue-hook.mjs',
  'history-cli.mjs': 'src/history/history-cli.mjs',
  'residue-cli.mjs': 'src/capture/residue-cli.mjs',
};

// These src modules start an MCP stdio server or launcher when imported, so
// they must only be resolved (never evaluated) by this test.
const SIDE_EFFECT_ONLY_SRC_MODULES = new Set([
  'src/mcp/launcher.mjs',
  'src/mcp/server.mjs',
]);

function listFiles(dir, rel = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(fullPath, relPath));
    else if (entry.isFile()) out.push(relPath);
  }
  return out;
}

function real(target) {
  return process.platform === 'win32'
    ? fs.realpathSync.native(target).toLowerCase()
    : fs.realpathSync.native(target);
}

function resolvePackageSpecifier(specifier) {
  return fileURLToPath(import.meta.resolve(specifier));
}

async function assertSameModule(viaSpecifier, directFile, label) {
  const viaPackage = await import(viaSpecifier);
  const viaDirect = await import(pathToFileURL(path.join(ROOT, directFile)).href);
  const viaKeys = Object.keys(viaPackage).sort();
  const directKeys = Object.keys(viaDirect).sort();
  assert.deepEqual(viaKeys, directKeys, `${label} export names must match ${directFile}`);
  assert.ok(directKeys.length > 0, `${label} should expose at least one export`);
  for (const key of directKeys) {
    assert.equal(
      viaPackage[key],
      viaDirect[key],
      `${label} export ${key} must be the same implementation as ${directFile}`,
    );
  }
}

test('retired root forwarding shims are removed and every old subpath maps explicitly to its src file', () => {
  const shimCount = Object.keys(OLD_SHIM_TO_SRC).length;
  assert.equal(shimCount, 19);
  for (const [shim, target] of Object.entries(OLD_SHIM_TO_SRC)) {
    assert.equal(fs.existsSync(path.join(ROOT, shim)), false, `retired shim ${shim} must not exist at the repository root`);
    assert.equal(pkg.exports[`./${shim}`], `./${target}`, `./${shim} must map explicitly to ./${target}`);
    assert.equal(fs.existsSync(path.join(ROOT, target)), true, `mapped src target ${target} must exist`);
    assert.equal(pkg.files.includes(shim), false, `retired shim ${shim} must not be listed in package.json files`);
  }

  assert.equal(pkg.exports?.['./*'], './*', 'the 0.2.0 ./* wildcard must stay for compatibility');
  for (const key of Object.keys(pkg.exports ?? {})) {
    const target = pkg.exports[key];
    assert.equal(typeof target, 'string', `exports target for ${key} must be a string`);
    assert.ok(target.startsWith('./'), `exports target for ${key} must stay inside the package`);
    if (key === './*') {
      assert.equal(target, './*', 'only the inherited ./* wildcard may map package paths to themselves');
      continue;
    }
    assert.equal(key.includes('*'), false, `only the inherited ./* wildcard is allowed (${key})`);
    const rel = path.relative(ROOT, path.resolve(ROOT, target));
    assert.ok(rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel), `exports target for ${key} must stay inside the package`);
    assert.equal(fs.existsSync(path.resolve(ROOT, target)), true, `exports target for ${key} must exist (${target})`);
  }
  for (const extensionless of ['store', 'freshness', 'history-query']) {
    assert.equal(Object.hasOwn(pkg.exports, `./${extensionless}`), false, `extensionless path ./${extensionless} must not gain an alias`);
  }

  for (const rel of listFiles(path.join(ROOT, 'src')).map((file) => `src/${file}`)) {
    if (rel.endsWith('.mjs')) {
      assert.equal(
        real(resolvePackageSpecifier(`agent-lavatory/${rel}`)),
        real(path.join(ROOT, rel)),
        `deep src module ${rel} must stay importable as in 0.2.0`,
      );
    }
  }
  for (const entry of Object.keys(RETAINED_ROOT_ENTRY_TO_SRC)) {
    assert.equal(
      real(resolvePackageSpecifier(`agent-lavatory/${entry}`)),
      real(path.join(ROOT, entry)),
      `retained root entry ${entry} must stay exported`,
    );
  }
  for (const target of new Set(Object.values(pkg.bin ?? {}))) {
    assert.equal(fs.existsSync(path.join(ROOT, target)), true, `bin target ${target} must exist`);
    assert.equal(
      real(resolvePackageSpecifier(`agent-lavatory/${target}`)),
      real(path.join(ROOT, target)),
      `bin target ${target} must stay exported`,
    );
  }
});

test('real import() of every old root module subpath returns the same bindings as its src implementation', async () => {
  for (const [shim, target] of Object.entries(OLD_SHIM_TO_SRC)) {
    await assertSameModule(`agent-lavatory/${shim}`, target, shim);
  }
});

test('retained executable root entries keep their re-exports and deep src imports stay real', async () => {
  for (const [entry, target] of Object.entries(RETAINED_ROOT_ENTRY_TO_SRC)) {
    await assertSameModule(`agent-lavatory/${entry}`, target, entry);
  }
  for (const rel of listFiles(path.join(ROOT, 'src')).map((file) => `src/${file}`)) {
    if (!rel.endsWith('.mjs') || SIDE_EFFECT_ONLY_SRC_MODULES.has(rel)) continue;
    await assertSameModule(`agent-lavatory/${rel}`, rel, rel);
  }
});

test('exports resolve for the package name itself, including dsh-plugin, dsh bundle yml, JSON and entries', async () => {
  assert.equal(real(resolvePackageSpecifier('agent-lavatory')), real(path.join(ROOT, 'launcher.mjs')));

  for (const key of Object.keys(pkg.exports)) {
    if (key === '.' || key === './*') continue;
    const specifier = `agent-lavatory/${key.slice(2)}`;
    assert.equal(
      real(resolvePackageSpecifier(specifier)),
      real(path.resolve(ROOT, pkg.exports[key])),
      `${specifier} must resolve to ${pkg.exports[key]}`,
    );
  }

  assert.equal(
    real(resolvePackageSpecifier('agent-lavatory/dsh-plugin')),
    real(path.join(ROOT, 'dsh-plugin.mjs')),
  );
  assert.equal(
    real(resolvePackageSpecifier('agent-lavatory/dsh-plugin.mjs')),
    real(path.join(ROOT, 'dsh-plugin.mjs')),
  );
  const dshPlugin = await import('agent-lavatory/dsh-plugin');
  const dshPluginWithExtension = await import('agent-lavatory/dsh-plugin.mjs');
  assert.ok(Object.keys(dshPlugin).length > 0, 'agent-lavatory/dsh-plugin must expose bindings');
  assert.deepEqual(Object.keys(dshPlugin).sort(), Object.keys(dshPluginWithExtension).sort());
  for (const key of Object.keys(dshPlugin)) {
    assert.equal(dshPlugin[key], dshPluginWithExtension[key], `dsh-plugin export ${key} must be shared`);
  }

  const bundlePath = resolvePackageSpecifier('agent-lavatory/dsh-bundle.patch.yml');
  assert.equal(real(bundlePath), real(path.join(ROOT, 'dsh-bundle.patch.yml')));
  const bundle = fs.readFileSync(bundlePath, 'utf8');
  assert.ok(bundle.includes('dsh-plugin'), 'resolved dsh-bundle.patch.yml must contain the plugin row');
  assert.equal(
    fs.readFileSync(path.join(ROOT, 'dsh-bundle.patch.yml'), 'utf8'),
    bundle,
    'exported dsh bundle yml must be the repository file',
  );

  const exportedManifest = (await import('agent-lavatory/package.json', { with: { type: 'json' } })).default;
  assert.equal(exportedManifest.name, 'agent-lavatory');
  assert.equal(exportedManifest.version, '0.2.1');

  const rootPlugin = (await import('agent-lavatory/plugin.json', { with: { type: 'json' } })).default;
  assert.equal(rootPlugin.version, '0.2.1');
  const antigravityPlugin = (
    await import('agent-lavatory/antigravity/plugin.json', { with: { type: 'json' } })
  ).default;
  assert.deepEqual(antigravityPlugin, rootPlugin);

  await assert.rejects(
    import('agent-lavatory/store'),
    (error) => ['ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_MODULE_NOT_FOUND'].includes(error?.code),
    'extensionless subpaths were not valid in 0.2.0 (the wildcard mapped to a nonexistent ./store file) and must stay unresolvable',
  );
  await assert.rejects(
    import('agent-lavatory/no-such-module.mjs'),
    (error) => ['ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_MODULE_NOT_FOUND'].includes(error?.code),
    'unknown subpaths must stay unresolvable even with the inherited ./* wildcard',
  );
});

test('packed 0.2.1 tarball is clean and its old subpaths resolve as an external installed consumer', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lavatory-package-exports-'));
  t.after(() => {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const packs = path.join(temp, 'packs');
  fs.mkdirSync(packs, { recursive: true });
  const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const npmEnv = {
    ...process.env,
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
  };
  const packed = spawnSync(
    npmCommand,
    ['pack', '--ignore-scripts', '--pack-destination', packs],
    {
      cwd: ROOT,
      env: npmEnv,
      encoding: 'utf8',
      windowsHide: true,
      shell: process.platform === 'win32',
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr || packed.stdout}`);
  const tarballs = fs.readdirSync(packs).filter((name) => name.endsWith('.tgz'));
  assert.equal(tarballs.length, 1, `expected one packed tarball, found ${tarballs.join(', ')}`);
  assert.equal(tarballs[0], 'agent-lavatory-0.2.1.tgz');
  const tarball = path.join(packs, tarballs[0]);

  const list = spawnSync('tar', ['-tzf', tarball], {
    cwd: temp,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(list.status, 0, list.stderr);
  const entries = list.stdout
    .split(/\r?\n/)
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.replaceAll('\\', '/'));
  for (const expected of [
    'package/package.json',
    'package/README.md',
    'package/LICENSE',
    'package/cli.mjs',
    'package/launcher.mjs',
    'package/server.mjs',
    'package/history-cli.mjs',
    'package/residue-cli.mjs',
    'package/build-dsh.mjs',
    'package/dsh-plugin.mjs',
    'package/dsh-bundle.patch.yml',
    'package/src/core/store.mjs',
    'package/src/history/history-mcp.mjs',
    'package/src/mcp/server.mjs',
    'package/dsh-residue-observer/index.js',
  ]) {
    assert.ok(entries.includes(expected), `packed tarball must contain ${expected}`);
  }
  for (const shim of Object.keys(OLD_SHIM_TO_SRC)) {
    assert.equal(entries.includes(`package/${shim}`), false, `packed tarball must not contain retired root shim ${shim}`);
  }
  for (const entry of entries) {
    assert.doesNotMatch(entry, /^package\/(test|node_modules|\.lavatory|\.git)(\/|$)/, `packed tarball must not contain ${entry}`);
    assert.doesNotMatch(entry, /\.(tgz|sqlite|sqlite-wal|sqlite-shm|jsonl)$/i, `packed tarball must not contain transient file ${entry}`);
  }

  const extractDir = path.join(temp, 'extract');
  fs.mkdirSync(extractDir);
  const extracted = spawnSync('tar', ['-xzf', tarball, '-C', extractDir], {
    cwd: temp,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(extracted.status, 0, extracted.stderr);
  const consumer = path.join(temp, 'consumer');
  const nodeModules = path.join(consumer, 'node_modules');
  const installedPackage = path.join(nodeModules, 'agent-lavatory');
  fs.mkdirSync(nodeModules, { recursive: true });
  fs.cpSync(path.join(extractDir, 'package'), installedPackage, { recursive: true });

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  for (const dependency of ['zod', '@modelcontextprotocol']) {
    fs.symlinkSync(
      path.join(ROOT, 'node_modules', ...dependency.split('/')),
      path.join(nodeModules, ...dependency.split('/')),
      linkType,
    );
  }

  const probeSource = [
    "import assert from 'node:assert/strict';",
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import { pathToFileURL } from 'node:url';",
    `const OLD_SHIMS = ${JSON.stringify(OLD_SHIM_TO_SRC)};`,
    "const pkgRoot = path.join(process.cwd(), 'node_modules', 'agent-lavatory');",
    'const imported = [];',
    'for (const [shim, target] of Object.entries(OLD_SHIMS)) {',
    "  const viaPackage = await import('agent-lavatory/' + shim);",
    "  const viaFile = await import(pathToFileURL(path.join(pkgRoot, ...target.split('/'))).href);",
    "  assert.deepEqual(Object.keys(viaPackage).sort(), Object.keys(viaFile).sort(), 'export names differ for ' + shim);",
    "  assert.ok(Object.keys(viaFile).length > 0, 'expected exports for ' + shim);",
    '  for (const key of Object.keys(viaFile)) {',
    "    assert.equal(viaPackage[key], viaFile[key], 'export identity differs for ' + shim + ':' + key);",
    '  }',
    '  imported.push(shim);',
    '}',
    "const installedPkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));",
    "assert.equal(installedPkg.version, '0.2.1');",
    "assert.equal(installedPkg.exports['./*'], './*');",
    "const pluginA = await import('agent-lavatory/dsh-plugin');",
    "const pluginB = await import('agent-lavatory/dsh-plugin.mjs');",
    "assert.ok(Object.keys(pluginA).length > 0, 'dsh-plugin must expose bindings');",
    "assert.deepEqual(Object.keys(pluginA).sort(), Object.keys(pluginB).sort(), 'dsh-plugin export names differ');",
    "for (const key of Object.keys(pluginA)) assert.equal(pluginA[key], pluginB[key], 'dsh-plugin export ' + key + ' differs');",
    "const yml = fs.readFileSync(new URL(import.meta.resolve('agent-lavatory/dsh-bundle.patch.yml')), 'utf8');",
    "assert.ok(yml.includes('dsh-plugin'), 'dsh-bundle.patch.yml must expose the plugin row');",
    'let extensionlessCode = null;',
    "try { await import('agent-lavatory/store'); } catch (error) { extensionlessCode = error.code; }",
    "assert.ok(['ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_MODULE_NOT_FOUND'].includes(extensionlessCode), 'extensionless store must not resolve: ' + extensionlessCode);",
    'let unknownCode = null;',
    "try { await import('agent-lavatory/no-such-module.mjs'); } catch (error) { unknownCode = error.code; }",
    "assert.ok(['ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_MODULE_NOT_FOUND'].includes(unknownCode), 'unknown subpath must not resolve: ' + unknownCode);",
    "process.stdout.write(JSON.stringify({ imported: imported.length, dshPluginExports: Object.keys(pluginA).length, extensionlessCode, unknownCode }) + '\\n');",
  ].join('\n');
  const probePath = path.join(consumer, 'probe.mjs');
  fs.writeFileSync(probePath, probeSource, 'utf8');

  const probe = spawnSync(process.execPath, [probePath], {
    cwd: consumer,
    env: { ...npmEnv, npm_config_offline: 'true' },
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(probe.status, 0, `installed consumer probe failed:\n${probe.stderr}\n${probe.stdout}`);
  const summaryLine = probe.stdout.trim().split(/\r?\n/).pop();
  const summary = JSON.parse(summaryLine);
  assert.equal(summary.imported, Object.keys(OLD_SHIM_TO_SRC).length);
  assert.ok(summary.dshPluginExports > 0);
});
