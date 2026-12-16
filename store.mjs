import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { preferredEnvValue, resolveDefaultDataDir } from './project.mjs';

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const TITLE_MAX = 160;
const BODY_MAX = 100000;
const SOURCE_MAX = 200;
const BUSY_TIMEOUT_MS = 10000;
const DB_FILE = 'docs.sqlite';
const SCOPES_MAX = 12;
const SUMMARY_MAX_CODE_POINTS = 120;
const KINDS = Object.freeze([
  'note',
  'decision',
  'contract',
  'plan',
  'handoff',
  'investigation',
  'report',
]);
const KIND_SET = new Set(KINDS);
const KIND_SQL_LIST = KINDS.map((kind) => `'${kind}'`).join(', ');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidName(value) {
  return typeof value === 'string' && NAME_RE.test(value);
}

function isValidKind(value) {
  return typeof value === 'string' && KIND_SET.has(value);
}

function hasForbiddenText(value) {
  if (value.includes('\u0000')) {
    return true;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function invalidInput() {
  return { ok: false, code: 'INVALID_INPUT' };
}

function notFound() {
  return { ok: false, code: 'NOT_FOUND' };
}

function versionConflict(currentVersion) {
  return { ok: false, code: 'VERSION_CONFLICT', current_version: currentVersion };
}

function archivedFailure(currentVersion) {
  if (currentVersion === undefined) {
    return { ok: false, code: 'ARCHIVED' };
  }
  return { ok: false, code: 'ARCHIVED', current_version: currentVersion };
}

function normalizeScopes(value) {
  if (!Array.isArray(value) || value.length > SCOPES_MAX) {
    return null;
  }
  const seen = new Set();
  const scopes = [];
  for (const scope of value) {
    if (!isValidName(scope) || seen.has(scope)) {
      return null;
    }
    seen.add(scope);
    scopes.push(scope);
  }
  return scopes;
}

function parseScopes(value) {
  if (Array.isArray(value)) {
    return value.filter((scope) => typeof scope === 'string');
  }
  if (typeof value !== 'string') {
    return [];
  }
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.some((scope) => typeof scope !== 'string')) {
      return [];
    }
    return parsed;
  } catch {
    return [];
  }
}

function sameScopes(left, right) {
  if (left.length !== right.length) {
    return false;
  }
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) {
      return false;
    }
  }
  return true;
}

function summarize(body) {
  const normalized = body.replace(/\s+/g, ' ').trim();
  let summary = '';
  let codePoints = 0;
  for (const character of normalized) {
    if (codePoints >= SUMMARY_MAX_CODE_POINTS) {
      break;
    }
    summary += character;
    codePoints += 1;
  }
  return summary;
}

function toDoc(row) {
  return {
    id: row.id,
    key: row.key,
    title: row.title,
    body: row.body,
    source: row.source,
    kind: row.kind,
    scopes: parseScopes(row.scopes),
    version: row.version,
    status: row.status,
    updated_at: row.updated_at,
  };
}

function toListItem(row) {
  return {
    id: row.id,
    key: row.key,
    title: row.title,
    source: row.source,
    kind: row.kind,
    scopes: parseScopes(row.scopes),
    version: row.version,
    status: row.status,
    updated_at: row.updated_at,
    summary: summarize(row.body),
  };
}

function nextTimestamp(previous) {
  const now = Date.now();
  const previousMs = typeof previous === 'string' ? Date.parse(previous) : Number.NaN;
  if (Number.isFinite(previousMs) && now <= previousMs) {
    return new Date(previousMs + 1).toISOString();
  }
  return new Date(now).toISOString();
}

const CREATE_DOCS_SQL = `
CREATE TABLE IF NOT EXISTS docs (
  project TEXT NOT NULL,
  [key] TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'superseded', 'archived')),
  updated_at TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN (${KIND_SQL_LIST})),
  scopes TEXT NOT NULL DEFAULT '[]'
);
`;

const INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_docs_project_status_key
  ON docs (project, status, [key]);
CREATE UNIQUE INDEX IF NOT EXISTS idx_docs_one_active
  ON docs (project, [key]) WHERE status = 'active';
`;

function ensureSchema(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(CREATE_DOCS_SQL);
    const columns = new Set(
      db.prepare('PRAGMA table_info(docs)').all().map((row) => row.name),
    );
    if (!columns.has('kind')) {
      db.exec(
        `ALTER TABLE docs ADD COLUMN kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN (${KIND_SQL_LIST}))`,
      );
    }
    if (!columns.has('scopes')) {
      db.exec(`ALTER TABLE docs ADD COLUMN scopes TEXT NOT NULL DEFAULT '[]'`);
    }
    db.exec(INDEX_SQL);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
    }
    throw error;
  }
}

export function openStore(options = {}) {
  if (!isPlainObject(options)) {
    throw new TypeError('openStore requires an options object');
  }

  const project = options.project !== undefined
    ? options.project
    : preferredEnvValue(process.env, 'LAVATORY_PROJECT', 'PROJECT_DOCS_PROJECT');
  if (!isValidName(project)) {
    throw new Error('LAVATORY_PROJECT is required and must match lowercase ASCII [a-z0-9][a-z0-9._-]{0,79}');
  }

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

  const dbPath = path.join(dataDir, DB_FILE);
  let db;
  try {
    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA busy_timeout = ' + BUSY_TIMEOUT_MS + ';');
    ensureSchema(db);
  } catch (error) {
    if (db) {
      try {
        db.close();
      } catch {
      }
    }
    throw error;
  }

  const stmtActive = db.prepare(`
    SELECT id, [key], title, body, source, kind, scopes, version, status, updated_at
    FROM docs
    WHERE project = ? AND [key] = ? AND status = 'active'
    LIMIT 1
  `);
  const stmtByVersion = db.prepare(`
    SELECT id, [key], title, body, source, kind, scopes, version, status, updated_at
    FROM docs
    WHERE project = ? AND [key] = ? AND version = ?
    LIMIT 1
  `);
  const stmtArchived = db.prepare(`
    SELECT version
    FROM docs
    WHERE project = ? AND [key] = ? AND status = 'archived'
    ORDER BY version DESC
    LIMIT 1
  `);
  const stmtInsert = db.prepare(`
    INSERT INTO docs (project, [key], version, id, title, body, source, kind, scopes, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
  `);
  const stmtSupersede = db.prepare(`
    UPDATE docs
    SET status = 'superseded'
    WHERE project = ? AND [key] = ? AND status = 'active'
  `);
  const stmtArchive = db.prepare(`
    UPDATE docs
    SET status = 'archived', updated_at = ?
    WHERE project = ? AND [key] = ? AND version = ? AND status = 'active'
  `);
  const stmtCountFiltered = db.prepare(`
    SELECT COUNT(*) AS total
    FROM docs
    WHERE project = ? AND status = 'active'
      AND (? IS NULL OR kind = ?)
      AND (? IS NULL OR EXISTS (
        SELECT 1 FROM json_each(docs.scopes) AS scope_item WHERE scope_item.value = ?
      ))
      AND (? = '' OR instr([key], ?) > 0 OR instr(title, ?) > 0 OR instr(body, ?) > 0)
  `);
  const stmtListFiltered = db.prepare(`
    SELECT id, [key], title, body, source, kind, scopes, version, status, updated_at
    FROM docs
    WHERE project = ? AND status = 'active'
      AND (? IS NULL OR kind = ?)
      AND (? IS NULL OR EXISTS (
        SELECT 1 FROM json_each(docs.scopes) AS scope_item WHERE scope_item.value = ?
      ))
      AND (? = '' OR instr([key], ?) > 0 OR instr(title, ?) > 0 OR instr(body, ?) > 0)
    ORDER BY [key] ASC
    LIMIT ? OFFSET ?
  `);
  const stmtSnapshot = db.prepare(`
    SELECT id, [key], title, body, source, kind, scopes, version, status, updated_at
    FROM docs
    WHERE project = ? AND status = 'active'
    ORDER BY [key] ASC
  `);

  let closed = false;

  function inImmediateTransaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
      }
      throw error;
    }
  }

  function inReadTransaction(work) {
    db.exec('BEGIN');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
      }
      throw error;
    }
  }

  function doc_save(args) {
    if (closed || !isPlainObject(args)) {
      return invalidInput();
    }
    const { key, title, body, source, expected_version, kind, scopes } = args;
    if (!isValidName(key)) {
      return invalidInput();
    }
    if (
      typeof title !== 'string' ||
      title.length === 0 ||
      title.length > TITLE_MAX ||
      title.trim().length === 0 ||
      hasForbiddenText(title)
    ) {
      return invalidInput();
    }
    if (
      typeof body !== 'string' ||
      body.length === 0 ||
      body.length > BODY_MAX ||
      body.trim().length === 0 ||
      hasForbiddenText(body)
    ) {
      return invalidInput();
    }
    if (
      typeof source !== 'string' ||
      source.length === 0 ||
      source.length > SOURCE_MAX ||
      source.trim().length === 0 ||
      hasForbiddenText(source)
    ) {
      return invalidInput();
    }
    if (!Number.isSafeInteger(expected_version) || expected_version < 0) {
      return invalidInput();
    }

    let requestedKind;
    if (kind !== undefined) {
      if (!isValidKind(kind)) {
        return invalidInput();
      }
      requestedKind = kind;
    }

    let requestedScopes;
    if (scopes !== undefined) {
      const normalized = normalizeScopes(scopes);
      if (normalized === null) {
        return invalidInput();
      }
      requestedScopes = normalized;
    }

    return inImmediateTransaction(() => {
      const active = stmtActive.get(project, key);
      if (!active) {
        const archived = stmtArchived.get(project, key);
        if (archived) {
          return archivedFailure(archived.version);
        }
        if (expected_version !== 0) {
          return versionConflict(0);
        }
        const now = new Date().toISOString();
        const nextKind = requestedKind === undefined ? 'note' : requestedKind;
        const nextScopes = requestedScopes === undefined ? [] : requestedScopes;
        const doc = {
          id: randomUUID(),
          key,
          title,
          body,
          source,
          kind: nextKind,
          scopes: nextScopes,
          version: 1,
          status: 'active',
          updated_at: now,
        };
        stmtInsert.run(
          project,
          key,
          1,
          doc.id,
          title,
          body,
          source,
          nextKind,
          JSON.stringify(nextScopes),
          now,
        );
        return { ok: true, doc };
      }

      if (active.version !== expected_version) {
        return versionConflict(active.version);
      }

      const activeScopes = parseScopes(active.scopes);
      const nextKind = requestedKind === undefined ? active.kind : requestedKind;
      const nextScopes = requestedScopes === undefined ? activeScopes : requestedScopes;

      if (
        active.title === title &&
        active.body === body &&
        active.kind === nextKind &&
        sameScopes(activeScopes, nextScopes)
      ) {
        return { ok: true, doc: toDoc(active) };
      }

      const now = nextTimestamp(active.updated_at);
      const nextVersion = active.version + 1;
      stmtSupersede.run(project, key);
      stmtInsert.run(
        project,
        key,
        nextVersion,
        active.id,
        title,
        body,
        source,
        nextKind,
        JSON.stringify(nextScopes),
        now,
      );
      return {
        ok: true,
        doc: {
          id: active.id,
          key,
          title,
          body,
          source,
          kind: nextKind,
          scopes: nextScopes,
          version: nextVersion,
          status: 'active',
          updated_at: now,
        },
      };
    });
  }

  function doc_read(args) {
    if (closed || !isPlainObject(args)) {
      return invalidInput();
    }
    const { key, version } = args;
    if (!isValidName(key)) {
      return invalidInput();
    }
    if (version !== undefined) {
      if (!Number.isSafeInteger(version) || version < 1) {
        return invalidInput();
      }
      const row = stmtByVersion.get(project, key, version);
      if (!row) {
        return notFound();
      }
      return { ok: true, doc: toDoc(row) };
    }

    const active = stmtActive.get(project, key);
    if (active) {
      return { ok: true, doc: toDoc(active) };
    }
    const archived = stmtArchived.get(project, key);
    if (archived) {
      return archivedFailure(archived.version);
    }
    return notFound();
  }

  function doc_list(args) {
    if (closed || !isPlainObject(args)) {
      return invalidInput();
    }
    const { query, offset, limit, kind, scope } = args;
    if (query !== undefined && (typeof query !== 'string' || hasForbiddenText(query))) {
      return invalidInput();
    }
    if (kind !== undefined && !isValidKind(kind)) {
      return invalidInput();
    }
    if (scope !== undefined && !isValidName(scope)) {
      return invalidInput();
    }
    let actualOffset = 0;
    if (offset !== undefined) {
      if (!Number.isSafeInteger(offset) || offset < 0) {
        return invalidInput();
      }
      actualOffset = offset;
    }
    let actualLimit = 20;
    if (limit !== undefined) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        return invalidInput();
      }
      actualLimit = limit;
    }

    const queryText = typeof query === 'string' ? query : '';
    const kindParam = kind === undefined ? null : kind;
    const scopeParam = scope === undefined ? null : scope;
    const filterParams = [
      project,
      kindParam,
      kindParam,
      scopeParam,
      scopeParam,
      queryText,
      queryText,
      queryText,
      queryText,
    ];

    return inReadTransaction(() => {
      const totalRow = stmtCountFiltered.get(...filterParams);
      const rows = stmtListFiltered.all(...filterParams, actualLimit, actualOffset);
      return {
        ok: true,
        total: Number(totalRow.total),
        items: rows.map(toListItem),
      };
    });
  }

  function doc_archive(args) {
    if (closed || !isPlainObject(args)) {
      return invalidInput();
    }
    const { key, expected_version } = args;
    if (!isValidName(key)) {
      return invalidInput();
    }
    if (!Number.isSafeInteger(expected_version) || expected_version < 1) {
      return invalidInput();
    }

    return inImmediateTransaction(() => {
      const active = stmtActive.get(project, key);
      if (!active) {
        const archived = stmtArchived.get(project, key);
        if (archived) {
          return archivedFailure(archived.version);
        }
        return notFound();
      }
      if (active.version !== expected_version) {
        return versionConflict(active.version);
      }
      const now = nextTimestamp(active.updated_at);
      stmtArchive.run(now, project, key, active.version);
      return {
        ok: true,
        doc: toDoc({ ...active, status: 'archived', updated_at: now }),
      };
    });
  }

  function snapshot() {
    if (closed) {
      throw new Error('Store is closed');
    }
    return inReadTransaction(() => stmtSnapshot.all(project).map((row) => toDoc(row)));
  }

  function close() {
    if (closed) {
      return;
    }
    closed = true;
    db.close();
  }

  return {
    doc_save,
    doc_read,
    doc_list,
    doc_archive,
    snapshot,
    close,
  };
}
