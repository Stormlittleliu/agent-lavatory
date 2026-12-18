import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { projectSession } from './history-project.mjs';
import { RESIDUE_HOSTS } from '../capture/residue-schema.mjs';

const MAX_RESPONSE_BYTES = 32 * 1024;
const MAX_SESSION_ROWS = 10000;
const MAX_SESSION_BYTES = 16 * 1024 * 1024;
const METHODS = new Set([
  'history_list',
  'history_timeline',
  'history_action',
  'history_search'
]);
const ALLOWED_ARGS = {
  history_list: new Set(['offset', 'limit', 'host']),
  history_timeline: new Set(['offset', 'limit', 'host', 'session_id']),
  history_action: new Set(['offset', 'limit', 'host', 'session_id', 'seq']),
  history_search: new Set(['offset', 'limit', 'host', 'session_id', 'query'])
};
const VALID_HOSTS = new Set(RESIDUE_HOSTS);
const VALID_STATUSES = new Set(['success', 'error', 'cancelled', 'unknown']);
const HEALTH_LIST_KEYS = ['gaps', 'truncated', 'duplicates', 'conflicts', 'unmatched'];

function fail(code) {
  return { ok: false, code };
}

function quoteIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function measure(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function finiteNumber(value) {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return value;
  const number = Number(value);
  return Number.isFinite(number) ? number : NaN;
}

function toNumber(value) {
  const number = finiteNumber(value);
  return Number.isFinite(number) ? number : 0;
}

function toScalar(value, fallback = null) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') return Number(value);
  return String(value);
}

function toText(value) {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  return String(value);
}

function cloneValue(value) {
  if (Array.isArray(value)) return value.map(cloneValue);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = cloneValue(value[key]);
    return out;
  }
  return value;
}

function sliceUtf8(text, maxBytes) {
  if (typeof text !== 'string' || text.length === 0 || maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let low = 0;
  let high = text.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const part = text.slice(0, mid);
    if (Buffer.byteLength(part, 'utf8') <= maxBytes) low = mid;
    else high = mid - 1;
  }
  let end = low;
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

function parseArgs(method, rawArgs) {
  const raw = rawArgs === undefined ? {} : rawArgs;
  if (!isPlainObject(raw)) return null;
  const allowed = ALLOWED_ARGS[method];
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return null;
  }
  const offset = raw.offset === undefined ? 0 : raw.offset;
  if (!isInt(offset) || offset < 0) return null;
  const limit = raw.limit === undefined ? 20 : raw.limit;
  if (!isInt(limit) || limit < 1 || limit > 100) return null;
  let host = raw.host;
  if (host !== undefined) {
    if (typeof host !== 'string' || !VALID_HOSTS.has(host)) return null;
  }
  if (method !== 'history_list' && host === undefined) return null;
  if (method !== 'history_list') {
    if (typeof raw.session_id !== 'string' || raw.session_id.length === 0) return null;
  }
  let seq;
  if (method === 'history_action') {
    if (!isInt(raw.seq) || raw.seq < 0) return null;
    seq = raw.seq;
  }
  let query;
  if (method === 'history_search') {
    if (typeof raw.query !== 'string' || raw.query.length === 0) return null;
    query = raw.query;
  }
  return {
    ok: true,
    method,
    offset,
    limit,
    host,
    session_id: raw.session_id,
    seq,
    query
  };
}

export function queryHistory(method, args, options) {
  try {
    return queryHistoryImpl(method, args, options);
  } catch {
    return fail('INTERNAL');
  }
}

function queryHistoryImpl(method, args, options) {
  if (typeof method !== 'string' || !METHODS.has(method)) return fail('BAD_REQUEST');
  if (!isPlainObject(options)) return fail('BAD_REQUEST');
  const { dataDir, project } = options;
  if (typeof project !== 'string' || project.length === 0) return fail('BAD_REQUEST');
  if (typeof dataDir !== 'string' || dataDir.length === 0) return fail('BAD_REQUEST');
  const parsed = parseArgs(method, args);
  if (!parsed) return fail('BAD_REQUEST');
  const dbPath = path.join(dataDir, 'residue.sqlite');
  if (!existsSync(dbPath)) {
    if (method === 'history_list') return emptyList(project);
    return fail('NOT_FOUND');
  }
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const schema = resolveSchema(db);
    if (!schema) {
      if (method === 'history_list') return emptyList(project);
      return fail('NOT_FOUND');
    }
    if (method === 'history_list') return listHistory(db, schema, project, parsed);
    return sessionHistory(db, schema, project, parsed);
  } catch {
    if (!existsSync(dbPath)) {
      if (method === 'history_list') return emptyList(project);
      return fail('NOT_FOUND');
    }
    return fail('INTERNAL');
  } finally {
    if (db) {
      try {
        db.close();
      } catch {}
    }
  }
}

function emptyList(project) {
  return { ok: true, project, items: [], next_offset: null, truncated: false };
}

function dbObjects(db) {
  try {
    return db.prepare(
      "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'"
    ).all();
  } catch {
    return [];
  }
}

function columnNames(db, table) {
  try {
    const rows = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all();
    return rows.map((row) => row.name);
  } catch {
    return [];
  }
}

function tableHasRowid(db, table) {
  try {
    db.prepare(`SELECT rowid FROM ${quoteIdent(table)} LIMIT 0`).all();
    return true;
  } catch {
    return false;
  }
}

function findMetaTable(db, objects, excludeName) {
  const preferred = ['sessions', 'session_summaries', 'history_sessions', 'session_meta'];
  const ordered = objects.slice().filter((object) => object.name !== excludeName).sort((a, b) => {
    const ia = preferred.indexOf(String(a.name).toLowerCase());
    const ib = preferred.indexOf(String(b.name).toLowerCase());
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || String(a.name).localeCompare(String(b.name));
  });
  for (const object of ordered) {
    const cols = columnNames(db, object.name);
    if (cols.length === 0) continue;
    const map = new Map();
    for (const col of cols) {
      const lower = String(col).toLowerCase();
      if (!map.has(lower)) map.set(lower, col);
    }
    const project = map.get('project');
    const host = map.get('host');
    const session_id = map.get('session_id') || map.get('sessionid');
    const parent = map.get('parent_session_id') || map.get('parentsessionid');
    if (project && host && session_id && parent) {
      return {
        table: object.name,
        project,
        host,
        session_id,
        parent_session_id: parent
      };
    }
  }
  return null;
}

function resolveSchema(db) {
  const objects = dbObjects(db);
  if (objects.length === 0) return null;
  const preferred = ['residue_events', 'events', 'history_events', 'events_residue', 'residue'];
  const ordered = objects.slice().sort((a, b) => {
    const ia = preferred.indexOf(String(a.name).toLowerCase());
    const ib = preferred.indexOf(String(b.name).toLowerCase());
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || String(a.name).localeCompare(String(b.name));
  });
  for (const object of ordered) {
    const table = object.name;
    const cols = columnNames(db, table);
    if (cols.length === 0) continue;
    const map = new Map();
    for (const col of cols) {
      const lower = String(col).toLowerCase();
      if (!map.has(lower)) map.set(lower, col);
    }
    const find = (names) => {
      for (const name of names) {
        if (map.has(name)) return map.get(name);
      }
      return null;
    };
    const project = find(['project']);
    const host = find(['host']);
    const session_id = find(['session_id', 'sessionid']);
    const seq = find(['seq', 'sequence']);
    const event_type = find(['event_type', 'eventtype', 'type']);
    const payload = find(['payload_json', 'payload']);
    if (!project || !host || !session_id || !seq || !event_type || !payload) continue;
    const turn = find(['turn']);
    const step = find(['step']);
    const parent_session_id = find(['parent_session_id', 'parentsessionid']);
    const truncated = find(['truncated', 'payload_truncated']);
    return {
      table,
      columns: cols,
      project,
      host,
      session_id,
      seq,
      event_type,
      payload,
      turn,
      step,
      parent_session_id,
      truncated,
      meta: parent_session_id ? null : findMetaTable(db, ordered, table),
      hasRowid: tableHasRowid(db, table)
    };
  }
  return null;
}

function loadMeta(db, meta, project, host) {
  const map = new Map();
  try {
    let sql = `SELECT ${quoteIdent(meta.project)} AS project, ${quoteIdent(meta.host)} AS host, ${quoteIdent(meta.session_id)} AS session_id, ${quoteIdent(meta.parent_session_id)} AS parent_session_id FROM ${quoteIdent(meta.table)} WHERE ${quoteIdent(meta.project)} COLLATE BINARY = ?`;
    const params = [project];
    if (host !== undefined) {
      sql += ` AND ${quoteIdent(meta.host)} COLLATE BINARY = ?`;
      params.push(host);
    }
    const rows = db.prepare(sql).all(...params);
    for (const row of rows) {
      if (row.project !== project) continue;
      map.set(String(row.host) + '|' + String(row.session_id), row.parent_session_id ?? null);
    }
  } catch {}
  return map;
}

function listHistory(db, schema, project, parsed) {
  const table = quoteIdent(schema.table);
  const proj = quoteIdent(schema.project);
  const host = quoteIdent(schema.host);
  const session = quoteIdent(schema.session_id);
  const seq = quoteIdent(schema.seq);
  const parentExpr = schema.parent_session_id
    ? `MAX(${quoteIdent(schema.parent_session_id)})`
    : 'NULL';
  let sql = `SELECT ${proj} AS project, ${host} AS host, ${session} AS session_id, COUNT(*) AS event_count, MIN(${seq}) AS first_seq, MAX(${seq}) AS last_seq, ${parentExpr} AS parent_session_id FROM ${table} WHERE ${proj} COLLATE BINARY = ?`;
  const params = [project];
  if (parsed.host !== undefined) {
    sql += ` AND ${host} COLLATE BINARY = ?`;
    params.push(parsed.host);
  }
  sql += ` GROUP BY ${host} COLLATE BINARY, ${session} COLLATE BINARY ORDER BY ${host} COLLATE BINARY ASC, ${session} COLLATE BINARY ASC LIMIT ? OFFSET ?`;
  params.push(parsed.limit + 1, parsed.offset);
  const rows = db.prepare(sql).all(...params);
  const validRows = rows.filter((row) => typeof row.project === 'string' && row.project === project);
  const pageRows = validRows.slice(0, parsed.limit);
  const metaMap = schema.meta && pageRows.length > 0
    ? loadMeta(db, schema.meta, project, parsed.host)
    : null;
  const candidates = [];
  for (const row of pageRows) {
    const key = String(row.host) + '|' + String(row.session_id);
    let parent = row.parent_session_id;
    if (metaMap && metaMap.has(key)) parent = metaMap.get(key);
    candidates.push({
      project,
      host: toScalar(row.host, parsed.host ?? null),
      session_id: toScalar(row.session_id, null),
      parent_session_id: parent === undefined ? null : toScalar(parent, null),
      event_count: toNumber(row.event_count),
      first_seq: toNumber(row.first_seq),
      last_seq: toNumber(row.last_seq)
    });
  }
  return buildResponse({
    project,
    health: null,
    candidates,
    hasMoreBeyond: validRows.length > pageRows.length,
    offset: parsed.offset
  });
}

function normalizeEventRow(row, schema) {
  const out = {};
  for (const key of Object.keys(row)) out[key] = row[key];
  out.project = row[schema.project];
  out.host = row[schema.host];
  out.session_id = row[schema.session_id];
  out.seq = row[schema.seq];
  out.event_type = row[schema.event_type];
  const rawPayload = row[schema.payload];
  if (typeof rawPayload === 'string') {
    try {
      const parsed = JSON.parse(rawPayload);
      out.payload = parsed !== null && typeof parsed === 'object' ? parsed : {};
    } catch {
      out.payload = {};
    }
  } else {
    out.payload = rawPayload !== null && typeof rawPayload === 'object' ? rawPayload : {};
  }
  if (schema.turn) out.turn = row[schema.turn];
  if (schema.step) out.step = row[schema.step];
  if (schema.parent_session_id) out.parent_session_id = row[schema.parent_session_id];
  if (schema.truncated) out.truncated = Boolean(Number(row[schema.truncated]));
  return out;
}

function loadSession(db, schema, project, host, session_id) {
  const table = quoteIdent(schema.table);
  const conditions = [
    `${quoteIdent(schema.project)} COLLATE BINARY = ?`,
    `${quoteIdent(schema.host)} COLLATE BINARY = ?`,
    `${quoteIdent(schema.session_id)} COLLATE BINARY = ?`
  ].join(' AND ');
  const binds = [project, host, session_id];
  const lengthExpr = schema.columns
    .map((column) => `COALESCE(LENGTH(CAST(${quoteIdent(column)} AS BLOB)), 0)`)
    .join(' + ');
  const stats = db.prepare(`SELECT COUNT(*) AS row_count, COALESCE(SUM(${lengthExpr}), 0) AS byte_count FROM ${table} WHERE ${conditions}`).get(...binds);
  const rowCount = toNumber(stats && stats.row_count);
  const byteCount = toNumber(stats && stats.byte_count);
  if (rowCount > MAX_SESSION_ROWS || byteCount > MAX_SESSION_BYTES) {
    return { ok: false, code: 'TOO_LARGE' };
  }
  if (rowCount === 0) return { ok: false, code: 'NOT_FOUND' };
  const order = schema.hasRowid ? ' ORDER BY rowid ASC' : '';
  const rows = db.prepare(`SELECT * FROM ${table} WHERE ${conditions}${order}`).all(...binds);
  if (rows.length > MAX_SESSION_ROWS) return { ok: false, code: 'TOO_LARGE' };
  if (rows.length === 0) return { ok: false, code: 'NOT_FOUND' };
  const normalized = [];
  for (const row of rows) {
    if (row[schema.project] !== project || row[schema.host] !== host || row[schema.session_id] !== session_id) {
      return { ok: false, code: 'NOT_FOUND' };
    }
    normalized.push(normalizeEventRow(row, schema));
  }
  return { ok: true, rows: normalized };
}

function seqRank(value) {
  const number = finiteNumber(value);
  return Number.isFinite(number) ? number : Number.MAX_SAFE_INTEGER;
}

function compareEntries(a, b) {
  if (a.seq !== b.seq) return a.seq < b.seq ? -1 : 1;
  if (a.rank !== b.rank) return a.rank - b.rank;
  return 0;
}

function sameSeq(left, right) {
  const a = finiteNumber(left);
  const b = finiteNumber(right);
  return Number.isFinite(a) && Number.isFinite(b) && a === b;
}

function safeRef(ref, fallback) {
  const source = ref && typeof ref === 'object' ? ref : {};
  const fb = fallback && typeof fallback === 'object' ? fallback : {};
  return {
    host: toScalar(source.host, toScalar(fb.host, null)),
    session_id: toScalar(source.session_id, toScalar(fb.session_id, null)),
    seq: toScalar(source.seq, toScalar(fb.seq, null))
  };
}

function safeMessage(message, fallbackRef) {
  const value = message && typeof message === 'object' ? message : {};
  return {
    turn: toScalar(value.turn, null),
    role: value.role === 'assistant' ? 'assistant' : 'user',
    text: toText(value.text),
    ref: safeRef(value.ref, fallbackRef)
  };
}

function safeResult(result, fallbackRef) {
  const value = result && typeof result === 'object' ? result : {};
  return {
    text: toText(value.text),
    ref: safeRef(value.ref, fallbackRef)
  };
}

function toArgumentString(value) {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  try {
    const text = JSON.stringify(value);
    return typeof text === 'string' ? text : String(value);
  } catch {
    return String(value);
  }
}

function safeAction(action, fallbackRef) {
  const value = action && typeof action === 'object' ? action : {};
  const ref = safeRef(value.ref, fallbackRef);
  return {
    turn: toScalar(value.turn, null),
    call_id: toScalar(value.call_id, null),
    name: toScalar(value.name, ''),
    arguments: toArgumentString(value.arguments),
    status: VALID_STATUSES.has(value.status) ? value.status : 'unknown',
    ref,
    results: Array.isArray(value.results)
      ? value.results.map((result) => safeResult(result, ref))
      : []
  };
}

function seqArray(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    const number = finiteNumber(item);
    if (Number.isFinite(number)) out.push(number);
  }
  return out;
}

function sanitizeHealth(health) {
  const value = health && typeof health === 'object' ? health : {};
  const gaps = [];
  if (Array.isArray(value.gaps)) {
    for (const gap of value.gaps) {
      if (!gap || typeof gap !== 'object') continue;
      const from = finiteNumber(gap.from);
      const to = finiteNumber(gap.to);
      if (Number.isFinite(from) && Number.isFinite(to)) gaps.push({ from, to });
    }
  }
  return {
    gaps,
    truncated: seqArray(value.truncated),
    duplicates: seqArray(value.duplicates),
    conflicts: seqArray(value.conflicts),
    out_of_order: value.out_of_order === true,
    unmatched: seqArray(value.unmatched)
  };
}

function makeSnippet(text, index, queryLength) {
  const radius = 80;
  const start = Math.max(0, index - radius);
  let end = Math.min(text.length, index + queryLength + radius);
  if (end - start > 512) end = Math.min(text.length, start + 512);
  return (start > 0 ? '...' : '') + text.slice(start, end) + (end < text.length ? '...' : '');
}

function findActionHit(action, query) {
  const fields = [
    { text: action.name ?? '', ref: action.ref },
    { text: action.call_id === null || action.call_id === undefined ? '' : String(action.call_id), ref: action.ref },
    { text: action.arguments ?? '', ref: action.ref }
  ];
  for (const result of action.results) {
    fields.push({ text: result.text ?? '', ref: result.ref || action.ref });
  }
  for (const field of fields) {
    const index = field.text.indexOf(query);
    if (index >= 0) return { text: field.text, index, ref: field.ref };
  }
  return null;
}

function sessionHistory(db, schema, project, parsed) {
  const loaded = loadSession(db, schema, project, parsed.host, parsed.session_id);
  if (!loaded.ok) return fail(loaded.code);
  let projected;
  try {
    projected = projectSession(loaded.rows);
  } catch {
    return fail('INTERNAL');
  }
  if (!projected || typeof projected !== 'object') return fail('INTERNAL');
  const health = sanitizeHealth(projected.health);
  const fallbackRef = { host: parsed.host, session_id: parsed.session_id };
  const rawMessages = Array.isArray(projected.messages) ? projected.messages : [];
  const rawActions = Array.isArray(projected.actions) ? projected.actions : [];
  const messages = rawMessages.map((message) => safeMessage(message, fallbackRef));
  const actions = rawActions.map((action) => safeAction(action, fallbackRef));
  let allItems = [];
  if (parsed.method === 'history_timeline') {
    const merged = [];
    for (const message of messages) {
      merged.push({
        seq: seqRank(message.ref && message.ref.seq),
        rank: 0,
        item: { kind: 'message', ...message }
      });
    }
    for (const action of actions) {
      merged.push({
        seq: seqRank(action.ref && action.ref.seq),
        rank: 1,
        item: {
          kind: 'action',
          ref: action.ref,
          turn: action.turn,
          name: action.name,
          status: action.status,
          call_id: action.call_id
        }
      });
    }
    merged.sort(compareEntries);
    allItems = merged.map((entry) => entry.item);
  } else if (parsed.method === 'history_action') {
    const matches = actions.filter((action) => {
      if (sameSeq(action.ref && action.ref.seq, parsed.seq)) return true;
      return action.results.some((result) => sameSeq(result.ref && result.ref.seq, parsed.seq));
    });
    if (matches.length === 0) return fail('NOT_FOUND');
    matches.sort((a, b) => compareEntries(
      { seq: seqRank(a.ref && a.ref.seq), rank: 0 },
      { seq: seqRank(b.ref && b.ref.seq), rank: 0 }
    ));
    allItems = matches;
  } else if (parsed.method === 'history_search') {
    const query = parsed.query;
    const entries = [];
    for (const message of messages) {
      const index = message.text.indexOf(query);
      if (index < 0) continue;
      entries.push({
        seq: seqRank(message.ref && message.ref.seq),
        rank: 0,
        item: {
          kind: 'message',
          ...message,
          match: {
            text: makeSnippet(message.text, index, query.length),
            ref: safeRef(message.ref, fallbackRef)
          }
        }
      });
    }
    for (const action of actions) {
      const hit = findActionHit(action, query);
      if (!hit) continue;
      entries.push({
        seq: seqRank(action.ref && action.ref.seq),
        rank: 1,
        item: {
          kind: 'action',
          ...action,
          match: {
            text: makeSnippet(hit.text, hit.index, query.length),
            ref: safeRef(hit.ref, fallbackRef)
          }
        }
      });
    }
    entries.sort(compareEntries);
    allItems = entries.map((entry) => entry.item);
  } else {
    return fail('BAD_REQUEST');
  }
  const candidates = parsed.offset >= allItems.length
    ? []
    : allItems.slice(parsed.offset, parsed.offset + parsed.limit);
  return buildResponse({
    project,
    health,
    candidates,
    hasMoreBeyond: parsed.offset + candidates.length < allItems.length,
    offset: parsed.offset
  });
}

function computeNext(offset, returned, candidatesLength, hasMoreBeyond) {
  return returned < candidatesLength || hasMoreBeyond ? offset + returned : null;
}

function makeResponse(project, items, nextOffset, health, truncated) {
  const response = { ok: true, project, items, next_offset: nextOffset };
  if (health !== null) response.health = health;
  response.truncated = truncated === true;
  return response;
}

function clearLargestHealthArray(health) {
  let bestKey = null;
  let bestLength = 0;
  for (const key of HEALTH_LIST_KEYS) {
    const value = health[key];
    if (Array.isArray(value) && value.length > bestLength) {
      bestKey = key;
      bestLength = value.length;
    }
  }
  if (bestKey === null) return null;
  return { ...health, [bestKey]: [] };
}

function buildResponse({ project, health, candidates, hasMoreBeyond, offset }) {
  let healthValue = health;
  let healthTrimmed = false;
  if (healthValue !== null) {
    let guard = 0;
    while (
      measure(makeResponse(project, [], offset, healthValue, true)) > MAX_RESPONSE_BYTES &&
      guard++ < HEALTH_LIST_KEYS.length + 1
    ) {
      const nextHealth = clearLargestHealthArray(healthValue);
      if (nextHealth === null) break;
      healthValue = nextHealth;
      healthTrimmed = true;
    }
  }
  const items = [];
  let truncated = healthTrimmed;
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const nextIfAdded = computeNext(offset, index + 1, candidates.length, hasMoreBeyond);
    const probe = makeResponse(project, [...items, candidate], nextIfAdded, healthValue, truncated);
    if (measure(probe) <= MAX_RESPONSE_BYTES) {
      items.push(candidate);
      continue;
    }
    if (items.length === 0) {
      const nextOne = computeNext(offset, 1, candidates.length, hasMoreBeyond);
      const preview = shrinkItemToFit(candidate, (candidatePreview) =>
        measure(makeResponse(project, [candidatePreview], nextOne, healthValue, true))
      );
      if (preview) items.push(preview);
      truncated = true;
    } else {
      truncated = true;
    }
    break;
  }
  let nextOffset = computeNext(offset, items.length, candidates.length, hasMoreBeyond);
  let response = makeResponse(project, items, nextOffset, healthValue, truncated);
  let guard = 0;
  while (measure(response) > MAX_RESPONSE_BYTES && guard++ < 12) {
    if (response.items.length > 1) {
      response.items.pop();
      response.next_offset = computeNext(offset, response.items.length, candidates.length, hasMoreBeyond);
      response.truncated = true;
      continue;
    }
    if (response.items.length === 1) {
      const fixedNext = response.next_offset;
      const preview = shrinkItemToFit(response.items[0], (candidatePreview) =>
        measure(makeResponse(project, [candidatePreview], fixedNext, healthValue, true))
      );
      if (preview) {
        response.items[0] = preview;
        response.truncated = true;
        if (measure(response) <= MAX_RESPONSE_BYTES) break;
      }
      response.items = [];
      response.next_offset = candidates.length > 0 ? offset + 1 : null;
      response.truncated = true;
      break;
    }
    if (healthValue !== null) {
      const nextHealth = clearLargestHealthArray(healthValue);
      if (nextHealth === null) break;
      healthValue = nextHealth;
      response = makeResponse(project, response.items, response.next_offset, healthValue, true);
      response.truncated = true;
      continue;
    }
    break;
  }
  return response;
}

function capStringsToLimit(value, maxBytes) {
  if (Array.isArray(value)) {
    for (const item of value) capStringsToLimit(item, maxBytes);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const key of Object.keys(value)) {
    if (key === 'ref') continue;
    const child = value[key];
    if (typeof child === 'string') {
      if (Buffer.byteLength(child, 'utf8') > maxBytes) value[key] = sliceUtf8(child, maxBytes);
    } else {
      capStringsToLimit(child, maxBytes);
    }
  }
}

function locateLargestString(root) {
  let best = null;
  const consider = (parent, key, text) => {
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > 0 && (best === null || bytes > best.bytes)) {
      best = { parent, key, bytes };
    }
  };
  const visit = (value) => {
    if (value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        const child = value[index];
        if (typeof child === 'string') consider(value, index, child);
        else visit(child);
      }
      return;
    }
    for (const key of Object.keys(value)) {
      if (key === 'ref') continue;
      const child = value[key];
      if (typeof child === 'string') consider(value, key, child);
      else visit(child);
    }
  };
  visit(root);
  return best;
}

function shrinkItemToFit(original, measureWithItem) {
  if (original === null || typeof original !== 'object') return original;
  const item = cloneValue(original);
  item.truncated = true;
  if (Array.isArray(item.results) && item.results.length > 8) {
    item.results = item.results.slice(0, 8);
  }
  capStringsToLimit(item, MAX_RESPONSE_BYTES);
  for (let guard = 0; guard < 120; guard += 1) {
    const bytes = measureWithItem(item);
    if (bytes <= MAX_RESPONSE_BYTES) return item;
    const largest = locateLargestString(item);
    if (largest) {
      const ratio = MAX_RESPONSE_BYTES / bytes;
      let target = Math.floor(largest.bytes * ratio) - 32;
      if (target < 0) target = 0;
      if (target >= largest.bytes) target = Math.max(0, largest.bytes - 1);
      const current = largest.parent[largest.key];
      const nextText = sliceUtf8(current, target);
      if (nextText.length === current.length) {
        largest.parent[largest.key] = sliceUtf8(current, Math.max(0, largest.bytes - 1));
      } else {
        largest.parent[largest.key] = nextText;
      }
      continue;
    }
    if (Array.isArray(item.results) && item.results.length > 1) {
      item.results.pop();
      continue;
    }
    break;
  }
  if (measureWithItem(item) <= MAX_RESPONSE_BYTES) return item;
  const minimal = { ref: cloneValue(original.ref ?? null), truncated: true };
  if (typeof original.kind === 'string') minimal.kind = original.kind;
  if (measureWithItem(minimal) <= MAX_RESPONSE_BYTES) return minimal;
  return minimal;
}
