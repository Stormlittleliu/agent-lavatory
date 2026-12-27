#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { buildScrubbedEnv, normalizePathEntries } from './dsh-env.mjs';

export const BENCH_TEMP_ROOT = path.join(os.tmpdir(), 'lav-bench');
export const DEFAULT_MIRRORS_DIR = path.join(BENCH_TEMP_ROOT, 'mirrors');

function gitSync(args, { cwd } = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Physical Zero-History Workspace Materialization:
 * exports pure file tree via `git archive <commit>` and initializes a single-commit repo,
 * so zero future commits or remote refs physically exist on disk.
 */
export function materializeZeroHistoryWorkspace({ repoDir, commitRef, workspaceDir }) {
  if (fs.existsSync(workspaceDir)) {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
  fs.mkdirSync(workspaceDir, { recursive: true });
  const archiveTar = path.join(path.dirname(workspaceDir), `.base-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tar`);
  try {
    execFileSync('git', ['archive', '--format=tar', '-o', archiveTar, commitRef || 'HEAD'], {
      cwd: repoDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    execFileSync('tar', ['-xf', archiveTar, '-C', workspaceDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } finally {
    try { fs.rmSync(archiveTar, { force: true }); } catch {}
  }
  gitSync(['init', '-q'], { cwd: workspaceDir });
  gitSync(['config', 'core.longpaths', 'true'], { cwd: workspaceDir });
  gitSync(['config', 'user.name', 'bench'], { cwd: workspaceDir });
  gitSync(['config', 'user.email', 'bench@local'], { cwd: workspaceDir });
  gitSync(['add', '-A'], { cwd: workspaceDir });
  gitSync(['commit', '-qm', 'base snapshot'], { cwd: workspaceDir });
  return workspaceDir;
}

export function defaultBenchPythonCandidates() {
  return process.platform === 'win32'
    ? [
        path.join(BENCH_TEMP_ROOT, 'py-venv', 'Scripts', 'python.exe'),
        path.join(BENCH_TEMP_ROOT, 'py-venv', 'bin', 'python'),
      ]
    : [
        path.join(BENCH_TEMP_ROOT, 'py-venv', 'bin', 'python'),
        path.join(BENCH_TEMP_ROOT, 'py-venv', 'Scripts', 'python.exe'),
      ];
}

export function mirrorSlug(repoUrl) {
  const m = String(repoUrl || '').match(/[:/]([^/:]+\/[^/:]+?)(?:\.git)?$/);
  const raw = m ? m[1] : String(repoUrl || 'repo');
  return raw.replace('/', '__');
}

export function resolveRepoMirror(repoUrl, { mirrorsDir = DEFAULT_MIRRORS_DIR } = {}) {
  const mirror = path.join(mirrorsDir, `${mirrorSlug(repoUrl)}.git`);
  if (fs.existsSync(path.join(mirror, 'HEAD'))) return mirror;
  // Preserve existing local yaml checkout cache fallback.
  if (String(repoUrl || '').includes('eemeli/yaml')) {
    const yamlBase = path.join(os.tmpdir(), 'lav-real-bench', 'base-repo');
    if (fs.existsSync(path.join(yamlBase, '.git'))) return yamlBase;
  }
  return null;
}

export function findExecutableOnPath(command, pathValue = process.env.PATH || process.env.Path || '', { platform = process.platform } = {}) {
  if (!command) return null;
  const raw = String(command);
  const hasSep = raw.includes('/') || raw.includes('\\');
  if (hasSep || path.isAbsolute(raw)) {
    return fs.existsSync(raw) && fs.statSync(raw).isFile() ? path.resolve(raw) : null;
  }
  const exts = platform === 'win32'
    ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : [''];
  const hasExt = platform === 'win32' && /\.[a-z0-9]+$/i.test(raw);
  for (const dir of String(pathValue || '').split(path.delimiter)) {
    const cleanDir = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!cleanDir) continue;
    const names = [];
    if (platform !== 'win32' || hasExt) names.push(raw);
    if (platform === 'win32') {
      if (hasExt) names.push(raw);
      else for (const ext of exts) names.push(`${raw}${ext}`);
    }
    for (const name of names) {
      const candidate = path.join(cleanDir, name);
      try {
        if (fs.statSync(candidate).isFile()) return path.resolve(candidate);
      } catch {
        // try next candidate
      }
    }
  }
  return null;
}

function detectVenvRoot(pythonPath) {
  if (!pythonPath || !path.isAbsolute(pythonPath)) return null;
  const binDir = path.dirname(pythonPath);
  const root = path.dirname(binDir);
  return fs.existsSync(path.join(root, 'pyvenv.cfg')) ? root : null;
}

function describePython(pythonPath, source) {
  const abs = pythonPath && path.isAbsolute(pythonPath) ? path.resolve(pythonPath) : pythonPath;
  return {
    pythonPath: abs || null,
    binDir: abs && path.isAbsolute(abs) ? path.dirname(abs) : null,
    venvRoot: detectVenvRoot(abs),
    source,
    exists: Boolean(abs && fs.existsSync(abs)),
  };
}

/**
 * Resolve the shared benchmark Python. Precedence:
 *   explicit --python / BENCH_PYTHON override
 *   -> reusable %TEMP%/lav-bench/py-venv
 *   -> python3/python on PATH
 *
 * No user-specific absolute path is embedded anywhere.
 */
export function resolveBenchPython({ python, env = process.env } = {}) {
  const explicit = python || env.BENCH_PYTHON;
  if (explicit) {
    const value = String(explicit);
    const resolved = path.isAbsolute(value) || value.includes('/') || value.includes('\\')
      ? (fs.existsSync(value) ? path.resolve(value) : null)
      : findExecutableOnPath(value, env.PATH || env.Path || '', { platform: process.platform });
    if (resolved) return describePython(resolved, 'explicit');
    return { pythonPath: null, binDir: null, venvRoot: null, source: 'explicit-missing', exists: false, requested: value };
  }
  for (const candidate of defaultBenchPythonCandidates()) {
    if (fs.existsSync(candidate)) return describePython(path.resolve(candidate), 'temp-lav-bench-venv');
  }
  for (const name of ['python3', 'python']) {
    const found = findExecutableOnPath(name, env.PATH || env.Path || '', { platform: process.platform });
    if (found) return describePython(found, 'system-path');
  }
  return { pythonPath: null, binDir: null, venvRoot: null, source: 'missing', exists: false };
}

export function shellQuoteArg(value, { platform = process.platform } = {}) {
  const s = String(value);
  if (platform === 'win32') return `"${s.replace(/"/g, '\\"')}"`;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Rewrite the leading Python/pytest executable of a command so setup, retry,
 * hidden verification, and preflight all invoke the exact resolved interpreter.
 * Legacy commands with hardcoded absolute venv paths are normalized too.
 */
export function normalizePythonCommand(command, pythonPath, { platform = process.platform } = {}) {
  const text = String(command || '');
  if (!text.trim()) return text;
  const m = text.match(/^(\s*)(?:"([^"]+)"|'([^']+)'|(\S+))(?=\s|$)/);
  if (!m) return text;
  const token = m[2] ?? m[3] ?? m[4] ?? '';
  const rest = text.slice(m[0].length);
  const base = path.basename(token).toLowerCase();
  const isPython = /^(?:python(?:\d+(?:\.\d+)*)?(?:\.exe)?|py(?:\.exe)?)$/i.test(base)
    || /(?:^|[/\\])python(?:\d+(?:\.\d+)*)?(?:\.exe)?$/i.test(token);
  const isPytest = /^(?:pytest|py\.test)(?:\.exe|\.cmd|\.bat)?$/i.test(base);
  if (isPython && pythonPath) {
    return `${m[1]}${shellQuoteArg(pythonPath, { platform })}${rest}`;
  }
  if (isPytest && pythonPath) {
    return `${m[1]}${shellQuoteArg(pythonPath, { platform })} -m pytest${rest}`;
  }
  return text;
}

export function isPythonTask(task = {}) {
  if (String(task.language || '').toLowerCase() === 'python') return true;
  const text = `${task.testCommand || ''} ${task.setupCommand || ''}`;
  return /(?:^|[\s"'/\\])(?:python(?:\d+(?:\.\d+)*)?(?:\.exe)?|pytest|py\.test)(?=$|[\s"'])/i.test(text);
}

export function pytestVersionSetupCommand({ relPath = 'src/_pytest/_version.py' } = {}) {
  const pyPath = relPath.replace(/\\/g, '/').replace(/'/g, "\\'");
  const code = `import pathlib; pathlib.Path('${pyPath}').write_text('version = ' + chr(34) + '9.9.9.dev0' + chr(34) + chr(10) + 'version_tuple = (9, 9, 9, ' + chr(34) + 'dev0' + chr(34) + ')' + chr(10))`;
  return `python -c "${code}"`;
}

/**
 * The shared venv may carry a pytest.exe console-wrapper generated for a
 * different pytest version than the task checkout. Expose a thin, temp-only
 * `pytest` / `py.test` shim ahead of the venv bin dir so both `pwsh python`
 * and `pwsh pytest` execute the same interpreter and workspace code.
 */
export function ensurePytestShim({ dir, pythonPath, platform = process.platform } = {}) {
  if (!dir || !pythonPath) return null;
  fs.mkdirSync(dir, { recursive: true });
  if (platform === 'win32') {
    const cmd = `@echo off\r\n"${String(pythonPath).replace(/%/g, '%%')}" -m pytest %*\r\n`;
    fs.writeFileSync(path.join(dir, 'pytest.cmd'), cmd, 'utf8');
    fs.writeFileSync(path.join(dir, 'py.test.cmd'), cmd, 'utf8');
  } else {
    const quotedPy = String(pythonPath).replace(/'/g, `'\\''`);
    const sh = `#!/bin/sh\nexec '${quotedPy}' -m pytest "$@"\n`;
    for (const name of ['pytest', 'py.test']) {
      const target = path.join(dir, name);
      fs.writeFileSync(target, sh, { encoding: 'utf8', mode: 0o755 });
      try { fs.chmodSync(target, 0o755); } catch {}
    }
  }
  return dir;
}

function scrubLocalSecrets(env) {
  for (const key of Object.keys(env)) {
    if (/^(?:DEEPSEEK_|OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_)/i.test(key)) delete env[key];
  }
}

export function buildPythonChildEnv({
  workspaceDir,
  python,
  pythonPath,
  binDir,
  venvRoot,
  dshHome,
  tmpDir,
  apiKey,
  proxy,
  extraEnv = {},
  pathPrepend = [],
  pytestShimDir = null,
} = {}) {
  const resolved = python && typeof python === 'object' ? python : null;
  const resolvedPath = pythonPath || resolved?.pythonPath || (typeof python === 'string' ? python : null);
  const resolvedBinDir = binDir || resolved?.binDir || (resolvedPath ? path.dirname(resolvedPath) : null);
  const resolvedVenvRoot = venvRoot || resolved?.venvRoot || detectVenvRoot(resolvedPath);
  const env = buildScrubbedEnv({
    dshHome,
    tmpDir,
    apiKey,
    proxy,
    extraEnv,
    pathPrepend: [pytestShimDir, resolvedBinDir, ...(pathPrepend || [])].filter(Boolean),
  });
  if (!apiKey) scrubLocalSecrets(env);
  if (resolvedVenvRoot) env.VIRTUAL_ENV = resolvedVenvRoot;
  if (workspaceDir) {
    const absWorkspace = path.resolve(workspaceDir);
    const extraPythonPath = normalizePathEntries(extraEnv.PYTHONPATH || extraEnv.PythonPath || '');
    const pyPaths = normalizePathEntries([
      absWorkspace,
      path.join(absWorkspace, 'src'),
      ...extraPythonPath,
    ]);
    env.PYTHONPATH = pyPaths.join(path.delimiter);
  }
  env.PYTHONDONTWRITEBYTECODE = '1';
  env.PYTHONUTF8 = '1';
  env.PYTHONNOUSERSITE = '1';
  return env;
}

export function resolveShell() {
  if (process.platform === 'win32') {
    const pwsh = findExecutableOnPath('pwsh', process.env.PATH || process.env.Path || '');
    if (pwsh) {
      return {
        type: 'pwsh',
        file: pwsh,
        // PowerShell -Command collapses non-zero native exit codes (2-5 -> 1)
        // unless $LASTEXITCODE is explicitly propagated.
        argsFor: (command) => [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          [
            "$ErrorActionPreference = 'Stop'",
            String(command),
            'if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE } elseif ($?) { exit 0 } else { exit 1 }',
          ].join('\n'),
        ],
      };
    }
    const comspec = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe';
    return {
      type: 'cmd',
      file: comspec,
      argsFor: (command) => ['/d', '/s', '/c', `"${command}"`],
    };
  }
  return {
    type: 'sh',
    file: '/bin/sh',
    argsFor: (command) => ['-c', command],
  };
}

export function runShellCommand(command, {
  cwd,
  env,
  timeoutMs = 180000,
  maxBuffer = 32 * 1024 * 1024,
  shell,
} = {}) {
  const chosenShell = shell || resolveShell();
  const start = Date.now();
  // PowerShell requires the call operator (&) before a quoted executable path.
  const shellCommand = chosenShell.type === 'pwsh' && /^\s*["']/.test(String(command || ''))
    ? `& ${command}`
    : command;
  const decodeOutput = (val) => {
    if (!val) return '';
    if (typeof val === 'string') return val;
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(val);
    } catch {
      try { return new TextDecoder('gbk').decode(val); } catch { return val.toString('utf8'); }
    }
  };
  const result = spawnSync(chosenShell.file, chosenShell.argsFor(shellCommand), {
    cwd,
    env,
    encoding: chosenShell.type === 'cmd' ? undefined : 'utf8',
    timeout: timeoutMs,
    maxBuffer,
    windowsHide: true,
    windowsVerbatimArguments: chosenShell.type === 'cmd',
  });
  const durationMs = Date.now() - start;
  const err = result.error || null;
  const timedOut = Boolean(err && (err.code === 'ETIMEDOUT' || /timed?\s*out/i.test(String(err.message || ''))));
  return {
    status: result.status,
    signal: result.signal || null,
    stdout: decodeOutput(result.stdout),
    stderr: decodeOutput(result.stderr),
    error: err ? (timedOut ? 'timeout' : (err.code || err.message || 'spawn_error')) : null,
    errorMessage: err ? String(err.message || err.code || '') : null,
    timedOut,
    durationMs,
    shell: chosenShell.type,
  };
}

function comparablePath(p) {
  if (!p) return '';
  let out = path.resolve(String(p));
  try {
    out = fs.realpathSync.native ? fs.realpathSync.native(out) : fs.realpathSync(out);
  } catch {
    // Keep resolved path for non-existent paths.
  }
  return process.platform === 'win32' ? out.toLowerCase() : out;
}

function isInsideDir(filePath, dirPath) {
  if (!filePath || !dirPath) return false;
  const file = comparablePath(filePath);
  const dir = comparablePath(dirPath);
  if (!file || !dir) return false;
  return file === dir || file.startsWith(`${dir}${path.sep}`);
}

export function probePythonEnvironment({
  python,
  workspaceDir,
  tmpDir,
  cwd,
  timeoutMs = 30000,
  pytestShimDir = null,
} = {}) {
  const resolved = python && typeof python === 'object'
    ? python
    : resolveBenchPython({ python });
  if (!resolved?.pythonPath || (path.isAbsolute(resolved.pythonPath) && !fs.existsSync(resolved.pythonPath))) {
    return {
      ok: false,
      status: 'command_error',
      reasonClass: 'python_not_found',
      reason: `Python interpreter not found (source=${resolved?.source || 'unknown'})`,
      pythonPath: resolved?.pythonPath || null,
    };
  }
  if (tmpDir) fs.mkdirSync(tmpDir, { recursive: true });
  const shimDir = pytestShimDir || (tmpDir
    ? ensurePytestShim({ dir: path.join(tmpDir, 'py-bin'), pythonPath: resolved.pythonPath })
    : null);
  const env = buildPythonChildEnv({
    workspaceDir,
    python: resolved,
    tmpDir,
    pytestShimDir: shimDir,
  });
  const workCwd = cwd || workspaceDir || process.cwd();
  const pyCmd = "python -c \"import sys, pytest, _pytest; print('EXE=' + sys.executable); print('PYTEST=' + str(getattr(pytest, '__file__', ''))); print('_PYTEST=' + str(getattr(_pytest, '__file__', ''))); print('PY=' + sys.version.split()[0]); print('SYSPATH=' + '|'.join(sys.path))\"";
  const probe = runShellCommand(pyCmd, { cwd: workCwd, env, timeoutMs });
  const output = `${probe.stdout}\n${probe.stderr}`;
  if (probe.timedOut) {
    return { ok: false, status: 'timeout', reasonClass: 'timeout', reason: 'python/pytest probe timed out', command: pyCmd, env, probe };
  }
  if (probe.error || probe.status !== 0) {
    const missingDep = /(?:ModuleNotFoundError|No module named|ImportError: No module named)\b/i.test(output);
    const status = missingDep ? 'env_error' : 'command_error';
    const reasonClass = missingDep ? 'missing_dependency' : 'python_command_failed';
    return {
      ok: false,
      status,
      reasonClass,
      reason: (probe.stderr || probe.stdout || probe.error || `exit=${probe.status}`).toString().trim().slice(0, 600),
      pythonPath: resolved.pythonPath,
      command: pyCmd,
    };
  }
  const lineValue = (text, prefix) => {
    const m = String(text || '').match(new RegExp(`^${prefix}=([^\\r\\n]*)$`, 'm'));
    return m ? m[1].trim() : '';
  };
  const executable = lineValue(output, 'EXE');
  const pytestFile = lineValue(output, 'PYTEST');
  const pytestModuleFile = lineValue(output, '_PYTEST');
  const version = lineValue(output, 'PY');
  const sysPathRaw = lineValue(output, 'SYSPATH');
  const sysPath = sysPathRaw ? sysPathRaw.split('|').filter(Boolean) : [];
  const issues = [];
  if (!executable || comparablePath(executable) !== comparablePath(resolved.pythonPath)) {
    issues.push(`python_executable_mismatch(expected=${resolved.pythonPath}, got=${executable || 'n/a'})`);
  }
  if (workspaceDir) {
    const absWs = path.resolve(workspaceDir);
    if (!sysPath.some((p) => comparablePath(p) === comparablePath(absWs))) {
      issues.push(`workspace_root_missing_from_sys_path(${absWs})`);
    }
    if (!sysPath.some((p) => comparablePath(p) === comparablePath(path.join(absWs, 'src')))) {
      issues.push(`workspace_src_missing_from_sys_path(${absWs}${path.sep}src)`);
    }
    const localPytestDir = path.join(absWs, 'src', '_pytest');
    if (fs.existsSync(localPytestDir)) {
      for (const [label, file] of [['pytest', pytestFile], ['_pytest', pytestModuleFile]]) {
        if (!file || !isInsideDir(file, absWs)) {
          issues.push(`workspace_import_mismatch(${label}=${file || 'n/a'} not under ${absWs})`);
        }
      }
    }
  }

  // Verify what a real shell (pwsh on Windows when available) resolves for
  // both `python` and `pytest` using the scrubbed child PATH.
  const shellInfo = resolveShell();
  const pathResolveCmd = shellInfo.type === 'pwsh'
    ? "$py = (Get-Command python -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source; $pt = (Get-Command pytest -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source; Write-Output ('PATH_PY=' + $py); Write-Output ('PATH_PYTEST=' + $pt)"
    : (shellInfo.type === 'cmd'
        ? 'where python & where pytest'
        : "command -v python; command -v pytest");
  const shellRes = runShellCommand(pathResolveCmd, { cwd: workCwd, env, timeoutMs });
  const shellOut = `${shellRes.stdout}\n${shellRes.stderr}`;
  let pathPython = lineValue(shellOut, 'PATH_PY');
  let pathPytest = lineValue(shellOut, 'PATH_PYTEST');
  if (shellInfo.type !== 'pwsh') {
    const lines = shellOut.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    pathPython = lines[0] || pathPython;
    pathPytest = lines[1] || pathPytest;
  }
  if (shellRes.error || shellRes.status !== 0 || !pathPython || !pathPytest) {
    issues.push(`shell_path_lookup_failed(status=${shellRes.status}, error=${shellRes.error || 'n/a'})`);
  } else {
    if (resolved.binDir && comparablePath(path.dirname(pathPython)) !== comparablePath(resolved.binDir)) {
      issues.push(`python_path_resolution_mismatch(expected_dir=${resolved.binDir}, got=${pathPython})`);
    }
    const expectedPytestDir = shimDir || resolved.binDir;
    if (expectedPytestDir && comparablePath(path.dirname(pathPytest)) !== comparablePath(expectedPytestDir)) {
      issues.push(`pytest_path_resolution_mismatch(expected_dir=${expectedPytestDir}, got=${pathPytest})`);
    }
  }
  const pytestEntry = runShellCommand('pytest --version', { cwd: workCwd, env, timeoutMs });
  if (pytestEntry.error || pytestEntry.status !== 0) {
    issues.push(`pytest_entry_failed(status=${pytestEntry.status}, error=${pytestEntry.error || 'n/a'})`);
  }
  const moduleEntry = runShellCommand('python -m pytest --version', { cwd: workCwd, env, timeoutMs });
  if (moduleEntry.error || moduleEntry.status !== 0) {
    issues.push(`python_m_pytest_failed(status=${moduleEntry.status}, error=${moduleEntry.error || 'n/a'})`);
  } else if (pytestEntry.status === 0) {
    const a = (pytestEntry.stdout || '').trim();
    const b = (moduleEntry.stdout || '').trim();
    if (a !== b || !b || !/pytest/i.test(b)) {
      issues.push(`pytest_entry_version_mismatch(pytest=${JSON.stringify(a)}, python-m-pytest=${JSON.stringify(b)})`);
    }
  }
  if (issues.length > 0) {
    return {
      ok: false,
      status: 'env_error',
      reasonClass: issues.some((i) => i.startsWith('workspace_import_mismatch')) ? 'workspace_import_mismatch' : 'python_env_mismatch',
      reason: issues.join('; '),
      issues,
      pythonPath: resolved.pythonPath,
      executable,
      pytestFile,
      pytestModuleFile,
      version,
      pathPython,
      pathPytest,
      pytestVersion: (pytestEntry.stdout || pytestEntry.stderr || '').trim(),
      pythonMPytestVersion: (moduleEntry.stdout || moduleEntry.stderr || '').trim(),
      shell: shellInfo.type,
      command: pyCmd,
    };
  }
  return {
    ok: true,
    status: 'ok',
    reasonClass: null,
    reason: null,
    pythonPath: resolved.pythonPath,
    source: resolved.source,
    executable,
    pytestFile,
    pytestModuleFile,
    version,
    pathPython,
    pathPytest,
    pytestVersion: (pytestEntry.stdout || '').trim(),
    pythonMPytestVersion: (moduleEntry.stdout || '').trim(),
    shell: shellInfo.type,
    command: pyCmd,
  };
}

export function collectPythonRuntimeInfo(python, { timeoutMs = 15000 } = {}) {
  const resolved = python && typeof python === 'object'
    ? python
    : resolveBenchPython({ python });
  if (!resolved?.pythonPath || (path.isAbsolute(resolved.pythonPath) && !fs.existsSync(resolved.pythonPath))) {
    return {
      ok: false,
      pythonPath: resolved?.pythonPath || null,
      version: null,
      implementation: null,
      distributions: null,
      error: 'python_not_found',
    };
  }
  const env = buildScrubbedEnv({ pathPrepend: [resolved.binDir].filter(Boolean) });
  env.PYTHONNOUSERSITE = '1';
  env.PYTHONDONTWRITEBYTECODE = '1';
  delete env.PYTHONPATH;
  const script = [
    "import sys, json, platform, importlib.metadata as md",
    "dists = []",
    "for d in md.distributions():",
    "    name = d.metadata.get('Name') or d.name",
    "    if name and d.version:",
    "        dists.append(f'{name}=={d.version}')",
    "print(json.dumps({'executable': sys.executable, 'version': sys.version.split()[0], 'versionFull': sys.version, 'implementation': platform.python_implementation(), 'distributions': sorted(dists)}, sort_keys=True))",
  ].join('\n');
  const result = spawnSync(resolved.pythonPath, ['-c', script], {
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    return {
      ok: false,
      pythonPath: resolved.pythonPath,
      version: null,
      implementation: null,
      distributions: null,
      error: result.error ? String(result.error.message || result.error.code) : `exit=${result.status}`,
    };
  }
  try {
    const parsed = JSON.parse(String(result.stdout || '').trim());
    return {
      ok: true,
      pythonPath: resolved.pythonPath,
      executable: parsed.executable || null,
      version: parsed.version || null,
      versionFull: parsed.versionFull || null,
      implementation: parsed.implementation || null,
      distributions: Array.isArray(parsed.distributions) ? parsed.distributions : [],
    };
  } catch (err) {
    return {
      ok: false,
      pythonPath: resolved.pythonPath,
      version: null,
      implementation: null,
      distributions: null,
      error: `parse_error: ${err.message}`,
    };
  }
}
