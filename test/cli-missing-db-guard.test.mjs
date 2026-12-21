import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initLocalProject } from '../src/core/local-project.mjs';
import { openStore } from '../src/core/store.mjs';
import { refreshHandoffView } from '../src/core/handoff-view.mjs';
import { diagnoseProject } from '../src/core/doctor.mjs';
import { initRestaurant } from '../src/restaurant/publish.mjs';

const CLI_PATH = fileURLToPath(new URL('../cli.mjs', import.meta.url));

function controlledEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

function makeTemp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return fs.realpathSync.native(dir);
}

function runCli(args, { cwd, env }) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
    timeout: 30_000,
  });
}

/** Hash every file and record its mtime so read-only guards can be verified. */
function snapshotTree(root) {
  const entries = [];
  const walk = (dir) => {
    for (const child of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, child.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (child.isDirectory()) {
        entries.push(rel + '/');
        walk(full);
      } else if (child.isFile()) {
        const stat = fs.statSync(full, { bigint: true });
        const hash = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        entries.push(`${rel}:${stat.size}:${stat.mtimeNs}:${hash}`);
      } else {
        entries.push(`${rel}:other`);
      }
    }
  };
  walk(root);
  return entries.sort();
}

/**
 * Build a valid local binding with an authentic active-document HANDOFF.md,
 * a valid public restaurant, and a backup, then remove docs.sqlite (and
 * sidecars) to reproduce the dangerous CLI state.
 */
function createDangerousFixture(t, prefix = 'lavatory-cli-missing-db-') {
  const root = makeTemp(t, prefix);
  const workspace = path.join(root, 'workspace');
  const home = path.join(root, 'home');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const binding = initLocalProject(workspace);
  const secret = 'PRIVATE_BODY_' + randomUUID();
  const store = openStore({ project: binding.project, dataDir: binding.dataDir });
  try {
    const saved = store.doc_save({
      key: 'handoff.alpha',
      title: 'Active handoff',
      body: `# Active handoff\n\n${secret}\n`,
      source: 'cli-missing-db-guard-test',
      expected_version: 0,
      kind: 'handoff',
    });
    assert.equal(saved.ok, true, `fixture doc_save failed: ${JSON.stringify(saved)}`);
    const refreshed = refreshHandoffView({
      projectRoot: binding.root,
      project: binding.project,
      store,
      version: '0.2.0',
    });
    assert.equal(refreshed.ok, true, `fixture HANDOFF refresh failed: ${JSON.stringify(refreshed)}`);
  } finally {
    store.close();
  }

  initRestaurant({
    root: path.join(workspace, '.restaurant'),
    project: 'public-demo',
    version: '0.2.0',
    commit: 'abc1234',
  });
  const env = controlledEnv({ LAVATORY_HOME: home });
  const backupDir = path.join(root, 'backup');
  const backupResult = runCli(['backup', backupDir, '--json'], { cwd: workspace, env });
  assert.equal(
    backupResult.status,
    0,
    `fixture backup failed: ${backupResult.stderr || backupResult.stdout}`,
  );
  assert.equal(JSON.parse(backupResult.stdout).ok, true);

  for (const name of [
    'docs.sqlite',
    'docs.sqlite-wal',
    'docs.sqlite-shm',
    'docs.sqlite-journal',
  ]) {
    fs.rmSync(path.join(binding.dataDir, name), { force: true });
  }
  const docsDbPath = path.join(binding.dataDir, 'docs.sqlite');
  assert.equal(fs.existsSync(docsDbPath), false, 'fixture docs.sqlite must be absent');
  const handoffPath = path.join(workspace, '.lavatory', 'HANDOFF.md');
  const report = diagnoseProject({ cwd: workspace, env: { LAVATORY_ROOT: workspace } });
  assert.equal(
    report.reason_code,
    'DOCS_DB_MISSING_WITH_SNAPSHOT',
    'fixture must be classified as DOCS_DB_MISSING_WITH_SNAPSHOT by doctor',
  );
  return { root, workspace, home, env, binding, docsDbPath, handoffPath, backupDir, secret };
}

test('CLI private store commands fail closed without creating an empty database or overwriting HANDOFF', (t) => {
  const fixture = createDangerousFixture(t);
  const before = snapshotTree(fixture.workspace);
  const handoffBefore = fs.readFileSync(fixture.handoffPath);

  const listJson = runCli(['list', '--json'], { cwd: fixture.workspace, env: fixture.env });
  assert.equal(listJson.status, 1, listJson.stderr);
  const listPayload = JSON.parse(listJson.stdout);
  assert.equal(listPayload.ok, false);
  assert.equal(listPayload.code, 'DOCS_DB_MISSING_WITH_SNAPSHOT');
  assert.match(listPayload.message, /lavatory doctor --json/);
  assert.match(listPayload.message, /read-only/i);
  assert.match(listPayload.message, /backup/i);
  assert.match(listPayload.message, /export/i);
  assert.equal((listJson.stdout + listJson.stderr).includes(fixture.secret), false);

  const listText = runCli(['list'], { cwd: fixture.workspace, env: fixture.env });
  assert.equal(listText.status, 1);
  assert.equal(listText.stdout, '');
  assert.match(listText.stderr, /DOCS_DB_MISSING_WITH_SNAPSHOT/);
  assert.match(listText.stderr, /lavatory doctor --json/);
  assert.equal((listText.stdout + listText.stderr).includes(fixture.secret), false);

  const readJson = runCli(['read', 'handoff.alpha', '--json'], {
    cwd: fixture.workspace,
    env: fixture.env,
  });
  assert.equal(readJson.status, 1, readJson.stderr);
  const readPayload = JSON.parse(readJson.stdout);
  assert.equal(readPayload.ok, false);
  assert.equal(readPayload.code, 'DOCS_DB_MISSING_WITH_SNAPSHOT');
  assert.equal(readJson.stdout.includes(fixture.secret), false);

  const refreshJson = runCli(['refresh', '--json'], {
    cwd: fixture.workspace,
    env: fixture.env,
  });
  assert.equal(refreshJson.status, 1, refreshJson.stderr);
  const refreshPayload = JSON.parse(refreshJson.stdout);
  assert.equal(refreshPayload.ok, false);
  assert.equal(refreshPayload.code, 'DOCS_DB_MISSING_WITH_SNAPSHOT');

  const refreshText = runCli(['refresh'], { cwd: fixture.workspace, env: fixture.env });
  assert.equal(refreshText.status, 1);
  assert.match(refreshText.stderr, /DOCS_DB_MISSING_WITH_SNAPSHOT/);

  const exportTarget = path.join(fixture.root, 'export-out');
  const exportResult = runCli(['export', exportTarget], {
    cwd: fixture.workspace,
    env: fixture.env,
  });
  assert.equal(exportResult.status, 1);
  assert.match(exportResult.stderr, /DOCS_DB_MISSING_WITH_SNAPSHOT/);
  assert.equal(fs.existsSync(exportTarget), false, 'blocked export must not create its target');

  const importResult = runCli(['import-legacy', 'legacy-project', '--apply'], {
    cwd: fixture.workspace,
    env: fixture.env,
  });
  assert.equal(importResult.status, 1);
  assert.match(importResult.stderr, /DOCS_DB_MISSING_WITH_SNAPSHOT/);

  assert.equal(fs.existsSync(fixture.docsDbPath), false, 'docs.sqlite must not be created');
  assert.equal(
    fs.readFileSync(fixture.handoffPath).equals(handoffBefore),
    true,
    'HANDOFF.md bytes must be unchanged',
  );
  assert.deepEqual(
    snapshotTree(fixture.workspace),
    before,
    'blocked CLI commands must not change any workspace file bytes or mtimes',
  );
});

test('CLI doctor, restore, and public read-only commands remain available in the dangerous state', (t) => {
  const fixture = createDangerousFixture(t, 'lavatory-cli-missing-db-safe-');
  const before = snapshotTree(fixture.workspace);

  const doctor = runCli(['doctor', '--json'], { cwd: fixture.workspace, env: fixture.env });
  assert.equal(doctor.status, 0, doctor.stderr);
  assert.equal(doctor.stderr, '');
  const doctorPayload = JSON.parse(doctor.stdout);
  assert.equal(doctorPayload.state, 'error');
  assert.equal(doctorPayload.reason_code, 'DOCS_DB_MISSING_WITH_SNAPSHOT');
  assert.equal(fs.existsSync(fixture.docsDbPath), false);
  assert.deepEqual(snapshotTree(fixture.workspace), before, 'doctor must stay read-only');

  const publicList = runCli(['restaurant', 'list', '--json'], {
    cwd: fixture.workspace,
    env: fixture.env,
  });
  assert.equal(publicList.status, 0, publicList.stderr);
  assert.equal(publicList.stderr, '');
  const publicListPayload = JSON.parse(publicList.stdout);
  assert.equal(publicListPayload.ok, true);
  assert.equal(publicListPayload.domain, 'published');
  assert.equal(publicListPayload.project, 'public-demo');
  assert.deepEqual(publicListPayload.items.map((item) => item.key), ['project-menu']);

  const publicRead = runCli(['restaurant', 'read', 'project-menu', '--json'], {
    cwd: fixture.workspace,
    env: fixture.env,
  });
  assert.equal(publicRead.status, 0, publicRead.stderr);
  const publicReadPayload = JSON.parse(publicRead.stdout);
  assert.equal(publicReadPayload.ok, true);
  assert.equal(typeof publicReadPayload.doc.body, 'string');

  const publicStatus = runCli(['restaurant', 'status', '--json'], {
    cwd: fixture.workspace,
    env: fixture.env,
  });
  assert.equal(publicStatus.status, 0, publicStatus.stderr);
  const publicStatusPayload = JSON.parse(publicStatus.stdout);
  assert.equal(publicStatusPayload.ok, true);
  assert.equal(publicStatusPayload.exists, true);
  assert.equal(publicStatusPayload.valid, true);

  const restoreTarget = path.join(fixture.root, 'restored-target');
  const restorePreview = runCli(['restore', fixture.backupDir, restoreTarget, '--json'], {
    cwd: fixture.workspace,
    env: fixture.env,
  });
  assert.equal(restorePreview.status, 0, restorePreview.stderr);
  const restorePreviewPayload = JSON.parse(restorePreview.stdout);
  assert.equal(restorePreviewPayload.ok, true);
  assert.equal(restorePreviewPayload.apply, false);
  assert.equal(fs.existsSync(restoreTarget), false);

  const restoreApply = runCli(
    ['restore', fixture.backupDir, restoreTarget, '--apply', '--json'],
    { cwd: fixture.root, env: fixture.env },
  );
  assert.equal(restoreApply.status, 0, restoreApply.stderr);
  const restoreApplyPayload = JSON.parse(restoreApply.stdout);
  assert.equal(restoreApplyPayload.ok, true);
  assert.equal(restoreApplyPayload.apply, true);
  assert.equal(
    fs.existsSync(path.join(restoreTarget, '.lavatory', 'local', 'docs.sqlite')),
    true,
    'restore must still be able to write the recovered database into a new target',
  );

  assert.equal(fs.existsSync(fixture.docsDbPath), false);
  assert.deepEqual(
    snapshotTree(fixture.workspace),
    before,
    'doctor, public reads, and restore must not change the dangerous workspace',
  );
});

test('CLI guard does not block clean local init or an empty HANDOFF snapshot', (t) => {
  const root = makeTemp(t, 'lavatory-cli-missing-db-clean-');
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = controlledEnv({ LAVATORY_HOME: home });

  const cleanWorkspace = path.join(root, 'clean');
  fs.mkdirSync(cleanWorkspace, { recursive: true });
  const cleanBinding = initLocalProject(cleanWorkspace);
  assert.equal(fs.existsSync(path.join(cleanWorkspace, '.lavatory', 'HANDOFF.md')), false);
  const cleanList = runCli(['list', '--json'], { cwd: cleanWorkspace, env });
  assert.equal(cleanList.status, 0, cleanList.stderr);
  const cleanPayload = JSON.parse(cleanList.stdout);
  assert.equal(cleanPayload.ok, true);
  assert.equal(cleanPayload.total, 0);
  assert.equal(
    fs.existsSync(path.join(cleanBinding.dataDir, 'docs.sqlite')),
    true,
    'ordinary clean init must still create the empty local store on first use',
  );

  const emptySnapshotWorkspace = path.join(root, 'empty-snapshot');
  fs.mkdirSync(emptySnapshotWorkspace, { recursive: true });
  const emptySnapshotBinding = initLocalProject(emptySnapshotWorkspace);
  fs.writeFileSync(
    path.join(emptySnapshotWorkspace, '.lavatory', 'HANDOFF.md'),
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
  const emptyList = runCli(['list', '--json'], { cwd: emptySnapshotWorkspace, env });
  assert.equal(emptyList.status, 0, emptyList.stderr);
  const emptyPayload = JSON.parse(emptyList.stdout);
  assert.equal(emptyPayload.ok, true);
  assert.equal(
    fs.existsSync(path.join(emptySnapshotBinding.dataDir, 'docs.sqlite')),
    true,
    'an explicitly empty snapshot must not trigger the missing-db guard',
  );
});
