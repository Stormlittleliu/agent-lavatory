import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'src', 'cli', 'cli.mjs');
const LAUNCHER_ENTRY = path.join(REPO_ROOT, 'src', 'mcp', 'launcher.mjs');

const FEATURE_KEYS = ['md-nudge', 'dsh-shadow', 'dsh-prefetch', 'dsh-hit-notice'];
const TIMEOUT_MS = 8000;
const MAX_BUFFER = 1024 * 1024;

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initProject(root, featuresData = undefined) {
  const lavDir = path.join(root, '.lavatory');
  fs.mkdirSync(lavDir, { recursive: true });
  fs.writeFileSync(path.join(lavDir, 'HANDOFF.md'), '# Handoff\n', 'utf8');
  if (featuresData !== undefined) {
    const content = typeof featuresData === 'string'
      ? featuresData
      : JSON.stringify(featuresData, null, 2);
    fs.writeFileSync(path.join(lavDir, 'features.json'), content, 'utf8');
  }
  return lavDir;
}

function writeRawConfig(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const raw = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
  fs.writeFileSync(filePath, raw, 'utf8');
  return raw;
}

function runEntry(entry, args, { cwd, configDir, homeDir }) {
  const env = {
    ...process.env,
    LAVATORY_CONFIG_DIR: configDir,
  };
  delete env.LAVATORY_MD_NUDGE;
  if (homeDir) {
    env.HOME = homeDir;
    env.USERPROFILE = homeDir;
  }
  return spawnSync(process.execPath, [entry, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
    maxBuffer: MAX_BUFFER,
    windowsHide: true,
  });
}

function expectJsonSuccess(res) {
  assert.equal(
    res.error,
    undefined,
    `subprocess error: ${res.error?.message ?? ''}`,
  );
  assert.equal(
    res.status,
    0,
    `expected exit 0, got ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
  );
  const raw = (res.stdout || '').trim();
  assert.ok(raw.length > 0, `expected JSON on stdout, got empty (stderr: ${res.stderr})`);
  const data = JSON.parse(raw);
  assert.equal(data.ok, true, `expected ok:true, got ${raw}`);
  assert.equal(typeof data.features, 'object');
  assert.notEqual(data.features, null);
  return data;
}

function expectJsonFailure(res) {
  assert.equal(
    res.error,
    undefined,
    `subprocess error: ${res.error?.message ?? ''}`,
  );
  assert.notEqual(
    res.status,
    0,
    `expected non-zero exit code\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
  );
  const raw = (res.stdout || '').trim() || (res.stderr || '').trim();
  assert.ok(raw.length > 0, 'expected JSON error output on stdout or stderr');
  const data = JSON.parse(raw);
  assert.equal(data.ok, false, `expected ok:false, got ${raw}`);
  assert.equal(typeof data.message, 'string');
  assert.ok(data.message.length > 0, `expected non-empty error message, got ${raw}`);
  return data;
}

function assertFeaturesEqual(actual, expected) {
  for (const key of FEATURE_KEYS) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(actual, key),
      `missing feature key: ${key}`,
    );
    assert.deepEqual(
      actual[key],
      expected[key],
      `mismatch for ${key}: got ${JSON.stringify(actual[key])}, expected ${JSON.stringify(expected[key])}`,
    );
  }
}

function allDefault() {
  return {
    'md-nudge': { enabled: false, source: 'default' },
    'dsh-shadow': { enabled: false, source: 'default' },
    'dsh-prefetch': { enabled: false, source: 'default' },
    'dsh-hit-notice': { enabled: false, source: 'default' },
  };
}

function setupSandbox() {
  const base = makeTempDir('lav-features-test-');
  const configDir = path.join(base, 'config');
  const homeDir = path.join(base, 'home');
  const noProjDir = path.join(base, 'no-project');
  const projA = path.join(base, 'proj-a');
  const projB = path.join(base, 'proj-b');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(noProjDir, { recursive: true });
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });
  return {
    base,
    configDir,
    globalFile: path.join(configDir, 'features.json'),
    homeDir,
    noProjDir,
    projA,
    projB,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('lavatory features CLI (black-box)', () => {
  it('shows defaults with origin via cli.mjs text output and launcher.mjs json output', () => {
    const s = setupSandbox();
    initProject(s.projA);

    const textRes = runEntry(CLI_ENTRY, ['features'], {
      cwd: s.noProjDir,
      configDir: s.configDir,
      homeDir: s.homeDir,
    });
    assert.equal(textRes.status, 0, textRes.stderr);
    for (const key of FEATURE_KEYS) {
      assert.match(textRes.stdout, new RegExp(key));
    }
    assert.match(textRes.stdout, /default/i);

    const jsonRes = runEntry(
      LAUNCHER_ENTRY,
      ['features', 'list', '--show-origin', '--workspace', s.projA, '--json'],
      {
        cwd: s.noProjDir,
        configDir: s.configDir,
        homeDir: s.homeDir,
      },
    );
    const data = expectJsonSuccess(jsonRes);
    assertFeaturesEqual(data.features, allDefault());
  });

  it('supports --help via both cli.mjs and launcher.mjs', () => {
    const s = setupSandbox();

    const cliHelp = runEntry(CLI_ENTRY, ['features', '--help'], {
      cwd: s.noProjDir,
      configDir: s.configDir,
      homeDir: s.homeDir,
    });
    assert.equal(cliHelp.status, 0, cliHelp.stderr);
    assert.match(cliHelp.stdout, /features/i);
    assert.match(cliHelp.stdout, /enable/i);
    assert.match(cliHelp.stdout, /disable/i);
    assert.match(cliHelp.stdout, /reset/i);

    const launcherHelp = runEntry(LAUNCHER_ENTRY, ['features', '--help'], {
      cwd: s.noProjDir,
      configDir: s.configDir,
      homeDir: s.homeDir,
    });
    assert.equal(launcherHelp.status, 0, launcherHelp.stderr);
    assert.match(launcherHelp.stdout, /features/i);
  });

  it('writes global features independently of projects and readback reflects only global', () => {
    const s = setupSandbox();
    initProject(s.projA, {
      version: 1,
      features: { 'md-nudge': false, 'dsh-shadow': true },
    });

    const enableRes = runEntry(
      CLI_ENTRY,
      ['features', 'enable', 'md-nudge', 'dsh-prefetch', '--global', '--json'],
      {
        cwd: s.noProjDir,
        configDir: s.configDir,
        homeDir: s.homeDir,
      },
    );
    const enabled = expectJsonSuccess(enableRes);
    assertFeaturesEqual(enabled.features, {
      'md-nudge': { enabled: true, source: 'global' },
      'dsh-shadow': { enabled: false, source: 'default' },
      'dsh-prefetch': { enabled: true, source: 'global' },
      'dsh-hit-notice': { enabled: false, source: 'default' },
    });
    assert.equal(fs.existsSync(path.join(s.noProjDir, '.lavatory')), false);
    const writtenGlobal = JSON.parse(fs.readFileSync(s.globalFile, 'utf8'));
    assert.deepEqual(writtenGlobal, {
      version: 1,
      features: { 'md-nudge': true, 'dsh-prefetch': true },
    });

    // Run from projA (which has conflicting local overrides); global write readback must only show global.
    const disableRes = runEntry(
      LAUNCHER_ENTRY,
      ['features', 'disable', 'dsh-shadow', '--global', '--json'],
      {
        cwd: s.projA,
        configDir: s.configDir,
        homeDir: s.homeDir,
      },
    );
    const disabled = expectJsonSuccess(disableRes);
    assertFeaturesEqual(disabled.features, {
      'md-nudge': { enabled: true, source: 'global' },
      'dsh-shadow': { enabled: false, source: 'global' },
      'dsh-prefetch': { enabled: true, source: 'global' },
      'dsh-hit-notice': { enabled: false, source: 'default' },
    });

    const resetRes = runEntry(
      CLI_ENTRY,
      ['features', 'reset', 'dsh-prefetch', '--global', '--json'],
      {
        cwd: s.projA,
        configDir: s.configDir,
        homeDir: s.homeDir,
      },
    );
    const reset = expectJsonSuccess(resetRes);
    assertFeaturesEqual(reset.features, {
      'md-nudge': { enabled: true, source: 'global' },
      'dsh-shadow': { enabled: false, source: 'global' },
      'dsh-prefetch': { enabled: false, source: 'default' },
      'dsh-hit-notice': { enabled: false, source: 'default' },
    });
  });

  it('enforces three-state precedence, two-project isolation, --workspace placement, and local reset', () => {
    const s = setupSandbox();
    writeRawConfig(s.globalFile, {
      version: 1,
      features: { 'md-nudge': true, 'dsh-shadow': false },
    });
    initProject(s.projA);
    initProject(s.projB);

    // --workspace BEFORE features
    const beforeRes = runEntry(
      LAUNCHER_ENTRY,
      ['--workspace', s.projA, 'features', 'enable', 'dsh-shadow', '--local', '--json'],
      {
        cwd: s.noProjDir,
        configDir: s.configDir,
        homeDir: s.homeDir,
      },
    );
    const afterEnable = expectJsonSuccess(beforeRes);
    assertFeaturesEqual(afterEnable.features, {
      'md-nudge': { enabled: true, source: 'global' },
      'dsh-shadow': { enabled: true, source: 'local' },
      'dsh-prefetch': { enabled: false, source: 'default' },
      'dsh-hit-notice': { enabled: false, source: 'default' },
    });

    // --workspace AFTER features
    const afterRes = runEntry(
      CLI_ENTRY,
      ['features', 'disable', 'md-nudge', '--local', '--workspace', s.projA, '--json'],
      {
        cwd: s.noProjDir,
        configDir: s.configDir,
        homeDir: s.homeDir,
      },
    );
    const afterDisable = expectJsonSuccess(afterRes);
    assertFeaturesEqual(afterDisable.features, {
      'md-nudge': { enabled: false, source: 'local' },
      'dsh-shadow': { enabled: true, source: 'local' },
      'dsh-prefetch': { enabled: false, source: 'default' },
      'dsh-hit-notice': { enabled: false, source: 'default' },
    });

    // projB stays isolated from projA and inherits global
    const projBRes = runEntry(CLI_ENTRY, ['features', '--json'], {
      cwd: s.projB,
      configDir: s.configDir,
      homeDir: s.homeDir,
    });
    const projBData = expectJsonSuccess(projBRes);
    assertFeaturesEqual(projBData.features, {
      'md-nudge': { enabled: true, source: 'global' },
      'dsh-shadow': { enabled: false, source: 'global' },
      'dsh-prefetch': { enabled: false, source: 'default' },
      'dsh-hit-notice': { enabled: false, source: 'default' },
    });

    // Local reset in projA (using cwd default) falls back to global
    const resetRes = runEntry(
      CLI_ENTRY,
      ['features', 'reset', 'md-nudge', 'dsh-shadow', '--local', '--json'],
      {
        cwd: s.projA,
        configDir: s.configDir,
        homeDir: s.homeDir,
      },
    );
    const resetData = expectJsonSuccess(resetRes);
    assertFeaturesEqual(resetData.features, {
      'md-nudge': { enabled: true, source: 'global' },
      'dsh-shadow': { enabled: false, source: 'global' },
      'dsh-prefetch': { enabled: false, source: 'default' },
      'dsh-hit-notice': { enabled: false, source: 'default' },
    });
  });

  it('does not search upward for projects and rejects local writes without initialized project', () => {
    const s = setupSandbox();
    const projAFeatures = {
      version: 1,
      features: { 'dsh-hit-notice': true },
    };
    const lavA = initProject(s.projA, projAFeatures);
    const projAFeaturesPath = path.join(lavA, 'features.json');
    const origContent = fs.readFileSync(projAFeaturesPath, 'utf8');
    const nested = path.join(s.projA, 'sub', 'dir');
    fs.mkdirSync(nested, { recursive: true });

    const listNested = runEntry(CLI_ENTRY, ['features', '--json'], {
      cwd: nested,
      configDir: s.configDir,
      homeDir: s.homeDir,
    });
    const nestedData = expectJsonSuccess(listNested);
    assertFeaturesEqual(nestedData.features, allDefault());

    const writeNoProj = runEntry(
      CLI_ENTRY,
      ['features', 'enable', 'md-nudge', '--local', '--json'],
      {
        cwd: s.noProjDir,
        configDir: s.configDir,
        homeDir: s.homeDir,
      },
    );
    expectJsonFailure(writeNoProj);
    assert.equal(fs.existsSync(path.join(s.noProjDir, '.lavatory')), false);

    const writeNested = runEntry(
      LAUNCHER_ENTRY,
      ['features', 'enable', 'md-nudge', '--local', '--json'],
      {
        cwd: nested,
        configDir: s.configDir,
        homeDir: s.homeDir,
      },
    );
    expectJsonFailure(writeNested);
    assert.equal(fs.existsSync(path.join(nested, '.lavatory')), false);
    assert.equal(fs.readFileSync(projAFeaturesPath, 'utf8'), origContent);
  });

  it('rejects confused scopes, invalid arguments, missing keys, and unknown keys', () => {
    const s = setupSandbox();
    initProject(s.projA);

    const missingScope = runEntry(
      CLI_ENTRY,
      ['features', 'enable', 'md-nudge', '--json'],
      { cwd: s.projA, configDir: s.configDir, homeDir: s.homeDir },
    );
    expectJsonFailure(missingScope);

    const bothScopes = runEntry(
      CLI_ENTRY,
      ['features', 'enable', 'md-nudge', '--global', '--local', '--json'],
      { cwd: s.projA, configDir: s.configDir, homeDir: s.homeDir },
    );
    expectJsonFailure(bothScopes);

    const globalWithWorkspace = runEntry(
      CLI_ENTRY,
      ['features', 'enable', 'md-nudge', '--global', '--workspace', s.projA, '--json'],
      { cwd: s.noProjDir, configDir: s.configDir, homeDir: s.homeDir },
    );
    expectJsonFailure(globalWithWorkspace);

    const unknownKey = runEntry(
      LAUNCHER_ENTRY,
      ['features', 'enable', 'not-a-feature', '--global', '--json'],
      { cwd: s.noProjDir, configDir: s.configDir, homeDir: s.homeDir },
    );
    expectJsonFailure(unknownKey);

    const missingKey = runEntry(
      CLI_ENTRY,
      ['features', 'disable', '--local', '--workspace', s.projA, '--json'],
      { cwd: s.noProjDir, configDir: s.configDir, homeDir: s.homeDir },
    );
    expectJsonFailure(missingKey);
  });

  it('rejects misplaced --workspace --json <project> without writing', () => {
    const s = setupSandbox();
    const lavA = initProject(s.projA, {
      version: 1,
      features: { 'dsh-hit-notice': true },
    });
    const projAFeaturesPath = path.join(lavA, 'features.json');
    const origContent = fs.readFileSync(projAFeaturesPath, 'utf8');

    const res = runEntry(
      CLI_ENTRY,
      ['features', 'enable', 'md-nudge', '--local', '--workspace', '--json', s.projA],
      {
        cwd: s.noProjDir,
        configDir: s.configDir,
        homeDir: s.homeDir,
      },
    );
    assert.equal(
      res.error,
      undefined,
      `subprocess error: ${res.error?.message ?? ''}`,
    );
    assert.notEqual(
      res.status,
      0,
      `expected non-zero exit code\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
    );
    assert.equal(fs.readFileSync(projAFeaturesPath, 'utf8'), origContent);
    assert.equal(fs.existsSync(path.join(s.noProjDir, '.lavatory')), false);
    assert.equal(fs.existsSync(path.join(s.noProjDir, '--json')), false);
    assert.equal(fs.existsSync(s.globalFile), false);
  });

  it('fails without overwriting corrupted, unsupported-version, non-boolean, or unknown-key configs', () => {
    const s = setupSandbox();
    const projAFile = path.join(initProject(s.projA), 'features.json');
    const projBFile = path.join(initProject(s.projB), 'features.json');

    const badJson = '{broken json';
    writeRawConfig(s.globalFile, badJson);
    const badJsonRes = runEntry(
      CLI_ENTRY,
      ['features', 'enable', 'md-nudge', '--global', '--json'],
      { cwd: s.noProjDir, configDir: s.configDir, homeDir: s.homeDir },
    );
    expectJsonFailure(badJsonRes);
    assert.equal(fs.readFileSync(s.globalFile, 'utf8'), badJson);

    const badVersion = writeRawConfig(projAFile, {
      version: 2,
      features: { 'md-nudge': true },
    });
    const badVersionRes = runEntry(
      CLI_ENTRY,
      ['features', 'enable', 'md-nudge', '--local', '--workspace', s.projA, '--json'],
      { cwd: s.noProjDir, configDir: s.configDir, homeDir: s.homeDir },
    );
    expectJsonFailure(badVersionRes);
    assert.equal(fs.readFileSync(projAFile, 'utf8'), badVersion);

    const nonBool = writeRawConfig(projBFile, {
      version: 1,
      features: { 'md-nudge': 'yes' },
    });
    const nonBoolRes = runEntry(
      LAUNCHER_ENTRY,
      ['features', 'disable', 'dsh-shadow', '--local', '--workspace', s.projB, '--json'],
      { cwd: s.noProjDir, configDir: s.configDir, homeDir: s.homeDir },
    );
    expectJsonFailure(nonBoolRes);
    assert.equal(fs.readFileSync(projBFile, 'utf8'), nonBool);

    const unknownKeyCfg = writeRawConfig(s.globalFile, {
      version: 1,
      features: { ghost: true },
    });
    const unknownKeyCfgRes = runEntry(
      CLI_ENTRY,
      ['features', 'enable', 'md-nudge', '--global', '--json'],
      { cwd: s.noProjDir, configDir: s.configDir, homeDir: s.homeDir },
    );
    expectJsonFailure(unknownKeyCfgRes);
    assert.equal(fs.readFileSync(s.globalFile, 'utf8'), unknownKeyCfg);
  });
});
