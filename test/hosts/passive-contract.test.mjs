import test from 'node:test';
import assert from 'node:assert/strict';

import { getHostDescriptor, isPassiveKey, normalizeActor } from '../../src/core/passive-contract.mjs';
import { createPathIndex, createConsumptionScope } from '../../src/core/passive.mjs';
import { createPolicy } from '../../src/core/passive-policy.mjs';
import { describePassiveHost, normalize, preview } from '../../src/hosts/passive-protocol.mjs';

const ROOT = '/repo';
const CARDS = [
  { key: 'auth-flow', version: 2, status: 'active', waypoints: ['src/auth/'] },
  { key: 'BadKey', version: 1, status: 'active', waypoints: ['src/auth/'] },
];

const HOSTS = ['claude', 'codex', 'gemini', 'antigravity', 'dsh'];
const PROTO_KEYS = ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf'];

function makePayload(host, filePath = '/repo/src/auth/login.mjs') {
  if (host === 'claude') {
    return {
      hook_event_name: 'PostToolBatch',
      session_id: 's-claude',
      cwd: ROOT,
      tool_calls: [{ tool_name: 'Read', tool_input: { file_path: filePath } }],
    };
  }
  if (host === 'codex') {
    return {
      hook_event_name: 'PostToolUse',
      session_id: 's-codex',
      cwd: ROOT,
      tool_name: 'read_file',
      tool_input: { file_path: filePath },
    };
  }
  if (host === 'gemini') {
    return {
      hook_event_name: 'AfterTool',
      session_id: 's-gemini',
      cwd: ROOT,
      tool_name: 'read_file',
      tool_input: { file_path: filePath },
    };
  }
  if (host === 'antigravity') {
    return {
      hook_event_name: 'PostToolUse',
      session_id: 's-antigravity',
      cwd: ROOT,
      tool_name: 'read_file',
      tool_input: { file_path: filePath },
    };
  }
  return {
    sid: 's-dsh',
    agent: 'main',
    cwd: ROOT,
    tool_name: 'read_file',
    tool_input: { file_path: filePath },
  };
}

test('getHostDescriptor exposes frozen descriptors for the 5 hosts and matches describePassiveHost', () => {
  for (const host of HOSTS) {
    const desc = getHostDescriptor(host);
    assert.ok(desc, `missing descriptor for ${host}`);
    assert.equal(Object.isFrozen(desc), true, `${host} descriptor must be frozen`);
    assert.equal(Object.isFrozen(desc.capability), true, `${host} capability must be frozen`);
    assert.equal(describePassiveHost(host), desc.capability);
  }

  for (const bad of ['unknown', '', 'CLAUDE', 'claud', ...PROTO_KEYS, null, undefined, 123, {}]) {
    assert.equal(getHostDescriptor(bad), null, `expected null for ${String(bad)}`);
    assert.deepEqual(describePassiveHost(bad), {
      observation: 'unsupported',
      preview: 'unsupported',
      delivery: 'unsupported',
    });
  }
});

test('isPassiveKey enforces strict lowercase passive key syntax', () => {
  for (const valid of ['a', '0', 'auth-flow', 'a.b_c-1', 'x'.repeat(80)]) {
    assert.equal(isPassiveKey(valid), true, `expected valid key: ${valid}`);
  }
  for (const invalid of [
    '',
    'Auth-Flow',
    'UPPER',
    '-leading-dash',
    '.leading-dot',
    '_leading-underscore',
    'has space',
    'has/slash',
    'x'.repeat(81),
    null,
    undefined,
    42,
    {},
  ]) {
    assert.equal(isPassiveKey(invalid), false, `expected invalid key: ${String(invalid)}`);
  }
});

test('5-host pipeline runs normalize -> match -> offer end to end', () => {
  const index = createPathIndex({ root: ROOT, cards: CARDS });
  const scope = createConsumptionScope();

  for (const host of HOSTS) {
    const event = normalize(host, makePayload(host));
    assert.ok(event, `normalize failed for ${host}`);
    assert.equal(event.host, host);

    const matches = index.match(event);
    assert.deepEqual(matches, [
      { key: 'auth-flow', version: 2, depth: 2, fallback: false },
    ]);

    const hit = scope.offer(index, event);
    assert.deepEqual(hit, { key: 'auth-flow', version: 2 });

    // Second offer in the same session is deduplicated.
    assert.equal(scope.offer(index, event), null);
  }

  scope.close();
});

test('core and protocol reject unknown hosts, prototype keys, and invalid keys', () => {
  const index = createPathIndex({ root: ROOT, cards: CARDS });
  const scope = createConsumptionScope();
  const policy = createPolicy();
  const validCandidate = [{ key: 'auth-flow', version: 2, fallback: false }];

  for (const host of ['unknown', 'cursor', ...PROTO_KEYS]) {
    const payload = makePayload('codex');
    assert.equal(normalize(host, payload), null, `normalize should reject ${host}`);
    assert.deepEqual(
      index.match({ host, sid: 's1', agent: 'main', cwd: ROOT, paths: ['/repo/src/auth/a.mjs'] }),
      [],
      `match should reject ${host}`,
    );
    assert.deepEqual(
      policy.decide({ host, sid: 's1', agent: 'main' }, validCandidate),
      { hit: null, reason: 'empty' },
      `policy should reject ${host}`,
    );
    assert.equal(
      scope.offer(index, { host, sid: 's1', agent: 'main', cwd: ROOT, paths: ['/repo/src/auth/a.mjs'] }),
      null,
      `offer should reject ${host}`,
    );
    assert.equal(preview(host, { key: 'auth-flow', version: 2 }), null, `preview should reject ${host}`);
  }

  // Invalid / uppercase keys are rejected by core index and policy.
  const codexEvent = normalize('codex', makePayload('codex'));
  for (const badKey of ['BadKey', 'UPPER', '-bad', 'bad/key', 'x'.repeat(81), ...PROTO_KEYS.filter((k) => !isPassiveKey(k))]) {
    assert.deepEqual(
      policy.decide(codexEvent, [{ key: badKey, version: 1, fallback: false }]),
      { hit: null, reason: 'empty' },
      `policy should reject key ${badKey}`,
    );
  }

  scope.close();
});

test('preview independently preserves uppercase key compatibility', () => {
  assert.equal(isPassiveKey('AuthCard'), false);

  assert.deepEqual(preview('claude', { key: 'AuthCard', version: 3 }), {
    hookSpecificOutput: {
      hookEventName: 'PostToolBatch',
      additionalContext: 'lavatory:AuthCard@v3',
    },
  });
  assert.deepEqual(preview('codex', { key: 'AuthCard', version: 3 }), {
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext: 'lavatory:AuthCard@v3',
    },
  });
  assert.deepEqual(preview('gemini', { key: 'AuthCard', version: 3 }), {
    hookSpecificOutput: {
      hookEventName: 'AfterTool',
      additionalContext: 'lavatory:AuthCard@v3',
    },
  });
  assert.deepEqual(preview('antigravity', { key: 'AuthCard', version: 3 }), {
    additional_context: 'lavatory:AuthCard@v3',
  });
  assert.equal(preview('dsh', { key: 'AuthCard', version: 3 }), null);
});

test('normalizeActor trims ids, defaults agent to main, keeps 512 limit, and rejects control chars', () => {
  const id512 = 'a'.repeat(512);
  assert.deepEqual(normalizeActor({ host: 'codex', sid: '  s1  ' }), {
    host: 'codex',
    sid: 's1',
    agent: 'main',
  });
  assert.deepEqual(normalizeActor({ host: 'dsh', sid: ` ${id512.slice(0, 510)} `, agent: '  worker-1  ' }), {
    host: 'dsh',
    sid: id512.slice(0, 510),
    agent: 'worker-1',
  });
  assert.deepEqual(normalizeActor({ host: 'codex', sid: id512, agent: id512 }), {
    host: 'codex',
    sid: id512,
    agent: id512,
  });

  const invalidEvents = [
    null,
    undefined,
    [],
    'codex',
    { host: 'unknown', sid: 's1' },
    { host: ' codex ', sid: 's1' },
    { host: '__proto__', sid: 's1' },
    { host: 'codex', sid: '' },
    { host: 'codex', sid: '   ' },
    { host: 'codex', sid: 123 },
    { host: 'codex', sid: 'a'.repeat(513) },
    { host: 'codex', sid: 's1', agent: null },
    { host: 'codex', sid: 's1', agent: '' },
    { host: 'codex', sid: 's1', agent: '   ' },
    { host: 'codex', sid: 's1', agent: 123 },
    { host: 'codex', sid: 's1', agent: 'a'.repeat(513) },
    { host: 'codex', sid: 's1\0' },
    { host: 'codex', sid: 's1\n' },
    { host: 'codex', sid: '\ts1' },
    { host: 'codex', sid: 's1\r' },
    { host: 'codex', sid: 's\x1f1' },
    { host: 'codex', sid: 's1\x7f' },
    { host: 'codex', sid: 's1', agent: 'main\0' },
    { host: 'codex', sid: 's1', agent: 'main\n' },
    { host: 'codex', sid: 's1', agent: '\tmain' },
    { host: 'codex', sid: 's1', agent: 'main\x7f' },
  ];
  for (const event of invalidEvents) {
    assert.equal(normalizeActor(event), null, `expected null for ${JSON.stringify(event)}`);
  }
});

test('trimmed actor prevents padding from bypassing dedup and preserves control-char rejection', () => {
  const index = createPathIndex({ root: ROOT, cards: CARDS });
  const policy = createPolicy();
  const candidate = [{ key: 'auth-flow', version: 2, fallback: false }];

  assert.deepEqual(
    policy.decide({ host: 'codex', sid: 's1', agent: undefined }, candidate),
    { hit: { key: 'auth-flow', version: 2 }, reason: 'selected' },
  );
  assert.deepEqual(
    policy.decide({ host: 'codex', sid: '  s1  ', agent: '  main  ' }, candidate),
    { hit: null, reason: 'duplicate' },
  );
  assert.deepEqual(
    policy.decide({ host: 'codex', sid: 's1', agent: 'main' }, candidate),
    { hit: null, reason: 'duplicate' },
  );
  assert.equal(policy.stats().dedupSessions, 1);

  // Control characters and oversized ids are rejected in both match and policy.
  assert.deepEqual(
    index.match({ host: 'codex', sid: 's1\n', agent: 'main', cwd: ROOT, paths: ['/repo/src/auth/a.mjs'] }),
    [],
  );
  assert.deepEqual(
    index.match({ host: 'codex', sid: 'a'.repeat(513), agent: 'main', cwd: ROOT, paths: ['/repo/src/auth/a.mjs'] }),
    [],
  );
  assert.deepEqual(
    policy.decide({ host: 'codex', sid: 's1\x00', agent: 'main' }, candidate),
    { hit: null, reason: 'empty' },
  );
  assert.deepEqual(
    policy.decide({ host: 'codex', sid: 's1', agent: 'main\t' }, candidate),
    { hit: null, reason: 'empty' },
  );
});
