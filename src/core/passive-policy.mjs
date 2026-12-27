const HOSTS = new Set(['claude', 'codex', 'gemini', 'antigravity', 'dsh']);
const SAFE_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const MAX_ID = 512;
const MAX_SESSIONS = 512;
const MAX_HITS_PER_SESSION = 2;
const EMPTY_SEEN = new Map();
const MAX_COUNT = Number.MAX_SAFE_INTEGER;

function boundedInc(value) {
  return value < MAX_COUNT ? value + 1 : MAX_COUNT;
}

function boundedAdd(left, right) {
  if (!Number.isFinite(right) || right <= 0) return left;
  return left >= MAX_COUNT - right ? MAX_COUNT : left + right;
}

function normalizeEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  const host = event.host;
  if (typeof host !== 'string' || !HOSTS.has(host)) return null;
  const sid = event.sid;
  if (typeof sid !== 'string' || !sid.trim() || sid.length > MAX_ID) return null;
  let agent = event.agent;
  if (agent === undefined) agent = 'main';
  if (typeof agent !== 'string' || !agent.trim() || agent.length > MAX_ID) return null;
  return { host, sid, agent };
}

function normalizeCandidate(candidate) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const key = candidate.key;
  if (typeof key !== 'string' || !SAFE_KEY_RE.test(key)) return null;
  const version = candidate.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version <= 0) return null;
  return { key, version, fallback: candidate.fallback === true };
}

function normalizeEpoch(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function createPolicy(config = {}) {
  let strict = false;
  try {
    strict = !!config && typeof config === 'object' && config.strict === true;
  } catch {
    strict = false;
  }

  const sessions = new Map();
  const pendingPositions = new Map();
  let dedupSize = 0;
  let duplicates = 0;
  let capped = 0;
  let candidateEvents = 0;
  let multiCandidateEvents = 0;
  let snapshotMisses = 0;
  let budgetExhaustedSessions = 0;
  let budgetExhaustedPositionMin = 0;
  let budgetExhaustedPositionMax = 0;
  let budgetExhaustedPositionSum = 0;
  let budgetFirstBlockedSessions = 0;
  let budgetFirstBlockedPositionMin = 0;
  let budgetFirstBlockedPositionMax = 0;
  let budgetFirstBlockedPositionSum = 0;

  function nextPosition(sessionKey, session) {
    if (session) {
      session.position = boundedInc(Number.isFinite(session.position) ? session.position : 0);
      return session.position;
    }
    let position = pendingPositions.get(sessionKey);
    if (position !== undefined) {
      pendingPositions.delete(sessionKey);
    } else {
      if (pendingPositions.size >= MAX_SESSIONS) {
        const oldestKey = pendingPositions.keys().next().value;
        pendingPositions.delete(oldestKey);
      }
      position = 0;
    }
    position = boundedInc(position);
    pendingPositions.set(sessionKey, position);
    return position;
  }

  function recordFirstBudgetBlock(session, position) {
    if (!session || session.firstBudgetBlocked === true) return;
    session.firstBudgetBlocked = true;
    budgetFirstBlockedSessions = boundedInc(budgetFirstBlockedSessions);
    if (budgetFirstBlockedPositionMin === 0 || position < budgetFirstBlockedPositionMin) {
      budgetFirstBlockedPositionMin = position;
    }
    if (position > budgetFirstBlockedPositionMax) {
      budgetFirstBlockedPositionMax = position;
    }
    budgetFirstBlockedPositionSum = boundedAdd(budgetFirstBlockedPositionSum, position);
  }

  function recordDecisionTiming(sessionKey, session, hasCandidate, multiCandidate, budgetSession) {
    const position = nextPosition(sessionKey, session);
    if (hasCandidate) candidateEvents = boundedInc(candidateEvents);
    if (multiCandidate) multiCandidateEvents = boundedInc(multiCandidateEvents);
    if (budgetSession) recordFirstBudgetBlock(budgetSession, position);
    return position;
  }

  function commitSelected(sessionKey, session, tag, epoch, position) {
    let target = session;
    if (target) {
      sessions.delete(sessionKey);
      sessions.set(sessionKey, target);
    } else {
      if (sessions.size >= MAX_SESSIONS) {
        const oldestKey = sessions.keys().next().value;
        const oldest = sessions.get(oldestKey);
        if (oldest) dedupSize -= oldest.seen.size;
        sessions.delete(oldestKey);
      }
      target = { seen: new Map(), position };
      sessions.set(sessionKey, target);
    }
    pendingPositions.delete(sessionKey);
    target.position = position;
    target.seen.set(tag, { selectedEpoch: epoch, lastDuplicateEpoch: null });
    dedupSize += 1;
    if (target.seen.size === MAX_HITS_PER_SESSION) {
      budgetExhaustedSessions = boundedInc(budgetExhaustedSessions);
      if (budgetExhaustedPositionMin === 0 || position < budgetExhaustedPositionMin) {
        budgetExhaustedPositionMin = position;
      }
      if (position > budgetExhaustedPositionMax) {
        budgetExhaustedPositionMax = position;
      }
      budgetExhaustedPositionSum = boundedAdd(budgetExhaustedPositionSum, position);
    }
  }

  function decide(event, candidates, options) {
    try {
      let commit = true;
      let epoch = 0;
      if (options && typeof options === 'object') {
        if (options.commit === false) commit = false;
        if (options.epoch !== undefined) epoch = normalizeEpoch(options.epoch);
      }

      const info = normalizeEvent(event);
      if (!info || !Array.isArray(candidates)) return { hit: null, reason: 'empty' };

      const sessionKey = JSON.stringify([info.host, info.sid, info.agent]);
      const session = sessions.get(sessionKey) || null;
      const seen = session ? session.seen : EMPTY_SEEN;

      let hasValid = false;
      let hasDuplicate = false;
      let duplicateTag = null;
      let hasUnseen = false;
      let chosen = null;
      const localSeen = new Set();
      let validUnique = 0;

      for (let i = 0; i < candidates.length; i += 1) {
        const norm = normalizeCandidate(candidates[i]);
        if (!norm) continue;
        const tag = `${norm.key}@${norm.version}`;
        if (localSeen.has(tag)) continue;
        localSeen.add(tag);
        validUnique += 1;
        hasValid = true;
        if (seen.has(tag)) {
          hasDuplicate = true;
          if (!duplicateTag) {
            const record = seen.get(tag);
            if (record && record.selectedEpoch !== epoch && record.lastDuplicateEpoch !== epoch) {
              duplicateTag = tag;
            }
          }
          continue;
        }
        hasUnseen = true;
        if (strict && norm.fallback === true) continue;
        if (!chosen) chosen = norm;
      }
      const multiCandidate = validUnique >= 2;

      if (!hasValid) {
        if (commit) recordDecisionTiming(sessionKey, session, false, false, null);
        return { hit: null, reason: 'empty' };
      }

      if (!hasUnseen) {
        if (!hasDuplicate) {
          if (commit) recordDecisionTiming(sessionKey, session, true, multiCandidate, null);
          return { hit: null, reason: 'empty' };
        }
        if (commit && session) {
          const record = seen.get(duplicateTag);
          if (record && record.selectedEpoch !== epoch && record.lastDuplicateEpoch !== epoch) {
            record.lastDuplicateEpoch = epoch;
            duplicates += 1;
          }
        }
        if (commit) recordDecisionTiming(sessionKey, session, true, multiCandidate, null);
        return { hit: null, reason: 'duplicate' };
      }

      if (!chosen) {
        if (commit) recordDecisionTiming(sessionKey, session, true, multiCandidate, null);
        return { hit: null, reason: 'fallback' };
      }

      if (session && session.seen.size >= MAX_HITS_PER_SESSION) {
        if (commit) {
          capped += 1;
          recordDecisionTiming(sessionKey, session, true, multiCandidate, session);
        }
        return { hit: null, reason: 'budget' };
      }

      const hit = { key: chosen.key, version: chosen.version };
      if (commit) {
        const position = recordDecisionTiming(
          sessionKey,
          session,
          true,
          multiCandidate,
          null,
        );
        commitSelected(
          sessionKey,
          session,
          `${chosen.key}@${chosen.version}`,
          epoch,
          position,
        );
      }
      return { hit, reason: 'selected' };
    } catch {
      return { hit: null, reason: 'empty' };
    }
  }

  function stats() {
    return {
      dedupSize,
      dedupSessions: sessions.size,
      duplicates,
      capped,
    };
  }

  function timing() {
    return {
      candidateEvents,
      multiCandidateEvents,
      snapshotMisses,
      budgetExhaustedSessions,
      budgetExhaustedPositionMin,
      budgetExhaustedPositionMax,
      budgetExhaustedPositionSum,
      budgetFirstBlockedSessions,
      budgetFirstBlockedPosition: budgetFirstBlockedPositionMin,
      budgetFirstBlockedPositionMin,
      budgetFirstBlockedPositionMax,
      budgetFirstBlockedPositionSum,
    };
  }

  function noteSnapshotMiss() {
    snapshotMisses = boundedInc(snapshotMisses);
  }

  function clear() {
    sessions.clear();
    pendingPositions.clear();
    dedupSize = 0;
    duplicates = 0;
    capped = 0;
    candidateEvents = 0;
    multiCandidateEvents = 0;
    snapshotMisses = 0;
    budgetExhaustedSessions = 0;
    budgetExhaustedPositionMin = 0;
    budgetExhaustedPositionMax = 0;
    budgetExhaustedPositionSum = 0;
    budgetFirstBlockedSessions = 0;
    budgetFirstBlockedPositionMin = 0;
    budgetFirstBlockedPositionMax = 0;
    budgetFirstBlockedPositionSum = 0;
  }

  const api = { decide, stats, clear };
  Object.defineProperties(api, {
    timing: {
      value: timing,
      enumerable: false,
      configurable: true,
    },
    noteSnapshotMiss: {
      value: noteSnapshotMiss,
      enumerable: false,
      configurable: true,
    },
  });
  return api;
}
