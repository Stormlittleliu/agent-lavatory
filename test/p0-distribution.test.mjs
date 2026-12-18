import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initLocalProject } from '../local-project.mjs';
import { computeFileAnchor } from '../freshness.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const LAUNCHER_PATH = join(REPO_ROOT, 'launcher.mjs');
const CLI_PATH = join(REPO_ROOT, 'cli.mjs');

const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };

async function makeTempDir(t, prefix = 'lavatory-p0-dist-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, REMOVE_OPTIONS));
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

function payloadOf(result) {
  if (result && result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  const text = result?.content?.[0]?.text;
  assert.equal(typeof text, 'string', `MCP tool result missing text content: ${JSON.stringify(result)}`);
  return JSON.parse(text);
}

async function openMcpSession(workDir, envOverrides = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [LAUNCHER_PATH],
    cwd: workDir,
    env: cleanEnv(envOverrides),
    stderr: 'pipe',
  });

  let stderr = '';
  transport.stderr?.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  const client = new Client({ name: 'lavatory-p0-distribution-tests', version: '0.8.0' });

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

  try {
    await client.connect(transport, { timeout: 20_000 });
  } catch (error) {
    await close();
    const details = stderr.trim();
    throw new Error(
      `Failed to connect to launcher: ${error instanceof Error ? error.message : String(error)}` +
        (details ? `\nServer stderr:\n${details}` : ''),
      { cause: error },
    );
  }

  return {
    client,
    transport,
    close,
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 30_000 });
      return payloadOf(result);
    },
    async callRaw(name, args = {}) {
      return client.callTool({ name, arguments: args }, undefined, { timeout: 30_000 });
    },
  };
}

function runCli(args, { cwd, env = {} } = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    env: cleanEnv(env),
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
}

test('P0-1: process docs stay contained with revision history across sessions', async (t) => {
  const base = await makeTempDir(t, 'lavatory-p0-1-');
  const workDir = join(base, 'work');
  await mkdir(workDir, { recursive: true });
  initLocalProject(workDir);

  const session1 = await openMcpSession(workDir);
  try {
    const saved = await session1.call('doc_save', {
      key: 'plan-db',
      title: 'DB Plan',
      source: 'p0-1-session-1',
      expected_version: 0,
      kind: 'plan',
      body: 'SQLite plan',
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.doc.version, 1);
  } finally {
    await session1.close();
  }

  const session2 = await openMcpSession(workDir);
  try {
    const saved = await session2.call('doc_save', {
      key: 'plan-db',
      title: 'DB Plan',
      source: 'p0-1-session-2',
      expected_version: 1,
      kind: 'plan',
      body: 'Postgres plan',
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.doc.version, 2);

    const active = await session2.call('doc_read', { key: 'plan-db' });
    assert.equal(active.ok, true);
    assert.equal(active.doc.version, 2);
    assert.equal(active.doc.status, 'active');
    assert.equal(active.doc.body, 'Postgres plan');

    const historical = await session2.call('doc_read', { key: 'plan-db', version: 1 });
    assert.equal(historical.ok, true);
    assert.equal(historical.doc.version, 1);
    assert.equal(historical.doc.status, 'superseded');
    assert.equal(historical.doc.body, 'SQLite plan');
  } finally {
    await session2.close();
  }

  const entries = await readdir(workDir);
  assert.equal(
    entries.some((name) => name.toLowerCase().endsWith('.md')),
    false,
    `unexpected markdown file in project root: ${entries.join(', ')}`,
  );
});

test('P0-2: cross-session takeover (3x), stale anchor, conflict rejection, project isolation', async (t) => {
  const base = await makeTempDir(t, 'lavatory-p0-2-');

  // Cross-session takeover three independent times.
  for (let i = 0; i < 3; i += 1) {
    const workDir = join(base, `takeover-${i}`);
    await mkdir(join(workDir, 'src'), { recursive: true });
    await writeFile(join(workDir, 'src', 'db.mjs'), 'export const db = "sqlite";\n', 'utf8');
    initLocalProject(workDir);
    const anchor = computeFileAnchor(workDir, 'src/db.mjs');
    assert.equal(anchor.type, 'file');
    assert.equal(anchor.path, 'src/db.mjs');

    const s1 = await openMcpSession(workDir);
    try {
      const saved = await s1.call('doc_save', {
        key: 'db-choice',
        title: 'DB Choice',
        source: `p0-2-${i}-s1`,
        expected_version: 0,
        kind: 'decision',
        body: 'Use SQLite',
        anchors: [anchor],
      });
      assert.equal(saved.ok, true);
      assert.equal(saved.doc.version, 1);
      assert.equal(saved.doc.anchors?.[0]?.path, 'src/db.mjs');
    } finally {
      await s1.close();
    }

    const s2 = await openMcpSession(workDir);
    try {
      const before = await s2.call('doc_read', { key: 'db-choice' });
      assert.equal(before.ok, true);
      assert.equal(before.doc.version, 1);
      assert.equal(before.doc.status, 'active');
      assert.equal(before.doc.body, 'Use SQLite');

      const saved = await s2.call('doc_save', {
        key: 'db-choice',
        title: 'DB Choice',
        source: `p0-2-${i}-s2`,
        expected_version: 1,
        kind: 'decision',
        body: 'Use PostgreSQL',
      });
      assert.equal(saved.ok, true);
      assert.equal(saved.doc.version, 2);
    } finally {
      await s2.close();
    }

    const s3 = await openMcpSession(workDir);
    try {
      const active = await s3.call('doc_read', { key: 'db-choice' });
      assert.equal(active.ok, true);
      assert.equal(active.doc.version, 2);
      assert.equal(active.doc.status, 'active');
      assert.equal(active.doc.body, 'Use PostgreSQL');

      const old = await s3.call('doc_read', { key: 'db-choice', version: 1 });
      assert.equal(old.ok, true);
      assert.equal(old.doc.version, 1);
      assert.equal(old.doc.status, 'superseded');
      assert.equal(old.doc.body, 'Use SQLite');
    } finally {
      await s3.close();
    }
  }

  // Stale anchor detection and concurrent conflict rejection.
  const conflictDir = join(base, 'conflict');
  await mkdir(join(conflictDir, 'src'), { recursive: true });
  await writeFile(join(conflictDir, 'src', 'db.mjs'), 'export const db = "sqlite";\n', 'utf8');
  initLocalProject(conflictDir);
  const conflictAnchor = computeFileAnchor(conflictDir, 'src/db.mjs');

  const s1 = await openMcpSession(conflictDir);
  try {
    const saved = await s1.call('doc_save', {
      key: 'db-choice',
      title: 'DB Choice',
      source: 'p0-2-conflict-s1',
      expected_version: 0,
      kind: 'decision',
      body: 'Use SQLite',
      anchors: [conflictAnchor],
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.doc.version, 1);
  } finally {
    await s1.close();
  }

  const s2 = await openMcpSession(conflictDir);
  try {
    const saved = await s2.call('doc_save', {
      key: 'db-choice',
      title: 'DB Choice',
      source: 'p0-2-conflict-s2',
      expected_version: 1,
      kind: 'decision',
      body: 'Use PostgreSQL',
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.doc.version, 2);
  } finally {
    await s2.close();
  }

  await writeFile(join(conflictDir, 'src', 'db.mjs'), 'export const db = "postgres";\n', 'utf8');

  const s4 = await openMcpSession(conflictDir);
  try {
    const read = await s4.call('doc_read', { key: 'db-choice' });
    assert.equal(read.ok, true);
    assert.equal(read.freshness.status, 'stale');
  } finally {
    await s4.close();
  }

  const sessionA = await openMcpSession(conflictDir);
  const sessionB = await openMcpSession(conflictDir);
  try {
    const updateA = await sessionA.call('doc_save', {
      key: 'db-choice',
      title: 'DB Choice',
      source: 'p0-2-conflict-sa',
      expected_version: 2,
      kind: 'decision',
      body: 'Use SQLite after review',
    });
    assert.equal(updateA.ok, true);
    assert.equal(updateA.doc.version, 3);

    const rawConflict = await sessionB.callRaw('doc_save', {
      key: 'db-choice',
      title: 'DB Choice',
      source: 'p0-2-conflict-sb',
      expected_version: 2,
      kind: 'decision',
      body: 'Use MySQL',
    });
    const conflict = payloadOf(rawConflict);
    assert.equal(rawConflict.isError, true);
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, 'VERSION_CONFLICT');
    assert.equal(conflict.current_version, 3);

    const active = await sessionB.call('doc_read', { key: 'db-choice' });
    assert.equal(active.ok, true);
    assert.equal(active.doc.version, 3);
    assert.equal(active.doc.status, 'active');
    assert.equal(active.doc.body, 'Use SQLite after review');
  } finally {
    await sessionA.close();
    await sessionB.close();
  }

  // Project isolation between sibling projects.
  const projA = join(base, 'isolation', 'projA');
  const projB = join(base, 'isolation', 'projB');
  await mkdir(projA, { recursive: true });
  await mkdir(projB, { recursive: true });
  initLocalProject(projA);
  initLocalProject(projB);

  const sessionProjA = await openMcpSession(projA);
  const sessionProjB = await openMcpSession(projB);
  try {
    const saveA = await sessionProjA.call('doc_save', {
      key: 'db-choice',
      title: 'DB Choice A',
      source: 'p0-2-projA',
      expected_version: 0,
      kind: 'decision',
      body: 'Project A chooses SQLite',
    });
    const saveB = await sessionProjB.call('doc_save', {
      key: 'db-choice',
      title: 'DB Choice B',
      source: 'p0-2-projB',
      expected_version: 0,
      kind: 'decision',
      body: 'Project B chooses PostgreSQL',
    });
    assert.equal(saveA.ok, true);
    assert.equal(saveB.ok, true);
    assert.notEqual(saveA.doc.id, saveB.doc.id);

    const readA = await sessionProjA.call('doc_read', { key: 'db-choice' });
    const readB = await sessionProjB.call('doc_read', { key: 'db-choice' });
    assert.equal(readA.ok, true);
    assert.equal(readB.ok, true);
    assert.equal(readA.doc.body, 'Project A chooses SQLite');
    assert.equal(readB.doc.body, 'Project B chooses PostgreSQL');
    assert.notEqual(readA.project, readB.project);

    const listA = await sessionProjA.call('doc_list', {});
    const listB = await sessionProjB.call('doc_list', {});
    assert.equal(listA.ok, true);
    assert.equal(listB.ok, true);
    assert.equal(listA.total, 1);
    assert.equal(listB.total, 1);
    assert.equal(listA.items[0]?.key, 'db-choice');
    assert.equal(listB.items[0]?.key, 'db-choice');
  } finally {
    await sessionProjA.close();
    await sessionProjB.close();
  }
});

test('P0-3: HANDOFF.md atomic refresh, failure warning, guide injection, clean clone', async (t) => {
  const base = await makeTempDir(t, 'lavatory-p0-3-');
  const workDir = join(base, 'work');
  await mkdir(workDir, { recursive: true });
  initLocalProject(workDir);

  const session = await openMcpSession(workDir);
  try {
    const saved = await session.call('doc_save', {
      key: 'active-doc',
      title: 'Active Doc',
      source: 'p0-3',
      expected_version: 0,
      kind: 'decision',
      body: 'Initial decision text',
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.doc.version, 1);

    const patched = await session.call('doc_patch', {
      key: 'active-doc',
      expected_version: 1,
      source: 'p0-3',
      old_text: 'Initial decision text',
      new_text: 'Patched decision text',
    });
    assert.equal(patched.ok, true);
    assert.equal(patched.version, 2);

    const oldSaved = await session.call('doc_save', {
      key: 'old-doc',
      title: 'Old Doc',
      source: 'p0-3',
      expected_version: 0,
      kind: 'note',
      body: 'Old archived content',
    });
    assert.equal(oldSaved.ok, true);
    assert.equal(oldSaved.doc.version, 1);

    const archived = await session.call('doc_archive', {
      key: 'old-doc',
      expected_version: 1,
    });
    assert.equal(archived.ok, true);
    assert.equal(archived.doc.status, 'archived');
  } finally {
    await session.close();
  }

  const handoffPath = join(workDir, '.lavatory', 'HANDOFF.md');
  const handoff = await readFile(handoffPath, 'utf8');
  assert.match(handoff, /READ-ONLY DERIVED SNAPSHOT/i);
  assert.ok(handoff.includes('active-doc@2'), 'HANDOFF.md must show active-doc@2');
  assert.ok(handoff.includes('Patched decision text'), 'HANDOFF.md must include patched content');
  assert.equal(handoff.includes('old-doc@'), false, 'archived old-doc must not be listed as active');
  assert.equal(handoff.includes('Old archived content'), false, 'archived old-doc body must not be listed');

  // CLI refresh rebuilds a deleted HANDOFF.md atomically.
  await rm(handoffPath, { force: true, maxRetries: 10, retryDelay: 100 });
  const refresh = runCli(['refresh', '--json'], { cwd: workDir });
  assert.equal(refresh.status, 0, refresh.stderr);
  const refreshJson = JSON.parse(refresh.stdout);
  assert.equal(refreshJson.ok, true);
  assert.ok(existsSync(handoffPath), 'refresh must rebuild .lavatory/HANDOFF.md');
  const rebuilt = await readFile(handoffPath, 'utf8');
  assert.ok(rebuilt.includes('active-doc@2'));

  // Failure isolation: a directory at HANDOFF.md must not fail doc_save.
  await rm(handoffPath, { force: true, maxRetries: 10, retryDelay: 100 });
  await mkdir(handoffPath, { recursive: true });
  try {
    const failureSession = await openMcpSession(workDir);
    try {
      const saved = await failureSession.call('doc_save', {
        key: 'active-doc',
        title: 'Active Doc',
        source: 'p0-3-failure',
        expected_version: 2,
        kind: 'decision',
        body: 'Patched decision text after handoff failure',
      });
      assert.equal(saved.ok, true);
      assert.equal(saved.doc.version, 3);
      assert.equal(saved.handoff_view?.refreshed, false);
      assert.equal(saved.handoff_view?.warning?.code, 'HANDOFF_VIEW_REFRESH_FAILED');

      const read = await failureSession.call('doc_read', { key: 'active-doc' });
      assert.equal(read.ok, true);
      assert.equal(read.doc.version, 3);
      assert.equal(read.doc.body, 'Patched decision text after handoff failure');
    } finally {
      await failureSession.close();
    }
  } finally {
    await rm(handoffPath, REMOVE_OPTIONS);
  }

  // Guide injection into README.md.
  const readmePath = join(workDir, 'README.md');
  await writeFile(readmePath, '# Existing\n', 'utf8');

  const initBefore = runCli(['init'], { cwd: workDir });
  assert.equal(initBefore.status, 0, initBefore.stderr);
  assert.equal(initBefore.stderr, '');
  const initBeforeJson = JSON.parse(initBefore.stdout);
  assert.equal(typeof initBeforeJson.guide_snippet, 'string');
  assert.ok(initBeforeJson.guide_snippet.includes('<!-- lavatory:guide:start -->'));
  assert.equal(await readFile(readmePath, 'utf8'), '# Existing\n');

  const guideFirst = runCli(['init', '--write-guide'], { cwd: workDir });
  assert.equal(guideFirst.status, 0, guideFirst.stderr);
  const guideFirstJson = JSON.parse(guideFirst.stdout);
  assert.equal(guideFirstJson.guide_written?.updated, true);
  const guideText = await readFile(readmePath, 'utf8');
  assert.ok(guideText.startsWith('# Existing\n'), 'README.md existing content must be preserved');
  assert.ok(guideText.includes('<!-- lavatory:guide:start -->'));
  assert.ok(guideText.includes('<!-- lavatory:guide:end -->'));

  const guideSecond = runCli(['init', '--write-guide'], { cwd: workDir });
  assert.equal(guideSecond.status, 0, guideSecond.stderr);
  const guideSecondJson = JSON.parse(guideSecond.stdout);
  assert.equal(guideSecondJson.guide_written?.updated, false);
  const finalReadme = await readFile(readmePath, 'utf8');
  assert.equal(finalReadme.split('<!-- lavatory:guide:start -->').length - 1, 1);
  assert.equal(finalReadme.split('<!-- lavatory:guide:end -->').length - 1, 1);
  assert.ok(finalReadme.startsWith('# Existing\n'));

  // Clean clone: empty dir with isolated LAVATORY_HOME reports archive mode and creates nothing.
  const cleanClone = join(base, 'clean-clone');
  const isolatedHome = join(base, 'isolated-home');
  await mkdir(cleanClone, { recursive: true });
  const doctor = runCli(['doctor', '--json'], {
    cwd: cleanClone,
    env: { LAVATORY_HOME: isolatedHome },
  });
  assert.equal(doctor.status, 0, doctor.stderr);
  const doctorJson = JSON.parse(doctor.stdout);
  assert.equal(doctorJson.mode, 'archive');
  assert.equal(doctorJson.docsDbExists, false);
  assert.equal(existsSync(join(cleanClone, '.lavatory')), false);
});

test('S5: backup/restore via export and .lavatory/.gitignore boundary', async (t) => {
  const base = await makeTempDir(t, 'lavatory-s5-');
  const workDir = join(base, 'work');
  await mkdir(workDir, { recursive: true });
  const local = initLocalProject(workDir);

  const ignoreText = await readFile(join(workDir, '.lavatory', '.gitignore'), 'utf8');
  assert.ok(ignoreText.includes('*'));
  assert.ok(ignoreText.split(/\r?\n/).includes('*'));

  const originalBody = '# Exported decision\n\nPersist across restore.\n';

  const saveSession = await openMcpSession(workDir);
  try {
    const saved = await saveSession.call('doc_save', {
      key: 'backup-doc',
      title: 'Backup Doc',
      source: 's5',
      expected_version: 0,
      kind: 'decision',
      body: originalBody,
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.doc.version, 1);
  } finally {
    await saveSession.close();
  }

  const gitProbe = spawnSync('git', ['--version'], {
    encoding: 'utf8',
    windowsHide: true,
    env: cleanEnv(),
  });
  if (!gitProbe.error && gitProbe.status === 0) {
    const gitInit = spawnSync('git', ['init'], {
      cwd: workDir,
      env: cleanEnv(),
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(gitInit.status, 0, gitInit.stderr || gitInit.stdout);
    const gitStatus = spawnSync('git', ['status', '--porcelain'], {
      cwd: workDir,
      env: cleanEnv(),
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(gitStatus.status, 0, gitStatus.stderr);
    const porcelain = gitStatus.stdout;
    assert.equal(porcelain.includes('.lavatory/local'), false, porcelain);
    assert.equal(porcelain.includes('docs.sqlite'), false, porcelain);
  }

  const exportDir = join(base, 'export-backup');
  const exportResult = runCli(['export', exportDir], { cwd: workDir });
  assert.equal(exportResult.status, 0, exportResult.stderr);

  const manifest = JSON.parse(await readFile(join(exportDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.project, local.project);
  assert.ok(Array.isArray(manifest.items));
  assert.equal(manifest.items.length, 1);
  const item = manifest.items[0];
  assert.equal(item.key, 'backup-doc');
  assert.equal(item.version, 1);
  assert.equal(item.status, 'active');
  assert.equal(typeof item.file, 'string');
  const exportedBytes = await readFile(join(exportDir, item.file));
  assert.equal(exportedBytes.toString('utf8'), originalBody);
  assert.equal(item.sha256, createHash('sha256').update(exportedBytes).digest('hex'));

  // Wipe local state, re-init via CLI, and restore from the export via MCP.
  await rm(join(workDir, '.lavatory'), REMOVE_OPTIONS);
  const reinit = runCli(['init'], { cwd: workDir });
  assert.equal(reinit.status, 0, reinit.stderr);
  const reinitJson = JSON.parse(reinit.stdout);
  assert.match(reinitJson.project, /^lav-[0-9a-f]{32}$/);

  const restoreSession = await openMcpSession(workDir);
  try {
    const restoreArgs = {
      key: item.key,
      title: item.title,
      body: exportedBytes.toString('utf8'),
      source: item.source,
      expected_version: 0,
      kind: item.kind,
    };
    if (Array.isArray(item.scopes)) restoreArgs.scopes = item.scopes;
    if (Array.isArray(item.anchors)) restoreArgs.anchors = item.anchors;
    if (item.polarity !== undefined) restoreArgs.polarity = item.polarity;
    if (item.recheck !== undefined) restoreArgs.recheck = item.recheck;

    const restored = await restoreSession.call('doc_save', restoreArgs);
    assert.equal(restored.ok, true);
    assert.equal(restored.doc.version, 1);

    const read = await restoreSession.call('doc_read', { key: item.key });
    assert.equal(read.ok, true);
    assert.equal(read.doc.body, originalBody);
  } finally {
    await restoreSession.close();
  }
});

test('P1-3: negative guide paths, malformed markers, and refresh --dir precedence', async (t) => {
  const base = await makeTempDir(t, 'lavatory-p1-3-');
  const workDir = join(base, 'work');
  await mkdir(workDir, { recursive: true });
  initLocalProject(workDir);

  for (const badPath of ['../escape.md', '.lavatory/bad.md', 'missing-dir/guide.md']) {
    const result = runCli(['init', '--write-guide', badPath], { cwd: workDir });
    assert.notEqual(result.status, 0, `expected non-zero exit for ${badPath}`);
    assert.ok(
      result.stderr.includes('GUIDE_PATH_INVALID'),
      `expected GUIDE_PATH_INVALID for ${badPath}, got: ${result.stderr}`,
    );
  }

  const readmePath = join(workDir, 'README.md');
  await writeFile(readmePath, '# Existing\n<!-- lavatory:guide:start -->\n', 'utf8');
  const malformed = runCli(['init', '--write-guide'], { cwd: workDir });
  assert.notEqual(malformed.status, 0);
  assert.ok(malformed.stderr.includes('GUIDE_MARKER_INVALID'), malformed.stderr);

  const projDir = join(base, 'proj');
  const otherDir = join(base, 'other');
  await mkdir(projDir, { recursive: true });
  await mkdir(otherDir, { recursive: true });
  initLocalProject(projDir);
  initLocalProject(otherDir);

  const session = await openMcpSession(projDir);
  try {
    const saved = await session.call('doc_save', {
      key: 'dir-precedence',
      title: 'Dir Precedence',
      source: 'p1-3',
      expected_version: 0,
      kind: 'decision',
      body: 'refresh must target projDir',
    });
    assert.equal(saved.ok, true);
  } finally {
    await session.close();
  }

  const projHandoff = join(projDir, '.lavatory', 'HANDOFF.md');
  const otherHandoff = join(otherDir, '.lavatory', 'HANDOFF.md');
  await rm(projHandoff, { force: true, maxRetries: 10, retryDelay: 100 });
  const refreshed = runCli(['refresh', '--dir', projDir, '--json'], {
    cwd: base,
    env: { LAVATORY_ROOT: otherDir },
  });
  assert.equal(refreshed.status, 0, refreshed.stderr);
  assert.ok(existsSync(projHandoff), 'refresh --dir must rebuild HANDOFF.md in the --dir project');
  assert.ok((await readFile(projHandoff, 'utf8')).includes('refresh must target projDir'));
  assert.equal(existsSync(otherHandoff), false, 'LAVATORY_ROOT must not override --dir');
});
