#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ENV_DIR_ROOT = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const REPO_ROOT = path.resolve(ENV_DIR_ROOT, '..', '..');
export const RUNTIME_PIN_PATH = path.join(ENV_DIR_ROOT, 'runtime-pin.json');
export const OFFLINE_PATCH_PATH = path.join(ENV_DIR_ROOT, 'offline-bench.patch.yml');

const OFFLINE_DISABLED_IDS = [
  'web',
  'web-search-deepseek',
  'web-deepseek-api',
  'web-fetch-http',
  'tool-web',
  'session-title-llm',
  'session-telemetry-otel',
  'llm-deepseek-account',
  'upstream-skills',
];

const OS_ENV_ALLOWLIST = [
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'SYSTEMROOT',
  'SystemDrive',
  'ComSpec',
  'COMSPEC',
  'WINDIR',
  'OS',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'CommonProgramFiles',
  'CommonProgramFiles(x86)',
  'LOCALAPPDATA',
  'APPDATA',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'LANG',
  'LC_ALL',
  'TERM',
];

export function loadRuntimePin() {
  return JSON.parse(fs.readFileSync(RUNTIME_PIN_PATH, 'utf8'));
}

export function defaultEnvDir(pin = loadRuntimePin()) {
  return path.join(os.tmpdir(), 'lav-bench', 'env', `dsh-${pin.version}`);
}

export function normalizePathEntries(value, { platform = process.platform, delimiter = path.delimiter } = {}) {
  const rawEntries = Array.isArray(value) ? value : [value];
  const entries = [];
  const seen = new Set();
  for (const raw of rawEntries) {
    if (raw === undefined || raw === null) continue;
    for (const part of String(raw).split(delimiter)) {
      const entry = part.trim();
      if (!entry) continue;
      const key = platform === 'win32' ? entry.toLowerCase() : entry;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(entry);
    }
  }
  return entries;
}

export function normalizePathValue(value, options = {}) {
  const delimiter = options.delimiter || path.delimiter;
  return normalizePathEntries(value, options).join(delimiter);
}

export function buildScrubbedEnv({
  dshHome,
  tmpDir,
  apiKey,
  proxy,
  extraEnv = {},
  pathPrepend = [],
} = {}) {
  const out = {};
  for (const key of OS_ENV_ALLOWLIST) {
    if (process.env[key] !== undefined) out[key] = process.env[key];
  }
  // Explicitly strip any host/agent/plugin env leakage even if case-variant
  for (const k of Object.keys(out)) {
    if (/^(?:DSH_|LAVATORY_|CLAUDE_|CODEX_|ANTHROPIC_|OPENAI_|DEEPSEEK_)/i.test(k)) {
      delete out[k];
    }
  }
  // Windows exposes PATH/Path case variants; keep one normalized PATH entry.
  // Also note extraEnv is applied before path normalization below, so passing
  // PATH/Path in extraEnv replaces (rather than silently duplicates) the host
  // PATH. Callers that want to keep host tools should use pathPrepend instead.
  const hostPathValues = [];
  for (const k of Object.keys(out)) {
    if (k.toLowerCase() === 'path') {
      hostPathValues.push(out[k]);
      delete out[k];
    }
  }
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v !== undefined && v !== null) out[k] = String(v);
  }
  for (const k of Object.keys(out)) {
    if (/^(?:DEEPSEEK_|OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_)/i.test(k)) delete out[k];
  }
  const extraPathValues = [];
  for (const k of Object.keys(out)) {
    if (k.toLowerCase() === 'path') {
      extraPathValues.push(out[k]);
      delete out[k];
    }
  }
  if (dshHome) out.DSH_HOME = path.resolve(dshHome);
  if (tmpDir) {
    const absTmp = path.resolve(tmpDir);
    out.TMP = absTmp;
    out.TEMP = absTmp;
    out.TMPDIR = absTmp;
  }
  out.NO_COLOR = '1';
  out.DSH_TELEMETRY_MODE = 'OFF';
  // Never inherit a real API key by default. Model-spawning callers must pass
  // it explicitly; local setup / preflight / hidden tests omit it entirely.
  if (apiKey !== undefined && apiKey !== null && String(apiKey) !== '') {
    out.DEEPSEEK_API_KEY = String(apiKey);
  }
  if (proxy) {
    out.HTTP_PROXY = proxy;
    out.HTTPS_PROXY = proxy;
    out.NO_PROXY = 'localhost,127.0.0.1,::1,api.deepseek.com,.deepseek.com';
  }
  const pathEntries = normalizePathEntries([
    ...(pathPrepend || []),
    ...(extraPathValues.length > 0 ? extraPathValues : hostPathValues),
  ]);
  if (pathEntries.length > 0) out.PATH = pathEntries.join(path.delimiter);
  return out;
}

function getDshBinPath(runtimeDir) {
  return process.platform === 'win32'
    ? path.join(runtimeDir, 'node_modules', '.bin', 'dsh.cmd')
    : path.join(runtimeDir, 'node_modules', '.bin', 'dsh');
}

function execBin(bin, args, { cwd, env, timeout = 300000, maxBuffer = 32 * 1024 * 1024 } = {}) {
  return execFileSync(bin, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    maxBuffer,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runDshVersion(dshBin, env) {
  return execBin(dshBin, ['--version'], { env, timeout: 30000 }).trim();
}

export function bootstrapOfficialDsh({ envDir, proxy, force = false } = {}) {
  const pin = loadRuntimePin();
  const root = envDir ? path.resolve(envDir) : defaultEnvDir(pin);
  const runtimeDir = path.join(root, 'runtime');
  const dshBin = getDshBinPath(runtimeDir);
  const runtimeBinDir = path.join(runtimeDir, 'node_modules', '.bin');
  const manifestPath = path.join(root, 'env-manifest.json');

  if (!force && fs.existsSync(dshBin) && fs.existsSync(manifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (m.version === pin.version && m.npmPackage === pin.npmPackage) {
        return { ...m, envDir: root, runtimeDir, runtimeBinDir, dshBin, reused: true };
      }
    } catch {
      // Re-bootstrap if manifest is malformed
    }
  }

  fs.mkdirSync(runtimeDir, { recursive: true });
  const npmArgs = ['install', '--no-audit', '--no-fund', '--prefix', runtimeDir, `${pin.npmPackage}@${pin.version}`, 'pnpm'];
  if (proxy) {
    npmArgs.push('--proxy', proxy, '--https-proxy', proxy);
  }
  const installEnv = buildScrubbedEnv({ tmpDir: path.join(root, 'tmp-install'), proxy });
  fs.mkdirSync(installEnv.TMP, { recursive: true });
  execBin(process.platform === 'win32' ? 'npm.cmd' : 'npm', npmArgs, {
    cwd: runtimeDir,
    env: installEnv,
    timeout: 600000,
  });

  if (!fs.existsSync(dshBin)) {
    throw new Error(`Official DSH binary not found after install: ${dshBin}`);
  }
  const detectedVersion = runDshVersion(dshBin, installEnv);
  if (!detectedVersion.includes(pin.version)) {
    throw new Error(`DSH version mismatch: expected ${pin.version}, got "${detectedVersion}"`);
  }

  const manifest = {
    schema: 'lav-bench/dsh-env/v1',
    npmPackage: pin.npmPackage,
    version: pin.version,
    detectedVersion,
    model: pin.model,
    provider: pin.provider,
    offlinePatchPath: OFFLINE_PATCH_PATH,
    envDir: root,
    runtimeDir,
    runtimeBinDir,
    dshBin,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return { ...manifest, reused: false };
}

export function parseDumpedConfigPlugins(yamlText) {
  const plugins = new Map();
  let cur = null;
  let inDisabledBlock = false;
  const flush = () => {
    if (cur && cur.id) plugins.set(cur.id, cur);
  };
  for (const rawLine of String(yamlText || '').split(/\r?\n/)) {
    const idMatch = rawLine.match(/^-\s+id:\s*['"]?([^'"\s]+)['"]?\s*$/);
    if (idMatch) {
      flush();
      cur = { id: idMatch[1], name: null, disabled: false, disabledExpr: null };
      inDisabledBlock = false;
      continue;
    }
    if (!cur) continue;
    if (inDisabledBlock) {
      if (/^\s{4,}\S/.test(rawLine)) {
        cur.disabledExpr += ` ${rawLine.trim()}`;
        continue;
      }
      inDisabledBlock = false;
    }
    const nameMatch = rawLine.match(/^\s{2}name:\s*['"]?([^'"]+?)['"]?\s*$/);
    if (nameMatch) {
      cur.name = nameMatch[1].trim();
      continue;
    }
    const disMatch = rawLine.match(/^\s{2}disabled:\s*(.+?)\s*$/);
    if (disMatch) {
      const val = disMatch[1].trim();
      cur.disabledExpr = val;
      cur.disabled = val === 'true';
      inDisabledBlock = true;
    }
  }
  flush();
  return plugins;
}

export function prepareProfileTemplate({ env, profileName, plugins = [], proxy, force = false } = {}) {
  const templateDshHome = path.join(env.envDir, 'profile-templates', profileName);
  const profileDir = path.join(templateDshHome, 'profiles', profileName);
  const tmpDir = path.join(env.envDir, 'tmp-profile', profileName);

  if (force && fs.existsSync(templateDshHome)) {
    fs.rmSync(templateDshHome, { recursive: true, force: true });
  }
  fs.mkdirSync(templateDshHome, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  const runtimeBinDir = env.runtimeBinDir || path.join(env.runtimeDir, 'node_modules', '.bin');
  const scrubbed = buildScrubbedEnv({
    dshHome: templateDshHome,
    tmpDir,
    proxy,
    pathPrepend: [runtimeBinDir],
  });

  // Initialize profile cleanly from official shipped headless template
  execBin(
    env.dshBin,
    ['--profile', profileName, '--from-default-profile', 'headless', '--patch', OFFLINE_PATCH_PATH, '--dump-config'],
    { cwd: tmpDir, env: scrubbed, timeout: 120000 },
  );

  // Install requested plugins verbatim using official `dsh plugin add`
  const installedPlugins = [];
  for (const plugin of plugins) {
    if (!plugin) continue;
    if (plugin.kind === 'local-pack') {
      const repoDir = path.resolve(plugin.repoDir || REPO_ROOT);
      const packDir = path.join(tmpDir, 'packs');
      fs.mkdirSync(packDir, { recursive: true });
      const packOut = execBin(
        process.platform === 'win32' ? 'npm.cmd' : 'npm',
        ['pack', '--pack-destination', packDir],
        { cwd: repoDir, env: scrubbed, timeout: 120000 },
      ).trim();
      const tgzName = packOut.split(/\r?\n/).filter(Boolean).pop();
      const tgzPath = path.join(packDir, tgzName);
      execBin(
        env.dshBin,
        ['plugin', '--profile', profileName, 'add', tgzPath],
        { cwd: profileDir, env: scrubbed, timeout: 300000 },
      );
      installedPlugins.push({ kind: 'local-pack', tgz: tgzName, repoDir });
    } else if (plugin.kind === 'npm') {
      if (!plugin.spec) throw new Error(`Plugin spec missing for npm plugin in profile ${profileName}`);
      execBin(
        env.dshBin,
        ['plugin', '--profile', profileName, 'add', plugin.spec],
        { cwd: profileDir, env: scrubbed, timeout: 300000 },
      );
      installedPlugins.push({ kind: 'npm', spec: plugin.spec });
    } else {
      throw new Error(`Unsupported plugin kind "${plugin.kind}" in profile ${profileName}`);
    }
  }

  return { profileName, templateDshHome, profileDir, installedPlugins };
}

export function preflightProfile({
  env,
  profileName,
  dshHome,
  expectedPluginIds = [],
  forbiddenPluginIds = [],
  conditionalDisabledWhenAbsentIds = [],
  extraPatches = [],
} = {}) {
  const dumpInDir = (cwdDir) => {
    fs.mkdirSync(cwdDir, { recursive: true });
    const scrubbed = buildScrubbedEnv({ dshHome, tmpDir: cwdDir });
    const args = ['--profile', profileName, '--patch', OFFLINE_PATCH_PATH];
    for (const p of extraPatches) {
      args.push('--patch', path.resolve(p));
    }
    args.push('--dump-config');
    const yamlText = execBin(env.dshBin, args, { cwd: cwdDir, env: scrubbed, timeout: 120000 });
    return parseDumpedConfigPlugins(yamlText);
  };

  // Check A: clean empty cwd (no .lavatory/ or .restaurant/)
  const emptyCwd = path.join(env.envDir, 'tmp-preflight', `${profileName}-empty`);
  if (fs.existsSync(emptyCwd)) fs.rmSync(emptyCwd, { recursive: true, force: true });
  const plugins = dumpInDir(emptyCwd);
  const violations = [];

  for (const id of OFFLINE_DISABLED_IDS) {
    const entry = plugins.get(id);
    if (entry && !entry.disabled) {
      violations.push(`OFFLINE_PLUGIN_STILL_ENABLED:${id}(disabled=${entry.disabledExpr})`);
    }
  }
  for (const id of forbiddenPluginIds) {
    if (plugins.has(id)) {
      violations.push(`FORBIDDEN_PLUGIN_PRESENT:${id}`);
    }
  }
  const conditionalSet = new Set(conditionalDisabledWhenAbsentIds);
  for (const id of expectedPluginIds) {
    const entry = plugins.get(id);
    if (!entry) {
      violations.push(`EXPECTED_PLUGIN_MISSING:${id}`);
    } else if (!conditionalSet.has(id) && entry.disabled) {
      violations.push(`EXPECTED_PLUGIN_DISABLED:${id}`);
    }
  }

  const conditionalChecks = {};
  if (conditionalDisabledWhenAbsentIds.length > 0) {
    // Check A: must evaluate disabled in empty cwd (zero MCP schema overhead on bare repos!)
    // NOTE: --dump-config may print raw `!!js "..."` expression; evaluate boolean cleanly if needed.
    const evalDisabledInCwd = (entry, cwdDir) => {
      if (!entry) return null;
      if (entry.disabledExpr === 'true') return true;
      if (entry.disabledExpr === 'false') return false;
      if (entry.disabledExpr && entry.disabledExpr.startsWith('!!js')) {
        const expr = entry.disabledExpr.replace(/^!!js\s*/, '').replace(/^["']|["']$/g, '');
        const prevCwd = process.cwd();
        try {
          process.chdir(cwdDir);
          return Boolean(new Function(`return (${expr})`)());
        } catch {
          return null;
        } finally {
          process.chdir(prevCwd);
        }
      }
      return entry.disabled;
    };

    // 3-state verification:
    //   State A: empty cwd (no .lavatory/) -> disabled === true
    //   State B: .lavatory/ inline mode (no .lavatory/views/) -> disabled === true (0 MCP schema tax!)
    //   State C: .lavatory/views/ overflow mode -> disabled === false (MCP mounted cleanly!)
    const inlineCwd = path.join(env.envDir, 'tmp-preflight', `${profileName}-inline-lav`);
    if (fs.existsSync(inlineCwd)) fs.rmSync(inlineCwd, { recursive: true, force: true });
    fs.mkdirSync(path.join(inlineCwd, '.lavatory'), { recursive: true });
    const pluginsInline = dumpInDir(inlineCwd);

    const overflowCwd = path.join(env.envDir, 'tmp-preflight', `${profileName}-with-views`);
    if (fs.existsSync(overflowCwd)) fs.rmSync(overflowCwd, { recursive: true, force: true });
    fs.mkdirSync(path.join(overflowCwd, '.lavatory', 'views'), { recursive: true });
    const pluginsOverflow = dumpInDir(overflowCwd);

    for (const id of conditionalDisabledWhenAbsentIds) {
      const disEmpty = evalDisabledInCwd(plugins.get(id), emptyCwd);
      const disInline = evalDisabledInCwd(pluginsInline.get(id), inlineCwd);
      const disOverflow = evalDisabledInCwd(pluginsOverflow.get(id), overflowCwd);
      conditionalChecks[id] = {
        disabledWhenAbsent: disEmpty,
        disabledWhenInline: disInline,
        disabledWhenViewsPresent: disOverflow,
      };
      if (disEmpty !== true) {
        violations.push(`CONDITIONAL_NOT_DISABLED_WHEN_ABSENT:${id}(got=${disEmpty})`);
      }
      if (disInline !== true) {
        violations.push(`CONDITIONAL_NOT_DISABLED_WHEN_INLINE:${id}(got=${disInline})`);
      }
      if (disOverflow !== false) {
        violations.push(`CONDITIONAL_NOT_ENABLED_WHEN_VIEWS_PRESENT:${id}(got=${disOverflow})`);
      }
    }
  }

  const report = {
    ok: violations.length === 0,
    profileName,
    dshVersion: env.version,
    pluginCount: plugins.size,
    offlineEnforced: violations.every((v) => !v.startsWith('OFFLINE_PLUGIN_STILL_ENABLED')),
    expectedPluginIds,
    forbiddenPluginIds,
    conditionalChecks,
    presentExpected: expectedPluginIds.filter((id) => plugins.has(id)),
    violations,
    checkedAt: new Date().toISOString(),
  };

  fs.mkdirSync(path.join(dshHome, 'profiles', profileName), { recursive: true });
  fs.writeFileSync(path.join(dshHome, 'profiles', profileName, 'preflight.json'), JSON.stringify(report, null, 2), 'utf8');

  if (!report.ok) {
    const err = new Error(`PREFLIGHT_FAIL (${profileName}): ${violations.join(', ')}`);
    err.code = 'PREFLIGHT_FAIL';
    err.report = report;
    throw err;
  }
  return report;
}

export function materializeRepDshHome({ templateDshHome, profileName, repDshHome }) {
  if (fs.existsSync(repDshHome)) {
    fs.rmSync(repDshHome, { recursive: true, force: true });
  }
  const srcProfileDir = path.join(templateDshHome, 'profiles', profileName);
  const dstProfileDir = path.join(repDshHome, 'profiles', profileName);
  fs.mkdirSync(dstProfileDir, { recursive: true });
  fs.mkdirSync(path.join(repDshHome, 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(repDshHome, 'storages'), { recursive: true });

  for (const entry of fs.readdirSync(srcProfileDir, { withFileTypes: true })) {
    const src = path.join(srcProfileDir, entry.name);
    const dst = path.join(dstProfileDir, entry.name);
    if (entry.name === 'node_modules' && entry.isDirectory()) {
      fs.symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir');
    } else if (entry.isDirectory()) {
      fs.cpSync(src, dst, { recursive: true, force: true });
    } else {
      fs.copyFileSync(src, dst);
    }
  }
  return repDshHome;
}

function parseCliArgs(argv) {
  const cmd = argv[0] || 'doctor';
  const opts = { cmd, envDir: null, proxy: null, force: false, refreshProfiles: false, json: false };
  for (let i = 1; i < argv.length; i += 1) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--env-dir' && next) { opts.envDir = next; i += 1; }
    else if (a === '--proxy' && next) { opts.proxy = next; i += 1; }
    else if (a === '--force') { opts.force = true; }
    else if (a === '--refresh-profiles') { opts.refreshProfiles = true; }
    else if (a === '--json') { opts.json = true; }
  }
  return opts;
}

function runSetup(opts) {
  const env = bootstrapOfficialDsh({ envDir: opts.envDir, proxy: opts.proxy, force: opts.force });
  const refresh = opts.force || opts.refreshProfiles;

  const bareTpl = prepareProfileTemplate({
    env,
    profileName: 'bench-bare',
    plugins: [],
    proxy: opts.proxy,
    force: refresh,
  });
  const barePreflight = preflightProfile({
    env,
    profileName: 'bench-bare',
    dshHome: bareTpl.templateDshHome,
    expectedPluginIds: [],
    forbiddenPluginIds: ['mcp-agent-lavatory', 'mcp-agent-lavatory-mcp'],
  });

  const lavTpl = prepareProfileTemplate({
    env,
    profileName: 'bench-lav-local',
    plugins: [{ kind: 'local-pack', repoDir: REPO_ROOT }],
    proxy: opts.proxy,
    force: refresh,
  });
  const lavPreflight = preflightProfile({
    env,
    profileName: 'bench-lav-local',
    dshHome: lavTpl.templateDshHome,
    expectedPluginIds: ['mcp-agent-lavatory', 'mcp-agent-lavatory-mcp'],
    forbiddenPluginIds: [],
    conditionalDisabledWhenAbsentIds: ['mcp-agent-lavatory-mcp'],
  });

  const summary = {
    ok: true,
    dshVersion: env.version,
    detectedVersion: env.detectedVersion,
    envDir: env.envDir,
    runtimeDir: env.runtimeDir,
    dshBin: env.dshBin,
    offlinePatchPath: OFFLINE_PATCH_PATH,
    hasApiKey: Boolean(process.env.DEEPSEEK_API_KEY),
    profiles: {
      'bench-bare': barePreflight,
      'bench-lav-local': { ...lavPreflight, installedPlugins: lavTpl.installedPlugins },
    },
  };
  fs.writeFileSync(path.join(env.envDir, 'setup-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

function runDoctor(opts) {
  const pin = loadRuntimePin();
  const root = opts.envDir ? path.resolve(opts.envDir) : defaultEnvDir(pin);
  const manifestPath = path.join(root, 'env-manifest.json');
  const checks = {};
  let ok = true;

  checks.hasApiKey = { ok: true, present: Boolean(process.env.DEEPSEEK_API_KEY) };
  checks.offlinePatch = { ok: fs.existsSync(OFFLINE_PATCH_PATH), path: OFFLINE_PATCH_PATH };
  if (!checks.offlinePatch.ok) ok = false;

  if (!fs.existsSync(manifestPath)) {
    checks.runtime = { ok: false, error: `Missing ${manifestPath}. Run: node bench/env/dsh-env.mjs setup` };
    ok = false;
  } else {
    const env = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const binOk = Boolean(env.dshBin && fs.existsSync(env.dshBin));
    checks.runtime = { ok: binOk && env.version === pin.version, version: env.version, pinned: pin.version, dshBin: env.dshBin };
    if (!checks.runtime.ok) ok = false;

    if (checks.runtime.ok) {
      for (const [profileName, spec] of [
        ['bench-bare', { expected: [], forbidden: ['mcp-agent-lavatory', 'mcp-agent-lavatory-mcp'], conditional: [] }],
        ['bench-lav-local', { expected: ['mcp-agent-lavatory', 'mcp-agent-lavatory-mcp'], forbidden: [], conditional: ['mcp-agent-lavatory-mcp'] }],
      ]) {
        const dshHome = path.join(root, 'profile-templates', profileName);
        if (!fs.existsSync(dshHome)) {
          checks[profileName] = { ok: false, error: 'Profile template missing' };
          ok = false;
          continue;
        }
        try {
          checks[profileName] = preflightProfile({
            env,
            profileName,
            dshHome,
            expectedPluginIds: spec.expected,
            forbiddenPluginIds: spec.forbidden,
            conditionalDisabledWhenAbsentIds: spec.conditional,
          });
        } catch (err) {
          checks[profileName] = { ok: false, error: err.message };
          ok = false;
        }
      }
    }
  }

  const out = { ok, envDir: root, pinnedVersion: pin.version, checks };
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  if (!ok) process.exit(1);
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.cmd === 'setup') runSetup(opts);
  else if (opts.cmd === 'doctor') runDoctor(opts);
  else {
    process.stderr.write('Usage: node bench/env/dsh-env.mjs <setup|doctor> [--env-dir <dir>] [--proxy <url>] [--force] [--json]\n');
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
