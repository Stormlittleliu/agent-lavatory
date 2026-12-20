import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PACKAGE_VERSION } from './version.mjs';

export const DIAGNOSTICS_MAX_BYTES = 5 * 1024 * 1024;
export const DIAGNOSTICS_MAX_FILES = 5;
export const DIAGNOSTICS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const COMPONENTS = new Set(['cli', 'mcp', 'backup', 'store', 'capture', 'doctor', 'storage', 'system']);
const OP_RE = /^[a-z0-9._-]{1,64}$/;
const REQUEST_ID_RE = /^[a-f0-9-]{8,64}$/i;
const CODE_RE = /^[A-Z0-9_]{1,64}$/;
const ROTATED_RE = /^diagnostics\.(\d+)\.jsonl$/;

export function isDebugActive(env = process.env, nowMs = Date.now()) {
  const raw = env?.LAVATORY_DEBUG_UNTIL;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return false;
  const numeric = typeof raw === 'number' ? raw : Number(raw);
  const untilMs = Number.isFinite(numeric) ? numeric : Date.parse(String(raw));
  if (!Number.isFinite(untilMs)) return false;
  const remaining = untilMs - nowMs;
  return remaining > 0 && remaining <= DAY_MS;
}

export function sanitizeDiagnosticEvent(raw = {}, { nowIso, env = process.env } = {}) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const status = source.status === 'error' ? 'error' : 'ok';
  const rawTs = typeof source.ts === 'string' && source.ts.length <= 64 && Number.isFinite(Date.parse(source.ts))
    ? source.ts : undefined;
  const fallbackTs = typeof nowIso === 'string' && Number.isFinite(Date.parse(nowIso))
    ? nowIso : new Date().toISOString();
  const ts = rawTs || fallbackTs;
  const component = COMPONENTS.has(source.component) ? source.component : 'system';
  const op = typeof source.op === 'string' && OP_RE.test(source.op) ? source.op : 'unknown';
  const request_id = typeof source.request_id === 'string' && REQUEST_ID_RE.test(source.request_id)
    ? source.request_id : crypto.randomBytes(8).toString('hex');
  const durationNumber = Number(source.duration_ms);
  const duration_ms = Number.isFinite(durationNumber) && durationNumber >= 0 ? Math.trunc(durationNumber) : 0;
  const code = typeof source.code === 'string' && CODE_RE.test(source.code)
    ? source.code : (status === 'ok' ? 'OK' : 'ERROR');

  return {
    ts,
    component,
    op,
    request_id,
    duration_ms,
    status,
    code,
    app_version: PACKAGE_VERSION,
    debug_active: isDebugActive(env),
  };
}

export function sanitizeStoredDiagnosticEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.ts !== 'string' || raw.ts.length > 64 || Number.isNaN(Date.parse(raw.ts))) {
    return null;
  }
  if (
    typeof raw.request_id !== 'string' ||
    !REQUEST_ID_RE.test(raw.request_id)
  ) {
    return null;
  }

  const status = raw.status === 'error' ? 'error' : 'ok';
  const component = COMPONENTS.has(raw.component) ? raw.component : 'system';
  const op = typeof raw.op === 'string' && OP_RE.test(raw.op) ? raw.op : 'unknown';
  const durationNumber = Number(raw.duration_ms);
  const duration_ms = Number.isFinite(durationNumber) && durationNumber >= 0
    ? Math.trunc(durationNumber)
    : 0;
  const code = typeof raw.code === 'string' && CODE_RE.test(raw.code)
    ? raw.code
    : (status === 'ok' ? 'OK' : 'ERROR');
  const app_version =
    typeof raw.app_version === 'string' &&
    /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(raw.app_version)
      ? raw.app_version
      : 'unknown';
  const debug_active = typeof raw.debug_active === 'boolean'
    ? raw.debug_active
    : false;

  return {
    ts: raw.ts,
    component,
    op,
    request_id: raw.request_id,
    duration_ms,
    status,
    code,
    app_version,
    debug_active,
  };
}

export function emitDiagnosticEvent({
  dataDir,
  component,
  op,
  status = 'ok',
  code,
  durationMs = 0,
  requestId,
  env = process.env,
  maxBytes = DIAGNOSTICS_MAX_BYTES,
  maxFiles = DIAGNOSTICS_MAX_FILES,
  maxAgeMs = DIAGNOSTICS_MAX_AGE_MS,
  nowMs = Date.now(),
} = {}) {
  try {
    if (!dataDir) return { ok: false, written: false };
    const dataStat = fs.lstatSync(dataDir);
    if (dataStat.isSymbolicLink() || !dataStat.isDirectory()) return { ok: false, written: false };

    const nowIso = new Date(nowMs).toISOString();
    const event = sanitizeDiagnosticEvent({
      ts: nowIso,
      component,
      op,
      request_id: requestId,
      duration_ms: durationMs,
      status,
      code,
    }, { nowIso, env });
    const line = `${JSON.stringify(event)}\n`;
    const lineBytes = Buffer.byteLength(line);
    const logsDir = path.join(dataDir, 'logs');
    const logPath = path.join(logsDir, 'diagnostics.jsonl');

    let logsStat;
    try {
      logsStat = fs.lstatSync(logsDir);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') return { ok: false, written: false };
      fs.mkdirSync(logsDir, { mode: 0o700 });
      logsStat = fs.lstatSync(logsDir);
    }
    if (logsStat.isSymbolicLink() || !logsStat.isDirectory()) return { ok: false, written: false };
    try { fs.chmodSync(logsDir, 0o700); } catch {}

    const cutoff = nowMs - maxAgeMs;
    for (const name of fs.readdirSync(logsDir)) {
      const match = ROTATED_RE.exec(name);
      if (!match) continue;
      const index = Number(match[1]);
      if (!Number.isSafeInteger(index) || index < 1) continue;
      const filePath = path.join(logsDir, name);
      let st;
      try { st = fs.lstatSync(filePath); } catch { continue; }
      if (st.isSymbolicLink() || !st.isFile()) continue;
      if (st.mtimeMs < cutoff) {
        try { fs.unlinkSync(filePath); } catch {}
      }
    }

    const checkCurrent = () => {
      let st;
      try {
        st = fs.lstatSync(logPath);
      } catch (err) {
        if (err && err.code === 'ENOENT') return null;
        throw err;
      }
      if (st.isSymbolicLink() || !st.isFile() || (typeof st.nlink === 'number' && st.nlink > 1)) {
        return false;
      }
      return st;
    };
    let currentStat = checkCurrent();
    if (currentStat === false) return { ok: false, written: false };

    if (currentStat && currentStat.size + lineBytes > maxBytes) {
      const keepFiles = Number.isFinite(maxFiles) && maxFiles >= 1 ? Math.trunc(maxFiles) : DIAGNOSTICS_MAX_FILES;
      const minRemove = keepFiles - 1;
      for (const name of fs.readdirSync(logsDir)) {
        const match = ROTATED_RE.exec(name);
        if (!match) continue;
        const index = Number(match[1]);
        if (!Number.isSafeInteger(index) || index < 1 || index < minRemove) continue;
        const filePath = path.join(logsDir, name);
        try {
          const st = fs.lstatSync(filePath);
          if (st.isFile() && !st.isSymbolicLink()) fs.unlinkSync(filePath);
        } catch {}
      }
      if (keepFiles <= 1) {
        fs.unlinkSync(logPath);
      } else {
        for (let i = keepFiles - 2; i >= 1; i -= 1) {
          const from = path.join(logsDir, `diagnostics.${i}.jsonl`);
          const to = path.join(logsDir, `diagnostics.${i + 1}.jsonl`);
          let exists = false;
          try {
            const st = fs.lstatSync(from);
            exists = st.isFile() && !st.isSymbolicLink();
          } catch {}
          if (!exists) continue;
          try { fs.unlinkSync(to); } catch {}
          fs.renameSync(from, to);
        }
        const first = path.join(logsDir, 'diagnostics.1.jsonl');
        try { fs.unlinkSync(first); } catch {}
        fs.renameSync(logPath, first);
      }
      currentStat = checkCurrent();
      if (currentStat === false) return { ok: false, written: false };
    }

    currentStat = checkCurrent();
    if (currentStat === false) return { ok: false, written: false };
    fs.appendFileSync(logPath, line, { mode: 0o600 });
    try { fs.chmodSync(logPath, 0o600); } catch {}
    return { ok: true, written: true, event };
  } catch {
    return { ok: false, written: false };
  }
}

export function readDiagnosticLogs({ dataDir, last = 50 } = {}) {
  const empty = { ok: true, log_dir_exists: false, count: 0, events: [] };
  if (!dataDir) return empty;
  try {
    const logsDir = path.join(dataDir, 'logs');
    let logsStat;
    try { logsStat = fs.lstatSync(logsDir); } catch { return empty; }
    if (logsStat.isSymbolicLink() || !logsStat.isDirectory()) return empty;

    const numericLast = Number(last);
    const limit = Number.isFinite(numericLast) ? Math.min(500, Math.max(1, Math.trunc(numericLast))) : 50;
    const rotated = [];
    for (const name of fs.readdirSync(logsDir)) {
      const match = ROTATED_RE.exec(name);
      if (!match) continue;
      const index = Number(match[1]);
      if (Number.isSafeInteger(index) && index >= 1) {
        rotated.push({ index, filePath: path.join(logsDir, name) });
      }
    }
    rotated.sort((a, b) => b.index - a.index);
    const files = rotated.map((entry) => entry.filePath);
    files.push(path.join(logsDir, 'diagnostics.jsonl'));

    const events = [];
    for (const filePath of files) {
      let st;
      try { st = fs.lstatSync(filePath); } catch { continue; }
      if (st.isSymbolicLink() || !st.isFile() || (typeof st.nlink === 'number' && st.nlink > 1)) continue;
      let content;
      try { content = fs.readFileSync(filePath, 'utf8'); } catch { continue; }
      for (const line of content.split(/\r?\n/)) {
        if (line.trim() === '') continue;
        let parsed;
        try { parsed = JSON.parse(line); } catch { continue; }
        const event = sanitizeStoredDiagnosticEvent(parsed);
        if (!event) continue;
        events.push(event);
      }
    }
    const result = events.slice(-limit);
    return { ok: true, log_dir_exists: true, count: result.length, events: result };
  } catch {
    return { ok: true, log_dir_exists: true, count: 0, events: [] };
  }
}
