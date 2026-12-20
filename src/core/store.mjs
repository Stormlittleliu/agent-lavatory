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
const ANCHORS_MAX = 16;
const FACT_TEXT_MAX = 200;
const RECHECK_MAX = 500;
const SUMMARY_MAX_CODE_POINTS = 120;
const HEADINGS_MAX_COUNT = 12;
const HEADING_MAX_CODE_POINTS = 80;
const QUERY_SNIPPET_MAX_CODE_POINTS = 160;
const ARCHIVED_KEYS_PREVIEW_MAX = 20;
const SHA256_RE = /^[0-9a-f]{64}$/;
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/;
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
const POLARITIES = Object.freeze(['positive', 'negative', 'observation']);
const POLARITY_SET = new Set(POLARITIES);
const POLARITY_SQL_LIST = POLARITIES.map((polarity) => `'${polarity}'`).join(', ');
const NEGATIVE_UNANCHORED_MESSAGE =
  'Negative judgments require at least one file or commit anchor and a non-empty recheck procedure; record an observation instead.';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidName(value) {
  return typeof value === 'string' && NAME_RE.test(value);
}

function isValidKind(value) {
  return typeof value === 'string' && KIND_SET.has(value);
}

function isValidPolarity(value) {
  return typeof value === 'string' && POLARITY_SET.has(value);
}

function normalizeTrimmedText(value, maxLength) {
  if (typeof value !== 'string' || hasForbiddenText(value)) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    return null;
  }
  return trimmed;
}

function isValidAnchorFilePath(value) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim().length === 0 ||
    value.startsWith('/') ||
    value.includes('\\') ||
    hasForbiddenText(value)
  ) {
    return false;
  }
  return !value.split('/').includes('..');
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

function negativeUnanchoredFailure() {
  return {
    ok: false,
    code: 'NEGATIVE_UNANCHORED',
    message: NEGATIVE_UNANCHORED_MESSAGE,
  };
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

function normalizeAnchors(value) {
  if (!Array.isArray(value) || value.length > ANCHORS_MAX) {
    return null;
  }
  const anchors = [];
  for (const item of value) {
    if (!isPlainObject(item) || typeof item.type !== 'string') {
      return null;
    }
    if (item.type === 'file') {
      if (
        !isValidAnchorFilePath(item.path) ||
        typeof item.sha256 !== 'string' ||
        !SHA256_RE.test(item.sha256)
      ) {
        return null;
      }
      anchors.push({ type: 'file', path: item.path, sha256: item.sha256 });
    } else if (item.type === 'commit') {
      if (typeof item.sha !== 'string' || !COMMIT_SHA_RE.test(item.sha)) {
        return null;
      }
      anchors.push({ type: 'commit', sha: item.sha });
    } else if (item.type === 'fact') {
      const text = normalizeTrimmedText(item.text, FACT_TEXT_MAX);
      if (text === null) {
        return null;
      }
      anchors.push({ type: 'fact', text });
    } else {
      return null;
    }
  }
  return anchors;
}

function parseAnchors(value) {
  if (Array.isArray(value)) {
    return value.filter((item) => isPlainObject(item));
  }
  if (typeof value !== 'string') {
    return [];
  }
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.some((item) => !isPlainObject(item))) {
      return [];
    }
    return parsed;
  } catch {
    return [];
  }
}

function sameAnchor(left, right) {
  if (left.type !== right.type) {
    return false;
  }
  if (left.type === 'file') {
    return left.path === right.path && left.sha256 === right.sha256;
  }
  if (left.type === 'commit') {
    return left.sha === right.sha;
  }
  return left.text === right.text;
}

function sameAnchors(left, right) {
  if (left.length !== right.length) {
    return false;
  }
  for (let i = 0; i < left.length; i += 1) {
    if (!sameAnchor(left[i], right[i])) {
      return false;
    }
  }
  return true;
}

function parsePolarity(value) {
  return isValidPolarity(value) ? value : null;
}

function parseRecheck(value) {
  return typeof value === 'string' ? value : null;
}

function hasVerifiableAnchor(anchors) {
  return anchors.some((anchor) => anchor.type === 'file' || anchor.type === 'commit');
}

function truncateCodePoints(text, maxCodePoints) {
  let out = '';
  let count = 0;
  for (const character of text) {
    if (count >= maxCodePoints) {
      break;
    }
    out += character;
    count += 1;
  }
  return out;
}

function clipQuerySnippet(value, needleLower) {
  const collapsed = String(value ?? '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(collapsed);
  if (chars.length <= QUERY_SNIPPET_MAX_CODE_POINTS) {
    return collapsed;
  }
  const lowerCollapsed = collapsed.toLowerCase();
  const matchIndex = lowerCollapsed.indexOf(needleLower);
  let matchCodePointIndex = 0;
  if (matchIndex > 0) {
    matchCodePointIndex = Array.from(collapsed.slice(0, matchIndex)).length;
  }
  const matchSpan = Math.min(
    Math.max(1, Array.from(needleLower).length),
    QUERY_SNIPPET_MAX_CODE_POINTS,
  );
  const contentBudget = QUERY_SNIPPET_MAX_CODE_POINTS - 2;
  let start = matchCodePointIndex - Math.floor(Math.max(0, contentBudget - matchSpan) / 2);
  if (start < 0) {
    start = 0;
  }
  let end = start + contentBudget;
  if (end > chars.length) {
    end = chars.length;
    start = Math.max(0, end - contentBudget);
  }
  let snippet = chars.slice(start, end).join('');
  if (start > 0) {
    snippet = `…${snippet}`;
  }
  if (end < chars.length) {
    snippet = `${snippet}…`;
  }
  return snippet;
}

function extractQueryMatch(row, query) {
  const needle = typeof query === 'string' ? query.trim() : '';
  if (needle.length === 0) {
    return null;
  }
  const needleLower = needle.toLowerCase();
  const keyText = typeof row.key === 'string' ? row.key : '';
  const titleText = typeof row.title === 'string' ? row.title : '';
  const bodyText = typeof row.body === 'string' ? row.body : '';
  const keyMatches = keyText.toLowerCase().includes(needleLower);
  const titleMatches = titleText.toLowerCase().includes(needleLower);
  const bodyMatches = bodyText.toLowerCase().includes(needleLower);
  const fields = [];
  if (keyMatches) {
    fields.push('key');
  }
  if (titleMatches) {
    fields.push('title');
  }
  if (bodyMatches) {
    fields.push('body');
  }
  let snippetSource = bodyText;
  if (!bodyMatches) {
    if (titleMatches) {
      snippetSource = titleText;
    } else if (keyMatches) {
      snippetSource = keyText;
    } else {
      snippetSource = bodyText || titleText || keyText;
    }
  }
  return {
    fields,
    source: `${row.key}@${row.version}`,
    snippet: clipQuerySnippet(snippetSource, needleLower),
  };
}

function normalizeHeadingComparison(text) {
  return typeof text === 'string' ? text.replace(/\s+#+\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase() : '';
}

export function summarize(body, title = '') {
  let source = body;
  const leadingH1 = /^\s*#\s+([^\r\n]+)\r?\n+([\s\S]+)$/.exec(body);
  if (leadingH1 && leadingH1[2].trim().length > 0) {
    const h1Norm = normalizeHeadingComparison(leadingH1[1]);
    const titleNorm = normalizeHeadingComparison(title);
    if (titleNorm.length > 0 && h1Norm === titleNorm) {
      source = leadingH1[2];
    }
  }
  const normalized = source.replace(/\s+/g, ' ').trim();
  return truncateCodePoints(normalized, SUMMARY_MAX_CODE_POINTS);
}

export function extractHeadings(body) {
  const headings = [];
  const lines = body.split(/\r?\n/);
  let fenceChar = null;
  let fenceLen = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const ch = marker[0];
      const len = marker.length;
      if (fenceChar === null) {
        fenceChar = ch;
        fenceLen = len;
        continue;
      }
      if (ch === fenceChar && len >= fenceLen && fenceMatch[2].trim() === '') {
        fenceChar = null;
        fenceLen = 0;
        continue;
      }
    }
    if (fenceChar !== null) {
      continue;
    }
    const headingMatch = /^#{2,3}\s+(.+)$/.exec(trimmed);
    if (!headingMatch) {
      continue;
    }
    const clean = headingMatch[1]
      .replace(/\s+#+\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean.length === 0) {
      continue;
    }
    headings.push(truncateCodePoints(clean, HEADING_MAX_CODE_POINTS));
    if (headings.length >= HEADINGS_MAX_COUNT) {
      break;
    }
  }
  return headings;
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
    anchors: parseAnchors(row.anchors),
    polarity: parsePolarity(row.polarity),
    recheck: parseRecheck(row.recheck),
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
    polarity: parsePolarity(row.polarity),
    anchors: parseAnchors(row.anchors),
    version: row.version,
    status: row.status,
    updated_at: row.updated_at,
    summary: summarize(row.body, row.title),
    headings: extractHeadings(row.body),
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
  scopes TEXT NOT NULL DEFAULT '[]',
  anchors TEXT NOT NULL DEFAULT '[]',
  polarity TEXT NULL CHECK (polarity IS NULL OR polarity IN (${POLARITY_SQL_LIST})),
  recheck TEXT NULL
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
    if (!columns.has('anchors')) {
      db.exec(`ALTER TABLE docs ADD COLUMN anchors TEXT NOT NULL DEFAULT '[]'`);
    }
    if (!columns.has('polarity')) {
      db.exec(
        `ALTER TABLE docs ADD COLUMN polarity TEXT NULL CHECK (polarity IS NULL OR polarity IN (${POLARITY_SQL_LIST}))`,
      );
    }
    if (!columns.has('recheck')) {
      db.exec(`ALTER TABLE docs ADD COLUMN recheck TEXT NULL`);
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
    SELECT id, [key], title, body, source, kind, scopes, anchors, polarity, recheck, version, status, updated_at
    FROM docs
    WHERE project = ? AND [key] = ? AND status = 'active'
    LIMIT 1
  `);
  const stmtByVersion = db.prepare(`
    SELECT id, [key], title, body, source, kind, scopes, anchors, polarity, recheck, version, status, updated_at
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
    INSERT INTO docs (project, [key], version, id, title, body, source, kind, scopes, anchors, polarity, recheck, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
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
      AND (? = '' OR instr(lower([key]), lower(?)) > 0 OR instr(lower(title), lower(?)) > 0 OR instr(lower(body), lower(?)) > 0)
  `);
  const stmtListFiltered = db.prepare(`
    SELECT id, [key], title, body, source, kind, scopes, anchors, polarity, recheck, version, status, updated_at
    FROM docs
    WHERE project = ? AND status = 'active'
      AND (? IS NULL OR kind = ?)
      AND (? IS NULL OR EXISTS (
        SELECT 1 FROM json_each(docs.scopes) AS scope_item WHERE scope_item.value = ?
      ))
      AND (? = '' OR instr(lower([key]), lower(?)) > 0 OR instr(lower(title), lower(?)) > 0 OR instr(lower(body), lower(?)) > 0)
    ORDER BY [key] ASC
    LIMIT ? OFFSET ?
  `);
  const stmtArchivedKeysCount = db.prepare(`
    SELECT COUNT(DISTINCT [key]) AS total
    FROM docs
    WHERE project = ? AND status = 'archived'
  `);
  const stmtArchivedKeys = db.prepare(`
    SELECT DISTINCT [key]
    FROM docs
    WHERE project = ? AND status = 'archived'
    ORDER BY [key] ASC
    LIMIT ?
  `);
  const stmtSnapshot = db.prepare(`
    SELECT id, [key], title, body, source, kind, scopes, anchors, polarity, recheck, version, status, updated_at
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
    const { key, title, body, source, expected_version, kind, scopes, anchors, polarity, recheck } = args;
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

    let requestedAnchors;
    if (anchors !== undefined) {
      const normalized = normalizeAnchors(anchors);
      if (normalized === null) {
        return invalidInput();
      }
      requestedAnchors = normalized;
    }

    let requestedPolarity;
    if (polarity !== undefined) {
      if (polarity !== null && !isValidPolarity(polarity)) {
        return invalidInput();
      }
      requestedPolarity = polarity;
    }

    let requestedRecheck;
    if (recheck !== undefined) {
      if (recheck === null) {
        requestedRecheck = null;
      } else {
        const normalized = normalizeTrimmedText(recheck, RECHECK_MAX);
        if (normalized === null) {
          return invalidInput();
        }
        requestedRecheck = normalized;
      }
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
        const nextKind = requestedKind === undefined ? 'note' : requestedKind;
        const nextScopes = requestedScopes === undefined ? [] : requestedScopes;
        const nextAnchors = requestedAnchors === undefined ? [] : requestedAnchors;
        const nextPolarity = requestedPolarity === undefined ? null : requestedPolarity;
        const nextRecheck = requestedRecheck === undefined ? null : requestedRecheck;
        if (
          nextPolarity === 'negative' &&
          (!hasVerifiableAnchor(nextAnchors) || nextRecheck === null || nextRecheck.length === 0)
        ) {
          return negativeUnanchoredFailure();
        }
        const now = new Date().toISOString();
        const doc = {
          id: randomUUID(),
          key,
          title,
          body,
          source,
          kind: nextKind,
          scopes: nextScopes,
          anchors: nextAnchors,
          polarity: nextPolarity,
          recheck: nextRecheck,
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
          JSON.stringify(nextAnchors),
          nextPolarity,
          nextRecheck,
          now,
        );
        return { ok: true, doc };
      }

      if (active.version !== expected_version) {
        return versionConflict(active.version);
      }

      const activeScopes = parseScopes(active.scopes);
      const activeAnchors = parseAnchors(active.anchors);
      const activePolarity = parsePolarity(active.polarity);
      const activeRecheck = parseRecheck(active.recheck);
      const nextKind = requestedKind === undefined ? active.kind : requestedKind;
      const nextScopes = requestedScopes === undefined ? activeScopes : requestedScopes;
      const nextAnchors = requestedAnchors === undefined ? activeAnchors : requestedAnchors;
      const nextPolarity = requestedPolarity === undefined ? activePolarity : requestedPolarity;
      const nextRecheck = requestedRecheck === undefined ? activeRecheck : requestedRecheck;

      if (
        nextPolarity === 'negative' &&
        (!hasVerifiableAnchor(nextAnchors) || nextRecheck === null || nextRecheck.length === 0)
      ) {
        return negativeUnanchoredFailure();
      }

      if (
        active.title === title &&
        active.body === body &&
        active.kind === nextKind &&
        sameScopes(activeScopes, nextScopes) &&
        sameAnchors(activeAnchors, nextAnchors) &&
        activePolarity === nextPolarity &&
        activeRecheck === nextRecheck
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
        JSON.stringify(nextAnchors),
        nextPolarity,
        nextRecheck,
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
          anchors: nextAnchors,
          polarity: nextPolarity,
          recheck: nextRecheck,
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
      const archivedCountRow = stmtArchivedKeysCount.get(project);
      const archivedKeys = stmtArchivedKeys.all(project, ARCHIVED_KEYS_PREVIEW_MAX).map((row) => row.key);
      const matchQuery = queryText.trim().length > 0 ? queryText : null;
      const items = rows.map((row) => {
        const item = toListItem(row);
        if (matchQuery !== null) {
          const match = extractQueryMatch(row, matchQuery);
          if (match !== null) {
            item.match = match;
          }
        }
        return item;
      });
      return {
        ok: true,
        total: Number(totalRow.total),
        items,
        archived_count: Number(archivedCountRow.total),
        archived_keys: archivedKeys,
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
