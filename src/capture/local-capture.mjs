import fs from 'node:fs';
import path from 'node:path';
import { resolveLocalProject } from '../core/local-project.mjs';
import { captureAllowed } from '../history/history-public.mjs';
import { isLocalCaptureRegistered } from './local-capture-registry.mjs';
import { preferredEnvValue, resolveDefaultDataDir } from '../core/project.mjs';
import { openResidueStore } from './residue.mjs';
import { normalizeResidueEvent } from './residue-schema.mjs';

function denied() {
  return { ok: false, code: 'CAPTURE_DENIED' };
}

function hasExplicitRoot(env) {
  if (!env || typeof env !== 'object') return false;
  return Object.prototype.hasOwnProperty.call(env, 'LAVATORY_ROOT') && env.LAVATORY_ROOT !== undefined;
}

function directoryRealPath(value) {
  try {
    const real = fs.realpathSync.native(value);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

function canonicalizeExistingAncestor(value) {
  let current = path.resolve(value);
  const missing = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return missing.length === 0 ? real : path.join(real, ...missing.reverse());
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
        return null;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return null;
      }
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function comparablePath(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function samePath(left, right) {
  return comparablePath(left) === comparablePath(right);
}

function sameDirectory(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  if (samePath(left, right)) return true;
  const leftReal = directoryRealPath(left);
  const rightReal = directoryRealPath(right);
  return Boolean(leftReal && rightReal && samePath(leftReal, rightReal));
}

function isInside(root, candidate) {
  const rel = path.relative(comparablePath(root), comparablePath(candidate));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function sameSeq(left, right) {
  return left === right || (
    left !== undefined && left !== null &&
    right !== undefined && right !== null &&
    String(left) === String(right)
  );
}

function resultSeq(result) {
  const first = result && Array.isArray(result.results) ? result.results[0] : null;
  return first ? first.seq : undefined;
}

function failed(result) {
  if (!result || typeof result !== 'object') return true;
  if (result.ok === false) return true;
  if (Number(result.conflicts) > 0) return true;
  const first = Array.isArray(result.results) ? result.results[0] : null;
  return Boolean(first && typeof first.status === 'string' && first.status.toLowerCase().includes('conflict'));
}

function safeError(seq, reason) {
  const shown = seq === undefined || seq === null ? 'unknown' : String(seq);
  const error = new Error('local capture failed at seq ' + shown + ': ' + reason);
  error.code = 'LOCAL_CAPTURE_FAILED';
  if (seq !== undefined && seq !== null) error.seq = seq;
  return error;
}

function validLocal(local) {
  return Boolean(
    local &&
    typeof local === 'object' &&
    typeof local.root === 'string' &&
    local.root.length > 0 &&
    typeof local.project === 'string' &&
    local.project.length > 0 &&
    typeof local.dataDir === 'string' &&
    local.dataDir.length > 0
  );
}

export function captureLocal(envelope, env = process.env, now = Date.now()) {
  const activeEnv = env && typeof env === 'object' ? env : {};
  const event = envelope && typeof envelope === 'object' ? envelope : {};
  const cwd = typeof event.cwd === 'string' && event.cwd.length > 0 ? event.cwd : null;
  const explicitRoot = hasExplicitRoot(activeEnv);

  if (!cwd || !path.isAbsolute(cwd)) {
    return explicitRoot ? denied() : null;
  }

  let physical;
  try {
    physical = resolveLocalProject({ cwd, env: {} });
  } catch (error) {
    if (explicitRoot || error?.code !== 'LAVATORY_CWD_INVALID') {
      return denied();
    }
    let realTarget;
    try {
      realTarget = fs.realpathSync.native(cwd);
    } catch (realError) {
      if (realError?.code === 'ENOENT' || realError?.code === 'ENOTDIR') {
        return null;
      }
      return denied();
    }
    let stat;
    try {
      stat = fs.statSync(realTarget);
    } catch (statError) {
      if (statError?.code === 'ENOENT' || statError?.code === 'ENOTDIR') {
        return null;
      }
      return denied();
    }
    if (!stat.isDirectory()) {
      return denied();
    }
    try {
      const targetPhysical = resolveLocalProject({ cwd: realTarget, env: {} });
      return targetPhysical ? denied() : null;
    } catch {
      return denied();
    }
  }

  if (!explicitRoot && !physical) {
    return null;
  }

  let local;
  try {
    local = resolveLocalProject({ cwd, env: activeEnv });
  } catch {
    return denied();
  }

  if (!local || !physical || !validLocal(local) || !validLocal(physical)) {
    return denied();
  }

  const rootReal = directoryRealPath(local.root);
  const physicalRootReal = directoryRealPath(physical.root);
  if (!rootReal || !physicalRootReal) return denied();
  if (!samePath(rootReal, physicalRootReal)) return denied();
  if (local.project !== physical.project) return denied();

  if (explicitRoot) {
    const explicitValue = activeEnv.LAVATORY_ROOT;
    if (typeof explicitValue !== 'string' || !path.isAbsolute(explicitValue)) return denied();
    const explicitReal = directoryRealPath(explicitValue);
    if (!explicitReal || !samePath(explicitReal, rootReal)) return denied();
  }

  const cwdReal = directoryRealPath(cwd);
  if (!cwdReal || !isInside(rootReal, cwdReal)) return denied();

  if (!path.isAbsolute(local.dataDir)) return denied();
  if (explicitRoot && !captureAllowed(local.project, activeEnv)) return denied();

  let userDataDir;
  try {
    userDataDir = preferredEnvValue(activeEnv, 'LAVATORY_HOME', 'PROJECT_DOCS_HOME') ?? resolveDefaultDataDir();
  } catch {
    return denied();
  }
  if (typeof userDataDir !== 'string' || !path.isAbsolute(userDataDir)) return denied();
  const userCanonical = canonicalizeExistingAncestor(userDataDir);
  if (!userCanonical) return denied();
  const lavatoryDir = path.join(rootReal, '.lavatory');
  const lavatoryDirReal = directoryRealPath(lavatoryDir) ?? lavatoryDir;
  if (
    sameDirectory(userDataDir, local.dataDir) ||
    sameDirectory(userDataDir, local.root) ||
    isInside(rootReal, userCanonical) ||
    isInside(lavatoryDirReal, userCanonical) ||
    isInside(local.root, userDataDir) ||
    isInside(path.join(local.root, '.lavatory'), userDataDir)
  ) {
    return denied();
  }

  if (!explicitRoot) {
    let registered = false;
    try {
      registered = isLocalCaptureRegistered({
        root: rootReal,
        project: local.project,
        userDataDir,
      });
    } catch {
      return denied();
    }
    if (!registered) {
      return denied();
    }
  }

  let expectedPayloadHash;
  let expectedEventType = event.event_type;
  try {
    const normalized = normalizeResidueEvent({ ...event, project: local.project }, { now });
    expectedPayloadHash = normalized && normalized.payload_sha256;
    if (normalized && normalized.event_type !== undefined) {
      expectedEventType = normalized.event_type;
    }
  } catch {
    throw safeError(event.seq, 'event normalization failed');
  }
  if (typeof expectedPayloadHash !== 'string' || expectedPayloadHash.length === 0) {
    throw safeError(event.seq, 'event normalization failed');
  }

  let userStore;
  let projectStore;
  let seq = event.seq;
  let seqFloor;

  try {
    if ((seq === undefined || seq === null) && fs.existsSync(path.join(local.dataDir, 'residue.sqlite'))) {
      try {
        projectStore = openResidueStore({ dataDir: local.dataDir });
      } catch {
        throw safeError(seq, 'project store open failed');
      }
      let sessions;
      try {
        sessions = projectStore.listSessions({ project: local.project, host: event.host });
      } catch {
        throw safeError(seq, 'project store read failed');
      }
      if (!Array.isArray(sessions)) {
        throw safeError(seq, 'project store read failed');
      }
      const existingSession = sessions.find((row) => row && row.session_id === event.session_id);
      if (existingSession) {
        const maxSeq = Number(existingSession.max_seq);
        if (!Number.isSafeInteger(maxSeq) || maxSeq < 0 || maxSeq >= Number.MAX_SAFE_INTEGER) {
          throw safeError(seq, 'project store read failed');
        }
        seqFloor = maxSeq + 1;
      }
    }

    try {
      userStore = openResidueStore({ dataDir: userDataDir });
    } catch {
      throw safeError(seq, 'user store open failed');
    }

    let userResult;
    try {
      userResult = userStore.appendEvents([{ ...event, project: local.project }], {
        now,
        ...(seqFloor === undefined ? {} : { seqFloor }),
      });
    } catch {
      throw safeError(seq, 'user store append failed');
    }

    if (failed(userResult) || !Array.isArray(userResult.results) || userResult.results.length === 0) {
      const failedSeq = resultSeq(userResult) ?? seq;
      throw safeError(failedSeq, 'user store conflict or failure');
    }

    const first = userResult.results[0];
    if (!first || first.seq === undefined || first.seq === null) {
      throw safeError(seq, 'user store result missing seq');
    }
    seq = first.seq;

    const userEvent = { ...event, project: local.project, seq };

    let userRows;
    try {
      userRows = userStore.readSession({
        host: userEvent.host,
        session_id: userEvent.session_id,
        fromSeq: seq,
        limit: 1,
      });
    } catch {
      throw safeError(seq, 'user store readback failed');
    }
    if (!Array.isArray(userRows)) {
      throw safeError(seq, 'user store readback failed');
    }
    const userRecord = userRows.find((row) => row && sameSeq(row.seq, seq)) ?? null;
    if (
      !userRecord ||
      userRecord.project !== local.project ||
      userRecord.event_type !== expectedEventType ||
      userRecord.payload_sha256 !== expectedPayloadHash
    ) {
      throw safeError(seq, 'user store readback mismatch');
    }

    if (!projectStore) {
      try {
        projectStore = openResidueStore({ dataDir: local.dataDir });
      } catch {
        throw safeError(seq, 'project store open failed');
      }
    }

    let existingRows;
    try {
      existingRows = projectStore.readSession({
        host: userEvent.host,
        session_id: userEvent.session_id,
        fromSeq: seq,
        limit: 1,
      });
    } catch {
      throw safeError(seq, 'project store read failed');
    }
    if (!Array.isArray(existingRows)) {
      throw safeError(seq, 'project store read failed');
    }

    const existing = existingRows.find((row) => row && sameSeq(row.seq, seq)) ?? null;
    if (existing) {
      const matches = existing.project === local.project &&
        existing.event_type === expectedEventType &&
        existing.payload_sha256 === expectedPayloadHash;
      if (!matches) {
        throw safeError(seq, 'project store conflict');
      }
    }

    let projectResult;
    try {
      projectResult = projectStore.appendEvents([{ ...event, project: local.project, seq }], { now });
    } catch {
      throw safeError(seq, 'project store append failed');
    }
    if (failed(projectResult)) {
      const failedSeq = resultSeq(projectResult) ?? seq;
      throw safeError(failedSeq, 'project store conflict or failure');
    }
    return projectResult;
  } finally {
    try {
      if (projectStore) projectStore.close();
    } finally {
      if (userStore) userStore.close();
    }
  }
}
