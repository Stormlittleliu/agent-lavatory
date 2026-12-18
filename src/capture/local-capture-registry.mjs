import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { resolveLocalProject } from '../core/local-project.mjs';
import { preferredEnvValue, resolveDefaultDataDir } from '../core/project.mjs';

export const REGISTRY_FILE = 'capture-roots.json';
const PROJECT_RE = /^lav-[0-9a-f]{32}$/;
const ALLOWED_ENTRY_KEYS = new Set(['root', 'project', 'enabled_at']);

function makeError(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function comparablePath(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function samePath(left, right) {
  return comparablePath(left) === comparablePath(right);
}

function isInside(root, candidate) {
  const rel = path.relative(comparablePath(root), comparablePath(candidate));
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))
  );
}

function directoryRealPath(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  try {
    const real = fs.realpathSync.native(value);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

function canonicalizeExistingAncestor(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  let current = path.resolve(value);
  const missing = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return missing.length === 0 ? real : path.join(real, ...missing.reverse());
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
        return null;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return null;
      }
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function requireValidUserDataDir(userDataDir, code = 'CAPTURE_REGISTRY_INVALID') {
  if (
    typeof userDataDir !== 'string' ||
    userDataDir.length === 0 ||
    !path.isAbsolute(userDataDir)
  ) {
    throw makeError(code, 'userDataDir must be a non-empty absolute path');
  }
  return path.normalize(userDataDir);
}

export function resolveRegistryUserDataDir(env = process.env) {
  const activeEnv = env && typeof env === 'object' ? env : {};
  let userDataDir;
  try {
    userDataDir =
      preferredEnvValue(activeEnv, 'LAVATORY_HOME', 'PROJECT_DOCS_HOME') ??
      resolveDefaultDataDir();
  } catch (error) {
    throw makeError(
      'CAPTURE_REGISTRY_INVALID',
      error instanceof Error ? error.message : String(error),
    );
  }
  return requireValidUserDataDir(userDataDir, 'CAPTURE_REGISTRY_INVALID');
}

export function resolveCaptureRegistryPath(userDataDir) {
  const normalizedDir = requireValidUserDataDir(userDataDir);
  return path.join(normalizedDir, REGISTRY_FILE);
}

function validateRegistryDocument(doc) {
  if (!isPlainObject(doc)) {
    throw makeError('CAPTURE_REGISTRY_INVALID', 'capture registry must be a JSON object');
  }
  const topKeys = Object.keys(doc);
  if (
    topKeys.length !== 2 ||
    !Object.hasOwn(doc, 'version') ||
    !Object.hasOwn(doc, 'entries') ||
    doc.version !== 1 ||
    !Array.isArray(doc.entries)
  ) {
    throw makeError('CAPTURE_REGISTRY_INVALID', 'capture registry schema is invalid');
  }
  const entries = [];
  for (const entry of doc.entries) {
    if (!isPlainObject(entry)) {
      throw makeError('CAPTURE_REGISTRY_INVALID', 'capture registry entry must be an object');
    }
    for (const key of Object.keys(entry)) {
      if (!ALLOWED_ENTRY_KEYS.has(key)) {
        throw makeError('CAPTURE_REGISTRY_INVALID', `unexpected registry entry key: ${key}`);
      }
    }
    if (
      typeof entry.root !== 'string' ||
      entry.root.length === 0 ||
      !path.isAbsolute(entry.root)
    ) {
      throw makeError('CAPTURE_REGISTRY_INVALID', 'capture registry entry.root must be an absolute path');
    }
    if (typeof entry.project !== 'string' || !PROJECT_RE.test(entry.project)) {
      throw makeError('CAPTURE_REGISTRY_INVALID', 'capture registry entry.project is invalid');
    }
    if (entry.enabled_at !== undefined) {
      if (
        typeof entry.enabled_at !== 'string' ||
        entry.enabled_at.trim().length === 0 ||
        Number.isNaN(Date.parse(entry.enabled_at))
      ) {
        throw makeError('CAPTURE_REGISTRY_INVALID', 'capture registry entry.enabled_at is invalid');
      }
    }
    const normalized = { root: entry.root, project: entry.project };
    if (entry.enabled_at !== undefined) {
      normalized.enabled_at = entry.enabled_at;
    }
    entries.push(normalized);
  }
  return entries;
}

export function readCaptureRegistry(userDataDir) {
  const registryPath = resolveCaptureRegistryPath(userDataDir);
  let stat;
  try {
    stat = fs.lstatSync(registryPath);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { exists: false, entries: [] };
    }
    throw makeError('CAPTURE_REGISTRY_INVALID', 'unable to inspect capture registry');
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
    throw makeError('CAPTURE_REGISTRY_INVALID', 'capture registry must be a regular non-linked file');
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  } catch {
    throw makeError('CAPTURE_REGISTRY_INVALID', 'capture registry contains invalid JSON');
  }
  return {
    exists: true,
    entries: validateRegistryDocument(parsed),
  };
}

function writeCaptureRegistryAtomic(userDataDir, entries) {
  const normalizedDir = requireValidUserDataDir(userDataDir);
  const registryPath = path.join(normalizedDir, REGISTRY_FILE);
  fs.mkdirSync(normalizedDir, { recursive: true, mode: 0o700 });
  const tempPath = path.join(
    normalizedDir,
    `${REGISTRY_FILE}.${process.pid}.${randomUUID()}.tmp`,
  );
  const payload = `${JSON.stringify({ version: 1, entries }, null, 2)}\n`;
  try {
    fs.writeFileSync(tempPath, payload, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    fs.chmodSync(tempPath, 0o600);
    fs.renameSync(tempPath, registryPath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Best-effort temp cleanup.
    }
    throw error;
  }
  return registryPath;
}

export function isLocalCaptureRegistered({ root, project, userDataDir }) {
  if (typeof project !== 'string' || !PROJECT_RE.test(project)) {
    return false;
  }
  const rootReal = directoryRealPath(root);
  if (!rootReal) {
    return false;
  }
  const { exists, entries } = readCaptureRegistry(userDataDir);
  if (!exists) {
    return false;
  }
  for (const entry of entries) {
    if (entry.project !== project) continue;
    const entryReal = directoryRealPath(entry.root);
    if (!entryReal) continue;
    if (samePath(entryReal, rootReal)) {
      return true;
    }
  }
  return false;
}

export function enableLocalCapture({
  root,
  project,
  userDataDir,
  now = new Date().toISOString(),
}) {
  if (typeof root !== 'string' || root.length === 0 || !path.isAbsolute(root)) {
    throw makeError('CAPTURE_ROOT_INVALID', 'root must be a non-empty absolute path');
  }
  if (typeof project !== 'string' || !PROJECT_RE.test(project)) {
    throw makeError('CAPTURE_PROJECT_INVALID', 'project must be a valid lav-* identifier');
  }
  if (
    typeof now !== 'string' ||
    now.trim().length === 0 ||
    Number.isNaN(Date.parse(now))
  ) {
    throw makeError('CAPTURE_TIMESTAMP_INVALID', 'now must be a valid ISO timestamp string');
  }

  const resolvedRoot = path.resolve(root);
  let rootLstat;
  try {
    rootLstat = fs.lstatSync(resolvedRoot);
  } catch {
    throw makeError('CAPTURE_ROOT_INVALID', `root directory does not exist: ${resolvedRoot}`);
  }
  if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
    throw makeError('CAPTURE_ROOT_INVALID', 'root must be a real non-symlink directory');
  }
  const rootReal = directoryRealPath(resolvedRoot);
  if (!rootReal) {
    throw makeError('CAPTURE_ROOT_INVALID', `unable to resolve root directory: ${resolvedRoot}`);
  }

  const normalizedUserDir = requireValidUserDataDir(userDataDir, 'CAPTURE_HOME_INVALID');
  const userCanonical = canonicalizeExistingAncestor(normalizedUserDir);
  if (!userCanonical) {
    throw makeError('CAPTURE_HOME_INVALID', 'unable to resolve userDataDir');
  }
  const lavatoryDir = path.join(rootReal, '.lavatory');
  const lavatoryDirReal = directoryRealPath(lavatoryDir) ?? lavatoryDir;
  if (
    samePath(normalizedUserDir, rootReal) ||
    samePath(userCanonical, rootReal) ||
    isInside(rootReal, userCanonical) ||
    isInside(lavatoryDirReal, userCanonical) ||
    isInside(rootReal, normalizedUserDir) ||
    isInside(lavatoryDir, normalizedUserDir)
  ) {
    throw makeError(
      'CAPTURE_HOME_INVALID',
      'userDataDir must not be inside or equal to the project root or .lavatory directory',
    );
  }

  const { entries } = readCaptureRegistry(normalizedUserDir);
  const nextEntries = entries.filter((entry) => {
    const candidate = directoryRealPath(entry.root) ?? path.resolve(entry.root);
    return !samePath(candidate, rootReal);
  });
  nextEntries.push({
    root: rootReal,
    project,
    enabled_at: now,
  });

  const registryPath = writeCaptureRegistryAtomic(normalizedUserDir, nextEntries);
  return {
    ok: true,
    action: 'enabled',
    root: rootReal,
    project,
    registryPath,
    total: nextEntries.length,
  };
}

export function disableLocalCapture({ root, userDataDir }) {
  if (typeof root !== 'string' || root.length === 0 || !path.isAbsolute(root)) {
    throw makeError('CAPTURE_ROOT_INVALID', 'root must be a non-empty absolute path');
  }
  const normalizedUserDir = requireValidUserDataDir(userDataDir);
  const registryPath = resolveCaptureRegistryPath(normalizedUserDir);
  const targetRoot = directoryRealPath(root) ?? path.resolve(root);
  const { exists, entries } = readCaptureRegistry(normalizedUserDir);
  if (!exists) {
    return {
      ok: true,
      action: 'disabled',
      root: targetRoot,
      removed: false,
      registryPath,
      total: 0,
    };
  }
  const nextEntries = entries.filter((entry) => {
    const candidate = directoryRealPath(entry.root) ?? path.resolve(entry.root);
    return !samePath(candidate, targetRoot);
  });
  const removed = nextEntries.length !== entries.length;
  if (removed) {
    writeCaptureRegistryAtomic(normalizedUserDir, nextEntries);
  }
  return {
    ok: true,
    action: 'disabled',
    root: targetRoot,
    removed,
    registryPath,
    total: nextEntries.length,
  };
}

export function listLocalCapture({ userDataDir }) {
  const normalizedUserDir = requireValidUserDataDir(userDataDir);
  const registryPath = resolveCaptureRegistryPath(normalizedUserDir);
  const { entries } = readCaptureRegistry(normalizedUserDir);
  const annotated = entries.map((entry) => {
    const rootReal = directoryRealPath(entry.root);
    let status;
    if (!rootReal) {
      status = 'missing_root';
    } else {
      try {
        const local = resolveLocalProject({ cwd: rootReal, env: {} });
        if (local === null) {
          status = 'marker_missing';
        } else if (local.project !== entry.project) {
          status = 'marker_mismatch';
        } else {
          status = 'active';
        }
      } catch {
        status = 'marker_invalid';
      }
    }
    return {
      ...entry,
      status,
    };
  });
  return {
    ok: true,
    registryPath,
    entries: annotated,
  };
}
