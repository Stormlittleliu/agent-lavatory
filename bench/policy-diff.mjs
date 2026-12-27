/**
 * Offline passive-policy diff observer (P1).
 *
 * Two independent policies share the same candidate list. The baseline policy
 * allows every candidate; the strict policy only forbids fallback candidates.
 * Before either policy advances, the strict choice is shadow-previewed on the
 * baseline state with commit:false to classify a divergence as direct or
 * downstream.
 *
 * No raw event identity (paths, cwd, session id, host, agent) is retained or
 * emitted by report().
 */
import { createHash } from 'node:crypto';
import { createPolicy } from '../src/core/passive-policy.mjs';

const REASONS = ['selected', 'empty', 'duplicate', 'budget', 'fallback'];
const REASON_SET = new Set(REASONS);
const MAX_EXAMPLES = 8;

function emptyReasons() {
  const out = {};
  for (const reason of REASONS) out[reason] = 0;
  return out;
}

function cloneHit(decision) {
  const hit = decision && decision.hit;
  if (!hit || typeof hit !== 'object' || Array.isArray(hit)) return null;
  if (typeof hit.key !== 'string' || hit.key.length === 0) return null;
  if (typeof hit.version !== 'number' || !Number.isInteger(hit.version) || hit.version <= 0) return null;
  return { key: hit.key, version: hit.version };
}

function sameHit(a, b) {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.key === b.key && a.version === b.version;
}

function reasonOf(decision) {
  const reason = decision && decision.reason;
  return REASON_SET.has(reason) ? reason : 'empty';
}

function computeIndexSnapshot(cards) {
  const list = Array.isArray(cards) ? cards : [];
  const entries = [];
  for (const card of list) {
    try {
      if (!card || typeof card !== 'object' || Array.isArray(card)) continue;
      if (card.status !== 'active') continue;
      if (String(card.category || '').toLowerCase() === 'focus') continue;
      if (typeof card.key !== 'string' || card.key.length === 0) continue;
      if (
        typeof card.version !== 'number' ||
        !Number.isInteger(card.version) ||
        card.version <= 0
      ) {
        continue;
      }
      if (!Array.isArray(card.waypoints)) continue;
      const waypoints = [];
      for (const waypoint of card.waypoints) {
        if (typeof waypoint === 'string') waypoints.push(waypoint);
      }
      entries.push([card.key, card.version, [...new Set(waypoints)].sort()]);
    } catch {
      // Skip malformed card entries without retaining any raw value.
    }
  }
  entries.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] - b[1];
    const left = JSON.stringify(a[2]);
    const right = JSON.stringify(b[2]);
    if (left === right) return 0;
    return left < right ? -1 : 1;
  });
  const serialized = JSON.stringify(entries);
  return {
    indexId: createHash('sha256').update(serialized, 'utf8').digest('hex'),
    cardCount: entries.length,
  };
}

export function createObserver(options) {
  let indexSnapshot = null;
  try {
    if (options && typeof options === 'object' && options.evidence === true) {
      indexSnapshot = computeIndexSnapshot(options.cards);
    } else if (
      options &&
      typeof options === 'object' &&
      options.evidence &&
      typeof options.evidence === 'object' &&
      !Array.isArray(options.evidence)
    ) {
      indexSnapshot = computeIndexSnapshot(options.evidence.cards ?? options.cards);
    }
  } catch {
    indexSnapshot = null;
  }

  const baselinePolicy = createPolicy({ strict: false });
  const strictPolicy = createPolicy({ strict: true });

  let events = 0;
  let candidateEvents = 0;
  let differences = 0;
  let direct = 0;
  let downstream = 0;
  const baseline = { hits: 0, reasons: emptyReasons() };
  const strict = { hits: 0, reasons: emptyReasons() };
  const examples = [];

  function record(bucket, hit, reason) {
    if (hit) bucket.hits += 1;
    bucket.reasons[reason] += 1;
  }

  function observe(event, candidates) {
    const list = Array.isArray(candidates) ? candidates : [];
    events += 1;
    if (list.length > 0) candidateEvents += 1;

    const nonFallback = list.filter((candidate) => !candidate || !candidate.fallback);
    let shadowDecision;
    let baselineDecision;
    let strictDecision;
    try {
      shadowDecision = baselinePolicy.decide(event, nonFallback, { commit: false });
    } catch {
      shadowDecision = { hit: null, reason: 'empty' };
    }
    try {
      baselineDecision = baselinePolicy.decide(event, list, { commit: true });
    } catch {
      baselineDecision = { hit: null, reason: 'empty' };
    }
    try {
      strictDecision = strictPolicy.decide(event, list, { commit: true });
    } catch {
      strictDecision = { hit: null, reason: 'empty' };
    }

    const baselineHit = cloneHit(baselineDecision);
    const strictHit = cloneHit(strictDecision);
    const baselineReason = reasonOf(baselineDecision);
    const strictReason = reasonOf(strictDecision);
    record(baseline, baselineHit, baselineReason);
    record(strict, strictHit, strictReason);

    if (sameHit(baselineHit, strictHit)) return;

    differences += 1;
    const shadowHit = cloneHit(shadowDecision);
    const classification = sameHit(baselineHit, shadowHit) ? 'downstream' : 'direct';
    if (classification === 'direct') direct += 1;
    else downstream += 1;

    if (examples.length < MAX_EXAMPLES) {
      examples.push({
        seq: events,
        baseline: baselineHit,
        strict: strictHit,
        baselineReason,
        strictReason,
        classification,
      });
    }
  }

  function report() {
    const result = {
      events,
      candidateEvents,
      differences,
      direct,
      downstream,
      rate: events === 0 ? null : differences / events,
      candidateRate: candidateEvents === 0 ? null : differences / candidateEvents,
      baseline: {
        hits: baseline.hits,
        reasons: { ...baseline.reasons },
      },
      strict: {
        hits: strict.hits,
        reasons: { ...strict.reasons },
      },
      examples: examples.map((example) => ({
        seq: example.seq,
        baseline: example.baseline ? { ...example.baseline } : null,
        strict: example.strict ? { ...example.strict } : null,
        baselineReason: example.baselineReason,
        strictReason: example.strictReason,
        classification: example.classification,
      })),
    };
    if (indexSnapshot) {
      result.evidence = {
        indexId: indexSnapshot.indexId,
        cardCount: indexSnapshot.cardCount,
        baselineTiming: baselinePolicy.timing(),
        strictTiming: strictPolicy.timing(),
      };
    }
    return result;
  }

  return { observe, report };
}
