import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FEATURE_KEYS, hasProject, readSettings, settingsPath } from '../../plugin/feature-settings.mjs';

const VALID_ACTIONS = new Set(['enable', 'disable', 'reset']);
const VALID_KEYS = new Set(FEATURE_KEYS);

function validateArgs(scope, action, keys) {
  if (scope !== 'global' && scope !== 'local') {
    throw new Error(`Invalid scope: ${String(scope)}. Expected "global" or "local".`);
  }
  if (!VALID_ACTIONS.has(action)) {
    throw new Error(`Invalid action: ${String(action)}. Expected "enable", "disable", or "reset".`);
  }
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new Error('Feature keys must be a non-empty array.');
  }
  for (const key of keys) {
    if (typeof key !== 'string' || !VALID_KEYS.has(key)) {
      throw new Error(`Unknown feature key: ${String(key)}. Valid keys: ${FEATURE_KEYS.join(', ')}.`);
    }
  }
}

function statSafeDir(dirPath, label) {
  const st = fs.lstatSync(dirPath, { bigint: true });
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`${label} must be a real, non-symlink directory: ${dirPath}`);
  }
  return st;
}

function assertSameDir(expected, actual, dirPath) {
  if (expected.dev !== actual.dev || expected.ino !== actual.ino) {
    throw new Error(`Feature settings directory changed during update: ${dirPath}`);
  }
}

function unlinkOwnedFile(filePath, expectedFileStat, dirPath, expectedDirStat) {
  if (!filePath || !expectedFileStat || !expectedDirStat) return;
  const curDir = fs.lstatSync(dirPath, { bigint: true });
  if (curDir.isSymbolicLink() || !curDir.isDirectory()) return;
  if (curDir.dev !== expectedDirStat.dev || curDir.ino !== expectedDirStat.ino) return;
  const curFile = fs.lstatSync(filePath, { bigint: true });
  if (curFile.dev !== expectedFileStat.dev || curFile.ino !== expectedFileStat.ino) return;
  fs.unlinkSync(filePath);
}

export function updateFeatures(scope, root, action, keys) {
  validateArgs(scope, action, keys);
  const targetPath = settingsPath(scope, root);
  const dir = path.dirname(targetPath);

  if (scope === 'local') {
    if (!hasProject(root)) {
      throw new Error(`Project is not initialized at ${root}; cannot update local features.`);
    }
  } else {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const initialDirStat = statSafeDir(dir, 'Feature settings directory');
  const lockPath = `${targetPath}.lock`;
  let lockFd;
  let lockStat;
  let tmpFd;
  let tmpPath;
  let tmpStat;
  let ownsLock = false;
  let ownsTmp = false;
  let failed = false;

  try {
    try {
      lockFd = fs.openSync(lockPath, 'wx', 0o600);
      ownsLock = true;
    } catch (err) {
      if (err?.code === 'EEXIST') throw new Error(`Feature settings are locked: ${lockPath}`);
      throw err;
    }
    lockStat = fs.fstatSync(lockFd, { bigint: true });
    fs.writeFileSync(lockFd, `${process.pid}\n`, 'utf8');
    fs.closeSync(lockFd);
    lockFd = undefined;

    const next = { ...readSettings(scope, root, { requireProject: true }) };
    for (const key of new Set(keys)) {
      if (action === 'reset') delete next[key];
      else next[key] = action === 'enable';
    }

    const suffix = `${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    tmpPath = path.join(dir, `.${path.basename(targetPath)}.${suffix}.tmp`);
    tmpFd = fs.openSync(tmpPath, 'wx', 0o600);
    ownsTmp = true;
    tmpStat = fs.fstatSync(tmpFd, { bigint: true });
    fs.writeFileSync(tmpFd, `${JSON.stringify({ version: 1, features: next }, null, 2)}\n`, 'utf8');
    fs.fsyncSync(tmpFd);
    fs.closeSync(tmpFd);
    tmpFd = undefined;

    const currentPath = settingsPath(scope, root);
    if (currentPath !== targetPath) {
      throw new Error(`Feature settings path changed during update: ${targetPath} -> ${currentPath}`);
    }
    if (scope === 'local' && !hasProject(root)) {
      throw new Error(`Project is no longer initialized at ${root}; refusing to overwrite local features.`);
    }
    assertSameDir(initialDirStat, statSafeDir(dir, 'Feature settings directory'), dir);

    fs.renameSync(tmpPath, targetPath);
    ownsTmp = false;
    return { path: targetPath, features: next };
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    let cleanupErr;
    for (const step of [
      () => tmpFd !== undefined && fs.closeSync(tmpFd),
      () => ownsTmp && unlinkOwnedFile(tmpPath, tmpStat, dir, initialDirStat),
      () => lockFd !== undefined && fs.closeSync(lockFd),
      () => ownsLock && unlinkOwnedFile(lockPath, lockStat, dir, initialDirStat),
    ]) {
      try {
        step();
      } catch (err) {
        if (err?.code !== 'ENOENT' && !cleanupErr) cleanupErr = err;
      }
    }
    if (!failed && cleanupErr) throw cleanupErr;
  }
}
