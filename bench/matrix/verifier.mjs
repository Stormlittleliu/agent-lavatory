#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  BENCH_TEMP_ROOT,
  DEFAULT_MIRRORS_DIR,
  buildPythonChildEnv,
  collectPythonRuntimeInfo,
  ensurePytestShim,
  isPythonTask,
  materializeZeroHistoryWorkspace,
  normalizePythonCommand,
  probePythonEnvironment,
  resolveBenchPython,
  resolveRepoMirror,
  runShellCommand,
} from '../env/python-env.mjs';
import { buildScrubbedEnv } from '../env/dsh-env.mjs';

const VALID_VERIFICATION_STATUSES = new Set(['passed', 'failed']);
export const PREFLIGHT_FINGERPRINT_VERSION = 2;
const INFRA_REASON_CLASSES = new Set([
  'collection_error',
  'missing_dependency',
  'timeout',
  'invalid_failure_summary',
  'pytest_error_in_summary',
  'command_not_found',
  'command_not_configured',
  'setup_failed',
  'apply_failed',
  'empty_patch',
  'spawn_error',
  'no_tests_collected',
  'missing_workspace',
  'python_not_found',
  'env_error',
  'harness_error',
]);
export function isVerificationInvalid(verification) {
  if (!verification) return false;
  if (verification.invalid === true) return true;
  if (verification.status === 'skipped') {
    return verification.reason !== 'dry-run';
  }
  if (!verification.status) return false;
  if (VALID_VERIFICATION_STATUSES.has(verification.status)) {
    if (verification.reasonClass && INFRA_REASON_CLASSES.has(verification.reasonClass)) return true;
    if (verification.status === 'failed') {
      const exitCode = Number(verification.exitCode);
      if ([2, 3, 4, 5].includes(exitCode)) return true;
      if (verification.counts) {
        const failed = Number(verification.counts.failed || 0);
        const errors = Number(verification.counts.errors || 0);
        if (errors > 0 || failed <= 0) return true;
      }
    }
    if (verification.status === 'passed' && verification.counts && Number(verification.counts.errors || 0) > 0) {
      return true;
    }
    return false;
  }
  // Any non-valid status (including future fine-grained infra failures) is invalid.
  return true;
}

export function extractHiddenTestPatch({ repoDir, baseCommitSha, mergeCommitSha, testFiles = [] }) {
  if (!repoDir || !baseCommitSha || !mergeCommitSha || !Array.isArray(testFiles) || testFiles.length === 0) {
    return '';
  }
  try {
    return execFileSync(
      'git',
      ['diff', '--binary', baseCommitSha, mergeCommitSha, '--', ...testFiles],
      {
        cwd: repoDir,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
  } catch {
    return '';
  }
}

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;]*m/g, '');
}

export function parsePytestSummary(output) {
  const clean = stripAnsi(output);
  const counts = {
    passed: 0,
    failed: 0,
    errors: 0,
    skipped: 0,
    xfailed: 0,
    xpassed: 0,
    deselected: 0,
    warnings: 0,
  };
  const lines = clean.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const summaryLineRe = /^(?:=+\s*)?(?:(?:\d+\s+(?:passed|failed|errors?|skipped|xfailed|xpassed|deselected|warnings?)(?:\s*,\s*)?)+)\s*in\s+\d+(?:\.\d+)?s(?:\s*\([^)]*\))?\s*(?:=+)?$/;
  let summaryLine = '';
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (summaryLineRe.test(lines[i])) {
      summaryLine = lines[i];
      break;
    }
  }
  const countRe = /(\d+)\s+(passed|failed|errors?|skipped|xfailed|xpassed|deselected|warnings?)\b/g;
  let m;
  while ((m = countRe.exec(summaryLine)) !== null) {
    let key = m[2].toLowerCase();
    if (key === 'error' || key === 'errors') key = 'errors';
    if (key === 'warning' || key === 'warnings') key = 'warnings';
    counts[key] = Number(m[1]);
  }
  const summaryIdx = clean.lastIndexOf('short test summary info');
  const summaryText = summaryIdx >= 0 ? clean.slice(summaryIdx) : clean;
  const failedTests = [];
  const seen = new Set();
  const failRe = /^[ \t]*(?:FAILED|ERROR)[ \t]+(\S+)/gm;
  while ((m = failRe.exec(summaryText)) !== null) {
    const nodeId = m[1].replace(/[),]+$/, '');
    if (!nodeId || seen.has(nodeId)) continue;
    seen.add(nodeId);
    failedTests.push(nodeId);
  }
  const total = counts.passed + counts.failed + counts.errors + counts.skipped + counts.xfailed + counts.xpassed;
  const noTestsRan = /\bno tests ran\b/i.test(clean) || /\bcollected 0 items?\b/i.test(clean);
  return { ...counts, total, failedTests, noTestsRan };
}

export function classifyTestExecution(result, { testFiles = [] } = {}) {
  const stdout = result?.stdout || '';
  const stderr = result?.stderr || '';
  const combined = `${stdout}\n${stderr}`;
  const clean = stripAnsi(combined);
  const counts = parsePytestSummary(clean);
  const tail = (stderr.trim() || stdout.trim() || result?.errorMessage || '').slice(-1200);
  const base = {
    exitCode: result?.status ?? null,
    timedOut: Boolean(result?.timedOut),
    durationMs: result?.durationMs ?? null,
    counts,
    failedTests: counts.failedTests,
    declaredTestCommand: result?.declaredTestCommand || null,
    logPath: result?.logPath || null,
  };
  const invalid = (status, reasonClass, reason) => ({
    ...base,
    status,
    reasonClass: reasonClass || status,
    invalid: true,
    reason: reason || tail || status,
  });
  if (result?.timedOut) return invalid('timeout', 'timeout', 'test command timed out');
  if (result?.error) {
    const errText = String(result.errorMessage || result.error);
    if (/ENOBUFS|maxBuffer/i.test(errText)) return invalid('output_limit', 'output_limit', errText);
    if (/ETIMEDOUT/i.test(errText)) return invalid('timeout', 'timeout', errText);
    if (/ENOENT|not found|not recognized/i.test(errText)) return invalid('command_error', 'command_not_found', errText);
    return invalid('command_error', 'spawn_error', errText);
  }
  if (result?.status === null || result?.status === undefined) {
    return invalid('crashed', 'no_exit_status', result?.signal ? `terminated by signal ${result.signal}` : 'no exit status');
  }
  const code = Number(result.status);
  const hasSummary = counts.total > 0;
  const missingDep = /(?:ModuleNotFoundError|No module named|Cannot find module|MODULE_NOT_FOUND|ImportError: No module named)\b/i.test(clean);
  const declaredCmd = String(result?.declaredTestCommand || result?.command || '');
  const pytestContext = /\b(?:pytest|py\.test)\b/i.test(declaredCmd)
    || /\btest session starts\b|\bshort test summary info\b/i.test(clean)
    || /\b\d+\s+(?:passed|failed|errors?|skipped|xfailed|xpassed)\b.*\bin\s+\d+(?:\.\d+)?s\b/i.test(clean);
  if (code === 0) {
    if (counts.errors > 0) return invalid('collection_error', 'pytest_error_in_summary', tail);
    if (counts.noTestsRan) return invalid('no_tests_collected', 'no_tests_collected', 'pytest reported no tests ran');
    return {
      ...base,
      status: 'passed',
      reasonClass: null,
      invalid: false,
      reason: null,
    };
  }
  if (code === 1) {
    if (pytestContext) {
      if (!hasSummary) {
        if (missingDep) return invalid('env_error', 'missing_dependency', tail);
        if (/(?:is not recognized as|不是内部或外部命令|系统找不到指定的(?:路径|文件)|system cannot find the (?:path|file) specified|command not found|ENOENT|No such file or directory)/i.test(clean)) {
          return invalid('command_error', 'command_not_found', tail);
        }
        if (/\bInterrupted\b|\berror during collection\b/i.test(clean)) {
          return invalid('collection_error', 'collection_error', tail);
        }
        return invalid('invalid_failure', 'invalid_failure_summary', tail || 'pytest exited 1 without a failure summary');
      }
      if (counts.errors > 0) {
        return invalid('collection_error', 'pytest_error_in_summary', tail);
      }
      if (counts.failed <= 0) {
        return invalid('invalid_failure', 'invalid_failure_summary', tail || 'pytest exited 1 without failed tests');
      }
      return {
        ...base,
        status: 'failed',
        reasonClass: 'test_failure',
        invalid: false,
        reason: tail || 'pytest reported failed tests',
      };
    }
    if (!hasSummary) {
      if (missingDep) return invalid('env_error', 'missing_dependency', tail);
      if (/(?:is not recognized as|不是内部或外部命令|系统找不到指定的(?:路径|文件)|system cannot find the (?:path|file) specified|command not found|ENOENT|No such file or directory)/i.test(clean)) {
        return invalid('command_error', 'command_not_found', tail);
      }
      if (counts.noTestsRan) return invalid('no_tests_collected', 'no_tests_collected', tail);
    }
    if (counts.errors > 0) {
      return invalid('collection_error', 'collection_error', tail);
    }
    return {
      ...base,
      status: 'failed',
      reasonClass: 'test_failure',
      invalid: false,
      reason: tail || 'test command failed',
    };
  }
  if (code === 2) {
    if (missingDep) return invalid('env_error', 'missing_dependency', tail);
    return invalid('collection_error', 'collection_error', tail || 'pytest collection interrupted');
  }
  if (code === 3) {
    if (missingDep) return invalid('env_error', 'missing_dependency', tail);
    return invalid('internal_error', 'pytest_internal_error', tail);
  }
  if (code === 4) {
    if (missingDep) return invalid('env_error', 'missing_dependency', tail);
    return invalid('usage_error', 'pytest_usage_error', tail);
  }
  if (code === 5) {
    return invalid('no_tests_collected', 'no_tests_collected', tail || 'no tests collected');
  }
  if (code === 124) return invalid('timeout', 'timeout', tail || 'timeout exit code');
  if (code === 127 || code === 9009) return invalid('command_error', 'command_not_found', tail);
  if (missingDep && !hasSummary) return invalid('env_error', 'missing_dependency', tail);
  return {
    ...base,
    status: 'failed',
    reasonClass: 'non_pytest_failure',
    invalid: false,
    reason: tail || `command exited with code ${code}`,
  };
}

function formatCommandLog({ phase, command, cwd, result }) {
  return [
    `# phase: ${phase}`,
    `# command: ${command}`,
    `# cwd: ${cwd}`,
    `# exitCode: ${result.status ?? 'null'}`,
    `# timedOut: ${Boolean(result.timedOut)}`,
    `# durationMs: ${result.durationMs ?? 'null'}`,
    '',
    '--- stdout ---',
    result.stdout || '',
    '--- stderr ---',
    result.stderr || '',
    '',
  ].join('\n');
}

function writeLogFile(logPath, text) {
  if (!logPath) return null;
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.writeFileSync(logPath, text, 'utf8');
  return logPath;
}

export function applyGitPatch({ workspaceDir, patchText, patchName = '.lav-apply.patch' }) {
  if (!patchText || !String(patchText).trim()) {
    return { ok: false, status: 'empty_patch', reasonClass: 'empty_patch', reason: 'empty patch' };
  }
  const patchPath = path.join(workspaceDir, patchName);
  try {
    fs.writeFileSync(patchPath, patchText, 'utf8');
    execFileSync('git', ['apply', '--whitespace=nowarn', patchPath], {
      cwd: workspaceDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, status: 'applied', reasonClass: null, reason: null };
  } catch (err) {
    return {
      ok: false,
      status: 'apply_failed',
      reasonClass: 'apply_failed',
      exitCode: err.status ?? 1,
      reason: (err.stderr || err.stdout || err.message || '').toString().slice(0, 800),
    };
  } finally {
    try { fs.rmSync(patchPath, { force: true }); } catch {}
  }
}

export function runSetupCommand({
  workspaceDir,
  setupCommand,
  env,
  pythonPath = null,
  timeoutMs = 60000,
  logPath = null,
  cwd = null,
} = {}) {
  if (!setupCommand || !String(setupCommand).trim()) {
    return {
      ok: true,
      status: 'ok',
      invalid: false,
      reasonClass: null,
      reason: null,
      declaredCommand: setupCommand || null,
      command: null,
      exitCode: 0,
      timedOut: false,
      durationMs: 0,
      logPath: null,
    };
  }
  const runCwd = cwd || workspaceDir || process.cwd();
  const command = normalizePythonCommand(setupCommand, pythonPath);
  const result = runShellCommand(command, {
    cwd: runCwd,
    env: env || process.env,
    timeoutMs,
  });
  const log = writeLogFile(logPath, formatCommandLog({ phase: 'setup', command, cwd: runCwd, result }));
  const output = `${result.stdout}\n${result.stderr}`;
  if (result.timedOut) {
    return {
      ok: false,
      status: 'setup_failed',
      invalid: true,
      reasonClass: 'timeout',
      reason: 'setup command timed out',
      declaredCommand: setupCommand,
      command,
      exitCode: result.status,
      timedOut: true,
      durationMs: result.durationMs,
      logPath: log,
      stdoutTail: result.stdout.slice(-400),
      stderrTail: result.stderr.slice(-400),
    };
  }
  if (result.error || result.status !== 0) {
    const missingDep = /(?:ModuleNotFoundError|No module named|ImportError: No module named)\b/i.test(output);
    return {
      ok: false,
      status: 'setup_failed',
      invalid: true,
      reasonClass: missingDep ? 'missing_dependency' : (result.error ? 'command_error' : 'setup_exit_nonzero'),
      reason: (result.stderr || result.stdout || result.errorMessage || `exit=${result.status}`).toString().trim().slice(-800),
      declaredCommand: setupCommand,
      command,
      exitCode: result.status,
      timedOut: false,
      durationMs: result.durationMs,
      logPath: log,
    };
  }
  return {
    ok: true,
    status: 'ok',
    invalid: false,
    reasonClass: null,
    reason: null,
    declaredCommand: setupCommand,
    command,
    exitCode: 0,
    timedOut: false,
    durationMs: result.durationMs,
    logPath: log,
  };
}

export function verifyWorkspacePatch({
  workspaceDir,
  testPatch,
  testCommand = null,
  testFiles = [],
  timeoutMs = 180000,
  env = undefined,
  pythonPath = null,
  logPath = null,
  applyTestPatch = true,
} = {}) {
  if (!workspaceDir || !fs.existsSync(workspaceDir)) {
    return {
      status: 'env_error',
      exitCode: null,
      appliedTestFiles: [],
      reasonClass: 'missing_workspace',
      reason: 'missing workspaceDir',
      invalid: true,
    };
  }
  if (applyTestPatch) {
    if (!testPatch || !String(testPatch).trim()) {
      return {
        status: 'empty_patch',
        exitCode: null,
        appliedTestFiles: [],
        reasonClass: 'empty_patch',
        reason: 'empty hidden test patch',
        invalid: true,
      };
    }
    // Revert any agent edits to official regression test files individually so
    // a newly-added hidden test file does not prevent reverting the others.
    if (Array.isArray(testFiles) && testFiles.length > 0 && fs.existsSync(path.join(workspaceDir, '.git'))) {
      for (const file of testFiles) {
        try {
          execFileSync('git', ['checkout', 'HEAD', '--', file], {
            cwd: workspaceDir,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch {
          // Test file may not exist at base commit (newly added official test).
        }
      }
    }
    const patchApplied = applyGitPatch({
      workspaceDir,
      patchText: testPatch,
      patchName: '.lav-hidden-test.patch',
    });
    if (!patchApplied.ok) {
      return {
        status: 'apply_failed',
        exitCode: patchApplied.exitCode ?? 1,
        appliedTestFiles: [],
        reasonClass: 'apply_failed',
        reason: patchApplied.reason,
        invalid: true,
      };
    }
  }
  if (!testCommand || !String(testCommand).trim()) {
    return {
      status: 'command_error',
      exitCode: null,
      appliedTestFiles: testFiles,
      reasonClass: 'command_not_configured',
      reason: 'no testCommand configured',
      invalid: true,
    };
  }
  const command = normalizePythonCommand(testCommand, pythonPath);
  const result = runShellCommand(command, {
    cwd: workspaceDir,
    env: env || process.env,
    timeoutMs,
  });
  const log = writeLogFile(logPath, formatCommandLog({ phase: 'test', command, cwd: workspaceDir, result }));
  const classified = classifyTestExecution(
    {
      ...result,
      declaredTestCommand: testCommand,
      logPath: log,
    },
    { testFiles },
  );
  return {
    ...classified,
    appliedTestFiles: testFiles,
    command,
    declaredTestCommand: testCommand,
    logPath: log,
  };
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function safeId(id) {
  return String(id || 'task').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80) || 'task';
}

export function computePreflightFingerprint({
  task,
  baseCommitSha,
  mergeCommitSha,
  testFiles = [],
  goldFiles = [],
  testPatch = '',
  fixPatch = '',
  pythonPath = null,
  pythonRuntime = null,
} = {}) {
  const runtimeForFingerprint = pythonRuntime
    ? {
        ok: Boolean(pythonRuntime.ok),
        version: pythonRuntime.version || null,
        versionFull: pythonRuntime.versionFull || null,
        implementation: pythonRuntime.implementation || null,
        distributions: pythonRuntime.distributions || null,
        error: pythonRuntime.error || null,
      }
    : null;
  return sha256(JSON.stringify({
    schema: 'lav-bench/preflight-task/v2',
    fingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
    taskId: task?.id || null,
    issueNumber: task?.issueNumber ?? null,
    baseCommitSha,
    mergeCommitSha,
    testFiles: [...testFiles].sort(),
    goldFiles: [...goldFiles].sort(),
    testCommand: task?.testCommand || null,
    setupCommand: task?.setupCommand || null,
    language: task?.language || null,
    pythonPath,
    pythonRuntime: runtimeForFingerprint,
    testPatchSha256: sha256(testPatch),
    fixPatchSha256: sha256(fixPatch),
    envFlags: {
      PYTHONPATH: 'workspace;workspace/src',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONUTF8: '1',
      PYTHONNOUSERSITE: '1',
      includeApiKey: false,
    },
  }));
}

function phaseResultSummary(result) {
  return {
    status: result.status,
    reasonClass: result.reasonClass || null,
    reason: result.reason ? String(result.reason).slice(0, 800) : null,
    invalid: Boolean(result.invalid),
    exitCode: result.exitCode ?? null,
    timedOut: Boolean(result.timedOut),
    durationMs: result.durationMs ?? null,
    command: result.command || null,
    declaredTestCommand: result.declaredTestCommand || null,
    logPath: result.logPath || null,
    counts: result.counts || null,
    failedTests: result.failedTests || [],
    appliedTestFiles: result.appliedTestFiles || undefined,
  };
}

export function preflightTask({
  task,
  suite = {},
  repoDir,
  python = undefined,
  pythonRuntime = null,
  workRoot,
  timeoutMs = 180000,
  setupTimeoutMs = 60000,
} = {}) {
  fs.mkdirSync(workRoot, { recursive: true });
  const taskRoot = fs.mkdtempSync(path.join(workRoot, `${safeId(task?.id)}-`));
  const baseCommitSha = task?.baseCommitSha || task?.baseCommit || suite.baseCommit || null;
  const mergeCommitSha = task?.mergeCommitSha || null;
  const testFiles = Array.isArray(task?.testFiles) ? task.testFiles : [];
  const goldFiles = Array.isArray(task?.goldFiles) ? task.goldFiles : [];
  const pyTask = isPythonTask(task);
  const pythonResolution = python && typeof python === 'object'
    ? python
    : resolveBenchPython({ python });
  const pythonPath = pythonResolution?.pythonPath || null;
  const resolvedTestCommand = normalizePythonCommand(task?.testCommand || '', pythonPath);
  const resolvedSetupCommand = task?.setupCommand
    ? normalizePythonCommand(task.setupCommand, pythonPath)
    : null;

  let testPatch = '';
  let fixPatch = '';
  if (repoDir && baseCommitSha && mergeCommitSha) {
    testPatch = extractHiddenTestPatch({ repoDir, baseCommitSha, mergeCommitSha, testFiles });
    fixPatch = extractHiddenTestPatch({ repoDir, baseCommitSha, mergeCommitSha, testFiles: goldFiles });
  }
  const resolvedRuntime = pyTask
    ? (pythonRuntime && pythonRuntime.pythonPath === pythonPath
        ? pythonRuntime
        : collectPythonRuntimeInfo(pythonResolution))
    : null;
  const fingerprint = computePreflightFingerprint({
    task,
    baseCommitSha,
    mergeCommitSha,
    testFiles,
    goldFiles,
    testPatch,
    fixPatch,
    pythonPath,
    pythonRuntime: resolvedRuntime,
  });
  const baseTaskResult = {
    taskId: task?.id || null,
    issueNumber: task?.issueNumber ?? null,
    fingerprint,
    fingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
    python: pythonPath
      ? {
          path: pythonPath,
          source: pythonResolution.source || null,
          venvRoot: pythonResolution.venvRoot || null,
          version: resolvedRuntime?.version || null,
          implementation: resolvedRuntime?.implementation || null,
          distributions: resolvedRuntime?.distributions || null,
        }
      : null,
    command: { declared: task?.testCommand || null, resolved: resolvedTestCommand || null },
    setupCommand: { declared: task?.setupCommand || null, resolved: resolvedSetupCommand },
    phases: {},
    logDir: taskRoot,
  };
  const fail = (reasonCode, reason, phases = baseTaskResult.phases) => ({
    ...baseTaskResult,
    ok: false,
    status: reasonCode,
    reasonCode,
    reason,
    phases,
    checkedAt: new Date().toISOString(),
  });

  if (!repoDir) {
    return fail('mirror_missing', `local mirror/checkout not found for ${task?.repoUrl || suite.repoUrl || task?.repo || 'repo'}`);
  }
  if (!task?.testCommand) {
    return fail('command_not_configured', 'task has no testCommand configured');
  }
  if (!testFiles.length) {
    return fail('empty_test_files', 'task has no official testFiles configured');
  }
  if (!testPatch || !testPatch.trim()) {
    return fail('empty_test_patch', `official hidden test patch is empty for ${task?.id}`);
  }
  if (!goldFiles.length) {
    return fail('empty_fix_files', 'task has no official goldFiles configured');
  }
  if (!fixPatch || !fixPatch.trim()) {
    return fail('empty_fix_patch', `official fix patch is empty for ${task?.id}`);
  }
  if (pyTask && !pythonPath) {
    return fail('env_error', 'Python interpreter not found for Python preflight task');
  }

  const preparePhase = (name) => {
    const phaseDir = path.join(taskRoot, name);
    const workspaceDir = path.join(phaseDir, 'workspace');
    const tmpDir = path.join(phaseDir, 'tmp');
    fs.mkdirSync(tmpDir, { recursive: true });
    materializeZeroHistoryWorkspace({ repoDir, commitRef: baseCommitSha, workspaceDir });
    const shimDir = pyTask
      ? ensurePytestShim({ dir: path.join(phaseDir, 'bin'), pythonPath })
      : null;
    const env = pyTask
      ? buildPythonChildEnv({ workspaceDir, python: pythonResolution, tmpDir, pytestShimDir: shimDir })
      : buildScrubbedEnv({ tmpDir });
    const setup = runSetupCommand({
      workspaceDir,
      setupCommand: task.setupCommand || null,
      env,
      pythonPath,
      timeoutMs: setupTimeoutMs,
      logPath: task.setupCommand ? path.join(phaseDir, 'setup.log') : null,
    });
    return { name, phaseDir, workspaceDir, tmpDir, env, setup, shimDir };
  };

  // Phase 1: original base checkout + original official tests (must be green)
  const p1 = preparePhase('original');
  if (!p1.setup.ok) {
    const r = {
      status: 'setup_failed',
      reasonClass: p1.setup.reasonClass || 'setup_failed',
      reason: p1.setup.reason,
      invalid: true,
      exitCode: p1.setup.exitCode,
      command: p1.setup.command,
      logPath: p1.setup.logPath,
      durationMs: p1.setup.durationMs,
      counts: null,
      failedTests: [],
    };
    baseTaskResult.phases.original = phaseResultSummary(r);
    return fail('setup_failed', `original phase setup failed: ${r.reasonClass}: ${r.reason || ''}`.trim());
  }
  let envProbe = null;
  if (pyTask) {
    envProbe = probePythonEnvironment({
      python: pythonResolution,
      workspaceDir: p1.workspaceDir,
      tmpDir: path.join(p1.phaseDir, 'probe-tmp'),
      cwd: p1.workspaceDir,
      timeoutMs: Math.min(timeoutMs, 30000),
      pytestShimDir: p1.shimDir,
    });
    if (!envProbe.ok) {
      const r = {
        status: envProbe.status || 'env_error',
        reasonClass: envProbe.reasonClass || 'env_error',
        reason: envProbe.reason,
        invalid: true,
        exitCode: null,
        command: envProbe.command || resolvedTestCommand,
        logPath: null,
        durationMs: null,
        counts: null,
        failedTests: [],
      };
      baseTaskResult.phases.original = phaseResultSummary(r);
      baseTaskResult.envProbe = envProbe;
      return fail(r.reasonClass || r.status, `environment probe failed: ${r.reason}`);
    }
  }
  baseTaskResult.envProbe = envProbe
    ? {
        ok: envProbe.ok,
        version: envProbe.version,
        executable: envProbe.executable,
        pytestFile: envProbe.pytestFile,
        pathPython: envProbe.pathPython,
        pathPytest: envProbe.pathPytest,
        pytestVersion: envProbe.pytestVersion,
        shell: envProbe.shell,
      }
    : null;
  if (pyTask) baseTaskResult.python = { ...baseTaskResult.python, version: envProbe.version || null };

  const originalRes = verifyWorkspacePatch({
    workspaceDir: p1.workspaceDir,
    testPatch: null,
    testCommand: task.testCommand,
    testFiles,
    timeoutMs,
    env: p1.env,
    pythonPath,
    logPath: path.join(p1.phaseDir, 'test.log'),
    applyTestPatch: false,
  });
  baseTaskResult.phases.original = phaseResultSummary(originalRes);
  if (originalRes.status !== 'passed' || originalRes.invalid) {
    const code = originalRes.invalid ? (originalRes.reasonClass || originalRes.status) : 'baseline_failed';
    return fail(code, `original baseline not green: status=${originalRes.status}${originalRes.failedTests?.length ? ` failed=${originalRes.failedTests.join(',')}` : ''}`);
  }

  // Phase 2: base + official test patch only (target tests must fail red)
  const p2 = preparePhase('test_patch');
  if (!p2.setup.ok) {
    const r = {
      status: 'setup_failed',
      reasonClass: p2.setup.reasonClass || 'setup_failed',
      reason: p2.setup.reason,
      invalid: true,
      exitCode: p2.setup.exitCode,
      command: p2.setup.command,
      logPath: p2.setup.logPath,
      durationMs: p2.setup.durationMs,
      counts: null,
      failedTests: [],
    };
    baseTaskResult.phases.testPatch = phaseResultSummary(r);
    return fail('setup_failed', `test_patch phase setup failed: ${r.reasonClass}: ${r.reason || ''}`.trim());
  }
  const redRes = verifyWorkspacePatch({
    workspaceDir: p2.workspaceDir,
    testPatch,
    testCommand: task.testCommand,
    testFiles,
    timeoutMs,
    env: p2.env,
    pythonPath,
    logPath: path.join(p2.phaseDir, 'test.log'),
    applyTestPatch: true,
  });
  baseTaskResult.phases.testPatch = phaseResultSummary(redRes);
  if (redRes.invalid) {
    return fail(redRes.reasonClass || redRes.status, `test-patch phase invalid (${redRes.status}): ${redRes.reason || ''}`.trim());
  }
  if (redRes.status === 'passed') {
    return fail('test_patch_not_red', 'official test patch passed on base; target bug is not red');
  }
  if (redRes.status !== 'failed') {
    return fail(redRes.status || 'test_patch_not_red', `official test patch did not fail cleanly (status=${redRes.status})`);
  }
  if (pyTask && !(redRes.counts?.failed > 0)) {
    return fail('test_patch_not_red', 'official test patch exited nonzero without any failed pytest tests');
  }

  // Phase 3: base + official test patch + official fix patch (all must be green)
  const p3 = preparePhase('official_fix');
  if (!p3.setup.ok) {
    const r = {
      status: 'setup_failed',
      reasonClass: p3.setup.reasonClass || 'setup_failed',
      reason: p3.setup.reason,
      invalid: true,
      exitCode: p3.setup.exitCode,
      command: p3.setup.command,
      logPath: p3.setup.logPath,
      durationMs: p3.setup.durationMs,
      counts: null,
      failedTests: [],
    };
    baseTaskResult.phases.officialFix = phaseResultSummary(r);
    return fail('setup_failed', `official_fix phase setup failed: ${r.reasonClass}: ${r.reason || ''}`.trim());
  }
  const fixApplied = applyGitPatch({
    workspaceDir: p3.workspaceDir,
    patchText: fixPatch,
    patchName: '.lav-official-fix.patch',
  });
  if (!fixApplied.ok) {
    const r = {
      status: 'apply_failed',
      reasonClass: 'apply_failed',
      reason: fixApplied.reason,
      invalid: true,
      exitCode: fixApplied.exitCode ?? 1,
      command: null,
      logPath: null,
      durationMs: null,
      counts: null,
      failedTests: [],
    };
    baseTaskResult.phases.officialFix = phaseResultSummary(r);
    return fail('apply_failed', `official fix patch apply failed: ${r.reason || ''}`.trim());
  }
  const greenRes = verifyWorkspacePatch({
    workspaceDir: p3.workspaceDir,
    testPatch,
    testCommand: task.testCommand,
    testFiles,
    timeoutMs,
    env: p3.env,
    pythonPath,
    logPath: path.join(p3.phaseDir, 'test.log'),
    applyTestPatch: true,
  });
  baseTaskResult.phases.officialFix = phaseResultSummary(greenRes);
  if (greenRes.invalid) {
    return fail(greenRes.reasonClass || greenRes.status, `official-fix phase invalid (${greenRes.status}): ${greenRes.reason || ''}`.trim());
  }
  if (greenRes.status !== 'passed') {
    return fail('fix_not_green', `official fix did not pass official tests: status=${greenRes.status}${greenRes.failedTests?.length ? ` failed=${greenRes.failedTests.join(',')}` : ''}`);
  }

  return {
    ...baseTaskResult,
    ok: true,
    status: 'passed',
    reasonCode: null,
    reason: null,
    checkedAt: new Date().toISOString(),
  };
}

export function preflightTasks({
  suite,
  config = null,
  tasks = null,
  taskIds = null,
  python = undefined,
  workDir = null,
  mirrorsDir = DEFAULT_MIRRORS_DIR,
  cacheRepo = null,
  timeoutMs = 180000,
  setupTimeoutMs = 60000,
  outPath = null,
} = {}) {
  const selectedTasks = Array.isArray(tasks)
    ? tasks
    : (() => {
        const ids = taskIds || (config?.tasks) || null;
        const all = Array.isArray(suite?.tasks) ? suite.tasks : [];
        return ids ? all.filter((t) => ids.includes(t.id)) : all;
      })();
  const pythonResolution = resolveBenchPython({ python: python || process.env.BENCH_PYTHON });
  const pythonRuntime = selectedTasks.some((task) => isPythonTask(task))
    ? collectPythonRuntimeInfo(pythonResolution)
    : null;
  const baseWorkDir = workDir ? path.resolve(workDir) : path.join(BENCH_TEMP_ROOT, 'preflight');
  fs.mkdirSync(baseWorkDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runRoot = fs.mkdtempSync(path.join(baseWorkDir, `run-${stamp}-`));
  const results = [];
  for (const task of selectedTasks) {
    const repoUrl = task.repoUrl || suite?.repoUrl || '';
    let repoDir = resolveRepoMirror(repoUrl, { mirrorsDir });
    if (!repoDir && cacheRepo && fs.existsSync(path.join(cacheRepo, '.git'))) repoDir = cacheRepo;
    results.push(preflightTask({
      task,
      suite,
      repoDir,
      python: pythonResolution,
      pythonRuntime,
      workRoot: runRoot,
      timeoutMs,
      setupTimeoutMs,
    }));
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  const report = {
    schema: 'lav-bench/preflight/v2',
    fingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
    ok: results.length > 0 && failed === 0,
    generatedAt: new Date().toISOString(),
    runRoot,
    python: {
      path: pythonResolution?.pythonPath || null,
      source: pythonResolution?.source || null,
      venvRoot: pythonResolution?.venvRoot || null,
      version: pythonRuntime?.version || results.find((r) => r.python?.version)?.python.version || null,
      implementation: pythonRuntime?.implementation || null,
      distributions: pythonRuntime?.distributions || null,
    },
    summary: { total: results.length, passed, failed },
    tasks: results,
  };
  const reportPath = outPath
    ? path.resolve(outPath)
    : path.join(runRoot, 'preflight-report.json');
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  return { ...report, reportPath };
}

function parseCliArgs(argv) {
  const opts = {
    preflight: false,
    config: null,
    suite: null,
    tasks: null,
    workDir: null,
    out: null,
    python: null,
    mirrorsDir: null,
    timeoutSec: 180,
    setupTimeoutSec: 60,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--preflight') opts.preflight = true;
    else if (a === '--config' && next) { opts.config = path.resolve(next); i += 1; }
    else if (a === '--suite' && next) { opts.suite = path.resolve(next); i += 1; }
    else if (a === '--tasks' && next) { opts.tasks = next.split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (a === '--work-dir' && next) { opts.workDir = path.resolve(next); i += 1; }
    else if (a === '--out' && next) { opts.out = path.resolve(next); i += 1; }
    else if (a === '--python' && next) { opts.python = next; i += 1; }
    else if (a === '--mirrors-dir' && next) { opts.mirrorsDir = path.resolve(next); i += 1; }
    else if (a === '--timeout-sec' && next) { opts.timeoutSec = Number(next) || 180; i += 1; }
    else if (a === '--setup-timeout-sec' && next) { opts.setupTimeoutSec = Number(next) || 60; i += 1; }
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.preflight) {
    process.stderr.write('Usage: node bench/matrix/verifier.mjs --preflight (--suite <suite.json> | --config <matrix.json>) [--tasks id1,id2] [--work-dir <dir>] [--python <python>] [--out <report.json>]\n');
    process.exit(1);
  }
  let config = null;
  if (opts.config) config = JSON.parse(fs.readFileSync(opts.config, 'utf8'));
  let suitePath = opts.suite;
  if (!suitePath && config?.suite) {
    suitePath = path.isAbsolute(config.suite)
      ? config.suite
      : path.resolve(path.dirname(opts.config), config.suite);
  }
  if (!suitePath) {
    process.stderr.write('Missing --suite or --config with suite path.\n');
    process.exit(1);
  }
  const suite = JSON.parse(fs.readFileSync(suitePath, 'utf8'));
  const report = preflightTasks({
    suite,
    config,
    taskIds: opts.tasks || (config?.tasks) || null,
    python: opts.python,
    workDir: opts.workDir,
    mirrorsDir: opts.mirrorsDir || DEFAULT_MIRRORS_DIR,
    timeoutMs: opts.timeoutSec * 1000,
    setupTimeoutMs: opts.setupTimeoutSec * 1000,
    outPath: opts.out,
  });
  const summary = {
    ok: report.ok,
    fingerprintVersion: report.fingerprintVersion,
    reportPath: report.reportPath,
    runRoot: report.runRoot,
    python: report.python,
    summary: report.summary,
    tasks: report.tasks.map((t) => ({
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
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}
