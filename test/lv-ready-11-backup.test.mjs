import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  createBackup,
  rehearseLegacyMigration,
  restoreBackup,
} from '../src/core/backup.mjs';
import { initLocalProject } from '../src/core/local-project.mjs';
import { openStore } from '../src/core/store.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';

function makeEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      continue;
    }
    env[key] = value;
  }
  return { ...env, ...extra };
}

function cleanupDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    cleanupDir(dir);
  }
}

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function snapshotTree(root) {
  const entries = [];
  const visit = (dirAbs, relDir) => {
    const names = fs
      .readdirSync(dirAbs, { withFileTypes: true })
      .map((entry) => entry.name)
      .sort();
    for (const name of names) {
      const fullPath = path.join(dirAbs, name);
      const relPath = relDir ? `${relDir}/${name}` : name;
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        entries.push(`${relPath}:symlink`);
      } else if (stat.isDirectory()) {
        entries.push(`${relPath}/`);
        visit(fullPath, relPath);
      } else if (stat.isFile()) {
        entries.push(`${relPath}:${sha256File(fullPath)}`);
      } else {
        entries.push(`${relPath}:other`);
      }
    }
  };
  visit(root, '');
  entries.sort();
  return entries;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeManifest(backupDir, manifest) {
  fs.writeFileSync(
    path.join(backupDir, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );
}

function initProjectRoot(tmp, name) {
  const root = path.join(tmp, name);
  fs.mkdirSync(root, { recursive: true });
  return initLocalProject(root);
}

function saveDoc(store, args) {
  const result = store.doc_save(args);
  assert.equal(
    result.ok,
    true,
    `doc_save(${args.key}) must succeed: ${JSON.stringify(result)}`,
  );
  return result.doc;
}

function createProjectWithDoc(tmp, name = 'project-root') {
  const local = initProjectRoot(tmp, name);
  const store = openStore({ project: local.project, dataDir: local.dataDir });
  try {
    saveDoc(store, {
      key: 'doc-a',
      title: 'Doc A',
      body: '# Doc A\n\nbody for backup',
      source: 'lv-ready-11-test',
      expected_version: 0,
    });
  } finally {
    store.close();
  }
  return local;
}

function createProjectWithDocAndResidue(tmp, name = 'project-root') {
  const local = createProjectWithDoc(tmp, name);
  const residue = openResidueStore({ dataDir: local.dataDir });
  try {
    const appended = residue.appendEvents([
      {
        project: local.project,
        host: 'codex',
        session_id: 'session-1',
        seq: 1,
        event_type: 'UserPromptSubmit',
        payload: { prompt: 'cross-project fixture event' },
      },
    ]);
    assert.equal(appended.ok, true);
    assert.equal(appended.inserted, 1);
  } finally {
    residue.close();
  }
  return local;
}

function updateSqliteProjectColumn(dbPath, tableName, columnName, fromProject, toProject) {
  const db = new DatabaseSync(dbPath);
  try {
    const result = db
      .prepare(`UPDATE "${tableName}" SET "${columnName}" = ? WHERE "${columnName}" = ?`)
      .run(toProject, fromProject);
    assert.ok(Number(result.changes) >= 1, `expected rows to update in ${tableName}`);
  } finally {
    db.close();
  }
}

function refreshManifestFileChecksum(backupDir, relativePath) {
  const manifest = readJson(path.join(backupDir, 'manifest.json'));
  const filePath = path.join(backupDir, relativePath);
  const bytes = fs.readFileSync(filePath);
  const entry = manifest.files.find((item) => item.path === relativePath);
  assert.ok(entry, `manifest.files must contain ${relativePath}`);
  entry.bytes = bytes.length;
  entry.sha256 = createHash('sha256').update(bytes).digest('hex');
  writeManifest(backupDir, manifest);
  return manifest;
}

async function withMkdirHook(targetDirPath, onCreated, fn) {
  const originalMkdirSync = fs.mkdirSync;
  const resolvedTarget = path.resolve(targetDirPath);
  let fired = false;
  fs.mkdirSync = function patchedMkdirSync(target, options) {
    const result = originalMkdirSync.call(this, target, options);
    if (
      !fired
      && typeof target === 'string'
      && path.resolve(target) === resolvedTarget
    ) {
      fired = true;
      onCreated();
    }
    return result;
  };
  syncBuiltinESMExports();
  try {
    return await fn();
  } finally {
    fs.mkdirSync = originalMkdirSync;
    syncBuiltinESMExports();
  }
}

function createLegacyHome(tmp, name, rows) {
  const home = path.join(tmp, name);
  fs.mkdirSync(home, { recursive: true });
  const db = new DatabaseSync(path.join(home, 'docs.sqlite'));
  try {
    db.exec(`
      CREATE TABLE docs (
        project TEXT NOT NULL,
        key TEXT NOT NULL,
        version INTEGER NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        source TEXT,
        status TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    const insert = db.prepare(
      `INSERT INTO docs (project, key, version, id, title, body, source, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of rows) {
      insert.run(
        row.project ?? 'alpha',
        row.key ?? 'legacy-doc',
        row.version ?? 1,
        row.id ?? 'legacy-id-1',
        row.title ?? 'Legacy Doc',
        row.body ?? '# Legacy\n\nlegacy body',
        row.source ?? 'legacy-test',
        row.status ?? 'active',
        row.updated_at ?? '2024-01-01T00:00:00.000Z',
      );
    }
  } finally {
    db.close();
  }
  return home;
}

async function expectErrorCode(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.equal(error?.code, code, `expected error code ${code}, got ${error?.code}`);
    return true;
  });
}

test('createBackup and restoreBackup roundtrip docs only', async () => {
  await withTempDir('lav-ready11-roundtrip-', async (tmp) => {
    const local = initProjectRoot(tmp, 'project-root');
    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      saveDoc(store, {
        key: 'doc-a',
        title: 'Doc A v1',
        body: '# Doc A\n\nversion one body',
        source: 'lv-ready-11-test',
        expected_version: 0,
        kind: 'decision',
      });
      saveDoc(store, {
        key: 'doc-a',
        title: 'Doc A v2',
        body: '# Doc A\n\nversion two body',
        source: 'lv-ready-11-test',
        expected_version: 1,
        kind: 'decision',
      });
      saveDoc(store, {
        key: 'doc-b',
        title: 'Doc B',
        body: '# Doc B\n\narchived body',
        source: 'lv-ready-11-test',
        expected_version: 0,
      });
      const archived = store.doc_archive({ key: 'doc-b', expected_version: 1 });
      assert.equal(archived.ok, true);
      assert.equal(archived.doc.status, 'archived');
    } finally {
      store.close();
    }

    const lavatoryDir = path.join(local.root, '.lavatory');
    const sourceBefore = snapshotTree(lavatoryDir);
    const outDir = path.join(tmp, 'backup-out');

    const backup = await createBackup({
      root: local.root,
      outDir,
      env: makeEnv(),
    });
    assert.equal(backup.ok, true);
    assert.equal(backup.project_id, local.project);
    assert.equal(backup.include_residue, false);
    assert.equal(backup.counts.docs_total, 3);
    assert.equal(backup.counts.docs_active, 1);
    assert.equal(backup.counts.docs_archived, 1);

    assert.deepEqual(snapshotTree(lavatoryDir), sourceBefore);

    const manifest = readJson(path.join(outDir, 'manifest.json'));
    assert.equal(BACKUP_FORMAT, 'lavatory-backup');
    assert.equal(BACKUP_FORMAT_VERSION, 1);
    assert.equal(manifest.format, 'lavatory-backup');
    assert.equal(manifest.format_version, 1);
    assert.equal(manifest.project_id, local.project);
    assert.equal(manifest.include_residue, false);
    assert.deepEqual(
      manifest.files.map((entry) => entry.path).sort(),
      ['.gitignore', 'docs.sqlite', 'project.json'],
    );
    assert.equal(manifest.counts.docs_total, 3);
    assert.equal(manifest.counts.docs_active, 1);
    assert.equal(manifest.counts.docs_archived, 1);
    assert.equal(manifest.counts.residue_events, 0);
    assert.equal(manifest.consistency.scope, 'docs_only');

    const targetDir = path.join(tmp, 'restore-target');
    const tmpBeforeDryRun = snapshotTree(tmp);
    const preview = await restoreBackup({
      backupDir: outDir,
      targetDir,
      apply: false,
      env: makeEnv(),
    });
    assert.equal(preview.ok, true);
    assert.equal(preview.apply, false);
    assert.equal(preview.project_id, local.project);
    assert.deepEqual(preview.counts, manifest.counts);
    assert.equal(preview.will_restore_residue, false);
    assert.equal(fs.existsSync(targetDir), false);
    assert.deepEqual(snapshotTree(tmp), tmpBeforeDryRun);

    const restored = await restoreBackup({
      backupDir: outDir,
      targetDir,
      apply: true,
      expectedProjectId: local.project,
      env: makeEnv(),
    });
    assert.equal(restored.ok, true);
    assert.equal(restored.apply, true);
    assert.equal(restored.project_id, local.project);
    assert.equal(restored.handoff_refreshed, true);
    assert.equal(restored.will_restore_residue, false);
    assert.deepEqual(restored.counts, manifest.counts);

    const restoredMarker = readJson(
      path.join(targetDir, '.lavatory', 'project.json'),
    );
    assert.deepEqual(restoredMarker, { version: 1, id: local.project });
    const gitignore = fs.readFileSync(
      path.join(targetDir, '.lavatory', '.gitignore'),
      'utf8',
    );
    assert.ok(gitignore === '*\n' || gitignore === '*\r\n');

    const handoffPath = path.join(targetDir, '.lavatory', 'HANDOFF.md');
    assert.equal(fs.existsSync(handoffPath), true);
    const handoff = fs.readFileSync(handoffPath, 'utf8');
    assert.match(handoff, /# Lavatory Handoff View/);
    assert.ok(handoff.includes(`- project: ${local.project}`));
    assert.ok(handoff.includes('doc-a@2'));

    const restoredStore = openStore({
      project: local.project,
      dataDir: path.join(targetDir, '.lavatory', 'local'),
    });
    try {
      const docAV1 = restoredStore.doc_read({ key: 'doc-a', version: 1 });
      assert.equal(docAV1.ok, true);
      assert.equal(docAV1.doc.body, '# Doc A\n\nversion one body');
      assert.equal(docAV1.doc.status, 'superseded');

      const docAV2 = restoredStore.doc_read({ key: 'doc-a', version: 2 });
      assert.equal(docAV2.ok, true);
      assert.equal(docAV2.doc.body, '# Doc A\n\nversion two body');
      assert.equal(docAV2.doc.status, 'active');

      const docB = restoredStore.doc_read({ key: 'doc-b', version: 1 });
      assert.equal(docB.ok, true);
      assert.equal(docB.doc.body, '# Doc B\n\narchived body');
      assert.equal(docB.doc.status, 'archived');

      const docBActive = restoredStore.doc_read({ key: 'doc-b' });
      assert.equal(docBActive.ok, false);
      assert.equal(docBActive.code, 'ARCHIVED');
    } finally {
      restoredStore.close();
    }

    assert.deepEqual(snapshotTree(lavatoryDir), sourceBefore);
  });
});

test('createBackup and restoreBackup roundtrip docs and residue', async () => {
  await withTempDir('lav-ready11-residue-', async (tmp) => {
    const local = initProjectRoot(tmp, 'project-root');
    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      saveDoc(store, {
        key: 'doc-r',
        title: 'Doc R',
        body: '# Doc R\n\nresidue roundtrip body',
        source: 'lv-ready-11-test',
        expected_version: 0,
      });
    } finally {
      store.close();
    }

    const residue = openResidueStore({ dataDir: local.dataDir });
    try {
      const appended = residue.appendEvents([
        {
          project: local.project,
          host: 'codex',
          session_id: 'session-1',
          seq: 1,
          event_type: 'UserPromptSubmit',
          payload: { prompt: 'first event' },
        },
        {
          project: local.project,
          host: 'codex',
          session_id: 'session-1',
          seq: 2,
          event_type: 'PostToolUse',
          payload: { tool: 'read' },
        },
      ]);
      assert.equal(appended.ok, true);
      assert.equal(appended.inserted, 2);
    } finally {
      residue.close();
    }

    const outDir = path.join(tmp, 'backup-residue-out');
    const backup = await createBackup({
      root: local.root,
      outDir,
      includeResidue: true,
      env: makeEnv(),
    });
    assert.equal(backup.ok, true);
    assert.equal(backup.include_residue, true);
    assert.equal(backup.consistency.scope, 'docs_and_residue');
    assert.ok(backup.counts.residue_events >= 1);
    assert.equal(backup.counts.residue_events, 2);

    const manifest = readJson(path.join(outDir, 'manifest.json'));
    assert.equal(manifest.include_residue, true);
    assert.equal(manifest.consistency.scope, 'docs_and_residue');
    assert.ok(manifest.counts.residue_events >= 1);
    assert.equal(manifest.counts.residue_events, 2);
    assert.deepEqual(
      manifest.files.map((entry) => entry.path).sort(),
      ['.gitignore', 'docs.sqlite', 'project.json', 'residue.sqlite'],
    );

    const targetDir = path.join(tmp, 'restore-residue-target');
    const restored = await restoreBackup({
      backupDir: outDir,
      targetDir,
      apply: true,
      env: makeEnv(),
    });
    assert.equal(restored.ok, true);
    assert.equal(restored.apply, true);
    assert.equal(restored.project_id, local.project);
    assert.equal(restored.will_restore_residue, true);
    assert.deepEqual(restored.counts, manifest.counts);

    const residueDbPath = path.join(
      targetDir,
      '.lavatory',
      'local',
      'residue.sqlite',
    );
    const db = new DatabaseSync(residueDbPath, { readOnly: true });
    try {
      const countRow = db
        .prepare('SELECT COUNT(*) AS n FROM "residue_events"')
        .get();
      assert.equal(Number(countRow.n), manifest.counts.residue_events);
      const events = db
        .prepare(
          'SELECT project, host, session_id, seq, event_type FROM "residue_events" ORDER BY seq',
        )
        .all();
      assert.equal(events.length, 2);
      assert.equal(events[0].project, local.project);
      assert.equal(events[0].host, 'codex');
      assert.equal(events[0].session_id, 'session-1');
      assert.equal(events[0].seq, 1);
      assert.equal(events[1].seq, 2);
    } finally {
      db.close();
    }

    const restoredStore = openStore({
      project: local.project,
      dataDir: path.join(targetDir, '.lavatory', 'local'),
    });
    try {
      const doc = restoredStore.doc_read({ key: 'doc-r' });
      assert.equal(doc.ok, true);
      assert.equal(doc.doc.body, '# Doc R\n\nresidue roundtrip body');
    } finally {
      restoredStore.close();
    }
  });
});

test('createBackup rejects existing outDir and outDir inside .lavatory', async () => {
  await withTempDir('lav-ready11-backup-reject-', async (tmp) => {
    const local = createProjectWithDoc(tmp);

    const existingOutDir = path.join(tmp, 'existing-out');
    fs.mkdirSync(existingOutDir, { recursive: true });
    fs.writeFileSync(path.join(existingOutDir, 'keep.txt'), 'keep me', 'utf8');
    const existingBefore = snapshotTree(existingOutDir);

    await expectErrorCode(
      () => createBackup({ root: local.root, outDir: existingOutDir, env: makeEnv() }),
      'BACKUP_DIR_EXISTS',
    );
    assert.deepEqual(snapshotTree(existingOutDir), existingBefore);

    const insideLavatory = path.join(
      local.root,
      '.lavatory',
      'backups',
      'out',
    );
    await expectErrorCode(
      () => createBackup({ root: local.root, outDir: insideLavatory, env: makeEnv() }),
      'BACKUP_DIR_INVALID',
    );
    assert.equal(fs.existsSync(insideLavatory), false);
  });
});

test('restoreBackup rejects invalid manifests, checksum mismatch, corrupt DB, and project mismatch', async () => {
  await withTempDir('lav-ready11-restore-reject-', async (tmp) => {
    const local = createProjectWithDoc(tmp);
    const baseBackupDir = path.join(tmp, 'base-backup');
    const backup = await createBackup({
      root: local.root,
      outDir: baseBackupDir,
      env: makeEnv(),
    });
    assert.equal(backup.ok, true);

    // Tampered file checksum.
    const tamperedDir = path.join(tmp, 'backup-tampered');
    fs.cpSync(baseBackupDir, tamperedDir, { recursive: true });
    fs.appendFileSync(path.join(tamperedDir, 'project.json'), ' ', 'utf8');
    const tamperedTarget = path.join(tmp, 'target-tampered');
    await expectErrorCode(
      () =>
        restoreBackup({
          backupDir: tamperedDir,
          targetDir: tamperedTarget,
          apply: false,
          env: makeEnv(),
        }),
      'BACKUP_CHECKSUM_MISMATCH',
    );
    assert.equal(fs.existsSync(tamperedTarget), false);

    // Path escape entry in manifest.files.
    const escapeDir = path.join(tmp, 'backup-escape');
    fs.cpSync(baseBackupDir, escapeDir, { recursive: true });
    const escapeManifest = readJson(path.join(escapeDir, 'manifest.json'));
    escapeManifest.files[0].path = '../evil';
    writeManifest(escapeDir, escapeManifest);
    const escapeTarget = path.join(tmp, 'target-escape');
    await expectErrorCode(
      () =>
        restoreBackup({
          backupDir: escapeDir,
          targetDir: escapeTarget,
          apply: false,
          env: makeEnv(),
        }),
      'BACKUP_PATH_ESCAPE',
    );
    assert.equal(fs.existsSync(escapeTarget), false);

    // Future format version.
    const futureDir = path.join(tmp, 'backup-future');
    fs.cpSync(baseBackupDir, futureDir, { recursive: true });
    const futureManifest = readJson(path.join(futureDir, 'manifest.json'));
    futureManifest.format_version = 99;
    writeManifest(futureDir, futureManifest);
    const futureTarget = path.join(tmp, 'target-future');
    await expectErrorCode(
      () =>
        restoreBackup({
          backupDir: futureDir,
          targetDir: futureTarget,
          apply: false,
          env: makeEnv(),
        }),
      'BACKUP_UNSUPPORTED_VERSION',
    );
    assert.equal(fs.existsSync(futureTarget), false);

    // Null manifest.counts must not bypass count verification.
    const nullCountsDir = path.join(tmp, 'backup-null-counts');
    fs.cpSync(baseBackupDir, nullCountsDir, { recursive: true });
    const nullCountsManifest = readJson(path.join(nullCountsDir, 'manifest.json'));
    nullCountsManifest.counts = null;
    writeManifest(nullCountsDir, nullCountsManifest);
    const nullCountsTarget = path.join(tmp, 'target-null-counts');
    await expectErrorCode(
      () =>
        restoreBackup({
          backupDir: nullCountsDir,
          targetDir: nullCountsTarget,
          apply: false,
          env: makeEnv(),
        }),
      'BACKUP_MANIFEST_INVALID',
    );
    assert.equal(fs.existsSync(nullCountsTarget), false);

    // expectedProjectId mismatch.
    const wrongProjectId = `lav-${'0'.repeat(32)}`;
    assert.notEqual(wrongProjectId, local.project);
    const mismatchTarget = path.join(tmp, 'target-project-mismatch');
    await expectErrorCode(
      () =>
        restoreBackup({
          backupDir: baseBackupDir,
          targetDir: mismatchTarget,
          apply: false,
          expectedProjectId: wrongProjectId,
          env: makeEnv(),
        }),
      'BACKUP_PROJECT_ID_MISMATCH',
    );
    assert.equal(fs.existsSync(mismatchTarget), false);

    // Corrupt docs.sqlite with matching manifest checksum so DB validation fails.
    const corruptDir = path.join(tmp, 'backup-corrupt-db');
    fs.cpSync(baseBackupDir, corruptDir, { recursive: true });
    const corruptBytes = Buffer.from('this is definitely not a sqlite database', 'utf8');
    fs.writeFileSync(path.join(corruptDir, 'docs.sqlite'), corruptBytes);
    const corruptManifest = readJson(path.join(corruptDir, 'manifest.json'));
    const docsEntry = corruptManifest.files.find(
      (entry) => entry.path === 'docs.sqlite',
    );
    assert.ok(docsEntry);
    docsEntry.bytes = corruptBytes.length;
    docsEntry.sha256 = createHash('sha256').update(corruptBytes).digest('hex');
    writeManifest(corruptDir, corruptManifest);
    const corruptTarget = path.join(tmp, 'target-corrupt-db');
    await expectErrorCode(
      () =>
        restoreBackup({
          backupDir: corruptDir,
          targetDir: corruptTarget,
          apply: false,
          env: makeEnv(),
        }),
      'BACKUP_CORRUPT_DB',
    );
    assert.equal(fs.existsSync(corruptTarget), false);
  });
});

test('restoreBackup rejects non-empty targetDir and existing .lavatory without touching files', async () => {
  await withTempDir('lav-ready11-restore-conflict-', async (tmp) => {
    const local = createProjectWithDoc(tmp);
    const backupDir = path.join(tmp, 'base-backup');
    const backup = await createBackup({
      root: local.root,
      outDir: backupDir,
      env: makeEnv(),
    });
    assert.equal(backup.ok, true);

    const nonEmptyTarget = path.join(tmp, 'non-empty-target');
    fs.mkdirSync(nonEmptyTarget, { recursive: true });
    fs.writeFileSync(path.join(nonEmptyTarget, 'keep.txt'), 'do not touch', 'utf8');
    const nonEmptyBefore = snapshotTree(nonEmptyTarget);
    await expectErrorCode(
      () =>
        restoreBackup({
          backupDir,
          targetDir: nonEmptyTarget,
          apply: true,
          env: makeEnv(),
        }),
      'RESTORE_TARGET_CONFLICT',
    );
    assert.deepEqual(snapshotTree(nonEmptyTarget), nonEmptyBefore);
    assert.equal(
      fs.readFileSync(path.join(nonEmptyTarget, 'keep.txt'), 'utf8'),
      'do not touch',
    );

    const existingLavatoryTarget = path.join(tmp, 'existing-lavatory-target');
    const existingLavatoryDir = path.join(existingLavatoryTarget, '.lavatory');
    fs.mkdirSync(existingLavatoryDir, { recursive: true });
    fs.writeFileSync(
      path.join(existingLavatoryDir, 'keep.txt'),
      'existing lavatory marker',
      'utf8',
    );
    const existingLavatoryBefore = snapshotTree(existingLavatoryTarget);
    await expectErrorCode(
      () =>
        restoreBackup({
          backupDir,
          targetDir: existingLavatoryTarget,
          apply: true,
          env: makeEnv(),
        }),
      'RESTORE_TARGET_CONFLICT',
    );
    assert.deepEqual(
      snapshotTree(existingLavatoryTarget),
      existingLavatoryBefore,
    );
    assert.equal(
      fs.readFileSync(path.join(existingLavatoryDir, 'keep.txt'), 'utf8'),
      'existing lavatory marker',
    );
  });
});

test('createBackup rejects docs.sqlite and residue.sqlite rows from another project with unchanged counts', async () => {
  await withTempDir('lav-ready11-cross-project-create-', async (tmp) => {
    const foreignProject = `lav-${'1'.repeat(32)}`;

    const docsLocal = createProjectWithDoc(tmp, 'docs-project');
    assert.notEqual(foreignProject, docsLocal.project);
    updateSqliteProjectColumn(
      path.join(docsLocal.dataDir, 'docs.sqlite'),
      'docs',
      'project',
      docsLocal.project,
      foreignProject,
    );
    await expectErrorCode(
      () =>
        createBackup({
          root: docsLocal.root,
          outDir: path.join(tmp, 'docs-foreign-out'),
          env: makeEnv(),
        }),
      'BACKUP_PROJECT_ID_MISMATCH',
    );

    const residueLocal = createProjectWithDocAndResidue(tmp, 'residue-project');
    assert.notEqual(foreignProject, residueLocal.project);
    updateSqliteProjectColumn(
      path.join(residueLocal.dataDir, 'residue.sqlite'),
      'residue_events',
      'project',
      residueLocal.project,
      foreignProject,
    );
    await expectErrorCode(
      () =>
        createBackup({
          root: residueLocal.root,
          outDir: path.join(tmp, 'residue-foreign-out'),
          includeResidue: true,
          env: makeEnv(),
        }),
      'BACKUP_PROJECT_ID_MISMATCH',
    );
  });
});

test('restoreBackup rejects docs.sqlite and residue.sqlite rows from another project with unchanged counts', async () => {
  await withTempDir('lav-ready11-cross-project-restore-', async (tmp) => {
    const local = createProjectWithDocAndResidue(tmp, 'project-root');
    const baseBackupDir = path.join(tmp, 'base-backup');
    const backup = await createBackup({
      root: local.root,
      outDir: baseBackupDir,
      includeResidue: true,
      env: makeEnv(),
    });
    assert.equal(backup.ok, true);

    const foreignProject = `lav-${'2'.repeat(32)}`;
    assert.notEqual(foreignProject, local.project);

    const docsForeignDir = path.join(tmp, 'backup-docs-foreign');
    fs.cpSync(baseBackupDir, docsForeignDir, { recursive: true });
    updateSqliteProjectColumn(
      path.join(docsForeignDir, 'docs.sqlite'),
      'docs',
      'project',
      local.project,
      foreignProject,
    );
    refreshManifestFileChecksum(docsForeignDir, 'docs.sqlite');
    for (const apply of [false, true]) {
      const targetDir = path.join(tmp, `docs-foreign-target-${apply}`);
      await expectErrorCode(
        () =>
          restoreBackup({
            backupDir: docsForeignDir,
            targetDir,
            apply,
            expectedProjectId: local.project,
            env: makeEnv(),
          }),
        'BACKUP_PROJECT_ID_MISMATCH',
      );
      assert.equal(fs.existsSync(targetDir), false);
    }

    const residueForeignDir = path.join(tmp, 'backup-residue-foreign');
    fs.cpSync(baseBackupDir, residueForeignDir, { recursive: true });
    updateSqliteProjectColumn(
      path.join(residueForeignDir, 'residue.sqlite'),
      'residue_events',
      'project',
      local.project,
      foreignProject,
    );
    refreshManifestFileChecksum(residueForeignDir, 'residue.sqlite');
    for (const apply of [false, true]) {
      const targetDir = path.join(tmp, `residue-foreign-target-${apply}`);
      await expectErrorCode(
        () =>
          restoreBackup({
            backupDir: residueForeignDir,
            targetDir,
            apply,
            expectedProjectId: local.project,
            env: makeEnv(),
          }),
        'BACKUP_PROJECT_ID_MISMATCH',
      );
      assert.equal(fs.existsSync(targetDir), false);
    }

    // residue schema variant that names the project column `project_id`.
    const residueProjectIdDir = path.join(tmp, 'backup-residue-project-id');
    fs.cpSync(baseBackupDir, residueProjectIdDir, { recursive: true });
    const residueDb = new DatabaseSync(
      path.join(residueProjectIdDir, 'residue.sqlite'),
    );
    try {
      residueDb.exec(
        'ALTER TABLE "residue_events" RENAME COLUMN "project" TO "project_id"',
      );
    } finally {
      residueDb.close();
    }
    updateSqliteProjectColumn(
      path.join(residueProjectIdDir, 'residue.sqlite'),
      'residue_events',
      'project_id',
      local.project,
      foreignProject,
    );
    refreshManifestFileChecksum(residueProjectIdDir, 'residue.sqlite');
    const projectIdTarget = path.join(tmp, 'residue-project-id-target');
    await expectErrorCode(
      () =>
        restoreBackup({
          backupDir: residueProjectIdDir,
          targetDir: projectIdTarget,
          apply: false,
          expectedProjectId: local.project,
          env: makeEnv(),
        }),
      'BACKUP_PROJECT_ID_MISMATCH',
    );
    assert.equal(fs.existsSync(projectIdTarget), false);
  });
});

test('restoreBackup failure cleanup preserves concurrent targetDir files and removes only owned artifacts', async () => {
  await withTempDir('lav-ready11-restore-cleanup-', async (tmp) => {
    const local = createProjectWithDoc(tmp);
    const baseBackupDir = path.join(tmp, 'base-backup');
    const backup = await createBackup({
      root: local.root,
      outDir: baseBackupDir,
      env: makeEnv(),
    });
    assert.equal(backup.ok, true);

    // Valid counts/project but schema that fails during openStore (missing [key] column).
    const brokenBackupDir = path.join(tmp, 'backup-broken-schema');
    fs.cpSync(baseBackupDir, brokenBackupDir, { recursive: true });
    const brokenDocsPath = path.join(brokenBackupDir, 'docs.sqlite');
    fs.rmSync(brokenDocsPath, { force: true });
    const brokenDb = new DatabaseSync(brokenDocsPath);
    try {
      brokenDb.exec(
        'CREATE TABLE docs (project TEXT NOT NULL, status TEXT NOT NULL)',
      );
      brokenDb
        .prepare('INSERT INTO docs (project, status) VALUES (?, ?)')
        .run(local.project, 'active');
    } finally {
      brokenDb.close();
    }
    const brokenManifest = refreshManifestFileChecksum(brokenBackupDir, 'docs.sqlite');
    assert.equal(brokenManifest.counts.docs_total, 1);
    assert.equal(brokenManifest.counts.docs_active, 1);

    const targetDir = path.join(tmp, 'restore-target');
    const concurrentFile = path.join(targetDir, 'user-concurrent.txt');
    await withMkdirHook(
      targetDir,
      () => {
        fs.writeFileSync(concurrentFile, 'concurrent user data', 'utf8');
      },
      () =>
        assert.rejects(
          () =>
            restoreBackup({
              backupDir: brokenBackupDir,
              targetDir,
              apply: true,
              expectedProjectId: local.project,
              env: makeEnv(),
            }),
          (error) => error instanceof Error,
        ),
    );

    assert.equal(fs.existsSync(targetDir), true);
    assert.deepEqual(snapshotTree(targetDir), [
      `user-concurrent.txt:${createHash('sha256').update('concurrent user data').digest('hex')}`,
    ]);
    assert.equal(
      fs.readFileSync(concurrentFile, 'utf8'),
      'concurrent user data',
    );
    assert.equal(fs.existsSync(path.join(targetDir, '.lavatory')), false);
  });
});

test('rehearseLegacyMigration dry-run is read-only and apply verifies readback/idempotency', async () => {
  await withTempDir('lav-ready11-legacy-', async (tmp) => {
    const legacyHome = createLegacyHome(tmp, 'legacy-home', [
      {
        project: 'alpha',
        key: 'legacy-doc',
        version: 1,
        id: 'legacy-id-1',
        title: 'Legacy Doc',
        body: '# Legacy\n\nlegacy body',
        source: 'legacy-test',
        status: 'active',
      },
    ]);
    const legacyDbPath = path.join(legacyHome, 'docs.sqlite');
    const legacyHashBefore = sha256File(legacyDbPath);

    const local = initProjectRoot(tmp, 'target-root');
    const env = makeEnv({ LAVATORY_HOME: legacyHome });
    const targetBefore = snapshotTree(local.root);

    const dryRun = rehearseLegacyMigration({
      local,
      sourceProject: 'alpha',
      apply: false,
      env,
    });
    assert.equal(dryRun.ok, true);
    assert.equal(dryRun.apply, false);
    assert.equal(dryRun.source_project, 'alpha');
    assert.equal(dryRun.agent_proposal_only, true);
    assert.equal(dryRun.readback_verified, false);
    assert.equal(dryRun.idempotent_verified, false);
    assert.deepEqual(dryRun.unmappable_records, []);
    assert.equal(dryRun.result.ok, true);
    assert.equal(dryRun.result.apply, false);
    assert.equal(dryRun.result.docs, 1);
    assert.equal(dryRun.result.events, 0);
    assert.equal(dryRun.result.addedDocs, 1);
    assert.equal(dryRun.result.addedEvents, 0);
    assert.deepEqual(snapshotTree(local.root), targetBefore);
    assert.equal(fs.existsSync(path.join(local.dataDir, 'docs.sqlite')), false);

    const applied = rehearseLegacyMigration({
      local,
      sourceProject: 'alpha',
      apply: true,
      env,
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.apply, true);
    assert.equal(applied.source_project, 'alpha');
    assert.equal(applied.agent_proposal_only, true);
    assert.equal(applied.readback_verified, true);
    assert.equal(applied.idempotent_verified, true);
    assert.deepEqual(applied.unmappable_records, []);
    assert.equal(applied.result.ok, true);
    assert.equal(applied.result.apply, true);
    assert.equal(applied.result.docs, 1);
    assert.equal(applied.result.events, 0);
    assert.equal(applied.result.addedDocs, 1);
    assert.equal(applied.result.addedEvents, 0);

    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      const read = store.doc_read({ key: 'legacy-doc' });
      assert.equal(read.ok, true);
      assert.equal(read.doc.title, 'Legacy Doc');
      assert.equal(read.doc.body, '# Legacy\n\nlegacy body');
      assert.equal(read.doc.status, 'active');
    } finally {
      store.close();
    }

    assert.equal(sha256File(legacyDbPath), legacyHashBefore);
  });
});

test('rehearseLegacyMigration reports unmappable records without mutating source DB', async () => {
  await withTempDir('lav-ready11-legacy-unmappable-', async (tmp) => {
    const legacyHome = createLegacyHome(tmp, 'legacy-home', [
      {
        project: 'alpha',
        key: 'legacy-doc',
        version: 1,
        id: 'legacy-id-1',
        title: 'Legacy Doc',
        body: '# Legacy\n\nlegacy body',
        source: 'legacy-test',
        status: 'active',
      },
      {
        project: 'broken',
        key: '',
        version: 0,
        id: 'bad-id',
        title: 'Bad Row',
        body: 'bad body',
        source: 'legacy-test',
        status: 'broken-status',
      },
    ]);
    const legacyDbPath = path.join(legacyHome, 'docs.sqlite');
    const legacyHashBefore = sha256File(legacyDbPath);
    const legacySnapshotBefore = snapshotTree(legacyHome);

    const local = initProjectRoot(tmp, 'target-root');
    const env = makeEnv({ LAVATORY_HOME: legacyHome });

    const rehearsal = rehearseLegacyMigration({
      local,
      sourceProject: 'alpha',
      apply: false,
      env,
    });
    assert.equal(rehearsal.ok, true);
    assert.equal(rehearsal.apply, false);
    assert.equal(rehearsal.agent_proposal_only, true);
    assert.equal(rehearsal.result.ok, true);
    assert.equal(rehearsal.result.docs, 1);
    assert.equal(rehearsal.result.addedDocs, 1);
    assert.equal(rehearsal.unmappable_records.length, 1);

    const record = rehearsal.unmappable_records[0];
    assert.equal(record.project, 'broken');
    assert.equal(record.key, '');
    assert.equal(record.version, 0);
    assert.equal(record.status, 'broken-status');
    assert.match(String(record.reason), /null_or_empty_key/);
    assert.match(String(record.reason), /invalid_version/);
    assert.match(String(record.reason), /invalid_status/);

    assert.equal(sha256File(legacyDbPath), legacyHashBefore);
    assert.deepEqual(snapshotTree(legacyHome), legacySnapshotBefore);
    assert.equal(fs.existsSync(path.join(local.dataDir, 'docs.sqlite')), false);
  });
});
