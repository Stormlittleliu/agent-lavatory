import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeFileAnchor, evaluateFreshness } from '../src/core/freshness.mjs';
import { initLocalProject } from '../src/core/local-project.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'cli.mjs');

async function makeTempRoot(t, prefix = 'lavatory-freshness-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function sha256Of(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function controlledEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  return Object.assign(env, extra);
}

function runCli(args, { cwd, env = controlledEnv() }) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
}

test('evaluateFreshness returns none for empty or missing anchors and never throws on malformed inputs', () => {
  assert.deepEqual(evaluateFreshness([]), { status: 'none', checks: [] });
  assert.deepEqual(evaluateFreshness(null), { status: 'none', checks: [] });
  assert.deepEqual(evaluateFreshness(undefined), { status: 'none', checks: [] });
  assert.deepEqual(evaluateFreshness('not-an-array'), { status: 'none', checks: [] });

  const malformed = evaluateFreshness([null, 42, { type: 'unknown-kind' }], { root: null });
  assert.equal(malformed.status, 'unknown');
  assert.equal(malformed.checks.length, 3);
  for (const check of malformed.checks) {
    assert.equal(check.status, 'unknown');
  }
});

test('computeFileAnchor computes normalized sha256 anchors and rejects invalid paths', async (t) => {
  const root = await makeTempRoot(t);
  await mkdir(path.join(root, 'sub'), { recursive: true });
  await writeFile(path.join(root, 'sub', 'alpha.txt'), 'hello world\n', 'utf8');

  const anchor = computeFileAnchor(root, './sub//alpha.txt');
  assert.deepEqual(anchor, {
    type: 'file',
    path: 'sub/alpha.txt',
    sha256: sha256Of('hello world\n'),
  });

  const invalidCases = [
    [null, 'sub/alpha.txt'],
    [path.join(root, 'missing-root'), 'sub/alpha.txt'],
    [path.join(root, 'sub', 'alpha.txt'), 'sub/alpha.txt'],
    [root, ''],
    [root, null],
    [root, '.'],
    [root, './'],
    [root, 'sub/'],
    [root, '/sub/alpha.txt'],
    [root, '../outside.txt'],
    [root, 'sub/../sub/alpha.txt'],
    [root, 'sub\\alpha.txt'],
    [root, 'sub/alpha\u0000.txt'],
    [root, 'sub/alpha\ud800.txt'],
    [root, 'C:sub/alpha.txt'],
    [root, 'C:/sub/alpha.txt'],
    [root, 'sub/missing.txt'],
    [root, 'sub'],
  ];

  for (const [testRoot, testPath] of invalidCases) {
    assert.throws(
      () => computeFileAnchor(testRoot, testPath),
      (err) => err instanceof Error && err.code === 'ANCHOR_PATH_INVALID',
      `expected ANCHOR_PATH_INVALID for (${String(testRoot)}, ${String(testPath)})`,
    );
  }
});

test('computeFileAnchor and evaluateFreshness reject symlinks escaping root while allowing internal symlinks', async (t) => {
  const workspace = await makeTempRoot(t);
  const root = path.join(workspace, 'project');
  const outside = path.join(workspace, 'outside');
  await mkdir(path.join(root, 'inside'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(root, 'inside', 'ok.txt'), 'inside-data', 'utf8');
  await writeFile(path.join(outside, 'secret.txt'), 'secret-data', 'utf8');

  const escapeDir = path.join(root, 'escape-dir');
  const insideLink = path.join(root, 'inside-link');
  try {
    await symlink(outside, escapeDir, process.platform === 'win32' ? 'junction' : 'dir');
    await symlink(
      path.join(root, 'inside'),
      insideLink,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  } catch (error) {
    if (error && (error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'ENOTSUP')) {
      t.skip(`symlink creation not permitted: ${error.code}`);
      return;
    }
    throw error;
  }

  const okAnchor = computeFileAnchor(root, 'inside-link/ok.txt');
  assert.equal(okAnchor.sha256, sha256Of('inside-data'));
  assert.equal(evaluateFreshness([okAnchor], { root }).status, 'fresh');

  assert.throws(
    () => computeFileAnchor(root, 'escape-dir/secret.txt'),
    (err) => err instanceof Error && err.code === 'ANCHOR_PATH_INVALID',
  );

  const escapedExisting = evaluateFreshness(
    [{ type: 'file', path: 'escape-dir/secret.txt', sha256: sha256Of('secret-data') }],
    { root },
  );
  assert.equal(escapedExisting.status, 'unknown');
  assert.equal(escapedExisting.checks[0].status, 'unknown');

  const escapedMissing = evaluateFreshness(
    [{ type: 'file', path: 'escape-dir/does-not-exist.txt', sha256: sha256Of('x') }],
    { root },
  );
  assert.equal(escapedMissing.status, 'unknown');
  assert.equal(escapedMissing.checks[0].status, 'unknown');
});

test('evaluateFreshness handles file fresh, changed, missing, directory, and no-root states', async (t) => {
  const root = await makeTempRoot(t);
  await mkdir(path.join(root, 'dir'), { recursive: true });
  const filePath = path.join(root, 'doc.txt');
  await writeFile(filePath, 'v1', 'utf8');
  const anchor = computeFileAnchor(root, 'doc.txt');

  const fresh = evaluateFreshness([anchor], { root });
  assert.deepEqual(fresh, {
    status: 'fresh',
    checks: [{ type: 'file', ref: 'doc.txt', status: 'fresh' }],
  });

  await writeFile(filePath, 'v2', 'utf8');
  const changed = evaluateFreshness([anchor], { root });
  assert.deepEqual(changed, {
    status: 'stale',
    checks: [{ type: 'file', ref: 'doc.txt', status: 'stale', detail: 'changed' }],
  });

  await rm(filePath);
  const missing = evaluateFreshness([anchor], { root });
  assert.deepEqual(missing, {
    status: 'stale',
    checks: [{ type: 'file', ref: 'doc.txt', status: 'stale', detail: 'missing' }],
  });

  const noRoot = evaluateFreshness([anchor], { root: null });
  assert.equal(noRoot.status, 'unknown');
  assert.equal(noRoot.checks[0].status, 'unknown');

  const notAFile = evaluateFreshness(
    [{ type: 'file', path: 'dir', sha256: anchor.sha256 }],
    { root },
  );
  assert.equal(notAFile.status, 'unknown');
  assert.equal(notAFile.checks[0].status, 'unknown');

  const badSha = evaluateFreshness(
    [{ type: 'file', path: 'doc.txt', sha256: 'not-hex' }],
    { root },
  );
  assert.equal(badSha.status, 'unknown');
  assert.equal(badSha.checks[0].status, 'unknown');
});

test('evaluateFreshness verifies commit anchors in a temp git repo (fresh, commits_since, unreachable)', async (t) => {
  const repo = await makeTempRoot(t, 'lavatory-git-');
  git(['init'], repo);
  git(['config', 'user.email', 'test@example.com'], repo);
  git(['config', 'user.name', 'Test User'], repo);

  await writeFile(path.join(repo, 'a.txt'), 'one\n', 'utf8');
  git(['add', 'a.txt'], repo);
  git(['commit', '-m', 'c1'], repo);
  const c1 = git(['rev-parse', 'HEAD'], repo);
  const mainBranch = git(['rev-parse', '--abbrev-ref', 'HEAD'], repo);

  git(['checkout', '-b', 'side'], repo);
  await writeFile(path.join(repo, 'side.txt'), 'side\n', 'utf8');
  git(['add', 'side.txt'], repo);
  git(['commit', '-m', 'c_side'], repo);
  const cSide = git(['rev-parse', 'HEAD'], repo);

  git(['checkout', mainBranch], repo);
  await writeFile(path.join(repo, 'a.txt'), 'two\n', 'utf8');
  git(['add', 'a.txt'], repo);
  git(['commit', '-m', 'c2'], repo);

  await writeFile(path.join(repo, 'a.txt'), 'three\n', 'utf8');
  git(['add', 'a.txt'], repo);
  git(['commit', '-m', 'c3'], repo);
  const c3 = git(['rev-parse', 'HEAD'], repo);
  const blobSha = git(['rev-parse', 'HEAD:a.txt'], repo);

  const headCheck = evaluateFreshness([{ type: 'commit', sha: c3 }], { root: repo });
  assert.deepEqual(headCheck, {
    status: 'fresh',
    checks: [{ type: 'commit', ref: c3, status: 'fresh', detail: 'commits_since:0' }],
  });

  const ancestorCheck = evaluateFreshness([{ type: 'commit', sha: c1.slice(0, 7) }], { root: repo });
  assert.deepEqual(ancestorCheck, {
    status: 'fresh',
    checks: [{ type: 'commit', ref: c1.slice(0, 7), status: 'fresh', detail: 'commits_since:2' }],
  });

  const sideCheck = evaluateFreshness([{ type: 'commit', sha: cSide }], { root: repo });
  assert.deepEqual(sideCheck, {
    status: 'stale',
    checks: [{ type: 'commit', ref: cSide, status: 'stale', detail: 'unreachable' }],
  });

  const missingSha = '0'.repeat(40);
  const missingCheck = evaluateFreshness([{ type: 'commit', sha: missingSha }], { root: repo });
  assert.deepEqual(missingCheck, {
    status: 'stale',
    checks: [{ type: 'commit', ref: missingSha, status: 'stale', detail: 'unreachable' }],
  });

  const blobCheck = evaluateFreshness([{ type: 'commit', sha: blobSha }], { root: repo });
  assert.deepEqual(blobCheck, {
    status: 'stale',
    checks: [{ type: 'commit', ref: blobSha, status: 'stale', detail: 'unreachable' }],
  });
});

test('evaluateFreshness handles unborn git repo, non-repo, and unavailable git', async (t) => {
  const unbornRepo = await makeTempRoot(t, 'lavatory-unborn-');
  git(['init'], unbornRepo);
  const someSha = '1234567';
  const unbornRes = evaluateFreshness([{ type: 'commit', sha: someSha }], { root: unbornRepo });
  assert.deepEqual(unbornRes, {
    status: 'stale',
    checks: [{ type: 'commit', ref: someSha, status: 'stale', detail: 'unreachable' }],
  });

  const nonRepo = await makeTempRoot(t, 'lavatory-nonrepo-');
  const nonRepoRes = evaluateFreshness([{ type: 'commit', sha: someSha }], { root: nonRepo });
  assert.equal(nonRepoRes.status, 'unknown');
  assert.equal(nonRepoRes.checks[0].status, 'unknown');

  const realRepo = await makeTempRoot(t, 'lavatory-git-unavail-');
  git(['init'], realRepo);

  const missingBin = evaluateFreshness(
    [{ type: 'commit', sha: someSha }],
    { root: realRepo, git: 'definitely-not-a-git-binary-lavatory-test' },
  );
  assert.equal(missingBin.status, 'unknown');
  assert.equal(missingBin.checks[0].status, 'unknown');

  const nullGit = evaluateFreshness(
    [{ type: 'commit', sha: someSha }],
    { root: realRepo, git: null },
  );
  assert.equal(nullGit.status, 'unknown');
  assert.equal(nullGit.checks[0].status, 'unknown');

  const timeoutGit = evaluateFreshness(
    [{ type: 'commit', sha: someSha }],
    {
      root: realRepo,
      git: () => {
        const err = new Error('timed out');
        err.code = 'ETIMEDOUT';
        err.killed = true;
        throw err;
      },
    },
  );
  assert.equal(timeoutGit.status, 'unknown');
  assert.equal(timeoutGit.checks[0].status, 'unknown');

  const noRootCommit = evaluateFreshness([{ type: 'commit', sha: someSha }], { root: null });
  assert.equal(noRootCommit.status, 'unknown');
  assert.equal(noRootCommit.checks[0].status, 'unknown');

  const invalidSha = evaluateFreshness([{ type: 'commit', sha: 'not-a-sha' }], { root: realRepo });
  assert.equal(invalidSha.status, 'unknown');
  assert.equal(invalidSha.checks[0].status, 'unknown');
});

test('evaluateFreshness handles fact anchors and status aggregation precedence (stale > unknown > fresh)', async (t) => {
  const root = await makeTempRoot(t);
  await writeFile(path.join(root, 'ok.txt'), 'ok', 'utf8');
  const okAnchor = computeFileAnchor(root, 'ok.txt');
  const factAnchor = { type: 'fact', text: 'Node 24 is required' };

  const factOnly = evaluateFreshness([factAnchor], { root });
  assert.deepEqual(factOnly, {
    status: 'unknown',
    checks: [{ type: 'fact', ref: 'Node 24 is required', status: 'unknown', detail: 'unverifiable' }],
  });

  const freshPlusFact = evaluateFreshness([okAnchor, factAnchor], { root });
  assert.equal(freshPlusFact.status, 'unknown');
  assert.equal(freshPlusFact.checks.length, 2);

  await writeFile(path.join(root, 'ok.txt'), 'changed', 'utf8');
  const stalePlusFact = evaluateFreshness([okAnchor, factAnchor], { root });
  assert.equal(stalePlusFact.status, 'stale');
});

test('lavatory anchor CLI resolves root from .lavatory binding or cwd git root and prints JSON array', async (t) => {
  const localRoot = await makeTempRoot(t, 'lavatory-cli-local-');
  initLocalProject(localRoot);
  await mkdir(path.join(localRoot, 'src', 'nested'), { recursive: true });
  await writeFile(path.join(localRoot, 'README.md'), '# hello\n', 'utf8');
  await writeFile(path.join(localRoot, 'src', 'nested', 'mod.mjs'), 'export const x = 1;\n', 'utf8');

  const fromSubdir = runCli(['anchor', '../../README.md', 'mod.mjs'], {
    cwd: path.join(localRoot, 'src', 'nested'),
  });
  assert.equal(fromSubdir.status, 0, fromSubdir.stderr);
  assert.equal(fromSubdir.stderr, '');
  assert.deepEqual(JSON.parse(fromSubdir.stdout), [
    { type: 'file', path: 'README.md', sha256: sha256Of('# hello\n') },
    { type: 'file', path: 'src/nested/mod.mjs', sha256: sha256Of('export const x = 1;\n') },
  ]);

  const gitRoot = await makeTempRoot(t, 'lavatory-cli-git-');
  git(['init'], gitRoot);
  await mkdir(path.join(gitRoot, 'lib'), { recursive: true });
  await writeFile(path.join(gitRoot, 'lib', 'index.mjs'), 'export default 42;\n', 'utf8');

  const fromGitSubdir = runCli(['anchor', 'index.mjs'], {
    cwd: path.join(gitRoot, 'lib'),
  });
  assert.equal(fromGitSubdir.status, 0, fromGitSubdir.stderr);
  assert.deepEqual(JSON.parse(fromGitSubdir.stdout), [
    { type: 'file', path: 'lib/index.mjs', sha256: sha256Of('export default 42;\n') },
  ]);

  const noArgs = runCli(['anchor'], { cwd: localRoot });
  assert.notEqual(noArgs.status, 0);
  assert.equal(noArgs.stdout, '');
  assert.match(noArgs.stderr, /Usage: lavatory anchor <path\.\.\.>/);

  const missingFile = runCli(['anchor', 'nope.txt'], { cwd: localRoot });
  assert.notEqual(missingFile.status, 0);
  assert.equal(missingFile.stdout, '');
  assert.match(missingFile.stderr, /ANCHOR_PATH_INVALID/);

  const escapingFile = runCli(['anchor', '../outside.txt'], { cwd: localRoot });
  assert.notEqual(escapingFile.status, 0);
  assert.equal(escapingFile.stdout, '');
  assert.match(escapingFile.stderr, /ANCHOR_PATH_INVALID/);

  const badCmd = runCli(['unknown-cmd'], { cwd: localRoot });
  assert.notEqual(badCmd.status, 0);
  assert.match(badCmd.stderr, /anchor <path\.\.\.>/);
});
