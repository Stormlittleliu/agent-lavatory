import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { preferredEnvValue, resolveDefaultDataDir } from '../core/project.mjs';
import { openStore } from '../core/store.mjs';
import { openResidueStore } from './residue.mjs';

const SOURCE_PROJECT_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const BUSY_TIMEOUT_MS = 10000;
const VALID_DOC_STATUSES = new Set(['active', 'superseded', 'archived']);

const DOC_COLUMNS = [
  'project',
  'key',
  'version',
  'id',
  'title',
  'body',
  'source',
  'kind',
  'scopes',
  'anchors',
  'polarity',
  'recheck',
  'status',
  'updated_at',
];

const DOC_COMPARE_COLUMNS = DOC_COLUMNS.filter((column) => column !== 'project');

const EVENT_COLUMNS = [
  'schema_version',
  'project',
  'host',
  'session_id',
  'seq',
  'parent_session_id',
  'agent_id',
  'agent_path',
  'event_type',
  'turn',
  'step',
  'occurred_at',
  'captured_at',
  'cwd',
  'payload_json',
  'payload_sha256',
  'redactions_json',
  'truncated',
  'original_bytes',
];

const DOC_COLUMN_LIST = DOC_COLUMNS.map((column) => `"${column}"`).join(', ');
const DOC_PLACEHOLDERS = DOC_COLUMNS.map(() => '?').join(', ');
const EVENT_SELECT = EVENT_COLUMNS.map((column) => `"${column}"`).join(', ');
const EVENT_COLUMN_LIST = EVENT_COLUMNS.map((column) => `"${column}"`).join(', ');
const EVENT_PLACEHOLDERS = EVENT_COLUMNS.map(() => '?').join(', ');

function quoteLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function canonicalPath(target) {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function samePath(a, b) {
  const left = canonicalPath(a);
  const right = canonicalPath(b);
  if (process.platform === 'win32') {
    return left.toLowerCase() === right.toLowerCase();
  }
  return left === right;
}

function hasTable(db, table) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table);
  return row !== undefined;
}

function sourceDocSelect(db) {
  const available = new Set(
    db
      .prepare('PRAGMA table_info("docs")')
      .all()
      .map((row) => String(row.name).toLowerCase()),
  );
  return DOC_COLUMNS.map((column) => {
    if (column === 'kind' && !available.has('kind')) {
      return `'note' AS "kind"`;
    }
    if (column === 'scopes' && !available.has('scopes')) {
      return `'[]' AS "scopes"`;
    }
    if (column === 'anchors' && !available.has('anchors')) {
      return `'[]' AS "anchors"`;
    }
    if (column === 'polarity' && !available.has('polarity')) {
      return `NULL AS "polarity"`;
    }
    if (column === 'recheck' && !available.has('recheck')) {
      return `NULL AS "recheck"`;
    }
    if (!available.has(column)) {
      throw new Error(`legacy source docs table missing column ${column}`);
    }
    return `"${column}"`;
  }).join(', ');
}

function pickRow(row, columns) {
  const result = {};
  for (const column of columns) {
    const value = row[column];
    result[column] = value === undefined ? null : value;
  }
  return result;
}

function valueEqual(left, right) {
  if (left === right) {
    return true;
  }
  if (left === null || left === undefined || right === null || right === undefined) {
    return false;
  }
  if (left instanceof Uint8Array && right instanceof Uint8Array) {
    if (left.byteLength !== right.byteLength) {
      return false;
    }
    for (let index = 0; index < left.byteLength; index += 1) {
      if (left[index] !== right[index]) {
        return false;
      }
    }
    return true;
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return Number.isNaN(left) && Number.isNaN(right);
  }
  return false;
}

function rowsEqual(left, right, columns) {
  for (const column of columns) {
    if (!valueEqual(left[column], right[column])) {
      return false;
    }
  }
  return true;
}

function openDatabase(dbPath, options) {
  const db = options
    ? new DatabaseSync(dbPath, options)
    : new DatabaseSync(dbPath);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // Ignore close errors so the original failure is preserved.
    }
    throw error;
  }
}

function checkNoConflict(existingRows, incoming, columns, tableName) {
  for (const existing of existingRows) {
    if (!rowsEqual(existing, incoming, columns)) {
      throw new Error(`legacy import conflict in ${tableName}`);
    }
  }
}

function groupDocsByKey(docs) {
  const grouped = new Map();
  for (const doc of docs) {
    let list = grouped.get(doc.key);
    if (list === undefined) {
      list = [];
      grouped.set(doc.key, list);
    }
    list.push(doc);
  }
  return grouped;
}

function validateDocKeyState(key, rows, context) {
  const seenVersions = new Set();
  let activeRow = null;
  let archivedRow = null;
  const supersededRows = [];

  for (const row of rows) {
    if (!Number.isSafeInteger(row.version) || row.version < 1) {
      throw new Error(
        `legacy import conflict: invalid ${context} doc version for key "${key}"`,
      );
    }
    if (typeof row.status !== 'string' || !VALID_DOC_STATUSES.has(row.status)) {
      throw new Error(
        `legacy import conflict: invalid ${context} doc status for key "${key}"`,
      );
    }
    if (seenVersions.has(row.version)) {
      throw new Error(
        `legacy import conflict: duplicate ${context} docs key/version for key "${key}" version ${row.version}`,
      );
    }
    seenVersions.add(row.version);

    if (row.status === 'active') {
      if (activeRow !== null) {
        throw new Error(
          `legacy import conflict: multiple active ${context} docs for key "${key}"`,
        );
      }
      activeRow = row;
    } else if (row.status === 'archived') {
      if (archivedRow !== null) {
        throw new Error(
          `legacy import conflict: multiple archived ${context} docs for key "${key}"`,
        );
      }
      archivedRow = row;
    } else if (row.status === 'superseded') {
      supersededRows.push(row);
    }
  }

  if (activeRow !== null && archivedRow !== null) {
    throw new Error(
      `legacy import conflict: ${context} docs for key "${key}" cannot have both active and archived revisions`,
    );
  }

  const headRow = activeRow ?? archivedRow;
  if (headRow !== null) {
    for (const row of supersededRows) {
      if (row.version >= headRow.version) {
        throw new Error(
          `legacy import conflict: superseded ${context} doc version ${row.version} >= ${headRow.status} version ${headRow.version} for key "${key}"`,
        );
      }
    }
  }
}

function readSourceRows(sourceHome, sourceProject, targetProject) {
  const docsPath = path.join(sourceHome, 'docs.sqlite');
  const residuePath = path.join(sourceHome, 'residue.sqlite');
  const docsExists = fs.existsSync(docsPath);
  const residueExists = fs.existsSync(residuePath);

  if (!docsExists && !residueExists) {
    throw new Error('legacy source databases not found');
  }

  const docs = [];
  const events = [];

  if (docsExists) {
    const db = openDatabase(docsPath, { readOnly: true });
    try {
      if (!hasTable(db, 'docs')) {
        throw new Error('legacy source docs table missing');
      }
      const select = sourceDocSelect(db);
      const rows = db
        .prepare(
          `SELECT ${select} FROM "docs" WHERE "project" = ? ORDER BY "key", "version"`,
        )
        .all(sourceProject);
      for (const row of rows) {
        const picked = pickRow(row, DOC_COLUMNS);
        picked.project = targetProject;
        docs.push(picked);
      }
    } finally {
      db.close();
    }
  }

  if (residueExists) {
    const db = openDatabase(residuePath, { readOnly: true });
    try {
      if (!hasTable(db, 'residue_events')) {
        throw new Error('legacy source residue_events table missing');
      }
      const rows = db
        .prepare(
          `SELECT ${EVENT_SELECT} FROM "residue_events" WHERE "project" = ? ORDER BY "host", "session_id", "seq"`,
        )
        .all(sourceProject);
      for (const row of rows) {
        const picked = pickRow(row, EVENT_COLUMNS);
        picked.project = targetProject;
        events.push(picked);
      }
    } finally {
      db.close();
    }
  }

  return { docs, events };
}

function validateSourceDocs(docs) {
  for (const doc of docs) {
    if (typeof doc.key !== 'string' || doc.key.length === 0) {
      throw new Error('legacy import invalid source doc: key must be a non-empty string');
    }
    if (!Number.isSafeInteger(doc.version) || doc.version < 1) {
      throw new Error(
        `legacy import invalid source doc for key "${doc.key}": version must be a positive integer`,
      );
    }
    if (typeof doc.status !== 'string' || !VALID_DOC_STATUSES.has(doc.status)) {
      throw new Error(
        `legacy import invalid source doc for key "${doc.key}": invalid status`,
      );
    }
    if (typeof doc.id !== 'string' || doc.id.trim().length === 0) {
      throw new Error(
        `legacy import invalid source doc for key "${doc.key}": id must be a non-empty string`,
      );
    }
  }

  const docsByKey = groupDocsByKey(docs);
  for (const [key, keyDocs] of docsByKey) {
    validateDocKeyState(key, keyDocs, 'source');
  }
}

function planTargetDocImports(db, targetProject, docs) {
  const select = sourceDocSelect(db);
  const selectByKey = db.prepare(
    `SELECT ${select} FROM main."docs" WHERE "project" = ? AND "key" = ? ORDER BY "version"`,
  );
  const docsByKey = groupDocsByKey(docs);
  const docsToInsert = [];
  let existingDocs = 0;

  for (const [key, incomingDocs] of docsByKey) {
    const existingRows = selectByKey
      .all(targetProject, key)
      .map((row) => pickRow(row, DOC_COLUMNS));
    const existingByVersion = new Map();
    for (const existing of existingRows) {
      let matches = existingByVersion.get(existing.version);
      if (matches === undefined) {
        matches = [];
        existingByVersion.set(existing.version, matches);
      }
      matches.push(existing);
    }

    const newForKey = [];
    for (const incoming of incomingDocs) {
      const matching = existingByVersion.get(incoming.version);
      if (matching !== undefined && matching.length > 0) {
        checkNoConflict(matching, incoming, DOC_COMPARE_COLUMNS, 'docs');
        if (matching.length > 1) {
          throw new Error(
            `legacy import conflict: duplicate target docs key/version for key "${key}" version ${incoming.version}`,
          );
        }
        existingDocs += 1;
      } else {
        newForKey.push(incoming);
        docsToInsert.push(incoming);
      }
    }

    validateDocKeyState(key, [...existingRows, ...newForKey], 'merged');
  }

  return { docsToInsert, existingDocs };
}

function checkTargetConflicts(dataDir, targetProject, docs, events) {
  const docsPath = path.join(dataDir, 'docs.sqlite');
  const residuePath = path.join(dataDir, 'residue.sqlite');
  let pendingDocs = docs.length;
  let existingEvents = 0;

  if (docs.length > 0 && fs.existsSync(docsPath)) {
    const db = openDatabase(docsPath, { readOnly: true });
    try {
      if (hasTable(db, 'docs')) {
        const plan = planTargetDocImports(db, targetProject, docs);
        pendingDocs = plan.docsToInsert.length;
      }
    } finally {
      db.close();
    }
  }

  if (events.length > 0 && fs.existsSync(residuePath)) {
    const db = openDatabase(residuePath, { readOnly: true });
    try {
      if (hasTable(db, 'residue_events')) {
        const exactEvent = db.prepare(
          `SELECT ${EVENT_SELECT} FROM "residue_events" WHERE "host" = ? AND "session_id" = ? AND "seq" = ?`,
        );
        for (const incoming of events) {
          const existing = exactEvent.all(
            incoming.host,
            incoming.session_id,
            incoming.seq,
          );
          checkNoConflict(existing, incoming, EVENT_COLUMNS, 'residue_events');
          if (existing.length > 0) {
            existingEvents += 1;
          }
        }
      }
    } finally {
      db.close();
    }
  }

  return {
    pendingDocs,
    pendingEvents: events.length - existingEvents,
  };
}

function applyRows(local, docs, events) {
  const hasDocs = docs.length > 0;
  const hasEvents = events.length > 0;
  if (!hasDocs && !hasEvents) {
    return { addedDocs: 0, addedEvents: 0 };
  }

  fs.mkdirSync(local.dataDir, { recursive: true });

  if (hasDocs) {
    let store;
    try {
      store = openStore({ project: local.project, dataDir: local.dataDir });
    } finally {
      if (store) {
        store.close();
      }
    }
  }

  if (hasEvents) {
    let residueStore;
    try {
      residueStore = openResidueStore({ dataDir: local.dataDir });
    } finally {
      if (residueStore) {
        residueStore.close();
      }
    }
  }

  const docsPath = path.join(local.dataDir, 'docs.sqlite');
  const residuePath = path.join(local.dataDir, 'residue.sqlite');
  const primaryPath = hasDocs ? docsPath : residuePath;
  const residueSchema = hasDocs ? 'target_residue' : 'main';
  const db = openDatabase(primaryPath);
  let attached = false;

  try {
    if (hasDocs && hasEvents) {
      db.exec(`ATTACH DATABASE ${quoteLiteral(residuePath)} AS target_residue`);
      attached = true;
    }
    db.exec('BEGIN IMMEDIATE');

    let addedDocs = 0;
    let addedEvents = 0;

    try {
      if (hasDocs) {
        const { docsToInsert } = planTargetDocImports(db, local.project, docs);
        const insertDoc = db.prepare(
          `INSERT INTO main."docs" (${DOC_COLUMN_LIST}) VALUES (${DOC_PLACEHOLDERS})`,
        );
        for (const incoming of docsToInsert) {
          insertDoc.run(...DOC_COLUMNS.map((column) => incoming[column]));
          addedDocs += 1;
        }
      }

      if (hasEvents) {
        const selectEvent = db.prepare(
          `SELECT ${EVENT_SELECT} FROM ${residueSchema}."residue_events" WHERE "host" = ? AND "session_id" = ? AND "seq" = ?`,
        );
        const insertEvent = db.prepare(
          `INSERT INTO ${residueSchema}."residue_events" (${EVENT_COLUMN_LIST}) VALUES (${EVENT_PLACEHOLDERS})`,
        );

        for (const incoming of events) {
          const existing = selectEvent.all(
            incoming.host,
            incoming.session_id,
            incoming.seq,
          );
          if (existing.length === 0) {
            insertEvent.run(...EVENT_COLUMNS.map((column) => incoming[column]));
            addedEvents += 1;
          } else {
            checkNoConflict(existing, incoming, EVENT_COLUMNS, 'residue_events');
          }
        }
      }

      db.exec('COMMIT');
      return { addedDocs, addedEvents };
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors so the original failure is preserved.
      }
      throw error;
    }
  } finally {
    if (attached) {
      try {
        db.exec('DETACH DATABASE target_residue');
      } catch {
        // Ignore detach errors during cleanup.
      }
    }
    db.close();
  }
}

export function importLegacy({
  local,
  sourceProject,
  apply = false,
  env = process.env,
} = {}) {
  if (local === null || typeof local !== 'object' || Array.isArray(local)) {
    throw new Error('local project is required');
  }
  if (typeof local.project !== 'string' || !SOURCE_PROJECT_RE.test(local.project)) {
    throw new Error(
      'invalid local.project: must match lowercase ASCII [a-z0-9][a-z0-9._-]{0,79}',
    );
  }
  if (typeof local.dataDir !== 'string' || !path.isAbsolute(local.dataDir)) {
    throw new Error(
      'invalid local.dataDir: must be an absolute path',
    );
  }
  if (typeof sourceProject !== 'string' || !SOURCE_PROJECT_RE.test(sourceProject)) {
    throw new Error('invalid sourceProject');
  }
  if (env === null || typeof env !== 'object' || Array.isArray(env)) {
    throw new Error('invalid env');
  }

  const explicitSourceHome = preferredEnvValue(
    env,
    'LAVATORY_HOME',
    'PROJECT_DOCS_HOME',
  );
  const sourceHomeValue = explicitSourceHome ?? resolveDefaultDataDir();
  if (typeof sourceHomeValue !== 'string' || sourceHomeValue.length === 0) {
    throw new Error('legacy source home not resolved');
  }
  if (!path.isAbsolute(sourceHomeValue)) {
    throw new Error(
      'legacy source home must be absolute (relative paths are rejected)',
    );
  }

  const sourceHome = path.resolve(sourceHomeValue);
  const dataDir = path.resolve(local.dataDir);

  if (!fs.existsSync(sourceHome) || !fs.statSync(sourceHome).isDirectory()) {
    throw new Error('legacy source home does not exist');
  }
  if (samePath(sourceHome, dataDir)) {
    throw new Error('legacy source home must differ from local dataDir');
  }

  const { docs, events } = readSourceRows(
    sourceHome,
    sourceProject,
    local.project,
  );
  if (docs.length === 0 && events.length === 0) {
    throw new Error('source project not found');
  }

  validateSourceDocs(docs);
  const { pendingDocs, pendingEvents } = checkTargetConflicts(
    dataDir,
    local.project,
    docs,
    events,
  );

  if (!apply) {
    return {
      ok: true,
      apply: false,
      docs: docs.length,
      events: events.length,
      addedDocs: pendingDocs,
      addedEvents: pendingEvents,
    };
  }

  const { addedDocs, addedEvents } = applyRows(
    { project: local.project, dataDir },
    docs,
    events,
  );
  return {
    ok: true,
    apply: true,
    docs: docs.length,
    events: events.length,
    addedDocs,
    addedEvents,
  };
}
