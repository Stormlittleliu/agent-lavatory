import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import {
  ENGINE_VERSION,
  SCHEMA_VERSION,
  compareSemver,
  initWorkspace,
  parseSemver,
  readCards,
  saveCard,
} from '../../src/core/lav-engine.mjs';
import { PACKAGE_VERSION } from '../../src/core/version.mjs';

const ENGINE_VERSION_RE = new RegExp(
  `export const ENGINE_VERSION = '${PACKAGE_VERSION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}';`
);

function makeTempDir(prefix = 'lav-r05-') {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function internalEnginePath(workspace) {
  return path.join(workspace, '.lavatory', '.internal', 'lav-engine.mjs');
}

function engineShimPath(workspace) {
  return path.join(workspace, '.lavatory', 'tools', 'lav.mjs');
}

test(`ENGINE_VERSION matches PACKAGE_VERSION (${PACKAGE_VERSION})`, () => {
  assert.equal(ENGINE_VERSION, PACKAGE_VERSION);
});

test('compareSemver handles numeric segments and prerelease precedence', () => {
  assert.equal(compareSemver('0.3.1', '0.4.0'), -1);
  assert.equal(compareSemver('0.4.0-rc.1', '0.4.0'), -1);
  assert.equal(compareSemver('0.4.0', '0.4.0'), 0);
  assert.equal(compareSemver('0.4.1', '0.4.0'), 1);
  assert.equal(compareSemver('0.4.10', '0.4.2'), 1);
  assert.equal(compareSemver('0.10.0', '0.4.0'), 1);
  assert.equal(compareSemver('1.0.0', '0.99.99'), 1);

  assert.equal(compareSemver('0.4.0-rc.2', '0.4.0-rc.10'), -1);
  assert.equal(compareSemver('0.4.0-rc.10', '0.4.0-rc.2'), 1);
  assert.equal(compareSemver('0.4.0-alpha.1', '0.4.0-beta.1'), -1);
  assert.equal(compareSemver('0.4.0-beta.1', '0.4.0-rc.1'), -1);
  assert.equal(compareSemver('0.4.0-1', '0.4.0-alpha'), -1);
  assert.equal(compareSemver('0.4.0-rc', '0.4.0-rc.1'), -1);
  assert.equal(compareSemver('0.4.1-alpha.1', '0.4.0'), 1);
  assert.equal(compareSemver('0.5.0-rc.1', '0.4.0'), 1);
  assert.equal(compareSemver('0.4.0+build.1', '0.4.0+build.2'), 0);

  for (const invalid of ['custom', 'v0.4.0', '0.4', '01.0.0', '0.4.0-01', '']) {
    assert.equal(parseSemver(invalid), null, `expected invalid semver: ${invalid}`);
    assert.equal(compareSemver(invalid, '0.4.0'), null);
  }
});

test('init rejects newer same-schema engine with ENGINE_DOWNGRADE_BLOCKED even with force and before any writes including .gitignore', () => {
  for (const newerVersion of ['0.4.3', '0.4.3-rc.1', '0.10.0', '1.0.0-alpha.1']) {
    const dir = makeTempDir('lav-downgrade-');
    try {
      const seed = initWorkspace({ workspace: dir, projectId: 'demo' });
      assert.equal(seed.ok, true);

      // Remove .gitignore and simulate a newer same-schema generated engine.
      const gitignorePath = path.join(dir, '.gitignore');
      rmSync(gitignorePath, { force: true });
      const futureEngine = `export const SCHEMA_VERSION = ${SCHEMA_VERSION};\nexport const ENGINE_VERSION = '${newerVersion}';\n`;
      writeFileSync(internalEnginePath(dir), futureEngine, 'utf8');

      const resDefault = initWorkspace({ workspace: dir });
      assert.equal(resDefault.ok, false);
      assert.equal(resDefault.code, 'ENGINE_DOWNGRADE_BLOCKED');
      assert.equal(existsSync(gitignorePath), false, '.gitignore must not be created on blocked init');
      assert.equal(readFileSync(internalEnginePath(dir), 'utf8'), futureEngine);

      const resForce = initWorkspace({ workspace: dir, force: true });
      assert.equal(resForce.ok, false);
      assert.equal(resForce.code, 'ENGINE_DOWNGRADE_BLOCKED');
      assert.equal(existsSync(gitignorePath), false, '.gitignore must not be created even with force');
      assert.equal(readFileSync(internalEnginePath(dir), 'utf8'), futureEngine);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('init preserves existing .gitignore untouched when newer engine blocks downgrade', () => {
  const dir = makeTempDir('lav-downgrade-gi-');
  try {
    mkdirSync(path.join(dir, '.lavatory', '.internal'), { recursive: true });
    const gitignorePath = path.join(dir, '.gitignore');
    writeFileSync(gitignorePath, 'node_modules/\n', 'utf8');
    const futureEngine = `export const SCHEMA_VERSION = ${SCHEMA_VERSION};\nexport const ENGINE_VERSION = '0.4.10';\n`;
    writeFileSync(internalEnginePath(dir), futureEngine, 'utf8');

    const res = initWorkspace({ workspace: dir, force: true });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'ENGINE_DOWNGRADE_BLOCKED');
    assert.equal(readFileSync(gitignorePath, 'utf8'), 'node_modules/\n');
    assert.equal(readFileSync(internalEnginePath(dir), 'utf8'), futureEngine);
    assert.equal(existsSync(path.join(dir, '.lavatory', '.internal', 'lavatory.sqlite')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('init allows upgrades from 0.3.1, 0.4.0-rc.1, 0.4.0, 0.4.1, 0.4.2-rc.1, and 0.4.2-rc.2 and preserves existing cards', () => {
  for (const oldVersion of ['0.3.1', '0.4.0-rc.1', '0.4.0', '0.4.1', '0.4.2-rc.1', '0.4.2-rc.2']) {
    const dir = makeTempDir('lav-upgrade-');
    try {
      const seed = initWorkspace({ workspace: dir, projectId: 'upgrade-demo' });
      assert.equal(seed.ok, true);
      const saved = saveCard({
        workspace: dir,
        key: 'keep-me',
        category: 'concept',
        domain: 'global',
        title: 'Keep Me',
        summary: 'Must survive engine upgrade',
        body: 'Upgrade preservation check.',
        expectedVersion: 0,
      });
      assert.equal(saved.ok, true);

      const oldEngine = `export const SCHEMA_VERSION = ${SCHEMA_VERSION};\nexport const ENGINE_VERSION = '${oldVersion}';\n`;
      writeFileSync(internalEnginePath(dir), oldEngine, 'utf8');

      const upgraded = initWorkspace({ workspace: dir });
      assert.equal(upgraded.ok, true, `upgrade from ${oldVersion} should succeed`);
      const updatedSource = readFileSync(internalEnginePath(dir), 'utf8');
      assert.match(updatedSource, ENGINE_VERSION_RE);

      const readBack = readCards({ workspace: dir, keys: ['keep-me'] });
      assert.equal(readBack.ok, true);
      assert.equal(readBack.cards[0].key, 'keep-me');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('init refuses to silently overwrite unknown or custom project engine versions before any writes', () => {
  const customFixtures = [
    `export const SCHEMA_VERSION = ${SCHEMA_VERSION};\nexport const ENGINE_VERSION = 'custom-fork';\n`,
    `export const SCHEMA_VERSION = ${SCHEMA_VERSION};\nexport const ENGINE_VERSION = 'v0.4.1';\n`,
    '// custom hand-edited engine without ENGINE_VERSION\nexport function runEngineCli() { return 0; }\n',
  ];

  for (const customSource of customFixtures) {
    const dir = makeTempDir('lav-custom-engine-');
    try {
      mkdirSync(path.join(dir, '.lavatory', '.internal'), { recursive: true });
      const gitignorePath = path.join(dir, '.gitignore');
      writeFileSync(internalEnginePath(dir), customSource, 'utf8');

      const resDefault = initWorkspace({ workspace: dir });
      assert.equal(resDefault.ok, false);
      assert.equal(resDefault.code, 'ENGINE_VERSION_UNKNOWN');
      assert.equal(existsSync(gitignorePath), false);
      assert.equal(readFileSync(internalEnginePath(dir), 'utf8'), customSource);

      const resForce = initWorkspace({ workspace: dir, force: true });
      assert.equal(resForce.ok, false);
      assert.equal(resForce.code, 'ENGINE_VERSION_UNKNOWN');
      assert.equal(existsSync(gitignorePath), false);
      assert.equal(readFileSync(internalEnginePath(dir), 'utf8'), customSource);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('init rejects customized shim alongside valid internal engine before any writes even with force', () => {
  const customizedShims = [
    [
      '#!/usr/bin/env node',
      '// custom project wrapper around internal engine',
      "import { runEngineCli } from '../.internal/lav-engine.mjs';",
      'process.exitCode = runEngineCli(process.argv.slice(2));',
      '',
    ].join('\n'),
    "#!/usr/bin/env node\nconsole.log('custom lav shim');\n",
  ];

  for (const customShim of customizedShims) {
    // Case 1: .gitignore absent — must not be created.
    const dirNoGi = makeTempDir('lav-custom-shim-nogi-');
    try {
      const seed = initWorkspace({ workspace: dirNoGi, projectId: 'shim-demo' });
      assert.equal(seed.ok, true);
      const gitignorePath = path.join(dirNoGi, '.gitignore');
      rmSync(gitignorePath, { force: true });
      const validEngine = readFileSync(internalEnginePath(dirNoGi), 'utf8');
      writeFileSync(engineShimPath(dirNoGi), customShim, 'utf8');

      const resDefault = initWorkspace({ workspace: dirNoGi });
      assert.equal(resDefault.ok, false);
      assert.equal(resDefault.code, 'ENGINE_SHIM_CUSTOMIZED');
      assert.equal(existsSync(gitignorePath), false, '.gitignore must not be created on customized shim block');
      assert.equal(readFileSync(engineShimPath(dirNoGi), 'utf8'), customShim);
      assert.equal(readFileSync(internalEnginePath(dirNoGi), 'utf8'), validEngine);

      const resForce = initWorkspace({ workspace: dirNoGi, force: true });
      assert.equal(resForce.ok, false);
      assert.equal(resForce.code, 'ENGINE_SHIM_CUSTOMIZED');
      assert.equal(existsSync(gitignorePath), false, '.gitignore must not be created even with force');
      assert.equal(readFileSync(engineShimPath(dirNoGi), 'utf8'), customShim);
      assert.equal(readFileSync(internalEnginePath(dirNoGi), 'utf8'), validEngine);
    } finally {
      rmSync(dirNoGi, { recursive: true, force: true });
    }

    // Case 2: existing .gitignore — must remain untouched.
    const dirWithGi = makeTempDir('lav-custom-shim-gi-');
    try {
      const seed = initWorkspace({ workspace: dirWithGi, projectId: 'shim-demo' });
      assert.equal(seed.ok, true);
      const gitignorePath = path.join(dirWithGi, '.gitignore');
      writeFileSync(gitignorePath, 'node_modules/\n', 'utf8');
      const validEngine = readFileSync(internalEnginePath(dirWithGi), 'utf8');
      writeFileSync(engineShimPath(dirWithGi), customShim, 'utf8');

      const resForce = initWorkspace({ workspace: dirWithGi, force: true });
      assert.equal(resForce.ok, false);
      assert.equal(resForce.code, 'ENGINE_SHIM_CUSTOMIZED');
      assert.equal(readFileSync(gitignorePath, 'utf8'), 'node_modules/\n');
      assert.equal(readFileSync(engineShimPath(dirWithGi), 'utf8'), customShim);
      assert.equal(readFileSync(internalEnginePath(dirWithGi), 'utf8'), validEngine);
    } finally {
      rmSync(dirWithGi, { recursive: true, force: true });
    }
  }
});

test('init accepts standard v0.3.1 shim with LF or CRLF and preserves legacy full engine version checks', () => {
  // Standard shim with CRLF line endings alongside compatible v0.3.1 internal engine.
  const dirCrlf = makeTempDir('lav-crlf-shim-');
  try {
    const seed = initWorkspace({ workspace: dirCrlf, projectId: 'crlf-demo' });
    assert.equal(seed.ok, true);
    const oldEngine = `export const SCHEMA_VERSION = ${SCHEMA_VERSION};\nexport const ENGINE_VERSION = '0.3.1';\n`;
    writeFileSync(internalEnginePath(dirCrlf), oldEngine, 'utf8');
    const crlfShim = readFileSync(engineShimPath(dirCrlf), 'utf8').replace(/\r?\n/g, '\r\n');
    writeFileSync(engineShimPath(dirCrlf), crlfShim, 'utf8');

    const upgraded = initWorkspace({ workspace: dirCrlf });
    assert.equal(upgraded.ok, true);
    assert.match(readFileSync(internalEnginePath(dirCrlf), 'utf8'), ENGINE_VERSION_RE);
  } finally {
    rmSync(dirCrlf, { recursive: true, force: true });
  }

  // Legacy full engine in tools/lav.mjs (no .internal/lav-engine.mjs): compatible upgrades, newer blocks.
  const dirLegacyOk = makeTempDir('lav-legacy-sink-ok-');
  try {
    mkdirSync(path.join(dirLegacyOk, '.lavatory', 'tools'), { recursive: true });
    const legacyEngine = `export const SCHEMA_VERSION = ${SCHEMA_VERSION};\nexport const ENGINE_VERSION = '0.3.1';\n`;
    writeFileSync(engineShimPath(dirLegacyOk), legacyEngine, 'utf8');

    const res = initWorkspace({ workspace: dirLegacyOk, projectId: 'legacy-ok' });
    assert.equal(res.ok, true);
    assert.match(readFileSync(internalEnginePath(dirLegacyOk), 'utf8'), ENGINE_VERSION_RE);
  } finally {
    rmSync(dirLegacyOk, { recursive: true, force: true });
  }

  const dirLegacyNewer = makeTempDir('lav-legacy-sink-newer-');
  try {
    mkdirSync(path.join(dirLegacyNewer, '.lavatory', 'tools'), { recursive: true });
    const gitignorePath = path.join(dirLegacyNewer, '.gitignore');
    const newerLegacyEngine = `export const SCHEMA_VERSION = ${SCHEMA_VERSION};\nexport const ENGINE_VERSION = '0.4.3';\n`;
    writeFileSync(engineShimPath(dirLegacyNewer), newerLegacyEngine, 'utf8');

    const res = initWorkspace({ workspace: dirLegacyNewer, force: true });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'ENGINE_DOWNGRADE_BLOCKED');
    assert.equal(existsSync(gitignorePath), false);
    assert.equal(readFileSync(engineShimPath(dirLegacyNewer), 'utf8'), newerLegacyEngine);
  } finally {
    rmSync(dirLegacyNewer, { recursive: true, force: true });
  }
});
