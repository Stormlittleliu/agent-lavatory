#!/usr/bin/env node
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from './residue.mjs';
import {
  preferredEnvValue,
  resolveDefaultDataDir,
  resolveProject,
} from './project.mjs';

const NEUTRAL_JSON_EVENTS = new Set(['Stop', 'SubagentStop']);
const ERROR_LOG_NAME = 'capture-errors.jsonl';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function errorCode(error) {
  if (error && typeof error === 'object') {
    if (typeof error.code === 'string' && error.code.length > 0) return error.code;
    if (typeof error.name === 'string' && error.name.length > 0) return error.name;
  }
  return 'CAPTURE_FAILED';
}

function resolveCaptureErrorLogPath(env = process.env) {
  const configured = preferredEnvValue(env, 'LAVATORY_HOME', 'PROJECT_DOCS_HOME');
  const dataDir =
    typeof configured === 'string' && path.isAbsolute(configured)
      ? path.normalize(configured)
      : resolveDefaultDataDir();
  return path.join(dataDir, ERROR_LOG_NAME);
}

/**
 * Append a minimal capture-side error record. Never include payload text, prompts,
 * tool arguments, or secret values in this log.
 */
export function appendCaptureError(entry, env = process.env) {
  try {
    const file = resolveCaptureErrorLogPath(env);
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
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

/**
 * Mechanically map one Codex command-hook stdin object to a residue envelope.
 * No semantic interpretation, content dedupe, transcript parsing, or filtering is done.
 */
export function mapCodexHookToResidueEvent(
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
    host: 'codex',
    project:
      projectOverride !== undefined
        ? projectOverride
        : resolveEventProject(input, env),
    session_id: input.session_id,
    parent_session_id:
      typeof input.parent_session_id === 'string'
        ? input.parent_session_id
        : null,
    agent_id: typeof input.agent_id === 'string' ? input.agent_id : null,
    agent_path: typeof input.agent_path === 'string' ? input.agent_path : null,
    event_type: input.hook_event_name,
    turn: input.turn_id === undefined ? null : input.turn_id,
    step: null,
    occurred_at: now,
    cwd: typeof input.cwd === 'string' && input.cwd.length > 0 ? input.cwd : null,
    payload: input,
  };
}

function neutralJsonFor(eventType) {
  return NEUTRAL_JSON_EVENTS.has(eventType) ? '{}' : '';
}

/**
 * Capture one hook event. All failures are isolated: the function returns a
 * result instead of throwing, emits neutral JSON only for Stop/SubagentStop,
 * and records only a minimal error code in the capture-side error log.
 */
export function runCodexHook({
  rawInput,
  env = process.env,
  now = Date.now(),
  storeFactory = () => openResidueStore(),
  errorLog = appendCaptureError,
} = {}) {
  let eventType = null;
  let store;
  try {
    let input;
    try {
      input = JSON.parse(rawInput);
    } catch (error) {
      errorLog(
        {
          captured_at: new Date(now).toISOString(),
          host: 'codex',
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
    const envelope = mapCodexHookToResidueEvent(input, { env, now });
    store = storeFactory();
    const appended = store.appendEvents([envelope], { now });
    return {
      ok: true,
      stdout: neutralJsonFor(eventType),
      appended,
    };
  } catch (error) {
    errorLog(
      {
        captured_at: new Date(now).toISOString(),
        host: 'codex',
        event_type: eventType,
        error_code: errorCode(error),
      },
      env,
    );
    return { ok: false, stdout: neutralJsonFor(eventType) };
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

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const modulePath = fileURLToPath(import.meta.url);
if (
  invokedPath.length > 0 &&
  invokedPath.toLowerCase() === modulePath.toLowerCase()
) {
  let rawInput = '';
  try {
    rawInput = await readStdin();
  } catch (error) {
    appendCaptureError({
      captured_at: new Date().toISOString(),
      host: 'codex',
      event_type: null,
      error_code: errorCode(error),
    });
  }
  const result = runCodexHook({ rawInput });
  if (result.stdout.length > 0) process.stdout.write(result.stdout);
  process.exitCode = 0;
}
