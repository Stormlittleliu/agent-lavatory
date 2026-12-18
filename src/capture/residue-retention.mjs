import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { preferredEnvValue, resolveDefaultDataDir } from '../core/project.mjs';
import { RESIDUE_DB_FILE, RESIDUE_HOSTS } from './residue-schema.mjs';

const BUSY_TIMEOUT_MS = 10000;
const HOST_SET = new Set(RESIDUE_HOSTS);
const ALLOWED_PURGE_OPTIONS = new Set(['dataDir', 'session', 'before', 'host', 'apply', 'now']);
const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[Tt](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:([Zz])|([+-])(\d{2}):(\d{2}))?)?$/;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS residue_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  schema_version INTEGER NOT NULL,
  project TEXT,
  host TEXT NOT NULL,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 0),
  parent_session_id TEXT,
  agent_id TEXT,
  agent_path TEXT,
  event_type TEXT NOT NULL,
  turn TEXT,
  step TEXT,
  occurred_at INTEGER NOT NULL,
  captured_at INTEGER NOT NULL,
  cwd TEXT,
  payload_json TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  redactions_json TEXT NOT NULL,
  truncated INTEGER NOT NULL CHECK (truncated IN (0, 1)),
  original_bytes INTEGER NOT NULL,
  UNIQUE (host, session_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_residue_project_time
  ON residue_events (project, host, captured_at);
CREATE TABLE IF NOT EXISTS residue_seq_highwater (
  host TEXT NOT NULL,
  session_id TEXT NOT NULL,
  max_seq INTEGER NOT NULL CHECK (max_seq >= 0),
  PRIMARY KEY (host, session_id)
);
CREATE TABLE IF NOT EXISTS retention_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purged_at INTEGER NOT NULL,
  criteria_json TEXT NOT NULL,
  deleted_count INTEGER NOT NULL
);
`;

const UPSERT_HIGHWATER_SQL = `
INSERT INTO residue_seq_highwater (host, session_id, max_seq)
VALUES (?, ?, ?)
ON CONFLICT (host, session_id) DO UPDATE SET
  max_seq = MAX(residue_seq_highwater.max_seq, excluded.max_seq)
`;

const INSERT_RETENTION_LOG_SQL = `
INSERT INTO retention_log (purged_at, criteria_json, deleted_count)
VALUES (?, ?, ?)
`;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertHost(host) {
  if (typeof host !== 'string' || !HOST_SET.has(host)) {
    throw new TypeError(`host must be one of ${RESIDUE_HOSTS.join(', ')}`);
  }
  return host;
}

function assertSessionId(sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.includes('\u0000')) {
    throw new TypeError('session must be a non-empty string without NUL');
  }
  return sessionId;
}

function parseIsoTimestamp(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError('before must be a non-empty ISO-8601 string');
  }
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (!match) {
    throw new TypeError('before must be a valid ISO-8601 timestamp');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new TypeError('before has an invalid calendar date');
  }
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    throw new TypeError('before has an invalid calendar date');
  }
  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] === undefined ? 0 : Number(match[6]);
    if (hour > 23 || minute > 59 || second > 59) {
      throw new TypeError('before has an invalid time');
    }
    if (match[10] !== undefined) {
      const tzHour = Number(match[10]);
      const tzMinute = Number(match[11]);
      if (tzHour > 23 || tzMinute > 59) {
        throw new TypeError('before has an invalid timezone offset');
      }
    }
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new TypeError('before must be a valid ISO-8601 timestamp');
  }
  return Math.trunc(ms);
}

function resolveDataDir(options) {
  let dataDir;
  if (options.dataDir !== undefined) {
    if (typeof options.dataDir !== 'string' || !path.isAbsolute(options.dataDir)) {
      throw new Error('dataDir must be an absolute path');
    }
    dataDir = path.normalize(options.dataDir);
  } else {
    const envHome = preferredEnvValue(process.env, 'LAVATORY_HOME', 'PROJECT_DOCS_HOME');
    if (envHome !== undefined) {
      if (!path.isAbsolute(envHome)) {
        throw new Error('LAVATORY_HOME must be an absolute path');
      }
      dataDir = path.normalize(envHome);
    } else {
      dataDir = resolveDefaultDataDir();
    }
  }
  mkdirSync(dataDir, { recursive: true });
  return dataDir;
}

function openRetentionDb(options) {
  const dataDir = resolveDataDir(options);
  const dbPath = path.join(dataDir, RESIDUE_DB_FILE);
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(SCHEMA_SQL);
  return db;
}

function closeRetentionDb(db) {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
  }
  db.close();
}

/**
 * Dry-run or apply mechanical residue retention by session, captured_at cutoff,
 * and/or host. Records sequence high-water marks before deleting and appends a
 * metadata-only audit entry to retention_log when apply is true.
 *
 * @param {{
 *   dataDir?: string,
 *   session?: string,
 *   before?: string,
 *   host?: string,
 *   apply?: boolean,
 *   now?: number,
 * }} [options]
 */
export function purgeResidue(options = {}) {
  if (!isPlainObject(options)) {
    throw new TypeError('purge options must be an object');
  }
  for (const key of Object.keys(options)) {
    if (!ALLOWED_PURGE_OPTIONS.has(key)) {
      throw new TypeError(`Unknown purge option: ${key}`);
    }
  }
  if (options.apply !== undefined && typeof options.apply !== 'boolean') {
    throw new TypeError('apply must be a boolean');
  }
  if (options.now !== undefined && !Number.isFinite(options.now)) {
    throw new TypeError('now must be a finite number');
  }

  const apply = options.apply === true;
  const session = options.session === undefined ? undefined : assertSessionId(options.session);
  const host = options.host === undefined ? undefined : assertHost(options.host);
  const beforeMs = options.before === undefined ? undefined : parseIsoTimestamp(options.before);

  if (session === undefined && host === undefined && beforeMs === undefined) {
    throw new TypeError('At least one of session, before, or host is required');
  }

  const where = [];
  const args = [];
  const criteria = {};
  if (session !== undefined) {
    where.push('session_id = ?');
    args.push(session);
    criteria.session = session;
  }
  if (beforeMs !== undefined) {
    where.push('captured_at < ?');
    args.push(beforeMs);
    criteria.before = options.before;
    criteria.before_ms = beforeMs;
  }
  if (host !== undefined) {
    where.push('host = ?');
    args.push(host);
    criteria.host = host;
  }

  const whereSql = where.join(' AND ');
  const groupSql = `
    SELECT host, session_id, MAX(seq) AS max_seq, COUNT(*) AS event_count
    FROM residue_events
    WHERE ${whereSql}
    GROUP BY host, session_id
    ORDER BY host ASC, session_id ASC
  `;

  const db = openRetentionDb(options);
  try {
    if (!apply) {
      const groups = db.prepare(groupSql).all(...args);
      const matchedCount = groups.reduce((sum, row) => sum + Number(row.event_count), 0);
      return {
        ok: true,
        applied: false,
        dry_run: true,
        criteria,
        matched_count: matchedCount,
        deleted_count: 0,
        affected_sessions: groups.length,
      };
    }

    const purgedAt = options.now === undefined ? Date.now() : Math.trunc(options.now);
    const stmtGroups = db.prepare(groupSql);
    const stmtHighwater = db.prepare(UPSERT_HIGHWATER_SQL);
    const stmtDelete = db.prepare(`DELETE FROM residue_events WHERE ${whereSql}`);
    const stmtLog = db.prepare(INSERT_RETENTION_LOG_SQL);

    db.exec('BEGIN IMMEDIATE');
    try {
      const groups = stmtGroups.all(...args);
      const matchedCount = groups.reduce((sum, row) => sum + Number(row.event_count), 0);
      for (const row of groups) {
        stmtHighwater.run(row.host, row.session_id, Number(row.max_seq));
      }
      const deleteResult = stmtDelete.run(...args);
      const deletedCount = Number(deleteResult.changes);
      const logResult = stmtLog.run(purgedAt, JSON.stringify(criteria), deletedCount);
      db.exec('COMMIT');

      return {
        ok: true,
        applied: true,
        dry_run: false,
        criteria,
        matched_count: matchedCount,
        deleted_count: deletedCount,
        affected_sessions: groups.length,
        retention_log_id: Number(logResult.lastInsertRowid),
        purged_at: purgedAt,
      };
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
      }
      throw error;
    }
  } finally {
    closeRetentionDb(db);
  }
}

/**
 * List metadata-only audit entries from retention_log.
 *
 * @param {{ dataDir?: string, limit?: number }} [options]
 */
export function listRetentionLog(options = {}) {
  if (!isPlainObject(options)) {
    throw new TypeError('listRetentionLog options must be an object');
  }
  const limit = options.limit === undefined ? 100 : options.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new TypeError('limit must be an integer between 1 and 1000');
  }
  const db = openRetentionDb(options);
  try {
    const rows = db
      .prepare('SELECT id, purged_at, criteria_json, deleted_count FROM retention_log ORDER BY id DESC LIMIT ?')
      .all(limit);
    return rows.map((row) => ({
      id: Number(row.id),
      purged_at: Number(row.purged_at),
      criteria: JSON.parse(row.criteria_json),
      deleted_count: Number(row.deleted_count),
    }));
  } finally {
    closeRetentionDb(db);
  }
}
