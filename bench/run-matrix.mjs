#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  OFFLINE_PATCH_PATH,
  bootstrapOfficialDsh,
  buildScrubbedEnv,
  loadRuntimePin,
  materializeRepDshHome,
  preflightProfile,
  prepareProfileTemplate,
} from './env/dsh-env.mjs';
import {
  buildPythonChildEnv,
  ensurePytestShim,
  isPythonTask,
  materializeZeroHistoryWorkspace,
  resolveBenchPython,
} from './env/python-env.mjs';
import { freezeSnapshot, materializeSnapshot } from './matrix/builders.mjs';
import { applyConsumer, isCellAllowed } from './matrix/consumers.mjs';
import {
  extractHiddenTestPatch,
  isVerificationInvalid,
  PREFLIGHT_FINGERPRINT_VERSION,
  preflightTasks,
  runSetupCommand,
  verifyWorkspacePatch,
} from './matrix/verifier.mjs';
import { aggregateMatrix, formatMatrixMarkdown } from './matrix/aggregate.mjs';
import { renderMatrixHtml } from './render-matrix-html.mjs';

const DEFAULT_MIRRORS_DIR = path.join(os.tmpdir(), 'lav-bench', 'mirrors');
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export { materializeZeroHistoryWorkspace };

function parseArgs(argv) {
  const opts = {
    config: null,
    tasks: null,
    builders: null,
    consumers: null,
    reps: null,
    workDir: path.join(os.tmpdir(), 'lav-bench', 'matrix'),
    envDir: null,
    cacheRepo: null,
    forceProfiles: false,
    resume: null,
    rerunCells: null,
    retries: 2,
    cellConcurrency: null,
    repConcurrency: 12,
    proxy: null,
    dryRun: false,
    analyze: false,
    preflight: false,
    python: null,
    preflightWorkDir: null,
    verificationTimeoutSec: 180,
    setupTimeoutSec: 60,
    timeoutSec: 900,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--config' && next) { opts.config = path.resolve(next); i += 1; }
    else if (a === '--tasks' && next) { opts.tasks = next.split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (a === '--builders' && next) { opts.builders = next.split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (a === '--consumers' && next) { opts.consumers = next.split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (a === '--reps' && next) { opts.reps = Math.max(1, Number(next) || 3); i += 1; }
    else if (a === '--retries' && next) { opts.retries = Math.max(0, Number(next) || 0); i += 1; }
    else if (a === '--cell-concurrency' && next) { opts.cellConcurrency = Math.max(1, Number(next) || 2); i += 1; }
    else if (a === '--rep-concurrency' && next) { opts.repConcurrency = Math.max(1, Number(next) || 12); opts.explicitRepConcurrency = true; i += 1; }
    else if (a === '--resume' && next) { opts.resume = path.resolve(next); i += 1; }
    else if (a === '--rerun-cells' && next) { opts.rerunCells = new Set(next.split(',').map((s) => s.trim()).filter(Boolean)); i += 1; }
    else if (a === '--work-dir' && next) { opts.workDir = path.resolve(next); i += 1; }
    else if (a === '--env-dir' && next) { opts.envDir = path.resolve(next); i += 1; }
    else if (a === '--cache-repo' && next) { opts.cacheRepo = path.resolve(next); i += 1; }
    else if (a === '--force-profiles') { opts.forceProfiles = true; }
    else if (a === '--proxy' && next) { opts.proxy = next; i += 1; }
    else if (a === '--timeout-sec' && next) { opts.timeoutSec = Number(next) || 900; i += 1; }
    else if (a === '--verification-timeout-sec' && next) { opts.verificationTimeoutSec = Number(next) || 180; i += 1; }
    else if (a === '--setup-timeout-sec' && next) { opts.setupTimeoutSec = Number(next) || 60; i += 1; }
    else if (a === '--python' && next) { opts.python = next; i += 1; }
    else if (a === '--preflight-work-dir' && next) { opts.preflightWorkDir = path.resolve(next); i += 1; }
    else if (a === '--preflight') { opts.preflight = true; }
    else if (a === '--dry-run') { opts.dryRun = true; }
    else if (a === '--analyze') { opts.analyze = true; }
  }
  return opts;
}

function repoSlug(repoNameOrUrl) {
  const m = String(repoNameOrUrl || '').match(/[:/]([^/:]+\/[^/:]+?)(?:\.git)?$/);
  const raw = m ? m[1] : String(repoNameOrUrl || 'repo');
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function mirrorSlug(repoNameOrUrl) {
  const m = String(repoNameOrUrl || '').match(/[:/]([^/:]+\/[^/:]+?)(?:\.git)?$/);
  const raw = m ? m[1] : String(repoNameOrUrl || 'repo');
  return raw.replace('/', '__');
}

function gitSync(args, { cwd, proxy } = {}) {
  const prefix = proxy ? ['-c', `http.proxy=${proxy}`, '-c', `https.proxy=${proxy}`] : [];
  return execFileSync('git', [...prefix, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function ensureBaseRepoCheckout(repoUrl, baseCommitSha, cacheDir, proxy, explicitCacheRepo) {
  if (explicitCacheRepo && fs.existsSync(path.join(explicitCacheRepo, '.git'))) {
    return explicitCacheRepo;
  }
  if (!fs.existsSync(path.join(cacheDir, '.git'))) {
    fs.mkdirSync(path.dirname(cacheDir), { recursive: true });
    const localMirror = path.join(DEFAULT_MIRRORS_DIR, `${mirrorSlug(repoUrl)}.git`);
    if (fs.existsSync(path.join(localMirror, 'HEAD'))) {
      gitSync(['clone', '--local', '--no-checkout', localMirror, cacheDir]);
    } else {
      gitSync(['clone', '--no-checkout', repoUrl, cacheDir], { proxy });
    }
  }
  if (baseCommitSha) {
    try {
      gitSync(['cat-file', '-e', `${baseCommitSha}^{commit}`], { cwd: cacheDir });
    } catch {
      gitSync(['fetch', 'origin', baseCommitSha], { cwd: cacheDir, proxy });
    }
    gitSync(['checkout', '--detach', baseCommitSha], { cwd: cacheDir });
  }
  return cacheDir;
}

export function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
    return out;
  }
  return value;
}

export function canonicalStringify(value) {
  return JSON.stringify(canonicalize(value));
}

const PLUGIN_HASH_EXCLUDED_DIRS = new Set(['.git', 'node_modules', '.lavatory']);

export function hashDirectoryContents(rootDir) {
  if (!rootDir || !fs.existsSync(rootDir)) {
    return { exists: false, digest: sha256Text('MISSING'), fileCount: 0 };
  }
  try {
    const hash = crypto.createHash('sha256');
    let fileCount = 0;
    const walk = (dir, relBase) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const abs = path.join(dir, entry.name);
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (PLUGIN_HASH_EXCLUDED_DIRS.has(entry.name)) continue;
          walk(abs, rel);
        } else if (entry.isSymbolicLink()) {
          let target = '';
          try { target = fs.readlinkSync(abs); } catch {}
          hash.update(`L\0${rel}\0${target}\n`);
          fileCount += 1;
        } else if (entry.isFile()) {
          const data = fs.readFileSync(abs);
          hash.update(`F\0${rel}\0${data.length}\0`);
          hash.update(data);
          hash.update('\n');
          fileCount += 1;
        }
      }
    };
    walk(rootDir, '');
    return { exists: true, digest: hash.digest('hex'), fileCount };
  } catch (err) {
    return { exists: true, digest: sha256Text(`ERROR:${err.message}`), fileCount: 0 };
  }
}

function resolveLocalPluginDir(plugin, configPath) {
  if (!plugin || plugin.kind !== 'local-pack') return null;
  if (!plugin.repoDir) return REPO_ROOT;
  if (path.isAbsolute(plugin.repoDir)) return path.resolve(plugin.repoDir);
  return path.resolve(configPath ? path.dirname(configPath) : process.cwd(), plugin.repoDir);
}

export function localPluginContentFingerprint(consumerSpec, { configPath = null } = {}) {
  const plugins = Array.isArray(consumerSpec?.plugins)
    ? consumerSpec.plugins.filter((p) => p && p.kind === 'local-pack')
    : [];
  return plugins.map((plugin) => {
    const resolvedDir = resolveLocalPluginDir(plugin, configPath);
    const digest = hashDirectoryContents(resolvedDir);
    return {
      kind: plugin.kind,
      repoDir: plugin.repoDir || null,
      resolvedDir,
      exists: digest.exists,
      fileCount: digest.fileCount,
      digest: digest.digest,
    };
  }).sort((a, b) => String(a.resolvedDir).localeCompare(String(b.resolvedDir)));
}

export function computeExecutionFingerprint({
  taskPreflightFingerprint,
  consumerSpec,
  configPath = null,
  preflightFingerprintVersion = PREFLIGHT_FINGERPRINT_VERSION,
  localPluginDigests = null,
} = {}) {
  const localPlugins = localPluginDigests
    || localPluginContentFingerprint(consumerSpec, { configPath });
  return sha256Text(JSON.stringify(canonicalize({
    schema: 'lav-bench/execution-fingerprint/v2',
    preflightFingerprintVersion,
    preflightFingerprint: taskPreflightFingerprint,
    consumer: consumerSpec,
    localPlugins,
  })));
}

function sameStringArray(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((value, i) => value === b[i]);
}

export function validateResumeManifest({ manifest, expected } = {}) {
  const fail = (code, reason) => ({ ok: false, code, reason });
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return fail('RESUME_INVALID_MANIFEST', 'manifest must be a JSON object');
  }
  if (!expected || typeof expected !== 'object') {
    return fail('RESUME_INVALID_EXPECTATION', 'missing expected resume selection');
  }
  if (Boolean(manifest.dryRun) !== Boolean(expected.dryRun)) {
    return fail(
      'RESUME_DRY_RUN_MODE_MISMATCH',
      `manifest dryRun=${Boolean(manifest.dryRun)} but current run dryRun=${Boolean(expected.dryRun)}`,
    );
  }
  if (manifest.preflightFingerprintVersion !== expected.preflightFingerprintVersion) {
    return fail(
      'RESUME_OLD_FINGERPRINT_VERSION',
      `expected fingerprintVersion=${expected.preflightFingerprintVersion}, got ${manifest.preflightFingerprintVersion}`,
    );
  }
  if (!sameStringArray(manifest.taskIds, expected.taskIds)) {
    return fail('RESUME_TASK_SELECTION_MISMATCH', `manifest tasks=${JSON.stringify(manifest.taskIds || null)} current=${JSON.stringify(expected.taskIds)}`);
  }
  if (!sameStringArray(manifest.builderIds, expected.builderIds)) {
    return fail('RESUME_BUILDER_SELECTION_MISMATCH', `manifest builders=${JSON.stringify(manifest.builderIds || null)} current=${JSON.stringify(expected.builderIds)}`);
  }
  if (!sameStringArray(manifest.consumerIds, expected.consumerIds)) {
    return fail('RESUME_CONSUMER_SELECTION_MISMATCH', `manifest consumers=${JSON.stringify(manifest.consumerIds || null)} current=${JSON.stringify(expected.consumerIds)}`);
  }
  if (canonicalStringify(manifest.selectedTaskReps || null) !== canonicalStringify(expected.selectedTaskReps || null)) {
    return fail('RESUME_TASK_REPS_MISMATCH', `manifest selectedTaskReps=${JSON.stringify(manifest.selectedTaskReps || null)} current=${JSON.stringify(expected.selectedTaskReps || null)}`);
  }
  if (manifest.configPath !== expected.configPath) {
    return fail('RESUME_CONFIG_PATH_MISMATCH', `manifest configPath=${manifest.configPath} current=${expected.configPath}`);
  }
  if (manifest.configSha256 !== expected.configSha256) {
    return fail('RESUME_CONFIG_CHANGED', 'matrix config content changed since manifest was written');
  }
  if (manifest.suitePath !== expected.suitePath) {
    return fail('RESUME_SUITE_PATH_MISMATCH', `manifest suitePath=${manifest.suitePath} current=${expected.suitePath}`);
  }
  if (manifest.suiteSha256 !== expected.suiteSha256) {
    return fail('RESUME_SUITE_CHANGED', 'suite content changed since manifest was written');
  }
  if (!manifest.runRoot || typeof manifest.runRoot !== 'string') {
    return fail('RESUME_INVALID_RUN_ROOT', 'manifest runRoot is missing or invalid');
  }
  return { ok: true };
}

function getTaskReps(task, config, opts) {
  return opts.reps ?? (config.taskReps && Number(config.taskReps[task.id]) > 0 ? Number(config.taskReps[task.id]) : null) ?? config.reps ?? 3;
}

export function isResumableRun(prev, {
  snapshotHash,
  preflightFingerprint,
  preflightFingerprintVersion = PREFLIGHT_FINGERPRINT_VERSION,
} = {}) {
  if (!prev || prev.ok !== true) return false;
  if (prev.snapshotHash !== snapshotHash) return false;
  if (preflightFingerprintVersion !== PREFLIGHT_FINGERPRINT_VERSION) return false;
  if (prev.preflightFingerprintVersion !== PREFLIGHT_FINGERPRINT_VERSION) return false;
  if (!preflightFingerprint || prev.preflightFingerprint !== preflightFingerprint) return false;
  if (isVerificationInvalid(prev.verification)) return false;
  if (!prev.verification || (prev.verification.status !== 'passed' && prev.verification.status !== 'failed')) {
    return false;
  }
  return true;
}

function spawnDshOfficialAsync({ dshBin, args, cwd, env, stdinText, timeoutMs }) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(dshBin, args, {
      cwd,
      env,
      shell: process.platform === 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          try { child.kill(); } catch {}
        }, timeoutMs)
      : null;

    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({ status: null, stdout, stderr, error: err.message, timedOut, wallSeconds: Number(((Date.now() - start) / 1000).toFixed(2)) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ status: code, stdout, stderr, error: null, timedOut, wallSeconds: Number(((Date.now() - start) / 1000).toFixed(2)) });
    });
    child.stdin.write(stdinText || '');
    child.stdin.end();
  });
}

function captureWorkspaceArtifacts(workspaceDir, artifactsDir) {
  try {
    if (fs.existsSync(path.join(workspaceDir, '.git'))) {
      const diff = gitSync(['diff'], { cwd: workspaceDir });
      const status = gitSync(['status', '--short'], { cwd: workspaceDir });
      fs.writeFileSync(path.join(artifactsDir, 'git-diff.patch'), diff, 'utf8');
      fs.writeFileSync(path.join(artifactsDir, 'git-status.txt'), status, 'utf8');
    }
  } catch {
    // Best-effort capture
  }
}

async function runCellReplicate({
  task,
  suite,
  builderSpec,
  consumerSpec,
  snapshotDir,
  snapshotMeta,
  baseDir,
  hiddenTestPatch,
  dshEnv,
  profileTemplate,
  repDir,
  rep,
  opts,
  pythonInfo = null,
  preflightFingerprint = null,
  preflightFingerprintVersion = PREFLIGHT_FINGERPRINT_VERSION,
}) {
  const workspaceDir = path.join(repDir, 'workspace');
  const tmpDir = path.join(repDir, 'tmp');
  const dshHomeDir = path.join(repDir, 'dsh-home');
  const artifactsDir = path.join(repDir, 'artifacts');

  fs.mkdirSync(tmpDir, { recursive: true });
  fs.mkdirSync(dshHomeDir, { recursive: true });
  fs.mkdirSync(artifactsDir, { recursive: true });

  if (opts.dryRun) {
    fs.mkdirSync(workspaceDir, { recursive: true });
    const consumerRes = applyConsumer({
      consumerSpec,
      workspaceDir,
      snapshotMeta,
      task,
      suite,
      writeWorkspace: false,
    });
    const promptPath = path.join(artifactsDir, 'task-prompt.txt');
    fs.writeFileSync(promptPath, consumerRes.promptText, 'utf8');
    const runRef = {
      taskId: task.id,
      repo: task.repo || null,
      tier: task.tier || null,
      fixTier: task.fixTier || null,
      builderId: builderSpec.id,
      consumerId: consumerSpec.id,
      profileName: consumerRes.profileName,
      rep,
      snapshotHash: snapshotMeta.snapshotHash,
      workspaceDir,
      tmpDir,
      dshHomeDir,
      dshSessionsRoot: path.join(dshHomeDir, 'sessions'),
      artifactsDir,
      promptPath,
      trace: null,
      goldFiles: task.goldFiles || [],
      testFiles: task.testFiles || [],
      requiredConstraints: task.requiredConstraints || [],
      verification: { status: 'skipped', reason: 'dry-run' },
      ok: true,
      dryRun: true,
    };
    fs.writeFileSync(path.join(artifactsDir, 'run-ref.json'), JSON.stringify(runRef, null, 2), 'utf8');
    return runRef;
  }

  const promptPath = path.join(artifactsDir, 'task-prompt.txt');
  const stdoutPath = path.join(artifactsDir, 'stdout.jsonl');
  const pythonTask = isPythonTask(task);
  const pytestShimDir = pythonTask
    ? ensurePytestShim({ dir: path.join(repDir, 'bin'), pythonPath: pythonInfo?.pythonPath })
    : null;
  // Setup, retries, and hidden verification all share one scrubbed local env
  // (same interpreter, PATH, PYTHONPATH, dependencies; no API key). The model
  // child env differs only by explicitly adding DEEPSEEK_API_KEY + DSH_HOME.
  const localEnv = pythonTask
    ? buildPythonChildEnv({ workspaceDir, python: pythonInfo, tmpDir, pytestShimDir })
    : buildScrubbedEnv({ tmpDir });
  const modelEnv = pythonTask
    ? buildPythonChildEnv({
        workspaceDir,
        python: pythonInfo,
        tmpDir,
        dshHome: dshHomeDir,
        proxy: opts.proxy,
        apiKey: process.env.DEEPSEEK_API_KEY,
        pytestShimDir,
      })
    : buildScrubbedEnv({
        dshHome: dshHomeDir,
        tmpDir,
        proxy: opts.proxy,
        apiKey: process.env.DEEPSEEK_API_KEY,
      });
  const setupTimeoutMs = (opts.setupTimeoutSec || 60) * 1000;
  const verificationTimeoutMs = (opts.verificationTimeoutSec || 180) * 1000;

  const prepareAttempt = (attempt) => {
    // Gate 3: Physical Zero-History Workspace (git archive -> single-commit repo)
    materializeZeroHistoryWorkspace({
      repoDir: baseDir,
      commitRef: task.baseCommitSha || task.baseCommit || suite.baseCommit,
      workspaceDir,
    });
    if (task.setupCommand) {
      const setup = runSetupCommand({
        workspaceDir,
        setupCommand: task.setupCommand,
        env: localEnv,
        pythonPath: pythonInfo?.pythonPath || null,
        timeoutMs: setupTimeoutMs,
        logPath: path.join(artifactsDir, `setup-attempt-${attempt}.log`),
      });
      if (!setup.ok) return { ok: false, setup };
    }
    // Materialize frozen column snapshot with SHA-256 tamper verification
    materializeSnapshot(snapshotDir, workspaceDir);
    // Apply consumer row rules without mutating frozen column memory
    const consumerRes = applyConsumer({
      consumerSpec,
      workspaceDir,
      snapshotMeta,
      task,
      suite,
      writeWorkspace: true,
    });
    fs.writeFileSync(promptPath, consumerRes.promptText, 'utf8');
    // Isolate per-rep DSH_HOME (empty sessions/storages, junctioned read-only node_modules)
    materializeRepDshHome({
      templateDshHome: profileTemplate.templateDshHome,
      profileName: profileTemplate.profileName,
      repDshHome: dshHomeDir,
    });
    return { ok: true, consumerRes };
  };

  // Gate 4: Execute official DSH directly in isolated workspace with retries for transient API outages
  const maxAttempts = 1 + Math.max(0, opts.retries || 0);
  let res = null;
  let attempts = 0;
  let setupFailure = null;
  let consumerRes = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt;
    if (attempt > 1) {
      // Back off before retrying transient API timeouts / transport disconnects
      await new Promise((r) => setTimeout(r, 5000 * (attempt - 1)));
    }
    const prep = prepareAttempt(attempt);
    if (!prep.ok) {
      setupFailure = prep.setup;
      break;
    }
    consumerRes = prep.consumerRes;
    const dshArgs = [
      '--profile', profileTemplate.profileName,
      '--patch', OFFLINE_PATCH_PATH,
      ...(consumerRes.extraPatches || []).flatMap((p) => ['--patch', path.resolve(p)]),
      '--permission-mode', consumerRes.permission,
      '--approval-policy', 'never',
      '--json',
      '-',
    ];
    res = await spawnDshOfficialAsync({
      dshBin: dshEnv.dshBin,
      args: dshArgs,
      cwd: workspaceDir,
      env: modelEnv,
      stdinText: consumerRes.promptText,
      timeoutMs: opts.timeoutSec * 1000,
    });
    if (res.status === 0 && !res.timedOut && !res.error) break;
  }

  if (setupFailure) {
    fs.writeFileSync(stdoutPath, '', 'utf8');
    fs.writeFileSync(path.join(artifactsDir, 'stderr.log'), setupFailure.reason || 'setup failed', 'utf8');
    const infraError = {
      class: 'setup_failed',
      reasonClass: setupFailure.reasonClass || 'setup_failed',
      reason: setupFailure.reason,
      logPath: setupFailure.logPath || null,
    };
    const verification = {
      status: 'setup_failed',
      exitCode: setupFailure.exitCode ?? null,
      appliedTestFiles: [],
      invalid: true,
      reasonClass: setupFailure.reasonClass || 'setup_failed',
      reason: setupFailure.reason,
      logPath: setupFailure.logPath || null,
    };
    fs.writeFileSync(path.join(artifactsDir, 'verification.json'), JSON.stringify(verification, null, 2), 'utf8');
    fs.writeFileSync(path.join(artifactsDir, 'result.json'), JSON.stringify({
      ok: false,
      exitCode: null,
      timedOut: Boolean(setupFailure.timedOut),
      attempts,
      error: null,
      infraError,
      sessionId: null,
      timings: { exit: 0 },
    }, null, 2), 'utf8');
    const runRef = {
      taskId: task.id,
      repo: task.repo || null,
      tier: task.tier || null,
      fixTier: task.fixTier || null,
      builderId: builderSpec.id,
      consumerId: consumerSpec.id,
      profileName: profileTemplate?.profileName || null,
      rep,
      snapshotHash: snapshotMeta.snapshotHash,
      workspaceDir,
      tmpDir,
      dshHomeDir,
      dshSessionsRoot: path.join(dshHomeDir, 'sessions'),
      artifactsDir,
      promptPath,
      sessionId: null,
      harness: 'dsh',
      trace: stdoutPath,
      goldFiles: task.goldFiles || [],
      testFiles: task.testFiles || [],
      requiredConstraints: task.requiredConstraints || [],
      verification,
      infraError,
      setup: setupFailure,
      attempts,
      python: pythonInfo?.pythonPath ? { path: pythonInfo.pythonPath, source: pythonInfo.source || null } : null,
      testCommand: task.testCommand || null,
      setupCommand: task.setupCommand || null,
      preflightFingerprint,
      preflightFingerprintVersion,
      ok: false,
    };
    fs.writeFileSync(path.join(artifactsDir, 'run-ref.json'), JSON.stringify(runRef, null, 2), 'utf8');
    return runRef;
  }

  fs.writeFileSync(stdoutPath, res.stdout || '', 'utf8');
  fs.writeFileSync(path.join(artifactsDir, 'stderr.log'), res.stderr || '', 'utf8');

  let sessionId = null;
  for (const line of (res.stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line);
      if (ev.type === 'session' && ev.sessionId) { sessionId = ev.sessionId; break; }
    } catch {}
  }

  const runOk = Boolean(res && res.status === 0 && !res.timedOut && !res.error);
  let infraError = null;
  if (!runOk) {
    if (res?.timedOut) {
      infraError = { class: 'timeout', reasonClass: 'timeout', reason: 'model harness command timed out' };
    } else if (res?.error) {
      infraError = { class: 'command_error', reasonClass: 'harness_spawn_error', reason: res.error };
    } else {
      infraError = { class: 'harness_error', reasonClass: 'harness_exit_nonzero', reason: `DSH exited with code ${res?.status}` };
    }
  }
  fs.writeFileSync(path.join(artifactsDir, 'result.json'), JSON.stringify({
    ok: runOk,
    exitCode: res.status,
    timedOut: res.timedOut,
    attempts,
    error: res.error,
    infraError,
    sessionId,
    timings: { exit: Math.round(res.wallSeconds * 1000) },
  }, null, 2), 'utf8');

  captureWorkspaceArtifacts(workspaceDir, artifactsDir);

  // Gate 5: Hidden regression test verification (local scrubbed env, no API key)
  let verification;
  if (!runOk) {
    verification = {
      status: res.timedOut ? 'timeout' : (res.error ? 'command_error' : 'harness_error'),
      exitCode: null,
      appliedTestFiles: [],
      invalid: true,
      reasonClass: infraError.reasonClass,
      reason: `hidden verification skipped because model harness run did not complete: ${infraError.reason}`,
    };
  } else if (!task.testCommand) {
    verification = {
      status: 'command_error',
      exitCode: null,
      appliedTestFiles: [],
      invalid: true,
      reasonClass: 'command_not_configured',
      reason: 'no testCommand configured',
    };
  } else if (!hiddenTestPatch || !String(hiddenTestPatch).trim()) {
    verification = {
      status: 'empty_patch',
      exitCode: null,
      appliedTestFiles: [],
      invalid: true,
      reasonClass: 'empty_patch',
      reason: 'empty hidden test patch',
    };
  } else {
    verification = verifyWorkspacePatch({
      workspaceDir,
      testPatch: hiddenTestPatch,
      testCommand: task.testCommand,
      testFiles: task.testFiles || [],
      env: localEnv,
      pythonPath: pythonInfo?.pythonPath || null,
      timeoutMs: verificationTimeoutMs,
      logPath: path.join(artifactsDir, 'verification.log'),
    });
  }

  fs.writeFileSync(path.join(artifactsDir, 'verification.json'), JSON.stringify(verification, null, 2), 'utf8');

  const runRef = {
    taskId: task.id,
    repo: task.repo || null,
    tier: task.tier || null,
    fixTier: task.fixTier || null,
    builderId: builderSpec.id,
    consumerId: consumerSpec.id,
    profileName: profileTemplate?.profileName || null,
    rep,
    snapshotHash: snapshotMeta.snapshotHash,
    workspaceDir,
    tmpDir,
    dshHomeDir,
    dshSessionsRoot: path.join(dshHomeDir, 'sessions'),
    artifactsDir,
    promptPath,
    sessionId,
    harness: 'dsh',
    trace: stdoutPath,
    goldFiles: task.goldFiles || [],
    testFiles: task.testFiles || [],
    requiredConstraints: task.requiredConstraints || [],
    verification,
    infraError,
    attempts,
    python: pythonInfo?.pythonPath ? { path: pythonInfo.pythonPath, source: pythonInfo.source || null } : null,
    testCommand: task.testCommand || null,
    setupCommand: task.setupCommand || null,
    preflightFingerprint,
    preflightFingerprintVersion,
    ok: runOk,
  };
  fs.writeFileSync(path.join(artifactsDir, 'run-ref.json'), JSON.stringify(runRef, null, 2), 'utf8');
  return runRef;
}

function buildDryRunPlaceholderSnapshot(builderSpec, repoMeta) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-dry-snap-'));
  try {
    let spec = builderSpec;
    if (builderSpec.kind === 'naive-agents-md' || builderSpec.kind === 'llm-agents-md') {
      spec = {
        ...builderSpec,
        kind: 'external-cmd',
        command: `node -e "require('fs').writeFileSync(require('path').join(process.env.BENCH_SNAPSHOT_DIR,'AGENTS.md'),'# dry-run ${builderSpec.kind} for ${repoMeta.repo}\\n')"`,
      };
    } else if (builderSpec.kind === 'lavatory-onboard' || (builderSpec.kind === 'lavatory-seed' && !builderSpec.seedDir)) {
      spec = { ...builderSpec, kind: 'lavatory-seed', autoInit: true };
    }
    return freezeSnapshot({
      builderSpec: spec,
      repoDir: dir,
      snapshotDir: path.join(dir, 'snap'),
      repoMeta,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.config) {
    process.stderr.write(
      'Usage: node bench/run-matrix.mjs --config <matrix.json> [--tasks id1,id2] [--builders b1,b2] [--consumers c1,c2] [--reps 3] [--work-dir <dir>] [--env-dir <dir>] [--proxy <url>] [--python <python>] [--preflight] [--dry-run] [--analyze]\n',
    );
    process.exit(1);
  }

  const pin = loadRuntimePin();
  const configPath = path.resolve(opts.config);
  const configRaw = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(configRaw);
  const suitePath = path.resolve(
    path.isAbsolute(config.suite)
      ? config.suite
      : path.resolve(path.dirname(configPath), config.suite),
  );
  const suiteRaw = fs.readFileSync(suitePath, 'utf8');
  const suite = JSON.parse(suiteRaw);

  const selectedTasks = (opts.tasks || config.tasks)
    ? suite.tasks.filter((t) => (opts.tasks || config.tasks).includes(t.id))
    : suite.tasks;
  const builders = (config.builders || []).filter((b) => !opts.builders || opts.builders.includes(b.id));
  const consumers = (config.consumers || [])
    .filter((c) => !opts.consumers || opts.consumers.includes(c.id))
    .map((consumerSpec) => {
      if (!Array.isArray(consumerSpec.plugins)) return consumerSpec;
      return {
        ...consumerSpec,
        plugins: consumerSpec.plugins.map((plugin) => {
          if (plugin && plugin.kind === 'local-pack' && plugin.repoDir && !path.isAbsolute(plugin.repoDir)) {
            return { ...plugin, repoDir: path.resolve(path.dirname(configPath), plugin.repoDir) };
          }
          return plugin;
        }),
      };
    });
  const reps = opts.reps ?? config.reps ?? 3;

  if (selectedTasks.length === 0 || builders.length === 0 || consumers.length === 0) {
    process.stderr.write('No matching tasks, builders, or consumers selected.\n');
    process.exit(1);
  }

  const selectedTaskReps = Object.fromEntries(
    selectedTasks.map((task) => [task.id, getTaskReps(task, config, opts)]),
  );
  const resumeExpected = {
    dryRun: opts.dryRun,
    preflightFingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
    taskIds: [...selectedTasks.map((t) => t.id)].sort(),
    builderIds: [...builders.map((b) => b.id)].sort(),
    consumerIds: [...consumers.map((c) => c.id)].sort(),
    selectedTaskReps,
    configPath,
    configSha256: sha256Text(configRaw),
    suitePath,
    suiteSha256: sha256Text(suiteRaw),
  };
  const resumedManifest = opts.resume && fs.existsSync(opts.resume)
    ? JSON.parse(fs.readFileSync(opts.resume, 'utf8'))
    : null;
  if (resumedManifest) {
    const resumeCheck = validateResumeManifest({ manifest: resumedManifest, expected: resumeExpected });
    if (!resumeCheck.ok) {
      process.stderr.write(`RESUME_REJECTED: ${resumeCheck.code}: ${resumeCheck.reason}\n`);
      process.exit(1);
    }
  }

  // No-model environment/task preflight: mandatory for every live run
  // (including --resume), and available standalone via --preflight.
  let preflightReport = null;
  if (opts.preflight || !opts.dryRun) {
    preflightReport = preflightTasks({
      suite,
      tasks: selectedTasks,
      python: opts.python || process.env.BENCH_PYTHON || null,
      workDir: opts.preflightWorkDir || path.join(opts.workDir, 'preflight'),
      cacheRepo: opts.cacheRepo || config.cacheRepo || null,
      timeoutMs: opts.verificationTimeoutSec * 1000,
      setupTimeoutMs: opts.setupTimeoutSec * 1000,
    });
    const preflightSummary = {
      ok: preflightReport.ok,
      fingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
      reportPath: preflightReport.reportPath,
      runRoot: preflightReport.runRoot,
      python: preflightReport.python,
      summary: preflightReport.summary,
      tasks: preflightReport.tasks.map((t) => ({
        taskId: t.taskId,
        issueNumber: t.issueNumber,
        ok: t.ok,
        status: t.status,
        reasonCode: t.reasonCode,
        reason: t.reason,
        fingerprint: t.fingerprint,
        fingerprintVersion: t.fingerprintVersion,
        logDir: t.logDir,
        command: t.command,
        setupCommand: t.setupCommand,
        phases: Object.fromEntries(
          Object.entries(t.phases || {}).map(([name, phase]) => [name, {
            status: phase.status,
            reasonClass: phase.reasonClass,
            exitCode: phase.exitCode,
            durationMs: phase.durationMs,
            logPath: phase.logPath,
            counts: phase.counts,
            failedTests: phase.failedTests,
          }]),
        ),
      })),
    };
    if (opts.preflight) {
      process.stdout.write(`${JSON.stringify(preflightSummary, null, 2)}\n`);
      process.exit(preflightReport.ok ? 0 : 1);
    }
    if (!preflightReport.ok) {
      process.stderr.write(
        `PREFLIGHT_FAIL: blocking matrix run; report=${preflightReport.reportPath}; failed=${preflightReport.tasks.filter((t) => !t.ok).map((t) => `${t.taskId}:${t.reasonCode || t.status}`).join(', ')}\n`,
      );
      process.stdout.write(`${JSON.stringify({ ...preflightSummary, blockedByPreflight: true }, null, 2)}\n`);
      process.exit(1);
    }
  }
  const preflightByTask = new Map((preflightReport?.tasks || []).map((t) => [t.taskId, t]));
  const pythonInfo = resolveBenchPython({ python: opts.python || process.env.BENCH_PYTHON || null });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runRoot = resumedManifest ? resumedManifest.runRoot : path.join(opts.workDir, suite.suiteId || 'matrix', stamp);
  fs.mkdirSync(runRoot, { recursive: true });

  // Gates 1 & 2 (live mode only): bootstrap endogenous official DSH + per-row profile + --dump-config preflight
  let dshEnv = null;
  const profileTemplates = new Map();
  if (!opts.dryRun) {
    dshEnv = bootstrapOfficialDsh({ envDir: opts.envDir, proxy: opts.proxy });
    for (const consumerSpec of consumers) {
      const profileName = consumerSpec.profileName || (consumerSpec.kind === 'dsh-plugin' ? `bench-${consumerSpec.id}` : 'bench-bare');
      const expectedPluginIds = consumerSpec.expectedPluginIds || [];
      const forbiddenPluginIds = consumerSpec.forbiddenPluginIds || (consumerSpec.kind === 'bare' || consumerSpec.kind === 'agents-md-auto' ? ['mcp-agent-lavatory', 'mcp-agent-lavatory-mcp'] : []);
      const conditionalIds = consumerSpec.conditionalDisabledWhenAbsentIds || (profileName === 'bench-lav-local' ? ['mcp-agent-lavatory-mcp'] : []);
      const existingDshHome = path.join(dshEnv.envDir, 'profile-templates', profileName);
      let tpl = null;

      // Reuse already-prepared profile template if preflight passes (unless --force-profiles)
      if (!opts.forceProfiles && fs.existsSync(path.join(existingDshHome, 'profiles', profileName))) {
        try {
          preflightProfile({
            env: dshEnv,
            profileName,
            dshHome: existingDshHome,
            expectedPluginIds,
            forbiddenPluginIds,
            conditionalDisabledWhenAbsentIds: conditionalIds,
            extraPatches: consumerSpec.extraPatches || [],
          });
          tpl = {
            profileName,
            templateDshHome: existingDshHome,
            profileDir: path.join(existingDshHome, 'profiles', profileName),
          };
        } catch {
          tpl = null;
        }
      }

      if (!tpl) {
        tpl = prepareProfileTemplate({
          env: dshEnv,
          profileName,
          plugins: consumerSpec.plugins || [],
          proxy: opts.proxy,
          force: opts.forceProfiles,
        });
        preflightProfile({
          env: dshEnv,
          profileName,
          dshHome: tpl.templateDshHome,
          expectedPluginIds,
          forbiddenPluginIds,
          conditionalDisabledWhenAbsentIds: conditionalIds,
          extraPatches: consumerSpec.extraPatches || [],
        });
      }
      profileTemplates.set(consumerSpec.id, tpl);
    }
  }

  // Ensure bench-bare template exists if any builder requires endogenous DSH (llm-agents-md / lavatory-onboard)
  let bareBuilderTpl = profileTemplates.get('bare') || null;
  if (!opts.dryRun && !bareBuilderTpl && builders.some((b) => b.kind === 'llm-agents-md' || b.kind === 'lavatory-onboard')) {
    const existingBare = path.join(dshEnv.envDir, 'profile-templates', 'bench-bare');
    if (fs.existsSync(path.join(existingBare, 'profiles', 'bench-bare'))) {
      bareBuilderTpl = { profileName: 'bench-bare', templateDshHome: existingBare, profileDir: path.join(existingBare, 'profiles', 'bench-bare') };
    } else {
      bareBuilderTpl = prepareProfileTemplate({ env: dshEnv, profileName: 'bench-bare', plugins: [], proxy: opts.proxy });
    }
  }

  // Phase A: Freeze immutable column snapshots ONCE per (repo, baseCommit, builder) — or reuse exact frozen snapshot on --resume
  const snapshotCache = new Map();
  const baseRepoCache = new Map();
  const snapshotManifest = resumedManifest ? { ...(resumedManifest.snapshots || {}) } : {};

  for (const task of selectedTasks) {
    const repoUrl = task.repoUrl || suite.repoUrl;
    const baseCommitSha = task.baseCommitSha || task.baseCommit || suite.baseCommit;
    const repoKey = `${repoSlug(repoUrl)}@${String(baseCommitSha || 'head').slice(0, 8)}`;

    if (!opts.dryRun && !baseRepoCache.has(repoKey)) {
      const cacheDir = path.join(opts.workDir, 'cache', repoKey);
      baseRepoCache.set(repoKey, ensureBaseRepoCheckout(repoUrl, baseCommitSha, cacheDir, opts.proxy, opts.cacheRepo || config.cacheRepo));
    }

    for (const builderSpec of builders) {
      const snapKey = `${repoKey}::${builderSpec.id}`;
      if (snapshotCache.has(snapKey)) continue;
      const snapshotDir = path.join(runRoot, 'snapshots', repoKey, builderSpec.id);
      const repoMeta = { repo: task.repo || repoSlug(repoUrl), repoUrl, baseCommitSha };
      let meta;
      if (resumedManifest && snapshotManifest[snapKey] && fs.existsSync(path.join(snapshotDir, 'snapshot.json'))) {
        meta = JSON.parse(fs.readFileSync(path.join(snapshotDir, 'snapshot.json'), 'utf8'));
      } else if (opts.dryRun) {
        meta = buildDryRunPlaceholderSnapshot(builderSpec, repoMeta);
        fs.mkdirSync(snapshotDir, { recursive: true });
        fs.writeFileSync(path.join(snapshotDir, 'snapshot.json'), JSON.stringify(meta, null, 2), 'utf8');
      } else {
        meta = freezeSnapshot({
          builderSpec,
          repoDir: baseRepoCache.get(repoKey),
          snapshotDir,
          repoMeta,
          suite,
          dshEnv,
          bareProfileTemplate: bareBuilderTpl,
        });
      }
      snapshotCache.set(snapKey, { snapshotDir, meta });
      snapshotManifest[snapKey] = {
        builderId: builderSpec.id,
        repo: repoMeta.repo,
        baseCommitSha,
        snapshotHash: meta.snapshotHash,
        fileCount: meta.fileCount,
        totalBytes: meta.totalBytes,
        buildCostUSD: meta.buildCostUSD ?? builderSpec.buildCostUSD ?? 0,
        buildTokens: meta.buildTokens ?? builderSpec.buildTokens ?? 0,
        snapshotDir,
      };
    }
  }

  // Phase B: Run each valid cell with `reps` independent PARALLEL DSH instances via Promise.all
  const existingRunsByKey = new Map();
  if (resumedManifest && Array.isArray(resumedManifest.runs)) {
    for (const prev of resumedManifest.runs) {
      existingRunsByKey.set(`${prev.taskId}::${prev.builderId}::${prev.consumerId}::${prev.rep}`, prev);
    }
  }
  const runs = [];
  const cellsPlan = [];

  const manifestPath = path.join(runRoot, 'matrix-manifest.json');
  const writeManifest = () => {
    const manifestObj = {
      title: config.title || `${suite.title || suite.suiteId} — 2D Matrix`,
      suiteId: suite.suiteId,
      dshVersion: dshEnv ? dshEnv.version : pin.version,
      pricingUSDPerMTok: pin.pricingUSDPerMTok,
      configPath,
      configSha256: resumeExpected.configSha256,
      suitePath,
      suiteSha256: resumeExpected.suiteSha256,
      fingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
      preflightFingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
      taskIds: resumeExpected.taskIds,
      builderIds: resumeExpected.builderIds,
      consumerIds: resumeExpected.consumerIds,
      selectedTaskReps: resumeExpected.selectedTaskReps,
      runRoot,
      dryRun: opts.dryRun,
      reps,
      taskReps: config.taskReps || null,
      parallelPerCell: reps,
      preflight: preflightReport
        ? {
            fingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
            ok: preflightReport.ok,
            reportPath: preflightReport.reportPath,
            runRoot: preflightReport.runRoot,
            generatedAt: preflightReport.generatedAt,
            python: preflightReport.python,
            tasks: Object.fromEntries(
              preflightReport.tasks.map((t) => [t.taskId, {
                ok: t.ok,
                status: t.status,
                reasonCode: t.reasonCode,
                fingerprint: t.fingerprint,
                logDir: t.logDir,
              }]),
            ),
          }
        : null,
      builders: builders.map((b) => ({
        id: b.id,
        label: b.label || b.id,
        kind: b.kind,
        version: b.version || null,
        buildCostUSD: b.buildCostUSD ?? 0,
        buildTokens: b.buildTokens ?? 0,
      })),
      consumers: consumers.map((c) => ({
        id: c.id,
        label: c.label || c.id,
        kind: c.kind,
        version: c.version || null,
        profileName: c.profileName || null,
      })),
      snapshots: snapshotManifest,
      cells: cellsPlan,
      runs,
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifestObj, null, 2), 'utf8');
    return manifestObj;
  };

  const pendingRepJobs = [];
  const consumerPluginDigestCache = new Map(
    consumers.map((consumerSpec) => [
      consumerSpec.id,
      localPluginContentFingerprint(consumerSpec, { configPath }),
    ]),
  );
  for (const task of selectedTasks) {
    const repoUrl = task.repoUrl || suite.repoUrl;
    const baseCommitSha = task.baseCommitSha || task.baseCommit || suite.baseCommit;
    const repoKey = `${repoSlug(repoUrl)}@${String(baseCommitSha || 'head').slice(0, 8)}`;
    const baseDir = baseRepoCache.get(repoKey) || null;
    const taskReps = getTaskReps(task, config, opts);
    const taskPreflightFingerprint = preflightByTask.get(task.id)?.fingerprint || null;
    const hiddenTestPatch = !opts.dryRun && baseDir && task.mergeCommitSha && task.testFiles?.length
      ? extractHiddenTestPatch({ repoDir: baseDir, baseCommitSha, mergeCommitSha: task.mergeCommitSha, testFiles: task.testFiles })
      : '';

    for (const builderSpec of builders) {
      const { snapshotDir, meta: snapshotMeta } = snapshotCache.get(`${repoKey}::${builderSpec.id}`);
      for (const consumerSpec of consumers) {
        if (!isCellAllowed(builderSpec, consumerSpec, config.cells)) continue;
        const cellId = `${builderSpec.id}::${consumerSpec.id}`;
        const forceRerunCell = opts.rerunCells ? opts.rerunCells.has(cellId) || opts.rerunCells.has(`${task.id}::${cellId}`) : false;
        const runPreflightFingerprint = computeExecutionFingerprint({
          taskPreflightFingerprint,
          consumerSpec,
          configPath,
          preflightFingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
          localPluginDigests: consumerPluginDigestCache.get(consumerSpec.id),
        });
        cellsPlan.push({
          taskId: task.id,
          builderId: builderSpec.id,
          consumerId: consumerSpec.id,
          snapshotHash: snapshotMeta.snapshotHash,
          reps: taskReps,
        });
        for (let rep = 1; rep <= taskReps; rep += 1) {
          const prevKey = `${task.id}::${builderSpec.id}::${consumerSpec.id}::${rep}`;
          const prev = existingRunsByKey.get(prevKey);
          if (resumedManifest && !forceRerunCell && isResumableRun(prev, {
            snapshotHash: snapshotMeta.snapshotHash,
            preflightFingerprint: runPreflightFingerprint,
            preflightFingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
          })) {
            runs.push(prev);
            continue;
          }
          pendingRepJobs.push({
            task,
            builderSpec,
            consumerSpec,
            baseDir,
            hiddenTestPatch,
            snapshotDir,
            snapshotMeta,
            rep,
            preflightFingerprint: runPreflightFingerprint,
          });
        }
      }
    }
  }

  let nextJobIdx = 0;
  let completedReps = 0;
  const totalPending = pendingRepJobs.length;
  const effectiveRepConcurrency = opts.explicitRepConcurrency
    ? opts.repConcurrency
    : (opts.cellConcurrency ? opts.cellConcurrency * reps : opts.repConcurrency);
  const concurrency = Math.max(1, Math.min(effectiveRepConcurrency || 12, totalPending || 1));

  if (!opts.dryRun && totalPending > 0) {
    process.stderr.write(
      `[pool] running ${totalPending} pending reps (reused ${runs.length}) at rep-concurrency=${concurrency}\n`,
    );
  }

  const runWorker = async () => {
    while (true) {
      const idx = nextJobIdx;
      if (idx >= totalPending) break;
      nextJobIdx += 1;
      const job = pendingRepJobs[idx];
      const repStart = Date.now();
      const repDir = path.join(runRoot, 'cells', job.task.id, `${job.builderSpec.id}__${job.consumerSpec.id}`, `rep-${job.rep}`);
      const res = await runCellReplicate({
        task: job.task,
        suite,
        builderSpec: job.builderSpec,
        consumerSpec: job.consumerSpec,
        snapshotDir: job.snapshotDir,
        snapshotMeta: job.snapshotMeta,
        baseDir: job.baseDir,
        hiddenTestPatch: job.hiddenTestPatch,
        dshEnv,
        profileTemplate: profileTemplates.get(job.consumerSpec.id) || null,
        repDir,
        rep: job.rep,
        opts,
        pythonInfo,
        preflightFingerprint: job.preflightFingerprint,
        preflightFingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
      });
      runs.push(res);
      completedReps += 1;
      writeManifest();
      if (!opts.dryRun) {
        const elapsedSec = ((Date.now() - repStart) / 1000).toFixed(1);
        process.stderr.write(
          `[rep ${completedReps}/${totalPending}] ${job.task.id} | ${job.builderSpec.id} x ${job.consumerSpec.id} #${job.rep} => ok=${res.ok} ver=${res.verification?.status || 'n/a'} (${elapsedSec}s)\n`,
        );
      }
    }
  };

  if (totalPending > 0) {
    await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  }

  const manifest = writeManifest();

  if (opts.analyze && !opts.dryRun) {
    const report = aggregateMatrix(manifest, {
      title: manifest.title,
      pricingUSDPerMTok: pin.pricingUSDPerMTok,
    });
    fs.writeFileSync(path.join(runRoot, 'matrix-report.json'), JSON.stringify(report, null, 2), 'utf8');
    fs.writeFileSync(path.join(runRoot, 'matrix-report.md'), formatMatrixMarkdown(report), 'utf8');
    fs.writeFileSync(path.join(runRoot, 'matrix-report.html'), renderMatrixHtml(report), 'utf8');
  }

  process.stdout.write(`${JSON.stringify({
    ok: true,
    dryRun: opts.dryRun,
    dshVersion: manifest.dshVersion,
    manifestPath,
    cellCount: cellsPlan.length,
    runCount: runs.length,
    repsPerCell: reps,
  }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
