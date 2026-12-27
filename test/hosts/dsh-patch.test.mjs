import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../../src/hosts/dsh-plugin.mjs';
import { normalize } from '../../src/hosts/passive-protocol.mjs';
import { initWorkspace, readMap, saveCard } from '../../src/core/lav-engine.mjs';

function patch(lines) {
  return ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
}

function makeTempDir(prefix = 'lav-dsh-patch-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeCtx(workingDirectory) {
  const listeners = new Map();
  let offCalls = 0;
  const ctx = {
    get(service) {
      if (service === 'workingDirectory' && workingDirectory !== undefined) {
        return {
          get: (session) =>
            typeof workingDirectory === 'function' ? workingDirectory(session) : workingDirectory,
        };
      }
      return undefined;
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => {
        offCalls += 1;
        const current = listeners.get(event) ?? [];
        const index = current.indexOf(listener);
        if (index >= 0) current.splice(index, 1);
      };
    },
  };
  return {
    ctx,
    list(event) {
      return listeners.get(event) ?? [];
    },
    get offCalls() {
      return offCalls;
    },
  };
}

function makeExec({
  cwd,
  sid = 'sid-dsh-patch',
  name = 'apply_patch',
  args = {},
  agentId = sid,
} = {}) {
  return {
    name,
    arguments: args,
    agent: {
      id: agentId,
      session: {
        id: sid,
        header: { cwd },
      },
    },
  };
}

function initProject(dir) {
  const init = initWorkspace({
    workspace: dir,
    projectId: 'dsh-patch',
    projectSummary: 'DSH apply_patch protocol test project',
    domains: { core: 'Core behavior' },
  });
  assert.equal(init.ok, true);
  const saved = saveCard({
    workspace: dir,
    key: 'app-core',
    category: 'concept',
    domain: 'core',
    title: 'App core',
    summary: 'Tracks src/app.js',
    body: 'App core behavior.',
    waypoints: ['src/app.js'],
    expectedVersion: 0,
  });
  assert.equal(saved.ok, true);
  const card = readMap({ workspace: dir }).cards.find((item) => item.key === 'app-core');
  assert.ok(card);
  return card.version;
}

test('normalize dsh apply_patch extracts move/delete/multi/traversal paths from tool_input.input without retaining body', () => {
  const command = patch([
    '*** Add File: src/new.js',
    '+PATCH_BODY_SENTINEL',
    '*** Update File: src/old.js',
    '*** Move to: src/renamed.js',
    '@@',
    '-old',
    '+new',
    '*** Delete File: docs/removed.md',
    '*** Update File: ../outside/secret.txt',
    '@@',
    '+x',
    '*** Update File: C:\\repo\\win.txt',
    '@@',
    '+y',
    '*** Update File: /tmp/absolute.txt',
    '@@',
    '+z',
  ]);
  const result = normalize('dsh', {
    sid: 'dsh-1',
    agent: 'worker',
    cwd: '/repo',
    tool_name: 'apply_patch',
    tool_input: { input: command },
  });
  assert.deepEqual(result, {
    host: 'dsh',
    sid: 'dsh-1',
    agent: 'worker',
    cwd: '/repo',
    paths: [
      'src/new.js',
      'src/old.js',
      'src/renamed.js',
      'docs/removed.md',
      '../outside/secret.txt',
      'C:\\repo\\win.txt',
      '/tmp/absolute.txt',
    ],
  });
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes('PATCH_BODY_SENTINEL'), false);
  assert.equal(Object.hasOwn(result, 'input'), false);
  assert.equal(Object.hasOwn(result, 'body'), false);
  assert.equal(Object.hasOwn(result, 'command'), false);
});

test('normalize dsh apply_patch uses the existing addPath cap and dedupes', () => {
  const lines = [];
  for (let i = 0; i < 20; i += 1) {
    lines.push(`*** Add File: src/f-${i}.js`, '+x');
  }
  lines.push('*** Update File: src/f-1.js', '@@', '+duplicate');
  const result = normalize('dsh', {
    sid: 'dsh-cap',
    cwd: '/repo',
    tool_name: 'apply_patch',
    tool_input: { input: patch(lines) },
  });
  assert.equal(result.paths.length, 16);
  assert.deepEqual(
    result.paths,
    Array.from({ length: 16 }, (_, i) => `src/f-${i}.js`),
  );
});

test('normalize does not mix codex command and dsh input protocols and rejects unsafe apply_patch inputs', () => {
  const command = patch(['*** Update File: src/a.js', '@@', '-old', '+new']);
  const codexPayload = {
    session_id: 'cx',
    cwd: '/repo',
    tool_name: 'apply_patch',
  };
  const dshPayload = {
    sid: 'dsh',
    cwd: '/repo',
    tool_name: 'apply_patch',
  };

  assert.deepEqual(
    normalize('codex', { ...codexPayload, tool_input: { command } }).paths,
    ['src/a.js'],
  );
  assert.equal(normalize('codex', { ...codexPayload, tool_input: { input: command } }), null);
  assert.deepEqual(
    normalize('dsh', { ...dshPayload, tool_input: { input: command } }).paths,
    ['src/a.js'],
  );
  assert.equal(normalize('dsh', { ...dshPayload, tool_input: { command } }), null);
  assert.deepEqual(
    normalize('dsh', {
      ...dshPayload,
      tool_input: { input: command, command: 'apply_patch <<PATCH\nignored\nPATCH' },
    }).paths,
    ['src/a.js'],
  );

  const shellWrapped = `apply_patch <<'PATCH'\n${command}\nPATCH`;
  assert.equal(normalize('dsh', { ...dshPayload, tool_input: { input: shellWrapped } }), null);
  assert.equal(normalize('codex', { ...codexPayload, tool_input: { command: shellWrapped } }), null);
  assert.equal(
    normalize('dsh', {
      ...dshPayload,
      tool_input: { input: `bash -c "apply_patch <<'EOF'\n${command}\nEOF"` },
    }),
    null,
  );

  const truncated = [
    '*** Begin Patch\n*** Update File: src/a.js\n@@\n+x',
    '*** Update File: src/a.js\n@@\n+x\n*** End Patch',
    `${command}\ntrailing`,
    `prefix\n${command}`,
    `${command}\n*** End Patch`,
    command.slice(0, -1),
  ];
  for (const input of truncated) {
    assert.equal(normalize('dsh', { ...dshPayload, tool_input: { input } }), null, input.slice(0, 80));
  }

  assert.equal(
    normalize('claude', {
      session_id: 's1',
      cwd: '/repo',
      tool_calls: [{ tool_name: 'apply_patch', tool_input: { input: command } }],
    }),
    null,
  );
  assert.equal(
    normalize('gemini', {
      session_id: 'gm',
      cwd: '/repo',
      tool_name: 'apply_patch',
      tool_input: { input: command },
    }),
    null,
  );
  assert.equal(
    normalize('antigravity', {
      session_id: 'ag',
      cwd: '/repo',
      tool_name: 'apply_patch',
      tool_input: { input: command },
    }),
    null,
  );

  const failedVariants = [
    { tool_response: { is_error: true } },
    { tool_result: { ok: false } },
    { isError: true },
    { success: false },
    { error: 'boom' },
  ];
  for (const extra of failedVariants) {
    assert.equal(
      normalize('dsh', { ...dshPayload, tool_input: { input: command }, ...extra }),
      null,
      JSON.stringify(extra),
    );
  }

  for (const toolName of [
    'mcp__mcp-agent-lavatory__apply_patch',
    'lavatory_apply_patch',
    'Lavatory-ApplyPatch',
  ]) {
    assert.equal(
      normalize('dsh', { ...dshPayload, tool_name: toolName, tool_input: { input: command } }),
      null,
      toolName,
    );
  }

  assert.equal(normalize('dsh', { ...dshPayload, tool_input: { input: 42 } }), null);
  assert.equal(normalize('dsh', { ...dshPayload, tool_input: { input: { command } } }), null);
  assert.equal(normalize('dsh', { ...dshPayload, tool_input: null }), null);
  assert.equal(
    normalize('dsh', {
      ...dshPayload,
      tool_input: { input: patch(['*** Update File: src/a.js', '@@', '+x', 'unexpected line']) },
    }),
    null,
  );
});

test('DSH plugin post-execute apply_patch reaches hit, duplicate after reload, and skips failure', async () => {
  const dir = makeTempDir();
  let dispose = null;
  try {
    const version = initProject(dir);
    const mock = makeCtx();
    dispose = apply(mock.ctx, { shadow: true, workspace: dir, ttlMs: 20 });
    await dispose.ready();
    const [handler] = mock.list('tools/post-execute');
    const decision = { kind: 'accept' };
    const result = { isError: false, content: [] };
    const command = patch(['*** Update File: src/app.js', '@@', '-old', '+new']);
    const exec = makeExec({
      cwd: dir,
      sid: 'sid-dsh-patch',
      args: { input: command },
    });
    const run = async (target = exec, outcome = result) => {
      let calls = 0;
      const got = await handler(target, outcome, async () => {
        calls += 1;
        return decision;
      });
      assert.equal(got, decision);
      assert.equal(calls, 1);
    };

    await run();
    let stats = dispose.stats();
    assert.equal(stats.events, 1);
    assert.equal(stats.normalized, 1);
    assert.equal(stats.consumeCalls, 1);
    assert.equal(stats.hits, 1);
    assert.equal(stats.duplicates, 0);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version });

    await run();
    stats = dispose.stats();
    assert.equal(stats.consumeCalls, 2);
    assert.equal(stats.hits, 1);
    assert.equal(stats.duplicates, 0);

    await new Promise((resolve) => setTimeout(resolve, 35));
    await run();
    await dispose.ready();
    await run();
    stats = dispose.stats();
    assert.equal(stats.events, 4);
    assert.equal(stats.normalized, 4);
    assert.equal(stats.consumeCalls, 3);
    assert.equal(stats.hits, 1);
    assert.equal(stats.duplicates, 1);
    assert.equal(stats.skipped, 1);
    assert.equal(stats.reloads, 2);
    assert.equal(stats.readMapCalls, 2);

    const beforeFailure = dispose.stats();
    await run(exec, { isError: true, error: { message: 'failed' }, content: [] });
    stats = dispose.stats();
    assert.equal(stats.events, beforeFailure.events + 1);
    assert.equal(stats.skipped, beforeFailure.skipped + 1);
    assert.equal(stats.normalized, beforeFailure.normalized);
    assert.equal(stats.consumeCalls, beforeFailure.consumeCalls);
    assert.equal(stats.hits, beforeFailure.hits);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version });
  } finally {
    if (dispose) dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DSH plugin post-execute ignores apply_patch command-only and shell-wrapped inputs', async () => {
  const dir = makeTempDir();
  let dispose = null;
  try {
    initProject(dir);
    const mock = makeCtx();
    dispose = apply(mock.ctx, { shadow: true, workspace: dir });
    await dispose.ready();
    const [handler] = mock.list('tools/post-execute');
    const decision = { kind: 'accept' };
    const result = { isError: false, content: [] };
    const command = patch(['*** Update File: src/app.js', '@@', '-old', '+new']);
    const run = async (args) => {
      let calls = 0;
      const got = await handler(
        makeExec({ cwd: dir, sid: 'sid-mix', args }),
        result,
        async () => {
          calls += 1;
          return decision;
        },
      );
      assert.equal(got, decision);
      assert.equal(calls, 1);
    };

    await run({ command });
    let stats = dispose.stats();
    assert.equal(stats.normalized, 0);
    assert.equal(stats.consumeCalls, 0);
    assert.equal(stats.hits, 0);

    await run({ input: `apply_patch <<'PATCH'\n${command}\nPATCH`, command });
    stats = dispose.stats();
    assert.equal(stats.normalized, 0);
    assert.equal(stats.consumeCalls, 0);
    assert.equal(stats.hits, 0);
    assert.equal(stats.skipped, 2);

    await run({ input: command, command: 'apply_patch <<PATCH\nignored\nPATCH' });
    stats = dispose.stats();
    assert.equal(stats.normalized, 1);
    assert.equal(stats.consumeCalls, 1);
    assert.equal(stats.hits, 1);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version: 1 });
  } finally {
    if (dispose) dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DSH plugin shadow skips apply_patch on mismatched workspace signals across A/B roots', async () => {
  const rootA = makeTempDir('lav-dsh-patch-a-');
  const rootB = makeTempDir('lav-dsh-patch-b-');
  let dispose = null;
  try {
    const versionA = initProject(rootA);
    initProject(rootB);
    let serviceCwd = rootA;
    const mock = makeCtx(() => serviceCwd);
    dispose = apply(mock.ctx, { shadow: true, workspace: rootA });
    await dispose.ready();
    const [handler] = mock.list('tools/post-execute');
    const decision = { kind: 'accept' };
    const result = { isError: false, content: [] };
    const command = patch(['*** Update File: src/app.js', '@@', '-old', '+new']);
    const run = async (headerCwd, nextServiceCwd) => {
      serviceCwd = nextServiceCwd;
      let calls = 0;
      const got = await handler(
        makeExec({ cwd: headerCwd, sid: 'sid-ab-roots', args: { input: command } }),
        result,
        async () => {
          calls += 1;
          return decision;
        },
      );
      assert.equal(got, decision);
      assert.equal(calls, 1);
    };

    // header.cwd points to rootB while workingDirectory points to rootA -> must skip.
    await run(rootB, rootA);
    // header.cwd points to rootA while workingDirectory points to rootB -> must skip.
    await run(rootA, rootB);
    // Both signals point to rootB -> must skip.
    await run(rootB, rootB);
    // workingDirectory returns non-absolute path -> must skip.
    await run(rootA, 'relative/root');

    let stats = dispose.stats();
    assert.equal(stats.events, 4);
    assert.equal(stats.skipped, 4);
    assert.equal(stats.normalized, 0);
    assert.equal(stats.consumeCalls, 0);
    assert.equal(stats.hits, 0);

    // Matching rootA on both signals -> hits rootA card.
    await run(rootA, rootA);
    stats = dispose.stats();
    assert.equal(stats.events, 5);
    assert.equal(stats.skipped, 4);
    assert.equal(stats.normalized, 1);
    assert.equal(stats.consumeCalls, 1);
    assert.equal(stats.hits, 1);
    assert.deepEqual(stats.lastHit, { key: 'app-core', version: versionA });
  } finally {
    if (dispose) dispose();
    fs.rmSync(rootA, { recursive: true, force: true });
    fs.rmSync(rootB, { recursive: true, force: true });
  }
});
