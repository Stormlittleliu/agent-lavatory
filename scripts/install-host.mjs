#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasGitEnvOverride } from '../src/cli/setup.mjs';

const SOURCE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETUP_CLI = path.join(SOURCE_ROOT, 'src', 'cli', 'cli.mjs');
const PLUGIN_DIR = path.join(SOURCE_ROOT, 'plugin');
const SKILL_SRC = path.join(PLUGIN_DIR, 'skills', 'lavatory-workflow');
const OFFICIAL_GIT_URL = 'https://github.com/Stormlittleliu/agent-lavatory.git';
const PKG_NAME = 'agent-lavatory';
const PLUGIN_NAME = 'mcp-agent-lavatory';
const PLUGIN_ID = `${PLUGIN_NAME}@${PLUGIN_NAME}`;
const HOSTS = new Set(['codex', 'claude', 'antigravity', 'dsh', 'workbuddy']);
const PROFILES = new Set(['desktop', 'headless', 'web']);
const IS_WIN = process.platform === 'win32';
const GIT_KEYS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE', 'GIT_REPLACE_REF_BASE', 'GIT_NO_REPLACE_OBJECTS', 'GIT_IMPLICIT_WORK_TREE', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT'];

const normPath = (p) => (IS_WIN ? path.resolve(p).toLowerCase() : path.resolve(p));
const realOrResolve = (p) => { try { return (fs.realpathSync.native ?? fs.realpathSync)(path.resolve(p)); } catch { return path.resolve(p); } };
const samePath = (a, b) => typeof a === 'string' && path.isAbsolute(a) && normPath(realOrResolve(a)) === normPath(realOrResolve(b));
const lstatOrNull = (p) => { try { return fs.lstatSync(p); } catch (e) { if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null; throw e; } };
const sanitizeCode = (c, fb) => (typeof c === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(c) ? c : fb);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const timeoutMs = () => {
  const raw = process.env.LAVATORY_INSTALL_TIMEOUT_MS;
  return raw && /^\d+$/.test(raw) ? Math.max(100, Math.min(120_000, Number(raw))) : 30_000;
};
const fail = (code, detail, hostInstall, extra = {}) => ({ ok: false, code, ...(detail ? { detail } : {}), ...(hostInstall ? { host_install: hostInstall } : {}), ...extra });

function childEnv(stripGit = true) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
  if (stripGit) {
    for (const k of GIT_KEYS) delete env[k];
    for (const k of Object.keys(env)) if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(k)) delete env[k];
  }
  return env;
}

function resolveBin(cmd) {
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const exts = IS_WIN ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map((s) => s.trim()).filter(Boolean) : [''];
  const suffixes = IS_WIN ? (path.extname(cmd) ? ['', ...exts] : exts) : [''];
  for (const dir of dirs) {
    for (const ext of suffixes) {
      const p = path.join(dir, `${cmd}${ext}`);
      try {
        if (!fs.statSync(p).isFile()) continue;
        if (!IS_WIN) fs.accessSync(p, fs.constants.X_OK);
        return p;
      } catch {}
    }
  }
  return null;
}

function runCmd(cmd, args, { cwd = SOURCE_ROOT, env = childEnv(true), ms = 30_000 } = {}) {
  if (args.some((a) => typeof a !== 'string' || /[\u0000\r\n]/.test(a))) {
    return { ok: false, code: 'UNSAFE_CMD_ARG', status: null, stdout: '', timedOut: false };
  }
  const isCmd = IS_WIN && /\.(cmd|bat)$/i.test(cmd);
  if (isCmd && (/[%!"&|<>^()\u0000\r\n]/.test(cmd) || args.some((a) => /[%!"&|<>^()]/.test(a)))) {
    return { ok: false, code: 'UNSAFE_CMD_ARG', status: null, stdout: '', timedOut: false };
  }
  const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
  const bin = isCmd ? (process.env.ComSpec || 'cmd.exe') : cmd;
  const argv = isCmd ? ['/d', '/s', '/c', `"${[q(cmd), ...args.map(q)].join(' ')}"`] : args;
  const res = spawnSync(bin, argv, { cwd, env, encoding: 'utf8', timeout: ms, windowsHide: true, windowsVerbatimArguments: isCmd, maxBuffer: 8 * 1024 * 1024, shell: false });
  if (res.error) return { ok: false, code: res.error.code === 'ETIMEDOUT' ? 'TIMEOUT' : 'SPAWN_ERROR', status: null, stdout: String(res.stdout || ''), timedOut: res.error.code === 'ETIMEDOUT' };
  if (res.signal) return { ok: false, code: 'TIMEOUT', status: null, stdout: String(res.stdout || ''), timedOut: true };
  return { ok: res.status === 0, code: res.status === 0 ? null : 'HOST_COMMAND_FAILED', status: res.status, stdout: String(res.stdout || ''), timedOut: false };
}

function runJson(bin, args, ms) {
  const res = runCmd(bin, args, { ms });
  if (!res.ok) return { ok: false, code: res.code, timedOut: res.timedOut };
  try { return { ok: true, value: JSON.parse(res.stdout.trim()) }; } catch { return { ok: false, code: 'HOST_PLUGIN_UNKNOWN_STATE', timedOut: false }; }
}

function parseArgs(argv) {
  const out = { workspace: null, host: null, profile: null, apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') {
      if (out.apply) return fail('INVALID_ARGS', 'duplicate --apply');
      out.apply = true;
    } else if (a === '--workspace' || a === '--host' || a === '--profile') {
      const k = a.slice(2);
      const v = argv[++i];
      if (out[k] !== null || !v || v.startsWith('--') || /[\u0000\r\n]/.test(v)) return fail('INVALID_ARGS', `invalid ${a}`);
      out[k] = v;
    } else return fail('INVALID_ARGS', `unexpected argument: ${a}`);
  }
  if (!out.workspace || !out.host || !HOSTS.has(out.host)) return fail('INVALID_ARGS', '--workspace and valid --host required');
  if (!path.isAbsolute(out.workspace) || (IS_WIN && !/^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(out.workspace))) {
    return fail('INVALID_ARGS', '--workspace must be an absolute path');
  }
  if (out.host === 'dsh' ? !PROFILES.has(out.profile) : out.profile !== null) {
    return fail('INVALID_ARGS', out.host === 'dsh' ? '--host dsh requires --profile desktop|headless|web' : '--profile is only for --host dsh');
  }
  return { ok: true, ...out };
}

function verifyGitRootReadonly(ws, ms) {
  const st = lstatOrNull(path.resolve(ws));
  if (!st) return fail('WORKSPACE_NOT_FOUND');
  if (st.isSymbolicLink() || !st.isDirectory()) return fail('WORKSPACE_UNSAFE');
  const wsReal = realOrResolve(ws);
  const git = runCmd('git', ['rev-parse', '--show-toplevel'], { cwd: wsReal, ms: Math.min(ms, 10_000) });
  if (git.timedOut) return fail('TIMEOUT', undefined, undefined, { timedOut: true });
  if (git.code === 'SPAWN_ERROR') return fail('GIT_UNAVAILABLE');
  const top = git.stdout.trim().split(/\r?\n/)[0];
  if (!git.ok || !top) return fail('NOT_GIT_REPO');
  return samePath(wsReal, top) ? { ok: true, workspaceReal: wsReal } : fail('NOT_GIT_ROOT');
}

function checkGlobals(version, ms) {
  const entries = {};
  const expected = `${PKG_NAME} ${version}`;
  for (const name of [PKG_NAME, 'lavatory']) {
    const bin = resolveBin(name);
    if (!bin) return fail('GLOBAL_MISSING', `missing ${name}`, undefined, { entries });
    const res = runCmd(bin, ['--version'], { ms });
    if (res.timedOut) return fail('TIMEOUT', `${name} --version timed out`, undefined, { timedOut: true, entries });
    const actual = res.stdout.trim();
    entries[name] = { path: bin, output: actual };
    if (!res.ok || actual !== expected) return fail('GLOBAL_VERSION_MISMATCH', `${name} expected "${expected}", got "${actual}"`, undefined, { entries });
  }
  return { ok: true, entries };
}

function readJsonFileIfRegular(filePath) {
  const st = lstatOrNull(filePath);
  if (!st || st.isSymbolicLink() || !st.isFile()) return null;
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return null; }
}

function inspectCodex(bin, version, ms) {
  const mp = runJson(bin, ['plugin', 'marketplace', 'list', '--json'], ms);
  if (!mp.ok) return fail(mp.code, 'codex marketplace list failed', { kind: 'plugin', status: mp.timedOut ? 'timeout' : 'blocked' }, { timedOut: mp.timedOut });
  if (!mp.value || !Array.isArray(mp.value.marketplaces)) return fail('HOST_PLUGIN_UNKNOWN_STATE', 'unexpected codex marketplace list JSON', { kind: 'plugin', status: 'blocked' });
  const existingMp = mp.value.marketplaces.find((m) => m && typeof m === 'object' && m.name === PLUGIN_NAME);
  let marketplace = 'missing';
  if (existingMp) {
    const src = existingMp.marketplaceSource;
    const okSource = src?.sourceType === 'git'
      ? src.source === OFFICIAL_GIT_URL
      : (samePath(existingMp.root, SOURCE_ROOT) || samePath(src?.source, SOURCE_ROOT) || samePath(src?.path, SOURCE_ROOT));
    if (!okSource) return fail('MARKETPLACE_CONFLICT', 'codex marketplace points to another source', { kind: 'plugin', status: 'blocked' });
    marketplace = 'already_present';
  }
  const pl = runJson(bin, ['plugin', 'list', '--marketplace', PLUGIN_NAME, '--json'], ms);
  if (!pl.ok) return fail(pl.code, 'codex plugin list failed', { kind: 'plugin', status: pl.timedOut ? 'timeout' : 'blocked' }, { timedOut: pl.timedOut });
  if (!pl.value || !Array.isArray(pl.value.installed)) return fail('HOST_PLUGIN_UNKNOWN_STATE', 'unexpected codex plugin list JSON', { kind: 'plugin', status: 'blocked' });
  const entry = pl.value.installed.find((p) => p && typeof p === 'object' && p.pluginId === PLUGIN_ID);
  if (!entry) return { ok: true, state: 'missing', marketplace };
  if (marketplace === 'missing') return fail('MARKETPLACE_CONFLICT', 'codex plugin present but marketplace is missing', { kind: 'plugin', status: 'blocked', plugin: PLUGIN_ID });
  if (entry.installed !== true || typeof entry.version !== 'string' || typeof entry.enabled !== 'boolean') {
    return fail('HOST_PLUGIN_UNKNOWN_STATE', 'codex plugin entry incomplete', { kind: 'plugin', status: 'blocked', plugin: PLUGIN_ID });
  }
  if (entry.version !== version) return fail('HOST_VERSION_MISMATCH', `codex plugin version ${entry.version} != ${version}`, { kind: 'plugin', status: 'blocked', plugin: PLUGIN_ID, installed_version: entry.version });
  if (!entry.enabled) return fail('HOST_PLUGIN_DISABLED', 'codex plugin is disabled', { kind: 'plugin', status: 'blocked', plugin: PLUGIN_ID });
  return { ok: true, state: 'ready', marketplace };
}

function inspectClaude(bin, version, ms) {
  const mp = runJson(bin, ['plugin', 'marketplace', 'list', '--json'], ms);
  if (!mp.ok) return fail(mp.code, 'claude marketplace list failed', { kind: 'plugin', status: mp.timedOut ? 'timeout' : 'blocked' }, { timedOut: mp.timedOut });
  if (!Array.isArray(mp.value)) return fail('HOST_PLUGIN_UNKNOWN_STATE', 'unexpected claude marketplace list JSON', { kind: 'plugin', status: 'blocked' });
  const existingMp = mp.value.find((m) => m && typeof m === 'object' && m.name === PLUGIN_NAME);
  let marketplace = 'missing';
  let trustedPluginFolder = PLUGIN_DIR;
  if (existingMp) {
    if (existingMp.source !== 'directory' || !samePath(existingMp.path, SOURCE_ROOT)) {
      return fail('MARKETPLACE_CONFLICT', 'claude marketplace points to another source', { kind: 'plugin', status: 'blocked' });
    }
    if (typeof existingMp.installLocation === 'string' && path.isAbsolute(existingMp.installLocation)) {
      trustedPluginFolder = samePath(existingMp.installLocation, SOURCE_ROOT) ? PLUGIN_DIR : path.join(existingMp.installLocation, 'plugin');
    }
    marketplace = 'already_present';
  }
  const pl = runJson(bin, ['plugin', 'list', '--json'], ms);
  if (!pl.ok) return fail(pl.code, 'claude plugin list failed', { kind: 'plugin', status: pl.timedOut ? 'timeout' : 'blocked' }, { timedOut: pl.timedOut });
  if (!Array.isArray(pl.value)) return fail('HOST_PLUGIN_UNKNOWN_STATE', 'unexpected claude plugin list JSON', { kind: 'plugin', status: 'blocked' });
  const entry = pl.value.find((p) => p && typeof p === 'object' && p.id === PLUGIN_ID);
  if (!entry) return { ok: true, state: 'missing', marketplace };
  if (marketplace === 'missing') return fail('MARKETPLACE_CONFLICT', 'claude plugin present but marketplace is missing', { kind: 'plugin', status: 'blocked', plugin: PLUGIN_ID });
  if (entry.scope !== 'user') return fail('HOST_PLUGIN_CONFLICT', `claude plugin scope is ${String(entry.scope)}`, { kind: 'plugin', status: 'blocked', plugin: PLUGIN_ID });
  if (typeof entry.enabled !== 'boolean') return fail('HOST_PLUGIN_UNKNOWN_STATE', 'claude plugin enabled state unknown', { kind: 'plugin', status: 'blocked', plugin: PLUGIN_ID });
  let effectiveVersion = typeof entry.version === 'string' ? entry.version : null;
  if (effectiveVersion !== version && typeof entry.readFromFolder === 'string') {
    if (samePath(entry.readFromFolder, PLUGIN_DIR) || samePath(entry.readFromFolder, trustedPluginFolder)) {
      const manifest = readJsonFileIfRegular(path.join(entry.readFromFolder, '.claude-plugin', 'plugin.json'));
      if (manifest?.name === PLUGIN_NAME && typeof manifest.version === 'string') effectiveVersion = manifest.version;
    }
  }
  if (!effectiveVersion) return fail('HOST_PLUGIN_UNKNOWN_STATE', 'claude plugin version unknown', { kind: 'plugin', status: 'blocked', plugin: PLUGIN_ID });
  if (effectiveVersion !== version) return fail('HOST_VERSION_MISMATCH', `claude plugin version ${effectiveVersion} != ${version}`, { kind: 'plugin', status: 'blocked', plugin: PLUGIN_ID, installed_version: effectiveVersion });
  if (!entry.enabled) return fail('HOST_PLUGIN_DISABLED', 'claude plugin is disabled', { kind: 'plugin', status: 'blocked', plugin: PLUGIN_ID });
  return { ok: true, state: 'ready', marketplace };
}

function inspectAntigravity(bin, version, ms) {
  const pl = runJson(bin, ['plugin', 'list', '--json'], ms);
  if (!pl.ok) return fail(pl.code, 'agy plugin list failed', { kind: 'plugin', status: pl.timedOut ? 'timeout' : 'blocked' }, { timedOut: pl.timedOut });
  const list = Array.isArray(pl.value) ? pl.value : (Array.isArray(pl.value?.plugins) ? pl.value.plugins : null);
  if (!list) return fail('HOST_PLUGIN_UNKNOWN_STATE', 'unexpected agy plugin list JSON', { kind: 'plugin', status: 'blocked' });
  const entry = list.find((p) => p && typeof p === 'object' && (p.name === PLUGIN_NAME || p.id === PLUGIN_NAME));
  if (!entry) return { ok: true, state: 'missing' };
  if (typeof entry.version !== 'string') return fail('HOST_PLUGIN_UNKNOWN_STATE', 'agy plugin version unknown', { kind: 'plugin', status: 'blocked', plugin: PLUGIN_NAME });
  if (entry.version !== version) return fail('HOST_VERSION_MISMATCH', `agy plugin occupied by ${entry.version}`, { kind: 'plugin', status: 'blocked', plugin: PLUGIN_NAME, installed_version: entry.version });
  if (typeof entry.enabled !== 'boolean') return fail('HOST_PLUGIN_UNKNOWN_STATE', 'agy plugin enabled state unknown', { kind: 'plugin', status: 'blocked', plugin: PLUGIN_NAME });
  if (!entry.enabled) return fail('HOST_PLUGIN_DISABLED', 'agy plugin is disabled', { kind: 'plugin', status: 'blocked', plugin: PLUGIN_NAME });
  return { ok: true, state: 'ready' };
}

function checkDshSourceDeps(profile) {
  const req = createRequire(path.join(SOURCE_ROOT, 'package.json'));
  for (const spec of ['@modelcontextprotocol/sdk/server/mcp.js', 'zod']) {
    try { req.resolve(spec); } catch {
      return fail('DSH_DEPENDENCIES_MISSING', `missing ${spec}; run "npm ci --ignore-scripts" in the trusted source clone and retry`, { kind: 'plugin', status: 'blocked', profile });
    }
  }
  return { ok: true };
}

function resolveDshLinkTarget(item, dep, profile) {
  if (typeof dep.path === 'string' && path.isAbsolute(dep.path)) return { ok: true, target: dep.path };
  const raw = typeof dep.version === 'string' && dep.version.startsWith('link:') ? dep.version.slice(5) : '';
  if (!raw) return fail('HOST_PLUGIN_UNKNOWN_STATE', 'dsh link target path missing', { kind: 'plugin', status: 'blocked', profile });
  if (path.isAbsolute(raw)) return { ok: true, target: raw };
  if (typeof item.path === 'string' && path.isAbsolute(item.path)) return { ok: true, target: path.resolve(item.path, raw) };
  return fail('HOST_PLUGIN_UNKNOWN_STATE', 'dsh relative link target cannot be resolved', { kind: 'plugin', status: 'blocked', profile });
}

function inspectDsh(bin, profile, version, ms) {
  const pl = runJson(bin, ['plugin', '--profile', profile, 'list', '--json'], ms);
  if (!pl.ok) return fail(pl.code, 'dsh plugin list failed', { kind: 'plugin', status: pl.timedOut ? 'timeout' : 'blocked', profile }, { timedOut: pl.timedOut });
  if (!Array.isArray(pl.value) || pl.value.length === 0) return fail('HOST_PLUGIN_UNKNOWN_STATE', 'unexpected dsh plugin list JSON', { kind: 'plugin', status: 'blocked', profile });
  for (const item of pl.value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return fail('HOST_PLUGIN_UNKNOWN_STATE', 'malformed dsh plugin list entry', { kind: 'plugin', status: 'blocked', profile });
    const deps = item.dependencies;
    if (deps === undefined) {
      if (item.name === `dsh-profile-${profile}` && typeof item.path === 'string' && path.isAbsolute(item.path) && item.private === true) continue;
      return fail('HOST_PLUGIN_UNKNOWN_STATE', 'unrelated dsh plugin list entry', { kind: 'plugin', status: 'blocked', profile });
    }
    if (!deps || typeof deps !== 'object' || Array.isArray(deps)) return fail('HOST_PLUGIN_UNKNOWN_STATE', 'malformed dsh dependencies', { kind: 'plugin', status: 'blocked', profile });
    if (hasOwn(deps, PLUGIN_NAME)) return fail('HOST_PLUGIN_CONFLICT', 'legacy mcp-agent-lavatory package present in dsh profile', { kind: 'plugin', status: 'blocked', profile });
    if (!hasOwn(deps, PKG_NAME)) continue;
    const dep = deps[PKG_NAME];
    if (!dep || typeof dep !== 'object' || Array.isArray(dep)) return fail('HOST_PLUGIN_UNKNOWN_STATE', 'malformed dsh agent-lavatory dependency', { kind: 'plugin', status: 'blocked', profile });
    if (typeof dep.version === 'string' && dep.version.startsWith('link:')) {
      const resolved = resolveDshLinkTarget(item, dep, profile);
      if (!resolved.ok) return resolved;
      const pkg = samePath(resolved.target, SOURCE_ROOT) ? { name: PKG_NAME, version } : readJsonFileIfRegular(path.join(resolved.target, 'package.json'));
      if (pkg?.name === PKG_NAME && pkg.version === version) return { ok: true, state: 'ready', installedVersion: version };
      return fail('HOST_VERSION_MISMATCH', 'dsh linked plugin differs; refusing to overwrite', { kind: 'plugin', status: 'blocked', profile });
    }
    if (dep.version === version) return { ok: true, state: 'ready', installedVersion: version };
    return fail('HOST_VERSION_MISMATCH', `dsh plugin version ${String(dep.version)} != ${version}; refusing to overwrite`, { kind: 'plugin', status: 'blocked', profile });
  }
  return { ok: true, state: 'missing' };
}

function dirManifest(root) {
  const out = new Map();
  const walk = (rel) => {
    const abs = rel ? path.join(root, rel) : root;
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) throw new Error('SYMLINK');
    if (st.isDirectory()) return fs.readdirSync(abs).sort().forEach((n) => walk(rel ? path.join(rel, n) : n));
    if (!st.isFile()) throw new Error('NON_FILE');
    out.set(rel.split(path.sep).join('/'), createHash('sha256').update(fs.readFileSync(abs)).digest('hex'));
  };
  walk('');
  return out;
}

const sameManifest = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

function copyNoOverwrite(src, dst) {
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) throw new Error('SYMLINK');
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: false });
    for (const n of fs.readdirSync(src).sort()) copyNoOverwrite(path.join(src, n), path.join(dst, n));
  } else fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
}

function inspectWorkBuddy() {
  const wbDir = path.join(os.homedir(), '.workbuddy');
  const skillsDir = path.join(wbDir, 'skills');
  const target = path.join(skillsDir, 'lavatory-workflow');
  const base = { kind: 'skill', target, mcp: 'not_configured_by_installer', hooks: 'not_configured_by_installer' };
  let srcMap;
  try {
    srcMap = dirManifest(SKILL_SRC);
    if (!srcMap.has('SKILL.md')) throw new Error('NO_SKILL_MD');
  } catch { return fail('WORKBUDDY_SKILL_SOURCE_INVALID', undefined, { ...base, status: 'failed' }); }
  for (const d of [wbDir, skillsDir]) {
    const st = lstatOrNull(d);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return fail('WORKBUDDY_PATH_UNSAFE', undefined, { ...base, status: 'blocked' });
  }
  const existing = lstatOrNull(target);
  if (!existing) return { ok: true, state: 'missing', skillsDir, target, srcMap, base };
  if (existing.isSymbolicLink() || !existing.isDirectory()) return fail('WORKBUDDY_PATH_UNSAFE', undefined, { ...base, status: 'blocked' });
  try {
    if (sameManifest(srcMap, dirManifest(target))) return { ok: true, state: 'ready', base, fileCount: srcMap.size };
  } catch {}
  return fail('WORKBUDDY_SKILL_EXISTS', 'existing WorkBuddy skill differs; refusing to overwrite', { ...base, status: 'blocked' });
}

function applyWorkBuddy(pre) {
  if (pre.state === 'ready') return { ok: true, host_install: { ...pre.base, status: 'skipped_already_installed', file_count: pre.fileCount } };
  let created = false;
  try {
    fs.mkdirSync(pre.skillsDir, { recursive: true });
    fs.mkdirSync(pre.target, { recursive: false });
    created = true;
    for (const n of fs.readdirSync(SKILL_SRC).sort()) copyNoOverwrite(path.join(SKILL_SRC, n), path.join(pre.target, n));
    if (!sameManifest(pre.srcMap, dirManifest(pre.target))) throw new Error('CHECKSUM');
    return { ok: true, host_install: { ...pre.base, status: 'installed', file_count: pre.srcMap.size } };
  } catch {
    if (created) try { fs.rmSync(pre.target, { recursive: true, force: true }); } catch {}
    return fail('WORKBUDDY_SKILL_INVALID', 'failed to copy or verify WorkBuddy skill', { ...pre.base, status: 'failed' });
  }
}

function preflightHost(parsed, version, ms) {
  if (parsed.host === 'workbuddy') return inspectWorkBuddy();
  const bin = resolveBin(parsed.host === 'antigravity' ? 'agy' : parsed.host);
  if (!bin) return fail('HOST_CLI_MISSING', `missing ${parsed.host} CLI`, { kind: 'plugin', status: 'failed' });
  const pre = parsed.host === 'codex' ? inspectCodex(bin, version, ms)
    : parsed.host === 'claude' ? inspectClaude(bin, version, ms)
    : parsed.host === 'antigravity' ? inspectAntigravity(bin, version, ms)
    : inspectDsh(bin, parsed.profile, version, ms);
  if (!pre.ok) return pre;
  if (parsed.host === 'dsh' && pre.state === 'missing') {
    const deps = checkDshSourceDeps(parsed.profile);
    if (!deps.ok) return deps;
  }
  return { ...pre, bin };
}

function applyCliHost(parsed, pre, version, ms) {
  const { bin } = pre;
  if (parsed.host === 'codex' || parsed.host === 'claude') {
    const isClaude = parsed.host === 'claude';
    const scope = isClaude ? { scope: 'user' } : {};
    if (pre.state === 'ready') return { ok: true, host_install: { kind: 'plugin', status: 'skipped_already_installed', plugin: PLUGIN_ID, ...scope, version, marketplace: pre.marketplace } };
    let marketplace = pre.marketplace;
    if (marketplace === 'missing') {
      const addMp = runCmd(bin, ['plugin', 'marketplace', 'add', SOURCE_ROOT], { ms });
      if (!addMp.ok) return fail(addMp.code, `${parsed.host} marketplace add failed`, { kind: 'plugin', status: addMp.timedOut ? 'timeout' : 'failed' }, { timedOut: addMp.timedOut });
      marketplace = 'added';
    }
    const installArgs = isClaude ? ['plugin', 'install', PLUGIN_ID, '--scope', 'user'] : ['plugin', 'add', PLUGIN_ID];
    const addPl = runCmd(bin, installArgs, { ms });
    if (!addPl.ok) return fail(addPl.code, `${parsed.host} plugin install failed`, { kind: 'plugin', status: addPl.timedOut ? 'timeout' : 'failed', marketplace }, { timedOut: addPl.timedOut });
    const after = isClaude ? inspectClaude(bin, version, ms) : inspectCodex(bin, version, ms);
    if (!after.ok || after.state !== 'ready') return after.ok ? fail('HOST_VERIFY_FAILED', `${parsed.host} plugin not ready after install`, { kind: 'plugin', status: 'failed', marketplace }) : after;
    return { ok: true, host_install: { kind: 'plugin', status: 'installed', plugin: PLUGIN_ID, ...scope, version, marketplace } };
  }
  if (parsed.host === 'antigravity') {
    if (pre.state === 'ready') return { ok: true, host_install: { kind: 'plugin', status: 'skipped_already_installed', plugin: PLUGIN_NAME, version } };
    const addPl = runCmd(bin, ['plugin', 'install', PLUGIN_DIR], { ms });
    if (!addPl.ok) return fail(addPl.code, 'agy plugin install failed', { kind: 'plugin', status: addPl.timedOut ? 'timeout' : 'failed' }, { timedOut: addPl.timedOut });
    const after = inspectAntigravity(bin, version, ms);
    if (!after.ok || after.state !== 'ready') return after.ok ? fail('HOST_VERIFY_FAILED', 'agy plugin not ready after install', { kind: 'plugin', status: 'failed' }) : after;
    return { ok: true, host_install: { kind: 'plugin', status: 'installed', plugin: PLUGIN_NAME, version, source: PLUGIN_DIR } };
  }
  if (pre.state === 'ready') return { ok: true, host_install: { kind: 'plugin', status: 'skipped_already_installed', profile: parsed.profile, plugin: PKG_NAME, version } };
  const addPl = runCmd(bin, ['plugin', '--profile', parsed.profile, 'add', '--offline', SOURCE_ROOT], { ms });
  if (!addPl.ok) return fail(addPl.code, 'dsh plugin add failed', { kind: 'plugin', status: addPl.timedOut ? 'timeout' : 'failed', profile: parsed.profile }, { timedOut: addPl.timedOut });
  const after = inspectDsh(bin, parsed.profile, version, ms);
  if (!after.ok || after.state !== 'ready') return after.ok ? fail('HOST_VERIFY_FAILED', 'dsh plugin not ready after add', { kind: 'plugin', status: 'failed', profile: parsed.profile }) : after;
  return { ok: true, host_install: { kind: 'plugin', status: 'installed', profile: parsed.profile, plugin: PKG_NAME, version, source: SOURCE_ROOT } };
}

function buildPlan(args, wsReal, version) {
  const actions = {
    codex: [['codex', 'plugin', 'marketplace', 'list', '--json'], ['codex', 'plugin', 'list', '--marketplace', PLUGIN_NAME, '--json'], ['codex', 'plugin', 'marketplace', 'add', SOURCE_ROOT], ['codex', 'plugin', 'add', PLUGIN_ID]],
    claude: [['claude', 'plugin', 'marketplace', 'list', '--json'], ['claude', 'plugin', 'list', '--json'], ['claude', 'plugin', 'marketplace', 'add', SOURCE_ROOT], ['claude', 'plugin', 'install', PLUGIN_ID, '--scope', 'user']],
    antigravity: [['agy', 'plugin', 'list', '--json'], ['agy', 'plugin', 'install', PLUGIN_DIR]],
    dsh: [['dsh', 'plugin', '--profile', args.profile, 'list', '--json'], ['dsh', 'plugin', '--profile', args.profile, 'add', '--offline', SOURCE_ROOT]],
  };
  const hostInstall = args.host === 'workbuddy'
    ? { kind: 'skill', status: 'planned', source: SKILL_SRC, target: path.join(os.homedir(), '.workbuddy', 'skills', 'lavatory-workflow'), mcp: 'not_configured_by_installer', hooks: 'not_configured_by_installer' }
    : { kind: 'plugin', status: 'planned', ...(args.profile ? { profile: args.profile } : {}), ...(args.host === 'claude' ? { scope: 'user' } : {}), actions: actions[args.host] };
  return {
    ok: true,
    mode: 'plan',
    workspace: wsReal,
    host: args.host,
    profile: args.profile,
    version,
    checks: { globals: { status: 'planned', required: [PKG_NAME, 'lavatory'], expected_version: version } },
    project: { status: 'planned', command: [process.execPath, SETUP_CLI, 'setup', '--workspace', wsReal, '--json'] },
    host_install: hostInstall,
    verification: { status: 'not_run', needs_new_session: true },
  };
}

function emit(obj, code) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
  process.exitCode = code;
}

function main() {
  const ms = timeoutMs();
  const version = JSON.parse(fs.readFileSync(path.join(SOURCE_ROOT, 'package.json'), 'utf8')).version;
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.ok) return emit({ ok: false, mode: 'unknown', host: null, profile: null, version, code: parsed.code, detail: parsed.detail, verification: { status: 'not_verified', needs_new_session: false } }, 1);
  const mode = parsed.apply ? 'apply' : 'plan';
  const base = { mode, workspace: parsed.workspace, host: parsed.host, profile: parsed.profile, version };
  const hostKind = parsed.host === 'workbuddy' ? 'skill' : 'plugin';
  const notVerified = { status: 'not_verified', needs_new_session: false };

  if (hasGitEnvOverride()) return emit({ ok: false, ...base, code: 'GIT_ENV_UNSAFE', project: { status: 'skipped_git_env_unsafe' }, host_install: { kind: hostKind, status: 'skipped_git_env_unsafe' }, verification: notVerified }, 1);
  const root = verifyGitRootReadonly(parsed.workspace, ms);
  if (!root.ok) return emit({ ok: false, ...base, code: root.code, ...(root.timedOut ? { timed_out: true } : {}), verification: notVerified }, 1);
  base.workspace = root.workspaceReal;
  if (!parsed.apply) return emit(buildPlan(parsed, root.workspaceReal, version), 0);

  const globals = checkGlobals(version, ms);
  if (!globals.ok) return emit({ ok: false, ...base, code: globals.code, detail: globals.detail, ...(globals.timedOut ? { timed_out: true } : {}), checks: { globals: { status: 'failed', entries: globals.entries } }, project: { status: 'skipped_globals_failed' }, host_install: { kind: hostKind, status: 'skipped_globals_failed' }, verification: notVerified }, 1);

  // Read-only host preflight before creating .lavatory/.
  const pre = preflightHost(parsed, version, ms);
  if (!pre.ok) return emit({ ok: false, ...base, code: pre.code, ...(pre.detail ? { detail: pre.detail } : {}), ...(pre.timedOut ? { timed_out: true } : {}), checks: { globals: { status: 'ok', entries: globals.entries } }, project: { status: 'skipped_host_preflight_failed' }, host_install: pre.host_install, verification: notVerified }, 1);

  const setup = runCmd(process.execPath, [SETUP_CLI, 'setup', '--workspace', root.workspaceReal, '--json'], { cwd: SOURCE_ROOT, env: childEnv(false), ms });
  if (setup.timedOut) return emit({ ok: false, ...base, code: 'TIMEOUT', timed_out: true, checks: { globals: { status: 'ok', entries: globals.entries } }, project: { status: 'timeout' }, host_install: { kind: hostKind, status: 'skipped_project_failed' }, verification: notVerified }, 1);
  let setupJson = null;
  try { setupJson = JSON.parse(setup.stdout.trim()); } catch {}
  if (!setup.ok || setupJson?.ok !== true) {
    const code = sanitizeCode(setupJson?.code, 'PROJECT_SETUP_FAILED');
    return emit({ ok: false, ...base, code, checks: { globals: { status: 'ok', entries: globals.entries } }, project: { status: 'failed', code }, host_install: { kind: hostKind, status: 'skipped_project_failed' }, verification: notVerified }, 1);
  }
  const project = { status: setupJson.status, git_privacy: setupJson.git_privacy, handoff: setupJson.handoff, map: setupJson.map };

  const hostRes = parsed.host === 'workbuddy' ? applyWorkBuddy(pre) : applyCliHost(parsed, pre, version, ms);
  if (!hostRes.ok) return emit({ ok: false, ...base, code: hostRes.code, ...(hostRes.detail ? { detail: hostRes.detail } : {}), ...(hostRes.timedOut ? { timed_out: true } : {}), checks: { globals: { status: 'ok', entries: globals.entries } }, project, host_install: hostRes.host_install, verification: notVerified }, 1);
  return emit({ ok: true, ...base, checks: { globals: { status: 'ok', entries: globals.entries } }, project, host_install: hostRes.host_install, verification: { status: 'pending_new_session', needs_new_session: true } }, 0);
}

main();
