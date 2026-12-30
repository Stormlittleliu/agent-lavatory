import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PACKAGE_NAME, PACKAGE_VERSION } from '../../src/core/version.mjs';
import { ENGINE_VERSION } from '../../src/core/lav-engine.mjs';
import { findShowCommandIndex, shouldRouteToCli } from '../../src/cli/command-routing.mjs';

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

test('command-routing handles show, jot, mode, option values, and MCP fail-fast cases', () => {
  const dir = '/tmp/lav-routing-demo';

  // Bare / pure --workspace stay on MCP
  assert.equal(shouldRouteToCli([]), false);
  assert.equal(shouldRouteToCli(['--workspace', dir]), false);
  assert.equal(shouldRouteToCli([`--workspace=${dir}`]), false);

  // Leading --workspace with show / jot route to CLI
  assert.equal(shouldRouteToCli(['--workspace', dir, 'show', '--json']), true);
  assert.equal(shouldRouteToCli([`--workspace=${dir}`, 'show', '--json']), true);
  assert.equal(shouldRouteToCli(['--workspace', dir, 'jot', 'note']), true);
  assert.equal(shouldRouteToCli([`--workspace=${dir}`, 'jot', 'note']), true);

  // Unknown positional first arg stays on CLI fast error
  assert.equal(shouldRouteToCli(['not-a-real-command', '--workspace', dir]), true);

  // CLI flags
  assert.equal(shouldRouteToCli(['--version']), true);
  assert.equal(shouldRouteToCli(['-v']), true);
  assert.equal(shouldRouteToCli(['--help']), true);
  assert.equal(shouldRouteToCli(['-h']), true);

  // Leading --json / --json=true / --json=false before CLI commands
  assert.equal(shouldRouteToCli(['--json', 'map']), true);
  assert.equal(shouldRouteToCli(['--json', '--workspace', dir, 'map']), true);
  assert.equal(shouldRouteToCli(['--json=true', 'map']), true);
  assert.equal(shouldRouteToCli(['--json=false', 'map']), true);
  assert.equal(shouldRouteToCli(['--workspace', dir, '--json', 'map']), true);
  assert.equal(shouldRouteToCli(['--json']), false);
  assert.equal(shouldRouteToCli(['--json=invalid', 'map']), false);
  assert.equal(shouldRouteToCli(['--json', '--mode', 'readonly', 'save']), false);
  assert.equal(shouldRouteToCli(['--json', '--unknown', 'map']), false);

  // Extra positional / unknown flags / -- separator after --workspace stay on MCP
  assert.equal(shouldRouteToCli(['--workspace', dir, 'extra']), false);
  assert.equal(shouldRouteToCli([`--workspace=${dir}`, 'extra']), false);
  assert.equal(shouldRouteToCli(['--bogus']), false);
  assert.equal(shouldRouteToCli(['--workspace', dir, '--bogus']), false);
  assert.equal(shouldRouteToCli(['--workspace', dir, '--unknown', 'save']), false);
  assert.equal(shouldRouteToCli(['--workspace', dir, '--', 'save']), false);

  // Explicit --mode (valid or invalid) always stays on MCP even when write commands follow
  assert.equal(shouldRouteToCli(['--mode', 'readonly', 'save', '--workspace', dir]), false);
  assert.equal(shouldRouteToCli(['--mode', 'full', 'jot', 'hello']), false);
  assert.equal(shouldRouteToCli(['--mode', 'bogus', 'save', '--workspace', dir]), false);
  assert.equal(shouldRouteToCli(['--mode=readonly', 'save', '--workspace', dir]), false);
  assert.equal(shouldRouteToCli(['--mode=full', 'jot', 'hello']), false);
  assert.equal(shouldRouteToCli(['--mode=bogus', 'show']), false);
  assert.equal(shouldRouteToCli(['--workspace', dir, '--mode', 'readonly', 'save']), false);
  assert.equal(shouldRouteToCli(['--workspace', dir, '--mode=full', 'jot', 'hello']), false);
  assert.equal(shouldRouteToCli(['--mode']), false);

  // Option values matching CLI command names must never be scanned as commands
  assert.equal(shouldRouteToCli(['--workspace', 'save']), false);
  assert.equal(shouldRouteToCli(['--workspace', 'jot']), false);
  assert.equal(shouldRouteToCli(['--workspace', 'show']), false);
  assert.equal(shouldRouteToCli(['--workspace', '--help']), false);
  assert.equal(shouldRouteToCli(['--workspace=']), false);
  assert.equal(shouldRouteToCli(['--workspace']), false);

  // Shared findShowCommandIndex
  assert.equal(findShowCommandIndex(['show']), 0);
  assert.equal(findShowCommandIndex(['--workspace', dir, 'show', '--json']), 2);
  assert.equal(findShowCommandIndex([`--workspace=${dir}`, 'show', '--json']), 1);
  assert.equal(findShowCommandIndex(['--json', 'show']), 1);
  assert.equal(findShowCommandIndex(['--workspace', dir, '--json', 'show']), 3);
  assert.equal(findShowCommandIndex(['--json=true', 'show']), 1);
  assert.equal(findShowCommandIndex(['--json=false', 'show']), 1);
  assert.equal(findShowCommandIndex(['--workspace=', 'show']), 1);
  assert.equal(shouldRouteToCli(['--workspace=', 'show']), false);
  assert.equal(findShowCommandIndex(['--workspace', '--json', 'show']), -1);
  assert.equal(findShowCommandIndex(['--mode', 'readonly', 'show']), -1);
  assert.equal(findShowCommandIndex(['--workspace', 'show']), -1);
});

test('launcher.mjs routes --workspace and --workspace= prefixed show/jot to CLI without hanging', () => {
  const showDir = makeTempDir('lav-v03-launcher-show-');
  const jotDir = makeTempDir('lav-v03-launcher-jot-');
  const jotEqDir = makeTempDir('lav-v03-launcher-jot-eq-');
  try {
    // Uninitialized show: routed to CLI, returns structured JSON failure, never writes .lavatory/
    const showUninitialized = runLauncher(['--workspace', showDir, 'show', '--json']);
    assert.equal(showUninitialized.error, undefined, 'launcher show should exit without timeout');
    assert.equal(showUninitialized.status, 1);
    assert.equal(JSON.parse(showUninitialized.stdout).ok, false);
    assert.equal(fs.existsSync(path.join(showDir, '.lavatory')), false);

    const showEqUninitialized = runLauncher([`--workspace=${showDir}`, 'show', '--json']);
    assert.equal(showEqUninitialized.error, undefined, 'launcher --workspace= show should exit without timeout');
    assert.equal(showEqUninitialized.status, 1);
    assert.equal(JSON.parse(showEqUninitialized.stdout).ok, false);
    assert.equal(fs.existsSync(path.join(showDir, '.lavatory')), false);

    // Initialize jot workspaces before testing launcher --workspace / --workspace= jot and show
    assert.equal(runCli(['init', '--workspace', jotDir, '--project', 'launcher-jot']).status, 0);
    assert.equal(runCli(['init', '--workspace', jotEqDir, '--project', 'launcher-jot-eq']).status, 0);

    // jot with --workspace and --workspace=
    const jotRes = runLauncher(['--workspace', jotDir, 'jot', 'space workspace note', '--json']);
    assert.equal(jotRes.error, undefined, 'launcher jot should exit without timeout');
    assert.equal(jotRes.status, 0, jotRes.stdout + jotRes.stderr);
    assert.equal(JSON.parse(jotRes.stdout).ok, true);

    const jotEqRes = runLauncher([`--workspace=${jotEqDir}`, 'jot', 'eq workspace note', '--json']);
    assert.equal(jotEqRes.error, undefined, 'launcher --workspace= jot should exit without timeout');
    assert.equal(jotEqRes.status, 0, jotEqRes.stdout + jotEqRes.stderr);
    assert.equal(JSON.parse(jotEqRes.stdout).ok, true);

    // Initialized show with --workspace and --workspace=
    const showRes = runLauncher(['--workspace', jotDir, 'show', '--json']);
    assert.equal(showRes.error, undefined, 'launcher show on initialized dir should exit without timeout');
    assert.equal(showRes.status, 0, showRes.stdout + showRes.stderr);
    assert.equal(JSON.parse(showRes.stdout).ok, true);

    const showEqRes = runLauncher([`--workspace=${jotEqDir}`, 'show', '--json']);
    assert.equal(showEqRes.error, undefined, 'launcher --workspace= show on initialized dir should exit without timeout');
    assert.equal(showEqRes.status, 0, showEqRes.stdout + showEqRes.stderr);
    assert.equal(JSON.parse(showEqRes.stdout).ok, true);

    // Leading --json / --json=true / --json=false before map
    const jsonMap = runLauncher(['--json', 'map'], { cwd: jotDir });
    assert.equal(jsonMap.error, undefined, 'launcher --json map should exit without timeout');
    assert.equal(jsonMap.status, 0, jsonMap.stdout + jsonMap.stderr);
    assert.equal(JSON.parse(jsonMap.stdout).ok, true);

    const jsonWsMap = runLauncher(['--json', '--workspace', jotDir, 'map']);
    assert.equal(jsonWsMap.error, undefined, 'launcher --json --workspace map should exit without timeout');
    assert.equal(jsonWsMap.status, 0, jsonWsMap.stdout + jsonWsMap.stderr);
    assert.equal(JSON.parse(jsonWsMap.stdout).ok, true);

    const jsonTrueMap = runLauncher(['--json=true', '--workspace', jotDir, 'map']);
    assert.equal(jsonTrueMap.error, undefined, 'launcher --json=true map should exit without timeout');
    assert.equal(jsonTrueMap.status, 0, jsonTrueMap.stdout + jsonTrueMap.stderr);
    assert.equal(JSON.parse(jsonTrueMap.stdout).ok, true);

    const jsonFalseMap = runLauncher(['--json=false', '--workspace', jotDir, 'map']);
    assert.equal(jsonFalseMap.error, undefined, 'launcher --json=false map should exit without timeout');
    assert.equal(jsonFalseMap.status, 0, jsonFalseMap.stdout + jsonFalseMap.stderr);
    assert.match(jsonFalseMap.stdout, /^# launcher-jot/);

    // Leading --json / --workspace --json / --json=false before show
    const jsonShow = runLauncher(['--json', 'show'], { cwd: jotDir });
    assert.equal(jsonShow.error, undefined, 'launcher --json show should exit without timeout');
    assert.equal(jsonShow.status, 0, jsonShow.stdout + jsonShow.stderr);
    assert.equal(JSON.parse(jsonShow.stdout).ok, true);

    const wsJsonShow = runLauncher(['--workspace', jotDir, '--json', 'show']);
    assert.equal(wsJsonShow.error, undefined, 'launcher --workspace --json show should exit without timeout');
    assert.equal(wsJsonShow.status, 0, wsJsonShow.stdout + wsJsonShow.stderr);
    assert.equal(JSON.parse(wsJsonShow.stdout).ok, true);

    const jsonFalseShow = runLauncher(['--json=false', 'show'], { cwd: jotDir });
    assert.equal(jsonFalseShow.error, undefined, 'launcher --json=false show should exit without timeout');
    assert.equal(jsonFalseShow.status, 1, jsonFalseShow.stdout + jsonFalseShow.stderr);
    const jsonFalseShowPayload = JSON.parse(jsonFalseShow.stdout);
    assert.equal(jsonFalseShowPayload.ok, false);
    assert.equal(jsonFalseShowPayload.code, 'INVALID_INPUT');
    assert.match(jsonFalseShowPayload.error, /不接受值/);
    assert.doesNotMatch(jsonFalseShow.stdout + jsonFalseShow.stderr, /Unknown command/);
  } finally {
    fs.rmSync(showDir, { recursive: true, force: true });
    fs.rmSync(jotDir, { recursive: true, force: true });
    fs.rmSync(jotEqDir, { recursive: true, force: true });
  }
});

test('launcher.mjs keeps explicit --mode, extra args, unknown flags, and command-like values on MCP with no CLI writes or timeouts', () => {
  const dir = makeTempDir('lav-v03-launcher-mcp-guard-');
  try {
    const cases = [
      ['--mode', 'readonly', 'jot', 'must-not-write', '--workspace', dir],
      ['--mode', 'full', 'save', '--workspace', dir, '--key', 'must-not-write'],
      ['--mode', 'invalid', 'jot', 'must-not-write', '--workspace', dir],
      ['--mode=readonly', 'jot', 'must-not-write', '--workspace', dir],
      ['--mode=full', 'save', '--workspace', dir, '--key', 'must-not-write'],
      ['--mode=invalid', 'show', '--workspace', dir],
      ['--workspace', dir, '--mode', 'readonly', 'jot', 'must-not-write'],
      ['--workspace', dir, '--mode=full', 'save'],
      ['--workspace', dir, 'extra'],
      ['--workspace', dir, '--unknown-option'],
      ['--workspace', dir, '--unknown-option', 'jot', 'must-not-write'],
      ['--workspace', 'jot'],
      ['--workspace', 'save'],
    ];

    for (const args of cases) {
      const res = runLauncher(args, { cwd: dir, timeout: 5000 });
      assert.equal(res.error, undefined, `Expected no timeout for args=${JSON.stringify(args)}`);
      assert.notEqual(res.status, 0, `Expected non-zero exit for args=${JSON.stringify(args)}`);
      assert.doesNotMatch(
        res.stderr,
        /ERR_MODULE_NOT_FOUND/,
        `Unexpected ERR_MODULE_NOT_FOUND for args=${JSON.stringify(args)}: ${res.stderr}`,
      );
      assert.equal(
        fs.existsSync(path.join(dir, '.lavatory')),
        false,
        `Must not create .lavatory/ for args=${JSON.stringify(args)}`,
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cli patch F02 supports summary-only updates, explicit delete, rejection guards, and legacy implicit delete', () => {
  const dir = makeTempDir('lav-v03-cli-f02-');
  const initialBody = 'Keep [REMOVE_ME] and [LEGACY_DROP] intact.';
  const runJson = (args) => {
    const res = runCli([...args, '--json']);
    return { status: res.status, body: JSON.parse(res.stdout), stderr: res.stderr };
  };
  const patch = (args) => runJson(['patch', '--workspace', dir, '--key', 'f02-card', ...args]);
  const assertCard = (version, summary, body) => {
    const read = runJson(['read', '--workspace', dir, 'f02-card']);
    assert.equal(read.status, 0, read.stderr);
    const c = read.body.cards[0];
    assert.deepEqual([c.version, c.summary, c.body], [version, summary, body]);
  };
  const assertPatchOk = (args, version, summary, body) => {
    const res = patch(args);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.body.ok, true);
    assert.deepEqual([res.body.card.version, res.body.card.summary, res.body.card.body], [version, summary, body]);
    assertCard(version, summary, body);
  };
  try {
    assert.equal(runJson(['init', '--workspace', dir, '--project', 'f02-patch', '--domain', 'core:Core logic']).status, 0);
    assert.equal(runJson(['save', '--workspace', dir, '--key', 'f02-card', '--category', 'note', '--domain', 'core', '--title', 'F02 Patch Card', '--summary', 'Initial summary', '--body', initialBody]).status, 0);

    assertPatchOk(['--expected-version', '1', '--summary', 'Updated summary only'], 2, 'Updated summary only', initialBody);

    const rejected = [
      ['--expected-version', '2', '--old', ' [REMOVE_ME]', '--summary', 'Missing new with summary'],
      ['--expected-version', '2', '--old', '--summary', 'Bare old'],
      ['--expected-version', '2', '--old', ' [REMOVE_ME]', '--new'],
      ['--expected-version', '2', '--old', ' [REMOVE_ME]', '--new', '--summary', 'Bare new with summary'],
    ];
    for (const args of rejected) {
      const res = patch(args);
      assert.equal(res.status, 1, `Expected rejection for ${JSON.stringify(args)}`);
      assert.equal(res.body.ok, false);
      assert.equal(res.body.code, 'INVALID_INPUT');
    }
    assertCard(2, 'Updated summary only', initialBody);

    assertPatchOk(['--expected-version', '2', '--old', ' [REMOVE_ME]', '--new=', '--summary', 'After explicit delete'], 3, 'After explicit delete', 'Keep and [LEGACY_DROP] intact.');
    assertPatchOk(['--expected-version', '3', '--old', ' [LEGACY_DROP]'], 4, 'After explicit delete', 'Keep and intact.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cli help write F03 examples run verbatim in order in a fresh initialized workspace', () => {
  const defaultHelp = runCli(['--help']);
  assert.equal(defaultHelp.status, 0, defaultHelp.stderr);
  assert.doesNotMatch(defaultHelp.stdout, /^Examples\b/m);

  const writeHelp = runCli(['help', 'write']);
  assert.equal(writeHelp.status, 0, writeHelp.stderr);
  assert.match(writeHelp.stdout, /\bkey\s+1\.\.80\b/);
  assert.match(writeHelp.stdout, /\btitle\s+1\.\.100\b/);
  assert.match(writeHelp.stdout, /\bsummary\s+1\.\.120\b/);
  assert.match(writeHelp.stdout, /\bbody\s+1\.\.32000\b/);
  assert.match(writeHelp.stdout, /PowerShell.*(?:UTF-8.*--file|--file.*UTF-8)/i);
  assert.match(writeHelp.stdout, /POSIX.*--stdin/i);
  const lines = writeHelp.stdout.split(/\r?\n/);
  const start = lines.findIndex((line) => /^Examples\b/.test(line.trim()));
  assert.notEqual(start, -1, 'Expected Examples section in help write');
  const section = [];
  for (let i = start + 1; i < lines.length && /^\s+\S/.test(lines[i]); i += 1) section.push(lines[i].trim());

  const cmdLines = section.filter((line) => line.startsWith('lavatory '));
  const jsonLines = section.filter((line) => line.startsWith('{'));
  assert.equal(cmdLines.length, 4);
  assert.equal(jsonLines.length, 1);

  const argvs = cmdLines.map((line) => {
    const tokens = line.match(/"[^"]*"|\S+/g) || [];
    assert.equal(tokens.join(' '), line, `Unexpected token syntax in example: ${line}`);
    return tokens.slice(1).map((t) => (t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t));
  });
  const flag = (argv, name) => argv[argv.indexOf(name) + 1];
  assert.deepEqual(argvs.map((a) => a[0]), ['save', 'save', 'patch', 'apply']);
  assert.deepEqual(argvs.slice(0, 2).map((a) => flag(a, '--category')), ['decision', 'decision']);
  assert.deepEqual(argvs.slice(0, 3).map((a) => flag(a, '--expected-version')), ['0', '1', '2']);
  assert.ok(argvs[3].includes('--strict'));

  const rawJson = jsonLines[0];
  const batch = JSON.parse(rawJson);
  assert.equal(batch.cards[0].category, 'decision');
  assert.equal(batch.cards[0].expectedVersion, 0);
  assert.equal(batch.focus.expectedVersion, 0);

  const dir = makeTempDir('lav-v03-cli-f03-');
  const runJson = (args) => {
    const res = runCli(args, { cwd: dir });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const body = JSON.parse(res.stdout);
    assert.equal(body.ok, true, res.stdout);
    return body;
  };
  try {
    runJson(['init', '--workspace', dir, '--project', 'f03-examples', '--json']);

    runJson(argvs[0]);
    const v1 = runJson(['read', 'demo-policy', '--full', '--json']).cards[0];
    assert.deepEqual([v1.version, v1.category, v1.title, v1.summary, v1.body], [1, 'decision', '发布策略', '先试运行', '仅在开发环境运行']);

    runJson(argvs[1]);
    const v2 = runJson(['read', 'demo-policy', '--full', '--json']).cards[0];
    assert.deepEqual([v2.version, v2.category, v2.title, v2.summary, v2.body], [2, 'decision', '发布策略', '增加预览', '允许开发与预览环境']);

    runJson(argvs[2]);
    const v3 = runJson(['read', 'demo-policy', '--full', '--json']).cards[0];
    assert.deepEqual([v3.version, v3.category, v3.title, v3.summary, v3.body], [3, 'decision', '发布策略', '不含生产环境', '允许开发与预览环境']);

    fs.writeFileSync(path.join(dir, 'batch.json'), `\uFEFF${rawJson}`, 'utf8');
    runJson(argvs[3]);
    const after = runJson(['read', 'demo-check', 'current', '--full', '--json']).cards;
    const check = after.find((c) => c.key === 'demo-check');
    const focus = after.find((c) => c.key === 'current');
    assert.deepEqual([check.version, check.category, check.title, check.summary, check.body], [1, 'decision', '检查', '核对环境', '确认 "preview" 环境']);
    assert.deepEqual([focus.version, focus.summary], [1, '核对预览']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cli H01 help routing splits read/write/apply and exits before writes or missing-file reads', () => {
  const uninitDir = makeTempDir('lav-v03-cli-h01-init-');
  const assertApplyHelp = (res, label) => {
    assert.equal(res.status, 0, `${label}: ${res.stderr || res.stdout}`);
    for (const re of [/Maintain Phase/, /\blavatory apply\b/, /overwrite the whole card/i, /expectedVersion/i, /UTF-8/, /PowerShell/i, /POSIX/i, /batch\.json/, /\{"cards":\[/, /lavatory apply --file batch\.json/]) {
      assert.match(res.stdout, re, label);
    }
    assert.doesNotMatch(res.stdout, /\blavatory\s+(?:init|save|patch|focus|archive|promote|jot|export)\b/, label);
  };
  try {
    const initHelp = runCli(['init', '--workspace', uninitDir, '-h']);
    assert.equal(initHelp.status, 0, initHelp.stderr);
    assert.match(initHelp.stdout, /Maintain Phase/);
    assert.equal(fs.existsSync(path.join(uninitDir, '.lavatory')), false);

    const initUnknownHelp = runCli(['init', '--unknown', '-h'], { cwd: uninitDir });
    assert.equal(initUnknownHelp.status, 0, initUnknownHelp.stderr);
    assert.match(initUnknownHelp.stdout, /Maintain Phase/);
    assert.equal(fs.existsSync(path.join(uninitDir, '.lavatory')), false);

    const initWsVal = runCli(['init', '--workspace', '-h'], { cwd: uninitDir });
    assert.equal(initWsVal.status, 0, initWsVal.stderr);
    assert.match(initWsVal.stdout, /Maintain Phase/);
    assert.equal(fs.existsSync(path.join(uninitDir, '-h')), false);
    assert.equal(fs.existsSync(path.join(uninitDir, '.lavatory')), false);

    const initBodyHelp = runCli(['init', '--body', '-h'], { cwd: uninitDir });
    assert.equal(initBodyHelp.status, 0, initBodyHelp.stderr);
    assert.match(initBodyHelp.stdout, /Maintain Phase/);
    assert.equal(fs.existsSync(path.join(uninitDir, '.lavatory')), false);

    assert.match(runCli(['--help']).stdout, /Read Phase/);
    assert.doesNotMatch(runCli(['--help']).stdout, /Maintain Phase/);
    for (const args of [['help', 'write'], ['help', 'maintain'], ['-h', 'write'], ['-h', 'maintain']]) {
      const res = runCli(args);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /Maintain Phase/);
      assert.match(res.stdout, /\blavatory save\b/);
    }

    const readWriteHelp = runCli(['read', 'write', '--help']);
    assert.equal(readWriteHelp.status, 0, readWriteHelp.stderr);
    assert.match(readWriteHelp.stdout, /Read Phase/);
    assert.doesNotMatch(readWriteHelp.stdout, /Maintain Phase/);

    for (const args of [['save', '--help'], ['patch', '-h'], ['help', 'save'], ['help', 'patch'], ['jot', '--help'], ['jot', '-h'], ['help', 'jot']]) {
      const res = runCli(args);
      assert.equal(res.status, 0, `${args.join(' ')}: ${res.stderr}`);
      assert.match(res.stdout, /Maintain Phase/, args.join(' '));
    }

    const missingFile = path.join(uninitDir, 'does-not-exist.json');
    for (const args of [['apply', '--help'], ['apply', '-h'], ['help', 'apply'], ['-h', 'apply'], ['--help', 'apply'], ['apply', '--file', missingFile, '--help']]) {
      assertApplyHelp(runCli(args), args.join(' '));
    }
  } finally {
    fs.rmSync(uninitDir, { recursive: true, force: true });
  }
});

test('cli H01 explicit/repeated/valued help flags never write via apply, shim, or launcher', () => {
  const dir = makeTempDir('lav-v03-cli-h01-apply-');
  const payload = JSON.stringify({ cards: [{ key: 'must-not-write', category: 'note', domain: 'global', title: 'No Write', summary: 'Blocked', body: 'blocked' }] });
  const assertShortApply = (res) => {
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /Maintain Phase/);
    assert.match(res.stdout, /batch\.json/);
    assert.doesNotMatch(res.stdout, /\blavatory save\b/);
  };
  try {
    assert.equal(runCli(['init', '--workspace', dir, '--project', 'h01-help']).status, 0);
    for (const args of [['apply', '--workspace', dir, '--stdin', '-h'], ['apply', '--workspace', dir, '--stdin', '--strcit', '-h'], ['apply', '--workspace', dir, '--stdin', '--body', '-h'], ['apply', '--workspace', dir, '--stdin', '--summary', '-h'], ['apply', '--workspace', dir, '--stdin', '--help', '--help'], ['apply', '--workspace', dir, '--stdin', '--help=true']]) {
      assertShortApply(runCli(args, { input: payload }));
    }
    const focusCrossHelp = runCli(['focus', '--workspace', dir, '--summary', 'hello', '--stdin', '--body', '-h'], { input: 'blocked' });
    assert.equal(focusCrossHelp.status, 0, focusCrossHelp.stderr || focusCrossHelp.stdout);
    assert.match(focusCrossHelp.stdout, /Maintain Phase/);
    assert.equal(JSON.parse(runCli(['map', '--workspace', dir, '--json']).stdout).has_focus, false);
    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    for (const args of [['apply', '--help'], ['help', 'apply']]) {
      assertShortApply(spawnSync(process.execPath, [shimPath, ...args], { cwd: dir, encoding: 'utf8', env: makeChildEnv() }));
    }
    assertShortApply(runLauncher(['apply', '--workspace', dir, '--help']));
    assertShortApply(runLauncher(['help', 'apply']));

    const readMissing = runCli(['read', '--workspace', dir, 'must-not-write', '--json']);
    assert.equal(readMissing.status, 1);
    assert.equal(JSON.parse(readMissing.stdout).code, 'NOT_FOUND');
    assert.equal(JSON.parse(runCli(['map', '--workspace', dir, '--json']).stdout).cards.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cli H01 preserves literal -h in --body and after -- in jot', () => {
  const dir = makeTempDir('lav-v03-cli-h01-lit-');
  try {
    assert.equal(runCli(['init', '--workspace', dir, '--project', 'h01-lit']).status, 0);
    const saved = runCli(['save', '--workspace', dir, '--key', 'lit-body', '--category', 'note', '--title', 'Lit', '--summary', 'BodyDashH', '--body', '-h', '--json']);
    assert.equal(saved.status, 0, saved.stderr || saved.stdout);
    assert.equal(JSON.parse(runCli(['read', '--workspace', dir, 'lit-body', '--json']).stdout).cards[0].body, '-h');

    const patched = runCli(['patch', '--workspace', dir, '--key', 'lit-body', '--expected-version', '1', '--old', '-h', '--new', 'changed', '--json']);
    assert.equal(patched.status, 0, patched.stderr || patched.stdout);
    assert.equal(JSON.parse(patched.stdout).ok, true);
    const patchedCard = JSON.parse(runCli(['read', '--workspace', dir, 'lit-body', '--json']).stdout).cards[0];
    assert.deepEqual([patchedCard.version, patchedCard.body], [2, 'changed']);

    const jotted = runCli(['jot', '--workspace', dir, '--json', '--', '-h']);
    assert.equal(jotted.status, 0, jotted.stderr || jotted.stdout);
    const jotKey = JSON.parse(jotted.stdout).card.key;
    assert.equal(JSON.parse(runCli(['read', '--workspace', dir, jotKey, '--json']).stdout).cards[0].body, '-h');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
