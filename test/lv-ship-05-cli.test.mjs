import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { initLocalProject } from '../src/core/local-project.mjs';
import { resolveProject } from '../src/core/project.mjs';
import { openStore } from '../src/core/store.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'cli.mjs');

function makeTempDir(t, prefix = 'lav-ship05-cli-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() =>
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );
  return dir;
}

function controlledEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  return Object.assign(env, extra);
}

function runCli(args, { cwd, env }) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
}

function saveDoc(store, key, fields = {}) {
  const result = store.doc_save({
    key,
    title: fields.title ?? `Title ${key}`,
    body: fields.body ?? `Body ${key}`,
    source: 'lv-ship-05-cli-test',
    expected_version: fields.expected_version ?? 0,
    ...(fields.kind !== undefined ? { kind: fields.kind } : {}),
    ...(fields.scopes !== undefined ? { scopes: fields.scopes } : {}),
  });
  assert.equal(result.ok, true, `doc_save(${key}) must succeed: ${JSON.stringify(result)}`);
  return result.doc;
}

function fileSnapshot(filePath) {
  if (!fs.existsSync(filePath)) {
    return { exists: false };
  }
  const stat = fs.statSync(filePath);
  const hash = createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  return {
    exists: true,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    hash,
  };
}

function assertDoctorShape(report) {
  for (const key of [
    'mode',
    'cwd',
    'root',
    'project',
    'dataDir',
    'docsDbExists',
    'residueDbExists',
    'captureRegistered',
    'activeEnvKeys',
    'state',
    'reason_code',
    'next_steps',
    'unverified',
    'legacyArchive',
  ]) {
    assert.equal(Object.hasOwn(report, key), true, `doctor report must include ${key}`);
  }
  assert.ok(Array.isArray(report.next_steps));
  assert.ok(report.next_steps.every((step) => typeof step === 'string' && step.length > 0));
  assert.ok(Array.isArray(report.unverified));
  assert.ok(report.unverified.every((item) => typeof item === 'string' && item.length > 0));
  assert.ok(
    report.unverified.some((item) => /mcp/i.test(item)),
    'unverified must mention live MCP process attachment',
  );
  assert.ok(
    report.unverified.some((item) => /hook/i.test(item)),
    'unverified must mention live hook execution',
  );
  for (const key of ['dataDir', 'project', 'docsDbExists', 'docCount']) {
    assert.equal(
      Object.hasOwn(report.legacyArchive, key),
      true,
      `legacyArchive must include ${key}`,
    );
  }
}

function setupListFixture(t) {
  const root = makeTempDir(t, 'lav-ship05-list-');
  const workDir = path.join(root, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  const local = initLocalProject(workDir);
  const store = openStore({ project: local.project, dataDir: local.dataDir });
  try {
    saveDoc(store, 'session-link', {
      title: 'Session linkage',
      body: 'Use parent_session_id to group child sessions.',
      kind: 'note',
      scopes: ['core'],
    });
    saveDoc(store, 'session-link', {
      title: 'Session linkage',
      body: 'Use parent_session_id to group child sessions cleanly.',
      expected_version: 1,
      kind: 'note',
      scopes: ['core'],
    });
    saveDoc(store, 'deploy-cn', {
      title: '部署手册',
      body: '发布前检查迁移脚本与回滚步骤。',
      kind: 'decision',
      scopes: ['deploy'],
    });
    saveDoc(store, 'deploy-en', {
      title: 'Deployment Checklist',
      body: 'Run smoke tests after release.',
      kind: 'plan',
      scopes: ['deploy'],
    });
    saveDoc(store, 'page-a', {
      title: 'Page A',
      body: 'alpha_needle one',
      kind: 'note',
      scopes: ['page'],
    });
    saveDoc(store, 'page-b', {
      title: 'Page B',
      body: 'alpha_needle two',
      kind: 'note',
      scopes: ['page'],
    });
    saveDoc(store, 'page-c', {
      title: 'Page C',
      body: 'alpha_needle three',
      kind: 'note',
      scopes: ['page'],
    });
    saveDoc(store, 'active-match', {
      title: 'Active Match',
      body: 'ARCHIVE_ONLY_TOKEN active copy',
      kind: 'note',
    });
    saveDoc(store, 'archived-match', {
      title: 'Archived Match',
      body: 'ARCHIVE_ONLY_TOKEN archived copy',
      kind: 'note',
    });
    const archived = store.doc_archive({ key: 'archived-match', expected_version: 1 });
    assert.equal(archived.ok, true);
  } finally {
    store.close();
  }
  const env = controlledEnv({ LAVATORY_HOME: path.join(root, 'isolated-home') });
  return { root, workDir, local, env };
}

test('lavatory list CLI supports query, kind, scope, pagination, zero-match, archive isolation, and match semantics', (t) => {
  const { workDir, local, env } = setupListFixture(t);

  const queryBare = runCli(['list', '--query', 'parent_session_id'], { cwd: workDir, env });
  assert.equal(queryBare.status, 0, queryBare.stderr);
  assert.equal(queryBare.stderr, '');
  const bareItems = JSON.parse(queryBare.stdout);
  assert.ok(Array.isArray(bareItems));
  assert.equal(bareItems.length, 1);
  assert.equal(bareItems[0].key, 'session-link');
  assert.deepEqual(bareItems[0].match, {
    fields: ['body'],
    source: 'session-link@2',
    snippet: 'Use parent_session_id to group child sessions cleanly.',
  });
  assert.equal(Object.hasOwn(bareItems[0], 'body'), false);
  assert.equal(Object.hasOwn(bareItems[0], 'anchors'), false);

  const queryJson = runCli(['list', '--query', 'parent_session_id', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(queryJson.status, 0, queryJson.stderr);
  assert.equal(queryJson.stderr, '');
  const queryPayload = JSON.parse(queryJson.stdout);
  assert.equal(queryPayload.ok, true);
  assert.equal(queryPayload.project, local.project);
  assert.equal(queryPayload.total, 1);
  assert.equal(queryPayload.items.length, 1);
  assert.equal(queryPayload.items[0].key, 'session-link');
  assert.equal(queryPayload.items[0].match.source, 'session-link@2');
  assert.equal(queryPayload.archived_count, 1);
  assert.deepEqual(queryPayload.archived_keys, ['archived-match']);

  const queryEqualsJson = runCli(['list', '--query=parent_session_id', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(queryEqualsJson.status, 0, queryEqualsJson.stderr);
  assert.equal(JSON.parse(queryEqualsJson.stdout).total, 1);

  const chineseTitleJson = runCli(['list', '--query', '部署', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(chineseTitleJson.status, 0, chineseTitleJson.stderr);
  const chineseTitle = JSON.parse(chineseTitleJson.stdout);
  assert.equal(chineseTitle.total, 1);
  assert.equal(chineseTitle.items[0].key, 'deploy-cn');
  assert.deepEqual(chineseTitle.items[0].match, {
    fields: ['title'],
    source: 'deploy-cn@1',
    snippet: '部署手册',
  });

  const chineseBodyBare = runCli(['list', '--query', '迁移脚本'], {
    cwd: workDir,
    env,
  });
  assert.equal(chineseBodyBare.status, 0, chineseBodyBare.stderr);
  const chineseBodyItems = JSON.parse(chineseBodyBare.stdout);
  assert.equal(chineseBodyItems.length, 1);
  assert.equal(chineseBodyItems[0].key, 'deploy-cn');
  assert.deepEqual(chineseBodyItems[0].match.fields, ['body']);
  assert.ok(chineseBodyItems[0].match.snippet.includes('迁移脚本'));

  const byKindJson = runCli(['list', '--kind', 'decision', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(byKindJson.status, 0, byKindJson.stderr);
  const byKind = JSON.parse(byKindJson.stdout);
  assert.equal(byKind.ok, true);
  assert.equal(byKind.total, 1);
  assert.deepEqual(byKind.items.map((item) => item.key), ['deploy-cn']);
  assert.equal(Object.hasOwn(byKind.items[0], 'match'), false);

  const byScopeBare = runCli(['list', '--scope', 'deploy'], { cwd: workDir, env });
  assert.equal(byScopeBare.status, 0, byScopeBare.stderr);
  const byScopeItems = JSON.parse(byScopeBare.stdout);
  assert.deepEqual(byScopeItems.map((item) => item.key), ['deploy-cn', 'deploy-en']);
  for (const item of byScopeItems) {
    assert.equal(Object.hasOwn(item, 'match'), false);
  }

  const pageJson = runCli(['list', '--limit=2', '--offset=1', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(pageJson.status, 0, pageJson.stderr);
  const page = JSON.parse(pageJson.stdout);
  assert.equal(page.ok, true);
  assert.equal(page.total, 7);
  assert.deepEqual(page.items.map((item) => item.key), ['deploy-cn', 'deploy-en']);
  assert.equal(page.archived_count, 1);
  assert.deepEqual(page.archived_keys, ['archived-match']);
  for (const item of page.items) {
    assert.equal(Object.hasOwn(item, 'match'), false);
  }

  const pageBare = runCli(['list', '--limit', '2', '--offset', '1'], {
    cwd: workDir,
    env,
  });
  assert.equal(pageBare.status, 0, pageBare.stderr);
  assert.deepEqual(
    JSON.parse(pageBare.stdout).map((item) => item.key),
    ['deploy-cn', 'deploy-en'],
  );

  const allJson = runCli(['list', '--json'], { cwd: workDir, env });
  assert.equal(allJson.status, 0, allJson.stderr);
  const all = JSON.parse(allJson.stdout);
  assert.equal(all.ok, true);
  assert.equal(all.project, local.project);
  assert.equal(all.total, 7);
  assert.equal(all.items.length, 7);
  assert.equal(all.archived_count, 1);
  assert.deepEqual(all.archived_keys, ['archived-match']);
  for (const item of all.items) {
    assert.equal(Object.hasOwn(item, 'match'), false, `${item.key} must omit match without query`);
  }

  const zeroJson = runCli(['list', '--query', '__no_such_term__', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(zeroJson.status, 0, zeroJson.stderr);
  const zero = JSON.parse(zeroJson.stdout);
  assert.equal(zero.ok, true);
  assert.equal(zero.total, 0);
  assert.deepEqual(zero.items, []);
  assert.equal(zero.archived_count, 1);
  assert.deepEqual(zero.archived_keys, ['archived-match']);

  const zeroBare = runCli(['list', '--query', '__no_such_term__'], {
    cwd: workDir,
    env,
  });
  assert.equal(zeroBare.status, 0, zeroBare.stderr);
  assert.deepEqual(JSON.parse(zeroBare.stdout), []);

  const archiveIsolatedJson = runCli(['list', '--query', 'ARCHIVE_ONLY_TOKEN', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(archiveIsolatedJson.status, 0, archiveIsolatedJson.stderr);
  const archiveIsolated = JSON.parse(archiveIsolatedJson.stdout);
  assert.equal(archiveIsolated.total, 1);
  assert.deepEqual(archiveIsolated.items.map((item) => item.key), ['active-match']);
  assert.equal(archiveIsolated.items.some((item) => item.key === 'archived-match'), false);
  assert.equal(archiveIsolated.items[0].match.source, 'active-match@1');
  assert.equal(archiveIsolated.archived_count, 1);
  assert.deepEqual(archiveIsolated.archived_keys, ['archived-match']);

  const archiveIsolatedBare = runCli(['list', '--query', 'ARCHIVE_ONLY_TOKEN'], {
    cwd: workDir,
    env,
  });
  assert.equal(archiveIsolatedBare.status, 0, archiveIsolatedBare.stderr);
  const archiveIsolatedItems = JSON.parse(archiveIsolatedBare.stdout);
  assert.deepEqual(archiveIsolatedItems.map((item) => item.key), ['active-match']);
  assert.equal(archiveIsolatedItems[0].match.source, 'active-match@1');

  for (const args of [
    ['list', '--bogus'],
    ['list', '--query'],
    ['list', '--limit', '0'],
    ['list', '--limit=nope'],
    ['list', '--limit', '101'],
    ['list', '--offset=-1'],
    ['list', '--limit', '1', '--limit', '2'],
  ]) {
    const bad = runCli(args, { cwd: workDir, env });
    assert.equal(bad.status, 1, `${args.join(' ')} must fail`);
    assert.match(bad.stderr, /USAGE/, `${args.join(' ')} must report USAGE`);
  }
  const badJson = runCli(['list', '--bogus', '--json'], { cwd: workDir, env });
  assert.equal(badJson.status, 1);
  const badPayload = JSON.parse(badJson.stdout);
  assert.equal(badPayload.ok, false);
  assert.equal(badPayload.code, 'USAGE');
});

test('lavatory list returns all >100 active docs in bare and --json modes while explicit pagination stays single-page', (t) => {
  const root = makeTempDir(t, 'lav-ship05-list-full-');
  const workDir = path.join(root, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  const local = initLocalProject(workDir);
  const store = openStore({ project: local.project, dataDir: local.dataDir });
  try {
    for (let i = 0; i < 105; i += 1) {
      const key = `bulk-${String(i).padStart(3, '0')}`;
      saveDoc(store, key, {
        title: `Bulk ${i}`,
        body: `Bulk body ${i}`,
        kind: i >= 103 ? 'decision' : 'note',
        scopes: ['bulk'],
      });
    }
  } finally {
    store.close();
  }
  const env = controlledEnv({ LAVATORY_HOME: path.join(root, 'isolated-home') });
  const allKeys = Array.from({ length: 105 }, (_, i) => `bulk-${String(i).padStart(3, '0')}`);
  const noteKeys = allKeys.slice(0, 103);

  const bare = runCli(['list'], { cwd: workDir, env });
  assert.equal(bare.status, 0, bare.stderr);
  assert.equal(bare.stderr, '');
  const bareItems = JSON.parse(bare.stdout);
  assert.equal(bareItems.length, 105);
  assert.deepEqual(bareItems.map((item) => item.key), allKeys);
  assert.equal(new Set(bareItems.map((item) => item.key)).size, 105);

  const allJson = runCli(['list', '--json'], { cwd: workDir, env });
  assert.equal(allJson.status, 0, allJson.stderr);
  assert.equal(allJson.stderr, '');
  const allPayload = JSON.parse(allJson.stdout);
  assert.equal(allPayload.ok, true);
  assert.equal(allPayload.project, local.project);
  assert.equal(allPayload.total, 105);
  assert.equal(allPayload.items.length, 105);
  assert.deepEqual(allPayload.items.map((item) => item.key), allKeys);
  assert.equal(new Set(allPayload.items.map((item) => item.key)).size, 105);
  assert.equal(allPayload.archived_count, 0);
  assert.deepEqual(allPayload.archived_keys, []);

  const noteJson = runCli(['list', '--kind', 'note', '--json'], { cwd: workDir, env });
  assert.equal(noteJson.status, 0, noteJson.stderr);
  const notePayload = JSON.parse(noteJson.stdout);
  assert.equal(notePayload.total, 103);
  assert.equal(notePayload.items.length, 103);
  assert.deepEqual(notePayload.items.map((item) => item.key), noteKeys);
  assert.equal(notePayload.archived_count, 0);
  assert.deepEqual(notePayload.archived_keys, []);

  const noteBare = runCli(['list', '--kind', 'note'], { cwd: workDir, env });
  assert.equal(noteBare.status, 0, noteBare.stderr);
  assert.deepEqual(
    JSON.parse(noteBare.stdout).map((item) => item.key),
    noteKeys,
  );

  const decisionJson = runCli(['list', '--kind', 'decision', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(decisionJson.status, 0, decisionJson.stderr);
  const decisionPayload = JSON.parse(decisionJson.stdout);
  assert.equal(decisionPayload.total, 2);
  assert.deepEqual(
    decisionPayload.items.map((item) => item.key),
    ['bulk-103', 'bulk-104'],
  );

  const scopeJson = runCli(['list', '--scope', 'bulk', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(scopeJson.status, 0, scopeJson.stderr);
  const scopePayload = JSON.parse(scopeJson.stdout);
  assert.equal(scopePayload.total, 105);
  assert.deepEqual(scopePayload.items.map((item) => item.key), allKeys);

  const pageJson = runCli(['list', '--limit', '10', '--offset', '95', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(pageJson.status, 0, pageJson.stderr);
  const pagePayload = JSON.parse(pageJson.stdout);
  assert.equal(pagePayload.ok, true);
  assert.equal(pagePayload.total, 105);
  assert.deepEqual(pagePayload.items.map((item) => item.key), allKeys.slice(95));
  assert.equal(pagePayload.archived_count, 0);
  assert.deepEqual(pagePayload.archived_keys, []);

  const pageBare = runCli(['list', '--limit', '10', '--offset', '95'], {
    cwd: workDir,
    env,
  });
  assert.equal(pageBare.status, 0, pageBare.stderr);
  assert.deepEqual(
    JSON.parse(pageBare.stdout).map((item) => item.key),
    allKeys.slice(95),
  );

  const limitOnly = runCli(['list', '--limit', '5', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(limitOnly.status, 0, limitOnly.stderr);
  const limitOnlyPayload = JSON.parse(limitOnly.stdout);
  assert.equal(limitOnlyPayload.total, 105);
  assert.deepEqual(limitOnlyPayload.items.map((item) => item.key), allKeys.slice(0, 5));

  const filteredPage = runCli(
    ['list', '--kind', 'note', '--limit', '5', '--offset', '100', '--json'],
    { cwd: workDir, env },
  );
  assert.equal(filteredPage.status, 0, filteredPage.stderr);
  const filteredPagePayload = JSON.parse(filteredPage.stdout);
  assert.equal(filteredPagePayload.total, 103);
  assert.deepEqual(
    filteredPagePayload.items.map((item) => item.key),
    noteKeys.slice(100),
  );
});

test('lavatory doctor --json classifies uninitialized and legacy_only without creating files or local .lavatory', (t) => {
  const root = makeTempDir(t, 'lav-ship05-doctor-uninit-');
  const workDir = path.join(root, 'work');
  fs.mkdirSync(path.join(workDir, '.git'), { recursive: true });
  const isolatedHome = path.join(root, 'isolated-home');
  const env = controlledEnv({ LAVATORY_HOME: isolatedHome });
  const beforeEntries = fs.readdirSync(workDir).sort();

  const uninitializedRes = runCli(['doctor', '--json'], { cwd: workDir, env });
  assert.equal(uninitializedRes.status, 0, uninitializedRes.stderr);
  assert.equal(uninitializedRes.stderr, '');
  const uninitialized = JSON.parse(uninitializedRes.stdout);
  assertDoctorShape(uninitialized);
  assert.equal(uninitialized.mode, 'archive');
  assert.equal(uninitialized.state, 'uninitialized');
  assert.equal(uninitialized.reason_code, 'NO_LAVATORY_FOUND');
  assert.equal(uninitialized.root, null);
  assert.equal(uninitialized.project, resolveProject({ cwd: workDir, env: {} }));
  assert.equal(uninitialized.dataDir, path.normalize(isolatedHome));
  assert.equal(uninitialized.docsDbExists, false);
  assert.equal(uninitialized.residueDbExists, false);
  assert.equal(uninitialized.captureRegistered, false);
  assert.deepEqual(uninitialized.legacyArchive, {
    dataDir: path.normalize(isolatedHome),
    project: resolveProject({ cwd: workDir, env: {} }),
    docsDbExists: false,
    docCount: 0,
  });
  assert.equal(fs.existsSync(path.join(workDir, '.lavatory')), false);
  assert.equal(fs.existsSync(isolatedHome), false);
  assert.deepEqual(fs.readdirSync(workDir).sort(), beforeEntries);

  const legacyHome = path.join(root, 'legacy-home');
  const legacyProject = resolveProject({ cwd: workDir, env: {} });
  const legacyStore = openStore({ project: legacyProject, dataDir: legacyHome });
  try {
    saveDoc(legacyStore, 'legacy-only-doc', {
      title: 'Legacy Only',
      body: 'Stored in the archive database.',
      kind: 'note',
    });
  } finally {
    legacyStore.close();
  }
  const legacyBefore = fs.readdirSync(legacyHome).sort();
  const envLegacy = controlledEnv({ LAVATORY_HOME: legacyHome });

  const legacyRes = runCli(['doctor', '--json'], { cwd: workDir, env: envLegacy });
  assert.equal(legacyRes.status, 0, legacyRes.stderr);
  assert.equal(legacyRes.stderr, '');
  const legacy = JSON.parse(legacyRes.stdout);
  assertDoctorShape(legacy);
  assert.equal(legacy.mode, 'archive');
  assert.equal(legacy.state, 'legacy_only');
  assert.equal(legacy.reason_code, 'LEGACY_ARCHIVE_DETECTED');
  assert.equal(legacy.root, null);
  assert.equal(legacy.project, legacyProject);
  assert.equal(legacy.dataDir, path.normalize(legacyHome));
  assert.equal(legacy.docsDbExists, true);
  assert.equal(legacy.legacyArchive.dataDir, path.normalize(legacyHome));
  assert.equal(legacy.legacyArchive.project, legacyProject);
  assert.equal(legacy.legacyArchive.docsDbExists, true);
  assert.equal(legacy.legacyArchive.docCount, 1);
  assert.equal(fs.existsSync(path.join(workDir, '.lavatory')), false);
  assert.deepEqual(fs.readdirSync(workDir).sort(), beforeEntries);
  assert.deepEqual(fs.readdirSync(legacyHome).sort(), legacyBefore);
});

test('lavatory doctor --json reports healthy, dual_store_conflict, and PROJECT_ID_MISMATCH error read-only', (t) => {
  const root = makeTempDir(t, 'lav-ship05-doctor-local-');

  const healthyRoot = path.join(root, 'healthy');
  fs.mkdirSync(healthyRoot, { recursive: true });
  const healthyLocal = initLocalProject(healthyRoot);
  const healthyStore = openStore({
    project: healthyLocal.project,
    dataDir: healthyLocal.dataDir,
  });
  try {
    saveDoc(healthyStore, 'healthy-doc', {
      title: 'Healthy Doc',
      body: 'Matching project ID content.',
      kind: 'note',
    });
  } finally {
    healthyStore.close();
  }
  const healthyDbPath = path.join(healthyLocal.dataDir, 'docs.sqlite');
  const healthyDbBefore = fileSnapshot(healthyDbPath);
  const healthyHome = path.join(root, 'healthy-home');
  const envHealthy = controlledEnv({ LAVATORY_HOME: healthyHome });

  const healthyRes = runCli(['doctor', '--json'], { cwd: healthyRoot, env: envHealthy });
  assert.equal(healthyRes.status, 0, healthyRes.stderr);
  assert.equal(healthyRes.stderr, '');
  const healthy = JSON.parse(healthyRes.stdout);
  assertDoctorShape(healthy);
  assert.equal(healthy.mode, 'local');
  assert.equal(healthy.state, 'healthy');
  assert.equal(healthy.reason_code, 'LOCAL_HEALTHY');
  assert.equal(healthy.root, healthyLocal.root);
  assert.equal(healthy.project, healthyLocal.project);
  assert.equal(healthy.dataDir, healthyLocal.dataDir);
  assert.equal(healthy.docsDbExists, true);
  assert.equal(healthy.captureRegistered, false);
  assert.equal(healthy.legacyArchive.dataDir, path.normalize(healthyHome));
  assert.equal(healthy.legacyArchive.project, resolveProject({ cwd: healthyLocal.root, env: {} }));
  assert.equal(healthy.legacyArchive.docsDbExists, false);
  assert.equal(healthy.legacyArchive.docCount, 0);
  assert.equal(fs.existsSync(healthyHome), false);
  assert.deepEqual(fileSnapshot(healthyDbPath), healthyDbBefore);

  const healthyTextRes = runCli(['doctor'], { cwd: healthyRoot, env: envHealthy });
  assert.equal(healthyTextRes.status, 0, healthyTextRes.stderr);
  assert.match(healthyTextRes.stdout, /^mode: local/m);
  assert.match(healthyTextRes.stdout, /^state: healthy$/m);
  assert.match(healthyTextRes.stdout, /^reason_code: LOCAL_HEALTHY$/m);
  assert.match(healthyTextRes.stdout, /^next_steps: /m);
  assert.match(healthyTextRes.stdout, /^unverified: /m);

  const dualRoot = path.join(root, 'dual');
  fs.mkdirSync(dualRoot, { recursive: true });
  const dualLocal = initLocalProject(dualRoot);
  const dualStore = openStore({ project: dualLocal.project, dataDir: dualLocal.dataDir });
  try {
    saveDoc(dualStore, 'dual-local-doc', {
      title: 'Dual Local',
      body: 'Local copy.',
      kind: 'note',
    });
  } finally {
    dualStore.close();
  }
  const dualLegacyProject = resolveProject({ cwd: dualLocal.root, env: {} });
  const dualHome = path.join(root, 'dual-home');
  const dualLegacyStore = openStore({ project: dualLegacyProject, dataDir: dualHome });
  try {
    saveDoc(dualLegacyStore, 'dual-legacy-doc', {
      title: 'Dual Legacy',
      body: 'Legacy archive copy.',
      kind: 'note',
    });
  } finally {
    dualLegacyStore.close();
  }
  const dualRes = runCli(['doctor', '--json'], {
    cwd: dualRoot,
    env: controlledEnv({ LAVATORY_HOME: dualHome }),
  });
  assert.equal(dualRes.status, 0, dualRes.stderr);
  assert.equal(dualRes.stderr, '');
  const dual = JSON.parse(dualRes.stdout);
  assertDoctorShape(dual);
  assert.equal(dual.mode, 'local');
  assert.equal(dual.state, 'dual_store_conflict');
  assert.equal(dual.reason_code, 'DUAL_STORE_CONFLICT');
  assert.equal(dual.root, dualLocal.root);
  assert.equal(dual.project, dualLocal.project);
  assert.equal(dual.docsDbExists, true);
  assert.equal(dual.legacyArchive.dataDir, path.normalize(dualHome));
  assert.equal(dual.legacyArchive.project, dualLegacyProject);
  assert.equal(dual.legacyArchive.docsDbExists, true);
  assert.equal(dual.legacyArchive.docCount, 1);

  const mismatchRoot = path.join(root, 'mismatch');
  fs.mkdirSync(mismatchRoot, { recursive: true });
  const mismatchLocal = initLocalProject(mismatchRoot);
  const mismatchStore = openStore({
    project: mismatchLocal.project,
    dataDir: mismatchLocal.dataDir,
  });
  try {
    saveDoc(mismatchStore, 'mismatch-doc', {
      title: 'Mismatch Doc',
      body: 'Rows belong to another project ID.',
      kind: 'note',
    });
  } finally {
    mismatchStore.close();
  }
  const mismatchDbPath = path.join(mismatchLocal.dataDir, 'docs.sqlite');
  const db = new DatabaseSync(mismatchDbPath);
  try {
    db.prepare('UPDATE docs SET project = ? WHERE project = ?').run(
      'lav-00000000000000000000000000000000',
      mismatchLocal.project,
    );
  } finally {
    db.close();
  }
  const mismatchDbBefore = fileSnapshot(mismatchDbPath);
  const mismatchHome = path.join(root, 'mismatch-home');
  const mismatchRes = runCli(['doctor', '--json'], {
    cwd: mismatchRoot,
    env: controlledEnv({ LAVATORY_HOME: mismatchHome }),
  });
  assert.equal(mismatchRes.status, 0, mismatchRes.stderr);
  assert.equal(mismatchRes.stderr, '');
  const mismatch = JSON.parse(mismatchRes.stdout);
  assertDoctorShape(mismatch);
  assert.equal(mismatch.mode, 'local');
  assert.equal(mismatch.root, mismatchLocal.root);
  assert.equal(mismatch.project, mismatchLocal.project);
  assert.equal(mismatch.docsDbExists, true);
  assert.equal(mismatch.state, 'error');
  assert.equal(mismatch.reason_code, 'PROJECT_ID_MISMATCH');
  assert.notEqual(mismatch.state, 'healthy');
  assert.equal(fs.existsSync(mismatchHome), false);
  assert.deepEqual(fileSnapshot(mismatchDbPath), mismatchDbBefore);

  const corruptRoot = path.join(root, 'corrupt');
  fs.mkdirSync(corruptRoot, { recursive: true });
  const corruptLocal = initLocalProject(corruptRoot);
  const corruptDbPath = path.join(corruptLocal.dataDir, 'docs.sqlite');
  fs.writeFileSync(corruptDbPath, 'this is not a sqlite database', 'utf8');
  const corruptBefore = fileSnapshot(corruptDbPath);
  const corruptRes = runCli(['doctor', '--json'], {
    cwd: corruptRoot,
    env: controlledEnv({ LAVATORY_HOME: path.join(root, 'corrupt-home') }),
  });
  assert.equal(corruptRes.status, 0, corruptRes.stderr);
  const corrupt = JSON.parse(corruptRes.stdout);
  assertDoctorShape(corrupt);
  assert.equal(corrupt.state, 'error');
  assert.equal(corrupt.reason_code, 'DOCS_DB_CORRUPT');
  assert.deepEqual(fileSnapshot(corruptDbPath), corruptBefore);
});

test('lavatory doctor --json distinguishes LOCAL_INITIALIZED_EMPTY from DOCS_DB_MISSING_WITH_SNAPSHOT', (t) => {
  const root = makeTempDir(t, 'lav-ship05-doctor-snapshot-');

  const emptyRoot = path.join(root, 'empty');
  fs.mkdirSync(emptyRoot, { recursive: true });
  const emptyLocal = initLocalProject(emptyRoot);
  const emptyDocsPath = path.join(emptyLocal.dataDir, 'docs.sqlite');
  const emptyEnv = controlledEnv({ LAVATORY_HOME: path.join(root, 'empty-home') });
  assert.equal(fs.existsSync(emptyDocsPath), false);

  const emptyRes = runCli(['doctor', '--json'], { cwd: emptyRoot, env: emptyEnv });
  assert.equal(emptyRes.status, 0, emptyRes.stderr);
  assert.equal(emptyRes.stderr, '');
  const empty = JSON.parse(emptyRes.stdout);
  assertDoctorShape(empty);
  assert.equal(empty.mode, 'local');
  assert.equal(empty.state, 'healthy');
  assert.equal(empty.reason_code, 'LOCAL_INITIALIZED_EMPTY');
  assert.equal(empty.root, emptyLocal.root);
  assert.equal(empty.project, emptyLocal.project);
  assert.equal(empty.dataDir, emptyLocal.dataDir);
  assert.equal(empty.docsDbExists, false);
  assert.equal(
    (empty.warnings ?? []).some((warning) => warning.code === 'DOCS_DB_MISSING_WITH_SNAPSHOT'),
    false,
  );
  assert.equal(fs.existsSync(emptyDocsPath), false);

  const emptyTextRes = runCli(['doctor'], { cwd: emptyRoot, env: emptyEnv });
  assert.equal(emptyTextRes.status, 0, emptyTextRes.stderr);
  assert.match(emptyTextRes.stdout, /^state: healthy$/m);
  assert.match(emptyTextRes.stdout, /^reason_code: LOCAL_INITIALIZED_EMPTY$/m);
  assert.equal(fs.existsSync(emptyDocsPath), false);

  const emptySnapshotRoot = path.join(root, 'empty-snapshot');
  fs.mkdirSync(emptySnapshotRoot, { recursive: true });
  initLocalProject(emptySnapshotRoot);
  const emptySnapshotPath = path.join(emptySnapshotRoot, '.lavatory', 'HANDOFF.md');
  fs.writeFileSync(
    emptySnapshotPath,
    [
      '# Lavatory Handoff View',
      '',
      '## Active Handoff & Decision Excerpts',
      '',
      '_No active handoff or decision documents._',
      '',
      '## Active Documents Index',
      '',
      '_No active documents._',
      '',
    ].join('\n'),
    'utf8',
  );
  const emptySnapshotRes = runCli(['doctor', '--json'], {
    cwd: emptySnapshotRoot,
    env: controlledEnv({ LAVATORY_HOME: path.join(root, 'empty-snapshot-home') }),
  });
  assert.equal(emptySnapshotRes.status, 0, emptySnapshotRes.stderr);
  assert.equal(emptySnapshotRes.stderr, '');
  const emptySnapshot = JSON.parse(emptySnapshotRes.stdout);
  assertDoctorShape(emptySnapshot);
  assert.equal(emptySnapshot.state, 'healthy');
  assert.equal(emptySnapshot.reason_code, 'LOCAL_INITIALIZED_EMPTY');
  assert.equal(emptySnapshot.docsDbExists, false);
  assert.equal(
    (emptySnapshot.warnings ?? []).some(
      (warning) => warning.code === 'DOCS_DB_MISSING_WITH_SNAPSHOT',
    ),
    false,
  );

  const populatedRoot = path.join(root, 'populated');
  fs.mkdirSync(populatedRoot, { recursive: true });
  const populatedLocal = initLocalProject(populatedRoot);
  const populatedDocsPath = path.join(populatedLocal.dataDir, 'docs.sqlite');
  const populatedHandoffPath = path.join(populatedRoot, '.lavatory', 'HANDOFF.md');
  const populatedSnapshot = [
    '# Lavatory Handoff View',
    '',
    '## Active Handoff & Decision Excerpts',
    '',
    '### prior-handoff@2 (handoff)',
    '',
    'Prior handoff excerpt.',
    '',
    '## Active Documents Index',
    '',
    '_Showing 2 active doc(s)._',
    '',
    '| key@version | kind | polarity | freshness_status | scopes | summary | headings |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| prior-handoff@2 | handoff | none | fresh | none | Prior handoff | none |',
    '| prior-decision@1 | decision | none | fresh | none | Prior decision | none |',
    '',
  ].join('\n');
  fs.writeFileSync(populatedHandoffPath, populatedSnapshot, 'utf8');
  const populatedEnv = controlledEnv({ LAVATORY_HOME: path.join(root, 'populated-home') });
  assert.equal(fs.existsSync(populatedDocsPath), false);

  const populatedRes = runCli(['doctor', '--json'], {
    cwd: populatedRoot,
    env: populatedEnv,
  });
  assert.equal(populatedRes.status, 0, populatedRes.stderr);
  assert.equal(populatedRes.stderr, '');
  const populated = JSON.parse(populatedRes.stdout);
  assertDoctorShape(populated);
  assert.equal(populated.mode, 'local');
  assert.equal(populated.state, 'error');
  assert.equal(populated.reason_code, 'DOCS_DB_MISSING_WITH_SNAPSHOT');
  assert.equal(populated.root, populatedLocal.root);
  assert.equal(populated.project, populatedLocal.project);
  assert.equal(populated.dataDir, populatedLocal.dataDir);
  assert.equal(populated.docsDbExists, false);
  assert.ok(Array.isArray(populated.warnings));
  assert.equal(populated.warnings.length, 1);
  assert.deepEqual(populated.warnings[0], {
    code: 'DOCS_DB_MISSING_WITH_SNAPSHOT',
    message:
      'Local .lavatory/HANDOFF.md references prior active documents, but .lavatory/local/docs.sqlite is missing.',
  });
  assert.ok(
    populated.next_steps.some((step) => /backup|export/i.test(step)),
    'next_steps must advise verifying backups or exports',
  );
  assert.ok(
    populated.next_steps.some((step) => /before writing/i.test(step)),
    'next_steps must advise checking before writing new documents',
  );
  assert.equal(fs.existsSync(populatedDocsPath), false);
  assert.equal(fs.readFileSync(populatedHandoffPath, 'utf8'), populatedSnapshot);
});

test('lavatory doctor --json skips non-regular HANDOFF.md entries via lstat without following targets', (t) => {
  const root = makeTempDir(t, 'lav-ship05-doctor-nonregular-');

  const directoryRoot = path.join(root, 'handoff-dir');
  fs.mkdirSync(directoryRoot, { recursive: true });
  const directoryLocal = initLocalProject(directoryRoot);
  const directoryHandoff = path.join(directoryRoot, '.lavatory', 'HANDOFF.md');
  fs.mkdirSync(directoryHandoff);
  assert.equal(fs.lstatSync(directoryHandoff).isDirectory(), true);
  assert.equal(fs.existsSync(path.join(directoryLocal.dataDir, 'docs.sqlite')), false);

  const directoryRes = runCli(['doctor', '--json'], {
    cwd: directoryRoot,
    env: controlledEnv({ LAVATORY_HOME: path.join(root, 'handoff-dir-home') }),
  });
  assert.equal(directoryRes.status, 0, directoryRes.stderr);
  assert.equal(directoryRes.stderr, '');
  const directoryReport = JSON.parse(directoryRes.stdout);
  assertDoctorShape(directoryReport);
  assert.equal(directoryReport.mode, 'local');
  assert.equal(directoryReport.state, 'healthy');
  assert.equal(directoryReport.reason_code, 'LOCAL_INITIALIZED_EMPTY');
  assert.equal(directoryReport.docsDbExists, false);
  assert.equal(
    (directoryReport.warnings ?? []).some(
      (warning) => warning.code === 'DOCS_DB_MISSING_WITH_SNAPSHOT',
    ),
    false,
  );
  assert.equal(fs.lstatSync(directoryHandoff).isDirectory(), true);

  const symlinkRoot = path.join(root, 'handoff-symlink');
  fs.mkdirSync(symlinkRoot, { recursive: true });
  const symlinkLocal = initLocalProject(symlinkRoot);
  const outsideDir = path.join(root, 'outside');
  fs.mkdirSync(outsideDir, { recursive: true });
  const outsideHandoff = path.join(outsideDir, 'HANDOFF.md');
  const outsideSnapshot = [
    '# External Snapshot',
    '',
    '## Active Documents Index',
    '',
    '| external-doc@1 | note | none | fresh | none | External | none |',
    '',
  ].join('\n');
  fs.writeFileSync(outsideHandoff, outsideSnapshot, 'utf8');
  const linkHandoff = path.join(symlinkRoot, '.lavatory', 'HANDOFF.md');
  let linkedToFile = true;
  try {
    fs.symlinkSync(outsideHandoff, linkHandoff);
  } catch (error) {
    if (!['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EINVAL'].includes(error?.code)) {
      throw error;
    }
    linkedToFile = false;
    fs.symlinkSync(
      outsideDir,
      linkHandoff,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  }
  assert.equal(fs.lstatSync(linkHandoff).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(symlinkLocal.dataDir, 'docs.sqlite')), false);

  const symlinkRes = runCli(['doctor', '--json'], {
    cwd: symlinkRoot,
    env: controlledEnv({ LAVATORY_HOME: path.join(root, 'handoff-symlink-home') }),
  });
  assert.equal(symlinkRes.status, 0, symlinkRes.stderr);
  assert.equal(symlinkRes.stderr, '');
  const symlinkReport = JSON.parse(symlinkRes.stdout);
  assertDoctorShape(symlinkReport);
  assert.equal(symlinkReport.mode, 'local');
  assert.equal(symlinkReport.state, 'healthy');
  assert.equal(symlinkReport.reason_code, 'LOCAL_INITIALIZED_EMPTY');
  assert.equal(symlinkReport.docsDbExists, false);
  assert.equal(
    (symlinkReport.warnings ?? []).some(
      (warning) => warning.code === 'DOCS_DB_MISSING_WITH_SNAPSHOT',
    ),
    false,
    `doctor must not read the ${linkedToFile ? 'file' : 'directory'} symlink target`,
  );
  assert.equal(fs.existsSync(path.join(symlinkLocal.dataDir, 'docs.sqlite')), false);
  assert.equal(fs.readFileSync(outsideHandoff, 'utf8'), outsideSnapshot);
});

test('lavatory import-legacy without --apply returns dry-run preview and writes nothing to target', (t) => {
  const root = makeTempDir(t, 'lav-ship05-import-preflight-');
  const targetRoot = path.join(root, 'target');
  fs.mkdirSync(targetRoot, { recursive: true });
  const local = initLocalProject(targetRoot);
  const targetStore = openStore({ project: local.project, dataDir: local.dataDir });
  try {
    saveDoc(targetStore, 'target-only-doc', {
      title: 'Target Only',
      body: 'Existing target content must stay untouched.',
      kind: 'note',
    });
  } finally {
    targetStore.close();
  }

  const legacyHome = path.join(root, 'legacy-home');
  const legacyStore = openStore({ project: 'alpha', dataDir: legacyHome });
  try {
    saveDoc(legacyStore, 'legacy-doc', {
      title: 'Legacy Doc',
      body: 'Content to be imported later.',
      kind: 'note',
    });
  } finally {
    legacyStore.close();
  }

  const docsPath = path.join(local.dataDir, 'docs.sqlite');
  const residuePath = path.join(local.dataDir, 'residue.sqlite');
  const before = fileSnapshot(docsPath);
  const beforeEntries = fs.readdirSync(local.dataDir).sort();
  assert.equal(before.exists, true);
  assert.equal(fs.existsSync(residuePath), false);

  const env = controlledEnv({ LAVATORY_HOME: legacyHome });
  const preview = runCli(['import-legacy', 'alpha'], { cwd: targetRoot, env });
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(preview.stderr, '');
  const payload = JSON.parse(preview.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.apply, false);
  assert.equal(payload.docs, 1);
  assert.equal(payload.events, 0);
  assert.equal(payload.addedDocs, 1);
  assert.equal(payload.addedEvents, 0);

  assert.deepEqual(fileSnapshot(docsPath), before);
  assert.equal(fs.existsSync(residuePath), false);
  assert.deepEqual(fs.readdirSync(local.dataDir).sort(), beforeEntries);

  const freshTargetRoot = path.join(root, 'fresh-target');
  fs.mkdirSync(freshTargetRoot, { recursive: true });
  const freshLocal = initLocalProject(freshTargetRoot);
  const freshDocsPath = path.join(freshLocal.dataDir, 'docs.sqlite');
  const freshResiduePath = path.join(freshLocal.dataDir, 'residue.sqlite');
  assert.equal(fs.existsSync(freshDocsPath), false);
  const freshPreview = runCli(['import-legacy', 'alpha'], { cwd: freshTargetRoot, env });
  assert.equal(freshPreview.status, 0, freshPreview.stderr);
  assert.equal(freshPreview.stderr, '');
  const freshPayload = JSON.parse(freshPreview.stdout);
  assert.equal(freshPayload.ok, true);
  assert.equal(freshPayload.apply, false);
  assert.equal(fs.existsSync(freshDocsPath), false);
  assert.equal(fs.existsSync(freshResiduePath), false);
});
