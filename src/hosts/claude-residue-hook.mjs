#!/usr/bin/env node
import { appendFileSync, mkdirSync, realpathSync } from 'node:fs';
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
      host: 'claude',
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

function resolveEventProject(input, env) {
  if (typeof input.cwd === 'string' && input.cwd.length > 0) {
    try {
      return resolveProject({ cwd: input.cwd, env });
    } catch {
      // Fall through to an explicit project variable or unscoped capture.
    }
  }
  return preferredEnvValue(env, 'LAVATORY_PROJECT', 'PROJECT_DOCS_PROJECT') ?? null;
}

function optionalNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Mechanically map one Claude Code hook stdin object to a residue envelope.
 * No semantic interpretation, content dedupe, transcript parsing, or filtering is done.
 */
export function mapClaudeHookToResidueEvent(
  input,
  { env = process.env, now = Date.now(), projectOverride } = {},
) {
  if (!isPlainObject(input)) throw new TypeError('hook input must be a JSON object');
  if (
    typeof input.hook_event_name !== 'string' ||
    input.hook_event_name.length === 0
  ) {
    throw new TypeError('hook_event_name must be a non-empty string');
  }
  if (typeof input.session_id !== 'string' || input.session_id.length === 0) {
    throw new TypeError('session_id must be a non-empty string');
  }
  return {
    host: 'claude',
    project:
      projectOverride !== undefined
        ? projectOverride
        : resolveEventProject(input, env),
    session_id: input.session_id,
    // Preserve verifiable parent_session_id when provided; unknown/empty stays null.
    parent_session_id: optionalNonEmptyString(input.parent_session_id) ?? optionalNonEmptyString(input.parentSessionId),
    agent_id: optionalNonEmptyString(input.agent_id) ?? optionalNonEmptyString(input.agentId),
    agent_path: optionalNonEmptyString(input.agent_path) ?? optionalNonEmptyString(input.agentPath),
    event_type: input.hook_event_name,
    turn: input.turn_id ?? null,
    step: null,
    occurred_at: now,
    cwd: optionalNonEmptyString(input.cwd),
    payload: input,
  };
}

/**
 * Capture one Claude Code hook event. All failures are isolated: the function
 * returns a result instead of throwing, always keeps stdout empty (''), and
 * records only a minimal error code in the capture-side error log.
 */
export function runClaudeHook({
  rawInput,
  env = process.env,
  now = Date.now(),
  storeFactory,
  errorLog = appendCaptureError,
} = {}) {
  const openStore =
    typeof storeFactory === 'function'
      ? storeFactory
      : () => openResidueStore(resolveStoreOptions(env));
  const capturedAt = Number.isFinite(now)
    ? new Date(now).toISOString()
    : new Date().toISOString();
  let eventType = null;
  let store;
  try {
    let input;
    try {
      input = JSON.parse(rawInput);
    } catch (error) {
      safeLogError(
        errorLog,
        {
          captured_at: capturedAt,
          host: 'claude',
          event_type: null,
          error_code: errorCode(error),
        },
        env,
      );
      return { ok: false, stdout: '' };
    }
    if (isPlainObject(input) && typeof input.hook_event_name === 'string') {
      eventType = input.hook_event_name;
    }
    const envelope = mapClaudeHookToResidueEvent(input, { env, now });
    const safeEnvelope = {
      ...envelope,
      payload: publicPayload(envelope.host, envelope.event_type, envelope.payload),
    };
    const localResult = captureLocal(safeEnvelope, env, now);
    if (localResult !== null) {
      if (localResult.ok) {
        return {
          ok: true,
          stdout: '',
          appended: localResult,
        };
      }
      return { ok: false, stdout: '' };
    }
    if (!envelope.project || !captureAllowed(envelope.project, env)) {
      return { ok: false, stdout: '' };
    }
    store = openStore();
    const appended = store.appendEvents([safeEnvelope], { now });
    return {
      ok: true,
      stdout: '',
      appended,
    };
  } catch (error) {
    safeLogError(
      errorLog,
      {
        captured_at: capturedAt,
        host: 'claude',
        event_type: eventType,
        error_code: errorCode(error),
      },
      env,
    );
    return { ok: false, stdout: '' };
  } finally {
    try {
      store?.close?.();
    } catch {
      // Closing the capture store must not affect the host task.
    }
  }
}

async function readStdin(stream = process.stdin) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function main(env = process.env) {
  let rawInput = '';
  try {
    rawInput = await readStdin();
  } catch (error) {
    appendCaptureError(
      {
        captured_at: new Date().toISOString(),
        host: 'claude',
        event_type: null,
        error_code: errorCode(error),
      },
      env,
    );
    process.exitCode = 0;
    return { ok: false, stdout: '' };
  }
  const result = runClaudeHook({ rawInput, env });
  if (result.stdout.length > 0) process.stdout.write(result.stdout);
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
  await main();
}
