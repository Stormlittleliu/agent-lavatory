import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initLocalProject } from '../src/core/local-project.mjs';
import { openStore } from '../src/core/store.mjs';
import { sanitizeDiagnosticEvent, isDebugActive, emitDiagnosticEvent, readDiagnosticLogs } from '../src/core/diagnostics.mjs';
import { buildSupportBundle } from '../src/core/support-bundle.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const EVENT_KEYS = [
  'ts',
  'component',
  'op',
  'request_id',
  'duration_ms',
  'status',
  'code',
  'app_version',
  'debug_active',
].sort();

async function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function createDataDir(parent, name) {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function sha256Hex(data) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return Buffer.from(digest).toString('hex');
}

test('sanitizeDiagnosticEvent allowlists keys and drops sensitive sentinels', () => {
  const event = sanitizeDiagnosticEvent({
    body: 'SECRET_SENTINEL_BODY',
    token: 'ghp_1234567890abcdefghijklmnop',
    path: 'C:\\Users\\alice\\secret.txt',
    message: 'Error at /home/alice/repo',
    args: { key: 'sk-12345678901234567890' },
    env: { API_KEY: 'supersecret' },
  });

  const serialized = JSON.stringify(event);
  const sentinels = [
    'SECRET_SENTINEL_BODY',
    'ghp_1234567890abcdefghijklmnop',
    'C:\\Users\\alice\\secret.txt',
    'Error at /home/alice/repo',
    'sk-12345678901234567890',
    'supersecret',
    'API_KEY',
    'alice',
    'secret.txt',
  ];

  for (const sentinel of sentinels) {
    assert.equal(serialized.includes(sentinel), false, `sentinel leaked: ${sentinel}`);
    const escapedSentinel = JSON.stringify(sentinel).slice(1, -1);
    assert.equal(
      serialized.includes(escapedSentinel),
      false,
      `escaped sentinel leaked: ${sentinel}`,
    );
  }

  assert.deepEqual(Object.keys(event).sort(), EVENT_KEYS);
});

test('isDebugActive enforces absent, expired, and 24h future bounds', () => {
  const nowMs = Date.UTC(2026, 0, 15, 12, 0, 0);

  assert.equal(isDebugActive({}, nowMs), false);
  assert.equal(isDebugActive({ LAVATORY_DEBUG_UNTIL: '' }, nowMs), false);
  assert.equal(
    isDebugActive({ LAVATORY_DEBUG_UNTIL: String(nowMs - 1) }, nowMs),
    false,
  );
  assert.equal(
    isDebugActive({ LAVATORY_DEBUG_UNTIL: String(nowMs + 60 * 60 * 1000) }, nowMs),
    true,
  );
  assert.equal(
    isDebugActive({ LAVATORY_DEBUG_UNTIL: String(nowMs + DAY_MS + 1) }, nowMs),
    false,
  );
});

test('emitDiagnosticEvent rotates by size and max files, then readDiagnosticLogs reads clean events', async () => {
  await withTempDir('lav-ready11-diag-rotation-', async (tmp) => {
    const dataDir = createDataDir(tmp, 'data');
    const baseNow = Date.now();

    for (let index = 0; index < 10; index += 1) {
      const result = emitDiagnosticEvent({
        dataDir,
        component: 'cli',
        op: `rotate-${index}`,
        status: 'ok',
        code: 'ROTATE',
        durationMs: index,
        env: {},
        maxBytes: 220,
        maxFiles: 3,
        nowMs: baseNow + index * 1000,
      });
      assert.equal(result.ok, true);
      assert.equal(result.written, true);
    }

    const logsDir = path.join(dataDir, 'logs');
    assert.equal(fs.existsSync(path.join(logsDir, 'diagnostics.jsonl')), true);
    assert.equal(fs.existsSync(path.join(logsDir, 'diagnostics.1.jsonl')), true);
    assert.equal(fs.existsSync(path.join(logsDir, 'diagnostics.2.jsonl')), true);
    assert.equal(fs.existsSync(path.join(logsDir, 'diagnostics.3.jsonl')), false);

    const logs = readDiagnosticLogs({ dataDir });
    assert.equal(logs.ok, true);
    assert.equal(logs.log_dir_exists, true);
    assert.equal(logs.count, 3);
    assert.equal(logs.events.length, 3);
    for (const event of logs.events) {
      assert.deepEqual(Object.keys(event).sort(), EVENT_KEYS);
    }
  });
});

test('emitDiagnosticEvent prunes rotated logs older than 7 days', async () => {
  await withTempDir('lav-ready11-diag-age-', async (tmp) => {
    const dataDir = createDataDir(tmp, 'data');
    const logsDir = path.join(dataDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });

    const oldPath = path.join(logsDir, 'diagnostics.2.jsonl');
    fs.writeFileSync(oldPath, '{"old":true}\n', 'utf8');
    const nowMs = Date.now();
    const eightDaysAgo = new Date(nowMs - 8 * DAY_MS);
    fs.utimesSync(oldPath, eightDaysAgo, eightDaysAgo);

    const result = emitDiagnosticEvent({
      dataDir,
      component: 'cli',
      op: 'age-prune',
      env: {},
      maxBytes: 220,
      maxFiles: 3,
      nowMs,
    });

    assert.equal(result.ok, true);
    assert.equal(result.written, true);
    assert.equal(fs.existsSync(oldPath), false);
  });
});

test('emitDiagnosticEvent isolates failures and readDiagnosticLogs is read-only', async () => {
  await withTempDir('lav-ready11-diag-failures-', async (tmp) => {
    const missingDataDir = path.join(tmp, 'missing-data-dir');
    const missingResult = emitDiagnosticEvent({
      dataDir: missingDataDir,
      component: 'cli',
      op: 'missing-dir',
      env: {},
    });
    assert.deepEqual(missingResult, { ok: false, written: false });
    assert.equal(fs.existsSync(missingDataDir), false);
    assert.equal(fs.existsSync(path.join(missingDataDir, 'logs')), false);

    const fileDataDir = path.join(tmp, 'not-a-directory');
    fs.writeFileSync(fileDataDir, 'file content', 'utf8');
    const fileResult = emitDiagnosticEvent({
      dataDir: fileDataDir,
      component: 'cli',
      op: 'file-dir',
      env: {},
    });
    assert.deepEqual(fileResult, { ok: false, written: false });
    assert.equal(fs.readFileSync(fileDataDir, 'utf8'), 'file content');
    assert.equal(fs.existsSync(path.join(fileDataDir, 'logs')), false);

    const projectDir = path.join(tmp, 'project-root');
    fs.mkdirSync(projectDir, { recursive: true });
    const local = initLocalProject(projectDir);
    const logsDir = path.join(local.dataDir, 'logs');
    assert.equal(fs.existsSync(logsDir), false);

    const readResult = readDiagnosticLogs({ dataDir: local.dataDir });
    assert.deepEqual(readResult, {
      ok: true,
      log_dir_exists: false,
      count: 0,
      events: [],
    });
    assert.equal(fs.existsSync(logsDir), false);
  });
});

test('readDiagnosticLogs preserves historical fields and skips corrupt or incomplete lines', async () => {
  await withTempDir('lav-ready11-diag-historical-', async (tmp) => {
    const dataDir = createDataDir(tmp, 'data');
    const logsDir = path.join(dataDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });

    const historicalEvent = {
      ts: '2025-01-02T03:04:05.000Z',
      component: 'cli',
      op: 'historical.op',
      request_id: 'abcdef0123456789',
      duration_ms: 42,
      status: 'error',
      code: 'HISTORICAL_FAILURE',
      app_version: '0.0.9',
      debug_active: true,
      token: 'SECRET_TOKEN_SHOULD_NOT_APPEAR',
      path: 'C:\\Users\\alice\\secret.txt',
      body: 'SECRET_BODY_SHOULD_NOT_APPEAR',
      extra: { nested: true },
    };
    const corruptLine = '{"ts":"2025-01-02T03:04:05.000Z","component":"cli",';
    const missingTsLine = JSON.stringify({
      component: 'cli',
      op: 'missing.ts',
      request_id: 'abcdef0123456790',
      duration_ms: 1,
      status: 'ok',
      code: 'OK',
      app_version: '0.0.9',
      debug_active: false,
    });
    const missingRequestIdLine = JSON.stringify({
      ts: '2025-01-02T03:04:06.000Z',
      component: 'cli',
      op: 'missing.request_id',
      duration_ms: 1,
      status: 'ok',
      code: 'OK',
      app_version: '0.0.9',
      debug_active: false,
    });

    fs.writeFileSync(
      path.join(logsDir, 'diagnostics.jsonl'),
      [
        JSON.stringify(historicalEvent),
        corruptLine,
        missingTsLine,
        missingRequestIdLine,
        '',
      ].join('\n'),
      'utf8',
    );

    const expected = {
      ts: historicalEvent.ts,
      component: historicalEvent.component,
      op: historicalEvent.op,
      request_id: historicalEvent.request_id,
      duration_ms: historicalEvent.duration_ms,
      status: historicalEvent.status,
      code: historicalEvent.code,
      app_version: '0.0.9',
      debug_active: true,
    };

    const previousDebugUntil = process.env.LAVATORY_DEBUG_UNTIL;
    try {
      process.env.LAVATORY_DEBUG_UNTIL = '';
      const logsWithoutDebug = readDiagnosticLogs({ dataDir });

      process.env.LAVATORY_DEBUG_UNTIL = String(Date.now() + 60 * 1000);
      const logsWithDebug = readDiagnosticLogs({ dataDir });

      for (const logs of [logsWithoutDebug, logsWithDebug]) {
        assert.equal(logs.ok, true);
        assert.equal(logs.log_dir_exists, true);
        assert.equal(logs.count, 1);
        assert.equal(logs.events.length, 1);
        assert.deepEqual(logs.events[0], expected);
        assert.deepEqual(Object.keys(logs.events[0]).sort(), EVENT_KEYS);
        const serialized = JSON.stringify(logs.events[0]);
        for (const sentinel of [
          'SECRET_TOKEN_SHOULD_NOT_APPEAR',
          'SECRET_BODY_SHOULD_NOT_APPEAR',
          'secret.txt',
          'extra',
        ]) {
          assert.equal(serialized.includes(sentinel), false, `forbidden field leaked: ${sentinel}`);
        }
      }
    } finally {
      if (previousDebugUntil === undefined) {
        delete process.env.LAVATORY_DEBUG_UNTIL;
      } else {
        process.env.LAVATORY_DEBUG_UNTIL = previousDebugUntil;
      }
    }
  });
});

test('buildSupportBundle previews, confirms, writes matching bytes, and refuses overwrite without sentinel leakage', async () => {
  await withTempDir('lav-ready11-support-bundle-', async (tmp) => {
    const projectDir = path.join(tmp, 'project-root');
    fs.mkdirSync(projectDir, { recursive: true });
    const local = initLocalProject(projectDir);
    const root = local.root;

    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      const saved = store.doc_save({
        key: 'secret-doc',
        title: 'Secret Doc',
        body: [
          'SENTINEL_DOC_BODY_999',
          'sk-testsecret12345678901234567890',
          'C:\\Users\\alice\\private.txt',
        ].join('\n'),
        source: 'lv-ready-11-test',
        expected_version: 0,
      });
      assert.equal(saved.ok, true);
    } finally {
      store.close();
    }

    const emitted = emitDiagnosticEvent({
      dataDir: local.dataDir,
      component: 'cli',
      op: 'support.bundle',
      requestId: 'abcdef0123456789',
      durationMs: 7,
      status: 'ok',
      code: 'OK',
      env: {},
    });
    assert.equal(emitted.ok, true);
    assert.equal(emitted.written, true);

    const preview = buildSupportBundle({ root, apply: false });
    assert.equal(preview.ok, true);
    assert.equal(preview.apply, false);
    assert.match(preview.preview_sha256, /^[0-9a-f]{64}$/);
    assert.equal(preview.bundle.project.project_id, undefined);
    assert.equal(preview.bundle.project.project_id_present, true);

    const previewDebugOn = buildSupportBundle({
      root,
      env: {
        ...process.env,
        LAVATORY_DEBUG_UNTIL: String(Date.now() + 60 * 1000),
      },
    });
    const previewDebugOff = buildSupportBundle({
      root,
      env: { ...process.env, LAVATORY_DEBUG_UNTIL: '' },
    });
    assert.equal(previewDebugOn.preview_sha256, preview.preview_sha256);
    assert.equal(previewDebugOff.preview_sha256, preview.preview_sha256);

    for (const key of [
      'installed',
      'running',
      'registered',
      'actual_capture',
      'unknown',
    ]) {
      assert.equal(
        Object.hasOwn(preview.bundle.capabilities, key),
        true,
        `missing capability: ${key}`,
      );
    }

    const previewText = JSON.stringify(preview.bundle);
    const rootEscaped = JSON.stringify(root).slice(1, -1);
    const forbidden = [
      'sk-testsecret',
      'SENTINEL_DOC_BODY_999',
      root,
      rootEscaped,
      'C:\\',
      'C:\\\\',
    ];
    for (const sentinel of forbidden) {
      assert.equal(
        previewText.includes(sentinel),
        false,
        `support bundle leaked sentinel: ${sentinel}`,
      );
    }

    const outPath = path.join(tmp, 'support-bundle.json');
    assert.throws(
      () =>
        buildSupportBundle({
          root,
          apply: true,
          outPath,
          confirmSha256: '0'.repeat(64),
        }),
      (error) => {
        assert.equal(error?.code, 'SUPPORT_BUNDLE_CONFIRM_MISMATCH');
        return true;
      },
    );
    assert.equal(fs.existsSync(outPath), false);

    const applied = buildSupportBundle({
      root,
      apply: true,
      outPath,
      confirmSha256: preview.preview_sha256,
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.apply, true);
    assert.equal(applied.sha256, preview.preview_sha256);
    assert.equal(fs.existsSync(outPath), true);

    const writtenHash = await sha256Hex(fs.readFileSync(outPath));
    assert.equal(writtenHash, preview.preview_sha256);

    assert.throws(
      () =>
        buildSupportBundle({
          root,
          apply: true,
          outPath,
          confirmSha256: preview.preview_sha256,
        }),
      (error) => {
        assert.equal(error?.code, 'SUPPORT_BUNDLE_EXISTS');
        return true;
      },
    );
    assert.equal(await sha256Hex(fs.readFileSync(outPath)), writtenHash);
  });
});
