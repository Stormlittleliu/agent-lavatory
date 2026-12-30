import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHitNotice } from '../../src/features/hit-notice.mjs';
import { apply } from '../../src/hosts/dsh-plugin.mjs';

const EXPECTED_MESSAGE = '[Lavatory] Project memory matched (shadow only; not injected).\n';

function makeTempDir(prefix = 'lav-hit-notice-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeOffCtx({ returnOffFn = true } = {}) {
  const listeners = new Map();
  const offCalls = [];
  const onCalls = [];
  const ctx = {
    get() {
      return undefined;
    },
    on(event, listener) {
      onCalls.push({ event, listener });
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      if (!returnOffFn) return undefined;
      return () => {
        offCalls.push({ via: 'fn', event, listener });
        const current = listeners.get(event) ?? [];
        const index = current.indexOf(listener);
        if (index >= 0) current.splice(index, 1);
      };
    },
    off(event, listener) {
      offCalls.push({ via: 'ctx.off', event, listener });
      const current = listeners.get(event) ?? [];
      const index = current.indexOf(listener);
      if (index >= 0) current.splice(index, 1);
    },
  };
  return { ctx, onCalls, offCalls, listeners };
}

test('hit-notice: disabled, non-strict enabled, invalid emit, and null options are no-ops', () => {
  const calls = [];
  const emit = (...args) => calls.push(args);

  for (const enabled of [false, 1, 'true', {}, [], undefined, null]) {
    const notify = createHitNotice({ enabled, emit });
    assert.doesNotThrow(() => notify({ key: 'card-secret' }));
    assert.doesNotThrow(() => notify());
  }
  assert.equal(calls.length, 0);

  for (const badEmit of [undefined, null, 'write', 42, {}]) {
    const notify = createHitNotice({ enabled: true, emit: badEmit });
    assert.doesNotThrow(() => notify({ key: 'card-secret' }));
  }

  assert.doesNotThrow(() => createHitNotice()());
  assert.doesNotThrow(() => createHitNotice(null)());
});

test('hit-notice: emits fixed message with newline once and never forwards card arguments', () => {
  const calls = [];
  const notify = createHitNotice({
    enabled: true,
    emit(...args) {
      calls.push(args);
    },
  });

  notify({ key: 'secret-key', content: 'secret-body' }, 'extra');
  notify({ key: 'second-card' });

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [EXPECTED_MESSAGE]);
});

test('hit-notice: sync return false allows retry until channel recovers', () => {
  let count = 0;
  const responses = [false, false, undefined, true];
  const notify = createHitNotice({
    enabled: true,
    emit(msg) {
      assert.equal(msg, EXPECTED_MESSAGE);
      return responses[count++];
    },
  });

  notify();
  assert.equal(count, 1);
  notify();
  assert.equal(count, 2);
  notify();
  assert.equal(count, 3);
  notify();
  assert.equal(count, 3);
});

test('hit-notice: non-false returns consume the notice once', () => {
  for (const value of [undefined, true, 0, '', null]) {
    let calls = 0;
    const notify = createHitNotice({
      enabled: true,
      emit() {
        calls += 1;
        return value;
      },
    });
    notify();
    notify();
    assert.equal(calls, 1, `expected single call for return value ${String(value)}`);
  }
});

test('hit-notice: synchronous exception is swallowed and consumes the notice once', () => {
  let calls = 0;
  const notify = createHitNotice({
    enabled: true,
    emit() {
      calls += 1;
      throw new Error('stderr broken');
    },
  });

  assert.doesNotThrow(() => notify());
  assert.doesNotThrow(() => notify());
  assert.equal(calls, 1);
});

test('hit-notice: re-entrant call is ignored and respects outer return semantics', () => {
  let calls = 0;
  let notify;
  notify = createHitNotice({
    enabled: true,
    emit() {
      calls += 1;
      notify();
      return calls === 1 ? false : undefined;
    },
  });

  // First call returns false; inner re-entrant call must not run.
  notify();
  assert.equal(calls, 1);

  // Second call retries after outer returned false; inner re-entrant call still ignored.
  notify();
  assert.equal(calls, 2);

  // Third call must not run because second call returned undefined.
  notify();
  assert.equal(calls, 2);
});

test('hit-notice: re-entrant call before throw does not re-enter and consumes once', () => {
  let calls = 0;
  let notify;
  notify = createHitNotice({
    enabled: true,
    emit() {
      calls += 1;
      notify();
      throw new Error('boom');
    },
  });

  assert.doesNotThrow(() => notify());
  assert.doesNotThrow(() => notify());
  assert.equal(calls, 1);
});

test('hit-notice: separate instances have isolated state', () => {
  let callsA = 0;
  let callsB = 0;
  const notifyB = createHitNotice({
    enabled: true,
    emit() {
      callsB += 1;
    },
  });
  const notifyA = createHitNotice({
    enabled: true,
    emit() {
      callsA += 1;
      // Calling a different instance from inside A's emit must not be blocked.
      notifyB();
    },
  });

  notifyA();
  notifyA();
  notifyB();
  assert.equal(callsA, 1);
  assert.equal(callsB, 1);
});

test('dsh-plugin: explicit null config is a safe no-op without calling ctx.on or ctx.off', () => {
  const { ctx, onCalls, offCalls } = makeOffCtx();
  const dispose = apply(ctx, null);
  assert.equal(onCalls.length, 0);
  assert.equal(dispose.stats().registered, false);
  assert.doesNotThrow(() => dispose());
  assert.equal(offCalls.length, 0);
});

test('dsh-plugin: unregistered dispose does not call ctx.off', () => {
  const { ctx, onCalls, offCalls } = makeOffCtx();
  const disposeShadowOff = apply(ctx, { shadow: false });
  disposeShadowOff();
  assert.equal(onCalls.length, 0);
  assert.equal(offCalls.length, 0);

  const disposeRelPath = apply(ctx, { shadow: true, workspace: 'relative/path' });
  disposeRelPath();
  assert.equal(onCalls.length, 0);
  assert.equal(offCalls.length, 0);

  const offOnlyCtx = {
    off() {
      offCalls.push({ via: 'ctx.off', event: 'unexpected' });
    },
  };
  const ws = makeTempDir();
  try {
    const disposeNoOn = apply(offOnlyCtx, { shadow: true, workspace: ws });
    disposeNoOn();
    assert.equal(offCalls.length, 0);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('dsh-plugin: registered listener without off function unregisters via ctx.off', () => {
  const ws = makeTempDir();
  const { ctx, onCalls, offCalls } = makeOffCtx({ returnOffFn: false });
  const dispose = apply(ctx, { shadow: true, workspace: ws });
  try {
    assert.equal(onCalls.length, 1);
    assert.equal(onCalls[0].event, 'tools/post-execute');
    assert.equal(dispose.stats().registered, true);
  } finally {
    dispose();
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }

  assert.equal(offCalls.length, 1);
  assert.equal(offCalls[0].via, 'ctx.off');
  assert.equal(offCalls[0].event, 'tools/post-execute');
  assert.equal(offCalls[0].listener, onCalls[0].listener);
});

test('dsh-plugin: registered listener with off function uses returned disposer, not ctx.off', () => {
  const ws = makeTempDir();
  const { ctx, onCalls, offCalls } = makeOffCtx({ returnOffFn: true });
  const dispose = apply(ctx, { shadow: true, workspace: ws, prefetch: true });
  try {
    assert.equal(onCalls.length, 2);
    assert.equal(dispose.stats().registered, true);
  } finally {
    dispose();
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }

  assert.equal(offCalls.length, 2);
  assert.ok(offCalls.every((entry) => entry.via === 'fn'));
  assert.deepEqual(
    offCalls.map((entry) => entry.event),
    ['tools/post-execute', 'session/event'],
  );
});
