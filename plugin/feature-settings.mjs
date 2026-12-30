import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FEATURE_KEYS = Object.freeze(['md-nudge', 'dsh-shadow', 'dsh-prefetch', 'dsh-hit-notice']);

const KEY_SET = new Set(FEATURE_KEYS);
const MAX_BYTES = 16 * 1024;
const OPEN_FLAGS = (fs.constants.O_RDONLY ?? 0) | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertAbs(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || !path.isAbsolute(value)) {
    throw new Error(`${label} must be a non-empty absolute path.`);
  }
  return path.resolve(value);
}

function lstatOrNull(target) {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function assertSafeDir(dirPath, label) {
  const st = lstatOrNull(dirPath);
  if (st && (st.isSymbolicLink() || !st.isDirectory())) {
    throw new Error(`${label} must be a real, non-symlink directory: ${dirPath}`);
  }
}

function readSafeFile(filePath) {
  const st = lstatOrNull(filePath);
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Feature settings must be a regular, non-symlink file: ${filePath}`);
  }
  if (st.size > MAX_BYTES) throw new Error(`Feature settings exceeds ${MAX_BYTES} bytes: ${filePath}`);

  let fd;
  try {
    fd = fs.openSync(filePath, OPEN_FLAGS);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const fst = fs.fstatSync(fd);
    if (!fst.isFile() || fst.size > MAX_BYTES) {
      throw new Error(`Feature settings must be a regular file <= ${MAX_BYTES} bytes: ${filePath}`);
    }
    const buf = Buffer.allocUnsafe(MAX_BYTES + 1);
    let len = 0;
    while (len < buf.length) {
      const n = fs.readSync(fd, buf, len, buf.length - len, null);
      if (n === 0) break;
      len += n;
    }
    if (len > MAX_BYTES) throw new Error(`Feature settings exceeds ${MAX_BYTES} bytes: ${filePath}`);
    return UTF8.decode(buf.subarray(0, len));
  } finally {
    fs.closeSync(fd);
  }
}

function parseSettings(raw, filePath) {
  const data = JSON.parse(raw);
  if (!isPlainObject(data) || Object.keys(data).some((k) => k !== 'version' && k !== 'features')) {
    throw new Error(`Invalid feature settings structure: ${filePath}`);
  }
  if (data.version !== 1 || !isPlainObject(data.features)) {
    throw new Error(`Unsupported version or invalid features object: ${filePath}`);
  }
  const out = {};
  for (const key of Object.keys(data.features)) {
    if (!KEY_SET.has(key) || typeof data.features[key] !== 'boolean') {
      throw new Error(`Invalid feature entry "${key}" in ${filePath}`);
    }
    out[key] = data.features[key];
  }
  return out;
}

export function settingsPath(scope, root = null) {
  if (scope === 'global') {
    if (root !== null && root !== undefined) assertAbs(root, 'Project root');
    const fromEnv = hasOwn(process.env, 'LAVATORY_CONFIG_DIR');
    const dir = fromEnv
      ? assertAbs(process.env.LAVATORY_CONFIG_DIR, 'LAVATORY_CONFIG_DIR')
      : path.join(assertAbs(os.homedir(), 'Home directory'), '.config', 'agent-lavatory');
    if (!fromEnv) assertSafeDir(path.dirname(dir), 'Global .config directory');
    assertSafeDir(dir, 'Global config directory');
    return path.join(dir, 'features.json');
  }
  if (scope === 'local') {
    const resolved = assertAbs(root, 'Project root');
    assertSafeDir(resolved, 'Project root');
    assertSafeDir(path.join(resolved, '.lavatory'), 'Project .lavatory directory');
    return path.join(resolved, '.lavatory', 'features.json');
  }
  throw new Error(`Invalid settings scope: ${String(scope)}`);
}

function checkProject(root) {
  const resolved = assertAbs(root, 'Project root');
  const lavDir = path.join(resolved, '.lavatory');
  const rs = lstatOrNull(resolved);
  if (!rs || rs.isSymbolicLink() || !rs.isDirectory()) return false;
  const ls = lstatOrNull(lavDir);
  if (!ls || ls.isSymbolicLink() || !ls.isDirectory()) return false;
  const hs = lstatOrNull(path.join(lavDir, 'HANDOFF.md'));
  return Boolean(hs && !hs.isSymbolicLink() && hs.isFile());
}

export function hasProject(root) {
  try {
    return checkProject(root);
  } catch {
    return false;
  }
}

export function readSettings(scope, root = null, { requireProject = false } = {}) {
  const filePath = settingsPath(scope, root);
  if (scope === 'local' && !checkProject(root)) {
    if (requireProject) throw new Error(`Project is not initialized at ${root}; cannot read local features.`);
    return {};
  }
  const raw = readSafeFile(filePath);
  return raw === null ? {} : parseSettings(raw, filePath);
}

function buildResolved(globalMap, localMap, overrides) {
  const host = isPlainObject(overrides) ? overrides : {};
  const out = {};
  for (const key of FEATURE_KEYS) {
    if (hasOwn(host, key) && typeof host[key] === 'boolean') out[key] = { enabled: host[key], source: 'host' };
    else if (hasOwn(localMap, key)) out[key] = { enabled: localMap[key], source: 'local' };
    else if (hasOwn(globalMap, key)) out[key] = { enabled: globalMap[key], source: 'global' };
    else out[key] = { enabled: false, source: 'default' };
  }
  return out;
}

export function resolveFeatures(root = null, overrides = {}) {
  return buildResolved(readSettings('global', null), root == null ? {} : readSettings('local', root), overrides);
}

export function hostFeatures(root = null, overrides = {}) {
  try {
    return resolveFeatures(root, overrides);
  } catch {
    return buildResolved({}, {}, overrides);
  }
}
