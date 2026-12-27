import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { readPassiveSnapshot } from '../core/lav-engine.mjs';

const workspace = workerData?.workspace;

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isAbs(value) {
  return isNonEmptyString(value) && !value.includes('\0') && path.isAbsolute(value);
}

function normalizedPath(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function samePath(a, b) {
  return normalizedPath(a) === normalizedPath(b);
}

function pickCard(card) {
  if (!card || typeof card !== 'object' || Array.isArray(card)) return null;
  const waypoints = Array.isArray(card.waypoints)
    ? card.waypoints.filter((item) => typeof item === 'string')
    : [];
  return {
    key: card.key,
    version: card.version,
    waypoints,
    status: card.status,
    category: card.category,
  };
}

function loadSnapshot() {
  try {
    if (!isAbs(workspace)) return { ok: false, kind: 'unavailable' };
    const snapshot = readPassiveSnapshot({ workspace });
    if (
      !snapshot ||
      snapshot.ok === false ||
      !Array.isArray(snapshot.cards) ||
      !isAbs(snapshot.workspace) ||
      !samePath(snapshot.workspace, workspace)
    ) {
      return { ok: false, kind: 'unavailable' };
    }
    const cards = [];
    for (const card of snapshot.cards) {
      const picked = pickCard(card);
      if (picked) cards.push(picked);
    }
    return { ok: true, cards };
  } catch {
    return { ok: false, kind: 'error' };
  }
}

if (parentPort) {
  parentPort.on('message', (message) => {
    try {
      if (!message || message.type !== 'load') return;
      const result = loadSnapshot();
      parentPort.postMessage({ type: 'snapshot', id: message.id, ...result });
    } catch {
      // Silent by contract.
    }
  });
}
