import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initLocalProject, resolveLocalProject } from '../src/core/local-project.mjs';
import { openStore } from '../src/core/store.mjs';
import { createBackup, restoreBackup } from '../src/core/backup.mjs';
import { inspectStorage } from '../src/core/storage-inspect.mjs';

const assert = (condition, message) => {
  if (!condition) {
    throw new Error(message);
  }
};

function withStore(local, fn) {
  const store = openStore({ dataDir: local.dataDir, project: local.project });
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lavatory-endurance-'));
const startedAt = Date.now();
let integrityCheck;

try {
  // 1. 100 init & open/close cycles
  for (let i = 0; i < 100; i += 1) {
    const dir = path.join(workspace, `init-${i}`);
    fs.mkdirSync(dir, { recursive: true });
    const local = initLocalProject(dir);
    withStore(local, (store) => {
      assert(store.doc_list({}).ok === true, `doc_list failed during init cycle ${i}`);
    });
  }

  // 2. 1000 read/write ops
  const rwDir = path.join(workspace, 'rw');
  fs.mkdirSync(rwDir, { recursive: true });
  const rwLocal = initLocalProject(rwDir);
  withStore(rwLocal, (store) => {
    for (let version = 1; version <= 20; version += 1) {
      for (let doc = 0; doc < 25; doc += 1) {
        const result = store.doc_save({
          key: `doc-${doc}`,
          title: `Document ${doc}`,
          body: `Document ${doc} version ${version}`,
          source: 'endurance-check',
          expected_version: version - 1,
        });
        assert(result.ok === true, `doc_save failed for doc-${doc} v${version}`);
        assert(result.doc.version === version, `unexpected version for doc-${doc}`);
      }
    }

    const conflict = store.doc_save({
      key: 'doc-0',
      title: 'Document 0',
      body: 'stale write',
      source: 'endurance-check',
      expected_version: 1,
    });
    assert(
      conflict.ok === false && conflict.code === 'VERSION_CONFLICT',
      'stale expected_version did not produce VERSION_CONFLICT',
    );

    for (let round = 0; round < 19; round += 1) {
      for (let doc = 0; doc < 25; doc += 1) {
        const result = store.doc_read({ key: `doc-${doc}` });
        assert(result.ok === true, `doc_read failed for doc-${doc}`);
      }
    }

    for (let i = 0; i < 25; i += 1) {
      const result = store.doc_list({});
      assert(result.ok === true, `doc_list failed during read ops ${i}`);
    }
  });

  const db = new DatabaseSync(path.join(rwLocal.dataDir, 'docs.sqlite'), { readOnly: true });
  try {
    const row = db.prepare('PRAGMA integrity_check').get();
    integrityCheck = row.integrity_check;
    assert(integrityCheck === 'ok', `integrity_check returned ${integrityCheck}`);
  } finally {
    db.close();
  }

  // 3. 10 backup/restore cycles
  for (let cycle = 0; cycle < 10; cycle += 1) {
    const srcDir = path.join(workspace, `backup-src-${cycle}`);
    const bakDir = path.join(workspace, `backup-${cycle}`);
    const dstDir = path.join(workspace, `restore-${cycle}`);

    fs.mkdirSync(srcDir, { recursive: true });
    const sourceLocal = initLocalProject(srcDir);
    withStore(sourceLocal, (store) => {
      for (let doc = 0; doc < 2; doc += 1) {
        const result = store.doc_save({
          key: `doc-${doc}`,
          title: `Document ${doc}`,
          body: `Backup cycle ${cycle}, document ${doc}`,
          source: 'endurance-check',
          expected_version: 0,
        });
        assert(result.ok === true, `backup source doc_save failed in cycle ${cycle}`);
      }
    });

    const backup = await createBackup({ root: srcDir, outDir: bakDir });
    assert(backup.ok === true, `createBackup failed in cycle ${cycle}`);

    const restored = await restoreBackup({ backupDir: bakDir, targetDir: dstDir, apply: true });
    assert(restored.ok === true, `restoreBackup failed in cycle ${cycle}`);
    assert(restored.apply === true, `restoreBackup did not apply in cycle ${cycle}`);

    assert(
      fs.existsSync(path.join(dstDir, '.lavatory', 'HANDOFF.md')),
      `HANDOFF.md missing in cycle ${cycle}`,
    );
    assert(inspectStorage({ root: dstDir }).ok === true, `inspectStorage failed in cycle ${cycle}`);

    const restoredLocal = resolveLocalProject({ cwd: dstDir });
    assert(
      restoredLocal && restoredLocal.project === sourceLocal.project,
      'restored project ID mismatch',
    );
    withStore(restoredLocal, (store) => {
      const list = store.doc_list({});
      assert(list.ok === true, `restored doc_list failed in cycle ${cycle}`);
      assert(list.total === 2, `restored doc_list total was ${list.total} in cycle ${cycle}`);
    });
  }
} finally {
  fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

console.log(
  JSON.stringify({
    ok: true,
    init_open_close_cycles: 100,
    rw_ops: 1000,
    cas_conflict_verified: true,
    backup_restore_cycles: 10,
    integrity_check: integrityCheck,
    duration_ms: Date.now() - startedAt,
    package_install_uninstall_cycles: 'VERIFIED_SEPARATELY_IN_S5_TGZ',
    upgrade_old_to_candidate: 'UNVERIFIED_NOT_RUN',
    soak_8h: 'UNVERIFIED_NOT_RUN',
  }),
);
