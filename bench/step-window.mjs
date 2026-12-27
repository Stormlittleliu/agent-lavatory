/**
 * Offline step-window summarizer.
 *
 * Each call treats its input as one independent development segment, creates
 * one fresh policy with one fixed virtual dsh identity, and decides each event
 * exactly once in completion order. It never reads disk, sessions, or models.
 */
import { createPolicy } from '../src/core/passive-policy.mjs';

const SAFE_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const GENERIC_ERROR_MESSAGE = 'INVALID_STEP_WINDOW_INPUT';
const VIRTUAL_IDENTITY = Object.freeze({
  host: 'dsh',
  sid: 'step-window-segment',
  agent: 'main',
});

class InvalidStepWindowInput extends Error {
  constructor() {
    super(GENERIC_ERROR_MESSAGE);
  }
}

function reject() {
  throw new InvalidStepWindowInput();
}

function prepareRows(rows) {
  if (!Array.isArray(rows)) reject();

  const prepared = [];
  let previousStep = null;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) reject();

    const step = row.step;
    if (typeof step !== 'number' || !Number.isSafeInteger(step) || step < 0) reject();
    if (previousStep !== null && step < previousStep) reject();

    const kind = row.kind;
    if (kind !== 'read' && kind !== 'write' && kind !== 'other') reject();

    const candidates = row.candidates;
    if (!Array.isArray(candidates)) reject();

    const tags = new Array(candidates.length);
    for (let j = 0; j < candidates.length; j += 1) {
      const candidate = candidates[j];
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) reject();

      const key = candidate.key;
      if (typeof key !== 'string' || !SAFE_KEY_RE.test(key)) reject();

      const version = candidate.version;
      if (typeof version !== 'number' || !Number.isInteger(version) || version <= 0) reject();

      tags[j] = `${key}@${version}`;
    }

    prepared.push({
      step,
      kind,
      candidates,
      tags,
      tagSet: new Set(tags),
    });
    previousStep = step;
  }

  return prepared;
}

function summarize(rows) {
  const items = prepareRows(rows);
  const policy = createPolicy();
  const identity = {
    host: VIRTUAL_IDENTITY.host,
    sid: VIRTUAL_IDENTITY.sid,
    agent: VIRTUAL_IDENTITY.agent,
  };

  let steps = 0;
  let currentStep = null;
  let hits = 0;
  let readHits = 0;
  let writeHits = 0;
  let otherHits = 0;
  let priorStep = 0;
  let sameStepOnly = 0;
  let firstHere = 0;

  const priorStepsSeen = new Set();
  const sameStepSeen = new Set();
  const hitRecords = [];
  const stepHitCounts = new Map();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];

    if (currentStep === null) {
      currentStep = item.step;
      steps = 1;
    } else if (item.step > currentStep) {
      for (const tag of sameStepSeen) priorStepsSeen.add(tag);
      sameStepSeen.clear();
      currentStep = item.step;
      steps += 1;
    }

    const decision = policy.decide(identity, item.candidates);
    const hit = decision && decision.hit ? decision.hit : null;

    if (hit) {
      const tag = `${hit.key}@${hit.version}`;
      hits += 1;
      if (item.kind === 'read') readHits += 1;
      else if (item.kind === 'write') writeHits += 1;
      else otherHits += 1;

      if (priorStepsSeen.has(tag)) priorStep += 1;
      else if (sameStepSeen.has(tag)) sameStepOnly += 1;
      else firstHere += 1;

      hitRecords.push({ index: i, step: item.step, tag });
      stepHitCounts.set(item.step, (stepHitCounts.get(item.step) || 0) + 1);
    }

    for (const tag of item.tags) sameStepSeen.add(tag);
  }

  let laterStep = 0;
  let laterWrite = 0;

  for (const hit of hitRecords) {
    let hasLater = false;
    let hasLaterWrite = false;

    for (let j = hit.index + 1; j < items.length; j += 1) {
      const later = items[j];
      if (later.step <= hit.step) continue;
      if (!later.tagSet.has(hit.tag)) continue;

      hasLater = true;
      if (later.kind === 'write') {
        hasLaterWrite = true;
        break;
      }
    }

    if (hasLater) laterStep += 1;
    if (hasLaterWrite) laterWrite += 1;
  }

  let sameStepMultiHitSteps = 0;
  for (const count of stepHitCounts.values()) {
    if (count >= 2) sameStepMultiHitSteps += 1;
  }

  return {
    events: items.length,
    steps,
    hits,
    readHits,
    writeHits,
    otherHits,
    priorStep,
    sameStepOnly,
    firstHere,
    laterStep,
    laterWrite,
    sameStepMultiHitSteps,
  };
}

export function summarizeStepWindows(rows) {
  try {
    return summarize(rows);
  } catch {
    throw new InvalidStepWindowInput();
  }
}
