import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import {
  buildOfflineBundle,
  installOfflineBundle,
  uninstallOfflineBundle,
  verifyOfflineBundle,
} from '../scripts/build-offline-bundle.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function isolatedEnv(base, extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  const cacheDir = path.join(base, 'empty-npm-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  return {
    ...env,
    LAVATORY_HOME: path.join(base, 'lav-home'),
    npm_config_cache: cacheDir,
    npm_config_offline: 'true',
    HTTP_PROXY: 'http://127.0.0.1:9',
    HTTPS_PROXY: 'http://127.0.0.1:9',
    http_proxy: 'http://127.0.0.1:9',
    https_proxy: 'http://127.0.0.1:9',
    ...extra,
  };
}

function runNode(script, args, { cwd, env }) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
}

function parseJsonOutput(result, label) {
  const trimmed = String(result.stdout).trim();
  assert.ok(trimmed.length > 0, `${label}: empty stdout (stderr: ${result.stderr})`);
  try {
    return JSON.parse(trimmed);
  } catch (error) {
    assert.fail(`${label}: invalid JSON (${error.message}): ${trimmed.slice(0, 500)}`);
  }
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function snapshotTree(root) {
  const snapshot = {};
  const visit = (dirAbs, relDir) => {
    for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
      const fullPath = path.join(dirAbs, entry.name);
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        snapshot[relPath] = 'symlink';
      } else if (stat.isDirectory()) {
        snapshot[`${relPath}/`] = 'dir';
        visit(fullPath, relPath);
      } else if (stat.isFile()) {
        snapshot[relPath] = sha256File(fullPath);
      } else {
        snapshot[relPath] = 'other';
      }
    }
  };
  visit(root, '');
  return snapshot;
}

function flipFirstByte(filePath) {
  const original = fs.readFileSync(filePath);
  assert.ok(original.length > 0, `${filePath} must not be empty`);
  const modified = Buffer.from(original);
  modified[0] = modified[0] ^ 0x01;
  fs.writeFileSync(filePath, modified);
  return modified;
}

function parseToolResult(result, label) {
  if (result?.isError === true) {
    assert.fail(`${label}: MCP tool returned error: ${JSON.stringify(result)}`);
  }
  if (result?.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  const text = result?.content?.[0]?.text;
  assert.equal(typeof text, 'string', `${label}: MCP result has no text content`);
  return JSON.parse(text);
}

test('offline bundle builds and verifies with all package files and runtime dependencies', () => {
  const base = makeTempDir('lav-build08-offline-build-');
  try {
    const bundleDir = path.join(base, 'bundle');
    const built = buildOfflineBundle({ sourceRoot: REPO_ROOT, outDir: bundleDir });
    assert.equal(built.ok, true);
    assert.equal(built.outDir, bundleDir);
    assert.ok(built.fileCount > 0);

    const verified = verifyOfflineBundle(bundleDir);
    assert.equal(verified.ok, true, JSON.stringify(verified));
    assert.equal(verified.fileCount, built.fileCount);
    assert.ok(verified.fileCount > 0);

    const manifest = JSON.parse(
      fs.readFileSync(path.join(bundleDir, 'manifest.sha256.json'), 'utf8'),
    );
    assert.equal(manifest.format, 'agent-lavatory-offline-v1');
    assert.equal(manifest.package, 'agent-lavatory');
    assert.equal(manifest.node_engine, '>=24');
    assert.equal(manifest.version, JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version);
    const manifestPaths = Object.keys(manifest.files);
    assert.deepEqual(manifestPaths, [...manifestPaths].sort());
    assert.ok(manifestPaths.includes('payload/node_modules/agent-lavatory/cli.mjs'));
    assert.ok(manifestPaths.includes('payload/node_modules/agent-lavatory/LICENSE'));
    assert.ok(manifestPaths.includes('payload/node_modules/agent-lavatory/package.json'));
    assert.ok(manifestPaths.includes('payload/node_modules/agent-lavatory/src/core/store.mjs'));
    assert.ok(manifestPaths.includes('payload/node_modules/agent-lavatory/src/history/history-mcp.mjs'));
    assert.ok(manifestPaths.includes('payload/node_modules/agent-lavatory/src/mcp/server.mjs'));
    for (const retired of [
      'freshness.mjs',
      'history-evidence.mjs',
      'history-mcp.mjs',
      'history-project.mjs',
      'history-public.mjs',
      'history-query.mjs',
      'history-search.mjs',
      'init-cli.mjs',
      'local-capture.mjs',
      'local-capture-registry.mjs',
      'local-import.mjs',
      'local-project.mjs',
      'patch.mjs',
      'project.mjs',
      'prompts-mcp.mjs',
      'residue.mjs',
      'residue-retention.mjs',
      'residue-schema.mjs',
      'store.mjs',
    ]) {
      assert.equal(
        manifestPaths.includes(`payload/node_modules/agent-lavatory/${retired}`),
        false,
        `offline bundle must not collect retired root shim ${retired}`,
      );
    }
    assert.ok(manifestPaths.includes('payload/node_modules/@modelcontextprotocol/sdk/package.json'));
    assert.ok(manifestPaths.includes('payload/node_modules/zod/package.json'));
    assert.ok(fs.existsSync(path.join(bundleDir, 'install-offline.mjs')));

    const installer = runNode(
      path.join(bundleDir, 'install-offline.mjs'),
      ['--verify-only', '--json'],
      { cwd: base, env: isolatedEnv(base) },
    );
    assert.equal(installer.status, 0, installer.stderr);
    const installerResult = parseJsonOutput(installer, 'install-offline verify-only');
    assert.equal(installerResult.ok, true);
    assert.equal(installerResult.fileCount, built.fileCount);
  } finally {
    cleanupDir(base);
  }
});

test('offline bundle install fails closed on 1-byte tamper, missing file, and stray extra file', () => {
  const base = makeTempDir('lav-build08-offline-tamper-');
  try {
    const bundleDir = path.join(base, 'bundle');
    const built = buildOfflineBundle({ sourceRoot: REPO_ROOT, outDir: bundleDir });
    assert.equal(built.ok, true);
    const tamperedPrefix = path.join(base, 'tampered-prefix');
    const cliPath = path.join(bundleDir, 'payload', 'node_modules', 'agent-lavatory', 'cli.mjs');
    const original = fs.readFileSync(cliPath);

    const tampered = Buffer.from(original);
    tampered[0] = tampered[0] ^ 0x01;
    fs.writeFileSync(cliPath, tampered);
    const checksumFailure = installOfflineBundle({
      bundleDir,
      prefixDir: tamperedPrefix,
    });
    assert.equal(checksumFailure.ok, false);
    assert.equal(checksumFailure.code, 'CHECKSUM_MISMATCH');
    assert.equal(fs.existsSync(tamperedPrefix), false, 'tampered install must not create prefixDir');
    assert.equal(verifyOfflineBundle(bundleDir).code, 'CHECKSUM_MISMATCH');

    const installerTamper = runNode(
      path.join(bundleDir, 'install-offline.mjs'),
      ['--prefix', tamperedPrefix, '--json'],
      { cwd: base, env: isolatedEnv(base) },
    );
    assert.notEqual(installerTamper.status, 0);
    assert.equal(parseJsonOutput(installerTamper, 'install-offline tamper').code, 'CHECKSUM_MISMATCH');
    assert.equal(fs.existsSync(tamperedPrefix), false);

    fs.writeFileSync(cliPath, original);
    assert.equal(verifyOfflineBundle(bundleDir).ok, true);

    fs.renameSync(cliPath, path.join(base, 'cli.mjs.saved'));
    const missingFailure = installOfflineBundle({
      bundleDir,
      prefixDir: tamperedPrefix,
    });
    assert.equal(missingFailure.ok, false);
    assert.equal(missingFailure.code, 'MANIFEST_MISSING_FILE');
    assert.equal(verifyOfflineBundle(bundleDir).code, 'MANIFEST_MISSING_FILE');
    assert.equal(fs.existsSync(tamperedPrefix), false);
    fs.renameSync(path.join(base, 'cli.mjs.saved'), cliPath);
    assert.equal(verifyOfflineBundle(bundleDir).ok, true);

    const strayPath = path.join(bundleDir, 'payload', 'stray-extra.txt');
    fs.writeFileSync(strayPath, 'unexpected\n', 'utf8');
    const extraFailure = installOfflineBundle({
      bundleDir,
      prefixDir: tamperedPrefix,
    });
    assert.equal(extraFailure.ok, false);
    assert.equal(extraFailure.code, 'MANIFEST_EXTRA_FILE');
    assert.equal(verifyOfflineBundle(bundleDir).code, 'MANIFEST_EXTRA_FILE');
    assert.equal(fs.existsSync(tamperedPrefix), false, 'stray-file install must not create prefixDir');
    fs.rmSync(strayPath);

    const restored = verifyOfflineBundle(bundleDir);
    assert.equal(restored.ok, true);
    assert.equal(restored.fileCount, built.fileCount);

    const unownedPrefix = path.join(base, 'unowned-prefix');
    const unownedModules = path.join(unownedPrefix, 'node_modules');
    fs.mkdirSync(unownedModules, { recursive: true });
    const userFile = path.join(unownedModules, 'user-file.txt');
    fs.writeFileSync(userFile, 'user-owned\n', 'utf8');
    const guarded = installOfflineBundle({ bundleDir, prefixDir: unownedPrefix });
    assert.equal(guarded.ok, false);
    assert.equal(guarded.code, 'PREFIX_NOT_EMPTY');
    assert.equal(fs.readFileSync(userFile, 'utf8'), 'user-owned\n');
    assert.equal(
      fs.existsSync(path.join(unownedPrefix, '.agent-lavatory-install.json')),
      false,
    );

    const installerGuarded = runNode(
      path.join(bundleDir, 'install-offline.mjs'),
      ['--prefix', unownedPrefix, '--json'],
      { cwd: base, env: isolatedEnv(base) },
    );
    assert.notEqual(installerGuarded.status, 0);
    assert.equal(
      parseJsonOutput(installerGuarded, 'install-offline guard').code,
      'PREFIX_NOT_EMPTY',
    );
    assert.equal(fs.readFileSync(userFile, 'utf8'), 'user-owned\n');

    const invalidMarkerPrefix = path.join(base, 'invalid-marker-prefix');
    fs.mkdirSync(path.join(invalidMarkerPrefix, 'node_modules'), { recursive: true });
    fs.writeFileSync(
      path.join(invalidMarkerPrefix, '.agent-lavatory-install.json'),
      JSON.stringify({ format: 'agent-lavatory-offline-v1', package: 'other' }),
      'utf8',
    );
    const invalidUninstall = uninstallOfflineBundle({ prefixDir: invalidMarkerPrefix });
    assert.equal(invalidUninstall.ok, false);
    assert.equal(invalidUninstall.code, 'INSTALL_MARKER_INVALID');
    assert.equal(fs.existsSync(path.join(invalidMarkerPrefix, 'node_modules')), true);
  } finally {
    cleanupDir(base);
  }
});

test('full offline install lifecycle works with zero network and preserves project .lavatory data on uninstall', async () => {
  const base = makeTempDir('lav-build08-offline-lifecycle-');
  try {
    const bundleDir = path.join(base, 'bundle');
    const built = buildOfflineBundle({ sourceRoot: REPO_ROOT, outDir: bundleDir });
    assert.equal(built.ok, true);

    const prefixDir = path.join(base, 'prefix');
    const installed = installOfflineBundle({ bundleDir, prefixDir });
    assert.equal(installed.ok, true, JSON.stringify(installed));
    assert.equal(installed.version, built.version);
    assert.equal(fs.existsSync(path.join(prefixDir, '.agent-lavatory-install.json')), true);
    assert.equal(fs.existsSync(path.join(prefixDir, 'bin', 'lavatory.cmd')), true);
    assert.equal(fs.existsSync(path.join(prefixDir, 'bin', 'agent-lavatory.cmd')), true);
    assert.equal(fs.existsSync(path.join(prefixDir, 'bin', 'lavatory')), true);

    const installedPackageDir = path.join(prefixDir, 'node_modules', 'agent-lavatory');
    const installedCli = path.join(installedPackageDir, 'cli.mjs');
    const installedLauncher = path.join(installedPackageDir, 'launcher.mjs');
    assert.equal(fs.existsSync(installedCli), true);
    assert.equal(fs.existsSync(installedLauncher), true);

    const projectDir = path.join(base, 'offline-proj');
    fs.mkdirSync(projectDir, { recursive: true });
    const env = isolatedEnv(base, { LAVATORY_HOME: path.join(base, 'lav-home') });

    const init = runNode(installedCli, ['init', '--write-guide'], {
      cwd: projectDir,
      env,
    });
    assert.equal(init.status, 0, init.stderr);
    assert.equal(init.stderr, '');
    const initResult = parseJsonOutput(init, 'installed init --write-guide');
    assert.match(initResult.project, /^lav-[0-9a-f]{32}$/);
    assert.equal(fs.existsSync(path.join(projectDir, '.lavatory', 'project.json')), true);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [installedLauncher],
      cwd: projectDir,
      env,
      windowsHide: true,
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    const client = new Client({
      name: 'lav-build08-offline-test',
      version: '0.1.0',
    });
    try {
      await client.connect(transport, { timeout: 20_000 });
      const saved = parseToolResult(
        await client.callTool(
          {
            name: 'doc_save',
            arguments: {
              key: 'offline-handoff',
              title: 'Offline Handoff',
              body: 'Saved entirely from the installed offline bundle.',
              source: 'lv-build-08-offline-test',
              expected_version: 0,
              kind: 'handoff',
            },
          },
          undefined,
          { timeout: 20_000 },
        ),
        'doc_save',
      );
      assert.equal(saved.ok, true);

      const read = parseToolResult(
        await client.callTool(
          { name: 'doc_read', arguments: { key: 'offline-handoff' } },
          undefined,
          { timeout: 20_000 },
        ),
        'doc_read',
      );
      assert.equal(read.ok, true);
      assert.equal(read.doc.key, 'offline-handoff');
      assert.equal(read.doc.body, 'Saved entirely from the installed offline bundle.');
    } finally {
      try {
        await client.close();
      } catch {
        // Best-effort cleanup only.
      }
      try {
        await transport.close();
      } catch {
        // Best-effort cleanup only.
      }
    }
    assert.equal(stderr, '', `unexpected launcher stderr: ${stderr}`);

    const list = runNode(installedCli, ['list', '--json'], {
      cwd: projectDir,
      env,
    });
    assert.equal(list.status, 0, list.stderr);
    assert.equal(list.stderr, '');
    const listResult = parseJsonOutput(list, 'installed list --json');
    assert.equal(listResult.ok, true);
    assert.ok(listResult.items.some((item) => item.key === 'offline-handoff'));

    const refresh = runNode(installedCli, ['refresh', '--json'], {
      cwd: projectDir,
      env,
    });
    assert.equal(refresh.status, 0, refresh.stderr);
    assert.equal(refresh.stderr, '');
    const refreshResult = parseJsonOutput(refresh, 'installed refresh --json');
    assert.equal(refreshResult.ok, true);
    assert.equal(fs.existsSync(path.join(projectDir, '.lavatory', 'HANDOFF.md')), true);

    const doctor = runNode(installedCli, ['doctor', '--json'], {
      cwd: projectDir,
      env,
    });
    assert.equal(doctor.status, 0, doctor.stderr);
    assert.equal(doctor.stderr, '');
    const doctorResult = parseJsonOutput(doctor, 'installed doctor --json');
    assert.equal(doctorResult.mode, 'local');
    assert.equal(doctorResult.state, 'healthy');
    assert.equal(doctorResult.docsDbExists, true);

    const docsDbPath = path.join(projectDir, '.lavatory', 'local', 'docs.sqlite');
    assert.equal(fs.existsSync(docsDbPath), true);

    const uninstalled = uninstallOfflineBundle({ prefixDir });
    assert.equal(uninstalled.ok, true, JSON.stringify(uninstalled));
    assert.equal(uninstalled.removed, true);
    assert.equal(fs.existsSync(path.join(prefixDir, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(prefixDir, 'bin')), false);
    assert.equal(fs.existsSync(path.join(prefixDir, '.agent-lavatory-install.json')), false);
    assert.equal(fs.existsSync(prefixDir), false, 'empty install prefix should be removed');
    assert.equal(fs.existsSync(docsDbPath), true, 'project .lavatory docs must survive uninstall');
    assert.equal(fs.existsSync(path.join(projectDir, '.lavatory', 'project.json')), true);
    assert.equal(fs.existsSync(path.join(projectDir, '.lavatory', 'HANDOFF.md')), true);
  } finally {
    cleanupDir(base);
  }
});

test('non-empty and already-installed prefixes are rejected without modification by API and CLI', () => {
  const base = makeTempDir('lav-build08-offline-nonempty-');
  try {
    const bundleDir = path.join(base, 'bundle');
    const built = buildOfflineBundle({ sourceRoot: REPO_ROOT, outDir: bundleDir });
    assert.equal(built.ok, true);
    const installerPath = path.join(bundleDir, 'install-offline.mjs');
    const env = isolatedEnv(base);

    const prefilled = path.join(base, 'prefilled-prefix');
    fs.mkdirSync(prefilled, { recursive: true });
    const keepPath = path.join(prefilled, 'keep.txt');
    fs.writeFileSync(keepPath, 'keep me\n', 'utf8');
    const prefilledBefore = snapshotTree(prefilled);

    const apiRejected = installOfflineBundle({ bundleDir, prefixDir: prefilled });
    assert.equal(apiRejected.ok, false);
    assert.equal(apiRejected.code, 'PREFIX_NOT_EMPTY');
    assert.deepEqual(snapshotTree(prefilled), prefilledBefore);
    assert.equal(fs.existsSync(path.join(prefilled, '.agent-lavatory-install.json')), false);
    assert.equal(fs.existsSync(path.join(prefilled, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(prefilled, 'bin')), false);

    const cliRejected = runNode(installerPath, ['--prefix', prefilled, '--json'], {
      cwd: base,
      env,
    });
    assert.notEqual(cliRejected.status, 0);
    assert.equal(parseJsonOutput(cliRejected, 'install-offline prefilled').code, 'PREFIX_NOT_EMPTY');
    assert.deepEqual(snapshotTree(prefilled), prefilledBefore);

    const installedPrefix = path.join(base, 'already-installed-prefix');
    const installed = installOfflineBundle({ bundleDir, prefixDir: installedPrefix });
    assert.equal(installed.ok, true, JSON.stringify(installed));
    const installedBefore = snapshotTree(installedPrefix);

    const apiReinstall = installOfflineBundle({ bundleDir, prefixDir: installedPrefix });
    assert.equal(apiReinstall.ok, false);
    assert.equal(apiReinstall.code, 'PREFIX_NOT_EMPTY');
    assert.deepEqual(snapshotTree(installedPrefix), installedBefore);

    const cliReinstall = runNode(installerPath, ['--prefix', installedPrefix, '--json'], {
      cwd: base,
      env,
    });
    assert.notEqual(cliReinstall.status, 0);
    assert.equal(parseJsonOutput(cliReinstall, 'install-offline reinstall').code, 'PREFIX_NOT_EMPTY');
    assert.deepEqual(snapshotTree(installedPrefix), installedBefore);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(installedPrefix, '.agent-lavatory-install.json'), 'utf8')).package,
      'agent-lavatory',
    );
  } finally {
    cleanupDir(base);
  }
});

test('uninstall fails closed on unexpected extra files and preserves installed and user files', () => {
  const base = makeTempDir('lav-build08-offline-extra-uninstall-');
  try {
    const bundleDir = path.join(base, 'bundle');
    const built = buildOfflineBundle({ sourceRoot: REPO_ROOT, outDir: bundleDir });
    assert.equal(built.ok, true);
    const installerPath = path.join(bundleDir, 'install-offline.mjs');
    const env = isolatedEnv(base);

    const apiPrefix = path.join(base, 'api-prefix');
    const apiInstalled = installOfflineBundle({ bundleDir, prefixDir: apiPrefix });
    assert.equal(apiInstalled.ok, true, JSON.stringify(apiInstalled));
    const apiUserFile = path.join(apiPrefix, 'node_modules', 'user-note.txt');
    fs.writeFileSync(apiUserFile, 'user note\n', 'utf8');
    const apiBefore = snapshotTree(apiPrefix);

    const apiUninstall = uninstallOfflineBundle({ prefixDir: apiPrefix });
    assert.equal(apiUninstall.ok, false);
    assert.equal(apiUninstall.code, 'UNINSTALL_UNEXPECTED_FILE');
    assert.deepEqual(snapshotTree(apiPrefix), apiBefore);
    assert.equal(fs.readFileSync(apiUserFile, 'utf8'), 'user note\n');
    assert.equal(fs.existsSync(path.join(apiPrefix, 'node_modules', 'agent-lavatory', 'cli.mjs')), true);
    assert.equal(fs.existsSync(path.join(apiPrefix, 'bin', 'lavatory.cmd')), true);
    assert.equal(fs.existsSync(path.join(apiPrefix, '.agent-lavatory-install.json')), true);

    const cliPrefix = path.join(base, 'cli-prefix');
    const cliInstall = runNode(installerPath, ['--prefix', cliPrefix, '--json'], {
      cwd: base,
      env,
    });
    assert.equal(cliInstall.status, 0, cliInstall.stderr);
    assert.equal(parseJsonOutput(cliInstall, 'install-offline cli install').ok, true);
    const cliUserFile = path.join(cliPrefix, 'bin', 'custom.txt');
    fs.writeFileSync(cliUserFile, 'custom bin\n', 'utf8');
    const cliBefore = snapshotTree(cliPrefix);

    const cliUninstall = runNode(installerPath, ['--uninstall', '--prefix', cliPrefix, '--json'], {
      cwd: base,
      env,
    });
    assert.notEqual(cliUninstall.status, 0);
    assert.equal(
      parseJsonOutput(cliUninstall, 'install-offline cli uninstall extra').code,
      'UNINSTALL_UNEXPECTED_FILE',
    );
    assert.deepEqual(snapshotTree(cliPrefix), cliBefore);
    assert.equal(fs.readFileSync(cliUserFile, 'utf8'), 'custom bin\n');
    assert.equal(fs.existsSync(path.join(cliPrefix, 'node_modules', 'agent-lavatory', 'cli.mjs')), true);
    assert.equal(fs.existsSync(path.join(cliPrefix, '.agent-lavatory-install.json')), true);
  } finally {
    cleanupDir(base);
  }
});

test('uninstall fails closed on modified installed files and preserves the modified file', () => {
  const base = makeTempDir('lav-build08-offline-modified-uninstall-');
  try {
    const bundleDir = path.join(base, 'bundle');
    const built = buildOfflineBundle({ sourceRoot: REPO_ROOT, outDir: bundleDir });
    assert.equal(built.ok, true);
    const installerPath = path.join(bundleDir, 'install-offline.mjs');
    const env = isolatedEnv(base);

    const apiPrefix = path.join(base, 'api-prefix');
    const apiInstalled = installOfflineBundle({ bundleDir, prefixDir: apiPrefix });
    assert.equal(apiInstalled.ok, true, JSON.stringify(apiInstalled));
    const apiTarget = path.join(apiPrefix, 'node_modules', 'agent-lavatory', 'cli.mjs');
    const apiModified = flipFirstByte(apiTarget);
    const apiBefore = snapshotTree(apiPrefix);

    const apiUninstall = uninstallOfflineBundle({ prefixDir: apiPrefix });
    assert.equal(apiUninstall.ok, false);
    assert.equal(apiUninstall.code, 'UNINSTALL_MODIFIED_FILE');
    assert.deepEqual(snapshotTree(apiPrefix), apiBefore);
    assert.deepEqual(fs.readFileSync(apiTarget), apiModified);
    assert.equal(fs.existsSync(path.join(apiPrefix, 'bin', 'lavatory.cmd')), true);
    assert.equal(fs.existsSync(path.join(apiPrefix, '.agent-lavatory-install.json')), true);

    const cliPrefix = path.join(base, 'cli-prefix');
    const cliInstall = runNode(installerPath, ['--prefix', cliPrefix, '--json'], {
      cwd: base,
      env,
    });
    assert.equal(cliInstall.status, 0, cliInstall.stderr);
    const cliTarget = path.join(cliPrefix, 'node_modules', 'agent-lavatory', 'package.json');
    const cliModified = flipFirstByte(cliTarget);
    const cliBefore = snapshotTree(cliPrefix);

    const cliUninstall = runNode(installerPath, ['--uninstall', '--prefix', cliPrefix, '--json'], {
      cwd: base,
      env,
    });
    assert.notEqual(cliUninstall.status, 0);
    assert.equal(
      parseJsonOutput(cliUninstall, 'install-offline cli uninstall modified').code,
      'UNINSTALL_MODIFIED_FILE',
    );
    assert.deepEqual(snapshotTree(cliPrefix), cliBefore);
    assert.deepEqual(fs.readFileSync(cliTarget), cliModified);
    assert.equal(fs.existsSync(path.join(cliPrefix, 'bin', 'lavatory.cmd')), true);
    assert.equal(fs.existsSync(path.join(cliPrefix, '.agent-lavatory-install.json')), true);
  } finally {
    cleanupDir(base);
  }
});

test('standalone installer CLI records exact inventory and cleanly installs and uninstalls', () => {
  const base = makeTempDir('lav-build08-offline-cli-lifecycle-');
  try {
    const bundleDir = path.join(base, 'bundle');
    const built = buildOfflineBundle({ sourceRoot: REPO_ROOT, outDir: bundleDir });
    assert.equal(built.ok, true);
    const installerPath = path.join(bundleDir, 'install-offline.mjs');
    const env = isolatedEnv(base);
    const prefixDir = path.join(base, 'cli-prefix');

    const installResult = runNode(installerPath, ['--prefix', prefixDir, '--json'], {
      cwd: base,
      env,
    });
    assert.equal(installResult.status, 0, installResult.stderr);
    const installed = parseJsonOutput(installResult, 'standalone install');
    assert.equal(installed.ok, true);
    assert.equal(installed.version, built.version);
    assert.equal(installed.prefixDir, prefixDir);

    const markerPath = path.join(prefixDir, '.agent-lavatory-install.json');
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    assert.equal(marker.format, 'agent-lavatory-offline-v1');
    assert.equal(marker.package, 'agent-lavatory');
    assert.equal(marker.version, built.version);
    assert.equal(typeof marker.installed_at, 'string');
    assert.ok(marker.installed_at.length > 0);
    assert.ok(marker.installed_files && typeof marker.installed_files === 'object');
    const inventoryEntries = Object.entries(marker.installed_files);
    assert.ok(inventoryEntries.length > 0);
    assert.ok(Object.hasOwn(marker.installed_files, 'node_modules/agent-lavatory/cli.mjs'));
    assert.ok(Object.hasOwn(marker.installed_files, 'bin/lavatory'));
    assert.ok(Object.hasOwn(marker.installed_files, 'bin/lavatory.cmd'));
    assert.ok(Object.hasOwn(marker.installed_files, 'bin/agent-lavatory.cmd'));
    for (const [relPath, digest] of inventoryEntries) {
      assert.match(relPath, /^(node_modules|bin)\//);
      assert.match(digest, /^[0-9a-f]{64}$/);
      assert.equal(sha256File(path.join(prefixDir, ...relPath.split('/'))), digest, relPath);
    }

    const uninstallResult = runNode(installerPath, ['--uninstall', '--prefix', prefixDir, '--json'], {
      cwd: base,
      env,
    });
    assert.equal(uninstallResult.status, 0, uninstallResult.stderr);
    const uninstalled = parseJsonOutput(uninstallResult, 'standalone uninstall');
    assert.equal(uninstalled.ok, true);
    assert.equal(uninstalled.removed, true);
    assert.equal(uninstalled.prefixRemoved, true);
    assert.equal(fs.existsSync(prefixDir), false);
  } finally {
    cleanupDir(base);
  }
});
