import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  SCHEMA_VERSION,
  initWorkspace,
  readMap,
  saveCard,
  setFocus,
  applyBatch,
  patchCard,
  archiveCard,
  promoteRestaurant,
  clearInboxItem,
  renderHandoff,
  exportMarkdown,
} from '../../src/core/lav-engine.mjs';

const ENGINE_PATH = path.resolve('src/core/lav-engine.mjs');

function makeTempDir(prefix = 'lav-upgrade-guard-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

function workspacePaths(dir) {
  const lavatory = path.join(dir, '.lavatory');
  const internal = path.join(lavatory, '.internal');
  const tools = path.join(lavatory, 'tools');
  return {
    root: dir,
    lavatory,
    internal,
    tools,
    inbox: path.join(lavatory, 'inbox'),
    dbPath: path.join(internal, 'lavatory.sqlite'),
    projectJsonPath: path.join(internal, 'project.json'),
    enginePath: path.join(internal, 'lav-engine.mjs'),
    shimPath: path.join(tools, 'lav.mjs'),
    handoffPath: path.join(lavatory, 'HANDOFF.md'),
    gitignorePath: path.join(dir, '.gitignore'),
  };
}

function hashFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function snapshotFiles(filePaths) {
  const out = {};
  for (const [label, filePath] of Object.entries(filePaths)) {
    out[label] = hashFile(filePath);
  }
  return out;
}

function snapshotTree(dir) {
  const out = {};
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!fs.existsSync(cur)) continue;
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else {
        const rel = path.relative(dir, full).replace(/\\/g, '/');
        out[rel] = hashFile(full);
      }
    }
  }
  return out;
}

function alterDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try {
    fn(db);
  } finally {
    db.close();
  }
}

function setUserVersion(dbPath, version) {
  alterDb(dbPath, (db) => {
    db.exec(`PRAGMA user_version = ${version};`);
  });
}

function setMetaSchemaVersion(dbPath, version) {
  alterDb(dbPath, (db) => {
    db.prepare('UPDATE project_meta SET schema_version = ? WHERE id = 1').run(version);
  });
}

function readVersions(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const uv = db.prepare('PRAGMA user_version').get();
    const row = db.prepare('SELECT schema_version FROM project_meta WHERE id = 1').get();
    return {
      userVersion: Number(uv?.user_version ?? 0),
      metaSchemaVersion: row ? Number(row.schema_version) : null,
    };
  } finally {
    db.close();
  }
}

function runEngineCli(args, cwd) {
  return spawnSync(process.execPath, [ENGINE_PATH, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function seedWorkspace(dir, { projectId = 'guard-demo', summary = 'Upgrade guard fixture', domains = { core: 'Core logic' } } = {}) {
  const init = initWorkspace({ workspace: dir, projectId, projectSummary: summary, domains });
  assert.equal(init.ok, true);
  return init;
}

test('corrupt or structurally invalid legacy project.json is rejected and preserved (init --force does not bypass)', () => {
  const dir = makeTempDir();
  try {
    const p = workspacePaths(dir);
    fs.mkdirSync(p.internal, { recursive: true });
    fs.mkdirSync(p.tools, { recursive: true });
    fs.writeFileSync(p.shimPath, 'SENTINEL_SHIM\n', 'utf8');
    fs.writeFileSync(p.enginePath, 'SENTINEL_ENGINE\n', 'utf8');
    fs.writeFileSync(p.handoffPath, 'SENTINEL_HANDOFF\n', 'utf8');
    const sentinel = snapshotFiles({
      shim: p.shimPath,
      engine: p.enginePath,
      handoff: p.handoffPath,
      gitignore: p.gitignorePath,
    });

    const corrupt = '{"project_id":"RAW_SECRET_SENTINEL_741","broken"';
    fs.writeFileSync(p.projectJsonPath, corrupt, 'utf8');
    const r = initWorkspace({ workspace: dir, force: true });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'LEGACY_PROJECT_JSON_INVALID');
    assert.equal(fs.readFileSync(p.projectJsonPath, 'utf8'), corrupt);
    assert.equal(fs.existsSync(p.dbPath), false);
    assert.deepEqual(
      snapshotFiles({
        shim: p.shimPath,
        engine: p.enginePath,
        handoff: p.handoffPath,
        gitignore: p.gitignorePath,
      }),
      sentinel,
    );

    const cli = runEngineCli(['init', '--workspace', dir, '--force', '--json'], dir);
    assert.equal(cli.status, 1);
    const cliJson = JSON.parse(cli.stdout);
    assert.equal(cliJson.ok, false);
    assert.equal(cliJson.code, 'LEGACY_PROJECT_JSON_INVALID');
    assert.ok(!cli.stdout.includes('RAW_SECRET_SENTINEL_741'));
    assert.ok(!cli.stderr.includes('RAW_SECRET_SENTINEL_741'));
    assert.equal(fs.readFileSync(p.projectJsonPath, 'utf8'), corrupt);
    assert.equal(fs.existsSync(p.dbPath), false);

    const invalidShapes = [
      '[]',
      'null',
      '"just a string"',
      '{"project_id":123}',
      '{"project_id":""}',
      '{"project_summary":["no"]}',
      '{"domains":["bad"]}',
      '{"domains":{"core":{"not":"a string"}}}',
      '{"domains":{"__proto__":"not-safe"}}',
      '{"schema_version":"3"}',
      '{"unrelated":true}',
    ];
    for (const body of invalidShapes) {
      fs.writeFileSync(p.projectJsonPath, body, 'utf8');
      const bad = initWorkspace({ workspace: dir, force: true });
      assert.equal(bad.ok, false, `Expected rejection for ${body}`);
      assert.equal(bad.code, 'LEGACY_PROJECT_JSON_INVALID');
      assert.equal(fs.readFileSync(p.projectJsonPath, 'utf8'), body);
      assert.equal(fs.existsSync(p.dbPath), false);
    }

    const futureJson = JSON.stringify({
      schema_version: SCHEMA_VERSION + 1,
      project_id: 'future-json-secret',
      project_summary: 'RAW_FUTURE_SECRET_852',
      domains: { core: 'Core' },
    });
    fs.writeFileSync(p.projectJsonPath, futureJson, 'utf8');
    const future = initWorkspace({ workspace: dir, force: true });
    assert.equal(future.ok, false);
    assert.equal(future.code, 'LEGACY_PROJECT_JSON_FUTURE_SCHEMA');
    assert.equal(fs.readFileSync(p.projectJsonPath, 'utf8'), futureJson);
    assert.equal(fs.existsSync(p.dbPath), false);
    const futureCli = runEngineCli(['init', '--workspace', dir, '--force', '--json'], dir);
    assert.equal(futureCli.status, 1);
    const futureCliJson = JSON.parse(futureCli.stdout);
    assert.equal(futureCliJson.code, 'LEGACY_PROJECT_JSON_FUTURE_SCHEMA');
    assert.ok(!futureCli.stdout.includes('RAW_FUTURE_SECRET_852'));
    assert.equal(fs.readFileSync(p.projectJsonPath, 'utf8'), futureJson);

    const mixed = JSON.stringify({
      project_id: 'mixed-known-unknown',
      project_summary: 'Known fields are not enough to drop unknown ones',
      domains: { core: 'Core' },
      UNKNOWN_FIELD_SENTINEL_159: 'MIXED_VALUE_SENTINEL_753',
    });
    fs.writeFileSync(p.projectJsonPath, mixed, 'utf8');
    const mixedRes = initWorkspace({ workspace: dir, force: true });
    assert.equal(mixedRes.ok, false);
    assert.equal(mixedRes.code, 'LEGACY_PROJECT_JSON_INVALID');
    assert.ok(!JSON.stringify(mixedRes).includes('UNKNOWN_FIELD_SENTINEL_159'));
    assert.ok(!JSON.stringify(mixedRes).includes('MIXED_VALUE_SENTINEL_753'));
    assert.equal(fs.readFileSync(p.projectJsonPath, 'utf8'), mixed);
    assert.equal(fs.existsSync(p.dbPath), false);
  } finally {
    cleanupDir(dir);
  }
});

test('valid recognizable legacy project.json migrates into v3 and is removed only after readback confirmation', () => {
  const dir = makeTempDir();
  try {
    const p = workspacePaths(dir);
    fs.mkdirSync(p.internal, { recursive: true });
    const legacy = {
      project_id: 'migrated-project',
      project_summary: 'Migrated from old metadata file',
      domains: { ops: 'Operations', core: 'Core logic' },
    };
    fs.writeFileSync(p.projectJsonPath, JSON.stringify(legacy), 'utf8');

    const r = initWorkspace({ workspace: dir });
    assert.equal(r.ok, true);
    assert.equal(r.schema_version, SCHEMA_VERSION);
    assert.equal(fs.existsSync(p.projectJsonPath), false);
    assert.equal(fs.existsSync(p.dbPath), true);
    assert.equal(fs.existsSync(p.shimPath), true);
    assert.equal(fs.existsSync(p.enginePath), true);
    assert.equal(fs.existsSync(p.handoffPath), true);

    const versions = readVersions(p.dbPath);
    assert.equal(versions.userVersion, SCHEMA_VERSION);
    assert.equal(versions.metaSchemaVersion, SCHEMA_VERSION);

    const map = readMap({ workspace: dir });
    assert.equal(map.ok, true);
    assert.equal(map.project.project_id, 'migrated-project');
    assert.equal(map.project.project_summary, 'Migrated from old metadata file');
    assert.deepEqual(map.project.domains, legacy.domains);
  } finally {
    cleanupDir(dir);
  }
});

test('legacy project.json conflicting with existing database metadata is rejected and original files are preserved', () => {
  const dir = makeTempDir();
  try {
    seedWorkspace(dir, { projectId: 'db-owner', summary: 'Database wins', domains: { core: 'Core logic' } });
    const p = workspacePaths(dir);
    const dbCard = saveCard({
      workspace: dir,
      key: 'keep-me',
      category: 'concept',
      domain: 'core',
      title: 'Keep Me',
      summary: 'Existing card must survive rejected init',
      body: 'Existing database data must stay untouched.',
      expectedVersion: 0,
    });
    assert.equal(dbCard.ok, true);

    const conflicting = {
      schema_version: SCHEMA_VERSION,
      project_id: 'json-claimant',
      project_summary: 'CONFLICT_SECRET_SENTINEL_963',
      domains: { core: 'Different description' },
    };
    const conflictingText = JSON.stringify(conflicting);
    fs.writeFileSync(p.projectJsonPath, conflictingText, 'utf8');
    const before = snapshotFiles({
      db: p.dbPath,
      shim: p.shimPath,
      engine: p.enginePath,
      handoff: p.handoffPath,
      gitignore: p.gitignorePath,
      projectJson: p.projectJsonPath,
    });

    const r = initWorkspace({ workspace: dir, force: true });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'LEGACY_PROJECT_JSON_CONFLICT');
    assert.equal(fs.readFileSync(p.projectJsonPath, 'utf8'), conflictingText);
    assert.deepEqual(
      snapshotFiles({
        db: p.dbPath,
        shim: p.shimPath,
        engine: p.enginePath,
        handoff: p.handoffPath,
        gitignore: p.gitignorePath,
        projectJson: p.projectJsonPath,
      }),
      before,
    );

    const cli = runEngineCli(['init', '--workspace', dir, '--force', '--json'], dir);
    assert.equal(cli.status, 1);
    const cliJson = JSON.parse(cli.stdout);
    assert.equal(cliJson.ok, false);
    assert.equal(cliJson.code, 'LEGACY_PROJECT_JSON_CONFLICT');
    assert.ok(!cli.stdout.includes('CONFLICT_SECRET_SENTINEL_963'));
    assert.ok(!cli.stderr.includes('CONFLICT_SECRET_SENTINEL_963'));
    assert.equal(fs.readFileSync(p.projectJsonPath, 'utf8'), conflictingText);
    const map = readMap({ workspace: dir });
    assert.equal(map.project.project_id, 'db-owner');
    assert.ok(map.cards.some((c) => c.key === 'keep-me' && c.version === 1));
  } finally {
    cleanupDir(dir);
  }
});

test('each schema version field advancing beyond supported v3 is rejected without modifying artifacts', () => {
  for (const field of ['user_version', 'project_meta.schema_version']) {
    const dir = makeTempDir();
    try {
      seedWorkspace(dir, { projectId: `future-${field.replace(/\./g, '-')}` });
      const p = workspacePaths(dir);
      saveCard({
        workspace: dir,
        key: 'future-card',
        category: 'concept',
        domain: 'core',
        title: 'Future Card',
        summary: 'Should remain unchanged',
        body: 'No write may occur after a future schema version is detected.',
        expectedVersion: 0,
      });
      if (field === 'user_version') setUserVersion(p.dbPath, SCHEMA_VERSION + 1);
      else setMetaSchemaVersion(p.dbPath, SCHEMA_VERSION + 1);

      const before = snapshotFiles({
        db: p.dbPath,
        shim: p.shimPath,
        engine: p.enginePath,
        handoff: p.handoffPath,
        gitignore: p.gitignorePath,
      });
      const r = initWorkspace({ workspace: dir, force: true });
      assert.equal(r.ok, false, field);
      assert.equal(r.code, 'SCHEMA_VERSION_TOO_NEW', field);
      assert.deepEqual(
        snapshotFiles({
          db: p.dbPath,
          shim: p.shimPath,
          engine: p.enginePath,
          handoff: p.handoffPath,
          gitignore: p.gitignorePath,
        }),
        before,
        `${field} rejection must not change database, engine, shim, handoff, or gitignore`,
      );

      const cli = runEngineCli(['init', '--workspace', dir, '--force', '--json'], dir);
      assert.equal(cli.status, 1);
      const cliJson = JSON.parse(cli.stdout);
      assert.equal(cliJson.ok, false);
      assert.equal(cliJson.code, 'SCHEMA_VERSION_TOO_NEW');
      assert.deepEqual(
        snapshotFiles({
          db: p.dbPath,
          shim: p.shimPath,
          engine: p.enginePath,
          handoff: p.handoffPath,
          gitignore: p.gitignorePath,
        }),
        before,
      );
    } finally {
      cleanupDir(dir);
    }
  }
});

test('older unsupported schema versions are rejected and original database is preserved', () => {
  const cases = [
    { label: 'both older', apply: (dbPath) => { setUserVersion(dbPath, SCHEMA_VERSION - 1); setMetaSchemaVersion(dbPath, SCHEMA_VERSION - 1); } },
    { label: 'user_version older', apply: (dbPath) => { setUserVersion(dbPath, SCHEMA_VERSION - 1); } },
    { label: 'project_meta older', apply: (dbPath) => { setMetaSchemaVersion(dbPath, SCHEMA_VERSION - 1); } },
  ];
  for (const c of cases) {
    const dir = makeTempDir();
    try {
      seedWorkspace(dir, { projectId: 'old-schema-demo' });
      const p = workspacePaths(dir);
      c.apply(p.dbPath);
      const before = snapshotFiles({
        db: p.dbPath,
        shim: p.shimPath,
        engine: p.enginePath,
        handoff: p.handoffPath,
        gitignore: p.gitignorePath,
      });
      const r = initWorkspace({ workspace: dir, force: true });
      assert.equal(r.ok, false, c.label);
      assert.equal(r.code, 'SCHEMA_VERSION_UNSUPPORTED', c.label);
      assert.deepEqual(
        snapshotFiles({
          db: p.dbPath,
          shim: p.shimPath,
          engine: p.enginePath,
          handoff: p.handoffPath,
          gitignore: p.gitignorePath,
        }),
        before,
        c.label,
      );
    } finally {
      cleanupDir(dir);
    }
  }
});

test('empty new database file is preserved and initialized to supported v3', () => {
  const dir = makeTempDir();
  try {
    const p = workspacePaths(dir);
    fs.mkdirSync(p.internal, { recursive: true });
    fs.writeFileSync(p.dbPath, '');
    const r = initWorkspace({ workspace: dir, projectId: 'empty-new-db', domains: { core: 'Core' } });
    assert.equal(r.ok, true);
    assert.equal(r.schema_version, SCHEMA_VERSION);
    const versions = readVersions(p.dbPath);
    assert.equal(versions.userVersion, SCHEMA_VERSION);
    assert.equal(versions.metaSchemaVersion, SCHEMA_VERSION);
    const map = readMap({ workspace: dir });
    assert.equal(map.ok, true);
    assert.equal(map.project.project_id, 'empty-new-db');
  } finally {
    cleanupDir(dir);
  }
});

test('v3 SQLite with cards but no project_meta is rejected without guessing migration and preserves JSON and DB', () => {
  const dir = makeTempDir();
  try {
    seedWorkspace(dir, { projectId: 'no-meta-demo', domains: { core: 'Core' } });
    const p = workspacePaths(dir);
    const card = saveCard({
      workspace: dir,
      key: 'orphan-card',
      category: 'concept',
      domain: 'core',
      title: 'Orphan Card',
      summary: 'Card exists without project_meta',
      body: 'Migration must not be guessed from a missing metadata table.',
      expectedVersion: 0,
    });
    assert.equal(card.ok, true);
    alterDb(p.dbPath, (db) => {
      db.exec('DROP TABLE project_meta;');
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
    });
    const legacyJson = JSON.stringify({
      schema_version: SCHEMA_VERSION,
      project_id: 'legacy-claim',
      project_summary: 'Must not be migrated over a v3 database without project_meta',
      domains: { core: 'Legacy description' },
    });
    fs.writeFileSync(p.projectJsonPath, legacyJson, 'utf8');
    const before = snapshotFiles({
      db: p.dbPath,
      projectJson: p.projectJsonPath,
      shim: p.shimPath,
      engine: p.enginePath,
      handoff: p.handoffPath,
      gitignore: p.gitignorePath,
    });

    const init = initWorkspace({ workspace: dir, force: true });
    assert.equal(init.ok, false);
    assert.equal(init.code, 'SCHEMA_VERSION_INVALID');
    assert.equal(fs.readFileSync(p.projectJsonPath, 'utf8'), legacyJson);
    assert.deepEqual(
      snapshotFiles({
        db: p.dbPath,
        projectJson: p.projectJsonPath,
        shim: p.shimPath,
        engine: p.enginePath,
        handoff: p.handoffPath,
        gitignore: p.gitignorePath,
      }),
      before,
    );

    const write = saveCard({
      workspace: dir,
      key: 'blocked-write',
      category: 'concept',
      domain: 'core',
      title: 'Blocked Write',
      summary: 'Must be rejected when project_meta is missing',
      body: 'No fallback migration or silent default metadata.',
      expectedVersion: 0,
    });
    assert.equal(write.ok, false);
    assert.equal(write.code, 'SCHEMA_VERSION_INVALID');
    assert.equal(fs.readFileSync(p.projectJsonPath, 'utf8'), legacyJson);
    assert.deepEqual(
      snapshotFiles({
        db: p.dbPath,
        projectJson: p.projectJsonPath,
        shim: p.shimPath,
        engine: p.enginePath,
        handoff: p.handoffPath,
        gitignore: p.gitignorePath,
      }),
      before,
    );
  } finally {
    cleanupDir(dir);
  }
});

test('repeated init on supported v3 preserves cards, versions, focus, and project metadata', () => {
  const dir = makeTempDir();
  try {
    seedWorkspace(dir, {
      projectId: 'repeat-demo',
      summary: 'Repeated init must be non-destructive',
      domains: { core: 'Core logic' },
    });
    const p = workspacePaths(dir);
    const created = saveCard({
      workspace: dir,
      key: 'durable-card',
      category: 'decision',
      domain: 'core',
      title: 'Durable Card',
      summary: 'Version one summary',
      body: 'Original body content.',
      expectedVersion: 0,
    });
    assert.equal(created.ok, true);
    const updated = saveCard({
      workspace: dir,
      key: 'durable-card',
      category: 'decision',
      domain: 'core',
      title: 'Durable Card',
      summary: 'Version two summary',
      body: 'Updated body content.',
      expectedVersion: 1,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.card.version, 2);
    const f1 = setFocus({ workspace: dir, summary: 'Focus one' });
    assert.equal(f1.ok, true);
    const f2 = setFocus({ workspace: dir, summary: 'Focus two', nextSteps: ['Keep data'] });
    assert.equal(f2.ok, true);
    assert.equal(f2.card.version, 2);

    const r1 = initWorkspace({ workspace: dir });
    assert.equal(r1.ok, true);
    const r2 = initWorkspace({ workspace: dir, force: true });
    assert.equal(r2.ok, true);

    const db = new DatabaseSync(p.dbPath, { readOnly: true });
    try {
      const card = db.prepare('SELECT key, version, summary, body FROM cards WHERE key = ?').get('durable-card');
      assert.equal(card.key, 'durable-card');
      assert.equal(card.version, 2);
      assert.equal(card.summary, 'Version two summary');
      assert.equal(card.body, 'Updated body content.');
      const focus = db.prepare("SELECT key, version, summary FROM cards WHERE key = 'current'").get();
      assert.equal(focus.version, 2);
      assert.equal(focus.summary, 'Focus two');
      const meta = db.prepare('SELECT project_id, project_summary, domains_json, schema_version FROM project_meta WHERE id = 1').get();
      assert.equal(meta.project_id, 'repeat-demo');
      assert.equal(meta.project_summary, 'Repeated init must be non-destructive');
      assert.deepEqual(JSON.parse(meta.domains_json), { core: 'Core logic' });
      assert.equal(meta.schema_version, SCHEMA_VERSION);
    } finally {
      db.close();
    }
    const versions = readVersions(p.dbPath);
    assert.equal(versions.userVersion, SCHEMA_VERSION);
    assert.equal(versions.metaSchemaVersion, SCHEMA_VERSION);
    const map = readMap({ workspace: dir });
    assert.equal(map.ok, true);
    assert.equal(map.project.project_id, 'repeat-demo');
    assert.equal(map.project.project_summary, 'Repeated init must be non-destructive');
    assert.ok(map.cards.some((c) => c.key === 'durable-card' && c.version === 2));
  } finally {
    cleanupDir(dir);
  }
});

test('non-init write entry points reject before side effects on incompatible databases', () => {
  const dir = makeTempDir();
  try {
    seedWorkspace(dir, { projectId: 'write-guard-demo', domains: { core: 'Core logic' } });
    const p = workspacePaths(dir);
    const seedCard = saveCard({
      workspace: dir,
      key: 'editable-card',
      category: 'concept',
      domain: 'core',
      title: 'Editable Card',
      summary: 'Seeded for write guards',
      body: 'Alpha text for patching.',
      promotable: true,
      expectedVersion: 0,
    });
    assert.equal(seedCard.ok, true);
    assert.equal(setFocus({ workspace: dir, summary: 'Seeded focus' }).ok, true);
    fs.mkdirSync(p.inbox, { recursive: true });
    fs.writeFileSync(path.join(p.inbox, 'draft.md'), 'pending draft\n', 'utf8');
    setUserVersion(p.dbPath, SCHEMA_VERSION + 1);

    const beforeTree = snapshotTree(dir);
    const writeAttempts = [
      ['saveCard', () => saveCard({
        workspace: dir,
        key: 'new-card',
        category: 'concept',
        domain: 'core',
        title: 'New Card',
        summary: 'Should not be written',
        body: 'Must be rejected before any database rewrite.',
        expectedVersion: 0,
      })],
      ['setFocus', () => setFocus({ workspace: dir, summary: 'Should not focus' })],
      ['applyBatch', () => applyBatch({
        workspace: dir,
        focus: { summary: 'Batch focus must not apply' },
        cards: [{
          key: 'batch-card',
          category: 'note',
          domain: 'core',
          title: 'Batch Card',
          summary: 'Batch should be rejected',
          body: 'No transaction should start.',
          expectedVersion: 0,
        }],
        archive: [{ key: 'editable-card', expectedVersion: 1 }],
      })],
      ['patchCard', () => patchCard({
        workspace: dir,
        key: 'editable-card',
        oldText: 'Alpha',
        newText: 'Beta',
        expectedVersion: 1,
      })],
      ['archiveCard', () => archiveCard({ workspace: dir, key: 'editable-card', expectedVersion: 1 })],
      ['promoteRestaurant apply', () => promoteRestaurant({ workspace: dir, apply: true })],
      ['clearInboxItem', () => clearInboxItem({ workspace: dir, name: 'draft.md' })],
      ['renderHandoff', () => renderHandoff({ workspace: dir })],
      ['exportMarkdown', () => exportMarkdown({ workspace: dir, outDir: path.join(dir, 'export-out') })],
    ];

    for (const [label, attempt] of writeAttempts) {
      const r = attempt();
      assert.equal(r.ok, false, `${label} must be rejected`);
      assert.equal(r.code, 'SCHEMA_VERSION_TOO_NEW', `${label} should return stable schema code`);
      assert.deepEqual(snapshotTree(dir), beforeTree, `${label} must not produce side effects`);
    }

    const dryRun = promoteRestaurant({ workspace: dir, apply: false });
    assert.equal(dryRun.ok, true);
    assert.equal(dryRun.applied, false);
    assert.equal(dryRun.candidate_count, 1);
    assert.deepEqual(snapshotTree(dir), beforeTree);

    const cli = runEngineCli(
      [
        'save',
        '--workspace', dir,
        '--key', 'cli-card',
        '--category', 'concept',
        '--domain', 'core',
        '--title', 'CLI Card',
        '--summary', 'CLI must be rejected',
        '--body', 'No side effects from rejected CLI write.',
        '--json',
      ],
      dir,
    );
    assert.equal(cli.status, 1);
    const cliJson = JSON.parse(cli.stdout);
    assert.equal(cliJson.ok, false);
    assert.equal(cliJson.code, 'SCHEMA_VERSION_TOO_NEW');
    assert.deepEqual(snapshotTree(dir), beforeTree);
  } finally {
    cleanupDir(dir);
  }

  const metaAheadDir = makeTempDir();
  try {
    seedWorkspace(metaAheadDir, { projectId: 'meta-ahead-write' });
    const p = workspacePaths(metaAheadDir);
    setMetaSchemaVersion(p.dbPath, SCHEMA_VERSION + 1);
    const beforeTree = snapshotTree(metaAheadDir);
    const r = saveCard({
      workspace: metaAheadDir,
      key: 'blocked-card',
      category: 'concept',
      domain: 'global',
      title: 'Blocked Card',
      summary: 'project_meta ahead blocks writes too',
      body: 'Must not reach database writes.',
      expectedVersion: 0,
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'SCHEMA_VERSION_TOO_NEW');
    assert.deepEqual(snapshotTree(metaAheadDir), beforeTree);
  } finally {
    cleanupDir(metaAheadDir);
  }

  const oldDir = makeTempDir();
  try {
    seedWorkspace(oldDir, { projectId: 'old-write' });
    const p = workspacePaths(oldDir);
    setUserVersion(p.dbPath, SCHEMA_VERSION - 1);
    const beforeTree = snapshotTree(oldDir);
    const r = setFocus({ workspace: oldDir, summary: 'Old schema must not write' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'SCHEMA_VERSION_UNSUPPORTED');
    assert.deepEqual(snapshotTree(oldDir), beforeTree);
  } finally {
    cleanupDir(oldDir);
  }
});

test('ordinary init text points to HANDOFF and onboard-prompt while JSON output and user rules stay unchanged', () => {
  const dir = makeTempDir();
  try {
    const agentsPath = path.join(dir, 'AGENTS.md');
    fs.writeFileSync(agentsPath, '# User rules sentinel\n', 'utf8');
    const textRun = runEngineCli(['init', '--workspace', dir, '--project', 'hint-demo'], dir);
    assert.equal(textRun.status, 0, textRun.stderr);
    assert.match(textRun.stdout, /Initialized \.lavatory\//);
    assert.match(textRun.stdout, /\.lavatory\/HANDOFF\.md/);
    assert.match(textRun.stdout, /node \.lavatory\/tools\/lav\.mjs onboard-prompt/);
    assert.match(textRun.stdout, /rules are not modified/i);
    assert.equal(fs.readFileSync(agentsPath, 'utf8'), '# User rules sentinel\n');
  } finally {
    cleanupDir(dir);
  }

  const jsonDir = makeTempDir();
  try {
    const jsonRun = runEngineCli(['init', '--workspace', jsonDir, '--project', 'json-demo', '--json'], jsonDir);
    assert.equal(jsonRun.status, 0, jsonRun.stderr);
    const parsed = JSON.parse(jsonRun.stdout);
    assert.equal(parsed.ok, true);
    assert.deepEqual(
      Object.keys(parsed).sort(),
      ['created', 'handoff_lines', 'ok', 'project', 'schema_version', 'workspace'],
    );
    assert.ok(!jsonRun.stdout.includes('onboard-prompt'));
    assert.ok(!jsonRun.stdout.includes('User rules are not modified'));
  } finally {
    cleanupDir(jsonDir);
  }
});
