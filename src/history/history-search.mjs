import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { projectSession } from './history-project.mjs';
import { RESIDUE_HOSTS } from '../capture/residue-schema.mjs';
const PROJECT_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const HOSTS = new Set(RESIDUE_HOSTS);
const KINDS = new Set(['user', 'assistant', 'action']);
const MAX_ROWS = 10000;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_JSON = 32 * 1024;
const MAX_PREVIEW = 200;
const failure = (code) => ({ ok: false, code });
function hasForbiddenText(value) {
  if (value.includes('\u0000')) return true;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}
function parseInput(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const query = args.query;
  if (typeof query !== 'string' || query.length < 1 || query.length > 256 || hasForbiddenText(query)) return null;
  const host = args.host ?? null;
  if (host !== null && !HOSTS.has(host)) return null;
  const sessionId = args.session_id ?? null;
  if (sessionId !== null && (typeof sessionId !== 'string' || !sessionId || host === null)) return null;
  const since = args.since ?? null;
  const until = args.until ?? null;
  if (since !== null && (!Number.isInteger(since) || since < 0)) return null;
  if (until !== null && (!Number.isInteger(until) || until < 0)) return null;
  if (since !== null && until !== null && since > until) return null;
  const kind = args.kind ?? null;
  if (kind !== null && !KINDS.has(kind)) return null;
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 20;
  if (!Number.isInteger(offset) || offset < 0) return null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return null;
  return { query, host, sessionId, since, until, kind, offset, limit };
}
const preview = (text, query) => {
  const value = String(text ?? '');
  if (value.length <= MAX_PREVIEW) return value;
  const needle = typeof query === 'string' ? query : '';
  const index = needle.length > 0 ? value.indexOf(needle) : -1;
  if (index < 0) return value.slice(0, MAX_PREVIEW);
  const needleLength = Math.min(needle.length, MAX_PREVIEW);
  const lead = Math.floor((MAX_PREVIEW - needleLength) / 2);
  let start = Math.max(0, index - lead);
  const maxStart = value.length - MAX_PREVIEW;
  if (start > maxStart) start = maxStart;
  return value.slice(start, start + MAX_PREVIEW);
};
const key = (host, sid, seq) => `${host}\u0000${sid}\u0000${seq}`;
function compareHits(a, b) {
  if (a.occurred_at !== b.occurred_at) return b.occurred_at - a.occurred_at;
  if (a.ref.host !== b.ref.host) return a.ref.host < b.ref.host ? -1 : 1;
  if (a.ref.session_id !== b.ref.session_id) return a.ref.session_id < b.ref.session_id ? -1 : 1;
  return a.ref.seq - b.ref.seq;
}
export function searchHistory(args, opts = {}) {
  const input = parseInput(args);
  const { dataDir, project } = opts ?? {};
  if (!input || typeof project !== 'string' || !PROJECT_RE.test(project)) return failure('INVALID_INPUT');
  if (typeof dataDir !== 'string' || !dataDir) return failure('UNAVAILABLE');
  const dbPath = path.join(dataDir, 'residue.sqlite');
  if (!existsSync(dbPath)) return { ok: true, project, items: [], next_offset: null, truncated: false };
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const stats = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(CAST(payload_json AS BLOB))), 0) AS bytes FROM residue_events WHERE project COLLATE BINARY = ?').get(project);
    if (Number(stats.n) > MAX_ROWS || Number(stats.bytes) > MAX_BYTES) return failure('TOO_LARGE');
    let sql = 'SELECT host, session_id, seq, turn, step, event_type, parent_session_id, agent_id, agent_path, occurred_at, payload_json, truncated FROM residue_events WHERE project COLLATE BINARY = ?';
    const params = [project];
    if (input.host !== null) { sql += ' AND host COLLATE BINARY = ?'; params.push(input.host); }
    if (input.sessionId !== null) { sql += ' AND session_id COLLATE BINARY = ?'; params.push(input.sessionId); }
    sql += ' ORDER BY host, session_id, seq LIMIT 10001';
    const rows = db.prepare(sql).all(...params);
    if (rows.length > MAX_ROWS) return failure('TOO_LARGE');
    const sessions = new Map();
    const when = new Map();
    for (const row of rows) {
      let payload = {};
      if (row.payload_json != null && row.payload_json !== '') {
        try { payload = JSON.parse(row.payload_json); } catch { payload = {}; }
      }
      const seq = Number(row.seq);
      const occurred_at = Number(row.occurred_at ?? 0);
      const event = { project, host: row.host, session_id: row.session_id, seq, turn: row.turn, step: row.step, event_type: row.event_type, parent_session_id: row.parent_session_id, agent_id: row.agent_id, agent_path: row.agent_path, occurred_at, payload, truncated: Boolean(Number(row.truncated)) };
      const skey = key(row.host, row.session_id, '');
      let events = sessions.get(skey);
      if (!events) { events = []; sessions.set(skey, events); }
      events.push(event);
      when.set(key(row.host, row.session_id, seq), occurred_at);
    }
    const hits = [];
    const addHit = (ref, kind, text) => {
      const at = when.get(key(ref.host, ref.session_id, ref.seq));
      if (at === undefined) return;
      if (input.since !== null && at < input.since) return;
      if (input.until !== null && at > input.until) return;
      if (input.kind !== null && input.kind !== kind) return;
      hits.push({ ref, kind, occurred_at: at, preview: preview(text, input.query) });
    };
    for (const events of sessions.values()) {
      const view = projectSession(events);
      for (const message of view.messages ?? []) {
        const text = typeof message.text === 'string' ? message.text : '';
        if (text.includes(input.query)) addHit(message.ref, message.role, text);
      }
      for (const action of view.actions ?? []) {
        const name = typeof action.name === 'string' ? action.name : '';
        const argsText = typeof action.arguments === 'string' ? action.arguments : String(action.arguments ?? '');
        if (name.includes(input.query) || argsText.includes(input.query)) addHit(action.ref, 'action', `${name} ${argsText}`.trim());
        for (const result of action.results ?? []) {
          const text = typeof result.text === 'string' ? result.text : String(result.text ?? '');
          if (text.includes(input.query)) addHit(result.ref, 'action', text);
        }
      }
    }
    hits.sort(compareHits);
    const total = hits.length;
    let page = hits.slice(input.offset, input.offset + input.limit);
    const build = (items) => {
      const next = input.offset + items.length < total ? input.offset + items.length : null;
      return { ok: true, project, items, next_offset: next, truncated: next !== null };
    };
    let result = build(page);
    while (page.length > 0 && Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_JSON) {
      page = page.slice(0, -1);
      result = build(page);
    }
    if (page.length === 0 && input.offset < total) return failure('TOO_LARGE');
    if (Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_JSON) return failure('TOO_LARGE');
    return result;
  } catch {
    return failure('UNAVAILABLE');
  } finally {
    if (db) { try { db.close(); } catch {} }
  }
}
