#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  OFFLINE_PATCH_PATH,
  buildScrubbedEnv,
  loadRuntimePin,
  materializeRepDshHome,
} from '../env/dsh-env.mjs';
import { decompressMultiFrameZstd, parseDshTrace } from '../adapters/dsh.mjs';
import {
  ISOLATION_PATCH_TEXT,
  PROFILE_NAME,
  containsSessionLogDeliveryAccepted,
  evaluateRunValidity,
  extractSessionIdFromStdout,
  loadCachedDshEnv,
  parseSessionV4Jsonl,
  spawnDshOnce,
  validateComposedConfig,
  validateDshV4RunEvents,
} from '../index-pilot/run.mjs';

const HANDOFF_ROOT_NAME = 'lav-handoff-1226';
const TIMEOUT_MS = 180000;

class BlockedError extends Error {
  constructor(code, detail) {
    super(`${code}${detail ? `: ${detail}` : ''}`);
    this.name = 'BlockedError';
    this.code = code;
    this.detail = detail || '';
    this.blocked = true;
  }
}

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

function usage() {
  return 'Usage: node bench/handoff/run.mjs <absolute case.json path> [--check]';
}

function emitJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function writeNewFile(filePath, content) {
  fs.writeFileSync(filePath, content, { encoding: 'utf8', flag: 'wx' });
}

function lstatOrNull(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

function realpathNative(filePath) {
  return typeof fs.realpathSync.native === 'function'
    ? fs.realpathSync.native(filePath)
    : fs.realpathSync(filePath);
}

function pathKey(filePath) {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideOrEqual(parent, child) {
  const parentKey = pathKey(parent);
  const childKey = pathKey(child);
  if (parentKey === childKey) return true;
  const prefix = parentKey.endsWith(path.sep) ? parentKey : `${parentKey}${path.sep}`;
  return childKey.startsWith(prefix);
}

// Resolve a possibly missing path through its nearest existing ancestor so a
// symlink inside the temporary root cannot redirect out/workspace elsewhere.
function canonicalizePath(filePath) {
  const abs = path.resolve(filePath);
  const tail = [];
  let current = abs;
  while (true) {
    const stat = lstatOrNull(current);
    if (stat) {
      if (tail.length > 0 && !stat.isDirectory()) {
        throw new BlockedError('CASE_PATH_INVALID', `not a directory: ${current}`);
      }
      const real = realpathNative(current);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    }
    const parent = path.dirname(current);
    if (parent === current) return abs;
    tail.push(path.basename(current));
    current = parent;
  }
}

function isAbsolutePathString(value) {
  return typeof value === 'string'
    && value.length > 0
    && !value.includes('\0')
    && path.isAbsolute(value);
}

export function parseHandoffArgs(argv) {
  const opts = { check: false, help: false, casePath: null };
  for (const arg of argv) {
    if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg.startsWith('--')) {
      throw new UsageError(`Unknown option "${arg}"`);
    } else {
      if (opts.casePath !== null) {
        throw new UsageError('Exactly one case.json path is required');
      }
      if (!isAbsolutePathString(arg)) {
        throw new UsageError('case.json path must be absolute');
      }
      opts.casePath = path.resolve(arg);
    }
  }
  if (!opts.help && opts.casePath === null) {
    throw new UsageError('Missing absolute case.json path');
  }
  return opts;
}

export function validateHandoffCase(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new UsageError('case.json must be a JSON object');
  }
  const problems = [];
  if (!isAbsolutePathString(data.workspace)) {
    problems.push('workspace must be an absolute path');
  }
  if (!isAbsolutePathString(data.out)) {
    problems.push('out must be an absolute path');
  }
  if (typeof data.prompt !== 'string' || !data.prompt.trim()) {
    problems.push('prompt must be a non-empty string');
  }
  if (typeof data.readOnly !== 'boolean') {
    problems.push('readOnly must be a boolean');
  }
  if (problems.length > 0) {
    throw new UsageError(`Invalid case: ${problems.join('; ')}`);
  }
  return {
    workspace: data.workspace,
    out: data.out,
    prompt: data.prompt,
    readOnly: data.readOnly,
  };
}

export function resolveHandoffPaths(caseData) {
  const workspaceAbs = path.resolve(caseData.workspace);
  const outAbs = path.resolve(caseData.out);
  const root = canonicalizePath(path.join(os.tmpdir(), HANDOFF_ROOT_NAME));

  let workspaceStat;
  try {
    workspaceStat = fs.statSync(workspaceAbs);
  } catch {
    throw new BlockedError('WORKSPACE_MISSING', workspaceAbs);
  }
  if (!workspaceStat.isDirectory()) {
    throw new BlockedError('WORKSPACE_NOT_DIRECTORY', workspaceAbs);
  }
  if (lstatOrNull(outAbs) !== null) {
    throw new BlockedError('OUT_EXISTS', `${outAbs}; out must be new`);
  }

  const workspaceReal = realpathNative(workspaceAbs);
  const outReal = canonicalizePath(outAbs);
  const rootKey = pathKey(root);
  if (!isInsideOrEqual(root, workspaceReal) || pathKey(workspaceReal) === rootKey) {
    throw new UsageError(`workspace must be inside ${root} and not the root itself`);
  }
  if (!isInsideOrEqual(root, outReal) || pathKey(outReal) === rootKey) {
    throw new UsageError(`out must be inside ${root} and not the root itself`);
  }
  if (isInsideOrEqual(workspaceReal, outReal) || isInsideOrEqual(outReal, workspaceReal)) {
    throw new UsageError('workspace and out must be distinct, non-overlapping subdirectories');
  }
  return { workspace: workspaceAbs, out: outAbs, workspaceReal, outReal, root };
}

function readCaseFile(casePath) {
  let raw;
  try {
    raw = fs.readFileSync(casePath, 'utf8');
  } catch {
    throw new UsageError(`Cannot read case file: ${casePath}`);
  }
  let data;
  try {
    data = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new UsageError('case.json is not valid JSON');
  }
  return data;
}

function hasPermissionPreset(yamlText, preset) {
  const escaped = preset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `(?:^|\\r?\\n)[ \\t]*${escaped}:[ \\t]*\\r?\\n[ \\t]*sandbox:[ \\t]*${escaped}\\b`,
  );
  return re.test(String(yamlText ?? ''));
}

function preflightConfig({ env, pin, readOnly }) {
  const templateDshHome = path.join(env.envDir, 'profile-templates', PROFILE_NAME);
  const profileDir = path.join(templateDshHome, 'profiles', PROFILE_NAME);
  if (!fs.existsSync(profileDir)) {
    throw new BlockedError('PROFILE_TEMPLATE_MISSING', profileDir);
  }
  if (!fs.existsSync(OFFLINE_PATCH_PATH)) {
    throw new BlockedError('OFFLINE_PATCH_MISSING', path.resolve(OFFLINE_PATCH_PATH));
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-handoff-preflight-'));
  try {
    const patchPath = path.join(tempRoot, 'isolation.patch.yml');
    const cwdDir = path.join(tempRoot, 'cwd');
    const tmpDir = path.join(tempRoot, 'tmp');
    const homeDir = path.join(tempRoot, 'home');
    fs.mkdirSync(cwdDir, { recursive: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    writeNewFile(patchPath, ISOLATION_PATCH_TEXT);
    materializeRepDshHome({
      templateDshHome,
      profileName: PROFILE_NAME,
      repDshHome: homeDir,
    });
    if (fs.existsSync(path.join(homeDir, 'AGENTS.md'))) {
      throw new BlockedError(
        'ISOLATED_HOME_HOST_RULES_PRESENT',
        path.join(homeDir, 'AGENTS.md'),
      );
    }

    const scrubbed = buildScrubbedEnv({ dshHome: homeDir, tmpDir });
    const dumpRes = spawnSync(
      env.dshBin,
      [
        '--profile', PROFILE_NAME,
        '--patch', path.resolve(OFFLINE_PATCH_PATH),
        '--patch', patchPath,
        '--dump-config',
      ],
      {
        cwd: cwdDir,
        env: scrubbed,
        encoding: 'utf8',
        timeout: TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
        shell: process.platform === 'win32',
        windowsHide: true,
      },
    );
    if (dumpRes.error || dumpRes.status !== 0) {
      throw new BlockedError(
        'CONFIG_DUMP_FAILED',
        dumpRes.error?.message
          || `exit=${dumpRes.status}; stderr=${String(dumpRes.stderr || '').trim().slice(0, 500)}`,
      );
    }

    const validation = validateComposedConfig(dumpRes.stdout, pin);
    const permissionPresets = {
      readOnly: hasPermissionPreset(dumpRes.stdout, 'read-only'),
      workspaceWrite: hasPermissionPreset(dumpRes.stdout, 'workspace-write'),
    };
    const violations = [...new Set(validation.violations)];
    const requested = readOnly ? 'readOnly' : 'workspaceWrite';
    if (!permissionPresets[requested]) {
      violations.push(
        readOnly
          ? 'READ_ONLY_PERMISSION_PRESET_MISSING'
          : 'WORKSPACE_WRITE_PERMISSION_PRESET_MISSING',
      );
    }
    if (violations.length > 0) {
      throw new BlockedError('CONFIG_INVALID', violations.join(', '));
    }
    return {
      profileName: PROFILE_NAME,
      templateDshHome,
      dumpExitCode: dumpRes.status,
      ...validation,
      violations,
      ok: true,
      permissionPresets,
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function loadPinnedEnvironment(readOnly) {
  const pin = loadRuntimePin();
  const env = loadCachedDshEnv(pin);
  const configReport = preflightConfig({ env, pin, readOnly });
  return { pin, env, configReport };
}

function isWebName(name) {
  const s = String(name ?? '').trim().toLowerCase();
  return /^(?:web|tool-web)(?:[-_]|$)/.test(s)
    || s.includes('web_search')
    || s.includes('web-search')
    || s.includes('web_fetch')
    || s.includes('web-fetch');
}

function collectRunSummary(events) {
  const toolNames = [];
  const stepKeys = new Set();
  const webMatches = new Set();
  let assistantCount = 0;
  let sawToolCallEvent = false;

  for (const ev of events) {
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) continue;
    if (/^web(?:[-_]|$)/i.test(String(ev.type ?? ''))) {
      webMatches.add(`event:${ev.type}`);
    }
    if (ev.type === 'assistant/message') {
      assistantCount += 1;
      const step = ev.data?.step;
      if (step !== undefined && step !== null) stepKeys.add(String(step));
      const content = ev.data?.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'tool-call' && isWebName(block?.name)) {
            webMatches.add(`block:${block.name}`);
          }
        }
      }
    } else if (ev.type === 'tool/call') {
      sawToolCallEvent = true;
      for (const candidate of [ev.data?.name, ev.data?.tool, ev.data?.toolName]) {
        if (typeof candidate === 'string' && candidate.trim()) {
          toolNames.push(candidate.trim());
          if (isWebName(candidate)) webMatches.add(`tool:${candidate}`);
        }
      }
    }
  }

  if (!sawToolCallEvent) {
    for (const ev of events) {
      if (ev?.type !== 'assistant/message') continue;
      const content = ev.data?.message?.content;
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (block?.type === 'tool-call' && typeof block.name === 'string' && block.name.trim()) {
          toolNames.push(block.name.trim());
        }
      }
    }
  }

  return {
    tools: toolNames,
    rounds: stepKeys.size > 0 ? stepKeys.size : assistantCount,
    webDetected: webMatches.size > 0,
    webMatches: [...webMatches],
  };
}

async function executeRun({ caseData, paths, env, pin, configReport, apiKey }) {
  const { prompt, readOnly } = caseData;
  const workspace = paths.workspace;
  const out = paths.out;
  if (lstatOrNull(out) !== null) {
    throw new BlockedError('OUT_EXISTS', `${out}; out must be new`);
  }
  fs.mkdirSync(out, { recursive: true });

  const homeDir = path.join(out, 'home');
  const tmpDir = path.join(out, 'tmp');
  const dshSessionsRoot = path.resolve(homeDir, 'sessions');
  const promptPath = path.join(out, 'prompt.txt');
  const stdoutPath = path.join(out, 'stdout.jsonl');
  const stderrPath = path.join(out, 'stderr.log');
  const isolationPatchPath = path.join(out, 'isolation.patch.yml');
  const sessionPath = path.join(out, 'session.v4.jsonl');
  const resultPath = path.join(out, 'result.json');
  const metaPath = path.join(out, 'meta.json');
  const startedAt = new Date().toISOString();

  fs.mkdirSync(tmpDir, { recursive: true });
  writeNewFile(promptPath, prompt);
  writeNewFile(isolationPatchPath, ISOLATION_PATCH_TEXT);
  materializeRepDshHome({
    templateDshHome: path.join(env.envDir, 'profile-templates', PROFILE_NAME),
    profileName: PROFILE_NAME,
    repDshHome: homeDir,
  });
  if (fs.existsSync(path.join(homeDir, 'AGENTS.md'))) {
    throw new BlockedError(
      'ISOLATED_HOME_HOST_RULES_PRESENT',
      path.join(homeDir, 'AGENTS.md'),
    );
  }

  const childEnv = buildScrubbedEnv({
    dshHome: homeDir,
    tmpDir,
    apiKey,
    pathPrepend: [env.runtimeBinDir],
  });
  const permissionMode = readOnly ? 'read-only' : 'workspace-write';
  const args = [
    '--profile', PROFILE_NAME,
    '--patch', path.resolve(OFFLINE_PATCH_PATH),
    '--patch', isolationPatchPath,
    '--permission-mode', permissionMode,
    '--approval-policy', 'never',
    '--json',
    '-',
  ];
  const res = await spawnDshOnce({
    dshBin: env.dshBin,
    args,
    cwd: workspace,
    env: childEnv,
    stdinText: prompt,
    timeoutMs: TIMEOUT_MS,
  });
  const finishedAt = new Date().toISOString();
  const sessionId = extractSessionIdFromStdout(res.stdout);
  writeNewFile(stdoutPath, res.stdout || '');
  writeNewFile(stderrPath, res.stderr || '');
  const processOk = Boolean(res.status === 0 && !res.timedOut && !res.error);

  let traceParse = {
    ok: false,
    parser: 'bench/adapters/dsh.mjs#parseDshTrace',
    source: null,
    zstdPath: null,
    error: null,
  };
  let decodedTrace = '';
  try {
    const ir = parseDshTrace(out, { dshSessionsRoot });
    const zstdPath = ir.meta?.zstdPath || null;
    traceParse = {
      ok: true,
      parser: 'bench/adapters/dsh.mjs#parseDshTrace',
      source: ir.meta?.source || null,
      zstdPath,
      stdoutFallbackAvailable: ir.meta?.stdoutFallbackAvailable ?? null,
      sessionId: ir.sessionId || null,
      model: ir.model || null,
      steps: Array.isArray(ir.steps) ? ir.steps.length : 0,
      error: null,
    };
    if (zstdPath) {
      try {
        decodedTrace = decompressMultiFrameZstd(fs.readFileSync(zstdPath));
      } catch (err) {
        traceParse.ok = false;
        traceParse.error = `zstd_decode_failed: ${err.message}`;
      }
      if (traceParse.ok) writeNewFile(sessionPath, decodedTrace);
    }
  } catch (err) {
    traceParse = {
      ok: false,
      parser: 'bench/adapters/dsh.mjs#parseDshTrace',
      source: null,
      zstdPath: null,
      error: err.message,
    };
  }

  const rawTrace = decodedTrace
    ? parseSessionV4Jsonl(decodedTrace)
    : { events: [], corruptLines: 0 };
  const eventValidation = validateDshV4RunEvents(rawTrace.events, {
    corruptLines: rawTrace.corruptLines,
  });
  const summary = collectRunSummary(rawTrace.events);
  const sessionLogDeliveryAccepted = containsSessionLogDeliveryAccepted(res.stdout)
    || containsSessionLogDeliveryAccepted(decodedTrace);
  const eventInvalidReasons = [...eventValidation.reasons];
  if (summary.webDetected) eventInvalidReasons.push('web_detected');
  const validity = evaluateRunValidity({
    processOk,
    traceParseOk: traceParse.ok && rawTrace.corruptLines === 0,
    finalAnswerPresent: eventValidation.finalAnswerPresent,
    turnEndPresent: eventValidation.turnEndPresent,
    turnEndCompleted: eventValidation.turnEndCompleted,
    usagePresent: eventValidation.usagePresent,
    usageReal: eventValidation.usageReal,
    mcpDetected: eventValidation.mcpDetected,
    sessionLogDeliveryAccepted,
    eventInvalidReasons,
  });
  const usageTotals = eventValidation.usageTotals;
  const inputTokens = usageTotals.inputTokens
    + usageTotals.cacheReadTokens
    + usageTotals.cacheWriteTokens;
  const answer = eventValidation.finalAnswerPresent
    ? eventValidation.finalAnswerText
    : '';
  const result = {
    valid: validity.ok,
    answer,
    inputTokens,
    rounds: summary.rounds,
    tools: summary.tools,
    invalidReasons: validity.invalidReasons,
  };
  writeNewFile(resultPath, `${JSON.stringify(result, null, 2)}\n`);

  const { finalAnswerText: _omittedAnswer, ...eventValidationSummary } = eventValidation;
  const meta = {
    schema: 'lav-handoff/run-meta/v1',
    workspace: path.resolve(workspace),
    out: path.resolve(out),
    model: pin.model,
    provider: pin.provider,
    dshVersion: pin.version,
    dshPackage: pin.npmPackage,
    dshEnvDir: env.envDir,
    dshBin: env.dshBin,
    reusedCached: env.reused,
    profileName: PROFILE_NAME,
    readOnly: Boolean(readOnly),
    permissionMode,
    approvalPolicy: 'never',
    timeoutMs: TIMEOUT_MS,
    auth: { source: 'DEEPSEEK_API_KEY', present: true, valuePrinted: false },
    patches: [path.resolve(OFFLINE_PATCH_PATH), path.resolve(isolationPatchPath)],
    config: {
      ok: configReport.ok,
      violations: configReport.violations,
      model: configReport.model,
      provider: configReport.provider,
      readOnlyPreset: configReport.readOnlyPreset,
      permissionPresets: configReport.permissionPresets,
      sessionLog: configReport.sessionLog,
      disabledChecks: configReport.disabledChecks,
    },
    paths: {
      promptPath,
      stdoutPath,
      stderrPath,
      isolationPatchPath,
      sessionPath: decodedTrace ? sessionPath : null,
      resultPath,
      metaPath,
      homeDir,
      tmpDir,
      dshSessionsRoot,
      zstdPath: traceParse.zstdPath,
    },
    startedAt,
    finishedAt,
    wallMs: res.wallMs,
    exitCode: res.status,
    timedOut: res.timedOut,
    error: res.error,
    processOk,
    sessionId,
    traceParse,
    rawEventCount: eventValidation.eventCount,
    rawCorruptLines: rawTrace.corruptLines,
    eventValidation: eventValidationSummary,
    usageTotals,
    inputTokens,
    rounds: summary.rounds,
    tools: summary.tools,
    webDetected: summary.webDetected,
    webMatches: summary.webMatches,
    sessionLogDeliveryAccepted,
    valid: validity.ok,
    invalidReasons: validity.invalidReasons,
    promptSha256: sha256Text(prompt),
    promptLength: prompt.length,
  };
  writeNewFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  return result;
}

async function main() {
  let opts;
  try {
    opts = parseHandoffArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`USAGE_ERROR: ${err.message}\n${usage()}\n`);
      process.exitCode = 1;
      return;
    }
    throw err;
  }
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  let caseData;
  let paths;
  try {
    caseData = validateHandoffCase(readCaseFile(opts.casePath));
    paths = resolveHandoffPaths(caseData);
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`USAGE_ERROR: ${err.message}\n`);
      process.exitCode = 1;
      return;
    }
    const blocked = err?.blocked === true
      ? err
      : new BlockedError('CASE_INVALID', err?.message || String(err));
    emitJson({ ok: false, mode: opts.check ? 'check' : 'run', blocked: true, blockers: [blocked.message] });
    process.exitCode = 1;
    return;
  }

  let envInfo;
  try {
    envInfo = loadPinnedEnvironment(caseData.readOnly);
  } catch (err) {
    const blocked = err?.blocked === true
      ? err
      : new BlockedError('ENVIRONMENT_BLOCKED', err?.message || String(err));
    emitJson({
      ok: false,
      mode: opts.check ? 'check' : 'run',
      blocked: true,
      blockers: [blocked.message],
    });
    process.exitCode = 1;
    return;
  }
  const { pin, env, configReport } = envInfo;

  if (opts.check) {
    emitJson({
      ok: true,
      mode: 'check',
      checked: true,
      casePath: opts.casePath,
      workspace: paths.workspace,
      out: paths.out,
      outExists: false,
      readOnly: caseData.readOnly,
      permissionMode: caseData.readOnly ? 'read-only' : 'workspace-write',
      model: pin.model,
      provider: pin.provider,
      dshVersion: pin.version,
      environment: {
        dshEnvDir: env.envDir,
        dshBin: env.dshBin,
        reusedCached: env.reused,
        offlinePatchPath: path.resolve(OFFLINE_PATCH_PATH),
        config: configReport,
      },
      blockers: [],
    });
    process.exitCode = 0;
    return;
  }

  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    emitJson({
      ok: false,
      mode: 'run',
      blocked: true,
      blockers: ['AUTH_MISSING: DEEPSEEK_API_KEY is not set; refusing to borrow other credentials'],
    });
    process.exitCode = 1;
    return;
  }

  let result;
  try {
    result = await executeRun({
      caseData,
      paths,
      env,
      pin,
      configReport,
      apiKey,
    });
  } catch (err) {
    const blocked = err?.blocked === true
      ? err
      : new BlockedError('RUN_BLOCKED', err?.message || String(err));
    emitJson({
      ok: false,
      mode: 'run',
      blocked: true,
      blockers: [blocked.message],
    });
    process.exitCode = 1;
    return;
  }

  emitJson({
    ok: result.valid,
    valid: result.valid,
    mode: 'run',
    resultPath: path.join(paths.out, 'result.json'),
    invalidReasons: result.invalidReasons,
  });
  process.exitCode = result.valid ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write(`BLOCKED: ${err?.message || err}\n`);
    process.exitCode = 1;
  });
}
