import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { readMap } from '../core/lav-engine.mjs';

const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;
const MAX_PACKAGE_VERSION_LENGTH = 64;
const MAX_FILE_PATH_LENGTH = 200;
const MAX_FILE_SEGMENTS = 16;
const MAX_FILE_CHECKS = 200;

const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const FILE_EXT_RE = /\.[A-Za-z0-9]{1,16}$/;
const FENCED_CODE_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
const SINGLE_BACKTICK_RE = /(?<!`)`([^`\r\n]+)`(?!`)/g;
const EXAMPLE_BEFORE_RE = /(?:例如|比如|譬如|举例|示例|样例|假定|假设|假想|虚构|占位|比方说|(?<![A-Za-z0-9_])如\s*[:：]|(?:\b(?:for\s+example|for\s+instance|such\s+as|example|sample|placeholder|hypothetical|dummy|suppose|assume)\b|\be\.g\.|\bi\.e\.))/i;
const EXAMPLE_AFTER_RE = /(?:为例|作为示例|示例|样例|\b(?:for\s+example|example|sample|placeholder)\b)/i;

const SEMVER = [
  '(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)',
  '(?:-(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)',
  '(?:\\.(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*))*)?',
  '(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?',
].join('');

const SAFE_PACKAGE_VERSION_RE = new RegExp(`^[vV]?${SEMVER}$`);

const CURRENT_VERSION_CONTEXT = [
  '当前版本(?:号)?(?:为|是)?',
  '目前版本(?:号)?(?:为|是)?',
  '现版本(?:为|是)?',
  '最新版本(?:号)?(?:为|是)?',
  '仍(?:然|旧)?(?:为|是)?',
  '依然(?:为|是)?',
  '依旧(?:为|是)?',
  'current\\s+version(?:\\s+(?:is|at))?',
  'currently(?:\\s+(?:at|on|is))?',
  'latest\\s+version(?:\\s+(?:is|at))?',
  'still(?:\\s+(?:at|on|is))?',
  'remains?(?:\\s+(?:at|on|is))?',
].join('|');

const FOCUS_VERSION_RE = new RegExp(
  `(?<![A-Za-z])(?:${CURRENT_VERSION_CONTEXT})[\\s:：=\\[（(\\x60*]*[vV]?(${SEMVER})(?![0-9A-Za-z_+\\-]|\\.[0-9A-Za-z])`,
  'gi',
);

const HISTORY_CONTEXT_RE = new RegExp(
  [
    '历史',
    '旧版本',
    '旧版',
    '旧值',
    '旧数据',
    '老版本',
    '老版',
    '以前',
    '之前',
    '过去',
    '曾用',
    '曾经',
    '原先',
    '原版本',
    '\\b(?:history|historical|previous|prev|old|legacy|past|earlier|prior|deprecated)\\b',
  ].join('|'),
  'i',
);

const DEPENDENCY_CONTEXT_RE = new RegExp(
  [
    '依赖',
    '第三方',
    '上游',
    '\\b(?:(?:dependenc(?:y|ies))|deps?|upstream)\\b',
    '\\bthird[- ]party\\b',
  ].join('|'),
  'i',
);

const STRONG_CURRENT_CONTEXT_RE = /^(?:当前版本|目前版本|现版本|最新版本|current\s+version|latest\s+version)/i;

const CLAUSE_BREAK_RE = /[，,；;。.!?！？、）)\n\r]/;

function readRootPackageVersion(workspace) {
  try {
    if (typeof workspace !== 'string' || workspace.length === 0) return null;
    const packagePath = path.join(path.resolve(workspace), 'package.json');
    const st = lstatSync(packagePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    if (st.nlink > 1) return null;
    if (!Number.isFinite(st.size) || st.size < 0 || st.size > MAX_PACKAGE_JSON_BYTES) return null;
    const raw = readFileSync(packagePath);
    if (!Buffer.isBuffer(raw) || raw.length > MAX_PACKAGE_JSON_BYTES) return null;
    let parsed;
    try {
      parsed = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (typeof parsed.version !== 'string') return null;
    const version = parsed.version.trim();
    if (version.length === 0 || version.length > MAX_PACKAGE_VERSION_LENGTH) return null;
    if (!SAFE_PACKAGE_VERSION_RE.test(version)) return null;
    return version;
  } catch {
    return null;
  }
}

function stripLeadingV(version) {
  return version.startsWith('v') || version.startsWith('V') ? version.slice(1) : version;
}

function isNonCurrentContext(summary, index, matchText) {
  const before = summary.slice(0, index);
  let clauseStart = 0;
  for (let i = before.length - 1; i >= 0; i -= 1) {
    if (CLAUSE_BREAK_RE.test(before[i])) {
      clauseStart = i + 1;
      break;
    }
  }
  const windowText = before.slice(Math.max(clauseStart, before.length - 24));
  if (DEPENDENCY_CONTEXT_RE.test(windowText)) return true;
  if (STRONG_CURRENT_CONTEXT_RE.test(matchText)) return false;
  return HISTORY_CONTEXT_RE.test(windowText);
}

function findFocusVersion(summary, packageVersion) {
  if (typeof summary !== 'string' || typeof packageVersion !== 'string') return null;
  const current = stripLeadingV(packageVersion.trim());
  if (current.length === 0) return null;
  const re = new RegExp(FOCUS_VERSION_RE.source, FOCUS_VERSION_RE.flags);
  let match;
  while ((match = re.exec(summary)) !== null) {
    const recorded = match[1];
    if (isNonCurrentContext(summary, match.index, match[0])) continue;
    if (stripLeadingV(recorded) === current) continue;
    return recorded;
  }
  return null;
}

function isExampleFileContext(text, matchIndex, matchLength) {
  const rawBefore = text.slice(Math.max(0, matchIndex - 24), matchIndex);
  if (/(?:^|[\s,，;；(（:：])(?:e\.g\.|i\.e\.)[\s,，:：]*$/i.test(rawBefore)) return true;

  let clauseStart = 0;
  for (let i = matchIndex - 1; i >= 0; i -= 1) {
    if (CLAUSE_BREAK_RE.test(text[i])) {
      clauseStart = i + 1;
      break;
    }
  }
  const before = text.slice(Math.max(clauseStart, matchIndex - 40), matchIndex);
  if (EXAMPLE_BEFORE_RE.test(before)) return true;

  const afterStart = matchIndex + matchLength;
  let clauseEnd = text.length;
  for (let i = afterStart; i < text.length; i += 1) {
    if (CLAUSE_BREAK_RE.test(text[i])) {
      clauseEnd = i;
      break;
    }
  }
  const after = text.slice(afterStart, Math.min(clauseEnd, afterStart + 24));
  return EXAMPLE_AFTER_RE.test(after);
}

function parseRelativeFileCandidate(candidate) {
  if (typeof candidate !== 'string') return null;
  if (candidate.length < 5 || candidate.length > MAX_FILE_PATH_LENGTH) return null;
  if (!candidate.startsWith('./')) return null;
  if (candidate.includes('\\') || candidate.includes('..') || candidate.includes(':')) return null;
  if (/\s/.test(candidate)) return null;

  const rest = candidate.slice(2);
  const segments = rest.split('/');
  if (segments.length === 0 || segments.length > MAX_FILE_SEGMENTS) return null;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!SAFE_SEGMENT_RE.test(seg)) return null;
    if (seg.toLowerCase() === 'node_modules') return null;
    if (WINDOWS_RESERVED_RE.test(seg)) return null;
  }

  const fileName = segments[segments.length - 1];
  if (!FILE_EXT_RE.test(fileName)) return null;
  return segments;
}

function checkWorkspaceFile(workspaceRoot, segments) {
  let current = workspaceRoot;
  for (let i = 0; i < segments.length; i += 1) {
    current = path.join(current, segments[i]);
    let st;
    try {
      st = lstatSync(current);
    } catch (err) {
      if (err && err.code === 'ENOENT') return 'missing';
      return 'reject';
    }
    if (st.isSymbolicLink()) return 'reject';
    if (i < segments.length - 1 && !st.isDirectory()) return 'reject';
  }
  return 'exists';
}

function collectMissingFileHints(sortedCards, workspace) {
  if (typeof workspace !== 'string' || workspace.length === 0) return [];
  const workspaceRoot = path.resolve(workspace);
  const pathCache = new Map();
  const hints = [];
  let checksUsed = 0;

  for (const card of sortedCards) {
    if (typeof card.summary !== 'string' || !card.summary.includes('`./')) continue;
    const cleaned = card.summary.replace(FENCED_CODE_RE, (m) => ' '.repeat(m.length));
    const re = new RegExp(SINGLE_BACKTICK_RE.source, SINGLE_BACKTICK_RE.flags);
    const seenInCard = new Set();
    let match;
    while ((match = re.exec(cleaned)) !== null) {
      const candidate = match[1];
      if (seenInCard.has(candidate)) continue;
      const segments = parseRelativeFileCandidate(candidate);
      if (!segments) continue;
      if (isExampleFileContext(cleaned, match.index, match[0].length)) continue;

      seenInCard.add(candidate);
      let status = pathCache.get(candidate);
      if (status === undefined) {
        if (checksUsed >= MAX_FILE_CHECKS) continue;
        checksUsed += 1;
        status = checkWorkspaceFile(workspaceRoot, segments);
        pathCache.set(candidate, status);
      }

      if (status === 'missing') {
        hints.push({
          kind: 'missing_file',
          key: card.key,
          recorded: candidate,
          current: 'missing',
        });
      }
    }
  }
  return hints;
}

function toReportCard(card) {
  return {
    key: typeof card.key === 'string' ? card.key : '',
    title: typeof card.title === 'string' ? card.title : '',
    category: typeof card.category === 'string' ? card.category : '',
    domain: typeof card.domain === 'string' ? card.domain : '',
    summary: typeof card.summary === 'string' ? card.summary : '',
    version: card.version,
    promoted_version: card.promoted_version ?? null,
    updated_at: typeof card.updated_at === 'string' ? card.updated_at : '',
  };
}

function failure(code, error) {
  return { ok: false, code, error };
}

export function buildReport({ workspace } = {}) {
  let map;
  try {
    map = readMap({ workspace, includeAll: true });
  } catch {
    return failure('READ_MAP_FAILED', 'Failed to read workspace map.');
  }

  if (!map || map.ok !== true) {
    const code = map && typeof map.code === 'string' && map.code.length > 0 ? map.code : 'READ_MAP_FAILED';
    if (code === 'NOT_INITIALIZED') {
      return failure(code, 'Workspace is not initialized.');
    }
    if (code === 'INVALID_INPUT') {
      return failure(code, 'Invalid workspace input.');
    }
    return failure(code, 'Failed to read workspace map.');
  }

  if (!Array.isArray(map.cards)) {
    return failure('READ_MAP_FAILED', 'Failed to read workspace map.');
  }

  const allCards = [];
  const seenKeys = new Set();
  for (const card of map.cards) {
    if (!card || typeof card !== 'object' || Array.isArray(card)) continue;
    allCards.push(card);
    if (typeof card.key === 'string') seenKeys.add(card.key);
  }
  if (map.focus && typeof map.focus === 'object' && !Array.isArray(map.focus)) {
    const focusKey = typeof map.focus.key === 'string' ? map.focus.key : null;
    if (focusKey === null || !seenKeys.has(focusKey)) {
      allCards.push(map.focus);
    }
  }

  const activeCards = allCards.filter((card) => card.status === 'active');
  const archived = Number.isInteger(map.archived_count) && map.archived_count >= 0
    ? map.archived_count
    : allCards.filter((card) => card.status === 'archived').length;
  const superseded = Number.isInteger(map.superseded_count) && map.superseded_count >= 0
    ? map.superseded_count
    : allCards.filter((card) => card.status === 'superseded').length;

  const reportCards = activeCards.map(toReportCard);
  const sortedCards = reportCards
    .map((card, index) => ({ card, index }))
    .sort((a, b) => {
      const aTime = Date.parse(a.card.updated_at);
      const bTime = Date.parse(b.card.updated_at);
      const aValue = Number.isFinite(aTime) ? aTime : -Infinity;
      const bValue = Number.isFinite(bTime) ? bTime : -Infinity;
      if (aValue !== bValue) return bValue - aValue;
      return a.index - b.index;
    })
    .map((entry) => entry.card);

  const counts = {
    active: activeCards.length,
    archived,
    superseded,
    updated: activeCards.filter((card) => typeof card.version === 'number' && card.version > 1).length,
    decisions: activeCards.filter((card) => card.category === 'decision').length,
  };

  const packageVersion = readRootPackageVersion(map.workspace);
  const hints = [];

  for (const card of sortedCards) {
    if (card.category !== 'focus') continue;
    const recorded = findFocusVersion(card.summary, packageVersion);
    if (recorded !== null) {
      hints.push({
        kind: 'focus_version',
        key: card.key,
        recorded,
        current: packageVersion,
      });
    }
  }

  for (const card of sortedCards) {
    const promoted = card.promoted_version;
    const version = card.version;
    if (
      typeof promoted === 'number'
      && Number.isFinite(promoted)
      && promoted > 0
      && typeof version === 'number'
      && Number.isFinite(version)
      && promoted < version
    ) {
      hints.push({
        kind: 'promotion_gap',
        key: card.key,
        recorded: String(promoted),
        current: String(version),
      });
    }
  }

  for (const hint of collectMissingFileHints(sortedCards, map.workspace)) {
    hints.push(hint);
  }

  const project = map.project && typeof map.project.project_id === 'string' ? map.project.project_id : '';

  return {
    ok: true,
    project,
    package_version: packageVersion,
    counts,
    cards: sortedCards,
    hints,
  };
}
