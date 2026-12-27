import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_VERSION, initWorkspace, saveCard, readMap } from '../../src/core/lav-engine.mjs';

const CLI_PATH = fileURLToPath(new URL('../../src/cli/cli.mjs', import.meta.url));

function makeSandbox(prefix) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const workspace = path.join(base, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  const gitConfig = path.join(base, 'empty.gitconfig');
  fs.writeFileSync(gitConfig, '', 'utf8');
  return { base, workspace, gitConfig };
}

function cleanup(sandbox) {
  fs.rmSync(sandbox.base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

function childEnv(sandbox, overrides = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  delete env.LAVATORY_MODE;
  delete env.LAVATORY_WORKSPACE;
  delete env.LAVATORY_ROOT;
  if (sandbox) {
    env.GIT_CONFIG_NOSYSTEM = '1';
    env.GIT_CONFIG_GLOBAL = sandbox.gitConfig;
    env.GIT_TERMINAL_PROMPT = '0';
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function runNode(script, args, { sandbox, cwd, env } = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: cwd ?? sandbox?.workspace ?? os.tmpdir(),
    encoding: 'utf8',
    timeout: 15000,
    env: childEnv(sandbox, env),
  });
}

function runGit(sandbox, cwd, args) {
  const res = spawnSync('git', ['-c', 'gc.auto=0', ...args], {
    cwd,
    encoding: 'utf8',
    env: childEnv(sandbox),
  });
  if (res.error) throw new Error(`git failed to start: ${res.error.message}`);
  return res;
}

function initGitRepo(sandbox, cwd = sandbox.workspace) {
  const res = runGit(sandbox, cwd, ['init', '-q']);
  assert.equal(res.status, 0, `git init failed: ${res.stderr}`);
}

function assertIgnored(sandbox, cwd, relPath) {
  const res = runGit(sandbox, cwd, ['check-ignore', '--no-index', '-q', relPath]);
  assert.equal(res.status, 0, `Expected "${relPath}" to be ignored; stderr=${res.stderr}`);
}

function assertNotIgnored(sandbox, cwd, relPath) {
  const res = runGit(sandbox, cwd, ['check-ignore', '--no-index', '-q', relPath]);
  assert.equal(res.status, 1, `Expected "${relPath}" to be NOT ignored; status=${res.status}`);
}

function doctorGitPrivacy(sandbox, workspace = sandbox.workspace) {
  const res = runNode(CLI_PATH, ['doctor', '--workspace', workspace, '--json'], { sandbox, cwd: workspace });
  assert.equal(res.error, undefined, 'doctor should not time out');
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout).git_privacy;
}

function hashFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const stat = fs.lstatSync(filePath);
  if (stat.isDirectory()) return 'dir';
  if (stat.isSymbolicLink()) return `symlink:${fs.readlinkSync(filePath)}`;
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function snapshotTree(root) {
  const out = {};
  const walk = (dir, relBase) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        out[rel] = 'dir';
        walk(full, rel);
      } else if (entry.isSymbolicLink()) {
        out[rel] = `symlink:${fs.readlinkSync(full)}`;
      } else {
        out[rel] = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      }
    }
  };
  if (fs.existsSync(root)) walk(root, '');
  return out;
}

function dbPath(workspace) {
  return path.join(workspace, '.lavatory', '.internal', 'lavatory.sqlite');
}

function setUserVersion(filePath, version) {
  const db = new DatabaseSync(filePath);
  try {
    db.exec(`PRAGMA user_version = ${version};`);
  } finally {
    db.close();
  }
}

function seedWorkspace(sandbox, projectId = 'privacy-old-db') {
  const init = initWorkspace({ workspace: sandbox.workspace, projectId, domains: { core: 'Core' } });
  assert.equal(init.ok, true, init.message);
  const saved = saveCard({
    workspace: sandbox.workspace,
    key: 'seeded-card',
    category: 'concept',
    domain: 'core',
    title: 'Seeded Card',
    summary: 'Seeded summary',
    body: 'Seeded body must survive rejected init.',
    expectedVersion: 0,
  });
  assert.equal(saved.ok, true, saved.message);
}

function assertUnsafeFresh(sandbox, prepare, { hasLavatory = false } = {}) {
  prepare();
  const before = snapshotTree(sandbox.workspace);
  const res = initWorkspace({ workspace: sandbox.workspace, projectId: 'must-not-init' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'GIT_PRIVACY_UNSAFE');
  assert.deepEqual(snapshotTree(sandbox.workspace), before);
  if (!hasLavatory) assert.equal(fs.existsSync(path.join(sandbox.workspace, '.lavatory')), false);
}

function assertUnsafeAgainstExistingDb(sandbox, prepare) {
  seedWorkspace(sandbox);
  prepare();
  const filePath = dbPath(sandbox.workspace);
  const dbHashBefore = hashFile(filePath);
  const before = snapshotTree(sandbox.workspace);
  const res = initWorkspace({ workspace: sandbox.workspace, force: true, projectId: 'should-not-replace' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'GIT_PRIVACY_UNSAFE');
  assert.equal(hashFile(filePath), dbHashBefore);
  assert.deepEqual(snapshotTree(sandbox.workspace), before);
  const map = readMap({ workspace: sandbox.workspace });
  assert.equal(map.project.project_id, 'privacy-old-db');
  assert.ok(map.cards.some((card) => card.key === 'seeded-card'));
}

test('normal Git workspace and pre-existing .gitignore rule both keep private state ignored', () => {
  for (const c of [
    { label: 'normal', existing: null },
    { label: 'existing-rule', existing: '# user rules\nnode_modules/\n.lavatory/\nKEEP_EXISTING_SENTINEL\n' },
  ]) {
    const sandbox = makeSandbox(`lav-rc-${c.label}-`);
    try {
      initGitRepo(sandbox);
      const gitignorePath = path.join(sandbox.workspace, '.gitignore');
      if (c.existing !== null) fs.writeFileSync(gitignorePath, c.existing, 'utf8');

      const init = initWorkspace({ workspace: sandbox.workspace, projectId: `git-${c.label}` });
      assert.equal(init.ok, true, init.message);
      if (c.existing !== null) {
        assert.equal(fs.readFileSync(gitignorePath, 'utf8'), c.existing);
      } else {
        assert.ok(fs.readFileSync(gitignorePath, 'utf8').split(/\r?\n/).includes('.lavatory/'));
      }
      assertIgnored(sandbox, sandbox.workspace, '.lavatory/HANDOFF.md');
      assertIgnored(sandbox, sandbox.workspace, '.lavatory/.internal/lavatory.sqlite');
      const status = runGit(sandbox, sandbox.workspace, ['status', '--porcelain', '--untracked-files=all']);
      assert.equal(status.status, 0, status.stderr);
      assert.equal(status.stdout.split(/\r?\n/).some((line) => line.includes('.lavatory')), false, status.stdout);
      assert.equal(doctorGitPrivacy(sandbox), 'ignored');
    } finally {
      cleanup(sandbox);
    }
  }
});

test('explicit later negation rule makes init fail GIT_PRIVACY_UNSAFE without side effects', () => {
  const fresh = makeSandbox('lav-rc-negation-fresh-');
  try {
    assertUnsafeFresh(fresh, () => {
      initGitRepo(fresh);
      fs.writeFileSync(path.join(fresh.workspace, '.gitignore'), 'node_modules/\n.lavatory/\n!.lavatory/\n', 'utf8');
      assertNotIgnored(fresh, fresh.workspace, '.lavatory/HANDOFF.md');
    });
  } finally {
    cleanup(fresh);
  }

  const seeded = makeSandbox('lav-rc-negation-seeded-');
  try {
    assertUnsafeAgainstExistingDb(seeded, () => {
      initGitRepo(seeded);
      fs.writeFileSync(path.join(seeded.workspace, '.gitignore'), '.lavatory/\n!.lavatory/\n', 'utf8');
      assertNotIgnored(seeded, seeded.workspace, '.lavatory/HANDOFF.md');
    });
    assert.equal(doctorGitPrivacy(seeded), 'not_ignored');
  } finally {
    cleanup(seeded);
  }
});

test('tracked private file makes init fail GIT_PRIVACY_UNSAFE without creating state or modifying old DB', () => {
  const fresh = makeSandbox('lav-rc-tracked-fresh-');
  try {
    assertUnsafeFresh(
      fresh,
      () => {
        initGitRepo(fresh);
        const lavatoryDir = path.join(fresh.workspace, '.lavatory');
        fs.mkdirSync(lavatoryDir, { recursive: true });
        fs.writeFileSync(path.join(lavatoryDir, 'tracked-private.txt'), 'TRACKED_PRIVATE_SENTINEL\n', 'utf8');
        const add = runGit(fresh, fresh.workspace, ['add', '-f', '.lavatory/tracked-private.txt']);
        assert.equal(add.status, 0, add.stderr);
      },
      { hasLavatory: true },
    );
    assert.equal(fs.existsSync(path.join(fresh.workspace, '.lavatory', '.internal')), false);
    assert.equal(fs.existsSync(path.join(fresh.workspace, '.lavatory', 'tools')), false);
  } finally {
    cleanup(fresh);
  }

  const seeded = makeSandbox('lav-rc-tracked-seeded-');
  try {
    assertUnsafeAgainstExistingDb(seeded, () => {
      initGitRepo(seeded);
      const add = runGit(seeded, seeded.workspace, ['add', '-f', '.lavatory/HANDOFF.md']);
      assert.equal(add.status, 0, add.stderr);
    });
    assert.equal(doctorGitPrivacy(seeded), 'tracked');
  } finally {
    cleanup(seeded);
  }
});

test('.gitignore as a directory causes GIT_PRIVACY_UNSAFE cross-platform without side effects', () => {
  const fresh = makeSandbox('lav-rc-gitignore-dir-fresh-');
  try {
    assertUnsafeFresh(fresh, () => {
      initGitRepo(fresh);
      const gitignoreDir = path.join(fresh.workspace, '.gitignore');
      fs.mkdirSync(gitignoreDir);
      fs.writeFileSync(path.join(gitignoreDir, 'blocker.txt'), 'gitignore directory sentinel\n', 'utf8');
    });
  } finally {
    cleanup(fresh);
  }

  const seeded = makeSandbox('lav-rc-gitignore-dir-seeded-');
  try {
    assertUnsafeAgainstExistingDb(seeded, () => {
      fs.rmSync(path.join(seeded.workspace, '.gitignore'));
      const gitignoreDir = path.join(seeded.workspace, '.gitignore');
      fs.mkdirSync(gitignoreDir);
      fs.writeFileSync(path.join(gitignoreDir, 'blocker.txt'), 'gitignore directory sentinel\n', 'utf8');
      initGitRepo(seeded);
    });
  } finally {
    cleanup(seeded);
  }
});

test('nested workspace inside a real Git repo stays ignored', () => {
  const sandbox = makeSandbox('lav-rc-nested-');
  const repoRoot = path.join(sandbox.base, 'repo');
  const nested = path.join(repoRoot, 'packages', 'nested-app');
  try {
    fs.mkdirSync(nested, { recursive: true });
    initGitRepo(sandbox, repoRoot);
    const init = initWorkspace({ workspace: nested, projectId: 'nested-repo-demo' });
    assert.equal(init.ok, true, init.message);
    assertIgnored(sandbox, repoRoot, 'packages/nested-app/.lavatory/HANDOFF.md');
    assertIgnored(sandbox, nested, '.lavatory/HANDOFF.md');
    const status = runGit(sandbox, repoRoot, ['status', '--porcelain', '--untracked-files=all']);
    assert.equal(status.status, 0, status.stderr);
    assert.equal(status.stdout.split(/\r?\n/).some((line) => line.includes('.lavatory')), false, status.stdout);
    assert.equal(doctorGitPrivacy(sandbox, nested), 'ignored');
  } finally {
    cleanup(sandbox);
  }
});

test('non-Git workspace initializes normally and doctor reports not_git', () => {
  const sandbox = makeSandbox('lav-rc-nongit-');
  try {
    const init = initWorkspace({ workspace: sandbox.workspace, projectId: 'non-git-demo' });
    assert.equal(init.ok, true, init.message);
    assert.equal(fs.existsSync(path.join(sandbox.workspace, '.lavatory', 'HANDOFF.md')), true);
    assert.equal(doctorGitPrivacy(sandbox), 'not_git');
  } finally {
    cleanup(sandbox);
  }
});

test('incompatible old schema database is rejected before changing private state in a Git repo', () => {
  for (const c of [
    { label: 'older', version: SCHEMA_VERSION - 1, code: 'SCHEMA_VERSION_UNSUPPORTED' },
    { label: 'newer', version: SCHEMA_VERSION + 1, code: 'SCHEMA_VERSION_TOO_NEW' },
  ]) {
    const sandbox = makeSandbox(`lav-rc-schema-${c.label}-`);
    try {
      initGitRepo(sandbox);
      const init = initWorkspace({ workspace: sandbox.workspace, projectId: `schema-${c.label}` });
      assert.equal(init.ok, true, init.message);
      const filePath = dbPath(sandbox.workspace);
      setUserVersion(filePath, c.version);
      const dbHashBefore = hashFile(filePath);
      const before = snapshotTree(sandbox.workspace);

      const res = initWorkspace({ workspace: sandbox.workspace, force: true, projectId: 'overwrite-attempt' });
      assert.equal(res.ok, false, c.label);
      assert.equal(res.code, c.code, c.label);
      assert.equal(hashFile(filePath), dbHashBefore, c.label);
      assert.deepEqual(snapshotTree(sandbox.workspace), before, c.label);
    } finally {
      cleanup(sandbox);
    }
  }
});

const reviewCases = [
  { label: 'partial-md-mjs', git: true, gitignore: '*.md\n*.mjs\n' },
  { label: 'unignore-dirs-then-lavatory', git: true, gitignore: '!*/\n.lavatory/\n' },
  { label: 'unrelated-elsewhere-negation', git: true, gitignore: '!elsewhere/.lavatory/\n' },
  { label: 'non-git-negation', git: false, gitignore: '!*/\n' },
];
for (const c of reviewCases) {
  test(`gitignore review regression: ${c.label}`, () => {
    const sandbox = makeSandbox(`lav-rc-review-${c.label}-`);
    try {
      if (c.git) initGitRepo(sandbox);
      fs.writeFileSync(path.join(sandbox.workspace, '.gitignore'), c.gitignore, 'utf8');
      const init = initWorkspace({ workspace: sandbox.workspace, projectId: `review-${c.label}` });
      assert.equal(init.ok, true, `${c.label}: ${init.message}`);
      if (c.git) {
        assertIgnored(sandbox, sandbox.workspace, '.lavatory/');
        assertIgnored(sandbox, sandbox.workspace, '.lavatory/other.json');
      } else {
        assert.equal(fs.existsSync(path.join(sandbox.workspace, '.lavatory', 'HANDOFF.md')), true);
      }
    } finally {
      cleanup(sandbox);
    }
  });
}

function symlinkOrSkip(t, target, linkPath, type) {
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch (err) {
    if (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES')) {
      t.skip(`symlink creation unavailable on Windows (${err.code})`);
      return false;
    }
    throw err;
  }
}

test('.gitignore hard link is refused without modifying the linked target', () => {
  const sandbox = makeSandbox('lav-rc-gitignore-hardlink-');
  try {
    const target = path.join(sandbox.base, 'hardlink-target.txt');
    const targetContent = '# existing user rules\nKEEP_HARDLINK_TARGET\n';
    fs.writeFileSync(target, targetContent, 'utf8');
    const gitignorePath = path.join(sandbox.workspace, '.gitignore');
    assertUnsafeFresh(sandbox, () => {
      fs.linkSync(target, gitignorePath);
    });
    assert.equal(fs.readFileSync(target, 'utf8'), targetContent);
    assert.equal(fs.readFileSync(gitignorePath, 'utf8'), targetContent);
  } finally {
    cleanup(sandbox);
  }
});

test('Windows directory junction .gitignore is refused without touching the target directory', (t) => {
  if (process.platform !== 'win32') {
    t.skip('directory junction scenario is Windows-specific');
    return;
  }
  const sandbox = makeSandbox('lav-rc-gitignore-junction-');
  try {
    const targetDir = path.join(sandbox.base, 'junction-target');
    fs.mkdirSync(targetDir);
    const sentinel = path.join(targetDir, 'sentinel.txt');
    fs.writeFileSync(sentinel, 'JUNCTION_TARGET_SENTINEL\n', 'utf8');
    const gitignorePath = path.join(sandbox.workspace, '.gitignore');
    assertUnsafeFresh(sandbox, () => {
      fs.symlinkSync(targetDir, gitignorePath, 'junction');
    });
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'JUNCTION_TARGET_SENTINEL\n');
    assert.deepEqual(fs.readdirSync(targetDir), ['sentinel.txt']);
    assert.equal(fs.lstatSync(gitignorePath).isSymbolicLink(), true);
  } finally {
    cleanup(sandbox);
  }
});

test('.gitignore file symlink is refused without modifying the symlink target', (t) => {
  const sandbox = makeSandbox('lav-rc-gitignore-symlink-');
  try {
    const target = path.join(sandbox.base, 'symlink-target.txt');
    const targetContent = '# symlink target rules\nKEEP_SYMLINK_TARGET\n';
    fs.writeFileSync(target, targetContent, 'utf8');
    const gitignorePath = path.join(sandbox.workspace, '.gitignore');
    if (!symlinkOrSkip(t, target, gitignorePath, 'file')) return;
    assertUnsafeFresh(sandbox, () => {});
    assert.equal(fs.readFileSync(target, 'utf8'), targetContent);
    assert.equal(fs.lstatSync(gitignorePath).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(gitignorePath), target);
  } finally {
    cleanup(sandbox);
  }
});

test('.gitignore dangling symlink is refused and left untouched', (t) => {
  const sandbox = makeSandbox('lav-rc-gitignore-dangling-');
  try {
    const target = path.join(sandbox.base, 'missing-symlink-target.txt');
    const gitignorePath = path.join(sandbox.workspace, '.gitignore');
    if (!symlinkOrSkip(t, target, gitignorePath, 'file')) return;
    assert.equal(fs.existsSync(target), false);
    assertUnsafeFresh(sandbox, () => {});
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.lstatSync(gitignorePath).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(gitignorePath), target);
  } finally {
    cleanup(sandbox);
  }
});

function shortPath83(dir) {
  if (process.platform !== 'win32') return null;
  const res = spawnSync(process.env.ComSpec || 'cmd.exe', [
    '/d', '/s', '/c', `for %I in ("${dir}") do @echo %~sI`,
  ], {
    encoding: 'utf8',
    windowsVerbatimArguments: true,
    timeout: 5000,
    env: childEnv(null),
  });
  if (res.error || res.status !== 0) return null;
  const short = String(res.stdout || '').trim().split(/\r?\n/)[0];
  if (!short || !fs.existsSync(short)) return null;
  try {
    const real = (p) => (typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(p) : fs.realpathSync(p));
    if (path.resolve(short).toLowerCase() === path.resolve(dir).toLowerCase()) return null;
    if (real(short).toLowerCase() !== real(dir).toLowerCase()) return null;
  } catch {
    return null;
  }
  return short;
}

function assertNestedAliasForceReject(sandbox, nested, access, projectId) {
  const filePath = dbPath(nested);
  const handoffPath = path.join(nested, '.lavatory', 'HANDOFF.md');
  const dbHashBefore = hashFile(filePath);
  const handoffHashBefore = hashFile(handoffPath);
  const before = snapshotTree(nested);
  const res = initWorkspace({ workspace: access, force: true, projectId: 'must-not-replace' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'GIT_PRIVACY_UNSAFE');
  assert.equal(hashFile(filePath), dbHashBefore);
  assert.equal(hashFile(handoffPath), handoffHashBefore);
  assert.deepEqual(snapshotTree(nested), before);
  const map = readMap({ workspace: nested });
  assert.equal(map.project.project_id, projectId);
}

function assertNestedAliasPrivacy(sandbox, repo, nested, access, projectId) {
  const init = initWorkspace({ workspace: access, projectId });
  assert.equal(init.ok, true, init.message);
  assert.equal(doctorGitPrivacy(sandbox, access), 'ignored');
  assertIgnored(sandbox, repo, 'packages/nested-app/.lavatory/HANDOFF.md');
  assertIgnored(sandbox, access, '.lavatory/HANDOFF.md');
  const status = runGit(sandbox, repo, ['status', '--porcelain', '--untracked-files=all']);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.stdout.split(/\r?\n/).some((line) => line.includes('.lavatory')), false, status.stdout);

  const nestedGitignore = path.join(nested, '.gitignore');
  const originalGitignore = fs.readFileSync(nestedGitignore, 'utf8');

  fs.writeFileSync(nestedGitignore, `${originalGitignore.trimEnd()}\n!.lavatory/\n`, 'utf8');
  assertNotIgnored(sandbox, repo, 'packages/nested-app/.lavatory/HANDOFF.md');
  assert.equal(doctorGitPrivacy(sandbox, access), 'not_ignored');
  assertNestedAliasForceReject(sandbox, nested, access, projectId);
  fs.writeFileSync(nestedGitignore, originalGitignore, 'utf8');

  fs.rmSync(nestedGitignore);
  const rootGitignore = path.join(repo, '.gitignore');
  fs.writeFileSync(rootGitignore, '.lavatory/\n!packages/nested-app/.lavatory/\n', 'utf8');
  assertNotIgnored(sandbox, repo, 'packages/nested-app/.lavatory/HANDOFF.md');
  assert.equal(doctorGitPrivacy(sandbox, access), 'not_ignored');
  assertNestedAliasForceReject(sandbox, nested, access, projectId);
  fs.rmSync(rootGitignore);
  fs.writeFileSync(nestedGitignore, originalGitignore, 'utf8');
  assert.equal(doctorGitPrivacy(sandbox, access), 'ignored');

  const handoffPath = path.join(nested, '.lavatory', 'HANDOFF.md');
  const sentinel = 'TRACKED_NESTED_HANDOFF_SENTINEL\n';
  fs.writeFileSync(handoffPath, sentinel, 'utf8');
  const add = runGit(sandbox, repo, ['add', '-f', 'packages/nested-app/.lavatory/HANDOFF.md']);
  assert.equal(add.status, 0, add.stderr);
  assert.equal(doctorGitPrivacy(sandbox, access), 'tracked');
  assertNestedAliasForceReject(sandbox, nested, access, projectId);
  assert.equal(fs.readFileSync(handoffPath, 'utf8'), sentinel);
}

test('nested Git workspace through directory alias stays ignored and refuses negation and tracked HANDOFF', (t) => {
  const sandbox = makeSandbox('lav-rc-alias-dirlink-');
  const repo = path.join(sandbox.base, 'repo');
  const nested = path.join(repo, 'packages', 'nested-app');
  try {
    fs.mkdirSync(nested, { recursive: true });
    initGitRepo(sandbox, repo);
    const access = path.join(sandbox.base, 'nested-alias');
    if (!symlinkOrSkip(t, nested, access, process.platform === 'win32' ? 'junction' : 'dir')) return;
    assertNestedAliasPrivacy(sandbox, repo, nested, access, 'alias-nested-demo');
  } finally {
    cleanup(sandbox);
  }
});

test('nested Git workspace through Windows 8.3 path stays ignored and refuses negation and tracked HANDOFF', (t) => {
  if (process.platform !== 'win32') {
    t.skip('8.3 short-path alias is Windows-specific');
    return;
  }
  const sandbox = makeSandbox('lav-rc-alias-short83-');
  const repo = path.join(sandbox.base, 'repo');
  const nested = path.join(repo, 'packages', 'nested-app');
  try {
    fs.mkdirSync(nested, { recursive: true });
    initGitRepo(sandbox, repo);
    const access = shortPath83(nested);
    if (!access) {
      t.skip('8.3 short path unavailable for temporary fixture directory');
      return;
    }
    assertNestedAliasPrivacy(sandbox, repo, nested, access, 'short83-nested-demo');
  } finally {
    cleanup(sandbox);
  }
});
