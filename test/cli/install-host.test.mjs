import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INSTALLER = path.join(REPO_ROOT, 'scripts', 'install-host.mjs');
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version;
const PLUGIN_DIR = path.join(REPO_ROOT, 'plugin');
const SKILL_SRC = path.join(PLUGIN_DIR, 'skills', 'lavatory-workflow');
const OFFICIAL_GIT_URL = 'https://github.com/Stormlittleliu/agent-lavatory.git';
const PLUGIN_ID = 'mcp-agent-lavatory@mcp-agent-lavatory';
const IS_WIN = process.platform === 'win32';
const HAS_DSH_DEPS = (() => {
  const req = createRequire(path.join(REPO_ROOT, 'package.json'));
  try { req.resolve('@modelcontextprotocol/sdk/server/mcp.js'); req.resolve('zod'); return true; } catch { return false; }
})();
const GIT_KEYS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE', 'GIT_REPLACE_REF_BASE', 'GIT_NO_REPLACE_OBJECTS', 'GIT_IMPLICIT_WORK_TREE', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT'];

function withTmp(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function cleanEnv(overrides = {}) {
  const env = { ...process.env };
  for (const k of ['LAVATORY_MODE', 'LAVATORY_WORKSPACE', 'LAVATORY_CONFIG_DIR', 'LAVATORY_MD_NUDGE', 'LAVATORY_INSTALL_TIMEOUT_MS', ...GIT_KEYS]) delete env[k];
  for (const k of Object.keys(env)) if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(k)) delete env[k];
  for (const [k, v] of Object.entries(overrides)) if (v === undefined) delete env[k]; else env[k] = String(v);
  return env;
}

function initGitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync('git', ['init', '--quiet'], { cwd: dir, env: cleanEnv(), encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return dir;
}

function writeShim(binDir, name, body) {
  fs.mkdirSync(binDir, { recursive: true });
  const jsFile = path.join(binDir, `${name}.__fake.mjs`);
  fs.writeFileSync(jsFile, body, 'utf8');
  if (IS_WIN) {
    const cmdFile = path.join(binDir, `${name}.cmd`);
    fs.writeFileSync(cmdFile, `@echo off\r\nnode "%~dp0\\${name}.__fake.mjs" %*\r\n`, 'utf8');
    return cmdFile;
  }
  const shFile = path.join(binDir, name);
  fs.writeFileSync(shFile, `#!/usr/bin/env sh\nexec "${process.execPath}" "${jsFile}" "$@"\n`, 'utf8');
  fs.chmodSync(shFile, 0o755);
  return shFile;
}

function writeFakeGlobals(binDir, { al = `agent-lavatory ${PKG_VERSION}`, lav = `agent-lavatory ${PKG_VERSION}` } = {}) {
  const mk = (v) => `if (process.argv[2] === '--version') { process.stdout.write(${JSON.stringify(v)} + '\\n'); process.exit(0); } process.exit(1);`;
  if (al !== null) writeShim(binDir, 'agent-lavatory', mk(al));
  if (lav !== null) writeShim(binDir, 'lavatory', mk(lav));
}

function writeFakeHost(binDir, hostBin, logFile, stateFile) {
  const body = `
    import fs from 'node:fs';
    const args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ bin: ${JSON.stringify(hostBin)}, args, cwd: process.cwd() }) + '\\n');
    const state = fs.existsSync(${JSON.stringify(stateFile)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8')) : {};
    const cfg = state[${JSON.stringify(hostBin)}] || {};
    const save = () => { state[${JSON.stringify(hostBin)}] = cfg; fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(state)); };
    if (cfg.sleepMs) await new Promise((r) => setTimeout(r, cfg.sleepMs));

    const cmd = args.join(' ');
    if (cmd === 'plugin marketplace list --json') {
      if (cfg.rawMarketplace !== undefined) { process.stdout.write(cfg.rawMarketplace); process.exit(0); }
      const def = ${JSON.stringify(hostBin)} === 'codex' ? { marketplaces: [] } : [];
      process.stdout.write(JSON.stringify(cfg.marketplaceList ?? def) + '\\n');
      process.exit(0);
    }
    if (cmd === 'plugin list --marketplace mcp-agent-lavatory --json') {
      if (cfg.rawPlugins !== undefined) { process.stdout.write(cfg.rawPlugins); process.exit(0); }
      process.stdout.write(JSON.stringify(cfg.pluginList ?? { installed: [] }) + '\\n');
      process.exit(0);
    }
    if (cmd === 'plugin list --json') {
      if (cfg.rawPlugins !== undefined) { process.stdout.write(cfg.rawPlugins); process.exit(0); }
      process.stdout.write(JSON.stringify(cfg.pluginList ?? []) + '\\n');
      process.exit(0);
    }
    if (args[0] === 'plugin' && args[1] === '--profile' && args[3] === 'list' && args[4] === '--json') {
      if (cfg.rawPlugins !== undefined) { process.stdout.write(cfg.rawPlugins); process.exit(0); }
      const def = [{ name: 'dsh-profile-' + args[2], path: ${JSON.stringify(path.dirname(stateFile))}, private: true }];
      process.stdout.write(JSON.stringify(cfg.pluginList ?? def) + '\\n');
      process.exit(0);
    }
    if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'add') {
      if (cfg.marketplaceAddExit) process.exit(cfg.marketplaceAddExit);
      if (${JSON.stringify(hostBin)} === 'codex') cfg.marketplaceList = { marketplaces: [{ name: 'mcp-agent-lavatory', root: args[3], marketplaceSource: { sourceType: 'local', source: args[3] } }] };
      else cfg.marketplaceList = [{ name: 'mcp-agent-lavatory', source: 'directory', path: args[3], installLocation: args[3] }];
      save();
      process.exit(0);
    }
    if (args[0] === 'plugin' && (args[1] === 'add' || args[1] === 'install')) {
      if (cfg.installExit) process.exit(cfg.installExit);
      if (!cfg.skipPersist) {
        if (${JSON.stringify(hostBin)} === 'codex') cfg.pluginList = { installed: [{ pluginId: ${JSON.stringify(PLUGIN_ID)}, version: ${JSON.stringify(PKG_VERSION)}, installed: true, enabled: true }] };
        else if (${JSON.stringify(hostBin)} === 'claude') cfg.pluginList = [{ id: ${JSON.stringify(PLUGIN_ID)}, scope: 'user', version: ${JSON.stringify(PKG_VERSION)}, enabled: true }];
        else if (${JSON.stringify(hostBin)} === 'agy') cfg.pluginList = [{ name: 'mcp-agent-lavatory', version: ${JSON.stringify(PKG_VERSION)}, enabled: true }];
        save();
      }
      process.exit(0);
    }
    if (args[0] === 'plugin' && args[1] === '--profile' && args[3] === 'add' && args[4] === '--offline') {
      if (cfg.installExit) process.exit(cfg.installExit);
      if (!cfg.skipPersist) {
        cfg.pluginList = [{ dependencies: { 'agent-lavatory': { from: 'agent-lavatory', version: 'link:' + args[5].replace(/\\\\/g, '/'), path: args[5] } } }];
        save();
      }
      process.exit(0);
    }
    process.exit(2);
  `;
  return writeShim(binDir, hostBin, body);
}

const readCalls = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : [];
const makeEnv = (tmp, binDir, extra = {}) => {
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home, { recursive: true });
  return { home, env: { PATH: `${binDir}${path.delimiter}${process.env.PATH || process.env.Path || ''}`, HOME: home, USERPROFILE: home, ...extra } };
};
function runInstaller(args, { env = {} } = {}) {
  const r = spawnSync(process.execPath, [INSTALLER, ...args], { cwd: REPO_ROOT, env: cleanEnv(env), encoding: 'utf8', timeout: 15_000, windowsHide: true });
  assert.equal(r.error, undefined, r.error?.message);
  const s = String(r.stdout || '').trim();
  assert.ok(s && !/[\r\n]/.test(s), `expected single-line JSON: stdout=${r.stdout} stderr=${r.stderr}`);
  return { status: r.status, json: JSON.parse(s) };
}

test('arg validation and read-only plan mode', () => {
  withTmp('lav-inst-plan-', (tmp) => {
    const repo = initGitRepo(path.join(tmp, '中文 空格 项目'));
    const sub = path.join(repo, 'sub'); fs.mkdirSync(sub);
    const plain = path.join(tmp, 'plain'); fs.mkdirSync(plain);
    for (const bad of [[], ['--workspace', repo], ['--host', 'codex'], ['--workspace', 'rel', '--host', 'codex'], ['--workspace', repo, '--host', 'dsh'], ['--workspace', repo, '--host', 'codex', '--profile', 'web']]) {
      assert.equal(runInstaller(bad).json.code, 'INVALID_ARGS');
    }
    assert.equal(runInstaller(['--workspace', plain, '--host', 'codex']).json.code, 'NOT_GIT_REPO');
    assert.equal(runInstaller(['--workspace', sub, '--host', 'codex']).json.code, 'NOT_GIT_ROOT');

    const binDir = path.join(tmp, 'bin');
    const log = path.join(tmp, 'calls.jsonl');
    writeFakeHost(binDir, 'codex', log, path.join(tmp, 'state.json'));
    const { home, env } = makeEnv(tmp, binDir);
    const r = runInstaller(['--workspace', repo, '--host', 'codex'], { env });
    assert.equal(r.status, 0);
    assert.equal(r.json.mode, 'plan');
    assert.equal(r.json.project.status, 'planned');
    assert.equal(r.json.host_install.status, 'planned');
    assert.equal(r.json.verification.needs_new_session, true);
    assert.equal(fs.existsSync(path.join(repo, '.lavatory')), false);
    assert.deepEqual(readCalls(log), []);
    assert.deepEqual(fs.readdirSync(home), []);
  });
});

test('globals mismatch and setup GIT_ENV_UNSAFE block before touching host', () => {
  withTmp('lav-inst-gate-', (tmp) => {
    const repo = initGitRepo(path.join(tmp, 'repo'));
    const binDir = path.join(tmp, 'bin');
    const log = path.join(tmp, 'calls.jsonl');
    writeFakeGlobals(binDir, { al: `agent-lavatory ${PKG_VERSION}`, lav: 'agent-lavatory 0.0.1' });
    writeFakeHost(binDir, 'codex', log, path.join(tmp, 'state.json'));
    const { env } = makeEnv(tmp, binDir);
    const r1 = runInstaller(['--workspace', repo, '--host', 'codex', '--apply'], { env });
    assert.notEqual(r1.status, 0);
    assert.equal(r1.json.code, 'GLOBAL_VERSION_MISMATCH');
    assert.deepEqual(readCalls(log), []);

    const okBin = path.join(tmp, 'ok-bin');
    writeFakeGlobals(okBin);
    writeFakeHost(okBin, 'codex', log, path.join(tmp, 'state2.json'));
    const r2 = runInstaller(['--workspace', repo, '--host', 'codex', '--apply'], { env: makeEnv(tmp, okBin, { GIT_DIR: repo }).env });
    assert.notEqual(r2.status, 0);
    assert.equal(r2.json.code, 'GIT_ENV_UNSAFE');
    assert.equal(r2.json.project.status, 'skipped_git_env_unsafe');
    assert.equal(fs.existsSync(path.join(repo, '.lavatory')), false);
    assert.deepEqual(readCalls(log), []);

    // Safe Git HTTP config env injected by Codex must be allowed.
    const rSafeGit = runInstaller(['--workspace', repo, '--host', 'codex'], {
      env: makeEnv(tmp, okBin, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraheader', GIT_CONFIG_VALUE_0: '' }).env,
    });
    assert.equal(rSafeGit.status, 0, JSON.stringify(rSafeGit.json));
    assert.equal(rSafeGit.json.ok, true);
    assert.equal(rSafeGit.json.mode, 'plan');

    // Unsafe Git config env must be rejected without leaking env values.
    const canary = 'GIT_ENV_CANARY_DO_NOT_LEAK_9f3a';
    const rUnsafeGit = runInstaller(['--workspace', repo, '--host', 'codex', '--apply'], {
      env: makeEnv(tmp, okBin, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.sshCommand', GIT_CONFIG_VALUE_0: canary }).env,
    });
    assert.notEqual(rUnsafeGit.status, 0);
    assert.equal(rUnsafeGit.json.code, 'GIT_ENV_UNSAFE');
    assert.equal(rUnsafeGit.json.project.status, 'skipped_git_env_unsafe');
    assert.equal(JSON.stringify(rUnsafeGit.json).includes(canary), false);
    assert.equal(fs.existsSync(path.join(repo, '.lavatory')), false);
    assert.deepEqual(readCalls(log), []);
  });
});

test('codex real JSON shapes, official git source, re-list verify, and error branches', () => {
  withTmp('lav-inst-codex-', (tmp) => {
    const repo = initGitRepo(path.join(tmp, 'repo'));
    const binDir = path.join(tmp, 'bin');
    const log = path.join(tmp, 'calls.jsonl');
    const state = path.join(tmp, 'state.json');
    writeFakeGlobals(binDir);
    writeFakeHost(binDir, 'codex', log, state);
    writeFakeHost(binDir, 'claude', log, state);
    const { env } = makeEnv(tmp, binDir);

    // Fresh install + re-list verification.
    const r1 = runInstaller(['--workspace', repo, '--host', 'codex', '--apply'], { env });
    assert.equal(r1.status, 0, JSON.stringify(r1.json));
    assert.equal(r1.json.host_install.status, 'installed');
    const calls1 = readCalls(log);
    assert.equal(calls1.some((c) => c.bin === 'claude'), false);
    assert.deepEqual(calls1.map((c) => c.args), [
      ['plugin', 'marketplace', 'list', '--json'],
      ['plugin', 'list', '--marketplace', 'mcp-agent-lavatory', '--json'],
      ['plugin', 'marketplace', 'add', REPO_ROOT],
      ['plugin', 'add', PLUGIN_ID],
      ['plugin', 'marketplace', 'list', '--json'],
      ['plugin', 'list', '--marketplace', 'mcp-agent-lavatory', '--json'],
    ]);

    // Official GitHub marketplace source + installed/enabled same version -> skip.
    fs.rmSync(log, { force: true });
    fs.writeFileSync(state, JSON.stringify({
      codex: {
        marketplaceList: { marketplaces: [{ name: 'mcp-agent-lavatory', root: path.join(tmp, 'cache'), marketplaceSource: { sourceType: 'git', source: OFFICIAL_GIT_URL } }] },
        pluginList: { installed: [{ pluginId: PLUGIN_ID, version: PKG_VERSION, installed: true, enabled: true }] },
      },
    }));
    const r2 = runInstaller(['--workspace', repo, '--host', 'codex', '--apply'], { env });
    assert.equal(r2.status, 0, JSON.stringify(r2.json));
    assert.equal(r2.json.host_install.status, 'skipped_already_installed');

    // Unknown JSON shape must NOT be treated as "not installed".
    fs.writeFileSync(state, JSON.stringify({ codex: { marketplaceList: { unexpected: [] } } }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'codex', '--apply'], { env }).json.code, 'HOST_PLUGIN_UNKNOWN_STATE');

    // Conflict marketplace, stale plugin with missing marketplace, disabled, wrong version, and failed post-install re-list.
    fs.writeFileSync(state, JSON.stringify({ codex: { marketplaceList: { marketplaces: [{ name: 'mcp-agent-lavatory', root: tmp, marketplaceSource: { sourceType: 'git', source: 'https://evil.example/repo.git' } }] } } }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'codex', '--apply'], { env }).json.code, 'MARKETPLACE_CONFLICT');

    const freshRepo = initGitRepo(path.join(tmp, 'codex-orphan'));
    fs.writeFileSync(state, JSON.stringify({ codex: { marketplaceList: { marketplaces: [] }, pluginList: { installed: [{ pluginId: PLUGIN_ID, version: PKG_VERSION, installed: true, enabled: true }] } } }));
    const rOrphan = runInstaller(['--workspace', freshRepo, '--host', 'codex', '--apply'], { env });
    assert.equal(rOrphan.json.code, 'MARKETPLACE_CONFLICT');
    assert.equal(rOrphan.json.project.status, 'skipped_host_preflight_failed');
    assert.equal(fs.existsSync(path.join(freshRepo, '.lavatory')), false);

    fs.writeFileSync(state, JSON.stringify({ codex: { marketplaceList: { marketplaces: [{ name: 'mcp-agent-lavatory', root: REPO_ROOT, marketplaceSource: { sourceType: 'local', source: REPO_ROOT } }] }, pluginList: { installed: [{ pluginId: PLUGIN_ID, version: PKG_VERSION, installed: true, enabled: false }] } } }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'codex', '--apply'], { env }).json.code, 'HOST_PLUGIN_DISABLED');

    fs.writeFileSync(state, JSON.stringify({ codex: { marketplaceList: { marketplaces: [{ name: 'mcp-agent-lavatory', root: REPO_ROOT, marketplaceSource: { sourceType: 'local', source: REPO_ROOT } }] }, pluginList: { installed: [{ pluginId: PLUGIN_ID, version: '0.3.0', installed: true, enabled: true }] } } }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'codex', '--apply'], { env }).json.code, 'HOST_VERSION_MISMATCH');

    fs.writeFileSync(state, JSON.stringify({ codex: { marketplaceList: { marketplaces: [] }, pluginList: { installed: [] }, skipPersist: true } }));
    const rVerify = runInstaller(['--workspace', repo, '--host', 'codex', '--apply'], { env });
    assert.equal(rVerify.json.code, 'HOST_VERIFY_FAILED');
    assert.equal(rVerify.json.project.status, 'already_ready');
  });
});

test('claude real JSON shapes, readFromFolder manifest check, and error branches', () => {
  withTmp('lav-inst-claude-', (tmp) => {
    const repo = initGitRepo(path.join(tmp, 'repo'));
    const binDir = path.join(tmp, 'bin');
    const log = path.join(tmp, 'calls.jsonl');
    const state = path.join(tmp, 'state.json');
    writeFakeGlobals(binDir);
    writeFakeHost(binDir, 'claude', log, state);
    const { env } = makeEnv(tmp, binDir);

    const r1 = runInstaller(['--workspace', repo, '--host', 'claude', '--apply'], { env });
    assert.equal(r1.status, 0, JSON.stringify(r1.json));
    assert.equal(r1.json.host_install.status, 'installed');
    assert.equal(r1.json.host_install.scope, 'user');

    // Stale cached version 0.3.1, but readFromFolder points to trusted local marketplace plugin dir with 0.4.2.
    fs.writeFileSync(state, JSON.stringify({
      claude: {
        marketplaceList: [{ name: 'mcp-agent-lavatory', source: 'directory', path: REPO_ROOT, installLocation: REPO_ROOT }],
        pluginList: [{ id: PLUGIN_ID, scope: 'user', version: '0.3.1', enabled: true, readFromFolder: PLUGIN_DIR }],
      },
    }));
    const r2 = runInstaller(['--workspace', repo, '--host', 'claude', '--apply'], { env });
    assert.equal(r2.status, 0, JSON.stringify(r2.json));
    assert.equal(r2.json.host_install.status, 'skipped_already_installed');

    // Non-trusted readFromFolder must NOT override stale 0.3.1 version.
    const untrusted = path.join(tmp, 'untrusted-plugin');
    fs.mkdirSync(path.join(untrusted, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(untrusted, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'mcp-agent-lavatory', version: PKG_VERSION }));
    fs.writeFileSync(state, JSON.stringify({
      claude: {
        marketplaceList: [{ name: 'mcp-agent-lavatory', source: 'directory', path: REPO_ROOT, installLocation: REPO_ROOT }],
        pluginList: [{ id: PLUGIN_ID, scope: 'user', version: '0.3.1', enabled: true, readFromFolder: untrusted }],
      },
    }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'claude', '--apply'], { env }).json.code, 'HOST_VERSION_MISMATCH');

    // Non-array marketplace list -> unknown state.
    fs.writeFileSync(state, JSON.stringify({ claude: { marketplaceList: { marketplaces: [] } } }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'claude', '--apply'], { env }).json.code, 'HOST_PLUGIN_UNKNOWN_STATE');

    // Stale plugin with missing marketplace must be blocked before creating .lavatory/.
    const claudeOrphan = initGitRepo(path.join(tmp, 'claude-orphan'));
    fs.writeFileSync(state, JSON.stringify({
      claude: {
        marketplaceList: [],
        pluginList: [{ id: PLUGIN_ID, scope: 'user', version: PKG_VERSION, enabled: true }],
      },
    }));
    const rOrphan = runInstaller(['--workspace', claudeOrphan, '--host', 'claude', '--apply'], { env });
    assert.equal(rOrphan.json.code, 'MARKETPLACE_CONFLICT');
    assert.equal(rOrphan.json.project.status, 'skipped_host_preflight_failed');
    assert.equal(fs.existsSync(path.join(claudeOrphan, '.lavatory')), false);

    // Wrong scope -> conflict.
    fs.writeFileSync(state, JSON.stringify({
      claude: {
        marketplaceList: [{ name: 'mcp-agent-lavatory', source: 'directory', path: REPO_ROOT, installLocation: REPO_ROOT }],
        pluginList: [{ id: PLUGIN_ID, scope: 'project', version: PKG_VERSION, enabled: true }],
      },
    }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'claude', '--apply'], { env }).json.code, 'HOST_PLUGIN_CONFLICT');
  });
});

test('antigravity installs, re-lists, skips same version, blocks old version and missing enabled', () => {
  withTmp('lav-inst-agy-', (tmp) => {
    const repo = initGitRepo(path.join(tmp, 'repo'));
    const binDir = path.join(tmp, 'bin');
    const state = path.join(tmp, 'state.json');
    writeFakeGlobals(binDir);
    writeFakeHost(binDir, 'agy', path.join(tmp, 'calls.jsonl'), state);
    const { env } = makeEnv(tmp, binDir);

    assert.equal(runInstaller(['--workspace', repo, '--host', 'antigravity', '--apply'], { env }).json.host_install.status, 'installed');
    assert.equal(runInstaller(['--workspace', repo, '--host', 'antigravity', '--apply'], { env }).json.host_install.status, 'skipped_already_installed');

    fs.writeFileSync(state, JSON.stringify({ agy: { pluginList: [{ name: 'mcp-agent-lavatory', version: '0.3.0', enabled: true }] } }));
    const r = runInstaller(['--workspace', repo, '--host', 'antigravity', '--apply'], { env });
    assert.equal(r.json.code, 'HOST_VERSION_MISMATCH');
    assert.equal(r.json.host_install.status, 'blocked');

    fs.writeFileSync(state, JSON.stringify({ agy: { pluginList: [{ name: 'mcp-agent-lavatory', version: PKG_VERSION }] } }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'antigravity', '--apply'], { env }).json.code, 'HOST_PLUGIN_UNKNOWN_STATE');
  });
});

test('dsh real link JSON shape, empty profile, malformed/unrelated refusals, and missing deps guard', () => {
  withTmp('lav-inst-dsh-', (tmp) => {
    const repo = initGitRepo(path.join(tmp, 'repo'));
    const binDir = path.join(tmp, 'bin');
    const log = path.join(tmp, 'calls.jsonl');
    const state = path.join(tmp, 'state.json');
    writeFakeGlobals(binDir);
    writeFakeHost(binDir, 'dsh', log, state);
    const { env } = makeEnv(tmp, binDir);

    // Real DSH link shape pointing to same-version source -> skipped_already_installed (even without node_modules).
    const fwd = REPO_ROOT.replace(/\\/g, '/');
    fs.writeFileSync(state, JSON.stringify({
      dsh: { pluginList: [{ dependencies: { 'agent-lavatory': { from: 'agent-lavatory', version: `link:${fwd}`, path: REPO_ROOT } } }] },
    }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'dsh', '--profile', 'desktop', '--apply'], { env }).json.host_install.status, 'skipped_already_installed');

    // Real empty profile shape: proceeds to add when deps exist, or blocks with DSH_DEPENDENCIES_MISSING when absent.
    fs.rmSync(log, { force: true });
    fs.writeFileSync(state, JSON.stringify({
      dsh: { pluginList: [{ name: 'dsh-profile-headless', path: path.join(tmp, 'dsh-profile-headless'), private: true }] },
    }));
    const rEmpty = runInstaller(['--workspace', repo, '--host', 'dsh', '--profile', 'headless', '--apply'], { env });
    if (HAS_DSH_DEPS) {
      assert.equal(rEmpty.status, 0, JSON.stringify(rEmpty.json));
      assert.equal(rEmpty.json.host_install.status, 'installed');
    } else {
      assert.notEqual(rEmpty.status, 0);
      assert.equal(rEmpty.json.code, 'DSH_DEPENDENCIES_MISSING');
      assert.match(rEmpty.json.detail, /npm ci --ignore-scripts/);
      assert.equal(readCalls(log).some((c) => c.args.includes('add')), false);
    }

    // Linked old version -> blocked, no overwrite.
    const oldPkg = path.join(tmp, 'old-lav');
    fs.mkdirSync(oldPkg, { recursive: true });
    fs.writeFileSync(path.join(oldPkg, 'package.json'), JSON.stringify({ name: 'agent-lavatory', version: '0.3.0' }));
    fs.writeFileSync(state, JSON.stringify({
      dsh: { pluginList: [{ dependencies: { 'agent-lavatory': { from: 'agent-lavatory', version: `link:${oldPkg.replace(/\\/g, '/')}`, path: oldPkg } } }] },
    }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'dsh', '--profile', 'desktop', '--apply'], { env }).json.code, 'HOST_VERSION_MISMATCH');

    // Relative link: resolved against item.path (same-version ok, wrong-version blocked, missing item.path unknown).
    const relRoot = path.join(tmp, 'dsh-rel-profile');
    const relSame = path.join(tmp, 'rel-same-pkg');
    const relOld = path.join(tmp, 'rel-old-pkg');
    fs.mkdirSync(relRoot, { recursive: true });
    fs.mkdirSync(relSame, { recursive: true });
    fs.mkdirSync(relOld, { recursive: true });
    fs.writeFileSync(path.join(relSame, 'package.json'), JSON.stringify({ name: 'agent-lavatory', version: PKG_VERSION }));
    fs.writeFileSync(path.join(relOld, 'package.json'), JSON.stringify({ name: 'agent-lavatory', version: '0.3.0' }));
    fs.writeFileSync(state, JSON.stringify({
      dsh: { pluginList: [{ path: relRoot, dependencies: { 'agent-lavatory': { from: 'agent-lavatory', version: 'link:../rel-same-pkg' } } }] },
    }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'dsh', '--profile', 'desktop', '--apply'], { env }).json.host_install.status, 'skipped_already_installed');

    fs.writeFileSync(state, JSON.stringify({
      dsh: { pluginList: [{ path: relRoot, dependencies: { 'agent-lavatory': { from: 'agent-lavatory', version: 'link:../rel-old-pkg' } } }] },
    }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'dsh', '--profile', 'desktop', '--apply'], { env }).json.code, 'HOST_VERSION_MISMATCH');

    fs.writeFileSync(state, JSON.stringify({
      dsh: { pluginList: [{ dependencies: { 'agent-lavatory': { from: 'agent-lavatory', version: 'link:../rel-same-pkg' } } }] },
    }));
    assert.equal(runInstaller(['--workspace', repo, '--host', 'dsh', '--profile', 'desktop', '--apply'], { env }).json.code, 'HOST_PLUGIN_UNKNOWN_STATE');

    // Legacy mcp-agent-lavatory package in profile -> HOST_PLUGIN_CONFLICT.
    const dshConflictRepo = initGitRepo(path.join(tmp, 'dsh-conflict'));
    fs.writeFileSync(state, JSON.stringify({
      dsh: { pluginList: [{ dependencies: { 'mcp-agent-lavatory': { version: '0.4.2' } } }] },
    }));
    const rLegacy = runInstaller(['--workspace', dshConflictRepo, '--host', 'dsh', '--profile', 'desktop', '--apply'], { env });
    assert.equal(rLegacy.json.code, 'HOST_PLUGIN_CONFLICT');
    assert.equal(rLegacy.json.project.status, 'skipped_host_preflight_failed');
    assert.equal(fs.existsSync(path.join(dshConflictRepo, '.lavatory')), false);

    // Non-object dependency value, empty array, non-standard empty profile, unrelated entry, and non-array JSON must never call add.
    for (const bad of [
      { dependencies: {} },
      [],
      [{ foo: 'bar' }],
      [{ name: 'dsh-profile-web', path: path.join(tmp, 'dsh-profile-web'), private: true }],
      [{ name: 'dsh-profile-desktop', path: 'relative/path', private: true }],
      [{ name: 'dsh-profile-desktop', path: path.join(tmp, 'dsh-profile-desktop'), private: false }],
      [{ dependencies: { 'agent-lavatory': 'bad' } }],
      [{ dependencies: { 'agent-lavatory': null } }],
      [{ dependencies: { 'agent-lavatory': [] } }],
    ]) {
      fs.rmSync(log, { force: true });
      fs.writeFileSync(state, JSON.stringify({ dsh: { pluginList: bad } }));
      const rBad = runInstaller(['--workspace', repo, '--host', 'dsh', '--profile', 'desktop', '--apply'], { env });
      assert.equal(rBad.json.code, 'HOST_PLUGIN_UNKNOWN_STATE', JSON.stringify(bad));
      assert.equal(readCalls(log).some((c) => c.args.includes('add')), false);
    }

    // Isolated source copy without node_modules always blocks with DSH_DEPENDENCIES_MISSING before add.
    const bareRoot = path.join(tmp, 'bare-src');
    fs.mkdirSync(path.join(bareRoot, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(bareRoot, 'src', 'cli'), { recursive: true });
    fs.writeFileSync(path.join(bareRoot, 'package.json'), JSON.stringify({ name: 'agent-lavatory', version: PKG_VERSION, type: 'module' }));
    fs.copyFileSync(INSTALLER, path.join(bareRoot, 'scripts', 'install-host.mjs'));
    fs.writeFileSync(path.join(bareRoot, 'src', 'cli', 'setup.mjs'), 'export function hasGitEnvOverride() { return false; }\n');
    fs.writeFileSync(path.join(bareRoot, 'src', 'cli', 'cli.mjs'), "console.log(JSON.stringify({ ok: true, status: 'already_ready', git_privacy: 'ignored', handoff: 'present', map: true }));\n");
    fs.rmSync(log, { force: true });
    fs.writeFileSync(state, JSON.stringify({
      dsh: { pluginList: [{ name: 'dsh-profile-headless', path: path.join(tmp, 'dsh-profile-headless'), private: true }] },
    }));
    const rBare = spawnSync(process.execPath, [path.join(bareRoot, 'scripts', 'install-host.mjs'), '--workspace', repo, '--host', 'dsh', '--profile', 'headless', '--apply'], { cwd: bareRoot, env: cleanEnv(env), encoding: 'utf8', timeout: 15_000, windowsHide: true });
    assert.notEqual(rBare.status, 0);
    const bareJson = JSON.parse(String(rBare.stdout || '').trim());
    assert.equal(bareJson.code, 'DSH_DEPENDENCIES_MISSING');
    assert.match(bareJson.detail, /npm ci --ignore-scripts/);
    assert.equal(readCalls(log).some((c) => c.args.includes('add')), false);
  });
});

test('workbuddy copies skill without overwrite, verifies, and reports skill only', () => {
  withTmp('lav-inst-wb-', (tmp) => {
    const repo = initGitRepo(path.join(tmp, 'repo'));
    const binDir = path.join(tmp, 'bin');
    writeFakeGlobals(binDir);
    const { home, env } = makeEnv(tmp, binDir);

    const r1 = runInstaller(['--workspace', repo, '--host', 'workbuddy', '--apply'], { env });
    assert.equal(r1.status, 0, JSON.stringify(r1.json));
    assert.equal(r1.json.host_install.kind, 'skill');
    assert.equal(r1.json.host_install.mcp, 'not_configured_by_installer');
    assert.equal(r1.json.host_install.hooks, 'not_configured_by_installer');
    const dst = path.join(home, '.workbuddy', 'skills', 'lavatory-workflow', 'SKILL.md');
    assert.equal(fs.readFileSync(dst, 'utf8'), fs.readFileSync(path.join(SKILL_SRC, 'SKILL.md'), 'utf8'));

    assert.equal(runInstaller(['--workspace', repo, '--host', 'workbuddy', '--apply'], { env }).json.host_install.status, 'skipped_already_installed');
    fs.writeFileSync(dst, 'CUSTOM\n', 'utf8');
    const wbFresh = initGitRepo(path.join(tmp, 'wb-fresh'));
    const rConflict = runInstaller(['--workspace', wbFresh, '--host', 'workbuddy', '--apply'], { env });
    assert.equal(rConflict.json.code, 'WORKBUDDY_SKILL_EXISTS');
    assert.equal(rConflict.json.project.status, 'skipped_host_preflight_failed');
    assert.equal(fs.existsSync(path.join(wbFresh, '.lavatory')), false);
    assert.equal(fs.readFileSync(dst, 'utf8'), 'CUSTOM\n');
  });
});

test('timeout returns non-zero JSON and workspace scripts never execute', () => {
  withTmp('lav-inst-sec-', (tmp) => {
    const repo = initGitRepo(path.join(tmp, 'repo'));
    const marker = path.join(tmp, 'PWNED');
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'evil', scripts: { preinstall: `node -e "require('fs').writeFileSync(${JSON.stringify(marker)},'x')"` } }));
    const binDir = path.join(tmp, 'bin');
    const log = path.join(tmp, 'calls.jsonl');
    const state = path.join(tmp, 'state.json');
    writeFakeGlobals(binDir);
    writeFakeHost(binDir, 'codex', log, state);
    fs.writeFileSync(state, JSON.stringify({ codex: { sleepMs: 3000 } }));
    const r = runInstaller(['--workspace', repo, '--host', 'codex', '--apply'], { env: makeEnv(tmp, binDir, { LAVATORY_INSTALL_TIMEOUT_MS: '500' }).env });
    assert.notEqual(r.status, 0);
    assert.equal(r.json.code, 'TIMEOUT');
    assert.equal(r.json.timed_out, true);
    assert.equal(r.json.host_install.status, 'timeout');
    assert.equal(r.json.project.status, 'skipped_host_preflight_failed');
    assert.equal(fs.existsSync(path.join(repo, '.lavatory')), false);
    const calls = readCalls(log);
    assert.ok(calls.length > 0, 'expected slow host CLI command to be recorded');
    assert.equal(fs.existsSync(marker), false);
    for (const c of calls) assert.equal(c.cwd, REPO_ROOT);
  });
});
