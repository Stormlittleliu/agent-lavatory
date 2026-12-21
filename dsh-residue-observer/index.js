import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { openResidueStore } from '../src/capture/residue.mjs';
import { preferredEnvValue, resolveDefaultDataDir, resolveProject } from '../src/core/project.mjs';
import { captureAllowed, publicPayload } from '../src/history/history-public.mjs';
import { captureLocal } from '../src/capture/local-capture.mjs';

export const name = 'dsh-residue-observer';
export const inject = [];

const ERROR_LOG_FILE = 'residue-capture-errors.jsonl';
const HOST = 'dsh';
const ERROR_CODE = 'capture_failed';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeEnv(value) {
  return value !== null && typeof value === 'object' ? value : {};
}

function optionalString(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function safeResolveProject(cwd, env) {
  try {
    const safeEnv = normalizeEnv(env);
    const cwdValue = optionalString(cwd);
    const explicitProject = optionalString(
      preferredEnvValue(
        safeEnv,
        'LAVATORY_PROJECT',
        'PROJECT_DOCS_PROJECT',
      ),
    );
    if (cwdValue === null && explicitProject === null) {
      return null;
    }
    const project = resolveProject({
      cwd: explicitProject === null ? (cwdValue ?? undefined) : undefined,
      env: safeEnv,
    });
    return project === undefined || project === null || project === '' ? null : project;
  } catch {
    return null;
  }
}

/**
 * Mechanical DSH (session, event) -> residue envelope mapping.
 * No summarization, importance score, classification or content-based dedupe.
 * Payload is kept raw for legacy mapper compatibility; the observer sanitizes it
 * with publicPayload before capture is evaluated.
 */
export function mapDshEventToResidueEvent(session, event, env = {}) {
  if (!session || typeof session !== 'object') {
    throw new TypeError('session must be an object');
  }
  if (!isPlainObject(event)) {
    throw new TypeError('event must be an object');
  }
  const header = isPlainObject(session.header) ? session.header : {};
  const sessionId = optionalString(session.id) ?? optionalString(header.id);
  if (sessionId === null) throw new TypeError('session.id is required');
  const eventType = optionalString(event.type);
  if (eventType === null) throw new TypeError('event.type is required');
  const cwd = optionalString(header.cwd) ?? optionalString(session.cwd);
  const data = event.data;
  const seq = Number.isInteger(event.seq) && event.seq >= 0 ? event.seq : undefined;
  const parentSessionId =
    optionalString(header.parentSession) ??
    optionalString(header.parentSessionId) ??
    optionalString(header.parent_session_id) ??
    optionalString(session.parentSessionId);
  const agentId = optionalString(header.agentId) ?? optionalString(session.agentId);
  const agentPath = optionalString(header.agentPath) ?? optionalString(session.agentPath);
  const envelope = {
    host: HOST,
    project: safeResolveProject(cwd, env),
    session_id: sessionId,
    event_type: eventType,
    payload: data ?? {},
  };
  if (seq !== undefined) envelope.seq = seq;
  if (cwd !== null) envelope.cwd = cwd;
  if (parentSessionId !== null) envelope.parent_session_id = parentSessionId;
  if (agentId !== null) envelope.agent_id = agentId;
  if (agentPath !== null) envelope.agent_path = agentPath;
  if (data && typeof data === 'object') {
    if (data.turn !== undefined) envelope.turn = data.turn;
    if (data.step !== undefined) envelope.step = data.step;
  }
  if (typeof event.time === 'number' || typeof event.time === 'string') {
    envelope.occurred_at = event.time;
  }
  return envelope;
}

function resolveObserverDataDir(explicitDataDir, env = process.env) {
  const safeEnv = normalizeEnv(env);
  if (explicitDataDir !== undefined) {
    if (typeof explicitDataDir !== 'string' || !path.isAbsolute(explicitDataDir)) {
      throw new Error('dataDir must be an absolute path');
    }
    return path.normalize(explicitDataDir);
  }
  const home = preferredEnvValue(safeEnv, 'LAVATORY_HOME', 'PROJECT_DOCS_HOME');
  if (home !== undefined) {
    if (!path.isAbsolute(home)) throw new Error('LAVATORY_HOME must be an absolute path');
    return path.normalize(home);
  }
  return resolveDefaultDataDir();
}

/**
 * Create an isolated observer. A supplied store is borrowed and not closed by close();
 * otherwise the observer lazily opens the residue store on its first allowed event.
 *
 * @param {{ store?: { appendEvents: Function, close?: Function }, dataDir?: string, env?: NodeJS.ProcessEnv, onError?: (error: unknown) => void }} [options]
 */
export function createDshResidueObserver(options = {}) {
  if (!isPlainObject(options)) throw new TypeError('observer options must be an object');
  const env = options.env ?? process.env;
  const localEnv =
    options.dataDir !== undefined
      ? { ...env, LAVATORY_HOME: options.dataDir }
      : env;
  let store = options.store ?? null;
  const ownsStore = options.store === undefined;
  let closed = false;

  function logError(error) {
    try {
      const dir = resolveObserverDataDir(options.dataDir, env);
      mkdirSync(dir, { recursive: true });
      const entry = {
        at: Date.now(),
        source: 'dsh-residue-observer',
        error_code: ERROR_CODE,
      };
      appendFileSync(path.join(dir, ERROR_LOG_FILE), JSON.stringify(entry) + String.fromCharCode(10), 'utf8');
    } catch {
    }
    try {
      options.onError?.(error);
    } catch {
    }
  }

  function getStore() {
    if (store === null) {
      const dataDir = resolveObserverDataDir(options.dataDir, env);
      store = openResidueStore({ dataDir });
    }
    return store;
  }

  function handleSessionEvent(session, event) {
    if (closed) return null;
    try {
      const envelope = mapDshEventToResidueEvent(session, event, env);
      const safeEnvelope = {
        ...envelope,
        payload: publicPayload('dsh', envelope.event_type, envelope.payload),
      };
      const localResult = captureLocal(safeEnvelope, localEnv);
      if (localResult !== null) {
        return localResult.ok ? localResult : null;
      }
      if (envelope.project === null || envelope.project === undefined || envelope.project === '') {
        return null;
      }
      if (!captureAllowed(envelope.project, env)) {
        return null;
      }
      return getStore().appendEvents([safeEnvelope]);
    } catch (error) {
      logError(error);
      return null;
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    if (ownsStore && store !== null) {
      try {
        store.close?.();
      } catch {
      }
    }
    store = null;
  }

  return { handleSessionEvent, close };
}

/**
 * DSH/Cordis plugin entry. This is a passive observer: it only listens to
 * session/event and never participates in pre-step/turn-stopping decisions.
 */
export function apply(ctx, config = {}) {
  if (!ctx || typeof ctx.on !== 'function') {
    throw new TypeError('ctx.on is required');
  }
  const observer = createDshResidueObserver(config);
  const off = ctx.on('session/event', (session, event) => {
    observer.handleSessionEvent(session, event);
  });
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    try {
      if (typeof off === 'function') off();
    } catch {
    }
    observer.close();
  };
}
