#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspectInstalledWorkspace, isValidWorkspacePath } from '../src/cli/setup.mjs';
import { PACKAGE_NAME, PACKAGE_VERSION } from '../src/core/version.mjs';

const MARKETPLACE_NAME = 'mcp-agent-lavatory';
const PLUGIN_ID = 'mcp-agent-lavatory@mcp-agent-lavatory';
const OFFICIAL_GIT_URL = 'https://github.com/Stormlittleliu/agent-lavatory.git';
const EXPECTED_VERSION_LINE = `${PACKAGE_NAME} ${PACKAGE_VERSION}`;
const COMMAND_TIMEOUT_MS = 10000;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FIXED_COMMANDS = Object.freeze({
  marketplaceList: {
    win32: 'codex plugin marketplace list --json',
    bin: 'codex',
    args: ['plugin', 'marketplace', 'list', '--json'],
  },
  pluginList: {
    win32: 'codex plugin list --marketplace mcp-agent-lavatory --json',
    bin: 'codex',
    args: ['plugin', 'list', '--marketplace', 'mcp-agent-lavatory', '--json'],
  },
  cliVersion: { win32: 'lavatory --version', bin: 'lavatory', args: ['--version'] },
  launcherVersion: { win32: 'agent-lavatory --version', bin: 'agent-lavatory', args: ['--version'] },
});

function normalizePath(p) {
  let resolved = path.resolve(p);
  try {
    resolved = (typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync)(resolved);
  } catch {
    // Keep lexical resolution when the target path does not exist.
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isTrustedMarketplace(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.marketplaces)) return false;
  const matches = payload.marketplaces.filter(
    (entry) => Boolean(entry && typeof entry === 'object') && entry.name === MARKETPLACE_NAME,
  );
  if (matches.length !== 1) return false;
  const mp = matches[0];
  const src = mp.marketplaceSource;
  if (src && typeof src === 'object' && src.sourceType === 'git') {
    return src.source === OFFICIAL_GIT_URL;
  }
  return typeof mp.root === 'string' && path.isAbsolute(mp.root) && normalizePath(mp.root) === normalizePath(REPO_ROOT);
}

function runFixedCommand(spec) {
  const opts = {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: COMMAND_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  };
  const res =
    process.platform === 'win32'
      ? spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/s', '/c', spec.win32], opts)
      : spawnSync(spec.bin, spec.args, opts);
  return res.error || res.status !== 0 || typeof res.stdout !== 'string' ? null : res.stdout;
}

function parseJsonOrNull(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  if (!Array.isArray(argv) || argv.length !== 2 || argv[0] !== '--workspace') return null;
  return isValidWorkspacePath(argv[1]) ? argv[1] : null;
}

export function evaluate({ plugins, cliVersion, launcherVersion, project } = {}) {
  const pluginOk =
    Boolean(plugins && typeof plugins === 'object' && Array.isArray(plugins.installed)) &&
    plugins.installed.some(
      (entry) =>
        Boolean(entry && typeof entry === 'object') &&
        entry.pluginId === PLUGIN_ID &&
        entry.version === PACKAGE_VERSION &&
        entry.installed === true &&
        entry.enabled === true,
    );
  const cliOk =
    typeof cliVersion === 'string' &&
    typeof launcherVersion === 'string' &&
    cliVersion.trim() === EXPECTED_VERSION_LINE &&
    launcherVersion.trim() === EXPECTED_VERSION_LINE;
  const projectOk = project === true;
  const ok = pluginOk && cliOk && projectOk;
  return {
    ok,
    status: ok ? 'preflight_passed' : 'incomplete',
    checks: { plugin: pluginOk, cli: cliOk, project: projectOk },
    mcp: 'requires_fresh_session',
  };
}

async function main() {
  const workspaceArg = parseArgs(process.argv.slice(2));
  const check = workspaceArg ? await inspectInstalledWorkspace(workspaceArg) : null;
  let result;
  if (workspaceArg) {
    const marketplaces = parseJsonOrNull(runFixedCommand(FIXED_COMMANDS.marketplaceList));
    const plugins = isTrustedMarketplace(marketplaces)
      ? parseJsonOrNull(runFixedCommand(FIXED_COMMANDS.pluginList))
      : null;
    result = evaluate({
      plugins,
      cliVersion: runFixedCommand(FIXED_COMMANDS.cliVersion),
      launcherVersion: runFixedCommand(FIXED_COMMANDS.launcherVersion),
      project: Boolean(check?.ok),
    });
  } else {
    result = evaluate({ plugins: null, cliVersion: null, launcherVersion: null, project: false });
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
