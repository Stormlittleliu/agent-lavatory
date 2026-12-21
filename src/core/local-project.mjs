import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { ensurePrivateObjectDescription } from './private-description.mjs';

const PROJECT_RE = /^lav-[0-9a-f]{32}$/;
const DATA_FILES = ['docs.sqlite', 'docs.sqlite-wal', 'docs.sqlite-shm', 'docs.sqlite-journal',
  'residue.sqlite', 'residue.sqlite-wal', 'residue.sqlite-shm', 'residue.sqlite-journal'];

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function lstatMaybe(path, code) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    return fail(code);
  }
}

function checkedRoot(value, code, requireAbsolute = false) {
  if (typeof value !== 'string' || value.length === 0 || (requireAbsolute && !isAbsolute(value))) fail(code);
  let absolute;
  try {
    absolute = resolve(value);
  } catch {
    fail(code);
  }
  const stat = lstatMaybe(absolute, code);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) fail(code);
  try {
    return realpathSync.native(absolute);
  } catch {
    fail(code);
  }
}

export function readLocalProjectLayout(root) {
  const base = join(root, '.lavatory');
  const baseStat = lstatMaybe(base, 'LAVATORY_MARKER_INVALID');
  if (!baseStat) return null;
  if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) fail('LAVATORY_MARKER_INVALID');

  const marker = join(base, 'project.json');
  const markerStat = lstatMaybe(marker, 'LAVATORY_MARKER_INVALID');
  if (!markerStat || markerStat.isSymbolicLink() || !markerStat.isFile() || markerStat.nlink > 1) fail('LAVATORY_MARKER_INVALID');

  let document;
  try {
    document = JSON.parse(readFileSync(marker, 'utf8'));
  } catch {
    fail('LAVATORY_MARKER_INVALID');
  }
  if (!document || typeof document !== 'object' || Array.isArray(document) || Object.keys(document).length !== 2 ||
      document.version !== 1 || typeof document.id !== 'string' || !PROJECT_RE.test(document.id)) fail('LAVATORY_MARKER_INVALID');

  const ignorePath = join(base, '.gitignore');
  const ignoreStat = lstatMaybe(ignorePath, 'LAVATORY_LAYOUT_INVALID');
  if (!ignoreStat || ignoreStat.isSymbolicLink() || !ignoreStat.isFile() || ignoreStat.nlink > 1) {
    fail('LAVATORY_LAYOUT_INVALID');
  }
  let ignore;
  try {
    ignore = readFileSync(ignorePath, 'utf8');
  } catch {
    fail('LAVATORY_LAYOUT_INVALID');
  }
  if (ignore !== '*\n' && ignore !== '*\r\n') fail('LAVATORY_LAYOUT_INVALID');

  const dataDir = join(base, 'local');
  const dataStat = lstatMaybe(dataDir, 'LAVATORY_LAYOUT_INVALID');
  if (!dataStat || dataStat.isSymbolicLink() || !dataStat.isDirectory()) fail('LAVATORY_LAYOUT_INVALID');
  for (const name of DATA_FILES) {
    const stat = lstatMaybe(join(dataDir, name), 'LAVATORY_LAYOUT_INVALID');
    if (stat && (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1)) fail('LAVATORY_LAYOUT_INVALID');
  }
  return { root, project: document.id, dataDir };
}

function discoverLocal(cwd) {
  let dir = checkedRoot(cwd, 'LAVATORY_CWD_INVALID');
  for (;;) {
    const found = readLocalProjectLayout(dir);
    if (found) return found;
    if (lstatMaybe(join(dir, '.git'), 'LAVATORY_CWD_INVALID')) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function explicitLocal(value) {
  const root = checkedRoot(value, 'LAVATORY_ROOT_INVALID', true);
  const found = readLocalProjectLayout(root);
  if (!found) fail('LAVATORY_ROOT_INVALID');
  return found;
}

function checkProjectEnv(found, env) {
  for (const key of ['LAVATORY_PROJECT', 'PROJECT_DOCS_PROJECT']) {
    const value = env[key];
    if (value !== undefined && value !== null && value !== '' && value !== found.project) {
      fail('LAVATORY_PROJECT_CONFLICT');
    }
  }
}

export function resolveLocalProject({ cwd = process.cwd(), env = process.env } = {}) {
  const source = env ?? {};
  let found;
  if (Object.hasOwn(source, 'LAVATORY_ROOT') && source.LAVATORY_ROOT !== undefined) {
    found = explicitLocal(source.LAVATORY_ROOT);
  } else {
    found = discoverLocal(cwd);
    if (!found) return null;
  }
  checkProjectEnv(found, source);
  return found;
}

export function initLocalProject(root) {
  const realRoot = checkedRoot(root, 'LAVATORY_ROOT_INVALID');
  const existing = readLocalProjectLayout(realRoot);
  if (existing) {
    ensurePrivateObjectDescription(realRoot);
    return existing;
  }

  const id = `lav-${randomUUID().replaceAll('-', '')}`;
  const target = join(realRoot, '.lavatory');
  let temp;
  try {
    temp = mkdtempSync(join(realRoot, '.lavatory-'));
    chmodSync(temp, 0o700);
    const dataDir = join(temp, 'local');
    mkdirSync(dataDir, { mode: 0o700 });
    chmodSync(dataDir, 0o700);
    writeFileSync(join(temp, '.gitignore'), '*\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    chmodSync(join(temp, '.gitignore'), 0o600);
    writeFileSync(join(temp, 'project.json'), `${JSON.stringify({ version: 1, id })}\n`, {
      encoding: 'utf8', mode: 0o600, flag: 'wx',
    });
    chmodSync(join(temp, 'project.json'), 0o600);
    renameSync(temp, target);
    temp = undefined;
  } catch (error) {
    if (temp) {
      try { rmSync(temp, { recursive: true, force: true }); } catch {}
    }
    if (typeof error?.code === 'string' && error.code.startsWith('LAVATORY_')) throw error;
    const raced = readLocalProjectLayout(realRoot);
    if (raced) {
      ensurePrivateObjectDescription(realRoot);
      return raced;
    }
    fail('LAVATORY_INIT_FAILED');
  }
  // Keep the documented { root, project, dataDir } result shape; the
  // description status is available from ensurePrivateObjectDescription.
  ensurePrivateObjectDescription(realRoot);
  return { root: realRoot, project: id, dataDir: join(target, 'local') };
}
