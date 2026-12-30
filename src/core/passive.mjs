import { isPassiveKey, normalizeActor } from './passive-contract.mjs';
import { createPolicy } from './passive-policy.mjs';

const RESERVED = new Set(['.lavatory', '.restaurant']);
const MAX_PATHS = 64;
const MAX_PATH = 4096;

function startsWithSegs(full, prefix) {
  if (prefix.length > full.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (full[i] !== prefix[i]) return false;
  }
  return true;
}

function hasUnsafeRaw(raw) {
  if (raw.includes('\0')) return true;
  const parts = raw.split(/[\\/]+/);
  for (const part of parts) {
    if (part === '..') return true;
    if (RESERVED.has(part.toLowerCase())) return true;
  }
  return false;
}

function parseRoot(root) {
  if (typeof root !== 'string') return null;
  const r = root.trim();
  if (!r || r.length > MAX_PATH || r.includes('\0')) return null;
  if (/^[A-Za-z]:[\\/]/.test(r)) {
    if (hasUnsafeRaw(r)) return null;
    const drive = r.slice(0, 2).toLowerCase();
    const segs = [];
    for (const part of r.slice(2).split(/[\\/]+/)) {
      if (!part || part === '.') continue;
      if (part === '..' || RESERVED.has(part.toLowerCase())) return null;
      segs.push(part.toLowerCase());
    }
    return { kind: 'win', drive, segs };
  }
  if (r.startsWith('/')) {
    if (hasUnsafeRaw(r)) return null;
    const segs = [];
    for (const part of r.slice(1).split('/')) {
      if (!part || part === '.') continue;
      if (part === '..' || RESERVED.has(part.toLowerCase())) return null;
      segs.push(part);
    }
    return { kind: 'posix', segs };
  }
  return null;
}

function parseAbsWin(raw, root) {
  if (!/^[A-Za-z]:[\\/]/.test(raw) || hasUnsafeRaw(raw)) return null;
  if (raw.slice(0, 2).toLowerCase() !== root.drive) return null;
  const segs = [];
  for (const part of raw.slice(2).split(/[\\/]+/)) {
    if (!part || part === '.') continue;
    if (part === '..' || RESERVED.has(part.toLowerCase())) return null;
    segs.push(part.toLowerCase());
  }
  return segs;
}

function parseAbsPosix(raw) {
  if (!raw.startsWith('/') || hasUnsafeRaw(raw)) return null;
  const segs = [];
  for (const part of raw.slice(1).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' || RESERVED.has(part.toLowerCase())) return null;
    segs.push(part);
  }
  return segs;
}

function parseCwd(raw, root) {
  if (typeof raw !== 'string' || hasUnsafeRaw(raw)) return null;
  let segs;
  if (root.kind === 'win') {
    segs = parseAbsWin(raw, root);
  } else {
    if (/^[A-Za-z]:/.test(raw)) return null;
    segs = parseAbsPosix(raw);
  }
  if (!segs || !startsWithSegs(segs, root.segs)) return null;
  return segs.slice(root.segs.length);
}

function resolveRelative(raw, root, cwdRel) {
  const parts = raw.split(root.kind === 'win' ? /[\\/]+/ : /\//);
  const out = [...cwdRel];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..' || RESERVED.has(part.toLowerCase())) return null;
    if (root.kind === 'win' && part.includes(':')) return null;
    out.push(root.kind === 'win' ? part.toLowerCase() : part);
  }
  return out;
}

function resolvePath(raw, root, cwdRel) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > MAX_PATH || hasUnsafeRaw(s)) return null;
  if (root.kind === 'win') {
    if (/^[A-Za-z]:/.test(s)) {
      if (!/^[A-Za-z]:[\\/]/.test(s)) return null;
      const segs = parseAbsWin(s, root);
      if (!segs || !startsWithSegs(segs, root.segs)) return null;
      return segs.slice(root.segs.length);
    }
    if (s.startsWith('/') || s.startsWith('\\')) return null;
    return resolveRelative(s, root, cwdRel);
  }
  if (/^[A-Za-z]:/.test(s)) return null;
  if (s.startsWith('/')) {
    const segs = parseAbsPosix(s);
    if (!segs || !startsWithSegs(segs, root.segs)) return null;
    return segs.slice(root.segs.length);
  }
  return resolveRelative(s, root, cwdRel);
}

function parseWaypoint(raw, root) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > MAX_PATH || s.includes('\0')) return null;
  if (s.startsWith('/') || s.startsWith('\\') || /^[A-Za-z]:/.test(s)) return null;
  if (hasUnsafeRaw(s)) return null;
  const slashNorm = s.replace(/\\/g, '/');
  const base = slashNorm.replace(/\/+$/, '').split('/').pop() || '';
  const hasSlash = slashNorm.includes('/');
  const hasExt = base !== '.' && base !== '..' && /\.[^./]+$/.test(base);
  if (!hasSlash && !hasExt) return null;
  const segs = [];
  for (const part of slashNorm.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' || RESERVED.has(part.toLowerCase())) return null;
    segs.push(root.kind === 'win' ? part.toLowerCase() : part);
  }
  return segs.length > 0 ? segs : null;
}

function isPrefix(prefix, path) {
  if (prefix.length > path.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] !== path[i]) return false;
  }
  return true;
}

export function createPathIndex({ root, cards } = {}) {
  const rootInfo = parseRoot(root);
  const entries = [];
  if (rootInfo) {
    const list = Array.isArray(cards) ? cards : [];
    for (const card of list) {
      try {
        if (!card || typeof card !== 'object' || Array.isArray(card)) continue;
        if (card.status !== 'active') continue;
        if (String(card.category || '').toLowerCase() === 'focus') continue;
        const key = card.key;
        if (!isPassiveKey(key)) continue;
        const version = card.version;
        if (typeof version !== 'number' || !Number.isInteger(version) || version <= 0) continue;
        if (!Array.isArray(card.waypoints)) continue;
        for (const wp of card.waypoints) {
          try {
            const segs = parseWaypoint(wp, rootInfo);
            if (segs) entries.push({ segs, key, version });
          } catch {
            // Skip malformed waypoint.
          }
        }
      } catch {
        // Skip malformed card.
      }
    }
  }
  entries.sort((a, b) => {
    if (a.segs.length !== b.segs.length) return b.segs.length - a.segs.length;
    if (a.key !== b.key) return a.key < b.key ? -1 : 1;
    if (a.version !== b.version) return b.version - a.version;
    return 0;
  });

  function match(event) {
    try {
      if (!rootInfo || !normalizeActor(event)) return [];
      const cwd = event.cwd;
      if (typeof cwd !== 'string' || !cwd.trim()) return [];
      const cwdRel = parseCwd(cwd, rootInfo);
      if (!cwdRel) return [];
      const rawPaths = event.paths;
      if (!Array.isArray(rawPaths) || rawPaths.length === 0) return [];

      const relPaths = [];
      const limit = Math.min(rawPaths.length, MAX_PATHS);
      for (let i = 0; i < limit; i++) {
        const rel = resolvePath(rawPaths[i], rootInfo, cwdRel);
        if (rel && rel.length > 0) relPaths.push(rel);
      }
      if (relPaths.length === 0 || entries.length === 0) return [];

      const pathMax = new Array(relPaths.length).fill(0);
      const candidates = new Map();
      for (const entry of entries) {
        const depth = entry.segs.length;
        let candidate = null;
        for (let i = 0; i < relPaths.length; i++) {
          if (!isPrefix(entry.segs, relPaths[i])) continue;
          if (depth > pathMax[i]) pathMax[i] = depth;
          if (!candidate) {
            const tag = `${entry.key}@${entry.version}`;
            candidate = candidates.get(tag) || null;
            if (!candidate) {
              candidate = {
                key: entry.key,
                version: entry.version,
                depth,
                matchedPaths: new Map(),
              };
              candidates.set(tag, candidate);
            }
          }
          if (depth > candidate.depth) candidate.depth = depth;
          const previous = candidate.matchedPaths.get(i) || 0;
          if (depth > previous) candidate.matchedPaths.set(i, depth);
        }
      }

      const result = [];
      for (const candidate of candidates.values()) {
        let fallback = true;
        for (const [pathIndex, depth] of candidate.matchedPaths) {
          if (!(pathMax[pathIndex] > depth)) {
            fallback = false;
            break;
          }
        }
        result.push({
          key: candidate.key,
          version: candidate.version,
          depth: candidate.depth,
          fallback,
        });
      }
      return result;
    } catch {
      return [];
    }
  }

  return { match };
}

export function offerContext(index, policy, event, options) {
  const candidates = index.match(event);
  const decision =
    options === undefined
      ? policy.decide(event, candidates)
      : policy.decide(event, candidates, options);
  const hit = decision && decision.hit ? decision.hit : null;
  if (
    !hit ||
    !isPassiveKey(hit.key) ||
    typeof hit.version !== 'number' ||
    !Number.isInteger(hit.version) ||
    hit.version <= 0
  ) {
    return null;
  }
  return { key: hit.key, version: hit.version };
}

export function createConsumptionScope() {
  const policy = createPolicy();
  let closed = false;

  function offer(index, event, options) {
    if (closed) return null;
    return offerContext(index, policy, event, options);
  }

  function stats() {
    return policy.stats();
  }

  function timing() {
    return policy.timing();
  }

  function noteSnapshotMiss() {
    if (closed) return;
    if (typeof policy.noteSnapshotMiss === 'function') {
      policy.noteSnapshotMiss();
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    policy.clear();
  }

  return { offer, stats, timing, noteSnapshotMiss, close };
}

export function createMatcher({ root, cards } = {}) {
  const index = createPathIndex({ root, cards });
  const scope = createConsumptionScope();

  function consume(event) {
    try {
      return scope.offer(index, event);
    } catch {
      return null;
    }
  }

  return { consume, match: index.match };
}
