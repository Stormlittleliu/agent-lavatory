import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createConsumptionScope, createPathIndex } from '../core/passive.mjs';
import { normalize } from './passive-protocol.mjs';
import { createHitNotice } from '../features/hit-notice.mjs';
import { hostFeatures } from '../../plugin/feature-settings.mjs';

export const name = 'mcp-agent-lavatory';
export const inject = [];

const DEFAULT_TTL_MS = 15_000;
const WORKER_TIMEOUT_MS = 10_000;
const PREFETCH_LEAD_MAX_MS = 1_000;
const PREFETCH_SESSION_LIMIT_MS = 120_000;
const PREFETCH_BACKOFF_MAX_MS = 30_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const WORKER_URL = new URL('./passive-snapshot-worker.mjs', import.meta.url);
const TIMING_FIELDS = [
  'candidateEvents',
  'multiCandidateEvents',
  'snapshotMisses',
  'budgetExhaustedSessions',
  'budgetExhaustedPositionMin',
  'budgetExhaustedPositionMax',
  'budgetExhaustedPositionSum',
  'budgetFirstBlockedSessions',
  'budgetFirstBlockedPosition',
  'budgetFirstBlockedPositionMin',
  'budgetFirstBlockedPositionMax',
  'budgetFirstBlockedPositionSum',
];

function readScopeTiming(scope) {
  let source = null;
  try {
    source = scope && typeof scope.timing === 'function' ? scope.timing() : null;
  } catch {
    source = null;
  }
  const out = {};
  for (const key of TIMING_FIELDS) {
    const value = source && typeof source === 'object' ? source[key] : 0;
    out[key] = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  }
  return out;
}

function readScopeStats(scope) {
  let source = null;
  try {
    source = scope && typeof scope.stats === 'function' ? scope.stats() : null;
  } catch {
    source = null;
  }
  const obj = source && typeof source === 'object' ? source : null;
  return {
    dedupSize: obj && Number.isFinite(obj.dedupSize) ? obj.dedupSize : 0,
    dedupSessions: obj && Number.isFinite(obj.dedupSessions) ? obj.dedupSessions : 0,
    duplicates: obj && Number.isFinite(obj.duplicates) ? obj.duplicates : 0,
    capped: obj && Number.isFinite(obj.capped) ? obj.capped : 0,
  };
}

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

function sessionCwd(ctx, session, headerCwd) {
  try {
    const service = typeof ctx?.get === 'function' ? ctx.get('workingDirectory') : undefined;
    if (service && typeof service.get === 'function') {
      const cwd = service.get(session);
      return isAbs(cwd) ? cwd : null;
    }
  } catch {
    return null;
  }
  return headerCwd;
}

function readSession(exec, ctx, workspace) {
  const agent = exec?.agent;
  const session = agent?.session;
  if (!agent || !session || !isNonEmptyString(exec.name)) return null;
  const agentId = isNonEmptyString(agent.id) ? agent.id : null;
  const sessionId = isNonEmptyString(session.id) ? session.id : null;
  if (agentId && sessionId && agentId !== sessionId) return null;
  const sid = sessionId ?? agentId;
  if (!sid) return null;
  const headerCwd = session.header?.cwd;
  if (!isAbs(headerCwd) || !samePath(headerCwd, workspace)) return null;
  const cwd = sessionCwd(ctx, session, headerCwd);
  if (!cwd || !samePath(cwd, workspace)) return null;
  return { sid, cwd };
}

export const apply = (ctx, config = {}) => {
  const options = config && typeof config === 'object' ? config : {};
  const state = {
    events: 0,
    skipped: 0,
    normalized: 0,
    consumeCalls: 0,
    hits: 0,
    duplicates: 0,
    capped: 0,
    reloads: 0,
    readMapCalls: 0,
    readMapFailures: 0,
    errors: 0,
    cards: 0,
    workersStarted: 0,
    workersStopped: 0,
    registered: false,
    lastHit: null,
    prefetchStarts: 0,
    prefetchReady: 0,
    prefetchUsed: 0,
    prefetchConsumed: 0,
    prefetchSteps: 0,
  };
  let scope = null;
  let retainedTiming = null;
  let cache = null;
  let worker = null;
  let off = null;
  let listenerRegistered = false;
  let timer = null;
  let inFlight = false;
  let requestSeq = 0;
  let activeRequestId = 0;
  let publishedEpoch = 0;
  let disposed = false;
  let waiters = [];
  let activeSessions = null;
  let prefetchTimer = null;
  let prefetchEnabled = false;
  let prefetchRegistered = false;
  let prefetchFailures = 0;
  let prefetchBackoffUntil = 0;
  let inFlightPrefetch = false;
  let inFlightBaseExpiry = 0;
  let offPrefetch = null;

  function settleWaiters() {
    if (waiters.length === 0) return;
    const pending = waiters;
    waiters = [];
    for (const resolve of pending) resolve();
  }

  function clearTimer() {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
  }

  function clearPrefetchTimer() {
    if (!prefetchTimer) return;
    clearTimeout(prefetchTimer);
    prefetchTimer = null;
  }

  function countSnapshotMiss() {
    try {
      scope.noteSnapshotMiss();
    } catch {
      // Silent by contract.
    }
  }

  function terminateWorker(target) {
    if (!target) return;
    state.workersStopped += 1;
    target.removeAllListeners();
    target.on('error', () => {});
    try {
      const pending = target.terminate();
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
      // Silent by contract.
    }
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    state.registered = false;
    cache = null;
    if (scope) {
      const finalStats = readScopeStats(scope);
      state.duplicates = finalStats.duplicates;
      state.capped = finalStats.capped;
      retainedTiming = readScopeTiming(scope);
      try {
        scope.close();
      } catch {
        state.errors += 1;
      }
    }
    inFlight = false;
    activeRequestId = 0;
    inFlightPrefetch = false;
    inFlightBaseExpiry = 0;
    prefetchEnabled = false;
    if (activeSessions) activeSessions.clear();
    prefetchBackoffUntil = 0;
    prefetchFailures = 0;
    clearTimer();
    clearPrefetchTimer();
    const currentWorker = worker;
    worker = null;
    terminateWorker(currentWorker);
    settleWaiters();
    try {
      if (typeof off === 'function') off();
      else if (listenerRegistered && typeof ctx?.off === 'function') {
        ctx.off('tools/post-execute', listener);
      }
    } catch {
      state.errors += 1;
    }
    try {
      if (typeof offPrefetch === 'function') offPrefetch();
      else if (prefetchRegistered && typeof ctx?.off === 'function') {
        ctx.off('session/event', onSessionEvent);
      }
    } catch {
      state.errors += 1;
    }
  };
  dispose.stats = () => {
    const scopeStats = scope && !disposed ? readScopeStats(scope) : null;
    const timing = disposed && retainedTiming ? retainedTiming : readScopeTiming(scope);
    return {
      ...state,
      ...timing,
      duplicates: scopeStats ? scopeStats.duplicates : state.duplicates,
      capped: scopeStats ? scopeStats.capped : state.capped,
      dedupSize: scopeStats ? scopeStats.dedupSize : 0,
      dedupSessions: scopeStats ? scopeStats.dedupSessions : 0,
      activeWorkers: state.workersStarted - state.workersStopped,
      lastHit: state.lastHit ? { ...state.lastHit } : null,
    };
  };
  dispose.ready = () => {
    if (disposed || !inFlight) return Promise.resolve();
    if (worker && typeof worker.ref === 'function') worker.ref();
    return new Promise((resolve) => {
      waiters.push(resolve);
    });
  };

  if (!isAbs(options.workspace) || !ctx || typeof ctx.on !== 'function') return dispose;
  const overrides = {};
  if (Object.hasOwn(options, 'shadow')) overrides['dsh-shadow'] = options.shadow === true;
  if (Object.hasOwn(options, 'prefetch')) overrides['dsh-prefetch'] = options.prefetch === true;
  if (Object.hasOwn(options, 'hitNotice')) overrides['dsh-hit-notice'] = options.hitNotice === true;
  if (overrides['dsh-shadow'] === false) return dispose;
  const features = hostFeatures(options.workspace, overrides);
  if (features['dsh-shadow']?.enabled !== true) return dispose;

  scope = createConsumptionScope();
  activeSessions = new Map();
  const workspace = options.workspace;
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : DEFAULT_TTL_MS;
  const emitHitNotice = createHitNotice({
    enabled: features['dsh-hit-notice']?.enabled === true,
    emit(message) {
      const stderr = process.stderr;
      if (!stderr || stderr.isTTY !== true || typeof stderr.write !== 'function') return false;
      stderr.write(message);
    },
  });

  function setEmptySnapshot(prefetchRetry = false) {
    cache = { at: Date.now(), index: null, available: false };
    if (prefetchRetry) cache.prefetchRetry = true;
    state.cards = 0;
  }

  function prefetchLead() {
    return Math.min(PREFETCH_LEAD_MAX_MS, ttlMs / 4);
  }

  function pruneActiveSessions(now) {
    for (const [sid, item] of activeSessions) {
      if (!item || now >= item.expiresAt) activeSessions.delete(sid);
    }
  }

  function notePrefetchFailure() {
    prefetchFailures += 1;
    const base = Math.min(PREFETCH_LEAD_MAX_MS, Math.max(50, prefetchLead()));
    const backoff = Math.min(
      PREFETCH_BACKOFF_MAX_MS,
      base * 2 ** Math.min(prefetchFailures - 1, 5),
    );
    prefetchBackoffUntil = Date.now() + backoff;
  }

  function keepOldOrEmptyCache() {
    const now = Date.now();
    if (
      cache &&
      cache.available === true &&
      cache.index &&
      typeof cache.at === 'number' &&
      Number.isFinite(cache.at) &&
      now >= cache.at &&
      now - cache.at < ttlMs
    ) {
      return;
    }
    const retryablePrefetch =
      Boolean(cache && cache.prefetchRetry === true) ||
      Boolean(
        cache &&
          cache.available === true &&
          cache.index &&
          typeof cache.at === 'number' &&
          Number.isFinite(cache.at),
      );
    setEmptySnapshot(retryablePrefetch);
  }

  function hasRetryablePrefetchFailure() {
    return Boolean(cache && cache.available !== true && cache.prefetchRetry === true);
  }

  function schedulePrefetch() {
    clearPrefetchTimer();
    if (disposed || !prefetchEnabled) return;
    const now = Date.now();
    pruneActiveSessions(now);
    if (activeSessions.size === 0 || inFlight) return;
    let earliestExpiry = Infinity;
    for (const item of activeSessions.values()) {
      if (item.expiresAt < earliestExpiry) earliestExpiry = item.expiresAt;
    }
    let due;
    if (prefetchBackoffUntil > now) {
      due = prefetchBackoffUntil;
    } else if (hasRetryablePrefetchFailure()) {
      due = now;
    } else if (cache && typeof cache.at === 'number' && Number.isFinite(cache.at)) {
      due = now < cache.at ? now : cache.at + ttlMs - prefetchLead();
      if (!Number.isFinite(due) || due < now) due = now;
    } else {
      due = now;
    }
    if (earliestExpiry < due) due = earliestExpiry;
    let delay = due - now;
    if (!Number.isFinite(delay)) delay = PREFETCH_SESSION_LIMIT_MS;
    delay = Math.min(MAX_TIMER_DELAY_MS, Math.max(0, delay));
    prefetchTimer = setTimeout(onPrefetchTimer, delay);
    if (typeof prefetchTimer.unref === 'function') prefetchTimer.unref();
  }

  function onPrefetchTimer() {
    prefetchTimer = null;
    if (disposed || !prefetchEnabled) return;
    const now = Date.now();
    pruneActiveSessions(now);
    if (activeSessions.size === 0 || inFlight) return;
    if (prefetchBackoffUntil > now) {
      schedulePrefetch();
      return;
    }
    if (
      !hasRetryablePrefetchFailure() &&
      cache &&
      typeof cache.at === 'number' &&
      Number.isFinite(cache.at)
    ) {
      const due = now < cache.at ? now : cache.at + ttlMs - prefetchLead();
      if (Number.isFinite(due) && now < due) {
        schedulePrefetch();
        return;
      }
    }
    const started = requestRefresh('prefetch');
    if (!started && !disposed && !inFlight) schedulePrefetch();
  }

  function parseEventNumber(value) {
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
    if (typeof value === 'string' && /^\d{1,9}$/.test(value)) return Number(value);
    return null;
  }

  function readEventMeta(event, wantStep, wantTurn) {
    try {
      const rawData = event.data;
      const data =
        rawData && typeof rawData === 'object' && !Array.isArray(rawData) ? rawData : null;
      const readOne = (key) => {
        try {
          if (data) {
            const value = data[key];
            if (value !== undefined && value !== null) return parseEventNumber(value);
          }
        } catch {
          return null;
        }
        try {
          const value = event[key];
          if (value === undefined || value === null) return undefined;
          return parseEventNumber(value);
        } catch {
          return null;
        }
      };
      const meta = {};
      if (wantStep) {
        meta.step = readOne('step');
        if (meta.step === null) return null;
      }
      if (wantTurn) {
        meta.turn = readOne('turn');
        if (meta.turn === null) return null;
      }
      return meta;
    } catch {
      return null;
    }
  }

  function readSessionId(session) {
    try {
      if (!session || typeof session !== 'object') return null;
      return isNonEmptyString(session.id) ? session.id : null;
    } catch {
      return null;
    }
  }

  function readEventSession(session) {
    try {
      const sid = readSessionId(session);
      if (!sid) return null;
      const headerCwd = session.header?.cwd;
      if (!isAbs(headerCwd) || !samePath(headerCwd, workspace)) return null;
      const cwd = sessionCwd(ctx, session, headerCwd);
      if (!cwd || !samePath(cwd, workspace)) return null;
      return { sid };
    } catch {
      return null;
    }
  }

  function sameOrUnknown(activeValue, eventValue) {
    if (activeValue === null || activeValue === undefined) return true;
    if (eventValue === undefined) return true;
    return activeValue === eventValue;
  }

  function compareStart(active, meta) {
    if (active.turn !== null && meta.turn !== undefined && active.turn !== meta.turn) {
      return meta.turn > active.turn ? 1 : -1;
    }
    if (active.step !== null && meta.step !== undefined && active.step !== meta.step) {
      return meta.step > active.step ? 1 : -1;
    }
    if (active.step === null && meta.step !== undefined) return 1;
    if (
      active.step === null &&
      meta.step === undefined &&
      active.turn === null &&
      meta.turn !== undefined
    ) {
      return 1;
    }
    return 0;
  }

  function onSessionEvent(session, event) {
    if (disposed || !prefetchEnabled) return;
    try {
      if (!event || typeof event !== 'object' || Array.isArray(event)) return;
      const type = event.type;
      if (typeof type !== 'string' || !type) return;
      const isStart = type === 'step/start';
      const isStepEnd = type === 'step/end';
      const isTurnEnd = type === 'turn/end';
      const isAssistant = type === 'assistant/message';
      if (!isStart && !isStepEnd && !isTurnEnd && !isAssistant) return;
      if (isStart) {
        const info = readEventSession(session);
        if (!info) return;
        const meta = readEventMeta(event, true, true);
        if (!meta) return;
        const now = Date.now();
        pruneActiveSessions(now);
        const active = activeSessions.get(info.sid);
        if (active && compareStart(active, meta) <= 0) return;
        activeSessions.set(info.sid, {
          step: meta.step === undefined ? null : meta.step,
          turn: meta.turn === undefined ? null : meta.turn,
          expiresAt: now + PREFETCH_SESSION_LIMIT_MS,
        });
        state.prefetchSteps += 1;
        schedulePrefetch();
        return;
      }
      const sid = readSessionId(session);
      if (!sid) return;
      const meta = isTurnEnd ? readEventMeta(event, false, true) : readEventMeta(event, true, true);
      if (!meta) return;
      const now = Date.now();
      pruneActiveSessions(now);
      const active = activeSessions.get(sid);
      if (!active) return;
      if (isTurnEnd) {
        if (!sameOrUnknown(active.turn, meta.turn)) return;
      } else if (
        !sameOrUnknown(active.step, meta.step) ||
        !sameOrUnknown(active.turn, meta.turn)
      ) {
        return;
      }
      activeSessions.delete(sid);
      schedulePrefetch();
    } catch {
      // Silent; prefetch must never affect the original hook path.
    }
  }

  function settleLoad(message) {
    const wasPrefetch = inFlightPrefetch;
    const baseExpiry = inFlightBaseExpiry;
    const currentWorker = worker;
    worker = null;
    terminateWorker(currentWorker);
    clearTimer();
    inFlight = false;
    activeRequestId = 0;
    inFlightPrefetch = false;
    inFlightBaseExpiry = 0;
    if (message && message.ok === true && Array.isArray(message.cards)) {
      const cards = message.cards;
      let index = null;
      try {
        index = createPathIndex({ root: workspace, cards });
      } catch {
        state.errors += 1;
      }
      if (index) {
        publishedEpoch += 1;
        cache = { at: Date.now(), index, available: true, epoch: publishedEpoch };
        prefetchFailures = 0;
        prefetchBackoffUntil = 0;
        if (wasPrefetch) {
          cache.prefetch = { originalExpiry: baseExpiry, used: false, consumed: false };
          state.prefetchReady += 1;
        }
        state.cards = cards.length;
        settleWaiters();
        schedulePrefetch();
        return;
      }
      state.readMapFailures += 1;
    } else {
      state.readMapFailures += 1;
      if (message && message.kind === 'error') state.errors += 1;
    }
    if (wasPrefetch) {
      keepOldOrEmptyCache();
      notePrefetchFailure();
    } else {
      setEmptySnapshot();
    }
    settleWaiters();
    schedulePrefetch();
  }

  function failInFlight() {
    const wasPrefetch = inFlightPrefetch;
    const currentWorker = worker;
    worker = null;
    terminateWorker(currentWorker);
    clearTimer();
    inFlight = false;
    activeRequestId = 0;
    inFlightPrefetch = false;
    inFlightBaseExpiry = 0;
    state.readMapFailures += 1;
    state.errors += 1;
    if (wasPrefetch) {
      keepOldOrEmptyCache();
      notePrefetchFailure();
    } else {
      setEmptySnapshot();
    }
    settleWaiters();
    schedulePrefetch();
  }

  function spawnWorker() {
    if (disposed) return null;
    try {
      const next = new Worker(WORKER_URL, {
        execArgv: [],
        workerData: { workspace },
      });
      state.workersStarted += 1;
      next.on('message', (message) => {
        if (disposed || worker !== next) return;
        if (!message || message.type !== 'snapshot' || message.id !== activeRequestId) return;
        settleLoad(message);
      });
      const onFailure = () => {
        if (disposed || worker !== next) return;
        if (inFlight) {
          failInFlight();
        } else {
          worker = null;
          terminateWorker(next);
        }
      };
      next.on('error', onFailure);
      next.on('exit', onFailure);
      if (typeof next.unref === 'function') next.unref();
      worker = next;
      return next;
    } catch {
      state.errors += 1;
      return null;
    }
  }

  function requestRefresh(source) {
    if (disposed || inFlight) return false;
    const isPrefetch = source === 'prefetch';
    const baseExpiry =
      cache && typeof cache.at === 'number' && Number.isFinite(cache.at)
        ? cache.at + ttlMs
        : Date.now();
    if (!worker && !spawnWorker()) {
      state.readMapCalls += 1;
      state.reloads += 1;
      if (isPrefetch) state.prefetchStarts += 1;
      state.readMapFailures += 1;
      if (isPrefetch) {
        keepOldOrEmptyCache();
        notePrefetchFailure();
      } else {
        setEmptySnapshot();
      }
      settleWaiters();
      schedulePrefetch();
      return false;
    }
    inFlight = true;
    inFlightPrefetch = isPrefetch;
    inFlightBaseExpiry = isPrefetch ? baseExpiry : 0;
    const id = ++requestSeq;
    activeRequestId = id;
    state.readMapCalls += 1;
    state.reloads += 1;
    if (isPrefetch) state.prefetchStarts += 1;
    timer = setTimeout(() => {
      timer = null;
      if (disposed || activeRequestId !== id) return;
      failInFlight();
    }, WORKER_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      worker.postMessage({ type: 'load', id });
    } catch {
      failInFlight();
      return false;
    }
    return true;
  }

  function observe(exec, result) {
    state.events += 1;
    if (result?.isError === true || exec?.signal?.aborted === true || exec?.parent != null) {
      state.skipped += 1;
      return;
    }
    const info = readSession(exec, ctx, workspace);
    if (!info) {
      state.skipped += 1;
      return;
    }
    let event;
    try {
      event = normalize('dsh', {
        sid: info.sid,
        agent: 'main',
        cwd: info.cwd,
        tool_name: exec.name,
        tool_input: exec.arguments,
      });
    } catch {
      state.errors += 1;
      state.skipped += 1;
      return;
    }
    if (!event) {
      state.skipped += 1;
      return;
    }
    state.normalized += 1;
    const now = Date.now();
    if (!cache || now < cache.at || now - cache.at >= ttlMs) {
      requestRefresh();
      state.skipped += 1;
      countSnapshotMiss();
      return;
    }
    if (
      cache.available !== true ||
      !cache.index ||
      typeof cache.index.match !== 'function'
    ) {
      state.skipped += 1;
      countSnapshotMiss();
      return;
    }
    const snapshot = cache;
    state.consumeCalls += 1;
    let hit;
    try {
      hit = scope.offer(snapshot.index, event, { epoch: snapshot.epoch });
    } catch {
      state.errors += 1;
      return;
    }
    if (snapshot.prefetch) {
      if (snapshot.prefetch.consumed !== true) {
        snapshot.prefetch.consumed = true;
        state.prefetchConsumed += 1;
      }
      if (snapshot.prefetch.used !== true && now >= snapshot.prefetch.originalExpiry) {
        snapshot.prefetch.used = true;
        state.prefetchUsed += 1;
      }
    }
    if (!hit) return;
    state.hits += 1;
    state.lastHit = { key: hit.key, version: hit.version };
    emitHitNotice();
  }

  async function listener(exec, result, next) {
    if (!disposed) {
      try {
        observe(exec, result);
      } catch {
        state.errors += 1;
      }
    }
    return next();
  }

  try {
    off = ctx.on('tools/post-execute', listener);
  } catch {
    state.errors += 1;
    dispose();
    return dispose;
  }
  listenerRegistered = true;
  state.registered = true;
  if (features['dsh-prefetch']?.enabled === true) {
    try {
      const offSession = ctx.on('session/event', onSessionEvent);
      if (typeof offSession === 'function') offPrefetch = offSession;
      prefetchRegistered = true;
      prefetchEnabled = true;
    } catch {
      prefetchEnabled = false;
    }
  }
  requestRefresh();
  return dispose;
};

export default { name, inject, apply };
