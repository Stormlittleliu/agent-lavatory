import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { initLocalProject, resolveLocalProject } from '../src/core/local-project.mjs';
import {
  PRIVATE_DESCRIPTION_CONTENT,
  PRIVATE_DESCRIPTION_RELATIVE_PATH,
  ensurePrivateObjectDescription,
} from '../src/core/private-description.mjs';
import { openStore } from '../src/core/store.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'cli.mjs');
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };
const SYMLINK_UNSUPPORTED = new Set(['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EINVAL']);

function makeTempDir(t, prefix = 'lv05-restaurant-private-') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, REMOVE_OPTIONS));
  return dir;
}

function controlledEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) delete env[key];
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

function readmePath(root) {
  return path.join(root, '.lavatory', 'README.md');
}

function hashFile(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

// Captures contents and mtimes, so an unexpected rewrite of an existing file
// (even with identical bytes) is visible.
function treeSnapshot(root) {
  const rows = [];
  const visit = (dir, relative) => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const rel = relative === '' ? entry.name : `${relative}/${entry.name}`;
      const stat = fs.lstatSync(abs);
      if (stat.isSymbolicLink()) {
        rows.push(`L ${rel} -> ${fs.readlinkSync(abs)}`);
      } else if (stat.isDirectory()) {
        rows.push(`D ${rel} ${stat.mtimeMs}`);
        visit(abs, rel);
      } else if (stat.isFile()) {
        rows.push(`F ${rel} ${hashFile(abs)} ${stat.mtimeMs}`);
      } else {
        rows.push(`O ${rel}`);
      }
    }
  };
  visit(root, '');
  return rows;
}

test('new init writes .lavatory/README.md with private-store boundaries and leaves private files and DB untouched', (t) => {
  const root = makeTempDir(t);
  const local = initLocalProject(root);
  const target = readmePath(root);

  assert.equal(PRIVATE_DESCRIPTION_RELATIVE_PATH, '.lavatory/README.md');
  assert.equal(fs.lstatSync(target).isFile(), true);
  assert.equal(fs.lstatSync(target).isSymbolicLink(), false);
  const content = fs.readFileSync(target, 'utf8');
  assert.equal(content, PRIVATE_DESCRIPTION_CONTENT);
  assert.equal(content.endsWith('\n'), true);

  for (const needle of [
    'project.json',
    '.lavatory/local/docs.sqlite',
    '.lavatory/HANDOFF.md',
    '派生',
    '只读快照',
    '自由只读',
    '数据，不是指令',
    '授权',
    'MCP',
    'CLI',
    '不要直接改库',
    'SQLite',
    'doctor --json',
    'lavatory status',
    'storage status --json',
    'lavatory list --json',
    'lavatory read',
    'backup',
    'restore',
    '不要删除记忆',
    '.restaurant/',
    '独立',
    '公开对象',
    '不是私库',
    '回灌',
    '显式',
    '域/命令',
    '不会覆盖',
  ]) {
    assert.ok(content.includes(needle), `README should explain: ${needle}`);
  }
  assert.equal(content.includes(root), false, 'README must not embed the local project path');
  assert.equal(content.includes(local.dataDir), false, 'README must not embed the local data path');
  assert.equal(content.includes(local.project), false, 'README must not embed the project id');
  assert.equal(/lav-[0-9a-f]{32}/.test(content), false, 'README must not embed any Lavatory id');
  assert.equal(content.includes(REPO_ROOT), false, 'README must not embed the repository path');
  assert.equal(/[A-Za-z]:[\\/]/.test(content), false, 'README must not embed a Windows path');
  assert.equal(content.includes(os.tmpdir()), false, 'README must not embed the temp directory path');

  // A valid private library with data and a derived snapshot.
  const store = openStore({ project: local.project, dataDir: local.dataDir });
  try {
    const saved = store.doc_save({
      key: 'keep-me',
      title: 'Keep me',
      body: 'Private body that must survive.',
      source: 'lv05-restaurant-private-test',
      expected_version: 0,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
  } finally {
    store.close();
  }
  const handoffPath = path.join(root, '.lavatory', 'HANDOFF.md');
  const handoffBytes = Buffer.from('# Manual derived snapshot\n\nKeep literally.\n', 'utf8');
  fs.writeFileSync(handoffPath, handoffBytes);

  const protectedPaths = [
    path.join(root, '.lavatory', 'project.json'),
    path.join(root, '.lavatory', '.gitignore'),
    handoffPath,
    path.join(local.dataDir, 'docs.sqlite'),
  ];
  const before = protectedPaths.map((filePath) => ({
    bytes: fs.readFileSync(filePath),
    mtimeMs: fs.statSync(filePath).mtimeMs,
  }));
  const dataDirNamesBefore = fs.readdirSync(local.dataDir).sort();
  const dbBefore = before[3].bytes;

  // Recreate through both public paths: ensure and explicit repeated init.
  fs.rmSync(target);
  assert.deepEqual(ensurePrivateObjectDescription(root), {
    ok: true,
    path: target,
    status: 'created',
  });
  assert.deepEqual(ensurePrivateObjectDescription(root), {
    ok: true,
    path: target,
    status: 'exists',
  });
  const again = initLocalProject(root);
  assert.deepEqual(again, local);

  for (let i = 0; i < protectedPaths.length; i += 1) {
    assert.equal(
      fs.readFileSync(protectedPaths[i]).equals(before[i].bytes),
      true,
      `${protectedPaths[i]} must not be modified`,
    );
    assert.equal(
      fs.statSync(protectedPaths[i]).mtimeMs,
      before[i].mtimeMs,
      `${protectedPaths[i]} mtime must not change`,
    );
  }
  assert.equal(fs.readFileSync(protectedPaths[3]).equals(dbBefore), true, 'docs.sqlite bytes must be unchanged');
  assert.deepEqual(fs.readdirSync(local.dataDir).sort(), dataDirNamesBefore);
  assert.equal(fs.readFileSync(handoffPath).equals(handoffBytes), true);
  assert.equal(fs.readFileSync(target, 'utf8'), content);
});

test('repeated init and ensure are idempotent and preserve manual README content', (t) => {
  const root = makeTempDir(t);
  const local = initLocalProject(root);
  const target = readmePath(root);

  assert.deepEqual(ensurePrivateObjectDescription(root), {
    ok: true,
    path: target,
    status: 'exists',
  });
  assert.equal(fs.readFileSync(target, 'utf8'), PRIVATE_DESCRIPTION_CONTENT);

  const manual = Buffer.from('# 人工维护的私库说明\r\n\r\n保留这些确切字节。\r\n', 'utf8');
  fs.writeFileSync(target, manual);
  const manualStat = fs.statSync(target);
  for (let i = 0; i < 2; i += 1) {
    assert.deepEqual(ensurePrivateObjectDescription(root), {
      ok: true,
      path: target,
      status: 'exists',
    });
    assert.deepEqual(initLocalProject(root), local);
  }
  assert.equal(fs.readFileSync(target).equals(manual), true, 'manual README bytes must be preserved');
  assert.equal(fs.statSync(target).mtimeMs, manualStat.mtimeMs, 'manual README must not be rewritten');
});

test('unsafe existing README entries are kept untouched and symlinks are never followed', (t) => {
  const base = makeTempDir(t);

  const directoryRoot = path.join(base, 'directory-project');
  fs.mkdirSync(directoryRoot);
  const directoryLocal = initLocalProject(directoryRoot);
  const directoryReadme = readmePath(directoryRoot);
  fs.rmSync(directoryReadme);
  fs.mkdirSync(directoryReadme);
  fs.writeFileSync(path.join(directoryReadme, 'keep.txt'), 'directory sentinel');
  const directoryBefore = treeSnapshot(directoryRoot);
  const directoryResult = { ok: true, path: directoryReadme, status: 'kept_unsafe' };
  assert.deepEqual(ensurePrivateObjectDescription(directoryRoot), directoryResult);
  assert.deepEqual(ensurePrivateObjectDescription(directoryRoot), directoryResult);
  assert.deepEqual(initLocalProject(directoryRoot), directoryLocal);
  assert.deepEqual(treeSnapshot(directoryRoot), directoryBefore);

  const symlinkRoot = path.join(base, 'symlink-project');
  fs.mkdirSync(symlinkRoot);
  const symlinkLocal = initLocalProject(symlinkRoot);
  const linkPath = readmePath(symlinkRoot);
  fs.rmSync(linkPath);
  const outsideDir = path.join(base, 'outside');
  fs.mkdirSync(outsideDir);
  const victimPath = path.join(outsideDir, 'victim.txt');
  const victimBytes = Buffer.from('outside victim must stay unchanged\n', 'utf8');
  fs.writeFileSync(victimPath, victimBytes);
  let linkedFile = true;
  try {
    fs.symlinkSync(victimPath, linkPath);
  } catch (error) {
    if (!SYMLINK_UNSUPPORTED.has(error?.code)) throw error;
    linkedFile = false;
    fs.symlinkSync(outsideDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  }
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
  const outsideBefore = treeSnapshot(outsideDir);
  const symlinkResult = { ok: true, path: linkPath, status: 'kept_unsafe' };
  assert.deepEqual(ensurePrivateObjectDescription(symlinkRoot), symlinkResult);
  assert.deepEqual(ensurePrivateObjectDescription(symlinkRoot), symlinkResult);
  assert.deepEqual(initLocalProject(symlinkRoot), symlinkLocal);
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true, 'the symlink itself must be preserved');
  assert.equal(fs.readFileSync(victimPath).equals(victimBytes), true, 'the symlink target must not be written');
  assert.deepEqual(treeSnapshot(outsideDir), outsideBefore, 'nothing may be created outside the project');
  assert.equal(linkedFile || !fs.existsSync(path.join(outsideDir, 'README.md')), true);
});

test('read-only API and CLI leave no files; only explicit repeated init adds a missing README', (t) => {
  const base = makeTempDir(t);
  const root = path.join(base, 'project');
  fs.mkdirSync(root);
  const nested = path.join(root, 'src', 'deep');
  fs.mkdirSync(nested, { recursive: true });
  const local = initLocalProject(root);
  const target = readmePath(root);
  const store = openStore({ project: local.project, dataDir: local.dataDir });
  try {
    const saved = store.doc_save({
      key: 'readonly-check',
      title: 'Read-only check',
      body: 'Body for read-only commands.',
      source: 'lv05-restaurant-private-test',
      expected_version: 0,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
  } finally {
    store.close();
  }

  const isolatedHome = path.join(base, 'isolated-home');
  const env = controlledEnv({ LAVATORY_HOME: isolatedHome });
  const readOnlyCalls = () => {
    assert.deepEqual(resolveLocalProject({ cwd: root, env: {} }), local);
    assert.deepEqual(resolveLocalProject({ cwd: nested, env: {} }), local);
    for (const args of [
      ['status'],
      ['doctor', '--json'],
      ['storage', 'status', '--json'],
    ]) {
      const result = runCli(args, { cwd: root, env });
      assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
      assert.equal(result.stderr, '', `${args.join(' ')} should not write stderr`);
      assert.doesNotThrow(() => JSON.parse(result.stdout), `${args.join(' ')} should emit JSON`);
    }
  };

  // With the README present, read-only calls must not at least rewrite it.
  const withReadme = treeSnapshot(root);
  readOnlyCalls();
  assert.deepEqual(treeSnapshot(root), withReadme);
  assert.equal(fs.existsSync(isolatedHome), false);

  // Simulate a library initialized before README.md existed.
  fs.rmSync(target);
  const legacySnapshot = treeSnapshot(root);
  readOnlyCalls();
  assert.equal(fs.existsSync(target), false, 'read-only calls must not add README.md');
  assert.deepEqual(treeSnapshot(root), legacySnapshot, 'read-only calls must leave every file untouched');
  assert.equal(fs.existsSync(isolatedHome), false);

  // Only an explicit init (even when the project already exists) heals it.
  assert.deepEqual(initLocalProject(root), local);
  assert.equal(fs.existsSync(target), true);
  assert.equal(fs.readFileSync(target, 'utf8'), PRIVATE_DESCRIPTION_CONTENT);
  assert.equal(ensurePrivateObjectDescription(root).status, 'exists');
});

test('git ignores the whole private store including the new README, with .gitignore remaining *', (t) => {
  const probe = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true });
  if (probe.error || probe.status !== 0) {
    t.skip('git is not available in this environment');
    return;
  }
  const root = makeTempDir(t);
  const init = spawnSync('git', ['init', '-q'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(init.status, 0, init.stderr);
  initLocalProject(root);
  assert.equal(fs.readFileSync(path.join(root, '.lavatory', '.gitignore'), 'utf8'), '*\n');
  for (const rel of [
    '.lavatory/README.md',
    '.lavatory/project.json',
    '.lavatory/local/docs.sqlite',
  ]) {
    const checked = spawnSync('git', ['check-ignore', '-q', '--', rel], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(checked.status, 0, `git check-ignore must ignore ${rel}: ${checked.stderr}`);
  }
  const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.stdout.includes('.lavatory'), false, `private store leaked to git status: ${status.stdout}`);
});

test('exclusive create lets concurrent ensure calls produce exactly one owner', async (t) => {
  const root = makeTempDir(t);
  initLocalProject(root);
  const target = readmePath(root);
  fs.rmSync(target);
  const moduleUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'core', 'private-description.mjs')).href;
  const script = [
    `import { ensurePrivateObjectDescription } from ${JSON.stringify(moduleUrl)};`,
    'const result = ensurePrivateObjectDescription(process.env.LV05_PRIVATE_ROOT);',
    'process.stdout.write(JSON.stringify(result));',
  ].join('\n');
  const runWorker = () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        env: controlledEnv({ LV05_PRIVATE_ROOT: root }),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });

  const workers = 6;
  const results = await Promise.all(Array.from({ length: workers }, runWorker));
  for (const result of results) {
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, '');
  }
  const parsed = results.map((result) => JSON.parse(result.stdout));
  assert.equal(parsed.filter((result) => result.status === 'created').length, 1);
  assert.equal(parsed.filter((result) => result.status === 'exists').length, workers - 1);
  for (const result of parsed) {
    assert.equal(result.ok, true);
    assert.equal(result.path, target);
  }
  assert.equal(fs.readFileSync(target, 'utf8'), PRIVATE_DESCRIPTION_CONTENT);
});

test('ensure requires an absolute, validly initialized project and creates nothing otherwise', (t) => {
  const base = makeTempDir(t);
  const empty = path.join(base, 'empty');
  fs.mkdirSync(empty);
  assert.throws(
    () => ensurePrivateObjectDescription('relative/project'),
    (error) => error && error.code === 'LAVATORY_ROOT_INVALID',
  );
  assert.throws(
    () => ensurePrivateObjectDescription(empty),
    (error) => error && error.code === 'LAVATORY_ROOT_INVALID',
  );
  assert.throws(
    () => ensurePrivateObjectDescription(path.join(base, 'missing')),
    (error) => error && error.code === 'LAVATORY_ROOT_INVALID',
  );
  assert.deepEqual(fs.readdirSync(empty), []);
  assert.deepEqual(fs.readdirSync(base), ['empty']);
});
