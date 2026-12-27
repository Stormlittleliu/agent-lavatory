import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI_PATH = fileURLToPath(new URL('../../src/cli/cli.mjs', import.meta.url));

function makeSandbox(prefix) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const gitConfig = path.join(base, 'empty.gitconfig');
  fs.writeFileSync(gitConfig, '', 'utf8');
  return { base, gitConfig };
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    // Best-effort cleanup of temporary test directories only.
  }
}

function childEnv(sandbox, overrides = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  for (const key of [
    'LAVATORY_MODE',
    'LAVATORY_WORKSPACE',
    'LAVATORY_ROOT',
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
  ]) {
    delete env[key];
  }
  env.GIT_TERMINAL_PROMPT = '0';
  if (sandbox?.gitConfig) {
    env.GIT_CONFIG_NOSYSTEM = '1';
    env.GIT_CONFIG_GLOBAL = sandbox.gitConfig;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function runCli(sandbox, args, { cwd, env, input } = {}) {
  const proc = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: cwd ?? sandbox?.base ?? os.tmpdir(),
    input,
    encoding: 'utf8',
    timeout: 20000,
    env: childEnv(sandbox, env),
  });
  let json = null;
  try {
    json = JSON.parse(proc.stdout);
  } catch {
    json = null;
  }
  return {
    status: proc.status,
    stdout: proc.stdout || '',
    stderr: proc.stderr || '',
    error: proc.error,
    json,
  };
}

function runGit(sandbox, cwd, args, env) {
  const proc = spawnSync('git', ['-c', 'gc.auto=0', ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    env: childEnv(sandbox, env),
  });
  if (proc.error) throw new Error(`git failed to start: ${proc.error.message}`);
  return proc;
}

function initWorkspaceCli(sandbox, workspace, project) {
  const res = runCli(
    sandbox,
    ['init', '--workspace', workspace, '--project', project, '--domain', 'core:Core boundary', '--json'],
    { cwd: workspace },
  );
  assert.equal(res.error, undefined, 'init must not time out');
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json?.ok, true);
  return res.json;
}

function linkDir(target, linkPath) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(path.resolve(target), linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

test('.lavatory directory link cannot write database or HANDOFF outside workspace', () => {
  const sandbox = makeSandbox('lav-rc-boundary-lavatory-');
  const workspace = path.join(sandbox.base, 'workspace');
  const external = path.join(sandbox.base, 'external');
  try {
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(external, { recursive: true });
    fs.writeFileSync(path.join(external, 'keep.txt'), 'KEEP_EXTERNAL\n', 'utf8');
    linkDir(external, path.join(workspace, '.lavatory'));

    const before = fs.readdirSync(external).sort();
    const res = runCli(
      sandbox,
      ['init', '--workspace', workspace, '--project', 'linked-lavatory', '--json'],
      { cwd: workspace },
    );
    assert.deepEqual(
      fs.readdirSync(external).sort(),
      before,
      'init must not create database or HANDOFF inside the external link target',
    );
    assert.equal(fs.existsSync(path.join(external, 'HANDOFF.md')), false);
    assert.equal(res.status, 1, res.stdout || res.stderr);
    assert.equal(res.json?.ok, false);
  } finally {
    cleanup(sandbox.base);
  }
});

test('views directory link cannot delete external same-named generated view markdown', () => {
  const sandbox = makeSandbox('lav-rc-boundary-views-');
  const workspace = path.join(sandbox.base, 'workspace');
  const external = path.join(sandbox.base, 'external-views');
  try {
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(external, { recursive: true });
    initWorkspaceCli(sandbox, workspace, 'views-boundary');
    const saved = runCli(
      sandbox,
      [
        'save',
        '--workspace', workspace,
        '--key', 'seed-card',
        '--category', 'concept',
        '--domain', 'core',
        '--title', 'Seed Card',
        '--summary', 'Seed summary',
        '--body', 'A'.repeat(5000),
        '--expected-version', '0',
        '--json',
      ],
      { cwd: workspace },
    );
    assert.equal(saved.status, 0, saved.stderr || saved.stdout);

    const generatedView = path.join(workspace, '.lavatory', 'views', 'core.md');
    assert.equal(fs.existsSync(generatedView), true, 'seed card should generate a domain view');
    const externalContent = `${fs.readFileSync(generatedView, 'utf8')}\nEXTERNAL_VIEW_SENTINEL\n`;
    const externalView = path.join(external, 'core.md');
    fs.writeFileSync(externalView, externalContent, 'utf8');
    fs.rmSync(path.join(workspace, '.lavatory', 'views'), { recursive: true, force: true });
    linkDir(external, path.join(workspace, '.lavatory', 'views'));

    const res = runCli(
      sandbox,
      ['archive', '--workspace', workspace, '--key', 'seed-card', '--expected-version', '1', '--json'],
      { cwd: workspace },
    );
    assert.equal(res.error, undefined, 'archive must not time out');
    assert.equal(fs.existsSync(externalView), true, 'external same-named view markdown must not be deleted');
    assert.equal(fs.readFileSync(externalView, 'utf8'), externalContent);
  } finally {
    cleanup(sandbox.base);
  }
});

test('git subdirectory ..demo with only root /.lavatory/ ignore still protects private files', () => {
  const sandbox = makeSandbox('lav-rc-boundary-dotdemo-');
  const repo = path.join(sandbox.base, 'repo');
  const workspace = path.join(repo, '..demo');
  try {
    fs.mkdirSync(workspace, { recursive: true });
    const gitInit = runGit(sandbox, repo, ['init', '-q']);
    assert.equal(gitInit.status, 0, gitInit.stderr);
    fs.writeFileSync(path.join(repo, '.gitignore'), '/.lavatory/\n', 'utf8');

    const res = runCli(
      sandbox,
      ['init', '--workspace', workspace, '--project', 'dotdot-demo', '--json'],
      { cwd: workspace },
    );
    assert.equal(res.error, undefined, 'init must not time out');
    if (res.status === 0) {
      assert.equal(res.json?.ok, true);
      const ignored = runGit(sandbox, repo, [
        'check-ignore',
        '--no-index',
        '-q',
        '--',
        '..demo/.lavatory/HANDOFF.md',
      ]);
      assert.equal(
        ignored.status,
        0,
        `private files under ..demo must remain ignored; init=${res.stdout}`,
      );
      const status = runGit(sandbox, repo, ['status', '--porcelain', '--untracked-files=all']);
      assert.equal(status.status, 0, status.stderr);
      assert.equal(
        status.stdout.split(/\r?\n/).some((line) => line.includes('.lavatory')),
        false,
        status.stdout,
      );
    } else {
      assert.equal(res.json?.ok, false);
      const doctor = runCli(sandbox, ['doctor', '--workspace', workspace, '--json'], { cwd: workspace });
      assert.equal(doctor.status, 0, doctor.stderr);
      assert.equal(doctor.json?.initialized, false, 'rejected init must not create private state');
    }
  } finally {
    cleanup(sandbox.base);
  }
});

test('GIT_DIR and GIT_WORK_TREE redirected to another repo cannot overwrite tracked HANDOFF', () => {
  const sandbox = makeSandbox('lav-rc-boundary-gitenv-');
  const victim = path.join(sandbox.base, 'victim');
  const other = path.join(sandbox.base, 'other-repo');
  try {
    fs.mkdirSync(victim, { recursive: true });
    fs.mkdirSync(other, { recursive: true });
    assert.equal(runGit(sandbox, victim, ['init', '-q']).status, 0);
    assert.equal(runGit(sandbox, other, ['init', '-q']).status, 0);
    initWorkspaceCli(sandbox, victim, 'victim-project');

    const handoffPath = path.join(victim, '.lavatory', 'HANDOFF.md');
    const sentinel = 'TRACKED_HANDOFF_SENTINEL_DO_NOT_OVERWRITE\n';
    fs.writeFileSync(handoffPath, sentinel, 'utf8');
    const add = runGit(sandbox, victim, ['add', '-f', '.lavatory/HANDOFF.md']);
    assert.equal(add.status, 0, add.stderr);

    const res = runCli(
      sandbox,
      ['init', '--workspace', victim, '--project', 'overwrite-attempt', '--force', '--json'],
      {
        cwd: victim,
        env: { GIT_DIR: path.join(other, '.git'), GIT_WORK_TREE: other },
      },
    );
    assert.equal(fs.readFileSync(handoffPath, 'utf8'), sentinel, 'tracked HANDOFF must not be overwritten');
    assert.equal(res.status, 1, res.stdout || res.stderr);
    assert.equal(res.json?.ok, false);
  } finally {
    cleanup(sandbox.base);
  }
});

test('ordinary card supersedes current and same-batch focus expectedVersion 2 are rejected, focus stays v1', () => {
  const cases = [
    {
      label: 'supersede',
      key: 'rogue-supersede',
      payload: {
        cards: [
          {
            key: 'rogue-supersede',
            category: 'concept',
            domain: 'core',
            title: 'Rogue Supersede',
            summary: 'Rogue summary',
            body: 'Rogue body',
            expectedVersion: 0,
            supersedes: ['current'],
          },
        ],
      },
    },
    {
      label: 'batch-focus-v2',
      key: 'rogue-batch',
      payload: {
        focus: { summary: 'batch focus v2 attempt', expectedVersion: 2 },
        cards: [
          {
            key: 'rogue-batch',
            category: 'concept',
            domain: 'core',
            title: 'Rogue Batch',
            summary: 'Rogue batch summary',
            body: 'Rogue batch body',
            expectedVersion: 0,
            supersedes: ['current'],
          },
        ],
      },
    },
  ];

  for (const c of cases) {
    const sandbox = makeSandbox(`lav-rc-boundary-focus-${c.label}-`);
    const workspace = path.join(sandbox.base, 'workspace');
    try {
      fs.mkdirSync(workspace, { recursive: true });
      initWorkspaceCli(sandbox, workspace, 'focus-boundary');
      const baseFocus = runCli(
        sandbox,
        ['focus', '--workspace', workspace, '--summary', 'focus v1 baseline', '--json'],
        { cwd: workspace },
      );
      assert.equal(baseFocus.status, 0, baseFocus.stderr || baseFocus.stdout);
      assert.equal(baseFocus.json?.card?.version, 1);

      const res = runCli(
        sandbox,
        ['apply', '--workspace', workspace, '--stdin', '--json'],
        { cwd: workspace, input: JSON.stringify(c.payload) },
      );
      assert.equal(res.error, undefined, `${c.label}: apply must not time out`);
      assert.notEqual(res.status, 0, `${c.label}: mutation must be rejected: ${res.stdout}`);
      assert.equal(res.json?.ok, false, `${c.label}: ok must be false`);

      const map = runCli(sandbox, ['map', '--workspace', workspace, '--json'], { cwd: workspace });
      assert.equal(map.status, 0, map.stderr || map.stdout);
      assert.equal(map.json?.focus?.version, 1, `${c.label}: focus version must remain 1`);
      assert.equal(map.json?.focus?.summary, 'focus v1 baseline', `${c.label}: focus summary must not change`);
      assert.equal(
        map.json?.cards?.some((card) => card.key === c.key),
        false,
        `${c.label}: rejected batch card must not persist`,
      );
    } finally {
      cleanup(sandbox.base);
    }
  }
});

test('focus --expected-version without a value is rejected without overwriting focus', () => {
  const variants = [
    {
      label: 'before-flag',
      args: (workspace) => [
        'focus',
        '--workspace', workspace,
        '--summary', 'missing value before flag',
        '--expected-version',
        '--json',
      ],
    },
    {
      label: 'at-end',
      args: (workspace) => [
        'focus',
        '--workspace', workspace,
        '--summary', 'missing value at end',
        '--json',
        '--expected-version',
      ],
    },
  ];

  for (const v of variants) {
    const sandbox = makeSandbox(`lav-rc-boundary-focus-ev-${v.label}-`);
    const workspace = path.join(sandbox.base, 'workspace');
    try {
      fs.mkdirSync(workspace, { recursive: true });
      initWorkspaceCli(sandbox, workspace, 'focus-ev-boundary');
      const baseFocus = runCli(
        sandbox,
        ['focus', '--workspace', workspace, '--summary', 'focus v1 baseline', '--json'],
        { cwd: workspace },
      );
      assert.equal(baseFocus.status, 0, baseFocus.stderr || baseFocus.stdout);
      assert.equal(baseFocus.json?.card?.version, 1);

      const res = runCli(sandbox, v.args(workspace), { cwd: workspace });
      assert.equal(res.error, undefined, `${v.label}: focus must not time out`);
      assert.notEqual(res.status, 0, `${v.label}: missing expected-version value must be rejected`);
      assert.equal(res.json?.ok, false, `${v.label}: ok must be false`);

      const map = runCli(sandbox, ['map', '--workspace', workspace, '--json'], { cwd: workspace });
      assert.equal(map.status, 0, map.stderr || map.stdout);
      assert.equal(map.json?.focus?.version, 1, `${v.label}: focus version must remain 1`);
      assert.equal(map.json?.focus?.summary, 'focus v1 baseline', `${v.label}: focus summary must not change`);
    } finally {
      cleanup(sandbox.base);
    }
  }
});
