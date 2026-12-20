import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initLocalProject, resolveLocalProject } from '../src/core/local-project.mjs';
import { openStore } from '../src/core/store.mjs';
import { inspectStorage } from '../src/core/storage-inspect.mjs';
import { emitDiagnosticEvent } from '../src/core/diagnostics.mjs';

function controlledEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

async function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function runCli(args, { cwd, env }) {
  try {
    const stdout = execFileSync(process.execPath, [path.resolve('cli.mjs'), ...args], {
      cwd,
      env,
      encoding: 'utf8',
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const stdout = error?.stdout === undefined || error?.stdout === null
      ? ''
      : String(error.stdout);
    const stderr = error?.stderr === undefined || error?.stderr === null
      ? ''
      : String(error.stderr);
    const status = typeof error?.status === 'number' ? error.status : 1;
    return { status, stdout, stderr };
  }
}

function assertJsonOutput(result, { label, status = 0 }) {
  assert.equal(
    result.status,
    status,
    `${label}: expected exit ${status}, got ${result.status}; stdout=${result.stdout}; stderr=${result.stderr}`,
  );
  assert.equal(result.stderr, '', `${label}: stderr must be empty, got: ${result.stderr}`);
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    assert.fail(`${label}: stdout is not valid JSON (${error.message}): ${result.stdout}`);
  }
}

function snapshotTree(root) {
  const entries = [];
  const walk = (absDir, relDir) => {
    const names = fs
      .readdirSync(absDir, { withFileTypes: true })
      .map((entry) => entry.name)
      .sort();
    for (const name of names) {
      const fullPath = path.join(absDir, name);
      const relPath = relDir ? `${relDir}/${name}` : name;
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        entries.push(`${relPath}:symlink`);
      } else if (stat.isDirectory()) {
        entries.push(`${relPath}/`);
        walk(fullPath, relPath);
      } else if (stat.isFile()) {
        entries.push(`${relPath}:${fs.readFileSync(fullPath).toString('base64')}`);
      } else {
        entries.push(`${relPath}:other`);
      }
    }
  };
  walk(root, '');
  entries.sort();
  return entries;
}

test('CLI --version and --version --json return exit 0 with a valid version', async () => {
  await withTempDir('lav-ready11-faults-version-', async (tmp) => {
    const env = controlledEnv();

    const plain = runCli(['--version'], { cwd: tmp, env });
    assert.equal(plain.status, 0, `--version stderr: ${plain.stderr}`);
    assert.equal(plain.stderr, '');
    const version = plain.stdout.trim();
    assert.match(version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);

    const jsonResult = runCli(['--version', '--json'], { cwd: tmp, env });
    const parsed = assertJsonOutput(jsonResult, { label: '--version --json' });
    assert.equal(parsed.ok, true);
    assert.equal(parsed.version, version);
    assert.equal(typeof parsed.name, 'string');
    assert.ok(parsed.name.length > 0);
  });
});

test('CLI backup, restore dry-run/apply, inspect, logs, and support bundle are clean and read-only where required', async () => {
  await withTempDir('lav-ready11-faults-cli-', async (tmp) => {
    const projectDir = path.join(tmp, 'project-root');
    fs.mkdirSync(projectDir, { recursive: true });
    const local = initLocalProject(projectDir);

    const seedStore = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      const saved = seedStore.doc_save({
        key: 'cli-doc',
        title: 'CLI Doc',
        body: '# CLI Doc\n\nbody for fault matrix CLI test',
        source: 'lv-ready-11-faults-test',
        expected_version: 0,
      });
      assert.equal(saved.ok, true);
    } finally {
      seedStore.close();
    }

    fs.writeFileSync(
      path.join(local.root, '.lavatory', 'HANDOFF.md'),
      '# Lavatory Handoff View\n',
      'utf8',
    );

    const env = controlledEnv({ LAVATORY_HOME: path.join(tmp, 'isolated-home') });
    const backupDir = path.join(tmp, 'backup-out');

    const backupResult = runCli(['backup', backupDir, '--json'], {
      cwd: local.root,
      env,
    });
    const backupJson = assertJsonOutput(backupResult, { label: 'backup --json' });
    assert.equal(backupJson.ok, true);
    assert.equal(backupJson.project_id, local.project);
    assert.equal(backupJson.backup_dir, backupDir);

    const restoreTarget = path.join(tmp, 'restore-target');
    const beforeDryRun = snapshotTree(local.root);
    const dryRunResult = runCli(['restore', backupDir, restoreTarget, '--json'], {
      cwd: local.root,
      env,
    });
    const dryRunJson = assertJsonOutput(dryRunResult, { label: 'restore dry-run --json' });
    assert.equal(dryRunJson.ok, true);
    assert.equal(dryRunJson.apply, false);
    assert.equal(dryRunJson.project_id, local.project);
    assert.equal(fs.existsSync(restoreTarget), false);
    assert.deepEqual(snapshotTree(local.root), beforeDryRun);

    const applyResult = runCli(
      ['restore', backupDir, restoreTarget, '--apply', '--expected-project', local.project, '--json'],
      { cwd: local.root, env },
    );
    const applyJson = assertJsonOutput(applyResult, { label: 'restore --apply --json' });
    assert.equal(applyJson.ok, true);
    assert.equal(applyJson.apply, true);
    assert.equal(applyJson.project_id, local.project);
    assert.equal(applyJson.handoff_refreshed, true);
    assert.equal(fs.existsSync(path.join(restoreTarget, '.lavatory', 'local', 'docs.sqlite')), true);
    const restoredMarker = JSON.parse(
      fs.readFileSync(path.join(restoreTarget, '.lavatory', 'project.json'), 'utf8'),
    );
    assert.deepEqual(restoredMarker, { version: 1, id: local.project });

    const restoredStore = openStore({
      project: local.project,
      dataDir: path.join(restoreTarget, '.lavatory', 'local'),
    });
    try {
      const restoredDoc = restoredStore.doc_read({ key: 'cli-doc' });
      assert.equal(restoredDoc.ok, true);
      assert.equal(restoredDoc.doc.version, 1);
    } finally {
      restoredStore.close();
    }

    const logsDir = path.join(local.dataDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(
      path.join(logsDir, 'diagnostics.1.jsonl'),
      `${JSON.stringify({
        ts: '2025-01-01T00:00:00.000Z',
        component: 'cli',
        op: 'historical.event',
        request_id: 'abcdef0123456789',
        duration_ms: 1,
        status: 'ok',
        code: 'OK',
        app_version: '0.1.0',
        debug_active: false,
      })}\n`,
      'utf8',
    );
    const staleTempPath = path.join(local.root, '.lavatory', '.HANDOFF.md.stale.tmp');
    fs.writeFileSync(staleTempPath, 'stale temp fixture', 'utf8');
    const rotatedLogPath = path.join(logsDir, 'diagnostics.1.jsonl');

    const beforeStorageInspect = snapshotTree(local.root);
    const storageResult = runCli(['storage', 'inspect', '--json'], {
      cwd: local.root,
      env,
    });
    const storageJson = assertJsonOutput(storageResult, { label: 'storage inspect --json' });
    assert.equal(storageJson.ok, true);
    assert.equal(storageJson.initialized, true);
    assert.equal(storageJson.project_id, local.project);

    for (const category of ['databases', 'derived', 'logs', 'other']) {
      assert.equal(
        Object.hasOwn(storageJson.categories, category),
        true,
        `missing storage category: ${category}`,
      );
      assert.ok(Array.isArray(storageJson.categories[category].files));
      assert.ok(
        storageJson.categories[category].files.length >= 1,
        `expected storage inspect to classify files under ${category}`,
      );
    }
    assert.ok(
      storageJson.categories.databases.files.some((file) => file.path === 'local/docs.sqlite'),
    );
    assert.ok(
      storageJson.categories.derived.files.some((file) => file.path === 'HANDOFF.md'),
    );
    assert.ok(
      storageJson.categories.logs.files.some(
        (file) => file.path === 'local/logs/diagnostics.jsonl',
      ),
    );
    assert.ok(
      storageJson.categories.other.files.some((file) => file.path === 'project.json'),
    );

    assert.equal(storageJson.cleanup_preview.mode, 'preview_only');
    const candidatePaths = storageJson.cleanup_preview.candidates.map((entry) => entry.path);
    assert.ok(candidatePaths.includes('.HANDOFF.md.stale.tmp'));
    assert.ok(candidatePaths.includes('local/logs/diagnostics.1.jsonl'));
    assert.equal(
      candidatePaths.some((candidate) =>
        /(^|\/)(docs\.sqlite|project\.json|\.gitignore)$/.test(candidate),
      ),
      false,
      `cleanup preview must not list protected files: ${JSON.stringify(candidatePaths)}`,
    );
    assert.ok(storageJson.cleanup_preview.reclaimable_bytes > 0);
    assert.deepEqual(storageJson, inspectStorage({ root: local.root, env }));
    assert.equal(fs.existsSync(staleTempPath), true);
    assert.equal(fs.existsSync(rotatedLogPath), true);
    assert.deepEqual(snapshotTree(local.root), beforeStorageInspect);

    const logsResult = runCli(['logs', '--last', '10', '--json'], {
      cwd: local.root,
      env,
    });
    const logsJson = assertJsonOutput(logsResult, { label: 'logs --last 10 --json' });
    assert.equal(logsJson.ok, true);
    assert.ok(Array.isArray(logsJson.events));
    assert.ok(logsJson.count >= 1);
    assert.ok(logsJson.count <= 10);
    assert.ok(logsJson.events.some((event) => event.op === 'backup'));
    assert.ok(logsJson.events.some((event) => event.op === 'restore'));

    const previewResult = runCli(['support-bundle', '--preview', '--json'], {
      cwd: local.root,
      env,
    });
    const previewJson = assertJsonOutput(previewResult, {
      label: 'support-bundle --preview --json',
    });
    assert.equal(previewJson.ok, true);
    assert.equal(previewJson.apply, false);
    assert.match(previewJson.preview_sha256, /^[0-9a-f]{64}$/);
    assert.ok(previewJson.bytes > 0);

    const supportOut = path.join(tmp, 'support-bundle.json');
    assert.equal(fs.existsSync(supportOut), false);
    const supportApplyResult = runCli(
      [
        'support-bundle',
        '--apply',
        '--out',
        supportOut,
        '--confirm-sha256',
        previewJson.preview_sha256,
        '--json',
      ],
      { cwd: local.root, env },
    );
    const supportApplyJson = assertJsonOutput(supportApplyResult, {
      label: 'support-bundle --apply --json',
    });
    assert.equal(supportApplyJson.ok, true);
    assert.equal(supportApplyJson.apply, true);
    assert.equal(supportApplyJson.out_path, supportOut);
    assert.equal(supportApplyJson.sha256, previewJson.preview_sha256);
    assert.equal(fs.existsSync(supportOut), true);
    const writtenBundle = JSON.parse(fs.readFileSync(supportOut, 'utf8'));
    assert.equal(writtenBundle.format, 'lavatory-support-bundle');
    assert.equal(writtenBundle.format_version, 1);
  });
});

test('Fault injection: corrupt/truncated docs.sqlite fails doctor and backup without overwrite', async () => {
  await withTempDir('lav-ready11-faults-corrupt-', async (tmp) => {
    const projectDir = path.join(tmp, 'project-root');
    fs.mkdirSync(projectDir, { recursive: true });
    const local = initLocalProject(projectDir);

    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      const saved = store.doc_save({
        key: 'corrupt-me',
        title: 'Corrupt Me',
        body: '# Corrupt Me\n\nthis database will be overwritten with garbage',
        source: 'lv-ready-11-faults-test',
        expected_version: 0,
      });
      assert.equal(saved.ok, true);
    } finally {
      store.close();
    }

    const docsPath = path.join(local.dataDir, 'docs.sqlite');
    const garbageBytes = Buffer.from('truncated garbage bytes, definitely not sqlite', 'utf8');
    fs.writeFileSync(docsPath, garbageBytes);

    const env = controlledEnv({ LAVATORY_HOME: path.join(tmp, 'isolated-home') });

    const doctorResult = runCli(['doctor', '--json'], { cwd: local.root, env });
    const doctorJson = assertJsonOutput(doctorResult, { label: 'doctor corrupt --json' });
    assert.equal(doctorJson.state, 'error');
    assert.equal(doctorJson.reason_code, 'DOCS_DB_CORRUPT');

    const backupDir = path.join(tmp, 'backup-corrupt-out');
    const backupResult = runCli(['backup', backupDir, '--json'], {
      cwd: local.root,
      env,
    });
    const backupJson = assertJsonOutput(backupResult, {
      label: 'backup corrupt --json',
      status: 1,
    });
    assert.equal(backupJson.ok, false);
    assert.equal(backupJson.code, 'BACKUP_CORRUPT_DB');
    assert.equal(fs.existsSync(backupDir), false);
    assert.deepEqual(fs.readFileSync(docsPath), garbageBytes);

    const existingOutDir = path.join(tmp, 'existing-backup-out');
    fs.mkdirSync(existingOutDir, { recursive: true });
    const sentinelPath = path.join(existingOutDir, 'keep.txt');
    fs.writeFileSync(sentinelPath, 'do not overwrite', 'utf8');
    const existingResult = runCli(['backup', existingOutDir, '--json'], {
      cwd: local.root,
      env,
    });
    const existingJson = assertJsonOutput(existingResult, {
      label: 'backup existing outDir --json',
      status: 1,
    });
    assert.equal(existingJson.ok, false);
    assert.equal(existingJson.code, 'BACKUP_DIR_EXISTS');
    assert.equal(fs.readFileSync(sentinelPath, 'utf8'), 'do not overwrite');
    assert.equal(fs.existsSync(path.join(existingOutDir, 'manifest.json')), false);
  });
});

test('Concurrent CAS doc_save conflict preserves winner and reports VERSION_CONFLICT', async () => {
  await withTempDir('lav-ready11-faults-cas-', async (tmp) => {
    const projectDir = path.join(tmp, 'project-root');
    fs.mkdirSync(projectDir, { recursive: true });
    const local = initLocalProject(projectDir);

    const storeA = openStore({ project: local.project, dataDir: local.dataDir });
    let storeB = null;
    try {
      storeB = openStore({ project: local.project, dataDir: local.dataDir });

      const v1 = storeA.doc_save({
        key: 'cas-doc',
        title: 'CAS v1',
        body: '# CAS\n\nversion one',
        source: 'lv-ready-11-faults-test',
        expected_version: 0,
      });
      assert.equal(v1.ok, true);
      assert.equal(v1.doc.version, 1);

      const first = storeA.doc_save({
        key: 'cas-doc',
        title: 'CAS v2',
        body: '# CAS\n\nversion two winner',
        source: 'lv-ready-11-faults-test',
        expected_version: 1,
      });
      assert.equal(first.ok, true);
      assert.equal(first.doc.version, 2);

      const second = storeB.doc_save({
        key: 'cas-doc',
        title: 'CAS stale overwrite',
        body: '# CAS\n\nstale loser overwrite',
        source: 'lv-ready-11-faults-test',
        expected_version: 1,
      });
      assert.equal(second.ok, false);
      assert.equal(second.code, 'VERSION_CONFLICT');
      assert.equal(second.current_version, 2);

      const active = storeA.doc_read({ key: 'cas-doc' });
      assert.equal(active.ok, true);
      assert.equal(active.doc.version, 2);
      assert.equal(active.doc.body, '# CAS\n\nversion two winner');

      const previous = storeA.doc_read({ key: 'cas-doc', version: 1 });
      assert.equal(previous.ok, true);
      assert.equal(previous.doc.body, '# CAS\n\nversion one');
    } finally {
      try {
        storeB?.close();
      } finally {
        storeA.close();
      }
    }
  });
});

test('Read-only log failure isolation: regular logs file does not break emitDiagnosticEvent or storage status', async () => {
  await withTempDir('lav-ready11-faults-logs-', async (tmp) => {
    const projectDir = path.join(tmp, 'project-root');
    fs.mkdirSync(projectDir, { recursive: true });
    const local = initLocalProject(projectDir);

    const logsPath = path.join(local.dataDir, 'logs');
    const blockingContent = 'regular file blocks logs directory creation\n';
    fs.writeFileSync(logsPath, blockingContent, 'utf8');
    const before = snapshotTree(local.root);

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
      emitted = emitDiagnosticEvent({
        dataDir: local.dataDir,
        component: 'cli',
        op: 'logs.blocked',
        status: 'error',
        code: 'LOG_FAILURE',
        env: {},
      });
    } finally {
      process.stdout.write = originalStdoutWrite;
      process.stderr.write = originalStderrWrite;
    }

    assert.deepEqual(emitted, { ok: false, written: false });
    assert.equal(stdoutWrites.length, 0);
    assert.equal(stderrWrites.length, 0);
    assert.equal(fs.lstatSync(logsPath).isFile(), true);
    assert.equal(fs.readFileSync(logsPath, 'utf8'), blockingContent);
    assert.deepEqual(snapshotTree(local.root), before);

    const env = controlledEnv({ LAVATORY_HOME: path.join(tmp, 'isolated-home') });
    const statusResult = runCli(['storage', 'status', '--json'], {
      cwd: local.root,
      env,
    });
    const statusJson = assertJsonOutput(statusResult, {
      label: 'storage status blocked logs --json',
    });
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.initialized, true);
    assert.equal(statusJson.project_id, local.project);
    assert.ok(
      statusJson.categories.other.files.some((file) => file.path === 'local/logs'),
    );
    assert.deepEqual(statusJson.categories.logs.files, []);
    assert.equal(fs.readFileSync(logsPath, 'utf8'), blockingContent);
    assert.deepEqual(snapshotTree(local.root), before);
  });
});

test('Project A/B paths, marker IDs, docs, and marker version rejection are isolated', async () => {
  await withTempDir('lav-ready11-faults-isolation-', async (tmp) => {
    const projectADir = path.join(tmp, 'project-a');
    const projectBDir = path.join(tmp, 'project-b');
    fs.mkdirSync(projectADir, { recursive: true });
    fs.mkdirSync(projectBDir, { recursive: true });

    const localA = initLocalProject(projectADir);
    const localB = initLocalProject(projectBDir);
    const markerA = JSON.parse(
      fs.readFileSync(path.join(localA.root, '.lavatory', 'project.json'), 'utf8'),
    );
    const markerB = JSON.parse(
      fs.readFileSync(path.join(localB.root, '.lavatory', 'project.json'), 'utf8'),
    );

    assert.deepEqual(markerA, { version: 1, id: localA.project });
    assert.deepEqual(markerB, { version: 1, id: localB.project });
    assert.notEqual(markerA.id, markerB.id);

    const env = controlledEnv({ LAVATORY_HOME: path.join(tmp, 'isolated-home') });
    assert.equal(resolveLocalProject({ cwd: localA.root, env }).project, localA.project);
    assert.equal(resolveLocalProject({ cwd: localB.root, env }).project, localB.project);

    const storeA = openStore({ project: localA.project, dataDir: localA.dataDir });
    let storeB = null;
    try {
      storeB = openStore({ project: localB.project, dataDir: localB.dataDir });

      const savedA = storeA.doc_save({
        key: 'shared-doc',
        title: 'Project A Doc',
        body: '# Project A\n\nonly project A content',
        source: 'lv-ready-11-faults-test',
        expected_version: 0,
      });
      assert.equal(savedA.ok, true);

      const savedB = storeB.doc_save({
        key: 'shared-doc',
        title: 'Project B Doc',
        body: '# Project B\n\nonly project B content',
        source: 'lv-ready-11-faults-test',
        expected_version: 0,
      });
      assert.equal(savedB.ok, true);

      const readA = storeA.doc_read({ key: 'shared-doc' });
      assert.equal(readA.ok, true);
      assert.equal(readA.doc.body, '# Project A\n\nonly project A content');
      const readB = storeB.doc_read({ key: 'shared-doc' });
      assert.equal(readB.ok, true);
      assert.equal(readB.doc.body, '# Project B\n\nonly project B content');

      const listA = storeA.doc_list({});
      assert.equal(listA.ok, true);
      assert.equal(listA.total, 1);
      assert.equal(listA.items[0].project, undefined);
      assert.equal(listA.items[0].key, 'shared-doc');
      const listB = storeB.doc_list({});
      assert.equal(listB.ok, true);
      assert.equal(listB.total, 1);
      assert.equal(listB.items[0].key, 'shared-doc');
    } finally {
      try {
        storeB?.close();
      } finally {
        storeA.close();
      }
    }

    const markerBPath = path.join(localB.root, '.lavatory', 'project.json');
    fs.writeFileSync(
      markerBPath,
      `${JSON.stringify({ version: 99, id: localB.project })}\n`,
      'utf8',
    );

    assert.throws(
      () => resolveLocalProject({ cwd: localB.root, env }),
      (error) => {
        assert.equal(error?.code, 'LAVATORY_MARKER_INVALID');
        return true;
      },
    );

    const doctorResult = runCli(['doctor', '--json'], { cwd: localB.root, env });
    const doctorJson = assertJsonOutput(doctorResult, {
      label: 'doctor invalid marker --json',
      status: 1,
    });
    assert.equal(doctorJson.ok, false);
    assert.equal(doctorJson.code, 'LAVATORY_MARKER_INVALID');

    const resolvedA = resolveLocalProject({ cwd: localA.root, env });
    assert.equal(resolvedA.project, localA.project);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(localA.root, '.lavatory', 'project.json'), 'utf8')),
      { version: 1, id: localA.project },
    );
  });
});

test('Hook exception isolation keeps docs.sqlite intact and readable on malformed stdin', async () => {
  await withTempDir('lav-ready11-faults-hook-', async (tmp) => {
    const projectDir = path.join(tmp, 'project-root');
    fs.mkdirSync(projectDir, { recursive: true });
    const local = initLocalProject(projectDir);

    const seedStore = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      const saved = seedStore.doc_save({
        key: 'hook-safe-doc',
        title: 'Hook Safe Doc',
        body: '# Safe\n\nmust survive malformed hook input',
        source: 'lv-ready-11-faults-test',
        expected_version: 0,
      });
      assert.equal(saved.ok, true);
    } finally {
      seedStore.close();
    }

    const docsPath = path.join(local.dataDir, 'docs.sqlite');
    const beforeBytes = fs.readFileSync(docsPath);
    const hookEnv = controlledEnv({ LAVATORY_HOME: path.join(tmp, 'hook-home') });

    let hookResult;
    try {
      const stdout = execFileSync(process.execPath, [path.resolve('codex-residue-hook.mjs')], {
        cwd: local.root,
        env: hookEnv,
        input: '{bad-json',
        encoding: 'utf8',
      });
      hookResult = { status: 0, stdout, stderr: '' };
    } catch (error) {
      const stdout = error?.stdout === undefined || error?.stdout === null
        ? ''
        : String(error.stdout);
      const stderr = error?.stderr === undefined || error?.stderr === null
        ? ''
        : String(error.stderr);
      const status = typeof error?.status === 'number' ? error.status : 1;
      hookResult = { status, stdout, stderr };
    }

    assert.equal(hookResult.status, 0, `hook stderr: ${hookResult.stderr}`);
    assert.equal(hookResult.stdout, '');
    assert.equal(hookResult.stderr, '');
    assert.deepEqual(fs.readFileSync(docsPath), beforeBytes);

    const pragmaScript = [
      "import { DatabaseSync } from 'node:sqlite';",
      `const db = new DatabaseSync(${JSON.stringify(docsPath)}, { readOnly: true });`,
      'try {',
      "  const row = db.prepare('PRAGMA integrity_check').get();",
      '  process.stdout.write(JSON.stringify(row));',
      '} finally {',
      '  db.close();',
      '}',
    ].join('\n');
    const pragmaOutput = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', pragmaScript],
      { encoding: 'utf8' },
    );
    const pragmaRow = JSON.parse(pragmaOutput);
    const integrity = pragmaRow && typeof pragmaRow === 'object'
      ? Object.values(pragmaRow)[0]
      : undefined;
    assert.equal(integrity, 'ok');

    const reopened = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      const listed = reopened.doc_list({});
      assert.equal(listed.ok, true);
      assert.equal(listed.total, 1);
      assert.equal(listed.items[0].key, 'hook-safe-doc');
      const read = reopened.doc_read({ key: 'hook-safe-doc' });
      assert.equal(read.ok, true);
      assert.equal(read.doc.body, '# Safe\n\nmust survive malformed hook input');
    } finally {
      reopened.close();
    }
  });
});
