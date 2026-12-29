import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..', '..');
const CLI_PATH = path.resolve(REPO_ROOT, 'src', 'cli', 'cli.mjs');

const GIT_ENV_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
];

function makeChildEnv(overrides = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  delete env.LAVATORY_MODE;
  delete env.LAVATORY_WORKSPACE;
  for (const key of GIT_ENV_KEYS) delete env[key];
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(key)) delete env[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function runCli(args, { cwd = REPO_ROOT } = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    env: makeChildEnv(),
  });
}

function runJsonOk(args, { cwd } = {}) {
  const res = runCli(args, { cwd });
  assert.equal(res.error, undefined, `spawn failed: ${res.error?.message || ''}`);
  assert.equal(res.status, 0, `${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  return JSON.parse(res.stdout);
}

function createTempFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-obs-'));
  const gitRes = spawnSync('git', ['init', '--quiet'], {
    cwd: dir,
    encoding: 'utf8',
    env: makeChildEnv(),
  });
  assert.equal(gitRes.error, undefined);
  assert.equal(gitRes.status, 0);

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    `${JSON.stringify({ name: 'obs-fixture', version: '0.4.1' }, null, 2)}\n`,
    'utf8',
  );

  const init = runJsonOk([
    'init',
    '--workspace',
    dir,
    '--project',
    'obs-fixture',
    '--summary',
    'Observability feasibility fixture',
    '--domain',
    'core:Core domain',
    '--json',
  ]);
  assert.equal(init.ok, true);

  const focus = runJsonOk([
    'focus',
    '--workspace',
    dir,
    '--summary',
    'Focus on `obs-fixture` v0.4.1',
    '--json',
  ], { cwd: dir });
  assert.equal(focus.ok, true);

  const saved = runJsonOk([
    'save',
    '--workspace',
    dir,
    '--key',
    'obs-card',
    '--category',
    'note',
    '--domain',
    'core',
    '--title',
    'Observability test card',
    '--summary',
    'Card summary for observability check',
    '--body',
    'Card body details',
    '--expected-version',
    '0',
    '--json',
  ], { cwd: dir });
  assert.equal(saved.ok, true);

  return dir;
}

test('show --json stays consistent across direct HANDOFF read, CLI read by key, and repeated show', (t) => {
  const dir = createTempFixture();
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const handoffPath = path.join(dir, '.lavatory', 'HANDOFF.md');
  const handoffBefore = fs.readFileSync(handoffPath, 'utf8');

  const baseline = runJsonOk(['show', '--workspace', dir, '--json'], { cwd: dir });
  assert.equal(baseline.ok, true);
  assert.equal(baseline.counts.active, 2);

  // Path 1: direct filesystem read of HANDOFF.md
  const handoffContent = fs.readFileSync(handoffPath, 'utf8');
  assert.match(handoffContent, /obs-card/);
  const afterHandoffRead = runJsonOk(['show', '--workspace', dir, '--json'], { cwd: dir });
  assert.deepEqual(afterHandoffRead, baseline);

  // Path 2: CLI read by key
  const cliRead = runJsonOk(['read', '--workspace', dir, 'obs-card', '--json'], { cwd: dir });
  assert.equal(cliRead.ok, true);
  const afterCliRead = runJsonOk(['show', '--workspace', dir, '--json'], { cwd: dir });
  assert.deepEqual(afterCliRead, baseline);

  // Repeated show (JSON and default text) does not mutate state or record false usage
  for (let i = 0; i < 3; i += 1) {
    const textShow = runCli(['show', '--workspace', dir], { cwd: dir });
    assert.equal(textShow.status, 0);
    const repeatJson = runJsonOk(['show', '--workspace', dir, '--json'], { cwd: dir });
    assert.deepEqual(repeatJson, baseline);
  }

  assert.equal(fs.readFileSync(handoffPath, 'utf8'), handoffBefore);
});
