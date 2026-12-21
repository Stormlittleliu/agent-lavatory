import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { resolveProject, resolveProjectFromRootUri } from '../src/core/project.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const LAUNCHER_PATH = join(REPO_ROOT, 'launcher.mjs');
const EXPECTED_PROMPTS = [
  'lavatory_catchup',
  'lavatory_handoff',
  'lavatory_r3_curate',
  'lavatory_explore',
  'lavatory_onboard',
  'lavatory_publish',
];

async function makeTempDir(t, prefix = 'lavatory-dist-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

function cleanEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  return { ...env, ...overrides };
}

async function openLauncherSession(t, { cwd, env, roots, listChanged = true }) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [LAUNCHER_PATH],
    cwd,
    env: cleanEnv(env),
    stderr: 'pipe',
  });

  let stderr = '';
  transport.stderr?.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  const hasRoots = Array.isArray(roots);
  let activeRoots = hasRoots ? roots.slice() : [];

  const client = new Client(
    { name: 'lavatory-distribution-tests', version: '0.5.0' },
    hasRoots ? { capabilities: { roots: { listChanged } } } : {}
  );

  if (hasRoots) {
    client.setRequestHandler(ListRootsRequestSchema, async () => ({
      roots: activeRoots,
    }));
  }

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await client.close();
    } catch {
      // Best-effort cleanup only.
    }
    try {
      await transport.close();
    } catch {
      // Best-effort cleanup only.
    }
  };
  t.after(close);

  try {
    await client.connect(transport, { timeout: 20_000 });
  } catch (error) {
    await close();
    const details = stderr.trim();
    throw new Error(
      `Failed to connect to launcher: ${error instanceof Error ? error.message : String(error)}` +
        (details ? `\nServer stderr:\n${details}` : ''),
      { cause: error }
    );
  }

  return {
    client,
    stderr: () => stderr,
    setRoots(nextRoots) {
      activeRoots = nextRoots.slice();
    },
    close,
  };
}

test('resolveProjectFromRootUri handles valid file URIs, case-insensitive schemes, and invalid inputs safely', async (t) => {
  const root = await makeTempDir(t, 'lavatory-root-uri-');
  const repo = join(root, 'repo-a');
  const nested = join(repo, 'src', 'pkg');
  const filePath = join(repo, 'README.md');
  await mkdir(join(repo, '.git'), { recursive: true });
  await mkdir(nested, { recursive: true });
  await writeFile(filePath, '# demo\n', 'utf8');

  const expected = resolveProject({ cwd: repo, env: {} });
  const repoUri = pathToFileURL(repo).href;
  const nestedUri = pathToFileURL(nested).href;
  const upperSchemeUri = repoUri.replace(/^file:/, 'FILE:');

  assert.equal(resolveProjectFromRootUri(repoUri), expected);
  assert.equal(resolveProjectFromRootUri(nestedUri), expected);
  assert.equal(resolveProjectFromRootUri(upperSchemeUri), expected);

  assert.equal(resolveProjectFromRootUri(pathToFileURL(filePath).href), null);
  assert.equal(resolveProjectFromRootUri(pathToFileURL(join(root, 'does-not-exist')).href), null);
  assert.equal(resolveProjectFromRootUri('https://example.com/repo'), null);
  assert.equal(resolveProjectFromRootUri('file:relative-without-slashes'), null);
  assert.equal(resolveProjectFromRootUri('not a uri'), null);
  assert.equal(resolveProjectFromRootUri(''), null);
  assert.equal(resolveProjectFromRootUri(null), null);
  assert.equal(resolveProjectFromRootUri(undefined), null);
  assert.equal(resolveProjectFromRootUri(12345), null);
});

test('roots/list auto-discovers repoA from unrelated cwd and switches cleanly to repoB on roots/list_changed', async (t) => {
  const tempRoot = await makeTempDir(t, 'lavatory-roots-e2e-');
  const unrelatedCwd = join(tempRoot, 'unrelated-launch-dir');
  const repoA = join(tempRoot, 'repo-a');
  const repoB = join(tempRoot, 'repo-b');
  const dataDir = join(tempRoot, 'data');

  await mkdir(unrelatedCwd, { recursive: true });
  await mkdir(join(repoA, '.git'), { recursive: true });
  await mkdir(join(repoB, '.git'), { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const projectCwd = resolveProject({ cwd: unrelatedCwd, env: {} });
  const projectA = resolveProject({ cwd: repoA, env: {} });
  const projectB = resolveProject({ cwd: repoB, env: {} });
  assert.notEqual(projectA, projectCwd);
  assert.notEqual(projectB, projectA);
  assert.notEqual(projectB, projectCwd);

  const session = await openLauncherSession(t, {
    cwd: unrelatedCwd,
    env: { LAVATORY_HOME: dataDir },
    roots: [{ uri: pathToFileURL(repoA).href, name: 'repoA' }],
  });
  try {
    assert.equal(session.client.getServerVersion()?.version, '0.2.1');

    const initialList = await session.client.callTool(
      { name: 'doc_list', arguments: {} },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(initialList.structuredContent?.ok, true);
    assert.equal(initialList.structuredContent?.project, projectA);
    assert.notEqual(initialList.structuredContent?.project, projectCwd);
    assert.ok(initialList.structuredContent?.projects?.includes(projectA));

    const savedA = await session.client.callTool(
      {
        name: 'doc_save',
        arguments: {
          key: 'handoff.alpha',
          title: 'Repo A Handoff',
          body: 'Saved via MCP roots auto-discovery for repoA.',
          source: 'roots-test-a',
          expected_version: 0,
          kind: 'handoff',
        },
      },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(savedA.structuredContent?.ok, true);
    assert.equal(savedA.structuredContent?.project, projectA);

    const listAfterSaveA = await session.client.callTool(
      { name: 'doc_list', arguments: {} },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(listAfterSaveA.structuredContent?.ok, true);
    assert.equal(listAfterSaveA.structuredContent?.project, projectA);
    assert.equal(listAfterSaveA.structuredContent?.total, 1);
    assert.equal(listAfterSaveA.structuredContent?.items?.[0]?.key, 'handoff.alpha');

    // Switch client roots to repoB and notify server.
    session.setRoots([{ uri: pathToFileURL(repoB).href, name: 'repoB' }]);
    await session.client.sendRootsListChanged();

    const listB = await session.client.callTool(
      { name: 'doc_list', arguments: {} },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(listB.structuredContent?.ok, true);
    assert.equal(listB.structuredContent?.project, projectB);
    assert.equal(listB.structuredContent?.total, 0, 'repoB must be isolated from repoA documents');
    assert.deepEqual(listB.structuredContent?.items, []);
    assert.ok(listB.structuredContent?.projects?.includes(projectB));

    const savedB = await session.client.callTool(
      {
        name: 'doc_save',
        arguments: {
          key: 'handoff.beta',
          title: 'Repo B Handoff',
          body: 'Saved after roots/list_changed switch to repoB.',
          source: 'roots-test-b',
          expected_version: 0,
          kind: 'handoff',
        },
      },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(savedB.structuredContent?.ok, true);
    assert.equal(savedB.structuredContent?.project, projectB);

    // Switch back to repoA to verify original doc is intact and isolated from repoB.
    session.setRoots([{ uri: pathToFileURL(repoA).href, name: 'repoA' }]);
    await session.client.sendRootsListChanged();

    const listBackA = await session.client.callTool(
      { name: 'doc_list', arguments: {} },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(listBackA.structuredContent?.ok, true);
    assert.equal(listBackA.structuredContent?.project, projectA);
    assert.equal(listBackA.structuredContent?.total, 1);
    assert.equal(listBackA.structuredContent?.items?.[0]?.key, 'handoff.alpha');
    assert.equal(session.stderr(), '');
  } finally {
    await session.close();
  }
});

test('explicit LAVATORY_PROJECT wins over client roots/list', async (t) => {
  const tempRoot = await makeTempDir(t, 'lavatory-roots-explicit-');
  const unrelatedCwd = join(tempRoot, 'launch-dir');
  const repoA = join(tempRoot, 'repo-a');
  const dataDir = join(tempRoot, 'data');

  await mkdir(unrelatedCwd, { recursive: true });
  await mkdir(join(repoA, '.git'), { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const session = await openLauncherSession(t, {
    cwd: unrelatedCwd,
    env: {
      LAVATORY_HOME: dataDir,
      LAVATORY_PROJECT: 'fixed-proj',
      // Even if a parent environment leaked the internal marker, explicit project must clear it.
      LAVATORY_PROJECT_SOURCE: 'cwd',
    },
    roots: [{ uri: pathToFileURL(repoA).href, name: 'repoA' }],
  });
  try {
    const listed = await session.client.callTool(
      { name: 'doc_list', arguments: {} },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(listed.structuredContent?.ok, true);
    assert.equal(listed.structuredContent?.project, 'fixed-proj');
    assert.deepEqual(listed.structuredContent?.projects, ['fixed-proj']);

    await session.client.sendRootsListChanged();

    const listedAfterNotify = await session.client.callTool(
      { name: 'doc_list', arguments: {} },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(listedAfterNotify.structuredContent?.ok, true);
    assert.equal(listedAfterNotify.structuredContent?.project, 'fixed-proj');
    assert.equal(session.stderr(), '');
  } finally {
    await session.close();
  }
});

test('client without roots capability falls back seamlessly to launcher cwd namespace', async (t) => {
  const tempRoot = await makeTempDir(t, 'lavatory-no-roots-');
  const repoCwd = join(tempRoot, 'cwd-repo');
  const dataDir = join(tempRoot, 'data');

  await mkdir(join(repoCwd, '.git'), { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const expected = resolveProject({ cwd: repoCwd, env: {} });
  const session = await openLauncherSession(t, {
    cwd: repoCwd,
    env: { LAVATORY_HOME: dataDir },
  });
  try {
    const listed = await session.client.callTool(
      { name: 'doc_list', arguments: {} },
      undefined,
      { timeout: 20_000 }
    );
    assert.equal(listed.structuredContent?.ok, true);
    assert.equal(listed.structuredContent?.project, expected);
    assert.deepEqual(listed.structuredContent?.projects, [expected]);
    assert.equal(session.stderr(), '');
  } finally {
    await session.close();
  }
});

test('exposes and resolves all six universal MCP prompts with and without LAVATORY_HISTORY=1', async (t) => {
  const tempRoot = await makeTempDir(t, 'lavatory-prompts-');
  const repoCwd = join(tempRoot, 'repo');
  const dataDir = join(tempRoot, 'data');

  await mkdir(join(repoCwd, '.git'), { recursive: true });
  await mkdir(dataDir, { recursive: true });

  for (const historyEnabled of [false, true]) {
    const session = await openLauncherSession(t, {
      cwd: repoCwd,
      env: {
        LAVATORY_HOME: dataDir,
        ...(historyEnabled ? { LAVATORY_HISTORY: '1' } : {}),
      },
    });

    const listed = await session.client.listPrompts({}, { timeout: 20_000 });
    assert.deepEqual(
      listed.prompts.map((prompt) => prompt.name),
      EXPECTED_PROMPTS
    );

    const catchupDefault = await session.client.getPrompt(
      { name: 'lavatory_catchup' },
      { timeout: 20_000 }
    );
    assert.equal(catchupDefault.messages.length, 1);
    assert.equal(catchupDefault.messages[0].role, 'user');
    assert.equal(catchupDefault.messages[0].content.type, 'text');
    assert.match(catchupDefault.messages[0].content.text, /doc_list/);
    assert.match(catchupDefault.messages[0].content.text, /doc_read/);
    assert.match(catchupDefault.messages[0].content.text, /freshness/i);
    assert.match(catchupDefault.messages[0].content.text, /recheck/);

    const catchupFocused = await session.client.getPrompt(
      { name: 'lavatory_catchup', arguments: { focus: 'MCP roots integration' } },
      { timeout: 20_000 }
    );
    const catchupText = catchupFocused.messages[0].content.text;
    assert.ok(catchupText.includes('MCP roots integration'));
    assert.ok(catchupText.includes('lavatory_explore'));
    if (historyEnabled) {
      assert.ok(catchupText.includes('history_list'));
      assert.ok(catchupText.includes('lavatory://<host>/<url-encoded-session_id>/<seq>'));
    } else {
      assert.match(catchupText, /disabled/i);
    }

    const handoff = await session.client.getPrompt(
      {
        name: 'lavatory_handoff',
        arguments: { summary: 'Completed 0.5.0 pure-MCP hardening' },
      },
      { timeout: 20_000 }
    );
    assert.equal(handoff.messages.length, 1);
    assert.equal(handoff.messages[0].role, 'user');
    const handoffText = handoff.messages[0].content.text;
    assert.ok(handoffText.includes('Completed 0.5.0 pure-MCP hardening'));
    assert.ok(handoffText.includes('doc_save'));
    assert.ok(handoffText.includes('doc_patch'));
    assert.ok(handoffText.includes('doc_archive'));
    assert.ok(handoffText.includes('NEGATIVE_UNANCHORED'));
    assert.ok(handoffText.includes('observation'));
    assert.ok(handoffText.includes('recheck'));

    const curate = await session.client.getPrompt(
      { name: 'lavatory_r3_curate', arguments: { task: 'Ship release checklist' } },
      { timeout: 20_000 }
    );
    assert.equal(curate.messages.length, 1);
    assert.equal(curate.messages[0].role, 'user');
    const curateText = curate.messages[0].content.text;
    assert.ok(curateText.includes('Ship release checklist'));
    assert.ok(curateText.includes('decision'));
    assert.ok(curateText.includes('doc_archive'));
    assert.ok(curateText.includes('freshness'));
    assert.ok(curateText.includes('recheck'));
    assert.ok(curateText.includes('observation'));
    if (historyEnabled) {
      assert.ok(curateText.includes('history_search'));
      assert.ok(curateText.includes('lavatory://<host>/<url-encoded-session_id>/<seq>'));
    }

    const exploreDefault = await session.client.getPrompt(
      { name: 'lavatory_explore' },
      { timeout: 20_000 }
    );
    assert.equal(exploreDefault.messages.length, 1);
    assert.equal(exploreDefault.messages[0].role, 'user');
    assert.equal(exploreDefault.messages[0].content.type, 'text');
    assert.match(exploreDefault.messages[0].content.text, /doc_list/);
    assert.match(exploreDefault.messages[0].content.text, /doc_read/);

    const exploreFocused = await session.client.getPrompt(
      { name: 'lavatory_explore', arguments: { question: 'Trace anchor freshness flow' } },
      { timeout: 20_000 }
    );
    const exploreText = exploreFocused.messages[0].content.text;
    assert.ok(exploreText.includes('Trace anchor freshness flow'));
    assert.ok(exploreText.includes('recheck'));
    assert.match(exploreText, /subagent/i);
    if (historyEnabled) {
      assert.ok(exploreText.includes('history_search'));
      assert.ok(exploreText.includes('lavatory://<host>/<url-encoded-session_id>/<seq>'));
    } else {
      assert.match(exploreText, /disabled/i);
    }

    const onboardDefault = await session.client.getPrompt(
      { name: 'lavatory_onboard' },
      { timeout: 20_000 }
    );
    assert.equal(onboardDefault.messages.length, 1);
    assert.equal(onboardDefault.messages[0].role, 'user');
    assert.equal(onboardDefault.messages[0].content.type, 'text');
    const onboardDefaultText = onboardDefault.messages[0].content.text;
    assert.ok(onboardDefaultText.includes('doc_list({})'));
    assert.ok(onboardDefaultText.includes('lavatory doctor --json'));
    assert.ok(onboardDefaultText.includes('[unverified]'));
    assert.ok(onboardDefaultText.includes('Suggested Cleanup List'));
    assert.ok(onboardDefaultText.includes('NEGATIVE_UNANCHORED'));
    assert.ok(onboardDefaultText.includes('polarity: "observation"'));
    assert.ok(onboardDefaultText.includes('project-baseline'));
    assert.ok(onboardDefaultText.includes('.lavatory/HANDOFF.md'));
    assert.ok(onboardDefaultText.includes('handoff_view'));
    assert.ok(onboardDefaultText.includes('lavatory refresh'));
    assert.equal(onboardDefaultText.includes('Session state:'), false);
    assert.equal(onboardDefaultText.includes('Focus:'), false);

    const onboardWarm = await session.client.getPrompt(
      {
        name: 'lavatory_onboard',
        arguments: { session_state: 'warm', focus: 'Auth migration' },
      },
      { timeout: 20_000 }
    );
    assert.equal(onboardWarm.messages.length, 1);
    assert.equal(onboardWarm.messages[0].role, 'user');
    const onboardWarmText = onboardWarm.messages[0].content.text;
    assert.ok(onboardWarmText.includes('Session state: warm'));
    assert.ok(onboardWarmText.includes('Focus: Auth migration'));
    assert.ok(onboardWarmText.includes('[unverified]'));
    assert.match(onboardWarmText, /full-repo rescan/i);
    assert.ok(onboardWarmText.includes('doc_list({})'));
    assert.ok(onboardWarmText.includes('Suggested Cleanup List'));
    assert.ok(onboardWarmText.includes('NEGATIVE_UNANCHORED'));

    const onboardCold = await session.client.getPrompt(
      { name: 'lavatory_onboard', arguments: { session_state: 'cold' } },
      { timeout: 20_000 }
    );
    assert.equal(onboardCold.messages.length, 1);
    assert.equal(onboardCold.messages[0].role, 'user');
    const onboardColdText = onboardCold.messages[0].content.text;
    assert.ok(onboardColdText.includes('Session state: cold'));
    assert.equal(onboardColdText.includes('Focus:'), false);
    assert.match(onboardColdText, /piggyback on the current task/i);
    assert.ok(onboardColdText.includes('doc_list({})'));
    assert.ok(onboardColdText.includes('Suggested Cleanup List'));
    assert.ok(onboardColdText.includes('NEGATIVE_UNANCHORED'));

    assert.equal(session.stderr(), '');
    await session.close();
  }
});
