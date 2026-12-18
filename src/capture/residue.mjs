import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { preferredEnvValue, resolveDefaultDataDir } from '../core/project.mjs';
import {
  normalizeResidueEvent,
  RESIDUE_DB_FILE,
  RESIDUE_HOSTS,
} from './residue-schema.mjs';

const BUSY_TIMEOUT_MS = 10000;
const SQLITE_BUSY_RETRY_ATTEMPTS = 25;
const SQLITE_BUSY_BACKOFF_MIN_MS = 10;
const SQLITE_BUSY_BACKOFF_MAX_MS = 60;
const MAX_READ_LIMIT = 5000;
const DEFAULT_READ_LIMIT = 1000;
const PROJECT_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const HOST_SET = new Set(RESIDUE_HOSTS);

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
`;

const INSERT_SQL = `
INSERT INTO residue_events (
  schema_version, project, host, session_id, seq,
  parent_session_id, agent_id, agent_path, event_type, turn, step,
  occurred_at, captured_at, cwd, payload_json, payload_sha256,
  redactions_json, truncated, original_bytes
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const SELECT_EVENT_SQL = `
SELECT
  schema_version, project, host, session_id, seq,
  parent_session_id, agent_id, agent_path, event_type, turn, step,
  occurred_at, captured_at, cwd, payload_json, payload_sha256,
  redactions_json, truncated, original_bytes
FROM residue_events
`;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSqliteBusy(err) {
  return (
    err?.errcode === 5 ||
    err?.errcode === 517 ||
    /SQLITE_BUSY|database is locked/i.test(String(err?.message || ''))
  );
}

function sleepSyncMs(delayMs) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
}

function sqliteBusyBackoffMs() {
  const span = SQLITE_BUSY_BACKOFF_MAX_MS - SQLITE_BUSY_BACKOFF_MIN_MS + 1;
  return SQLITE_BUSY_BACKOFF_MIN_MS + Math.floor(Math.random() * span);
}

function assertHost(host, label = 'host') {
  if (typeof host !== 'string' || !HOST_SET.has(host)) {
    throw new TypeError(`${label} must be one of ${RESIDUE_HOSTS.join(', ')}`);
  }
  return host;
}

function assertProjectFilter(project) {
  if (project === undefined || project === null) return project;
  if (typeof project !== 'string' || !PROJECT_RE.test(project)) {
    throw new TypeError('project must match /^[a-z0-9][a-z0-9._-]{0,79}$/');
  }
  return project;
}

function assertSessionId(sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.includes('\u0000')) {
    throw new TypeError('sessionId must be a non-empty string without NUL');
  }
  return sessionId;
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

function toEvent(row) {
  return {
    schema_version: row.schema_version,
    project: row.project,
    host: row.host,
    session_id: row.session_id,
    seq: row.seq,
    parent_session_id: row.parent_session_id,
    agent_id: row.agent_id,
    agent_path: row.agent_path,
    event_type: row.event_type,
    turn: row.turn,
    step: row.step,
    occurred_at: row.occurred_at,
    captured_at: row.captured_at,
    cwd: row.cwd,
    payload: JSON.parse(row.payload_json),
    payload_sha256: row.payload_sha256,
    redactions: JSON.parse(row.redactions_json),
    truncated: row.truncated === 1,
    original_bytes: row.original_bytes,
  };
}

/**
 * Open the append-only automatic capture store.
 * This store is separate from docs.sqlite; it never calls the document store.
 *
 * @param {{ dataDir?: string }} [options]
 */
export function openResidueStore(options = {}) {
  if (options === undefined) options = {};
  if (!isPlainObject(options)) throw new TypeError('openResidueStore requires an options object');

  const dataDir = resolveDataDir(options);
  const dbPath = path.join(dataDir, RESIDUE_DB_FILE);
  const db = new DatabaseSync(dbPath);
  let stmtInsert;
  let stmtExisting;
  let stmtNextSeq;
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    for (let attempt = 0; attempt < SQLITE_BUSY_RETRY_ATTEMPTS; attempt += 1) {
      try {
        const journalMode = String(
          db.prepare('PRAGMA journal_mode').get()?.journal_mode || '',
        ).toLowerCase();
        if (journalMode !== 'wal') {
          db.exec('PRAGMA journal_mode = WAL');
        }
        const existingTables = db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('residue_events', 'residue_seq_highwater')",
          )
          .all();
        if (existingTables.length < 2) {
          db.exec('BEGIN IMMEDIATE');
          try {
            db.exec(SCHEMA_SQL);
            db.exec('COMMIT');
          } catch (error) {
            try {
              db.exec('ROLLBACK');
            } catch {
            }
            throw error;
          }
        }
        break;
      } catch (error) {
        if (!isSqliteBusy(error) || attempt === SQLITE_BUSY_RETRY_ATTEMPTS - 1) {
          throw error;
        }
        sleepSyncMs(sqliteBusyBackoffMs());
      }
    }
    stmtInsert = db.prepare(INSERT_SQL);
    stmtExisting = db.prepare(
      'SELECT project, event_type, payload_sha256 FROM residue_events WHERE host = ? AND session_id = ? AND seq = ?',
    );
    stmtNextSeq = db.prepare(
      'SELECT MAX(' +
        'COALESCE((SELECT MAX(seq) FROM residue_events WHERE host = ? AND session_id = ?), 0), ' +
        'COALESCE((SELECT max_seq FROM residue_seq_highwater WHERE host = ? AND session_id = ?), 0)' +
        ') + 1 AS next_seq',
    );
  } catch (error) {
    try {
      db.close();
    } catch {
    }
    throw error;
  }
  let closed = false;

  function assertOpen() {
    if (closed) throw new Error('Residue store is closed');
  }

  /**
   * Normalize and append raw host events. Validation is completed for the whole
   * batch before any write. Sequence-less events get a per-(host, session_id)
   * monotonic number inside the write transaction.
   *
   * @param {Record<string, any> | Record<string, any>[]} events
   * @param {{ now?: number, maxPayloadBytes?: number, seqFloor?: number }} [appendOptions]
   */
  function appendEvents(events, appendOptions = {}) {
    assertOpen();
    if (!isPlainObject(appendOptions)) throw new TypeError('append options must be an object');
    if (
      appendOptions.seqFloor !== undefined &&
      (!Number.isSafeInteger(appendOptions.seqFloor) || appendOptions.seqFloor < 0)
    ) {
      throw new TypeError('seqFloor must be a non-negative safe integer');
    }
    const seqFloor = appendOptions.seqFloor === undefined ? 0 : appendOptions.seqFloor;
    const list = Array.isArray(events) ? events : [events];
    const now = Number.isFinite(appendOptions.now) ? Math.trunc(appendOptions.now) : Date.now();
    const normalized = list.map((event, index) => {
      try {
        return normalizeResidueEvent(event, {
          now,
          ...(appendOptions.maxPayloadBytes === undefined
            ? {}
            : { maxPayloadBytes: appendOptions.maxPayloadBytes }),
        });
      } catch (error) {
        throw new TypeError(`events[${index}]: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    const result = {
      ok: true,
      inserted: 0,
      duplicates: 0,
      conflicts: 0,
      results: [],
    };
    if (normalized.length === 0) return result;

    db.exec('BEGIN IMMEDIATE');
    try {
      for (let index = 0; index < normalized.length; index += 1) {
        const event = normalized[index];
        let seq = event.seq;
        if (seq === null) {
          seq = Math.max(
            Number(stmtNextSeq.get(event.host, event.session_id, event.host, event.session_id).next_seq),
            seqFloor,
          );
        }
        const existing = stmtExisting.get(event.host, event.session_id, seq);
        let status;
        if (existing !== undefined) {
          status = (
            existing.project === event.project &&
            existing.event_type === event.event_type &&
            existing.payload_sha256 === event.payload_sha256
          ) ? 'duplicate' : 'conflict';
        } else {
          stmtInsert.run(
            event.schema_version,
            event.project,
            event.host,
            event.session_id,
            seq,
            event.parent_session_id,
            event.agent_id,
            event.agent_path,
            event.event_type,
            event.turn,
            event.step,
            event.occurred_at,
            event.captured_at,
            event.cwd,
            event.payload_json,
            event.payload_sha256,
            JSON.stringify(event.redactions),
            event.truncated ? 1 : 0,
            event.original_bytes,
          );
          status = 'inserted';
        }
        result.results.push({
          index,
          host: event.host,
          session_id: event.session_id,
          seq,
          status,
        });
        if (status === 'inserted') result.inserted += 1;
        else if (status === 'duplicate') result.duplicates += 1;
        else result.conflicts += 1;
      }
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
      }
      throw error;
    }
    return result;
  }

  function listSessions(filters = {}) {
    assertOpen();
    if (!isPlainObject(filters)) throw new TypeError('list options must be an object');
    const { project, host } = filters;
    assertProjectFilter(project);
    if (host !== undefined) assertHost(host);
    const where = [];
    const args = [];
    if (project !== undefined) {
      where.push(project === null ? 'project IS NULL' : 'project = ?');
      if (project !== null) args.push(project);
    }
    if (host !== undefined) {
      where.push('host = ?');
      args.push(host);
    }
    const sql = `
      SELECT
        host, session_id, project,
        COUNT(*) AS event_count,
        MIN(seq) AS min_seq,
        MAX(seq) AS max_seq,
        MIN(occurred_at) AS first_occurred_at,
        MAX(occurred_at) AS last_occurred_at,
        MIN(captured_at) AS first_captured_at,
        MAX(captured_at) AS last_captured_at
      FROM residue_events
      ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
      GROUP BY host, session_id, project
      ORDER BY last_captured_at DESC, host ASC, session_id ASC
    `;
    return db.prepare(sql).all(...args).map((row) => ({
      host: row.host,
      session_id: row.session_id,
      project: row.project,
      event_count: Number(row.event_count),
      min_seq: Number(row.min_seq),
      max_seq: Number(row.max_seq),
      first_occurred_at: row.first_occurred_at,
      last_occurred_at: row.last_occurred_at,
      first_captured_at: row.first_captured_at,
      last_captured_at: row.last_captured_at,
    }));
  }

  function readSession(options) {
    assertOpen();
    if (!isPlainObject(options)) throw new TypeError('read options must be an object');
    const host = assertHost(options.host);
    const sessionId = assertSessionId(options.session_id);
    const fromSeq = options.fromSeq === undefined ? 0 : options.fromSeq;
    const limit = options.limit === undefined ? DEFAULT_READ_LIMIT : options.limit;
    if (!Number.isInteger(fromSeq) || fromSeq < 0) {
      throw new TypeError('fromSeq must be a non-negative integer');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_READ_LIMIT) {
      throw new TypeError(`limit must be an integer between 1 and ${MAX_READ_LIMIT}`);
    }
    const project = assertProjectFilter(options.project);
    const where = ['host = ?', 'session_id = ?', 'seq >= ?'];
    const args = [host, sessionId, fromSeq];
    if (project !== undefined) {
      where.push(project === null ? 'project IS NULL' : 'project = ?');
      if (project !== null) args.push(project);
    }
    const rows = db
      .prepare(`${SELECT_EVENT_SQL} WHERE ${where.join(' AND ')} ORDER BY seq ASC LIMIT ?`)
      .all(...args, limit);
    return rows.map((row) => toEvent(row));
  }

  function exportSession(options) {
    assertOpen();
    if (!isPlainObject(options)) throw new TypeError('export options must be an object');
    assertHost(options.host);
    assertSessionId(options.session_id);
    assertProjectFilter(options.project);
    const lines = [];
    let fromSeq = 0;
    for (;;) {
      const events = readSession({
        host: options.host,
        session_id: options.session_id,
        ...(options.project === undefined ? {} : { project: options.project }),
        fromSeq,
        limit: MAX_READ_LIMIT,
      });
      if (events.length === 0) break;
      for (const event of events) {
        lines.push(JSON.stringify(event));
        fromSeq = event.seq + 1;
      }
      if (events.length < MAX_READ_LIMIT) break;
    }
    return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
  }

  function close() {
    if (closed) return;
    closed = true;
    db.close();
  }

  return { appendEvents, listSessions, readSession, exportSession, close };
}
