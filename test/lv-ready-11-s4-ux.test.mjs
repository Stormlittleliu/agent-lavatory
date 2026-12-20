import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/core/store.mjs';
import { resolveLocalProject } from '../src/core/local-project.mjs';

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

function isolatedEnv(tmp, extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) continue;
    env[key] = value;
  }
  return {
    ...env,
    LAVATORY_HOME: path.join(tmp, 'isolated-home'),
    ...extra,
  };
}

function assertJsonResult(result, label, expectedStatus = 0) {
  assert.equal(
    result.status,
    expectedStatus,
    `${label}: expected exit ${expectedStatus}, got ${result.status}; stdout=${result.stdout}; stderr=${result.stderr}`,
  );
  assert.equal(result.stderr, '', `${label}: expected empty stderr, got ${result.stderr}`);
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    assert.fail(`${label}: stdout is not valid JSON (${error.message}): ${result.stdout}`);
  }
}

function snapshotTree(root) {
  if (!fs.existsSync(root)) return [];
  const entries = [];
  const visit = (absDir, relDir) => {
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
        visit(fullPath, relPath);
      } else if (stat.isFile()) {
        entries.push(`${relPath}:${fs.readFileSync(fullPath).toString('base64')}`);
      } else {
        entries.push(`${relPath}:other`);
      }
    }
  };
  visit(root, '');
  entries.sort();
  return entries;
}

function relativeFiles(root) {
  if (!fs.existsSync(root)) return [];
  const files = [];
  const visit = (absDir, relDir) => {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(absDir, entry.name);
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      const stat = fs.lstatSync(fullPath);
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        visit(fullPath, relPath);
      } else {
        files.push(relPath);
      }
    }
  };
  visit(root, '');
  files.sort();
  return files;
}

async function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function initProject(projectDir, env) {
  fs.mkdirSync(projectDir, { recursive: true });
  const result = runCli(['init'], { cwd: projectDir, env });
  assert.equal(
    result.status,
    0,
    `init: expected exit 0, got ${result.status}; stdout=${result.stdout}; stderr=${result.stderr}`,
  );
  assert.equal(result.stderr, '', `init: expected empty stderr, got ${result.stderr}`);
  const initJson = JSON.parse(result.stdout);
  const lavatoryDir = path.join(projectDir, '.lavatory');
  assert.equal(fs.existsSync(lavatoryDir), true);
  assert.equal(fs.statSync(lavatoryDir).isDirectory(), true);
  const local = resolveLocalProject({ cwd: projectDir, env });
  assert.ok(local, 'resolveLocalProject must find the initialized project');
  assert.equal(local.project, initJson.project);
  return local;
}

function saveDemoDocs(local, handoffBody, decisionBody) {
  const store = openStore({ dataDir: local.dataDir, project: local.project });
  try {
    const handoff = store.doc_save({
      key: 'handoff',
      title: 'S4 Demo Handoff',
      body: handoffBody,
      source: 'lv-ready-11-s4-ux-test',
      expected_version: 0,
      kind: 'handoff',
    });
    assert.equal(handoff.ok, true, `doc_save handoff failed: ${JSON.stringify(handoff)}`);
    const decision = store.doc_save({
      key: 'decision',
      title: 'S4 Demo Decision',
      body: decisionBody,
      source: 'lv-ready-11-s4-ux-test',
      expected_version: 0,
      kind: 'decision',
    });
    assert.equal(decision.ok, true, `doc_save decision failed: ${JSON.stringify(decision)}`);
  } finally {
    store.close();
  }
}

function createRestoredFixture(tmp, env, prefix) {
  const sourceDir = path.join(tmp, `${prefix}-source`);
  const local = initProject(sourceDir, env);
  const handoffBody =
    '# S4 No-Plugin Handoff\n\nHANDOFF_BODY_S4_NO_PLUGIN\n\nContinue from the restored local store.';
  const decisionBody =
    '# S4 No-Plugin Decision\n\nDECISION_BODY_S4_NO_PLUGIN\n\nRecover with local CLI only.';
  saveDemoDocs(local, handoffBody, decisionBody);

  const refresh = assertJsonResult(
    runCli(['refresh', '--json'], { cwd: sourceDir, env }),
    `${prefix} refresh --json`,
  );
  assert.equal(refresh.ok, true);

  const backupDir = path.join(tmp, `${prefix}-backup`);
  const backup = assertJsonResult(
    runCli(['backup', backupDir, '--json'], { cwd: sourceDir, env }),
    `${prefix} backup --json`,
  );
  assert.equal(backup.ok, true);
  assert.equal(backup.counts.docs_active, 2);

  const restoredDir = path.join(tmp, `${prefix}-restored`);
  const restore = assertJsonResult(
    runCli(['restore', backupDir, restoredDir, '--apply', '--json'], { cwd: tmp, env }),
    `${prefix} restore --apply --json`,
  );
  assert.equal(restore.ok, true);
  assert.equal(restore.apply, true);
  assert.equal(restore.handoff_refreshed, true);
  assert.equal(restore.project_id, local.project);

  return { sourceDir, local, backupDir, restoredDir, handoffBody, decisionBody };
}

test('S4 doctor plain-text and --json coexist on uninitialized dir without touching it', async () => {
  await withTempDir('lav-s4-doctor-', async (tmp) => {
    const env = isolatedEnv(tmp);
    const projectDir = path.join(tmp, 'uninitialized-project');
    fs.mkdirSync(projectDir, { recursive: true });

    const before = snapshotTree(projectDir);
    assert.deepEqual(before, []);

    const plain = runCli(['doctor'], { cwd: projectDir, env });
    assert.equal(
      plain.status,
      0,
      `doctor plain: expected exit 0, got ${plain.status}; stdout=${plain.stdout}; stderr=${plain.stderr}`,
    );
    assert.equal(plain.stderr, '', `doctor plain: expected empty stderr, got ${plain.stderr}`);
    assert.match(plain.stdout, /state:\s*uninitialized/);
    assert.match(plain.stdout, /unverified:/i);
    assert.match(plain.stdout, /lavatory init/);

    const json = assertJsonResult(
      runCli(['doctor', '--json'], { cwd: projectDir, env }),
      'doctor --json on uninitialized dir',
    );
    assert.equal(json.state, 'uninitialized');
    assert.equal(json.reason_code, 'NO_LAVATORY_FOUND');
    assert.ok(Array.isArray(json.unverified));
    assert.ok(json.unverified.length > 0);
    assert.ok(json.next_steps.some((step) => step.includes('lavatory init')));

    assert.deepEqual(snapshotTree(projectDir), before);
    assert.equal(fs.existsSync(path.join(projectDir, '.lavatory')), false);
  });
});

test('S4 model-free full lifecycle demo: init, confirm, write, refresh, backup, preview-guide, restore', async () => {
  await withTempDir('lav-s4-lifecycle-', async (tmp) => {
    const env = isolatedEnv(tmp);
    const projectDir = path.join(tmp, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const handoffBody =
      '# S4 Demo Handoff\n\nHANDOFF_BODY_S4_LIFECYCLE\n\nResume with the local CLI.';
    const decisionBody =
      '# S4 Demo Decision\n\nDECISION_BODY_S4_LIFECYCLE\n\nLocal storage is the source of truth.';

    // Step 1 (init): lavatory init creates .lavatory/.
    const initResult = runCli(['init'], { cwd: projectDir, env });
    assert.equal(
      initResult.status,
      0,
      `init: expected exit 0, got ${initResult.status}; stdout=${initResult.stdout}; stderr=${initResult.stderr}`,
    );
    assert.equal(initResult.stderr, '', `init: expected empty stderr, got ${initResult.stderr}`);
    const initJson = JSON.parse(initResult.stdout);
    const lavatoryDir = path.join(projectDir, '.lavatory');
    assert.equal(fs.existsSync(lavatoryDir), true);
    assert.equal(fs.statSync(lavatoryDir).isDirectory(), true);
    const local = resolveLocalProject({ cwd: projectDir, env });
    assert.ok(local, 'resolveLocalProject must find the initialized project');
    assert.equal(local.project, initJson.project);
    assert.equal(fs.existsSync(local.dataDir), true);

    // Step 2 (confirm): fresh initialized project reports healthy empty state.
    const doctorEmpty = assertJsonResult(
      runCli(['doctor', '--json'], { cwd: projectDir, env }),
      'doctor --json after init',
    );
    assert.equal(doctorEmpty.state, 'healthy');
    assert.equal(doctorEmpty.reason_code, 'LOCAL_INITIALIZED_EMPTY');

    // Step 3 (write & read): save handoff + decision docs, then read through CLI.
    saveDemoDocs(local, handoffBody, decisionBody);

    const listAfterWrite = assertJsonResult(
      runCli(['list', '--json'], { cwd: projectDir, env }),
      'list --json after saving docs',
    );
    assert.equal(listAfterWrite.ok, true);
    assert.equal(listAfterWrite.project, local.project);
    assert.equal(listAfterWrite.total, 2);
    assert.deepEqual(
      listAfterWrite.items.map((item) => item.key).sort(),
      ['decision', 'handoff'],
    );

    for (const [key, expectedKind, expectedBody] of [
      ['handoff', 'handoff', handoffBody],
      ['decision', 'decision', decisionBody],
    ]) {
      const readJson = assertJsonResult(
        runCli(['read', key, '--json'], { cwd: projectDir, env }),
        `read ${key} --json after saving docs`,
      );
      assert.equal(readJson.ok, true);
      assert.equal(readJson.project, local.project);
      assert.equal(readJson.doc.key, key);
      assert.equal(readJson.doc.kind, expectedKind);
      assert.equal(readJson.doc.body, expectedBody);
    }

    // Step 4 (restart & handoff): refresh regenerates HANDOFF.md with both keys.
    const refreshJson = assertJsonResult(
      runCli(['refresh', '--json'], { cwd: projectDir, env }),
      'refresh --json',
    );
    assert.equal(refreshJson.ok, true);
    assert.equal(refreshJson.updated, true);
    const handoffSnapshotPath = path.join(projectDir, '.lavatory', 'HANDOFF.md');
    assert.equal(fs.existsSync(handoffSnapshotPath), true);
    const handoffSnapshot = fs.readFileSync(handoffSnapshotPath, 'utf8');
    assert.ok(handoffSnapshot.includes('handoff'));
    assert.ok(handoffSnapshot.includes('decision'));
    assert.ok(handoffSnapshot.includes('handoff@1'));
    assert.ok(handoffSnapshot.includes('decision@1'));

    // Step 5 (backup): external backup captures both active docs.
    const backupDir = path.join(tmp, 'backup-external');
    const backupJson = assertJsonResult(
      runCli(['backup', backupDir, '--json'], { cwd: projectDir, env }),
      'backup --json',
    );
    assert.equal(backupJson.ok, true);
    assert.equal(backupJson.project_id, local.project);
    assert.equal(backupJson.counts.docs_active, 2);
    assert.equal(fs.existsSync(path.join(backupDir, 'manifest.json')), true);

    // Step 6 (disable / uninstall-retain): preview-guide is read-only, then wipe local dir.
    const beforePreview = snapshotTree(projectDir);
    const previewJson = assertJsonResult(
      runCli(['init', '--preview-guide'], { cwd: projectDir, env }),
      'init --preview-guide',
    );
    assert.equal(previewJson.ok, true);
    assert.equal(previewJson.preview.ok, true);
    assert.equal(previewJson.preview.action, 'create');
    assert.deepEqual(snapshotTree(projectDir), beforePreview);

    fs.rmSync(path.join(projectDir, '.lavatory'), {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
    assert.equal(fs.existsSync(path.join(projectDir, '.lavatory')), false);
    assert.equal(resolveLocalProject({ cwd: projectDir, env }), null);
    assert.equal(fs.existsSync(path.join(backupDir, 'manifest.json')), true);

    // Step 7 (reinstall / restore): restore from external backup into a new directory.
    const restoredDir = path.join(tmp, 'restored-project');
    const restoreJson = assertJsonResult(
      runCli(['restore', backupDir, restoredDir, '--apply', '--json'], { cwd: tmp, env }),
      'restore --apply --json',
    );
    assert.equal(restoreJson.ok, true);
    assert.equal(restoreJson.apply, true);
    assert.equal(restoreJson.handoff_refreshed, true);
    assert.equal(restoreJson.project_id, local.project);
    assert.equal(restoreJson.counts.docs_active, 2);

    const doctorRestored = assertJsonResult(
      runCli(['doctor', '--json'], { cwd: restoredDir, env }),
      'doctor --json in restored project',
    );
    assert.equal(doctorRestored.state, 'healthy');
    assert.equal(doctorRestored.reason_code, 'LOCAL_HEALTHY');

    const listRestored = assertJsonResult(
      runCli(['list', '--json'], { cwd: restoredDir, env }),
      'list --json in restored project',
    );
    assert.equal(listRestored.ok, true);
    assert.equal(listRestored.project, local.project);
    assert.equal(listRestored.total, 2);
    const restoredByKey = Object.fromEntries(
      listRestored.items.map((item) => [item.key, item]),
    );
    assert.deepEqual(Object.keys(restoredByKey).sort(), ['decision', 'handoff']);
    assert.equal(restoredByKey.handoff.kind, 'handoff');
    assert.equal(restoredByKey.handoff.title, 'S4 Demo Handoff');
    assert.equal(restoredByKey.handoff.version, 1);
    assert.equal(restoredByKey.handoff.status, 'active');
    assert.equal(restoredByKey.decision.kind, 'decision');
    assert.equal(restoredByKey.decision.title, 'S4 Demo Decision');
    assert.equal(restoredByKey.decision.version, 1);
    assert.equal(restoredByKey.decision.status, 'active');

    for (const [key, expectedKind, expectedBody] of [
      ['handoff', 'handoff', handoffBody],
      ['decision', 'decision', decisionBody],
    ]) {
      const readJson = assertJsonResult(
        runCli(['read', key, '--json'], { cwd: restoredDir, env }),
        `read ${key} --json in restored project`,
      );
      assert.equal(readJson.ok, true);
      assert.equal(readJson.project, local.project);
      assert.equal(readJson.doc.key, key);
      assert.equal(readJson.doc.kind, expectedKind);
      assert.equal(readJson.doc.body, expectedBody);
      assert.equal(readJson.doc.status, 'active');
    }
  });
});

test('S4 no-plugin degradation: plain CLI and HANDOFF.md recover restored handoff and decision', async () => {
  await withTempDir('lav-s4-noplugin-', async (tmp) => {
    const env = isolatedEnv(tmp);
    const { restoredDir, handoffBody, decisionBody } = createRestoredFixture(
      tmp,
      env,
      'noplugin',
    );

    const snapshotPath = path.join(restoredDir, '.lavatory', 'HANDOFF.md');
    assert.equal(fs.existsSync(snapshotPath), true);
    const snapshot = fs.readFileSync(snapshotPath, 'utf8');
    assert.ok(snapshot.includes('handoff@1'));
    assert.ok(snapshot.includes('decision@1'));
    assert.ok(snapshot.includes(handoffBody));
    assert.ok(snapshot.includes(decisionBody));

    const listResult = runCli(['list'], { cwd: restoredDir, env });
    assert.equal(
      listResult.status,
      0,
      `plain list: expected exit 0, got ${listResult.status}; stdout=${listResult.stdout}; stderr=${listResult.stderr}`,
    );
    assert.equal(
      listResult.stderr,
      '',
      `plain list: expected empty stderr, got ${listResult.stderr}`,
    );
    const list = JSON.parse(listResult.stdout);
    assert.ok(Array.isArray(list));
    assert.deepEqual(
      list.map((item) => item.key).sort(),
      ['decision', 'handoff'],
    );
    const listByKey = Object.fromEntries(list.map((item) => [item.key, item]));
    assert.equal(listByKey.handoff.kind, 'handoff');
    assert.equal(listByKey.decision.kind, 'decision');
    assert.equal(listByKey.handoff.status, 'active');
    assert.equal(listByKey.decision.status, 'active');

    for (const [key, expectedBody] of [
      ['handoff', handoffBody],
      ['decision', decisionBody],
    ]) {
      const readResult = runCli(['read', key], { cwd: restoredDir, env });
      assert.equal(
        readResult.status,
        0,
        `plain read ${key}: expected exit 0, got ${readResult.status}; stdout=${readResult.stdout}; stderr=${readResult.stderr}`,
      );
      assert.equal(
        readResult.stderr,
        '',
        `plain read ${key}: expected empty stderr, got ${readResult.stderr}`,
      );
      assert.equal(readResult.stdout, expectedBody);
    }

    const doctorResult = runCli(['doctor'], { cwd: restoredDir, env });
    assert.equal(
      doctorResult.status,
      0,
      `plain doctor: expected exit 0, got ${doctorResult.status}; stdout=${doctorResult.stdout}; stderr=${doctorResult.stderr}`,
    );
    assert.equal(
      doctorResult.stderr,
      '',
      `plain doctor: expected empty stderr, got ${doctorResult.stderr}`,
    );
    assert.match(doctorResult.stdout, /state:\s*healthy/);
    assert.match(doctorResult.stdout, /reason_code:\s*LOCAL_HEALTHY/);
    assert.match(doctorResult.stdout, /unverified:/i);
  });
});

test('S4 missing HANDOFF.md only: doctor stays healthy and refresh regenerates snapshot', async () => {
  await withTempDir('lav-s4-missing-snapshot-', async (tmp) => {
    const env = isolatedEnv(tmp);
    const projectDir = path.join(tmp, 'project');
    const local = initProject(projectDir, env);
    saveDemoDocs(
      local,
      '# S4 Missing Snapshot Handoff\n\nHANDOFF_BODY_S4_MISSING_SNAPSHOT',
      '# S4 Missing Snapshot Decision\n\nDECISION_BODY_S4_MISSING_SNAPSHOT',
    );

    const initialRefresh = assertJsonResult(
      runCli(['refresh', '--json'], { cwd: projectDir, env }),
      'initial refresh --json',
    );
    assert.equal(initialRefresh.ok, true);

    const snapshotPath = path.join(projectDir, '.lavatory', 'HANDOFF.md');
    const docsPath = path.join(local.dataDir, 'docs.sqlite');
    assert.equal(fs.existsSync(snapshotPath), true);
    assert.equal(fs.existsSync(docsPath), true);

    fs.rmSync(snapshotPath, { force: true });
    assert.equal(fs.existsSync(snapshotPath), false);
    assert.equal(fs.existsSync(docsPath), true);

    const doctor = assertJsonResult(
      runCli(['doctor', '--json'], { cwd: projectDir, env }),
      'doctor --json with HANDOFF.md missing',
    );
    assert.equal(doctor.state, 'healthy');
    assert.equal(doctor.reason_code, 'LOCAL_HEALTHY');
    assert.equal(doctor.docsDbExists, true);

    const regenerated = assertJsonResult(
      runCli(['refresh', '--json'], { cwd: projectDir, env }),
      'refresh --json regenerates HANDOFF.md',
    );
    assert.equal(regenerated.ok, true);
    assert.equal(regenerated.updated, true);
    assert.equal(fs.existsSync(snapshotPath), true);
    const text = fs.readFileSync(snapshotPath, 'utf8');
    assert.ok(text.includes('handoff@1'));
    assert.ok(text.includes('decision@1'));
    assert.ok(text.includes('HANDOFF_BODY_S4_MISSING_SNAPSHOT'));
    assert.ok(text.includes('DECISION_BODY_S4_MISSING_SNAPSHOT'));

    const leftovers = fs
      .readdirSync(path.join(projectDir, '.lavatory'))
      .filter((name) => name.startsWith('.HANDOFF.md.') && name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  });
});

test('S4 missing docs.sqlite with HANDOFF.md snapshot reports error, never healthy', async () => {
  await withTempDir('lav-s4-missing-db-', async (tmp) => {
    const env = isolatedEnv(tmp);
    const projectDir = path.join(tmp, 'project');
    const local = initProject(projectDir, env);
    saveDemoDocs(
      local,
      '# S4 Missing DB Handoff\n\nHANDOFF_BODY_S4_MISSING_DB',
      '# S4 Missing DB Decision\n\nDECISION_BODY_S4_MISSING_DB',
    );

    const refresh = assertJsonResult(
      runCli(['refresh', '--json'], { cwd: projectDir, env }),
      'refresh --json before deleting docs.sqlite',
    );
    assert.equal(refresh.ok, true);

    const snapshotPath = path.join(projectDir, '.lavatory', 'HANDOFF.md');
    const docsPath = path.join(local.dataDir, 'docs.sqlite');
    assert.equal(fs.existsSync(snapshotPath), true);
    assert.equal(fs.existsSync(docsPath), true);

    fs.rmSync(docsPath, { force: true });
    assert.equal(fs.existsSync(docsPath), false);
    assert.equal(fs.existsSync(snapshotPath), true);

    const doctor = assertJsonResult(
      runCli(['doctor', '--json'], { cwd: projectDir, env }),
      'doctor --json with docs.sqlite missing and snapshot present',
    );
    assert.equal(doctor.state, 'error');
    assert.equal(doctor.reason_code, 'DOCS_DB_MISSING_WITH_SNAPSHOT');
    assert.notEqual(doctor.state, 'healthy');
    assert.equal(doctor.docsDbExists, false);
    assert.ok(Array.isArray(doctor.warnings));
    assert.ok(
      doctor.warnings.some((warning) => warning.code === 'DOCS_DB_MISSING_WITH_SNAPSHOT'),
    );
  });
});

test('S4 agent read-only troubleshooting sequence exits 0 with valid JSON and creates no local files', async () => {
  await withTempDir('lav-s4-readonly-', async (tmp) => {
    const env = isolatedEnv(tmp);
    const projectDir = path.join(tmp, 'project');
    const local = initProject(projectDir, env);
    const localDir = path.join(projectDir, '.lavatory', 'local');
    assert.equal(fs.existsSync(localDir), true);

    const beforeSnapshot = snapshotTree(localDir);
    const beforeFiles = relativeFiles(localDir);

    const checks = [
      {
        args: ['doctor', '--json'],
        label: 'doctor --json',
        verify(json) {
          assert.equal(json.state, 'healthy');
          assert.equal(json.reason_code, 'LOCAL_INITIALIZED_EMPTY');
        },
      },
      {
        args: ['storage', 'inspect', '--json'],
        label: 'storage inspect --json',
        verify(json) {
          assert.equal(json.ok, true);
          assert.equal(json.initialized, true);
          assert.equal(json.project_id, local.project);
        },
      },
      {
        args: ['logs', '--last', '10', '--json'],
        label: 'logs --last 10 --json',
        verify(json) {
          assert.equal(json.ok, true);
          assert.ok(Array.isArray(json.events));
        },
      },
      {
        args: ['support-bundle', '--preview', '--json'],
        label: 'support-bundle --preview --json',
        verify(json) {
          assert.equal(json.ok, true);
          assert.equal(json.apply, false);
          assert.match(json.preview_sha256, /^[0-9a-f]{64}$/);
        },
      },
    ];

    for (const check of checks) {
      const json = assertJsonResult(
        runCli(check.args, { cwd: projectDir, env }),
        check.label,
      );
      assert.equal(typeof json, 'object');
      assert.notEqual(json, null);
      check.verify(json);
      assert.deepEqual(
        snapshotTree(localDir),
        beforeSnapshot,
        `${check.label} must not modify .lavatory/local/`,
      );
      assert.deepEqual(
        relativeFiles(localDir),
        beforeFiles,
        `${check.label} must not create files inside .lavatory/local/`,
      );
    }
  });
});
