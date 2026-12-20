import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { initLocalProject } from '../src/core/local-project.mjs';
import { openStore } from '../src/core/store.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'cli.mjs');
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };

function makeTempDir(t, prefix = 'lavatory-lv-build08-cli-') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, REMOVE_OPTIONS));
  return dir;
}

function controlledEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

function runCli(args, { cwd, env }) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
}

function parseJson(result, label) {
  assert.notEqual(result.stdout.trim().length, 0, `${label}: empty stdout (stderr: ${result.stderr})`);
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    assert.fail(`${label}: invalid JSON (${error.message}): ${result.stdout.slice(0, 500)}`);
  }
}

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function saveDoc(store, key, fields = {}) {
  const result = store.doc_save({
    key,
    title: fields.title ?? `Title ${key}`,
    body: fields.body ?? `Body ${key}`,
    source: fields.source ?? 'lv-build08-cli-test',
    expected_version: fields.expected_version ?? 0,
    ...(fields.kind !== undefined ? { kind: fields.kind } : {}),
  });
  assert.equal(result.ok, true, `doc_save(${key}) must succeed: ${JSON.stringify(result)}`);
  return result.doc;
}

test('CLI init --preview-guide is read-only, --write-guide writes markers, and --remove-guide restores human content byte-for-byte', (t) => {
  const base = makeTempDir(t, 'lav-build08-cli-guide-');
  const workDir = path.join(base, 'project');
  fs.mkdirSync(workDir, { recursive: true });
  const env = controlledEnv({ LAVATORY_HOME: path.join(base, 'unused-home') });

  const preview = runCli(['init', '--preview-guide'], { cwd: workDir, env });
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(preview.stderr, '');
  const previewJson = parseJson(preview, 'init --preview-guide');
  assert.equal(previewJson.ok, true);
  assert.equal(previewJson.preview.ok, true);
  assert.equal(path.basename(previewJson.preview.path), 'AGENTS.md');
  assert.equal(previewJson.preview.exists, false);
  assert.equal(previewJson.preview.action, 'create');
  assert.equal(typeof previewJson.preview.block, 'string');
  assert.equal(fs.existsSync(path.join(workDir, '.lavatory')), false);
  assert.equal(fs.existsSync(path.join(workDir, 'AGENTS.md')), false);
  assert.deepEqual(fs.readdirSync(workDir), []);

  const humanContent = '# Project Notes\n\nKeep this human line.\n';
  const readmePath = path.join(workDir, 'README.md');
  fs.writeFileSync(readmePath, humanContent, 'utf8');

  const written = runCli(['init', '--write-guide'], { cwd: workDir, env });
  assert.equal(written.status, 0, written.stderr);
  assert.equal(written.stderr, '');
  const writtenJson = parseJson(written, 'init --write-guide');
  assert.match(writtenJson.project, /^lav-[0-9a-f]{32}$/);
  assert.equal(fs.existsSync(path.join(workDir, '.lavatory', 'project.json')), true);
  const withGuide = fs.readFileSync(readmePath, 'utf8');
  assert.ok(withGuide.startsWith(humanContent));
  assert.ok(withGuide.includes('<!-- lavatory:guide:start -->'));
  assert.ok(withGuide.includes('<!-- lavatory:guide:end -->'));

  fs.rmSync(path.join(workDir, '.lavatory'), REMOVE_OPTIONS);
  const removed = runCli(['init', '--remove-guide'], { cwd: workDir, env });
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(removed.stderr, '');
  const removedJson = parseJson(removed, 'init --remove-guide');
  assert.equal(removedJson.ok, true);
  assert.equal(removedJson.guide_removed.ok, true);
  assert.equal(removedJson.guide_removed.removed, true);
  assert.equal(removedJson.guide_removed.preserved_human_content, true);
  assert.equal(fs.existsSync(path.join(workDir, '.lavatory')), false);
  const restored = fs.readFileSync(readmePath, 'utf8');
  assert.equal(restored, humanContent);
  assert.equal(restored.includes('<!-- lavatory:guide:start -->'), false);
  assert.equal(restored.includes('<!-- lavatory:guide:end -->'), false);

  const noop = runCli(['init', '--remove-guide'], { cwd: workDir, env });
  assert.equal(noop.status, 0, noop.stderr);
  const noopJson = parseJson(noop, 'init --remove-guide idempotent');
  assert.equal(noopJson.guide_removed.removed, false);
  assert.equal(fs.readFileSync(readmePath, 'utf8'), humanContent);
});

test('CLI init --remove-guide round-trips CRLF files with blank lines and no trailing newline byte-for-byte', (t) => {
  const base = makeTempDir(t, 'lav-build08-cli-guide-crlf-');
  const workDir = path.join(base, 'project');
  fs.mkdirSync(workDir, { recursive: true });
  const env = controlledEnv({ LAVATORY_HOME: path.join(base, 'unused-home') });
  const notePath = path.join(workDir, 'README.md');
  const original =
    '# CRLF Notes\r\n\r\n\r\nHuman line one.\r\n\r\nHuman line two without newline';
  fs.writeFileSync(notePath, original, 'utf8');
  const originalBytes = fs.readFileSync(notePath);

  const written = runCli(['init', '--write-guide', 'README.md'], { cwd: workDir, env });
  assert.equal(written.status, 0, written.stderr);
  assert.equal(written.stderr, '');
  const writtenJson = parseJson(written, 'init --write-guide CRLF');
  assert.equal(writtenJson.guide_written.created, false);
  assert.equal(writtenJson.guide_written.updated, true);
  const withGuide = fs.readFileSync(notePath, 'utf8');
  assert.ok(withGuide.startsWith(original));
  assert.ok(withGuide.includes('<!-- lavatory:guide:start -->'));
  assert.ok(withGuide.includes('<!-- lavatory:guide:end -->'));
  assert.equal(withGuide.replace(/\r\n/g, '').includes('\n'), false);

  const removed = runCli(['init', '--remove-guide', 'README.md'], { cwd: workDir, env });
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(removed.stderr, '');
  const removedJson = parseJson(removed, 'init --remove-guide CRLF');
  assert.equal(removedJson.ok, true);
  assert.equal(removedJson.guide_removed.removed, true);
  assert.equal(removedJson.guide_removed.preserved_human_content, true);
  assert.deepEqual(fs.readFileSync(notePath), originalBytes);
});

test('CLI share previews sanitized content by default and --apply writes identical sha256 bytes', (t) => {
  const base = makeTempDir(t, 'lav-build08-cli-share-');
  const workDir = path.join(base, 'project');
  fs.mkdirSync(workDir, { recursive: true });
  const local = initLocalProject(workDir);
  const store = openStore({ project: local.project, dataDir: local.dataDir });
  try {
    const secret = 'sk-proj-cliabcdefgh12345678';
    const tokenSecret = 'tokensecret12345678';
    saveDoc(store, 'cli-handoff', {
      title: 'CLI Handoff',
      kind: 'handoff',
      body: [
        '# Handoff Body',
        `api_key=${secret}`,
        `token=${tokenSecret}`,
        `root ${local.root}${path.sep}src${path.sep}db.mjs`,
        'win C:\\Users\\Alice\\repo\\src\\db.mjs',
        'posix /home/bob/work/src/db.mjs',
        'relative src/db.mjs stays',
      ].join('\n'),
    });
    saveDoc(store, 'cli-decision', {
      title: 'CLI Decision',
      kind: 'decision',
      body: 'Use relative src/db.mjs. secret=decisionsecret123',
    });
    saveDoc(store, 'cli-note-skip', {
      title: 'CLI Note',
      kind: 'note',
      body: 'NOTE_SHOULD_NOT_BE_IN_DEFAULT_SHARE',
    });
  } finally {
    store.close();
  }
  const env = controlledEnv({ LAVATORY_HOME: path.join(base, 'archive-home') });

  const previewResult = runCli(['share', '--json'], { cwd: workDir, env });
  assert.equal(previewResult.status, 0, previewResult.stderr);
  assert.equal(previewResult.stderr, '');
  const preview = parseJson(previewResult, 'share --json preview');
  assert.equal(preview.ok, true);
  assert.equal(preview.mode, 'preview');
  assert.equal(preview.project, local.project);
  assert.match(preview.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(preview.included_keys, ['cli-decision', 'cli-handoff']);
  assert.equal(
    preview.redactions.total,
    preview.redactions.secrets + preview.redactions.paths,
  );
  assert.ok(preview.redactions.secrets > 0);
  assert.ok(preview.redactions.paths > 0);
  assert.ok(preview.content.includes('[REDACTED_SECRET]'));
  assert.ok(preview.content.includes('[REDACTED_PATH]'));
  assert.ok(preview.content.includes('relative src/db.mjs stays'));
  assert.ok(preview.content.includes('DO NOT reverse-import'));
  assert.equal(preview.content.includes('NOTE_SHOULD_NOT_BE_IN_DEFAULT_SHARE'), false);
  for (const leaked of [
    'sk-proj-cliabcdefgh12345678',
    'tokensecret12345678',
    'decisionsecret123',
    local.root,
    'C:\\Users\\Alice',
    '/home/bob/work',
  ]) {
    assert.equal(preview.content.includes(leaked), false, `preview leaked: ${leaked}`);
  }
  assert.equal(
    preview.sha256,
    createHash('sha256').update(preview.content, 'utf8').digest('hex'),
  );

  const outDir = path.join(base, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const previewIgnoredOut = path.join(outDir, 'not-created-by-preview.md');
  const previewWithOut = runCli(
    ['share', '--out', previewIgnoredOut, '--json'],
    { cwd: workDir, env },
  );
  assert.equal(previewWithOut.status, 0, previewWithOut.stderr);
  assert.equal(fs.existsSync(previewIgnoredOut), false);
  assert.deepEqual(fs.readdirSync(outDir), []);

  const scopedPreviewResult = runCli(
    ['share', '--kind', 'decision', '--json'],
    { cwd: workDir, env },
  );
  assert.equal(scopedPreviewResult.status, 0, scopedPreviewResult.stderr);
  assert.equal(scopedPreviewResult.stderr, '');
  const scopedPreview = parseJson(scopedPreviewResult, 'share --kind decision preview');
  assert.equal(scopedPreview.mode, 'preview');
  assert.deepEqual(scopedPreview.included_keys, ['cli-decision']);
  assert.match(scopedPreview.sha256, /^[0-9a-f]{64}$/);

  const outPath = path.join(outDir, 'shared.md');
  const applied = runCli(
    [
      'share',
      '--kind',
      'decision',
      '--out',
      outPath,
      '--apply',
      '--confirm-sha256',
      scopedPreview.sha256,
      '--json',
    ],
    { cwd: workDir, env },
  );
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(applied.stderr, '');
  const appliedJson = parseJson(applied, 'share --apply --json');
  assert.equal(appliedJson.ok, true);
  assert.equal(appliedJson.path, outPath);
  assert.equal(appliedJson.sha256, scopedPreview.sha256);
  assert.equal(sha256File(outPath), scopedPreview.sha256);
  assert.equal(fs.readFileSync(outPath, 'utf8'), scopedPreview.content);

  const secondApply = runCli(
    [
      'share',
      '--kind',
      'decision',
      '--out',
      outPath,
      '--apply',
      '--confirm-sha256',
      scopedPreview.sha256,
      '--json',
    ],
    { cwd: workDir, env },
  );
  assert.equal(secondApply.status, 1);
  assert.equal(secondApply.stderr, '');
  const secondJson = parseJson(secondApply, 'share second --apply');
  assert.equal(secondJson.ok, false);
  assert.equal(secondJson.code, 'SHARE_TARGET_EXISTS');
  assert.equal(typeof secondJson.message, 'string');
  assert.equal(sha256File(outPath), scopedPreview.sha256);

  const missing = runCli(['share', '--keys', 'missing-key', '--json'], { cwd: workDir, env });
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr, '');
  const missingJson = parseJson(missing, 'share missing key --json');
  assert.equal(missingJson.ok, false);
  assert.equal(missingJson.code, 'NOT_FOUND');
  assert.equal(typeof missingJson.message, 'string');
});

function setupShareProject(t, prefix) {
  const base = makeTempDir(t, prefix);
  const workDir = path.join(base, 'project');
  fs.mkdirSync(workDir, { recursive: true });
  const local = initLocalProject(workDir);
  const store = openStore({ project: local.project, dataDir: local.dataDir });
  try {
    saveDoc(store, 'mutating-decision', {
      title: 'Mutating Decision',
      kind: 'decision',
      body: 'Original decision body for preview A.',
    });
    saveDoc(store, 'mutating-handoff', {
      title: 'Mutating Handoff',
      kind: 'handoff',
      body: 'Original handoff body for preview A.',
    });
  } finally {
    store.close();
  }
  const env = controlledEnv({ LAVATORY_HOME: path.join(base, 'archive-home') });
  const outDir = path.join(base, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  return { base, workDir, local, env, outDir };
}

test('CLI share --apply rejects a stale preview digest after doc mutation with zero output file', (t) => {
  const { workDir, local, env, outDir } = setupShareProject(
    t,
    'lav-build08-cli-share-mismatch-',
  );
  const previewResult = runCli(['share', '--kind', 'decision', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(previewResult.status, 0, previewResult.stderr);
  assert.equal(previewResult.stderr, '');
  const preview = parseJson(previewResult, 'share preview A');
  assert.match(preview.sha256, /^[0-9a-f]{64}$/);

  const store = openStore({ project: local.project, dataDir: local.dataDir });
  try {
    const saved = store.doc_save({
      key: 'mutating-decision',
      title: 'Mutating Decision',
      body: 'Mutated decision body for state B.',
      source: 'lv-build08-cli-test',
      expected_version: 1,
      kind: 'decision',
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
  } finally {
    store.close();
  }

  const outPath = path.join(outDir, 'stale-preview.md');
  const applied = runCli(
    [
      'share',
      '--kind',
      'decision',
      '--out',
      outPath,
      '--apply',
      '--confirm-sha256',
      preview.sha256,
      '--json',
    ],
    { cwd: workDir, env },
  );
  assert.equal(applied.status, 1, applied.stderr);
  assert.equal(applied.stderr, '');
  const appliedJson = parseJson(applied, 'share apply stale preview');
  assert.equal(appliedJson.ok, false);
  assert.equal(appliedJson.code, 'SHARE_PREVIEW_MISMATCH');
  assert.equal(typeof appliedJson.message, 'string');
  assert.equal(fs.existsSync(outPath), false);
  assert.deepEqual(fs.readdirSync(outDir), []);
});

test('CLI share --apply requires --confirm-sha256 and creates zero output file', (t) => {
  const { workDir, env, outDir } = setupShareProject(t, 'lav-build08-cli-share-confirm-');
  const outPath = path.join(outDir, 'missing-confirm.md');

  const missing = runCli(
    ['share', '--kind', 'decision', '--out', outPath, '--apply', '--json'],
    { cwd: workDir, env },
  );
  assert.equal(missing.status, 1, missing.stderr);
  assert.equal(missing.stderr, '');
  const missingJson = parseJson(missing, 'share apply missing confirm');
  assert.equal(missingJson.ok, false);
  assert.equal(missingJson.code, 'SHARE_CONFIRM_REQUIRED');
  assert.equal(fs.existsSync(outPath), false);
  assert.deepEqual(fs.readdirSync(outDir), []);

  for (const invalidConfirm of ['abc123', 'A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64)]) {
    const invalid = runCli(
      [
        'share',
        '--kind',
        'decision',
        '--out',
        outPath,
        '--apply',
        '--confirm-sha256',
        invalidConfirm,
        '--json',
      ],
      { cwd: workDir, env },
    );
    assert.equal(invalid.status, 1, `invalid confirm ${invalidConfirm}`);
    const invalidJson = parseJson(invalid, `share apply invalid confirm ${invalidConfirm}`);
    assert.equal(invalidJson.code, 'SHARE_CONFIRM_REQUIRED');
    assert.equal(fs.existsSync(outPath), false);
  }
  assert.deepEqual(fs.readdirSync(outDir), []);
});

test('CLI share --apply requires explicit --keys or --kind and creates zero output file', (t) => {
  const { workDir, env, outDir } = setupShareProject(t, 'lav-build08-cli-share-select-');
  const previewResult = runCli(['share', '--json'], { cwd: workDir, env });
  assert.equal(previewResult.status, 0, previewResult.stderr);
  const preview = parseJson(previewResult, 'share default preview');

  const outPath = path.join(outDir, 'missing-selection.md');
  const applied = runCli(
    [
      'share',
      '--out',
      outPath,
      '--apply',
      '--confirm-sha256',
      preview.sha256,
      '--json',
    ],
    { cwd: workDir, env },
  );
  assert.equal(applied.status, 1, applied.stderr);
  assert.equal(applied.stderr, '');
  const appliedJson = parseJson(applied, 'share apply missing selection');
  assert.equal(appliedJson.ok, false);
  assert.equal(appliedJson.code, 'SHARE_SELECTION_REQUIRED');
  assert.equal(fs.existsSync(outPath), false);
  assert.deepEqual(fs.readdirSync(outDir), []);
});

test('CLI share plain-text preview prints Markdown to stdout with digest on stderr and never touches docs.sqlite', (t) => {
  const { workDir, local, env } = setupShareProject(t, 'lav-build08-cli-share-plain-');
  const docsDbPath = path.join(local.dataDir, 'docs.sqlite');
  assert.equal(fs.existsSync(docsDbPath), true);
  const statBefore = fs.statSync(docsDbPath);
  const filesBefore = fs.readdirSync(local.dataDir).sort();
  const bytesBefore = fs.readFileSync(docsDbPath);

  const jsonPreview = runCli(['share', '--kind', 'decision', '--json'], {
    cwd: workDir,
    env,
  });
  assert.equal(jsonPreview.status, 0, jsonPreview.stderr);
  assert.equal(jsonPreview.stderr, '');
  const preview = parseJson(jsonPreview, 'share json preview for plain comparison');
  assert.match(preview.sha256, /^[0-9a-f]{64}$/);

  const plainPreview = runCli(['share', '--kind', 'decision'], { cwd: workDir, env });
  assert.equal(plainPreview.status, 0, plainPreview.stderr);
  assert.equal(plainPreview.stdout, preview.content);
  assert.equal(plainPreview.stderr, `Preview SHA-256: ${preview.sha256}\n`);
  assert.match(plainPreview.stderr, /Preview SHA-256: ([0-9a-f]{64})\n/);

  const statAfter = fs.statSync(docsDbPath);
  assert.equal(statAfter.size, statBefore.size);
  assert.equal(statAfter.mtimeMs, statBefore.mtimeMs);
  assert.deepEqual(fs.readdirSync(local.dataDir).sort(), filesBefore);
  assert.deepEqual(fs.readFileSync(docsDbPath), bytesBefore);
});
