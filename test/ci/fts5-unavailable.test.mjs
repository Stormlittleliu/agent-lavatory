import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const CLI_PATH = fileURLToPath(new URL('../../src/cli/cli.mjs', import.meta.url));

function detectFts5() {
  let db;
  try {
    db = new DatabaseSync(':memory:');
    db.exec('CREATE VIRTUAL TABLE fts5_probe USING fts5(value);');
    return { available: true, detail: '' };
  } catch (err) {
    return { available: false, detail: err instanceof Error ? err.message : String(err) };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Best-effort close.
      }
    }
  }
}

function childEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && !/^LAVATORY_/i.test(key)) {
      env[key] = value;
    }
  }
  return env;
}

function runInit(workspace, cwd) {
  return spawnSync(
    process.execPath,
    [CLI_PATH, 'init', '--workspace', workspace, '--project', 'fts5-guard', '--json'],
    {
      cwd,
      encoding: 'utf8',
      env: childEnv(),
      timeout: 20000,
    },
  );
}

test('init rejects with SQLITE_FTS5_UNAVAILABLE and writes nothing when FTS5 is missing', (t) => {
  const fts5 = detectFts5();
  if (fts5.available) {
    t.skip(`SQLite FTS5 is available on Node ${process.version} (${process.platform}); missing-FTS5 path not applicable`);
    return;
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-fts5-guard-'));
  try {
    const existing = path.join(tempRoot, 'existing-workspace');
    fs.mkdirSync(existing);
    const before = fs.readdirSync(existing);

    const res = runInit(existing, tempRoot);
    assert.equal(res.status, 1, `expected init to fail (stderr=${res.stderr || ''}, stdout=${res.stdout || ''})`);
    let payload;
    try {
      payload = JSON.parse(res.stdout);
    } catch {
      assert.fail(`init did not emit JSON (stdout=${res.stdout || ''}, stderr=${res.stderr || ''})`);
    }
    assert.equal(payload.ok, false);
    assert.equal(payload.code, 'SQLITE_FTS5_UNAVAILABLE');
    assert.deepEqual(fs.readdirSync(existing), before, 'failed init must not create files in an existing workspace');
    assert.equal(fs.existsSync(path.join(existing, '.lavatory')), false);
    assert.equal(fs.existsSync(path.join(existing, '.gitignore')), false);

    const missing = path.join(tempRoot, 'missing-workspace');
    const resMissing = runInit(missing, tempRoot);
    assert.equal(
      resMissing.status,
      1,
      `expected init to fail without creating target (stderr=${resMissing.stderr || ''}, stdout=${resMissing.stdout || ''})`,
    );
    let payloadMissing;
    try {
      payloadMissing = JSON.parse(resMissing.stdout);
    } catch {
      assert.fail(`init did not emit JSON (stdout=${resMissing.stdout || ''}, stderr=${resMissing.stderr || ''})`);
    }
    assert.equal(payloadMissing.ok, false);
    assert.equal(payloadMissing.code, 'SQLITE_FTS5_UNAVAILABLE');
    assert.equal(fs.existsSync(missing), false, 'failed init must not create a missing workspace directory');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
