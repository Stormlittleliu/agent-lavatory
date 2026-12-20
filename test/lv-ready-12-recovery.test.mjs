import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initLocalProject } from '../src/core/local-project.mjs';
import { openStore } from '../src/core/store.mjs';
import { createBackup, restoreBackup } from '../src/core/backup.mjs';
import { emitDiagnosticEvent } from '../src/core/diagnostics.mjs';
import { buildSupportBundle } from '../src/core/support-bundle.mjs';

async function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    const docsPath = path.join(dir, 'project-root', '.lavatory', 'local', 'docs.sqlite');
    if (fs.existsSync(docsPath)) {
      try {
        fs.chmodSync(docsPath, 0o666);
      } catch {
      }
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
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

function readIntegrityCheck(docsDbPath) {
  let db = null;
  try {
    db = new DatabaseSync(docsDbPath, { readOnly: true });
    const row = db.prepare('PRAGMA integrity_check').get();
    return Object.values(row)[0];
  } finally {
    if (db) db.close();
  }
}

function enospcError() {
  return Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
}

function syncBuiltinFsExports() {
  if (typeof process.getBuiltinModule !== 'function') return;
  const moduleBuiltin = process.getBuiltinModule('node:module');
  if (moduleBuiltin && typeof moduleBuiltin.syncBuiltinESMExports === 'function') {
    moduleBuiltin.syncBuiltinESMExports();
  }
}

async function withFsWriteFaults({ writeFileSync, appendFileSync } = {}, fn) {
  const originalWriteFileSync = fs.writeFileSync;
  const originalAppendFileSync = fs.appendFileSync;
  const shouldWriteFail = typeof writeFileSync === 'function'
    ? writeFileSync
    : () => Boolean(writeFileSync);
  const shouldAppendFail = typeof appendFileSync === 'function'
    ? appendFileSync
    : () => Boolean(appendFileSync);
  try {
    if (writeFileSync !== undefined) {
      fs.writeFileSync = function patchedWriteFileSync(...args) {
        if (shouldWriteFail(args[0], args[1], args[2])) {
          throw enospcError();
        }
        return originalWriteFileSync.apply(fs, args);
      };
    }
    if (appendFileSync !== undefined) {
      fs.appendFileSync = function patchedAppendFileSync(...args) {
        if (shouldAppendFail(args[0], args[1], args[2])) {
          throw enospcError();
        }
        return originalAppendFileSync.apply(fs, args);
      };
    }
    syncBuiltinFsExports();
    return await fn();
  } finally {
    fs.writeFileSync = originalWriteFileSync;
    fs.appendFileSync = originalAppendFileSync;
    syncBuiltinFsExports();
  }
}

function waitForChildReady(child, marker, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      child.stdout.off('data', onStdout);
      child.stderr.off('data', onStderr);
      child.off('error', onError);
      child.off('exit', onExit);
    };
    const onStdout = (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.includes(marker)) {
        cleanup();
        resolve();
      }
    };
    const onStderr = (chunk) => {
      stderr += chunk.toString('utf8');
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(new Error(
        `Child exited before ready marker (code=${code}, signal=${signal}). stderr=${stderr}`,
      ));
    };
    timer = setTimeout(() => {
      cleanup();
      reject(new Error(
        `Timed out waiting for child marker. stdout=${stdout} stderr=${stderr}`,
      ));
    }, timeoutMs);
    child.stdout.on('data', onStdout);
    child.stderr.on('data', onStderr);
    child.once('error', onError);
    child.once('exit', onExit);
  });
}

test('LV-READY-12 lock wait limit surfaces SQLITE_BUSY and preserves committed data', async () => {
  await withTempDir('lav-ready12-lock-', async (tmp) => {
    const root = path.join(tmp, 'project-root');
    fs.mkdirSync(root, { recursive: true });
    const local = initLocalProject(root);
    const docsDbPath = path.join(local.dataDir, 'docs.sqlite');

    let seedStore = null;
    try {
      seedStore = openStore({ dataDir: local.dataDir, project: local.project });
      const saved = saveDoc(seedStore, {
        key: 'base',
        title: 'Base v1',
        body: '# Base\n\nversion one body',
        source: 'lv-ready-12-recovery-test',
        expected_version: 0,
      });
      assert.equal(saved.version, 1);
    } finally {
      if (seedStore) seedStore.close();
    }

    let dbA = null;
    let dbB = null;
    try {
      dbA = new DatabaseSync(docsDbPath);
      dbA.exec('BEGIN EXCLUSIVE');

      dbB = new DatabaseSync(docsDbPath);
      dbB.exec('PRAGMA busy_timeout = 120');

      let lockError = null;
      const started = Date.now();
      try {
        dbB.exec("UPDATE docs SET title = 'blocked' WHERE key = 'base'");
      } catch (error) {
        lockError = error;
      }
      const elapsed = Date.now() - started;

      assert.ok(lockError, 'UPDATE under an exclusive lock must not succeed');
      assert.match(String(lockError?.message ?? ''), /locked|busy/i);
      assert.ok(
        elapsed >= 80 && elapsed < 3000,
        `busy wait elapsed ${elapsed}ms must be bounded (>=80ms and <3000ms)`,
      );
    } finally {
      try {
        if (dbB) dbB.close();
      } finally {
        if (dbA) {
          try {
            dbA.exec('ROLLBACK');
          } finally {
            dbA.close();
          }
        }
      }
    }

    let reopenedStore = null;
    try {
      reopenedStore = openStore({ dataDir: local.dataDir, project: local.project });
      const intact = reopenedStore.doc_read({ key: 'base' });
      assert.equal(intact.ok, true);
      assert.equal(intact.doc.version, 1);
      assert.equal(intact.doc.title, 'Base v1');
      assert.equal(intact.doc.body, '# Base\n\nversion one body');

      const v2 = saveDoc(reopenedStore, {
        key: 'base',
        title: 'Base v2',
        body: '# Base\n\nversion two body',
        source: 'lv-ready-12-recovery-test',
        expected_version: 1,
      });
      assert.equal(v2.version, 2);
    } finally {
      if (reopenedStore) reopenedStore.close();
    }

    assert.equal(readIntegrityCheck(docsDbPath), 'ok');
  });
});

test('LV-READY-12 mid-transaction child kill rolls back uncommitted work and recovers', async () => {
  await withTempDir('lav-ready12-child-kill-', async (tmp) => {
    const root = path.join(tmp, 'project-root');
    fs.mkdirSync(root, { recursive: true });
    const local = initLocalProject(root);
    const docsDbPath = path.join(local.dataDir, 'docs.sqlite');

    let seedStore = null;
    try {
      seedStore = openStore({ dataDir: local.dataDir, project: local.project });
      const saved = saveDoc(seedStore, {
        key: 'committed',
        title: 'Committed v1',
        body: '# Committed\n\nversion one body',
        source: 'lv-ready-12-recovery-test',
        expected_version: 0,
      });
      assert.equal(saved.version, 1);
    } finally {
      if (seedStore) seedStore.close();
    }

    const childScript = [
      "const { DatabaseSync } = require('node:sqlite');",
      'const docsDbPath = process.argv[1];',
      'const project = process.argv[2];',
      'const db = new DatabaseSync(docsDbPath);',
      "db.exec('BEGIN IMMEDIATE');",
      "const insert = db.prepare('INSERT INTO docs (project, [key], version, id, title, body, source, status, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)');",
      "insert.run(project, 'uncommitted-crash', 'uncommitted-id', 'Uncommitted Crash', '# Uncommitted', 'lv-ready-12-child', 'active', new Date().toISOString());",
      "process.stdout.write('UNCOMMITTED_READY\\n');",
      'setInterval(() => {}, 1000);',
    ].join('\n');

    let child = null;
    let childClosePromise = null;
    let childClosed = false;
    try {
      child = spawn(
        process.execPath,
        ['-e', childScript, docsDbPath, local.project],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      childClosePromise = new Promise((resolve) => {
        child.once('error', () => resolve({ error: true }));
        child.once('close', (code, signal) => resolve({ code, signal }));
      });

      await waitForChildReady(child, 'UNCOMMITTED_READY');
      child.kill('SIGKILL');
      await childClosePromise;
      childClosed = true;
    } finally {
      if (child && !childClosed) {
        try {
          child.kill('SIGKILL');
        } catch {
        }
        if (childClosePromise) {
          let timer;
          try {
            await Promise.race([
              childClosePromise,
              new Promise((resolve) => {
                timer = setTimeout(resolve, 5000);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        }
      }
    }

    let reopenedStore = null;
    try {
      reopenedStore = openStore({ dataDir: local.dataDir, project: local.project });

      const committed = reopenedStore.doc_read({ key: 'committed' });
      assert.equal(committed.ok, true);
      assert.equal(committed.doc.version, 1);
      assert.equal(committed.doc.title, 'Committed v1');
      assert.equal(committed.doc.body, '# Committed\n\nversion one body');

      const missing = reopenedStore.doc_read({ key: 'uncommitted-crash' });
      assert.equal(missing.ok, false);
      assert.equal(missing.code, 'NOT_FOUND');

      const afterCrash = saveDoc(reopenedStore, {
        key: 'after-crash',
        title: 'After Crash v1',
        body: '# After Crash\n\nrecovery write succeeds',
        source: 'lv-ready-12-recovery-test',
        expected_version: 0,
      });
      assert.equal(afterCrash.version, 1);
    } finally {
      if (reopenedStore) reopenedStore.close();
    }

    assert.equal(readIntegrityCheck(docsDbPath), 'ok');
  });
});

test('LV-READY-12 controlled ENOSPC injection fails loudly without corruption', async () => {
  await withTempDir('lav-ready12-enospc-', async (tmp) => {
    const root = path.join(tmp, 'project-root');
    fs.mkdirSync(root, { recursive: true });
    const local = initLocalProject(root);
    const docsDbPath = path.join(local.dataDir, 'docs.sqlite');

    let seedStore = null;
    try {
      seedStore = openStore({ dataDir: local.dataDir, project: local.project });
      const saved = saveDoc(seedStore, {
        key: 'safe',
        title: 'Safe v1',
        body: '# Safe\n\nversion one survives ENOSPC',
        source: 'lv-ready-12-recovery-test',
        expected_version: 0,
      });
      assert.equal(saved.version, 1);
    } finally {
      if (seedStore) seedStore.close();
    }

    const preview = buildSupportBundle({ root, apply: false, env: {} });
    assert.equal(preview.ok, true);
    assert.equal(preview.apply, false);
    const outPath = path.join(tmp, 'support-bundle.json');
    let supportError = null;
    try {
      await withFsWriteFaults({ writeFileSync: true }, () => (
        buildSupportBundle({
          root,
          apply: true,
          outPath,
          confirmSha256: preview.preview_sha256,
          env: {},
        })
      ));
    } catch (error) {
      supportError = error;
    }
    assert.ok(supportError, 'support bundle apply must throw on ENOSPC, not report success');
    assert.equal(supportError.code, 'ENOSPC');
    assert.equal(fs.existsSync(outPath), false);

    const stdoutWrites = [];
    const stderrWrites = [];
    const originalStdoutWrite = process.stdout.write;
    const originalStderrWrite = process.stderr.write;
    let emitted;
    try {
      process.stdout.write = function captureStdout(...args) {
        stdoutWrites.push(args);
        return true;
      };
      process.stderr.write = function captureStderr(...args) {
        stderrWrites.push(args);
        return true;
      };
      await withFsWriteFaults({ appendFileSync: true }, () => {
        emitted = emitDiagnosticEvent({
          dataDir: local.dataDir,
          component: 'cli',
          op: 'enospc_test',
          status: 'ok',
          code: 'OK',
        });
      });
    } finally {
      process.stdout.write = originalStdoutWrite;
      process.stderr.write = originalStderrWrite;
    }
    assert.deepEqual(emitted, { ok: false, written: false });
    assert.equal(stdoutWrites.length, 0);
    assert.equal(stderrWrites.length, 0);

    const outDir = path.join(tmp, 'backup-out');
    await assert.rejects(
      () => withFsWriteFaults(
        {
          writeFileSync: (filePath) => path.basename(String(filePath)) === 'manifest.json',
        },
        () => createBackup({ root, outDir, env: {} }),
      ),
      (error) => {
        assert.equal(error?.code, 'ENOSPC');
        return true;
      },
    );
    assert.equal(fs.existsSync(outDir), false, 'partial backup directory must be cleaned up');

    let verifyStore = null;
    try {
      verifyStore = openStore({ dataDir: local.dataDir, project: local.project });
      const safe = verifyStore.doc_read({ key: 'safe' });
      assert.equal(safe.ok, true);
      assert.equal(safe.doc.version, 1);
      assert.equal(safe.doc.title, 'Safe v1');
      assert.equal(safe.doc.body, '# Safe\n\nversion one survives ENOSPC');
    } finally {
      if (verifyStore) verifyStore.close();
    }
    assert.equal(readIntegrityCheck(docsDbPath), 'ok');
  });
});

test('LV-READY-12 read-only database refuses writes through SQLite and filesystem modes', async () => {
  await withTempDir('lav-ready12-readonly-', async (tmp) => {
    const root = path.join(tmp, 'project-root');
    fs.mkdirSync(root, { recursive: true });
    const local = initLocalProject(root);
    const docsDbPath = path.join(local.dataDir, 'docs.sqlite');

    let seedStore = null;
    try {
      seedStore = openStore({ dataDir: local.dataDir, project: local.project });
      const saved = saveDoc(seedStore, {
        key: 'ro-doc',
        title: 'RO Original',
        body: '# RO\n\nversion one read-only fixture',
        source: 'lv-ready-12-recovery-test',
        expected_version: 0,
      });
      assert.equal(saved.version, 1);
    } finally {
      if (seedStore) seedStore.close();
    }

    const beforeBytes = fs.readFileSync(docsDbPath);

    let readOnlyDb = null;
    try {
      readOnlyDb = new DatabaseSync(docsDbPath, { readOnly: true });
      let readonlyError = null;
      try {
        readOnlyDb.exec("UPDATE docs SET title = 'hack'");
      } catch (error) {
        readonlyError = error;
      }
      assert.ok(readonlyError, 'read-only SQLite connection must refuse UPDATE');
      assert.match(String(readonlyError?.message ?? ''), /readonly|read-only|read only/i);

      const row = readOnlyDb
        .prepare("SELECT title, body, version FROM docs WHERE [key] = 'ro-doc' AND status = 'active'")
        .get();
      assert.ok(row, 'ro-doc must remain present after refused UPDATE');
      assert.equal(row.title, 'RO Original');
      assert.equal(row.body, '# RO\n\nversion one read-only fixture');
      assert.equal(Number(row.version), 1);
    } finally {
      if (readOnlyDb) readOnlyDb.close();
    }

    let refusalError = null;
    let saveResult = null;
    let roStore = null;
    try {
      fs.chmodSync(docsDbPath, 0o444);
      try {
        roStore = openStore({ dataDir: local.dataDir, project: local.project });
        saveResult = roStore.doc_save({
          key: 'ro-doc',
          title: 'Hacked',
          body: '# Hacked\n\nmust not be written',
          source: 'lv-ready-12-recovery-test',
          expected_version: 1,
        });
      } catch (error) {
        refusalError = error;
      }
    } finally {
      try {
        if (roStore) roStore.close();
      } finally {
        fs.chmodSync(docsDbPath, 0o666);
      }
    }

    assert.notEqual(
      saveResult?.ok,
      true,
      'doc_save must not report fake success on a read-only database',
    );
    assert.ok(
      refusalError,
      'openStore or doc_save must throw a readonly/refusal error on a read-only database',
    );
    assert.match(
      String(refusalError?.message ?? ''),
      /readonly|read-only|read only|unable to open database file|SQLITE_READONLY|SQLITE_CANTOPEN|EACCES|EPERM|permission/i,
    );

    let verifyDb = null;
    try {
      verifyDb = new DatabaseSync(docsDbPath, { readOnly: true });
      const row = verifyDb
        .prepare("SELECT title, body, version FROM docs WHERE [key] = 'ro-doc' AND status = 'active'")
        .get();
      assert.ok(row, 'ro-doc must remain present after read-only write refusal');
      assert.equal(row.title, 'RO Original');
      assert.equal(row.body, '# RO\n\nversion one read-only fixture');
      assert.equal(Number(row.version), 1);
    } finally {
      if (verifyDb) verifyDb.close();
    }
    assert.deepEqual(fs.readFileSync(docsDbPath), beforeBytes);
  });
});
