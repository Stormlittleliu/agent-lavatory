import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, realpathSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { PACKAGE_VERSION } from '../core/version.mjs';

const GIT_REDIRECT_ENV_OVERRIDES = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE', 'GIT_REPLACE_REF_BASE',
  'GIT_NO_REPLACE_OBJECTS', 'GIT_IMPLICIT_WORK_TREE', 'GIT_CONFIG_PARAMETERS',
];
const GIT_ENV_OVERRIDES = [...GIT_REDIRECT_ENV_OVERRIDES, 'GIT_CONFIG_COUNT'];
const sanitizeCode = (code, fallback) =>
  typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : fallback;
const writeJson = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const fail = (code) => (writeJson({ ok: false, code: sanitizeCode(code, 'SETUP_FAILED') }), 1);
const realpathNative = (p) => (typeof realpathSync.native === 'function' ? realpathSync.native(p) : realpathSync(p));
const normalizePath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);
const isGitConfigKey = (k) => /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(k);
const isAllowedGitConfigName = (k) =>
  typeof k === 'string' && /^(?:http|credential)\..+$/i.test(k) && !/[\u0000-\u001f\u007f]/.test(k);
const isWindowsAbsolutePath = (ws) => /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(ws);

function isSupportedNodeVersion(version = process.versions.node) {
  const [major, minor] = String(version || '').split('.').map(Number);
  return Number.isInteger(major) && Number.isInteger(minor) && (major > 24 || (major === 24 && minor >= 15));
}

function hasSafeGitConfigEnv(env) {
  const hasCount = hasOwn(env, 'GIT_CONFIG_COUNT') && env.GIT_CONFIG_COUNT !== undefined;
  const entryKeys = Object.keys(env).filter((k) => isGitConfigKey(k) && env[k] !== undefined);
  if (!hasCount) return entryKeys.length === 0;
  const rawCount = env.GIT_CONFIG_COUNT;
  if (typeof rawCount !== 'string' || !/^(?:0|[1-9]\d*)$/.test(rawCount)) return false;
  const count = Number(rawCount);
  if (!Number.isSafeInteger(count) || entryKeys.length !== count * 2) return false;
  for (let i = 0; i < count; i += 1) {
    const keyName = `GIT_CONFIG_KEY_${i}`;
    const valueName = `GIT_CONFIG_VALUE_${i}`;
    if (!hasOwn(env, keyName) || !hasOwn(env, valueName)) return false;
    if (typeof env[valueName] !== 'string') return false;
    if (!isAllowedGitConfigName(env[keyName])) return false;
  }
  return true;
}

export function hasGitEnvOverride(env = process.env) {
  if (GIT_REDIRECT_ENV_OVERRIDES.some((k) => hasOwn(env, k) && env[k] !== undefined)) return true;
  return !hasSafeGitConfigEnv(env);
}

function cleanChildEnv() {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
  for (const k of GIT_ENV_OVERRIDES) delete env[k];
  for (const k of Object.keys(env)) if (isGitConfigKey(k)) delete env[k];
  return env;
}

function lstatOrNull(target) {
  try { return lstatSync(target); } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

export function isValidWorkspacePath(ws) {
  if (typeof ws !== 'string' || ws.trim().length === 0 || ws.includes('\u0000') || !path.isAbsolute(ws)) {
    return false;
  }
  return process.platform !== 'win32' || isWindowsAbsolutePath(ws);
}

function parseSetupArgs(argv) {
  if (!Array.isArray(argv) || argv.length !== 4 || argv[0] !== 'setup' || argv[1] !== '--workspace' || argv[3] !== '--json') {
    return null;
  }
  return isValidWorkspacePath(argv[2]) ? argv[2] : null;
}

function verifyGitRoot(workspaceArg) {
  const resolved = path.resolve(workspaceArg);
  let st;
  try { st = lstatOrNull(resolved); } catch { return { ok: false, code: 'WORKSPACE_UNREADABLE' }; }
  if (!st) return { ok: false, code: 'WORKSPACE_NOT_FOUND' };
  if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, code: 'WORKSPACE_UNSAFE' };
  let workspaceReal;
  try { workspaceReal = realpathNative(resolved); } catch { return { ok: false, code: 'WORKSPACE_UNREADABLE' }; }
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: workspaceReal, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], env: cleanChildEnv(),
  });
  if (top.error) return { ok: false, code: 'GIT_UNAVAILABLE' };
  if (top.status !== 0) return { ok: false, code: 'NOT_GIT_REPO' };
  const firstLine = String(top.stdout || '').trim().split(/\r?\n/)[0];
  if (!firstLine) return { ok: false, code: 'NOT_GIT_REPO' };
  try {
    return normalizePath(workspaceReal) === normalizePath(realpathNative(path.resolve(firstLine)))
      ? { ok: true, workspaceReal }
      : { ok: false, code: 'NOT_GIT_ROOT' };
  } catch { return { ok: false, code: 'NOT_GIT_REPO' }; }
}

function checkGitignoreSafety(workspaceReal) {
  try {
    const gi = lstatOrNull(path.join(workspaceReal, '.gitignore'));
    return gi && (gi.isSymbolicLink() || !gi.isFile() || gi.nlink > 1) ? { ok: false, code: 'GITIGNORE_UNSAFE' } : { ok: true };
  } catch { return { ok: false, code: 'GITIGNORE_UNSAFE' }; }
}

function verifyInstalledWorkspace(workspaceReal, engine) {
  const { ENGINE_VERSION, SCHEMA_VERSION, buildDoctorReport, readMap } = engine;
  let doctor;
  try { doctor = buildDoctorReport({ workspace: workspaceReal }); } catch { return { ok: false, code: 'DOCTOR_FAILED' }; }
  if (!doctor || doctor.ok !== true) return { ok: false, code: 'DOCTOR_FAILED' };
  if (doctor.initialized !== true) return { ok: false, code: 'NOT_INITIALIZED' };
  if (
    doctor.version !== PACKAGE_VERSION || doctor.engine_version !== ENGINE_VERSION ||
    doctor.project_engine_version !== ENGINE_VERSION || doctor.schema_version !== SCHEMA_VERSION
  ) return { ok: false, code: 'VERSION_MISMATCH' };
  if (doctor.git_privacy !== 'ignored') return { ok: false, code: 'GIT_PRIVACY_NOT_IGNORED' };
  if (doctor.handoff !== 'present') return { ok: false, code: 'HANDOFF_MISSING' };
  let mapRes;
  try { mapRes = readMap({ workspace: workspaceReal }); } catch { return { ok: false, code: 'MAP_UNREADABLE' }; }
  if (!mapRes || mapRes.ok !== true) return { ok: false, code: sanitizeCode(mapRes?.code, 'MAP_UNREADABLE') };
  if (typeof mapRes.workspace !== 'string') return { ok: false, code: 'MAP_WORKSPACE_MISMATCH' };
  try {
    return normalizePath(realpathNative(mapRes.workspace)) === normalizePath(workspaceReal)
      ? { ok: true }
      : { ok: false, code: 'MAP_WORKSPACE_MISMATCH' };
  } catch { return { ok: false, code: 'MAP_WORKSPACE_MISMATCH' }; }
}

function validateGitWorkspace(workspaceArg) {
  if (!isValidWorkspacePath(workspaceArg)) return { ok: false, code: 'INVALID_ARGS' };
  if (!isSupportedNodeVersion()) return { ok: false, code: 'NODE_VERSION_UNSUPPORTED' };
  if (hasGitEnvOverride()) return { ok: false, code: 'GIT_ENV_UNSAFE' };
  return verifyGitRoot(workspaceArg);
}

export async function inspectInstalledWorkspace(workspaceArg) {
  try {
    const rootCheck = validateGitWorkspace(workspaceArg);
    if (!rootCheck.ok) return rootCheck;
    const { workspaceReal } = rootCheck;
    const giCheck = checkGitignoreSafety(workspaceReal);
    if (!giCheck.ok) return giCheck;
    const engine = await import('../core/lav-engine.mjs');
    const inspected = engine.inspectSetupFiles(workspaceReal);
    if (!inspected?.ok) return { ok: false, code: sanitizeCode(inspected?.code, 'PRIVATE_PATH_UNSAFE') };
    const verify = verifyInstalledWorkspace(workspaceReal, engine);
    if (!verify.ok) return verify;
    return { ok: true, workspaceReal };
  } catch { return { ok: false, code: 'SETUP_FAILED' }; }
}

export async function runSetup(argv = []) {
  try {
    const workspaceArg = parseSetupArgs(argv);
    if (!workspaceArg) return fail('INVALID_ARGS');
    const rootCheck = validateGitWorkspace(workspaceArg);
    if (!rootCheck.ok) return fail(rootCheck.code);
    const { workspaceReal } = rootCheck;
    const giCheck = checkGitignoreSafety(workspaceReal);
    if (!giCheck.ok) return fail(giCheck.code);
    const engine = await import('../core/lav-engine.mjs');
    const lavatoryDir = path.join(workspaceReal, '.lavatory');
    let existing;
    try { existing = lstatOrNull(lavatoryDir); } catch { return fail('PRIVATE_PATH_UNSAFE'); }
    let status = 'already_ready';
    if (!existing) {
      try { mkdirSync(lavatoryDir); } catch (err) { return fail(err?.code === 'EEXIST' ? 'INIT_LOCK_BUSY' : 'INIT_FAILED'); }
      let initRes;
      try { initRes = engine.initWorkspace({ workspace: workspaceReal }); } catch { initRes = null; }
      if (!initRes?.ok) {
        try { rmdirSync(lavatoryDir); } catch {}
        return fail(sanitizeCode(initRes?.code, 'INIT_FAILED'));
      }
      status = 'installed';
    }
    const postGi = checkGitignoreSafety(workspaceReal);
    if (!postGi.ok) return fail(postGi.code);
    const inspected = engine.inspectSetupFiles(workspaceReal);
    if (!inspected?.ok) return fail(sanitizeCode(inspected?.code, 'PRIVATE_PATH_UNSAFE'));
    const verify = verifyInstalledWorkspace(workspaceReal, engine);
    if (!verify.ok) return fail(verify.code);
    writeJson({ ok: true, status, git_privacy: 'ignored', handoff: 'present', map: true, host: 'not_configured_by_setup' });
    return 0;
  } catch { return fail('SETUP_FAILED'); }
}
