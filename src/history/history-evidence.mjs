import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RESIDUE_HOSTS } from '../capture/residue-schema.mjs';

const HOSTS = new Set(RESIDUE_HOSTS);
const LINK = /\]\((lavatory:\/\/[^)\r\n]*)\)/gi;
const SQL = 'SELECT truncated FROM residue_events WHERE project COLLATE BINARY = ? AND host COLLATE BINARY = ? AND session_id COLLATE BINARY = ? AND seq = ?';

function parseDestination(dest) {
  const parts = /^lavatory:\/\/([^/]+)\/([^/]+)\/([^/]+)$/i.exec(dest);
  if (!parts || /[\x00-\x20\x7f]/.test(dest.slice(11))) return null;
  const [, host, rawSession, rawSeq] = parts;
  if (!HOSTS.has(host)) return null;
  if (rawSeq.length > 16 || !/^(?:0|[1-9]\d*)$/.test(rawSeq)) return null;
  const seq = Number(rawSeq);
  if (!Number.isSafeInteger(seq) || rawSession.length > 1536) return null;
  let session_id;
  try {
    session_id = decodeURIComponent(rawSession);
  } catch {
    return null;
  }
  if (!session_id || session_id.length > 512 || session_id === '.' || session_id === '..') return null;
  if (/[\x00-\x1f\x7f/\\?#]/.test(session_id)) return null;
  return { host, session_id, seq };
}

export function resolveEvidence(body, options = {}) {
  if (typeof body !== 'string') return [];
  const refs = [];
  for (const match of body.matchAll(LINK)) {
    const parsed = parseDestination(match[1]);
    refs.push(parsed ? { ...parsed, status: 'pending' } : { host: null, session_id: null, seq: null, status: 'invalid' });
  }
  const pending = refs.filter((ref) => ref.status === 'pending');
  if (pending.length === 0) return refs;
  const fail = (status) => {
    for (const ref of pending) if (ref.status === 'pending') ref.status = status;
  };
  const dataDir = options && typeof options === 'object' ? options.dataDir : undefined;
  const project = options && typeof options === 'object' ? options.project : undefined;
  if (typeof dataDir !== 'string' || dataDir.length === 0 || typeof project !== 'string' || project.length === 0) {
    fail('unavailable');
    return refs;
  }
  const dbPath = join(dataDir, 'residue.sqlite');
  if (!existsSync(dbPath)) {
    fail('missing');
    return refs;
  }
  let db = null;
  try {
    if (!statSync(dbPath).isFile()) throw new Error('not a file');
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 10000;');
    const statement = db.prepare(SQL);
    for (const ref of pending) {
      const row = statement.get(project, ref.host, ref.session_id, ref.seq);
      if (row === undefined || row === null) ref.status = 'missing';
      else ref.status = row.truncated ? 'truncated' : 'available';
    }
  } catch {
    fail('unavailable');
  } finally {
    if (db !== null) {
      try { db.close(); } catch { /* ignore */ }
    }
  }
  return refs;
}
