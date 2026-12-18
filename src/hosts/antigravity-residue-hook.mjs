#!/usr/bin/env node
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from '../capture/residue.mjs';
import { captureAllowed, publicPayload } from '../history/history-public.mjs';
import { captureLocal } from '../capture/local-capture.mjs';
import {
  preferredEnvValue,
  resolveDefaultDataDir,
  resolveProject,
} from '../core/project.mjs';

const ALLOW_DECISION_EVENTS = new Set(['PreToolUse', 'Stop']);
const ERROR_LOG_NAME = 'capture-errors.jsonl';
const SAFE_ERROR_CODE = /^E[A-Z0-9_]{1,63}$/;
const SAFE_ERROR_NAMES = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'URIError',
  'EvalError',
  'AggregateError',
  'AbortError',
]);
const SAFE_EVENT_TYPE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const SAFE_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeErrorCode(value) {
  if (typeof value !== 'string') return 'CAPTURE_FAILED';
  if (SAFE_ERROR_CODE.test(value) || SAFE_ERROR_NAMES.has(value)) return value;
  return 'CAPTURE_FAILED';
}

function errorCode(error) {
  if (error && typeof error === 'object') {
    const code = normalizeErrorCode(error.code);
    if (code !== 'CAPTURE_FAILED') return code;
    const name = normalizeErrorCode(error.name);
    if (name !== 'CAPTURE_FAILED') return name;
  }
  return 'CAPTURE_FAILED';
}

function safeTimestamp(value) {
  return typeof value === 'string' && SAFE_TIMESTAMP.test(value)
    ? value
    : new Date().toISOString();
}

function safeEventType(value) {
  return typeof value === 'string' && SAFE_EVENT_TYPE.test(value) ? value : null;
}

function resolveCaptureErrorLogPath(env = process.env) {
  const configured = preferredEnvValue(env, 'LAVATORY_HOME', 'PROJECT_DOCS_HOME');
  const dataDir =
    typeof configured === 'string' && path.isAbsolute(configured)
      ? path.normalize(configured)
      : resolveDefaultDataDir();
  return path.join(dataDir, ERROR_LOG_NAME);
}

function resolveStoreOptions(env = process.env) {
  const configured = preferredEnvValue(env, 'LAVATORY_HOME', 'PROJECT_DOCS_HOME');
  if (configured !== undefined) {
    return { dataDir: configured };
  }
  return { dataDir: resolveDefaultDataDir() };
}

function safeLogError(logError, entry, env) {
  try {
    logError(entry, env);
  } catch {
    // Capture diagnostics must never affect the host task.
  }
}

/**
 * Append a minimal capture-side error record. Never include payload text, prompts,
 * tool arguments, custom fields, or secret values in this log.
 */
export function appendCaptureError(entry, env = process.env) {
  try {
    const source = isPlainObject(entry) ? entry : {};
    const record = {
      captured_at: safeTimestamp(source.captured_at),
      host: 'antigravity',
      event_type: safeEventType(source.event_type),
      error_code: normalizeErrorCode(source.error_code),
    };
    const file = resolveCaptureErrorLogPath(env);
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    // Capture diagnostics must never affect the host task.
  }
}

/**
 * Return strict neutral protojson output for an Antigravity lifecycle hook event.
 * PreToolUse and Stop emit {"decision":"allow"} (never blocking, never looping Stop).
 * All other or unknown events emit {}.
 */
export function neutralJsonFor(eventType) {
  return ALLOW_DECISION_EVENTS.has(eventType)
    ? '{"decision":"allow"}\n'
    : '{}\n';
}

function resolveEventProject(input, env) {
  const explicit = preferredEnvValue(env, 'LAVATORY_PROJECT', 'PROJECT_DOCS_PROJECT');
  if (explicit !== undefined) {
    return explicit;
  }
  if (hasNonEmptyCwd(input)) {
    try {
      return resolveProject({ cwd: input.cwd, env: {} });
    } catch {
      // Fall through to workspacePaths[0] or unscoped capture.
    }
  }
  if (
    Array.isArray(input.workspacePaths) &&
    input.workspacePaths.length === 1 &&
    typeof input.workspacePaths[0] === 'string' &&
    input.workspacePaths[0].length > 0
  ) {
    try {
      return resolveProject({ cwd: input.workspacePaths[0], env: {} });
    } catch {
      // Fall through to unscoped capture.
    }
  }
  return null;
}

function hasNonEmptyCwd(input) {
  return typeof input.cwd === 'string' && input.cwd.length > 0;
}

function hasAmbiguousWorkspacePaths(input) {
  return (
    !hasNonEmptyCwd(input) &&
    Array.isArray(input.workspacePaths) &&
    input.workspacePaths.length > 1
  );
}

/**
 * Mechanically map one Antigravity lifecycle hook stdin object to a residue envelope.
 * No semantic interpretation, content dedupe, transcript parsing, or filtering is done.
 */
export function mapAntigravityHookToResidueEvent(
  input,
  { env = process.env, now = Date.now(), projectOverride } = {},
) {
  if (!isPlainObject(input)) {
    throw new TypeError('hook input must be a JSON object');
  }
  if (
    typeof input.hookEventName !== 'string' ||
    input.hookEventName.length === 0
  ) {
    throw new TypeError('hookEventName must be a non-empty string');
  }
  if (
    typeof input.conversationId !== 'string' ||
    input.conversationId.length === 0
  ) {
    throw new TypeError('conversationId must be a non-empty string');
  }
  const cwd = hasNonEmptyCwd(input)
    ? input.cwd
    : !hasAmbiguousWorkspacePaths(input) &&
        Array.isArray(input.workspacePaths) &&
        typeof input.workspacePaths[0] === 'string' &&
        input.workspacePaths[0].length > 0
      ? input.workspacePaths[0]
      : null;
  return {
    host: 'antigravity',
    project:
      projectOverride !== undefined
        ? projectOverride
        : resolveEventProject(input, env),
    session_id: input.conversationId,
    seq: null,
    // Antigravity hooks.json stdin payloads provide no parent conversation/session ID
    // (nor are ANTIGRAVITY_* parent env vars part of the hooks contract); keep unknown as null.
    parent_session_id: null,
    agent_id: null,
    agent_path: null,
    event_type: input.hookEventName,
    turn: null,
    step:
      typeof input.stepIdx === 'number' && Number.isFinite(input.stepIdx)
        ? String(input.stepIdx)
        : null,
    occurred_at: now,
    cwd,
    payload: input,
  };
}

/**
 * Capture one Antigravity lifecycle hook event. All failures are isolated: the function
 * returns a result instead of throwing, always provides strict neutral protojson stdout,
 * checks the project capture gate before opening the store, and logs only minimal error
 * codes in the capture-side error log.
 */
export function runAntigravityHook({
  stdinText,
  env = process.env,
  now = Date.now(),
  storeFactory,
  logError,
} = {}) {
  const openStore =
    typeof storeFactory === 'function'
      ? storeFactory
      : () => openResidueStore(resolveStoreOptions(env));
  const recordError =
    typeof logError === 'function' ? logError : appendCaptureError;
  const capturedAt = Number.isFinite(now)
    ? new Date(now).toISOString()
    : new Date().toISOString();
  let eventType = null;
  let store;
  try {
    let input;
    try {
      input = JSON.parse(stdinText);
    } catch (error) {
      const code = errorCode(error);
      safeLogError(
        recordError,
        {
          captured_at: capturedAt,
          host: 'antigravity',
          event_type: null,
          error_code: code,
        },
        env,
      );
      return { ok: false, stdout: neutralJsonFor(null), error_code: code };
    }
    if (isPlainObject(input) && typeof input.hookEventName === 'string') {
      eventType = input.hookEventName;
    }
    const envelope = mapAntigravityHookToResidueEvent(input, { env, now });
    if (hasAmbiguousWorkspacePaths(input)) {
      return {
        ok: false,
        stdout: neutralJsonFor(eventType),
        reason: 'capture_disabled',
      };
    }
    const safeEnvelope = {
      ...envelope,
      payload: publicPayload('antigravity', envelope.event_type, envelope.payload),
    };
    const localResult = captureLocal(safeEnvelope, env, now);
    if (localResult !== null) {
      if (localResult.ok) {
        return {
          ok: true,
          stdout: neutralJsonFor(eventType),
          appended: localResult,
        };
      }
      return {
        ok: false,
        stdout: neutralJsonFor(eventType),
        reason: 'capture_disabled',
      };
    }
    if (!captureAllowed(envelope.project, env)) {
      return {
        ok: false,
        stdout: neutralJsonFor(eventType),
        reason: 'capture_disabled',
      };
    }
    store = openStore();
    const appended = store.appendEvents([safeEnvelope], { now });
    return {
      ok: true,
      stdout: neutralJsonFor(eventType),
      appended,
    };
  } catch (error) {
    const code = errorCode(error);
    safeLogError(
      recordError,
      {
        captured_at: capturedAt,
        host: 'antigravity',
        event_type: eventType,
        error_code: code,
      },
      env,
    );
    return {
      ok: false,
      stdout: neutralJsonFor(eventType),
      error_code: code,
    };
  } finally {
    try {
      store?.close?.();
    } catch {
      // Closing the capture store must not affect the host task.
    }
  }
}

export function main(env = process.env) {
  let stdinText = '';
  try {
    stdinText = readFileSync(0, 'utf8');
  } catch (error) {
    const code = errorCode(error);
    appendCaptureError(
      {
        captured_at: new Date().toISOString(),
        host: 'antigravity',
        event_type: null,
        error_code: code,
      },
      env,
    );
    const stdout = neutralJsonFor(null);
    process.stdout.write(stdout);
    process.exitCode = 0;
    return { ok: false, stdout, error_code: code };
  }
  const result = runAntigravityHook({ stdinText, env });
  process.stdout.write(result.stdout);
  process.exitCode = 0;
  return result;
}

function normalizeRealPath(filePath) {
  const resolved = path.resolve(filePath);
  let real;
  try {
    real = realpathSync(resolved);
  } catch {
    real = resolved;
  }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  return (
    normalizeRealPath(process.argv[1]) ===
    normalizeRealPath(fileURLToPath(import.meta.url))
  );
}

if (isDirectInvocation()) {
  main();
}
