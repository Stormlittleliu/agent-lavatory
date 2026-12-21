import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { initLocalProject } from '../src/core/local-project.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';
import { listRetentionLog, purgeResidue } from '../src/capture/residue-retention.mjs';
import { RESIDUE_DB_FILE } from '../src/capture/residue-schema.mjs';

const CLI_PATH = fileURLToPath(new URL('../residue-cli.mjs', import.meta.url));

function cleanEnv(overrides = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('LAVATORY_') && !key.startsWith('PROJECT_DOCS_')) {
      env[key] = value;
    }
  }
  return { ...env, ...overrides };
}

function makeTempDir(t, prefix = 'lavatory-retention-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function baseEvent(overrides = {}) {
  return {
    host: 'codex',
    project: 'retention-test',
    session_id: 's1',
    event_type: 'UserPromptSubmit',
    turn: 't1',
    payload: { text: 'sensitive-payload-marker' },
    ...overrides,
  };
}

function runCli(args, { cwd, env = {} }) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    env: cleanEnv(env),
    encoding: 'utf8',
    windowsHide: true,
  });
}

test('dry-run is default, reports counts, and does not mutate events, highwater, or retention_log', (t) => {
  const dataDir = makeTempDir(t);
  const store = openResidueStore({ dataDir });
  store.appendEvents([
    baseEvent({ session_id: 's1', payload: { text: 'one' } }),
    baseEvent({ session_id: 's1', payload: { text: 'two' } }),
    baseEvent({ host: 'dsh', session_id: 's2', payload: { text: 'three' } }),
  ], { now: 1_700_000_001_000 });
  store.close();

  const dry = purgeResidue({ dataDir, session: 's1' });
  assert.equal(dry.ok, true);
  assert.equal(dry.applied, false);
  assert.equal(dry.dry_run, true);
  assert.equal(dry.matched_count, 2);
  assert.equal(dry.deleted_count, 0);
  assert.equal(dry.affected_sessions, 1);
  assert.deepEqual(dry.criteria, { session: 's1' });

  const db = new DatabaseSync(join(dataDir, RESIDUE_DB_FILE));
  try {
    const eventCount = db.prepare('SELECT COUNT(*) AS c FROM residue_events').get().c;
    const hwCount = db.prepare('SELECT COUNT(*) AS c FROM residue_seq_highwater').get().c;
    const logCount = db.prepare('SELECT COUNT(*) AS c FROM retention_log').get().c;
    assert.equal(Number(eventCount), 3);
    assert.equal(Number(hwCount), 0);
    assert.equal(Number(logCount), 0);
  } finally {
    db.close();
  }
});

test('purge rejects missing criteria, invalid inputs, and semantic criteria', (t) => {
  const dataDir = makeTempDir(t);
  assert.throws(() => purgeResidue({ dataDir }), /At least one/);
  assert.throws(() => purgeResidue({ dataDir, host: 'unknown-host' }), /host/);
  assert.throws(() => purgeResidue({ dataDir, session: '' }), /session/);
  assert.throws(() => purgeResidue({ dataDir, session: 'bad\u0000id' }), /session/);
  assert.throws(() => purgeResidue({ dataDir, before: 'not-an-iso-date' }), /ISO-8601/);
  assert.throws(() => purgeResidue({ dataDir, before: '2026-02-30T00:00:00Z' }), /calendar/);
  assert.throws(() => purgeResidue({ dataDir, session: 's1', apply: 'yes' }), /boolean/);
  assert.throws(() => purgeResidue({ dataDir, session: 's1', query: 'secret' }), /Unknown purge option/);
  assert.throws(() => purgeResidue({ dataDir, session: 's1', event_type: 'Stop' }), /Unknown purge option/);
});

test('apply deletes matching events, records highwater, logs metadata only, and prevents seq reuse', (t) => {
  const dataDir = makeTempDir(t);
  const store = openResidueStore({ dataDir });
  store.appendEvents([
    baseEvent({ host: 'codex', session_id: 's1', payload: { text: 'SECRET_TOKEN_ALPHA' } }),
    baseEvent({ host: 'codex', session_id: 's1', payload: { text: 'SECRET_TOKEN_BETA' } }),
    baseEvent({ host: 'codex', session_id: 's1', payload: { text: 'SECRET_TOKEN_GAMMA' } }),
    baseEvent({ host: 'dsh', session_id: 's1', payload: { text: 'DSH_SAME_SESSION_ID' } }),
    baseEvent({ host: 'codex', session_id: 's2', payload: { text: 'KEEP_ME' } }),
  ], { now: 1_700_000_001_000 });
  store.close();

  const applied = purgeResidue({
    dataDir,
    session: 's1',
    apply: true,
    now: 1_700_000_099_000,
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.applied, true);
  assert.equal(applied.dry_run, false);
  assert.equal(applied.matched_count, 4);
  assert.equal(applied.deleted_count, 4);
  assert.equal(applied.affected_sessions, 2);
  assert.equal(applied.purged_at, 1_700_000_099_000);
  assert.ok(applied.retention_log_id >= 1);

  const db = new DatabaseSync(join(dataDir, RESIDUE_DB_FILE));
  try {
    const hwRows = db.prepare('SELECT host, session_id, max_seq FROM residue_seq_highwater ORDER BY host').all();
    assert.deepEqual(
      hwRows.map((r) => ({ host: r.host, session_id: r.session_id, max_seq: Number(r.max_seq) })),
      [
        { host: 'codex', session_id: 's1', max_seq: 3 },
        { host: 'dsh', session_id: 's1', max_seq: 1 },
      ],
    );
    const logs = db.prepare('SELECT id, purged_at, criteria_json, deleted_count FROM retention_log').all();
    assert.equal(logs.length, 1);
    assert.equal(Number(logs[0].purged_at), 1_700_000_099_000);
    assert.equal(Number(logs[0].deleted_count), 4);
    assert.deepEqual(JSON.parse(logs[0].criteria_json), { session: 's1' });
    assert.equal(logs[0].criteria_json.includes('SECRET_TOKEN'), false);
    assert.equal(logs[0].criteria_json.includes('DSH_SAME_SESSION_ID'), false);
  } finally {
    db.close();
  }

  const reopen = openResidueStore({ dataDir });
  const remainingS2 = reopen.readSession({ host: 'codex', session_id: 's2' });
  assert.equal(remainingS2.length, 1);
  assert.deepEqual(remainingS2[0].payload, { text: 'KEEP_ME' });

  const appended = reopen.appendEvents([
    baseEvent({ host: 'codex', session_id: 's1', payload: { text: 'NEW_CODEX' } }),
    baseEvent({ host: 'codex', session_id: 's1', payload: { text: 'NEW_CODEX_2' } }),
    baseEvent({ host: 'dsh', session_id: 's1', payload: { text: 'NEW_DSH' } }),
  ], { now: 1_700_000_100_000 });
  assert.deepEqual(appended.results.map((r) => r.seq), [4, 5, 2]);
  reopen.close();
});

test('highwater preserves MAX(existing, deleted_max) and prevents seq 0 reuse', (t) => {
  const dataDir = makeTempDir(t);
  const store = openResidueStore({ dataDir });
  store.appendEvents([
    baseEvent({ host: 'antigravity', session_id: 'zero-sess', seq: 0, payload: { text: 'z0' } }),
  ], { now: 1_700_000_001_000 });
  store.appendEvents([
    baseEvent({ host: 'codex', session_id: 'hw-sess', seq: 10, payload: { text: 's10' } }),
  ], { now: 1_700_000_001_000 });
  store.close();

  purgeResidue({ dataDir, session: 'zero-sess', apply: true, now: 1_700_000_002_000 });
  purgeResidue({ dataDir, session: 'hw-sess', apply: true, now: 1_700_000_002_000 });

  const store2 = openResidueStore({ dataDir });
  const afterZero = store2.appendEvents([
    baseEvent({ host: 'antigravity', session_id: 'zero-sess', payload: { text: 'z1' } }),
  ], { now: 1_700_000_003_000 });
  assert.equal(afterZero.results[0].seq, 1);

  store2.appendEvents([
    baseEvent({ host: 'codex', session_id: 'hw-sess', seq: 5, payload: { text: 's5' } }),
  ], { now: 1_700_000_004_000 });
  store2.close();

  purgeResidue({
    dataDir,
    host: 'codex',
    before: new Date(1_700_000_005_000).toISOString(),
    apply: true,
    now: 1_700_000_006_000,
  });

  const db = new DatabaseSync(join(dataDir, RESIDUE_DB_FILE));
  try {
    const hw = db
      .prepare('SELECT max_seq FROM residue_seq_highwater WHERE host = ? AND session_id = ?')
      .get('codex', 'hw-sess');
    assert.equal(Number(hw.max_seq), 10);
  } finally {
    db.close();
  }

  const store3 = openResidueStore({ dataDir });
  const nextAfterLowerPurge = store3.appendEvents([
    baseEvent({ host: 'codex', session_id: 'hw-sess', payload: { text: 'next' } }),
  ], { now: 1_700_000_007_000 });
  assert.equal(nextAfterLowerPurge.results[0].seq, 11);
  store3.close();
});

test('before and host filters purge strictly captured_at < before without touching newer events', (t) => {
  const dataDir = makeTempDir(t);
  const store = openResidueStore({ dataDir });
  store.appendEvents([
    baseEvent({ host: 'codex', session_id: 's1', payload: { text: 'old-codex' } }),
    baseEvent({ host: 'dsh', session_id: 's2', payload: { text: 'old-dsh' } }),
  ], { now: 1_700_000_010_000 });
  store.appendEvents([
    baseEvent({ host: 'codex', session_id: 's1', payload: { text: 'boundary-codex' } }),
  ], { now: 1_700_000_020_000 });
  store.close();

  const cutoff = new Date(1_700_000_020_000).toISOString();
  const res = purgeResidue({ dataDir, host: 'codex', before: cutoff, apply: true, now: 1_700_000_030_000 });
  assert.equal(res.deleted_count, 1);

  const store2 = openResidueStore({ dataDir });
  const codexEvents = store2.readSession({ host: 'codex', session_id: 's1' });
  const dshEvents = store2.readSession({ host: 'dsh', session_id: 's2' });
  assert.deepEqual(codexEvents.map((e) => e.seq), [2]);
  assert.deepEqual(dshEvents.map((e) => e.seq), [1]);
  const appended = store2.appendEvents([
    baseEvent({ host: 'codex', session_id: 's1', payload: { text: 'after-partial' } }),
  ]);
  assert.equal(appended.results[0].seq, 3);
  store2.close();
});

test('apply transaction rolls back highwater and delete together on retention_log failure', (t) => {
  const dataDir = makeTempDir(t);
  const store = openResidueStore({ dataDir });
  store.appendEvents([
    baseEvent({ session_id: 'tx-s1', payload: { text: 'keep-on-rollback' } }),
  ], { now: 1_700_000_001_000 });
  store.close();

  const db = new DatabaseSync(join(dataDir, RESIDUE_DB_FILE));
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS retention_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        purged_at INTEGER NOT NULL,
        criteria_json TEXT NOT NULL,
        deleted_count INTEGER NOT NULL
      );
      CREATE TRIGGER fail_retention_log BEFORE INSERT ON retention_log
      BEGIN
        SELECT RAISE(ABORT, 'simulated failure');
      END;
    `);
  } finally {
    db.close();
  }

  assert.throws(() => purgeResidue({ dataDir, session: 'tx-s1', apply: true }), /simulated failure/);

  const verifyDb = new DatabaseSync(join(dataDir, RESIDUE_DB_FILE));
  try {
    const events = verifyDb.prepare('SELECT COUNT(*) AS c FROM residue_events').get().c;
    const hw = verifyDb.prepare('SELECT COUNT(*) AS c FROM residue_seq_highwater').get().c;
    const logs = verifyDb.prepare('SELECT COUNT(*) AS c FROM retention_log').get().c;
    assert.equal(Number(events), 1);
    assert.equal(Number(hw), 0);
    assert.equal(Number(logs), 0);
  } finally {
    verifyDb.close();
  }
});

test('CLI purge subcommand supports dry-run default, --apply, validation, and local .lavatory project', (t) => {
  const root = makeTempDir(t, 'lavatory-retention-cli-');
  const dataDir = join(root, 'data');
  const cwd = join(root, 'cwd');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });

  const store = openResidueStore({ dataDir });
  store.appendEvents([
    baseEvent({ host: 'codex', session_id: 'cli-s1', payload: { text: 'cli-1' } }),
    baseEvent({ host: 'codex', session_id: 'cli-s1', payload: { text: 'cli-2' } }),
    baseEvent({ host: 'dsh', session_id: 'cli-s2', payload: { text: 'cli-3' } }),
  ], { now: 1_700_000_001_000 });
  store.close();

  const missingCriteria = runCli(['purge'], { cwd, env: { LAVATORY_HOME: dataDir } });
  assert.equal(missingCriteria.status, 1);
  assert.match(missingCriteria.stderr, /Usage: lavatory-residue/);

  const badFlag = runCli(['purge', '--project', 'retention-test'], { cwd, env: { LAVATORY_HOME: dataDir } });
  assert.equal(badFlag.status, 1);
  assert.match(badFlag.stderr, /Unknown option/);

  const dryRun = runCli(['purge', '--host', 'codex'], { cwd, env: { LAVATORY_HOME: dataDir } });
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const dryParsed = JSON.parse(dryRun.stdout);
  assert.equal(dryParsed.dry_run, true);
  assert.equal(dryParsed.applied, false);
  assert.equal(dryParsed.matched_count, 2);
  assert.equal(dryParsed.deleted_count, 0);

  const applyRun = runCli(
    ['purge', '--host', 'codex', '--before', '2025-01-01T00:00:00Z', '--apply'],
    { cwd, env: { LAVATORY_HOME: dataDir } },
  );
  assert.equal(applyRun.status, 0, applyRun.stderr);
  const applyParsed = JSON.parse(applyRun.stdout);
  assert.equal(applyParsed.applied, true);
  assert.equal(applyParsed.deleted_count, 2);
  assert.equal(applyParsed.affected_sessions, 1);

  const logs = listRetentionLog({ dataDir });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].deleted_count, 2);
  assert.equal(logs[0].criteria.host, 'codex');
  assert.equal(logs[0].criteria.before, '2025-01-01T00:00:00Z');

  // Verify local .lavatory/ project support in CLI
  const localRoot = join(root, 'local-repo');
  mkdirSync(localRoot, { recursive: true });
  const local = initLocalProject(localRoot);
  const localStore = openResidueStore({ dataDir: local.dataDir });
  localStore.appendEvents([
    baseEvent({ project: local.project, host: 'codex', session_id: 'local-s1', payload: { text: 'local' } }),
  ], { now: 1_700_000_001_000 });
  localStore.close();

  const localPurge = runCli(['purge', '--session', 'local-s1', '--apply'], { cwd: localRoot });
  assert.equal(localPurge.status, 0, localPurge.stderr);
  assert.equal(JSON.parse(localPurge.stdout).deleted_count, 1);

  const localStoreAfter = openResidueStore({ dataDir: local.dataDir });
  const nextLocal = localStoreAfter.appendEvents([
    baseEvent({ project: local.project, host: 'codex', session_id: 'local-s1', payload: { text: 'after' } }),
  ], { now: 1_700_000_002_000 });
  assert.equal(nextLocal.results[0].seq, 2);
  localStoreAfter.close();
});
