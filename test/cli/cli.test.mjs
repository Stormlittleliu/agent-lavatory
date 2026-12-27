import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PACKAGE_NAME, PACKAGE_VERSION } from '../../src/core/version.mjs';
import { ENGINE_VERSION } from '../../src/core/lav-engine.mjs';

const CLI_PATH = path.resolve('src/cli/cli.mjs');
const LAUNCHER_PATH = path.resolve('src/mcp/launcher.mjs');

function makeTempDir(prefix = 'lav-v03-cli-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeChildEnv(overrides = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  delete env.LAVATORY_MODE;
  delete env.LAVATORY_WORKSPACE;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function runCli(args, { cwd, input, env } = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    env: makeChildEnv(env),
  });
}

function runLauncher(args, { cwd, input, env, timeout = 5000 } = {}) {
  return spawnSync(process.execPath, [LAUNCHER_PATH, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    timeout,
    env: makeChildEnv(env),
  });
}

test('cli --version and -v print package name and version', () => {
  const expected = `${PACKAGE_NAME} ${PACKAGE_VERSION}\n`;
  const r1 = runCli(['--version']);
  assert.equal(r1.status, 0);
  assert.equal(r1.stdout, expected);

  const r2 = runCli(['-v']);
  assert.equal(r2.status, 0);
  assert.equal(r2.stdout, expected);
});

test('cli exposes phase-split help (--help vs help write)', () => {
  const readHelp = runCli(['--help']);
  assert.equal(readHelp.status, 0);
  assert.match(readHelp.stdout, /Read Phase/);
  const command = (name) => new RegExp(`\\b(?:lavatory|lav)\\s+${name}\\b`);
  assert.match(readHelp.stdout, command('map'));
  assert.match(readHelp.stdout, command('search'));
  assert.match(readHelp.stdout, command('read'));
  assert.match(readHelp.stdout, command('help\\s+write'));
  assert.doesNotMatch(readHelp.stdout, command('(?:save|promote)'));

  const writeHelp = runCli(['help', 'write']);
  assert.equal(writeHelp.status, 0);
  assert.match(writeHelp.stdout, /Maintain Phase/);
  assert.match(writeHelp.stdout, command('init'));
  assert.match(writeHelp.stdout, command('focus'));
  assert.match(writeHelp.stdout, command('save'));
  assert.match(writeHelp.stdout, command('promote'));
});

test('cli runs init, focus, save, map, read, and promote end-to-end', () => {
  const dir = makeTempDir();
  try {
    const init = runCli(
      ['init', '--workspace', dir, '--project', 'cli-demo', '--summary', 'CLI wrapper test', '--domain', 'core:Core logic', '--json'],
    );
    assert.equal(init.status, 0, init.stderr);
    const initJson = JSON.parse(init.stdout);
    assert.equal(initJson.ok, true);
    assert.equal(initJson.project.project_id, 'cli-demo');

    const focus = runCli(
      ['focus', '--workspace', dir, '--summary', 'Verify thin CLI wrapper', '--next', 'Check promote output', '--json'],
    );
    assert.equal(focus.status, 0, focus.stderr);
    const focusJson = JSON.parse(focus.stdout);
    assert.equal(focusJson.ok, true);
    assert.equal(focusJson.card.key, 'current');

    const save = runCli(
      [
        'save',
        '--workspace', dir,
        '--key', 'thin-cli-arch',
        '--category', 'decision',
        '--domain', 'core',
        '--title', 'Thin CLI Architecture',
        '--summary', 'Delegate directly to lav-engine',
        '--body', 'Keep the global CLI wrapper thin and delegate all storage logic to the single-file engine.',
        '--promotable', 'true',
        '--json',
      ],
    );
    assert.equal(save.status, 0, save.stderr);
    const saveJson = JSON.parse(save.stdout);
    assert.equal(saveJson.ok, true);
    assert.equal(saveJson.card.version, 1);

    const map = runCli(['map', '--workspace', dir, '--domain', 'core', '--json']);
    assert.equal(map.status, 0, map.stderr);
    const mapJson = JSON.parse(map.stdout);
    assert.equal(mapJson.ok, true);
    assert.ok(mapJson.cards.some((c) => c.key === 'thin-cli-arch'));

    const read = runCli(['read', '--workspace', dir, 'thin-cli-arch', '--json']);
    assert.equal(read.status, 0, read.stderr);
    const readJson = JSON.parse(read.stdout);
    assert.equal(readJson.ok, true);
    assert.equal(readJson.cards[0].key, 'thin-cli-arch');
    assert.match(readJson.cards[0].body, /single-file engine/);

    const dry = runCli(['promote', '--workspace', dir, '--dry-run', '--json']);
    assert.equal(dry.status, 0, dry.stderr);
    const dryJson = JSON.parse(dry.stdout);
    assert.equal(dryJson.ok, true);
    assert.equal(dryJson.applied, false);
    assert.equal(dryJson.candidate_count, 1);

    const apply = runCli(['promote', '--workspace', dir, '--apply', '--json']);
    assert.equal(apply.status, 0, apply.stderr);
    const applyJson = JSON.parse(apply.stdout);
    assert.equal(applyJson.ok, true);
    assert.equal(applyJson.applied, true);
    assert.ok(fs.existsSync(path.join(dir, '.restaurant', 'MENU.md')));
    assert.ok(fs.existsSync(path.join(dir, '.restaurant', 'decisions', 'thin-cli-arch.md')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cli init installs thin tools/lav.mjs shim (<= 250 bytes) that delegates to .internal/', () => {
  const dir = makeTempDir();
  try {
    const init = runCli(['init', '--workspace', dir, '--project', 'shim-demo', '--domain', 'core:Core']);
    assert.equal(init.status, 0, init.stderr);

    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const enginePath = path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs');
    assert.ok(fs.existsSync(shimPath));
    assert.ok(fs.existsSync(enginePath));
    assert.ok(fs.statSync(shimPath).size <= 250, `Expected shim <= 250 bytes, got ${fs.statSync(shimPath).size}`);

    const viaShim = spawnSync(process.execPath, [shimPath, 'map'], { encoding: 'utf8' });
    assert.equal(viaShim.status, 0, viaShim.stderr);
    assert.match(viaShim.stdout, /# shim-demo/);

    const shimVersion = spawnSync(process.execPath, [shimPath, '--version'], {
      encoding: 'utf8',
      cwd: dir,
    });
    assert.equal(shimVersion.status, 0, shimVersion.stderr);
    assert.ok(shimVersion.stdout.includes(ENGINE_VERSION), `shim --version missing ${ENGINE_VERSION}: ${shimVersion.stdout}`);
    assert.ok(shimVersion.stdout.includes(PACKAGE_VERSION), `shim --version missing ${PACKAGE_VERSION}: ${shimVersion.stdout}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cli cross-session keeps a meaningful convention readable through the project shim after repeated init', () => {
  const dir = makeTempDir('lav-v03-cli-session-');
  const foreignCwd = makeTempDir('lav-v03-cli-foreign-');
  try {
    const init = runCli([
      'init',
      '--workspace', dir,
      '--project', 'cross-session',
      '--summary', 'Cross-session convention test',
      '--domain', 'core:Core logic',
      '--json',
    ]);
    assert.equal(init.status, 0, init.stderr);
    assert.equal(JSON.parse(init.stdout).ok, true);

    const conventionBody = 'On every handoff, open .lavatory/HANDOFF.md first, then read this convention before editing.';
    const save = runCli([
      'save',
      '--workspace', dir,
      '--key', 'handoff-first',
      '--category', 'concept',
      '--domain', 'core',
      '--title', 'Handoff Convention',
      '--summary', 'Read HANDOFF.md first on handoff',
      '--body', conventionBody,
      '--expected-version', '0',
      '--json',
    ]);
    assert.equal(save.status, 0, save.stderr);
    const saveJson = JSON.parse(save.stdout);
    assert.equal(saveJson.ok, true);
    assert.equal(saveJson.card.version, 1);

    const repeat = runCli(['init', '--workspace', dir, '--json']);
    assert.equal(repeat.status, 0, repeat.stderr);
    const repeatJson = JSON.parse(repeat.stdout);
    assert.equal(repeatJson.ok, true);
    assert.equal(repeatJson.project.project_id, 'cross-session');

    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const read = spawnSync(process.execPath, [shimPath, 'read', 'handoff-first', '--json'], {
      cwd: foreignCwd,
      encoding: 'utf8',
      env: makeChildEnv(),
    });
    assert.equal(read.status, 0, read.stderr);
    const readJson = JSON.parse(read.stdout);
    assert.equal(readJson.ok, true);
    assert.equal(readJson.cards.length, 1);
    assert.equal(readJson.cards[0].key, 'handoff-first');
    assert.equal(readJson.cards[0].title, 'Handoff Convention');
    assert.equal(readJson.cards[0].body, conventionBody);

    const handoff = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.match(handoff, /handoff-first/);
    assert.match(handoff, /On every handoff, open \.lavatory\/HANDOFF\.md first/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(foreignCwd, { recursive: true, force: true });
  }
});

test('cli supports read --all --exclude-domain and atomic apply --stdin', () => {
  const dir = makeTempDir();
  try {
    const init = runCli([
      'init',
      '--workspace', dir,
      '--project', 'batch-demo',
      '--domain', 'core:Core logic',
      '--domain', 'legacy:Old code',
    ]);
    assert.equal(init.status, 0, init.stderr);

    const batchPayload = {
      focus: { summary: 'Test atomic batch apply', next_steps: ['Verify rollback'] },
      cards: [
        {
          key: 'core-keep',
          category: 'decision',
          domain: 'core',
          title: 'Keep Core Card',
          summary: 'Included in layer read',
          body: 'CORE_SENTINEL body text.',
        },
        {
          key: 'legacy-drop',
          category: 'note',
          domain: 'legacy',
          title: 'Legacy Card',
          summary: 'Excluded from layer read',
          body: 'LEGACY_SENTINEL body text.',
        },
        {
          key: 'obsolete-item',
          category: 'note',
          domain: 'core',
          title: 'Obsolete Item',
          summary: 'Created then archived',
          body: 'Temp item.',
        },
      ],
    };
    const apply1 = runCli(['apply', '--workspace', dir, '--stdin', '--json'], {
      input: JSON.stringify(batchPayload),
    });
    assert.equal(apply1.status, 0, apply1.stderr);
    const apply1Json = JSON.parse(apply1.stdout);
    assert.equal(apply1Json.ok, true);
    assert.equal(apply1Json.saved.length, 3);
    assert.equal(apply1Json.focus.version, 1);

    const apply2 = runCli(['apply', '--workspace', dir, '--stdin'], {
      input: JSON.stringify({ archive: [{ key: 'obsolete-item', expectedVersion: 1 }] }),
    });
    assert.equal(apply2.status, 0, apply2.stderr);
    assert.match(apply2.stdout, /Applied batch: saved=0, archived=1/);

    // Layer read excluding legacy domain
    const layer = runCli(['read', '--workspace', dir, '--all', '--exclude-domain', 'legacy']);
    assert.equal(layer.status, 0, layer.stderr);
    assert.match(layer.stdout, /^Layer Read: returned=1\/2 cards \| focus=1 \| excluded=1 \(domains: legacy\) \| deferred=0/);
    assert.match(layer.stdout, /CORE_SENTINEL/);
    assert.doesNotMatch(layer.stdout, /LEGACY_SENTINEL/);

    // Atomicity: stale archive version rolls back the valid new card in the same batch
    const badBatch = runCli(['apply', '--workspace', dir, '--stdin', '--json'], {
      input: JSON.stringify({
        cards: [
          {
            key: 'should-rollback',
            category: 'note',
            domain: 'core',
            title: 'Should Roll Back',
            summary: 'Must not persist',
            body: 'Rollback body.',
          },
        ],
        archive: [{ key: 'core-keep', expectedVersion: 99 }],
      }),
    });
    assert.equal(badBatch.status, 1);
    const badJson = JSON.parse(badBatch.stdout);
    assert.equal(badJson.code, 'VERSION_CONFLICT');

    const checkMap = runCli(['map', '--workspace', dir, '--json']);
    assert.equal(checkMap.status, 0, checkMap.stderr);
    const checkJson = JSON.parse(checkMap.stdout);
    assert.equal(checkJson.cards.some((c) => c.key === 'should-rollback'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('launcher.mjs forwards CLI subcommands instead of hanging on MCP stdio', () => {
  const ver = runLauncher(['--version']);
  assert.equal(ver.status, 0, ver.stderr);
  assert.equal(ver.stdout, `${PACKAGE_NAME} ${PACKAGE_VERSION}\n`);

  const dir = makeTempDir('lav-v03-launcher-cli-');
  try {
    const init = runLauncher(['init', '--workspace', dir, '--project', 'launcher-demo', '--json']);
    assert.equal(init.status, 0, init.stderr);
    assert.equal(JSON.parse(init.stdout).ok, true);
    assert.ok(fs.existsSync(path.join(dir, '.lavatory', 'HANDOFF.md')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('launcher.mjs forwards prep to CLI and exits without creating .lavatory/', () => {
  const dir = makeTempDir('lav-v03-launcher-prep-');
  try {
    const prep = runLauncher(['prep', '--workspace', dir, '--json']);
    assert.equal(prep.error, undefined, 'launcher should exit instead of hanging on MCP stdio');
    assert.equal(prep.status, 0, prep.stderr);
    const prepJson = JSON.parse(prep.stdout);
    assert.equal(prepJson.ok, true);
    assert.equal(path.resolve(prepJson.workspace), path.resolve(dir));
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('launcher.mjs routes unknown positional commands to CLI fast error', () => {
  const dir = makeTempDir('lav-v03-launcher-unknown-');
  try {
    const res = runLauncher(['not-a-real-command', '--workspace', dir, '--json']);
    assert.equal(res.error, undefined, 'launcher should exit instead of hanging on MCP stdio');
    assert.equal(res.status, 1);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, false);
    assert.equal(payload.code, 'UNKNOWN_COMMAND');
    assert.match(payload.message, /Unknown command "not-a-real-command"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
