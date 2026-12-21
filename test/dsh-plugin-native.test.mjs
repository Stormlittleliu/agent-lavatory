import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { apply, inject as pluginInject, name as pluginName } from '../dsh-plugin.mjs';

const SKILL_NAME = 'lavatory-workflow';

async function makeTempRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'lavatory-dsh-native-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

function makeSession(projectDir) {
  return { id: 'native-session', header: { id: 'native-session', cwd: projectDir } };
}

function makeUserEvent(seq = 1) {
  return {
    type: 'user/message',
    seq,
    time: 1797420000000 + seq,
    data: { turn: 1, step: 0, source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] },
  };
}

/**
 * A Cordis-shaped skills registry that mirrors the contracts the plugin uses:
 * registerProvider receives a factory (called with a registration control) and
 * returns the exact disposer that removes the provider.
 */
function createSkillsService() {
  const state = {
    registrations: 0,
    disposals: 0,
    active: new Set(),
  };
  return {
    state,
    registerProvider(create) {
      assert.equal(typeof create, 'function', 'DSH 0.3 registerProvider takes a provider factory');
      const controller = new AbortController();
      const provider = create({ signal: controller.signal, invalidate() {} });
      assert.equal(typeof provider?.name, 'string');
      assert.equal(typeof provider?.list, 'function');
      assert.equal(typeof provider?.get, 'function');
      state.registrations += 1;
      state.active.add(provider);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        state.disposals += 1;
        state.active.delete(provider);
        controller.abort(new Error('provider disposed'));
      };
    },
  };
}

/**
 * Strict stand-in for the real Cordis 4 context proxy:
 * - reading a service that was not declared in inject throws (never returns
 *   undefined), exactly as Cordis' ReflectService.handler does;
 * - ctx.inject(['skills'], callback) starts a child fiber that receives a
 *   scoped context where only `skills` is readable;
 * - the child fiber runs the callback when `skills` becomes available, runs
 *   the returned cleanup when it is replaced/removed, and runs it again when
 *   the top-level plugin is disposed.
 */
function createStrictCordisEnvironment() {
  const env = {
    listeners: new Map(),
    offCalls: 0,
    injectCalls: [],
    fibers: [],
    forbiddenReads: [],
    skills: undefined,
    injectionDisposes: 0,
  };

  function scopedContext(deps) {
    return new Proxy({}, {
      get(_target, prop) {
        if (typeof prop !== 'string') return undefined;
        if (deps.includes(prop) && env[prop] !== undefined) return env[prop];
        env.forbiddenReads.push(String(prop));
        throw new Error(`cannot get property "${String(prop)}" without inject`);
      },
    });
  }

  const methods = {
    on(eventName, handler) {
      let listeners = env.listeners.get(eventName);
      if (listeners === undefined) {
        listeners = new Set();
        env.listeners.set(eventName, listeners);
      }
      listeners.add(handler);
      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        env.offCalls += 1;
        listeners.delete(handler);
      };
    },
    inject(deps, callback) {
      env.injectCalls.push([...deps]);
      const fiber = {
        active: false,
        disposed: false,
        cleanup: undefined,
        activate(service) {
          assert.equal(fiber.disposed, false, 'cannot activate a disposed inject fiber');
          assert.equal(fiber.active, false, 'a Cordis inject callback is not run twice without an unload');
          env.skills = service;
          fiber.active = true;
          fiber.cleanup = callback(scopedContext(deps));
        },
        deactivate() {
          if (!fiber.active) return;
          fiber.active = false;
          const cleanup = fiber.cleanup;
          fiber.cleanup = undefined;
          if (typeof cleanup === 'function') cleanup();
        },
        dispose() {
          if (fiber.disposed) return;
          fiber.disposed = true;
          env.injectionDisposes += 1;
          fiber.deactivate();
        },
      };
      env.fibers.push(fiber);
      return { dispose: () => fiber.dispose() };
    },
  };

  const ctx = new Proxy(methods, {
    get(target, prop, receiver) {
      if (prop === 'skills') {
        env.forbiddenReads.push('skills');
        throw new Error('cannot get property "skills" without inject');
      }
      if (typeof prop !== 'string') return undefined;
      if (Object.hasOwn(target, prop)) return Reflect.get(target, prop, receiver);
      if (prop === 'then') return undefined;
      env.forbiddenReads.push(prop);
      throw new Error(`cannot get property "${prop}" without inject`);
    },
  });

  env.ctx = ctx;
  env.activateSkills = (service) => {
    assert.equal(env.skills, undefined, 'setup error: a service is already active');
    const pending = env.fibers.filter((fiber) => !fiber.disposed && !fiber.active);
    assert.equal(pending.length, 1, 'expected one pending inject fiber');
    pending[0].activate(service);
  };
  env.replaceSkills = (service) => {
    const active = env.fibers.filter((fiber) => !fiber.disposed && fiber.active);
    assert.equal(active.length, 1, 'expected one active inject fiber');
    active[0].deactivate();
    env.skills = undefined;
    active[0].activate(service);
  };
  env.emitSessionEvent = (session, event) => {
    for (const handler of [...(env.listeners.get('session/event') ?? [])]) handler(session, event);
  };
  return env;
}

test('native apply reads skills only through ctx.inject and provides list/get for the bundled skill', async (t) => {
  assert.equal(pluginName, 'mcp-agent-lavatory');
  assert.deepEqual(pluginInject, []);

  const root = await makeTempRoot(t);
  const dataDir = path.join(root, 'never-created-data');
  const projectDir = path.join(root, 'project');
  const env = createStrictCordisEnvironment();

  // The stand-in must fail like real Cordis: an undeclared top-level read of
  // ctx.skills is a throw, not undefined, so a direct-read regression fails.
  assert.throws(() => env.ctx.skills, /cannot get property "skills" without inject/);
  assert.deepEqual(env.forbiddenReads, ['skills']);
  env.forbiddenReads.length = 0;

  const dispose = apply(env.ctx, { dataDir, env: {} });
  assert.equal(typeof dispose, 'function');
  assert.deepEqual(env.injectCalls, [['skills']]);
  assert.deepEqual([...env.listeners.keys()], ['session/event']);
  assert.equal(env.fibers.length, 1);
  assert.equal(env.fibers[0].active, false);
  assert.deepEqual(env.forbiddenReads, [], 'apply must not read ctx.skills on the top-level context');

  // No skills service yet: the observer is already active and fail-closed.
  env.emitSessionEvent(makeSession(projectDir), makeUserEvent());
  assert.equal(existsSync(dataDir), false);

  // The skills service may appear after the plugin activated. The injected
  // child context is the only place that reads it.
  const skills = createSkillsService();
  env.activateSkills(skills);
  assert.equal(env.fibers[0].active, true);
  assert.equal(skills.state.registrations, 1);
  assert.equal(skills.state.active.size, 1);
  assert.deepEqual(env.forbiddenReads, []);

  const provider = [...skills.state.active][0];
  assert.equal(provider.name, 'mcp-agent-lavatory');
  const candidates = await provider.list({ signal: new AbortController().signal });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].name, SKILL_NAME);
  assert.equal(candidates[0].provider, 'mcp-agent-lavatory');
  assert.equal(candidates[0].source, 'bundled');
  assert.equal(candidates[0].rank, 600);
  assert.deepEqual(candidates[0].invocation, { modelInvocable: true, userInvocable: true });
  assert.equal(candidates[0].resourceBase.kind, 'directory');
  assert.equal(existsSync(path.join(candidates[0].resourceBase.path, 'SKILL.md')), true);

  const definition = await provider.get(candidates[0]);
  assert.equal(definition.name, SKILL_NAME);
  assert.equal(definition.provider, 'mcp-agent-lavatory');
  assert.equal(definition.content.length > 0, true);
  assert.equal(await provider.get({ name: 'no-such-lavatory-skill' }), undefined);
  assert.equal(await provider.get(undefined), undefined);

  // Still fail-closed after the provider is registered.
  env.emitSessionEvent(makeSession(projectDir), makeUserEvent(2));
  assert.equal(existsSync(dataDir), false);

  dispose();
  dispose();
  assert.equal(env.offCalls, 1);
  assert.equal(env.listeners.get('session/event').size, 0);
  assert.equal(env.injectCalls.length, 1);
  assert.equal(env.fibers[0].disposed, true);
  assert.equal(env.injectionDisposes, 1);
  assert.equal(skills.state.active.size, 0, 'unapply removes the provider');
  assert.equal(skills.state.disposals, 1);

  // A later event has no listener left to observe.
  env.emitSessionEvent(makeSession(projectDir), makeUserEvent(3));
  assert.equal(existsSync(dataDir), false);
});

test('delayed, replaced, and reactivated skills services register once and release the previous provider', async (t) => {
  const root = await makeTempRoot(t);
  const dataDir = path.join(root, 'unused-data');
  const env = createStrictCordisEnvironment();
  const dispose = apply(env.ctx, { dataDir, env: {} });

  assert.equal(env.fibers[0].active, false);
  const first = createSkillsService();
  env.activateSkills(first);
  assert.equal(first.state.registrations, 1);
  assert.equal(first.state.active.size, 1);
  assert.equal(env.fibers[0].active, true);

  // A replacement makes Cordis run the callback's cleanup before re-running
  // the callback for the new service. No duplicate provider name may remain.
  const second = createSkillsService();
  env.replaceSkills(second);
  assert.equal(first.state.active.size, 0, 'the previous service loses its provider');
  assert.equal(first.state.disposals, 1);
  assert.equal(second.state.registrations, 1);
  assert.equal(second.state.active.size, 1);
  assert.equal([...second.state.active][0].name, 'mcp-agent-lavatory');
  assert.equal(await [...second.state.active][0].get(SKILL_NAME).then((value) => value?.name), SKILL_NAME);

  // Even a same-service re-registration (unload then reload) stays at one
  // active provider: the old registration is disposed first.
  env.replaceSkills(second);
  assert.equal(second.state.registrations, 2);
  assert.equal(second.state.disposals, 1);
  assert.equal(second.state.active.size, 1);

  assert.equal(env.injectCalls.length, 1, 'ctx.inject is called once, independent of service churn');
  assert.deepEqual(env.forbiddenReads, []);

  dispose();
  assert.equal(second.state.active.size, 0);
  assert.equal(second.state.disposals, 2);
  assert.equal(env.listeners.get('session/event').size, 0);
  assert.equal(env.injectionDisposes, 1);
  assert.equal(existsSync(dataDir), false);
});

test('apply is safe when ctx, event hooks, injection, or a skills service are absent', () => {
  const disposeUndefined = apply(undefined, {});
  assert.equal(typeof disposeUndefined, 'function');
  disposeUndefined();
  disposeUndefined();

  const disposeBare = apply({}, {});
  assert.equal(typeof disposeBare, 'function');
  disposeBare();
  disposeBare();

  const listeners = new Set();
  const minimal = {
    on(eventName, handler) {
      assert.equal(eventName, 'session/event');
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
  };
  const disposeMinimal = apply(minimal, {});
  assert.equal(listeners.size, 1);
  disposeMinimal();
  assert.equal(listeners.size, 0);

  let callback;
  let injectionDisposed = false;
  const injectionOnly = {
    inject(deps, value) {
      assert.deepEqual(deps, ['skills']);
      callback = value;
      return () => {
        injectionDisposed = true;
      };
    },
  };
  const disposeInjectionOnly = apply(injectionOnly, {});
  assert.equal(typeof callback, 'function');
  // A hostile/non-Cordis scoped context without the service must not throw.
  assert.equal(callback({}), undefined);
  disposeInjectionOnly();
  assert.equal(injectionDisposed, true);
});
