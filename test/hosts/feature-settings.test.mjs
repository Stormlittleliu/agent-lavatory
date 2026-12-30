import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  FEATURE_KEYS,
  hasProject,
  hostFeatures,
  readSettings,
  resolveFeatures,
  settingsPath,
} from '../../plugin/feature-settings.mjs';
import { updateFeatures } from '../../src/cli/feature-store.mjs';
import { apply } from '../../src/hosts/dsh-plugin.mjs';

const HOOK_PATH = path.resolve('plugin/hooks/md-nudge.mjs');
const EXPECTED_KEYS = ['md-nudge', 'dsh-shadow', 'dsh-prefetch', 'dsh-hit-notice'];

function withTempEnv(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-features-'));
  const configDir = path.join(base, 'config');
  const prevConfigDir = process.env.LAVATORY_CONFIG_DIR;
  const prevMdNudge = process.env.LAVATORY_MD_NUDGE;
  fs.mkdirSync(configDir, { recursive: true });
  process.env.LAVATORY_CONFIG_DIR = configDir;
  delete process.env.LAVATORY_MD_NUDGE;
  try {
    return fn({ base, configDir });
  } finally {
    if (prevConfigDir === undefined) delete process.env.LAVATORY_CONFIG_DIR;
    else process.env.LAVATORY_CONFIG_DIR = prevConfigDir;
    if (prevMdNudge === undefined) delete process.env.LAVATORY_MD_NUDGE;
    else process.env.LAVATORY_MD_NUDGE = prevMdNudge;
    fs.rmSync(base, { recursive: true, force: true });
  }
}

function makeProject(base, name = 'project', { withHandoff = true } = {}) {
  const dir = path.join(base, name);
  const lavDir = path.join(dir, '.lavatory');
  fs.mkdirSync(lavDir, { recursive: true });
  if (withHandoff) {
    fs.writeFileSync(path.join(lavDir, 'HANDOFF.md'), '# Handoff\n', 'utf8');
  }
  return dir;
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
}

function runHook(cwd, configDir, env = {}) {
  const childEnv = {
    ...process.env,
    LAVATORY_CONFIG_DIR: configDir,
    ...env,
  };
  if (!('LAVATORY_MD_NUDGE' in env)) {
    delete childEnv.LAVATORY_MD_NUDGE;
  }
  return spawnSync(process.execPath, [HOOK_PATH], {
    input: JSON.stringify({
      tool_name: 'write_file',
      cwd,
      tool_input: { Path: path.join(cwd, 'PLAN.md') },
    }),
    cwd,
    env: childEnv,
    encoding: 'utf8',
  });
}

function makeCtx() {
  const listeners = new Map();
  let offCalls = 0;
  return {
    ctx: {
      get() {
        return undefined;
      },
      on(event, listener) {
        const list = listeners.get(event) ?? [];
        list.push(listener);
        listeners.set(event, list);
        return () => {
          offCalls += 1;
          const current = listeners.get(event) ?? [];
          const index = current.indexOf(listener);
          if (index >= 0) current.splice(index, 1);
        };
      },
    },
    list(event) {
      return listeners.get(event) ?? [];
    },
    get offCalls() {
      return offCalls;
    },
  };
}

test('FEATURE_KEYS is frozen and settingsPath validates scope and root', () => {
  withTempEnv(({ base, configDir }) => {
    assert.deepEqual(FEATURE_KEYS, EXPECTED_KEYS);
    assert.equal(Object.isFrozen(FEATURE_KEYS), true);

    assert.equal(settingsPath('global', null), path.join(configDir, 'features.json'));
    const project = makeProject(base);
    assert.equal(settingsPath('local', project), path.join(project, '.lavatory', 'features.json'));

    assert.throws(() => settingsPath('invalid', project));
    assert.throws(() => settingsPath('local', null));
    assert.throws(() => settingsPath('local', 'relative/path'));
  });
});

test('hasProject requires non-symlink .lavatory dir and regular non-symlink HANDOFF.md without upward search', () => {
  withTempEnv(({ base }) => {
    const project = makeProject(base, 'real-project');
    const nested = path.join(project, 'sub', 'dir');
    fs.mkdirSync(nested, { recursive: true });
    const noHandoff = makeProject(base, 'no-handoff', { withHandoff: false });
    const empty = path.join(base, 'empty');
    fs.mkdirSync(empty, { recursive: true });

    assert.equal(hasProject(project), true);
    assert.equal(hasProject(nested), false);
    assert.equal(hasProject(noHandoff), false);
    assert.equal(hasProject(empty), false);
    assert.equal(hasProject(null), false);

    const symParent = path.join(base, 'sym-lav');
    fs.mkdirSync(symParent, { recursive: true });
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(path.join(project, '.lavatory'), path.join(symParent, '.lavatory'), dirLinkType);
    assert.equal(hasProject(symParent), false);

    const symHandoffProject = makeProject(base, 'sym-handoff', { withHandoff: false });
    const externalHandoff = path.join(base, 'external-handoff.md');
    fs.writeFileSync(externalHandoff, '# Ext\n', 'utf8');
    let createdFileLink = false;
    try {
      fs.symlinkSync(externalHandoff, path.join(symHandoffProject, '.lavatory', 'HANDOFF.md'), 'file');
      createdFileLink = true;
    } catch (err) {
      if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
    }
    if (createdFileLink) {
      assert.equal(hasProject(symHandoffProject), false);
    }

    const dirHandoffProject = makeProject(base, 'dir-handoff', { withHandoff: false });
    fs.mkdirSync(path.join(dirHandoffProject, '.lavatory', 'HANDOFF.md'));
    assert.equal(hasProject(dirHandoffProject), false);
  });
});

test('readSettings, resolveFeatures, and hostFeatures handle precedence, null root, and corruption', () => {
  withTempEnv(({ base, configDir }) => {
    const project = makeProject(base);
    const globalFile = path.join(configDir, 'features.json');
    const localFile = path.join(project, '.lavatory', 'features.json');

    assert.deepEqual(readSettings('global', null), {});
    assert.deepEqual(readSettings('local', project), {});

    const defaults = resolveFeatures(project);
    for (const key of FEATURE_KEYS) {
      assert.deepEqual(defaults[key], { enabled: false, source: 'default' });
    }

    writeJson(globalFile, {
      version: 1,
      features: { 'md-nudge': true, 'dsh-shadow': true, 'dsh-prefetch': true },
    });
    writeJson(localFile, {
      version: 1,
      features: { 'md-nudge': false, 'dsh-hit-notice': true },
    });

    const resolved = resolveFeatures(project, { 'dsh-prefetch': false });
    assert.deepEqual(resolved['md-nudge'], { enabled: false, source: 'local' });
    assert.deepEqual(resolved['dsh-shadow'], { enabled: true, source: 'global' });
    assert.deepEqual(resolved['dsh-prefetch'], { enabled: false, source: 'host' });
    assert.deepEqual(resolved['dsh-hit-notice'], { enabled: true, source: 'local' });

    const globalOnly = resolveFeatures(null);
    assert.deepEqual(globalOnly['md-nudge'], { enabled: true, source: 'global' });
    assert.deepEqual(globalOnly['dsh-hit-notice'], { enabled: false, source: 'default' });

    // Corrupt local config throws in readSettings/resolveFeatures, degrades in hostFeatures
    fs.writeFileSync(localFile, '{not-json', 'utf8');
    assert.throws(() => readSettings('local', project));
    assert.throws(() => resolveFeatures(project));

    const degraded = hostFeatures(project, { 'dsh-shadow': true });
    assert.deepEqual(degraded['dsh-shadow'], { enabled: true, source: 'host' });
    assert.deepEqual(degraded['md-nudge'], { enabled: false, source: 'default' });
    assert.deepEqual(degraded['dsh-prefetch'], { enabled: false, source: 'default' });
    assert.deepEqual(degraded['dsh-hit-notice'], { enabled: false, source: 'default' });

    // Unsupported version throws
    writeJson(globalFile, { version: 2, features: { 'md-nudge': true } });
    assert.throws(() => readSettings('global', null));

    // Non-boolean value throws
    writeJson(globalFile, { version: 1, features: { 'md-nudge': 'yes' } });
    assert.throws(() => readSettings('global', null));
  });
});

test('updateFeatures atomically enables, disables, and resets only targeted keys', () => {
  withTempEnv(({ base, configDir }) => {
    const project = makeProject(base);

    updateFeatures('global', null, 'enable', ['md-nudge', 'dsh-shadow']);
    assert.deepEqual(readSettings('global', null), { 'md-nudge': true, 'dsh-shadow': true });

    updateFeatures('global', null, 'disable', ['dsh-shadow']);
    assert.deepEqual(readSettings('global', null), { 'md-nudge': true, 'dsh-shadow': false });

    updateFeatures('global', null, 'reset', ['dsh-shadow']);
    assert.deepEqual(readSettings('global', null), { 'md-nudge': true });

    updateFeatures('local', project, 'disable', ['md-nudge']);
    assert.deepEqual(readSettings('local', project), { 'md-nudge': false });
    assert.deepEqual(readSettings('global', null), { 'md-nudge': true });

    updateFeatures('local', project, 'reset', ['md-nudge']);
    assert.deepEqual(readSettings('local', project), {});

    const raw = JSON.parse(fs.readFileSync(path.join(configDir, 'features.json'), 'utf8'));
    assert.equal(raw.version, 1);

    assert.throws(() => updateFeatures('global', null, 'toggle', ['md-nudge']));
    assert.throws(() => updateFeatures('global', null, 'enable', ['unknown-key']));
  });
});

for (const code of ['ENOENT', 'EACCES']) {
  test(`updateFeatures throws, preserves bytes, and cleans lock when HANDOFF.md lstatSync fails with ${code} under lock`, () => {
    withTempEnv(({ base }) => {
      const project = makeProject(base, `handoff-${code.toLowerCase()}`);
      const handoffPath = path.join(project, '.lavatory', 'HANDOFF.md');
      const targetPath = path.join(project, '.lavatory', 'features.json');
      const lockPath = `${targetPath}.lock`;
      writeJson(targetPath, { version: 1, features: { 'dsh-shadow': true } });
      const origBytes = fs.readFileSync(targetPath);

      const origLstatSync = fs.lstatSync;
      let injected = false;
      fs.lstatSync = function patchedLstatSync(target, ...rest) {
        if (
          !injected &&
          path.resolve(String(target)) === handoffPath &&
          fs.existsSync(lockPath)
        ) {
          injected = true;
          const err = new Error(`simulated ${code} for ${handoffPath}`);
          err.code = code;
          throw err;
        }
        return origLstatSync.call(this, target, ...rest);
      };
      try {
        assert.throws(() => updateFeatures('local', project, 'enable', ['md-nudge']));
        assert.equal(injected, true);
        assert.deepEqual(fs.readFileSync(targetPath), origBytes);
        assert.equal(fs.existsSync(lockPath), false);
      } finally {
        fs.lstatSync = origLstatSync;
      }
    });
  });
}

test('updateFeatures does not delete a pre-existing lock file', () => {
  withTempEnv(({ base }) => {
    const project = makeProject(base, 'preexisting-lock');
    const targetPath = path.join(project, '.lavatory', 'features.json');
    const lockPath = `${targetPath}.lock`;
    writeJson(targetPath, { version: 1, features: { 'dsh-shadow': true } });
    const origBytes = fs.readFileSync(targetPath);
    fs.writeFileSync(lockPath, '999999\n', 'utf8');

    assert.throws(() => updateFeatures('local', project, 'enable', ['md-nudge']), /locked/i);
    assert.equal(fs.existsSync(lockPath), true);
    assert.equal(fs.readFileSync(lockPath, 'utf8'), '999999\n');
    assert.deepEqual(fs.readFileSync(targetPath), origBytes);
  });
});

test('md-nudge hook respects same-root features inheritance, env overrides, and corrupt degradation', () => {
  withTempEnv(({ base, configDir }) => {
    const project = makeProject(base);
    const globalFile = path.join(configDir, 'features.json');
    const localFile = path.join(project, '.lavatory', 'features.json');

    // Default off
    let res = runHook(project, configDir);
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '');

    // Global on enables hook
    writeJson(globalFile, { version: 1, features: { 'md-nudge': true } });
    res = runHook(project, configDir);
    assert.equal(res.status, 0);
    assert.equal(JSON.parse(res.stdout.trim()).hookSpecificOutput?.hookEventName, 'PreToolUse');

    // Local false overrides global true
    writeJson(localFile, { version: 1, features: { 'md-nudge': false } });
    res = runHook(project, configDir);
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '');

    // Env explicit 1 overrides local false
    res = runHook(project, configDir, { LAVATORY_MD_NUDGE: '1' });
    assert.equal(res.status, 0);
    assert.equal(JSON.parse(res.stdout.trim()).hookSpecificOutput?.hookEventName, 'PreToolUse');

    // Env explicit 0 overrides local true
    writeJson(localFile, { version: 1, features: { 'md-nudge': true } });
    res = runHook(project, configDir, { LAVATORY_MD_NUDGE: '0' });
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '');

    // Corrupt local config degrades silently unless env explicitly enables
    fs.writeFileSync(localFile, '{broken', 'utf8');
    res = runHook(project, configDir);
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '');

    res = runHook(project, configDir, { LAVATORY_MD_NUDGE: '1' });
    assert.equal(res.status, 0);
    assert.equal(JSON.parse(res.stdout.trim()).hookSpecificOutput?.hookEventName, 'PreToolUse');
  });
});

test('DSH apply respects shadow gating, sub-switch dependencies, explicit false, missing workspace, and corrupt degradation', () => {
  withTempEnv(({ base, configDir }) => {
    const project = makeProject(base);
    const globalFile = path.join(configDir, 'features.json');
    const localFile = path.join(project, '.lavatory', 'features.json');

    // Sub-switches without dsh-shadow do not register
    writeJson(globalFile, {
      version: 1,
      features: { 'dsh-prefetch': true, 'dsh-hit-notice': true },
    });
    const noShadowCtx = makeCtx();
    const noShadowDispose = apply(noShadowCtx.ctx, { workspace: project });
    try {
      assert.equal(noShadowDispose.stats().registered, false);
      assert.equal(noShadowCtx.list('tools/post-execute').length, 0);
      assert.equal(noShadowCtx.list('session/event').length, 0);
    } finally {
      noShadowDispose();
    }

    // Enabling dsh-shadow via global features registers both listeners and disposes cleanly
    writeJson(globalFile, {
      version: 1,
      features: { 'dsh-shadow': true, 'dsh-prefetch': true, 'dsh-hit-notice': true },
    });
    const activeCtx = makeCtx();
    const activeDispose = apply(activeCtx.ctx, { workspace: project });
    try {
      assert.equal(activeDispose.stats().registered, true);
      assert.equal(activeCtx.list('tools/post-execute').length, 1);
      assert.equal(activeCtx.list('session/event').length, 1);
    } finally {
      activeDispose();
    }
    assert.equal(activeCtx.list('tools/post-execute').length, 0);
    assert.equal(activeCtx.list('session/event').length, 0);
    assert.equal(activeCtx.offCalls, 2);

    // Explicit host shadow: false overrides features.json dsh-shadow: true
    const offCtx = makeCtx();
    const offDispose = apply(offCtx.ctx, { workspace: project, shadow: false });
    try {
      assert.equal(offDispose.stats().registered, false);
      assert.equal(offCtx.list('tools/post-execute').length, 0);
      assert.equal(offCtx.list('session/event').length, 0);
    } finally {
      offDispose();
    }

    // Missing workspace never registers even when global dsh-shadow is true
    const noWsCtx = makeCtx();
    const noWsDispose = apply(noWsCtx.ctx, {});
    try {
      assert.equal(noWsDispose.stats().registered, false);
      assert.equal(noWsCtx.list('tools/post-execute').length, 0);
    } finally {
      noWsDispose();
    }

    // Corrupt local config degrades to off unless host explicitly sets shadow: true
    fs.writeFileSync(localFile, '{corrupt', 'utf8');
    const degradedCtx = makeCtx();
    const degradedDispose = apply(degradedCtx.ctx, { workspace: project });
    try {
      assert.equal(degradedDispose.stats().registered, false);
      assert.equal(degradedCtx.list('tools/post-execute').length, 0);
    } finally {
      degradedDispose();
    }

    const forcedCtx = makeCtx();
    const forcedDispose = apply(forcedCtx.ctx, { workspace: project, shadow: true });
    try {
      assert.equal(forcedDispose.stats().registered, true);
      assert.equal(forcedCtx.list('tools/post-execute').length, 1);
      assert.equal(forcedCtx.list('session/event').length, 0);
    } finally {
      forcedDispose();
    }
    assert.equal(forcedCtx.list('tools/post-execute').length, 0);
    assert.equal(forcedCtx.offCalls, 1);
  });
});
