import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initLocalProject } from '../src/core/local-project.mjs';
import { openStore } from '../src/core/store.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';
import { importLegacy } from '../src/capture/local-import.mjs';

function readRows(dbPath, sql, ...params) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

function createLegacySource(root, project = 'alpha') {
  const sourceHome = path.join(root, 'legacy-source');
  fs.mkdirSync(sourceHome, { recursive: true });

  const store = openStore({ project, dataDir: sourceHome });
  try {
    store.doc_save({
      key: 'a',
      expected_version: 0,
      source: 'test',
      title: 'a',
      body: 'abc',
    });
  } finally {
    store.close();
  }

  const residue = openResidueStore({ dataDir: sourceHome });
  try {
    residue.appendEvents([
      {
        project,
        host: 'codex',
        session_id: 's',
        seq: 1,
        event_type: 'UserPromptSubmit',
        payload: { prompt: 'ok' },
      },
    ]);
  } finally {
    residue.close();
  }

  return sourceHome;
}

function createRawDocsSource(root, name, docs) {
  const sourceHome = path.join(root, name);
  fs.mkdirSync(sourceHome, { recursive: true });
  const db = new DatabaseSync(path.join(sourceHome, 'docs.sqlite'));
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
    for (const doc of docs) {
      insert.run(
        doc.project ?? 'alpha',
        doc.key,
        doc.version,
        doc.id ?? `${doc.key}-${doc.version}`,
        doc.title ?? doc.key,
        doc.body ?? 'abc',
        doc.source ?? 'test',
        doc.status ?? 'active',
        doc.updated_at ?? '2024-01-01T00:00:00.000Z',
      );
    }
  } finally {
    db.close();
  }
  return sourceHome;
}

function createTarget(root) {
  const targetRoot = path.join(root, 'target-root');
  fs.mkdirSync(targetRoot, { recursive: true });
  return initLocalProject(targetRoot);
}

function withTempDir(prefix, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('importLegacy preflight, isolation, apply, and rerun', () => {
  withTempDir('lav-import-main-', (tmp) => {
    const sourceHome = createLegacySource(tmp);
    const local = createTarget(tmp);
    const env = { LAVATORY_HOME: sourceHome };
    const docsFile = path.join(local.dataDir, 'docs.sqlite');
    const residueFile = path.join(local.dataDir, 'residue.sqlite');

    const preflight = importLegacy({
      local,
      sourceProject: 'alpha',
      apply: false,
      env,
    });
    assert.equal(preflight.ok, true);
    assert.equal(preflight.apply, false);
    assert.equal(preflight.docs, 1);
    assert.equal(preflight.events, 1);
    assert.equal(preflight.addedDocs, 1);
    assert.equal(preflight.addedEvents, 1);
    assert.equal(fs.existsSync(docsFile), false);
    assert.equal(fs.existsSync(residueFile), false);

    const applied = importLegacy({
      local,
      sourceProject: 'alpha',
      apply: true,
      env,
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.apply, true);
    assert.equal(applied.docs, 1);
    assert.equal(applied.events, 1);
    assert.equal(applied.addedDocs, 1);
    assert.equal(applied.addedEvents, 1);

    const docs = readRows(docsFile, 'SELECT * FROM docs');
    assert.equal(docs.length, 1);
    assert.equal(docs[0].project, local.project);
    assert.equal(docs[0].key, 'a');
    assert.equal(docs[0].version, 1);
    assert.equal(docs[0].body, 'abc');
    assert.equal(docs.some((row) => row.project === 'alpha'), false);

    const events = readRows(
      residueFile,
      'SELECT * FROM residue_events',
    );
    assert.equal(events.length, 1);
    assert.equal(events[0].project, local.project);
    assert.equal(events[0].host, 'codex');
    assert.equal(events[0].session_id, 's');
    assert.equal(events[0].seq, 1);
    assert.equal(events[0].event_type, 'UserPromptSubmit');
    assert.equal(JSON.parse(events[0].payload_json).prompt, 'ok');

    const rerun = importLegacy({
      local,
      sourceProject: 'alpha',
      apply: true,
      env,
    });
    assert.equal(rerun.ok, true);
    assert.equal(rerun.docs, 1);
    assert.equal(rerun.events, 1);
    assert.equal(rerun.addedDocs, 0);
    assert.equal(rerun.addedEvents, 0);
    assert.equal(readRows(docsFile, 'SELECT * FROM docs').length, 1);
    assert.equal(
      readRows(residueFile, 'SELECT * FROM residue_events').length,
      1,
    );

    const rerunPreflight = importLegacy({
      local,
      sourceProject: 'alpha',
      apply: false,
      env,
    });
    assert.equal(rerunPreflight.addedDocs, 0);
    assert.equal(rerunPreflight.addedEvents, 0);
  });
});

test('importLegacy rejects conflicting docs without overwriting', () => {
  withTempDir('lav-import-conflict-doc-', (tmp) => {
    const sourceHome = createLegacySource(tmp);
    const local = createTarget(tmp);
    const env = { LAVATORY_HOME: sourceHome };

    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      store.doc_save({
        key: 'a',
        expected_version: 0,
        source: 'test',
        title: 'a',
        body: 'different',
      });
    } finally {
      store.close();
    }

    assert.throws(
      () => importLegacy({ local, sourceProject: 'alpha', apply: true, env }),
      /conflict/i,
    );

    const docs = readRows(
      path.join(local.dataDir, 'docs.sqlite'),
      'SELECT * FROM docs',
    );
    assert.equal(docs.length, 1);
    assert.equal(docs[0].body, 'different');
    assert.equal(
      fs.existsSync(path.join(local.dataDir, 'residue.sqlite')),
      false,
    );
  });
});

test('importLegacy rejects conflicting residue events without partial docs', () => {
  withTempDir('lav-import-conflict-event-', (tmp) => {
    const sourceHome = createLegacySource(tmp);
    const local = createTarget(tmp);
    const env = { LAVATORY_HOME: sourceHome };

    const residue = openResidueStore({ dataDir: local.dataDir });
    try {
      residue.appendEvents([
        {
          project: local.project,
          host: 'codex',
          session_id: 's',
          seq: 1,
          event_type: 'UserPromptSubmit',
          payload: { prompt: 'different' },
        },
      ]);
    } finally {
      residue.close();
    }

    assert.throws(
      () => importLegacy({ local, sourceProject: 'alpha', apply: true, env }),
      /conflict/i,
    );

    assert.equal(
      fs.existsSync(path.join(local.dataDir, 'docs.sqlite')),
      false,
    );
    const events = readRows(
      path.join(local.dataDir, 'residue.sqlite'),
      'SELECT * FROM residue_events',
    );
    assert.equal(events.length, 1);
    assert.equal(JSON.parse(events[0].payload_json).prompt, 'different');
  });
});

test('importLegacy accepts a source with only one database', () => {
  withTempDir('lav-import-one-db-', (tmp) => {
    const sourceHome = path.join(tmp, 'legacy-docs-only');
    fs.mkdirSync(sourceHome, { recursive: true });

    const store = openStore({ project: 'alpha', dataDir: sourceHome });
    try {
      store.doc_save({
        key: 'a',
        expected_version: 0,
        source: 'test',
        title: 'a',
        body: 'abc',
      });
    } finally {
      store.close();
    }

    const local = createTarget(tmp);
    const result = importLegacy({
      local,
      sourceProject: 'alpha',
      apply: true,
      env: { LAVATORY_HOME: sourceHome },
    });

    assert.equal(result.ok, true);
    assert.equal(result.docs, 1);
    assert.equal(result.events, 0);
    assert.equal(result.addedDocs, 1);
    assert.equal(result.addedEvents, 0);
  });
});

test('importLegacy validates explicit source id, source home, and isolation', () => {
  withTempDir('lav-import-validation-', (tmp) => {
    const sourceHome = createLegacySource(tmp);
    const local = createTarget(tmp);
    const base = { local, apply: false };

    assert.throws(() =>
      importLegacy({
        ...base,
        sourceProject: 'Alpha',
        env: { LAVATORY_HOME: sourceHome },
      }),
    );
    assert.throws(() =>
      importLegacy({ ...base, env: { LAVATORY_HOME: sourceHome } }),
    );
    assert.throws(() =>
      importLegacy({
        ...base,
        sourceProject: 'alpha',
        env: { LAVATORY_HOME: path.join(tmp, 'missing-home') },
      }),
    );
    assert.throws(() =>
      importLegacy({
        ...base,
        sourceProject: 'alpha',
        env: { LAVATORY_HOME: local.dataDir },
      }),
    );
    assert.throws(() =>
      importLegacy({
        ...base,
        sourceProject: 'beta',
        env: { LAVATORY_HOME: sourceHome },
      }),
    );

    const oldEnv = importLegacy({
      ...base,
      sourceProject: 'alpha',
      env: { PROJECT_DOCS_HOME: sourceHome },
    });
    assert.equal(oldEnv.ok, true);
  });
});

test('importLegacy reads 0.1 docs without kind or scopes without modifying source', () => {
  withTempDir('lav-import-old-docs-', (tmp) => {
    const sourceHome = createRawDocsSource(tmp, 'legacy-0.1', [
      { key: 'a', version: 1, body: 'legacy' },
    ]);
    const local = createTarget(tmp);
    const result = importLegacy({
      local,
      sourceProject: 'alpha',
      apply: true,
      env: { LAVATORY_HOME: sourceHome },
    });

    assert.equal(result.addedDocs, 1);
    const docs = readRows(
      path.join(local.dataDir, 'docs.sqlite'),
      'SELECT * FROM docs',
    );
    assert.equal(docs.length, 1);
    assert.equal(docs[0].kind, 'note');
    assert.equal(docs[0].scopes, '[]');

    const sourcePath = path.join(sourceHome, 'docs.sqlite');
    const columns = readRows(
      sourcePath,
      'PRAGMA table_info("docs")',
    ).map((row) => row.name);
    assert.equal(columns.includes('kind'), false);
    assert.equal(columns.includes('scopes'), false);
    const sourceRows = readRows(sourcePath, 'SELECT * FROM docs');
    assert.equal(sourceRows.length, 1);
    assert.equal(sourceRows[0].body, 'legacy');
    assert.equal('kind' in sourceRows[0], false);
    assert.equal('scopes' in sourceRows[0], false);
  });
});

test('importLegacy rejects relative source home paths', () => {
  withTempDir('lav-import-relative-', (tmp) => {
    const local = createTarget(tmp);
    for (const variable of ['LAVATORY_HOME', 'PROJECT_DOCS_HOME']) {
      assert.throws(
        () =>
          importLegacy({
            local,
            sourceProject: 'alpha',
            apply: false,
            env: { [variable]: 'legacy-source' },
          }),
        /absolute|relative/i,
      );
    }
  });
});

test('importLegacy fails when an existing source database lacks its table', () => {
  withTempDir('lav-import-missing-table-', (tmp) => {
    const local = createTarget(tmp);
    for (const [filename] of [
      ['docs.sqlite'],
      ['residue.sqlite'],
    ]) {
      const sourceHome = path.join(tmp, filename);
      fs.mkdirSync(sourceHome, { recursive: true });
      const db = new DatabaseSync(path.join(sourceHome, filename));
      try {
        db.exec('CREATE TABLE unrelated (id INTEGER)');
      } finally {
        db.close();
      }
      assert.throws(
        () =>
          importLegacy({
            local,
            sourceProject: 'alpha',
            apply: false,
            env: { LAVATORY_HOME: sourceHome },
          }),
        /table missing/i,
      );
    }
    assert.equal(fs.existsSync(path.join(local.dataDir, 'docs.sqlite')), false);
  });
});

test('importLegacy preflight rejects duplicate key/version and multiple active docs', () => {
  withTempDir('lav-import-preflight-docs-', (tmp) => {
    const local = createTarget(tmp);
    const duplicate = createRawDocsSource(tmp, 'duplicate', [
      { key: 'a', version: 1, body: 'one' },
      { key: 'a', version: 1, id: 'a-1b', body: 'two' },
    ]);
    assert.throws(
      () =>
        importLegacy({
          local,
          sourceProject: 'alpha',
          apply: false,
          env: { LAVATORY_HOME: duplicate },
        }),
      /conflict/i,
    );

    const multipleActive = createRawDocsSource(tmp, 'multiple-active', [
      { key: 'a', version: 1 },
      { key: 'a', version: 2 },
    ]);
    assert.throws(
      () =>
        importLegacy({
          local,
          sourceProject: 'alpha',
          apply: false,
          env: { LAVATORY_HOME: multipleActive },
        }),
      /conflict/i,
    );

    assert.equal(fs.existsSync(path.join(local.dataDir, 'docs.sqlite')), false);
  });
});

test('importLegacy preflight rejects target active version differing from source active', () => {
  withTempDir('lav-import-active-conflict-', (tmp) => {
    const sourceHome = createLegacySource(tmp);
    const local = createTarget(tmp);

    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      store.doc_save({
        key: 'a',
        expected_version: 0,
        source: 'test',
        title: 'a',
        body: 'target',
      });
    } finally {
      store.close();
    }
    const db = new DatabaseSync(path.join(local.dataDir, 'docs.sqlite'));
    try {
      db.prepare('UPDATE docs SET version = ? WHERE project = ? AND key = ?').run(
        2,
        local.project,
        'a',
      );
    } finally {
      db.close();
    }

    assert.throws(
      () =>
        importLegacy({
          local,
          sourceProject: 'alpha',
          apply: false,
          env: { LAVATORY_HOME: sourceHome },
        }),
      /conflict/i,
    );

    const docs = readRows(
      path.join(local.dataDir, 'docs.sqlite'),
      'SELECT * FROM docs',
    );
    assert.equal(docs.length, 1);
    assert.equal(docs[0].version, 2);
    assert.equal(docs[0].body, 'target');
  });
});

test('importLegacy rejects target active v1 with source archived v2 in preflight and apply', () => {
  withTempDir('lav-import-active-vs-archived-', (tmp) => {
    const sourceHome = createRawDocsSource(tmp, 'source-archived-v2', [
      { key: 'a', version: 2, status: 'archived', body: 'archived-v2' },
    ]);
    const local = createTarget(tmp);

    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      store.doc_save({
        key: 'a',
        expected_version: 0,
        source: 'test',
        title: 'a',
        body: 'target-active-v1',
      });
    } finally {
      store.close();
    }

    for (const apply of [false, true]) {
      assert.throws(
        () =>
          importLegacy({
            local,
            sourceProject: 'alpha',
            apply,
            env: { LAVATORY_HOME: sourceHome },
          }),
        /conflict/i,
      );
    }

    const docs = readRows(
      path.join(local.dataDir, 'docs.sqlite'),
      'SELECT * FROM docs ORDER BY version',
    );
    assert.equal(docs.length, 1);
    assert.equal(docs[0].version, 1);
    assert.equal(docs[0].status, 'active');
    assert.equal(docs[0].body, 'target-active-v1');
  });
});

test('importLegacy rejects target archived v1 with source active v2 in preflight and apply', () => {
  withTempDir('lav-import-archived-vs-active-', (tmp) => {
    const sourceHome = createRawDocsSource(tmp, 'source-active-v2', [
      { key: 'a', version: 2, status: 'active', body: 'source-active-v2' },
    ]);
    const local = createTarget(tmp);

    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      store.doc_save({
        key: 'a',
        expected_version: 0,
        source: 'test',
        title: 'a',
        body: 'target-archived-v1',
      });
      const archived = store.doc_archive({ key: 'a', expected_version: 1 });
      assert.equal(archived.ok, true);
    } finally {
      store.close();
    }

    for (const apply of [false, true]) {
      assert.throws(
        () =>
          importLegacy({
            local,
            sourceProject: 'alpha',
            apply,
            env: { LAVATORY_HOME: sourceHome },
          }),
        /conflict/i,
      );
    }

    const docs = readRows(
      path.join(local.dataDir, 'docs.sqlite'),
      'SELECT * FROM docs ORDER BY version',
    );
    assert.equal(docs.length, 1);
    assert.equal(docs[0].version, 1);
    assert.equal(docs[0].status, 'archived');
    assert.equal(docs[0].body, 'target-archived-v1');
  });
});

test('importLegacy rejects target active v1 with source superseded v2 in preflight and apply', () => {
  withTempDir('lav-import-active-vs-superseded-', (tmp) => {
    const sourceHome = createRawDocsSource(tmp, 'source-superseded-v2', [
      { key: 'a', version: 2, status: 'superseded', body: 'source-superseded-v2' },
    ]);
    const local = createTarget(tmp);

    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      store.doc_save({
        key: 'a',
        expected_version: 0,
        source: 'test',
        title: 'a',
        body: 'target-active-v1',
      });
    } finally {
      store.close();
    }

    for (const apply of [false, true]) {
      assert.throws(
        () =>
          importLegacy({
            local,
            sourceProject: 'alpha',
            apply,
            env: { LAVATORY_HOME: sourceHome },
          }),
        /conflict/i,
      );
    }

    const docs = readRows(
      path.join(local.dataDir, 'docs.sqlite'),
      'SELECT * FROM docs ORDER BY version',
    );
    assert.equal(docs.length, 1);
    assert.equal(docs[0].version, 1);
    assert.equal(docs[0].status, 'active');
    assert.equal(docs[0].body, 'target-active-v1');
  });
});

test('importLegacy rejects target archived v1 with source archived v2 or superseded v2', () => {
  withTempDir('lav-import-archived-conflicts-', (tmp) => {
    const local = createTarget(tmp);
    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      store.doc_save({
        key: 'a',
        expected_version: 0,
        source: 'test',
        title: 'a',
        body: 'target-archived-v1',
      });
      assert.equal(store.doc_archive({ key: 'a', expected_version: 1 }).ok, true);
    } finally {
      store.close();
    }

    const secondArchived = createRawDocsSource(tmp, 'second-archived', [
      { key: 'a', version: 2, status: 'archived', body: 'source-archived-v2' },
    ]);
    const higherSuperseded = createRawDocsSource(tmp, 'higher-superseded', [
      { key: 'a', version: 2, status: 'superseded', body: 'source-superseded-v2' },
    ]);

    for (const sourceHome of [secondArchived, higherSuperseded]) {
      for (const apply of [false, true]) {
        assert.throws(
          () =>
            importLegacy({
              local,
              sourceProject: 'alpha',
              apply,
              env: { LAVATORY_HOME: sourceHome },
            }),
          /conflict/i,
        );
      }
    }

    const docs = readRows(
      path.join(local.dataDir, 'docs.sqlite'),
      'SELECT * FROM docs ORDER BY version',
    );
    assert.equal(docs.length, 1);
    assert.equal(docs[0].version, 1);
    assert.equal(docs[0].status, 'archived');
  });
});

test('importLegacy isolates a single project from multi-project legacy databases', () => {
  withTempDir('lav-import-multi-project-', (tmp) => {
    const sourceHome = path.join(tmp, 'legacy-multi');
    fs.mkdirSync(sourceHome, { recursive: true });

    const alphaStore = openStore({ project: 'alpha', dataDir: sourceHome });
    try {
      alphaStore.doc_save({
        key: 'alpha-doc',
        expected_version: 0,
        source: 'test',
        title: 'Alpha Doc',
        body: 'alpha-body-v1',
      });
      alphaStore.doc_save({
        key: 'alpha-doc',
        expected_version: 1,
        source: 'test',
        title: 'Alpha Doc',
        body: 'alpha-body-v2',
      });
    } finally {
      alphaStore.close();
    }

    const betaStore = openStore({ project: 'beta', dataDir: sourceHome });
    try {
      betaStore.doc_save({
        key: 'beta-doc',
        expected_version: 0,
        source: 'test',
        title: 'Beta Doc',
        body: 'beta-body',
      });
    } finally {
      betaStore.close();
    }

    const residue = openResidueStore({ dataDir: sourceHome });
    try {
      residue.appendEvents([
        {
          project: 'alpha',
          host: 'codex',
          session_id: 'alpha-s1',
          seq: 1,
          event_type: 'UserPromptSubmit',
          payload: { prompt: 'alpha prompt' },
        },
        {
          project: 'beta',
          host: 'codex',
          session_id: 'beta-s1',
          seq: 1,
          event_type: 'UserPromptSubmit',
          payload: { prompt: 'beta prompt' },
        },
      ]);
    } finally {
      residue.close();
    }

    const local = createTarget(tmp);
    const env = { LAVATORY_HOME: sourceHome };

    const preflight = importLegacy({
      local,
      sourceProject: 'alpha',
      apply: false,
      env,
    });
    assert.equal(preflight.docs, 2);
    assert.equal(preflight.events, 1);
    assert.equal(preflight.addedDocs, 2);
    assert.equal(preflight.addedEvents, 1);

    const applied = importLegacy({
      local,
      sourceProject: 'alpha',
      apply: true,
      env,
    });
    assert.equal(applied.docs, 2);
    assert.equal(applied.events, 1);
    assert.equal(applied.addedDocs, 2);
    assert.equal(applied.addedEvents, 1);

    const docs = readRows(
      path.join(local.dataDir, 'docs.sqlite'),
      'SELECT * FROM docs ORDER BY key, version',
    );
    assert.equal(docs.length, 2);
    assert.equal(docs.every((row) => row.project === local.project), true);
    assert.equal(docs.every((row) => row.key === 'alpha-doc'), true);
    assert.equal(docs.some((row) => row.key === 'beta-doc' || row.project === 'beta'), false);

    const events = readRows(
      path.join(local.dataDir, 'residue.sqlite'),
      'SELECT * FROM residue_events ORDER BY session_id, seq',
    );
    assert.equal(events.length, 1);
    assert.equal(events[0].project, local.project);
    assert.equal(events[0].session_id, 'alpha-s1');
    assert.equal(JSON.parse(events[0].payload_json).prompt, 'alpha prompt');
    assert.equal(events.some((row) => row.session_id === 'beta-s1' || row.project === 'beta'), false);
  });
});

test('importLegacy does not create empty sibling database for docs-only or events-only sources', () => {
  withTempDir('lav-import-no-empty-db-', (tmp) => {
    const docsOnlySource = path.join(tmp, 'legacy-docs-only');
    fs.mkdirSync(docsOnlySource, { recursive: true });
    const store = openStore({ project: 'alpha', dataDir: docsOnlySource });
    try {
      store.doc_save({
        key: 'only-doc',
        expected_version: 0,
        source: 'test',
        title: 'Only Doc',
        body: 'docs-only-body',
      });
    } finally {
      store.close();
    }

    const docsTargetRoot = path.join(tmp, 'target-docs-only');
    fs.mkdirSync(docsTargetRoot, { recursive: true });
    const docsLocal = initLocalProject(docsTargetRoot);

    const docsResult = importLegacy({
      local: docsLocal,
      sourceProject: 'alpha',
      apply: true,
      env: { LAVATORY_HOME: docsOnlySource },
    });
    assert.equal(docsResult.ok, true);
    assert.equal(docsResult.addedDocs, 1);
    assert.equal(docsResult.addedEvents, 0);
    assert.equal(fs.existsSync(path.join(docsLocal.dataDir, 'docs.sqlite')), true);
    assert.equal(fs.existsSync(path.join(docsLocal.dataDir, 'residue.sqlite')), false);

    const docsRerun = importLegacy({
      local: docsLocal,
      sourceProject: 'alpha',
      apply: true,
      env: { LAVATORY_HOME: docsOnlySource },
    });
    assert.equal(docsRerun.addedDocs, 0);
    assert.equal(docsRerun.addedEvents, 0);
    assert.equal(fs.existsSync(path.join(docsLocal.dataDir, 'residue.sqlite')), false);

    const eventsOnlySource = path.join(tmp, 'legacy-events-only');
    fs.mkdirSync(eventsOnlySource, { recursive: true });
    const residue = openResidueStore({ dataDir: eventsOnlySource });
    try {
      residue.appendEvents([
        {
          project: 'alpha',
          host: 'codex',
          session_id: 'events-only-s1',
          seq: 1,
          event_type: 'UserPromptSubmit',
          payload: { prompt: 'events only' },
        },
      ]);
    } finally {
      residue.close();
    }

    const eventsTargetRoot = path.join(tmp, 'target-events-only');
    fs.mkdirSync(eventsTargetRoot, { recursive: true });
    const eventsLocal = initLocalProject(eventsTargetRoot);

    const eventsResult = importLegacy({
      local: eventsLocal,
      sourceProject: 'alpha',
      apply: true,
      env: { LAVATORY_HOME: eventsOnlySource },
    });
    assert.equal(eventsResult.ok, true);
    assert.equal(eventsResult.addedDocs, 0);
    assert.equal(eventsResult.addedEvents, 1);
    assert.equal(fs.existsSync(path.join(eventsLocal.dataDir, 'residue.sqlite')), true);
    assert.equal(fs.existsSync(path.join(eventsLocal.dataDir, 'docs.sqlite')), false);

    const events = readRows(
      path.join(eventsLocal.dataDir, 'residue.sqlite'),
      'SELECT * FROM residue_events',
    );
    assert.equal(events.length, 1);
    assert.equal(events[0].project, eventsLocal.project);
    assert.equal(events[0].session_id, 'events-only-s1');

    const eventsRerun = importLegacy({
      local: eventsLocal,
      sourceProject: 'alpha',
      apply: true,
      env: { LAVATORY_HOME: eventsOnlySource },
    });
    assert.equal(eventsRerun.addedDocs, 0);
    assert.equal(eventsRerun.addedEvents, 0);
    assert.equal(fs.existsSync(path.join(eventsLocal.dataDir, 'docs.sqlite')), false);
  });
});

test('importLegacy validates local project shape early on preflight', () => {
  withTempDir('lav-import-local-shape-', (tmp) => {
    const sourceHome = createLegacySource(tmp);
    const validLocal = createTarget(tmp);
    const env = { LAVATORY_HOME: sourceHome };

    assert.throws(
      () =>
        importLegacy({
          local: { project: 'BadProject', dataDir: validLocal.dataDir },
          sourceProject: 'alpha',
          apply: false,
          env,
        }),
      /local\.project/i,
    );
    assert.throws(
      () =>
        importLegacy({
          local: { project: '', dataDir: validLocal.dataDir },
          sourceProject: 'alpha',
          apply: false,
          env,
        }),
      /local\.project/i,
    );
    assert.throws(
      () =>
        importLegacy({
          local: { project: validLocal.project, dataDir: 'relative/data/dir' },
          sourceProject: 'alpha',
          apply: false,
          env,
        }),
      /local\.dataDir|absolute/i,
    );
  });
});

test('importLegacy validates source doc status, version, id, and cross-revision invariants', () => {
  withTempDir('lav-import-source-invariants-', (tmp) => {
    const local = createTarget(tmp);

    const invalidCases = [
      [
        'multiple-archived',
        [
          { key: 'a', version: 1, status: 'archived' },
          { key: 'a', version: 2, status: 'archived' },
        ],
        /conflict/i,
      ],
      [
        'active-and-archived',
        [
          { key: 'a', version: 1, status: 'active' },
          { key: 'a', version: 2, status: 'archived' },
        ],
        /conflict/i,
      ],
      [
        'superseded-ge-active',
        [
          { key: 'a', version: 1, status: 'active' },
          { key: 'a', version: 2, status: 'superseded' },
        ],
        /conflict/i,
      ],
      [
        'superseded-ge-archived',
        [
          { key: 'a', version: 1, status: 'archived' },
          { key: 'a', version: 2, status: 'superseded' },
        ],
        /conflict/i,
      ],
      [
        'non-positive-version',
        [{ key: 'a', version: 0, status: 'active' }],
        /version/i,
      ],
      [
        'invalid-status',
        [{ key: 'a', version: 1, status: 'draft' }],
        /status/i,
      ],
      [
        'empty-id',
        [{ key: 'a', version: 1, status: 'active', id: '   ' }],
        /id/i,
      ],
    ];

    for (const [name, docs, pattern] of invalidCases) {
      const sourceHome = createRawDocsSource(tmp, name, docs);
      assert.throws(
        () =>
          importLegacy({
            local,
            sourceProject: 'alpha',
            apply: false,
            env: { LAVATORY_HOME: sourceHome },
          }),
        pattern,
        `expected ${name} to fail`,
      );
    }

    const validArchivedHistory = createRawDocsSource(tmp, 'valid-archived-history', [
      { key: 'a', version: 1, status: 'superseded', body: 'v1' },
      { key: 'a', version: 2, status: 'archived', body: 'v2' },
    ]);
    const applied = importLegacy({
      local,
      sourceProject: 'alpha',
      apply: true,
      env: { LAVATORY_HOME: validArchivedHistory },
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.addedDocs, 2);
  });
});
