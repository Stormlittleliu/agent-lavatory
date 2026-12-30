import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { initWorkspace, saveCard } from '../../src/core/lav-engine.mjs';

const LAUNCHER_PATH = path.resolve('src/mcp/launcher.mjs');

function makeTempDir(prefix = 'lav-client-root-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeEnv(overrides = {}) {
  const env = { ...process.env };
  delete env.LAVATORY_MODE;
  delete env.LAVATORY_WORKSPACE;
  delete env.LAVATORY_WORKSPACES;
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

function seedProject(dir, projectId, sentinel) {
  initWorkspace({ workspace: dir, projectId, projectSummary: `${sentinel} summary`, domains: { core: 'Core' } });
  const res = saveCard({
    workspace: dir,
    key: 'root-card',
    category: 'decision',
    domain: 'core',
    title: `${sentinel} Card`,
    summary: `${sentinel} card summary`,
    body: `${sentinel} body text.`,
    expectedVersion: 0,
  });
  assert.equal(res.ok, true);
}

function getText(res) {
  assert.ok(Array.isArray(res.content) && res.content.length === 1);
  assert.equal(res.content[0].type, 'text');
  return res.content[0].text;
}

async function connectWithRoots(args, { cwd, env, roots, listChanged = true } = {}) {
  let listRootsCalls = 0;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [LAUNCHER_PATH, ...args],
    cwd,
    env: makeEnv(env),
    stderr: 'pipe',
  });
  const client = new Client(
    { name: 'lav-root-test', version: '1.0.0' },
    roots === undefined ? {} : { capabilities: { roots: { listChanged } } },
  );
  if (roots !== undefined) {
    client.setRequestHandler(ListRootsRequestSchema, async () => {
      listRootsCalls += 1;
      const value = typeof roots === 'function' ? await roots(listRootsCalls) : roots;
      return { roots: value };
    });
  }
  await client.connect(transport);
  return { client, getCalls: () => listRootsCalls };
}

test('client-root discovers single root once on concurrent calls, rejects cross-project and roots change', async () => {
  const dirA = makeTempDir('lav-cr-a-');
  const dirB = makeTempDir('lav-cr-b-');
  const uninit = makeTempDir('lav-cr-uninit-');
  try {
    seedProject(dirA, 'proj-a', 'ALPHA_SENTINEL');
    seedProject(dirB, 'proj-b', 'BETA_SENTINEL');

    // Full mode without explicit root is rejected at startup.
    const fullFail = spawnSync(process.execPath, [LAUNCHER_PATH, '--client-root', '--mode', 'full'], {
      cwd: dirA,
      encoding: 'utf8',
      timeout: 5000,
      env: makeEnv(),
    });
    assert.equal(fullFail.error, undefined);
    assert.equal(fullFail.status, 1);

    // Single valid root with delayed concurrent calls -> listRoots called exactly once.
    const { client, getCalls } = await connectWithRoots(['--client-root', '--mode', 'readonly'], {
      cwd: dirA,
      roots: async () => {
        await new Promise((r) => setTimeout(r, 40));
        return [{ uri: pathToFileURL(dirB).href }];
      },
    });
    try {
      // Initialization notification before first discovery has no binding to invalidate.
      await client.sendRootsListChanged();
      await new Promise((r) => setTimeout(r, 30));

      const [mapRes, readRes, searchRes] = await Promise.all([
        client.callTool({ name: 'lav_map', arguments: {} }),
        client.callTool({ name: 'lav_read', arguments: { keys: ['root-card'], full: true } }),
        client.callTool({ name: 'lav_search', arguments: { query: 'BETA_SENTINEL' } }),
      ]);
      assert.equal(getCalls(), 1);
      for (const r of [mapRes, readRes, searchRes]) assert.notEqual(r.isError, true);
      assert.match(getText(mapRes), /BETA_SENTINEL/);
      assert.doesNotMatch(getText(mapRes), /ALPHA_SENTINEL/);
      assert.match(getText(readRes), /BETA_SENTINEL/);
      assert.match(getText(searchRes), /root-card/);

      // Workspace arg still acts strictly as an assertion -> WORKSPACE_MISMATCH.
      const mismatch = await client.callTool({ name: 'lav_read', arguments: { keys: ['root-card'], workspace: dirA } });
      assert.equal(mismatch.isError, true);
      assert.match(getText(mismatch), /^ERROR WORKSPACE_MISMATCH:/);
      assert.doesNotMatch(getText(mismatch), /ALPHA_SENTINEL|BETA_SENTINEL/);

      // After roots/list_changed, permanently reject and prompt reconnect.
      await client.sendRootsListChanged();
      await new Promise((r) => setTimeout(r, 30));
      const afterChange = await client.callTool({ name: 'lav_map', arguments: {} });
      assert.equal(afterChange.isError, true);
      const afterText = getText(afterChange);
      assert.match(afterText, /^ERROR WORKSPACE_UNAVAILABLE:/);
      assert.match(afterText, /reconnect|restart/i);
      assert.equal(getCalls(), 1);
    } finally {
      await client.close();
    }

    // Uninitialized root does not auto-init and returns NOT_INITIALIZED.
    const uninitConn = await connectWithRoots(['--client-root', '--mode', 'readonly'], {
      cwd: dirA,
      roots: [{ uri: pathToFileURL(uninit).href }],
    });
    try {
      const res = await uninitConn.client.callTool({ name: 'lav_map', arguments: {} });
      assert.equal(res.isError, true);
      assert.match(getText(res), /^ERROR NOT_INITIALIZED:/);
      assert.equal(fs.existsSync(path.join(uninit, '.lavatory')), false);
    } finally {
      await uninitConn.client.close();
    }
  } finally {
    for (const d of [dirA, dirB, uninit]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('client-root rejects empty, multiple, and invalid/remote/UNC URIs without cwd fallback or tool selection', async () => {
  const dirA = makeTempDir('lav-cr-bad-a-');
  const dirB = makeTempDir('lav-cr-bad-b-');
  try {
    seedProject(dirA, 'bad-a', 'BAD_ALPHA');
    seedProject(dirB, 'bad-b', 'BAD_BETA');

    const badCases = [
      [],
      [{ uri: pathToFileURL(dirA).href }, { uri: pathToFileURL(dirB).href }],
      [{ uri: 'https://example.com/project' }],
      [{ uri: 'file://example.com/share/project' }],
      [{ uri: 'file://server/share/project' }],
      [{ uri: 'file:relative/path' }],
    ];
    for (const roots of badCases) {
      const { client } = await connectWithRoots(['--client-root', '--mode', 'readonly'], { cwd: dirA, roots });
      try {
        const res = await client.callTool({ name: 'lav_map', arguments: { workspace: dirB } });
        assert.equal(res.isError, true, `expected failure for ${JSON.stringify(roots)}`);
        const text = getText(res);
        assert.match(text, /^ERROR WORKSPACE_UNAVAILABLE:/, text);
        assert.doesNotMatch(text, /BAD_ALPHA|BAD_BETA/);
      } finally {
        await client.close();
      }
    }
  } finally {
    for (const d of [dirA, dirB]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('explicit --workspace / LAVATORY_WORKSPACE and default mode skip listRoots', async () => {
  const dirA = makeTempDir('lav-cr-prio-a-');
  const dirB = makeTempDir('lav-cr-prio-b-');
  try {
    seedProject(dirA, 'prio-a', 'PRIO_ALPHA');
    seedProject(dirB, 'prio-b', 'PRIO_BETA');
    const rootsA = [{ uri: pathToFileURL(dirA).href }];

    const byFlag = await connectWithRoots(['--client-root', '--mode', 'readonly', '--workspace', dirB], {
      cwd: dirA,
      roots: rootsA,
    });
    try {
      const res = await byFlag.client.callTool({ name: 'lav_map', arguments: {} });
      assert.notEqual(res.isError, true);
      assert.match(getText(res), /PRIO_BETA/);
      assert.equal(byFlag.getCalls(), 0);
    } finally {
      await byFlag.client.close();
    }

    const byEnv = await connectWithRoots(['--client-root', '--mode', 'readonly'], {
      cwd: dirA,
      env: { LAVATORY_WORKSPACE: dirB },
      roots: rootsA,
    });
    try {
      const res = await byEnv.client.callTool({ name: 'lav_map', arguments: {} });
      assert.notEqual(res.isError, true);
      assert.match(getText(res), /PRIO_BETA/);
      assert.equal(byEnv.getCalls(), 0);
    } finally {
      await byEnv.client.close();
    }

    // Default (no --client-root) keeps legacy cwd behavior and never requests roots.
    const legacy = await connectWithRoots(['--mode', 'readonly'], { cwd: dirB, roots: rootsA });
    try {
      const res = await legacy.client.callTool({ name: 'lav_map', arguments: {} });
      assert.notEqual(res.isError, true);
      assert.match(getText(res), /PRIO_BETA/);
      assert.equal(legacy.getCalls(), 0);
    } finally {
      await legacy.client.close();
    }
  } finally {
    for (const d of [dirA, dirB]) fs.rmSync(d, { recursive: true, force: true });
  }
});
