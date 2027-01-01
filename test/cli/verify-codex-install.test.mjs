import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PACKAGE_NAME, PACKAGE_VERSION } from '../../src/core/version.mjs';
import { evaluate } from '../../scripts/verify-codex-install.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT_PATH = path.resolve(REPO_ROOT, 'scripts', 'verify-codex-install.mjs');
const CLI_PATH = path.resolve(REPO_ROOT, 'src', 'cli', 'cli.mjs');
const LAUNCHER_PATH = path.resolve(REPO_ROOT, 'src', 'mcp', 'launcher.mjs');
const OFFICIAL_GIT_URL = 'https://github.com/Stormlittleliu/agent-lavatory.git';
const IS_WIN = process.platform === 'win32';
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
  'GIT_SHALLOW_FILE',
  'GIT_GRAFT_FILE',
  'GIT_REPLACE_REF_BASE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
];

function withTmp(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function childEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of [
    'LAVATORY_MODE',
    'LAVATORY_WORKSPACE',
    'LAVATORY_CONFIG_DIR',
    'LAVATORY_MD_NUDGE',
    ...GIT_ENV_KEYS,
  ]) {
    delete env[key];
  }
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(key)) delete env[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
}

function runNode(entry, args, { cwd = REPO_ROOT, env } = {}) {
  return spawnSync(process.execPath, [entry, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    env: childEnv(env),
    windowsHide: true,
  });
}

function parseSingleLineJson(raw, label) {
  const trimmed = String(raw ?? '').replace(/\r?\n$/, '');
  assert.ok(
    trimmed.length > 0 && !/[\r\n]/.test(trimmed),
    `${label}: expected single-line JSON, got: ${raw}`,
  );
  return JSON.parse(trimmed);
}

function assertIncompleteReport(body, label) {
  assert.equal(body.ok, false, `${label}: expected ok=false`);
  assert.equal(body.status, 'incomplete', `${label}: expected status=incomplete`);
  assert.equal(body.mcp, 'requires_fresh_session', `${label}: expected mcp=requires_fresh_session`);
  assert.deepEqual(
    Object.keys(body.checks).sort(),
    ['cli', 'plugin', 'project'],
    `${label}: unexpected checks keys`,
  );
  assert.equal(
    body.checks.plugin && body.checks.cli && body.checks.project,
    false,
    `${label}: incomplete report must have at least one failed check`,
  );
}

function writeFakeBin(binDir, name, scriptBody) {
  fs.mkdirSync(binDir, { recursive: true });
  const jsFile = path.join(binDir, `${name}.__fake.mjs`);
  fs.writeFileSync(jsFile, scriptBody, 'utf8');
  if (IS_WIN) {
    const cmdFile = path.join(binDir, `${name}.cmd`);
    fs.writeFileSync(cmdFile, `@echo off\r\n"${process.execPath}" "%~dp0\\${name}.__fake.mjs" %*\r\n`, 'utf8');
    return cmdFile;
  }
  const shFile = path.join(binDir, name);
  fs.writeFileSync(shFile, `#!/bin/sh\nexec "${process.execPath}" "${jsFile}" "$@"\n`, 'utf8');
  fs.chmodSync(shFile, 0o755);
  return shFile;
}

const PLUGIN_ID = 'mcp-agent-lavatory@mcp-agent-lavatory';
const EXPECTED_VERSION_LINE = `${PACKAGE_NAME} ${PACKAGE_VERSION}`;

function validPluginEntry(overrides = {}) {
  return {
    pluginId: PLUGIN_ID,
    version: PACKAGE_VERSION,
    installed: true,
    enabled: true,
    ...overrides,
  };
}

function validEvaluateInput(overrides = {}) {
  return {
    plugins: { installed: [validPluginEntry()] },
    cliVersion: EXPECTED_VERSION_LINE,
    launcherVersion: EXPECTED_VERSION_LINE,
    project: true,
    ...overrides,
  };
}

test('evaluate returns preflight_passed only when plugin, cli, and project checks all pass', () => {
  assert.deepEqual(evaluate(validEvaluateInput()), {
    ok: true,
    status: 'preflight_passed',
    checks: { plugin: true, cli: true, project: true },
    mcp: 'requires_fresh_session',
  });

  assert.deepEqual(
    evaluate(
      validEvaluateInput({
        cliVersion: `${EXPECTED_VERSION_LINE}\r\n`,
        launcherVersion: `  ${EXPECTED_VERSION_LINE}\n`,
        plugins: {
          installed: [
            { pluginId: 'other@other', version: '0.0.0', installed: true, enabled: true },
            validPluginEntry(),
          ],
        },
      }),
    ),
    {
      ok: true,
      status: 'preflight_passed',
      checks: { plugin: true, cli: true, project: true },
      mcp: 'requires_fresh_session',
    },
  );
});

test('evaluate reports plugin failures independently in checks', () => {
  const pluginFailureCases = [
    ['disabled-plugin', { installed: [validPluginEntry({ enabled: false })] }],
    ['not-installed-plugin', { installed: [validPluginEntry({ installed: false })] }],
    ['old-plugin-version', { installed: [validPluginEntry({ version: '0.0.0-old' })] }],
    ['missing-plugin-empty-list', { installed: [] }],
    ['missing-plugin-wrong-id', { installed: [validPluginEntry({ pluginId: 'other@mcp-agent-lavatory' })] }],
    ['missing-plugin-null-payload', null],
    ['missing-plugin-non-array', { installed: 'invalid' }],
    ['missing-plugin-null-entry', { installed: [null] }],
    ['skill-only-payload', { skills: [{ name: 'lavatory-workflow', installed: true, enabled: true }] }],
    [
      'skill-only-installed-entry',
      { installed: [{ skillId: 'lavatory-workflow', version: PACKAGE_VERSION, installed: true, enabled: true }] },
    ],
  ];

  for (const [label, plugins] of pluginFailureCases) {
    const result = evaluate(validEvaluateInput({ plugins }));
    assertIncompleteReport(result, label);
    assert.deepEqual(
      result.checks,
      { plugin: false, cli: true, project: true },
      `${label}: unexpected checks`,
    );
  }
});

test('evaluate reports cli and project failures independently in checks', () => {
  const cliFailureCases = [
    ['old-cli-version', { cliVersion: `${PACKAGE_NAME} 0.0.0-old` }],
    ['old-launcher-version', { launcherVersion: `${PACKAGE_NAME} 0.0.0-old` }],
    ['missing-cli-version', { cliVersion: null }],
    ['missing-launcher-version', { launcherVersion: undefined }],
    ['non-string-cli-version', { cliVersion: 123 }],
    ['extra-text-cli-version', { cliVersion: `${EXPECTED_VERSION_LINE} extra` }],
  ];

  for (const [label, overrides] of cliFailureCases) {
    const result = evaluate(validEvaluateInput(overrides));
    assertIncompleteReport(result, label);
    assert.deepEqual(
      result.checks,
      { plugin: true, cli: false, project: true },
      `${label}: unexpected checks`,
    );
  }

  for (const badProject of [false, undefined, null, 'true', 1, {}]) {
    const result = evaluate(validEvaluateInput({ project: badProject }));
    assertIncompleteReport(result, `project:${String(badProject)}`);
    assert.deepEqual(
      result.checks,
      { plugin: true, cli: true, project: false },
      `project:${String(badProject)}: unexpected checks`,
    );
  }

  assert.deepEqual(evaluate(), {
    ok: false,
    status: 'incomplete',
    checks: { plugin: false, cli: false, project: false },
    mcp: 'requires_fresh_session',
  });
});

test('real CLI and launcher --version output matches PACKAGE_NAME and PACKAGE_VERSION', () => {
  const expectedVersionLine = `${PACKAGE_NAME} ${PACKAGE_VERSION}`;
  const cliSource = fs.readFileSync(CLI_PATH, 'utf8');
  assert.match(cliSource, /process\.stdout\.write\(`\$\{PACKAGE_NAME\} \$\{PACKAGE_VERSION\}\\n`\)/);

  withTmp('lav-verify-ver-', (tmp) => {
    const home = path.join(tmp, 'home');
    fs.mkdirSync(home);
    const env = {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      LAVATORY_CONFIG_DIR: path.join(home, 'lav-config'),
    };

    for (const [label, entry] of [
      ['lavatory', CLI_PATH],
      ['agent-lavatory', LAUNCHER_PATH],
    ]) {
      const res = runNode(entry, ['--version'], { cwd: tmp, env });
      assert.equal(res.error, undefined, `${label}: ${res.error?.message ?? ''}`);
      assert.equal(res.status, 0, `${label}: exit ${res.status}\n${res.stderr}`);
      assert.equal(res.stdout.trim(), expectedVersionLine, `${label}: unexpected --version output`);
    }
    assert.deepEqual(fs.readdirSync(home), []);
  });
});

test('verify-codex-install CLI returns incomplete single-line JSON for invalid args without touching user config', () => {
  withTmp('lav-verify-args-', (tmp) => {
    const home = path.join(tmp, 'home');
    const emptyBin = path.join(tmp, 'empty-bin');
    fs.mkdirSync(home);
    fs.mkdirSync(emptyBin);

    const env = {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      LAVATORY_CONFIG_DIR: path.join(home, 'lav-config'),
      PATH: emptyBin,
      Path: undefined,
    };

    const cases = [
      ['no-args', []],
      ['missing-workspace-value', ['--workspace']],
      ['relative-workspace', ['--workspace', 'relative/repo']],
      ['empty-workspace', ['--workspace', '   ']],
      ['unexpected-extra-arg', ['--workspace', tmp, '--extra']],
    ];

    for (const [label, args] of cases) {
      const res = runNode(SCRIPT_PATH, args, { cwd: tmp, env });
      assert.equal(res.error, undefined, `${label}: ${res.error?.message ?? ''}`);
      assert.notEqual(res.status, 0, `${label}: expected non-zero exit`);
      const body = parseSingleLineJson(res.stdout, label);
      assert.deepEqual(
        body,
        {
          ok: false,
          status: 'incomplete',
          checks: { plugin: false, cli: false, project: false },
          mcp: 'requires_fresh_session',
        },
        `${label}: unexpected JSON output`,
      );
    }

    assert.deepEqual(fs.readdirSync(home), []);
  });
});

test('verify-codex-install CLI reports incomplete when codex and CLI commands are missing from PATH', () => {
  withTmp('lav-verify-nocmd-', (tmp) => {
    const home = path.join(tmp, 'home');
    const emptyBin = path.join(tmp, 'empty-bin');
    const fakeWorkspace = path.join(tmp, 'workspace');
    fs.mkdirSync(home);
    fs.mkdirSync(emptyBin);
    fs.mkdirSync(fakeWorkspace);

    const env = {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      LAVATORY_CONFIG_DIR: path.join(home, 'lav-config'),
      PATH: emptyBin,
      Path: undefined,
    };

    const res = runNode(SCRIPT_PATH, ['--workspace', fakeWorkspace], { cwd: tmp, env });
    assert.equal(res.error, undefined, res.error?.message ?? '');
    assert.notEqual(res.status, 0, 'expected non-zero exit when required commands are missing');
    const body = parseSingleLineJson(res.stdout, 'missing-commands');
    assert.deepEqual(body, {
      ok: false,
      status: 'incomplete',
      checks: { plugin: false, cli: false, project: false },
      mcp: 'requires_fresh_session',
    });
    assert.deepEqual(fs.readdirSync(home), []);
  });
});

test('verify-codex-install CLI validates codex marketplace uniqueness and source using fake CLI', () => {
  withTmp('lav-verify-mp-', (tmp) => {
    const home = path.join(tmp, 'home');
    const binDir = path.join(tmp, 'fake-bin');
    const fakeWorkspace = path.join(tmp, 'workspace');
    const logFile = path.join(tmp, 'codex-calls.jsonl');
    const mpFile = path.join(tmp, 'marketplaces.json');
    fs.mkdirSync(home);
    fs.mkdirSync(fakeWorkspace);

    const fakeCodexBody = `
      import fs from 'node:fs';
      const args = process.argv.slice(2);
      fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n', 'utf8');
      if (args.join(' ') === 'plugin marketplace list --json') {
        process.stdout.write(fs.readFileSync(${JSON.stringify(mpFile)}, 'utf8'));
        process.exit(0);
      }
      if (args.join(' ') === 'plugin list --marketplace mcp-agent-lavatory --json') {
        process.stdout.write(JSON.stringify({ installed: [${JSON.stringify(validPluginEntry())}] }) + '\\n');
        process.exit(0);
      }
      process.exit(2);
    `;
    const fakeVersionBody = `
      if (process.argv[2] === '--version') {
        process.stdout.write(${JSON.stringify(EXPECTED_VERSION_LINE)} + '\\n');
        process.exit(0);
      }
      process.exit(1);
    `;

    writeFakeBin(binDir, 'codex', fakeCodexBody);
    writeFakeBin(binDir, 'lavatory', fakeVersionBody);
    writeFakeBin(binDir, 'agent-lavatory', fakeVersionBody);

    const env = {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      LAVATORY_CONFIG_DIR: path.join(home, 'lav-config'),
      PATH: binDir,
      Path: undefined,
    };

    const runCase = (label, marketplaces) => {
      fs.rmSync(logFile, { force: true });
      fs.writeFileSync(mpFile, JSON.stringify({ marketplaces }), 'utf8');
      const res = runNode(SCRIPT_PATH, ['--workspace', fakeWorkspace], { cwd: tmp, env });
      assert.equal(res.error, undefined, `${label}: ${res.error?.message ?? ''}`);
      assert.notEqual(res.status, 0, `${label}: fakeWorkspace has no .lavatory so overall ok stays false`);
      const body = parseSingleLineJson(res.stdout, label);
      const calls = fs.existsSync(logFile)
        ? fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
        : [];
      return { body, calls };
    };

    // Success: exact official Git source.
    const official = runCase('official-git', [
      {
        name: 'mcp-agent-lavatory',
        root: path.join(tmp, 'cache'),
        marketplaceSource: { sourceType: 'git', source: OFFICIAL_GIT_URL },
      },
    ]);
    assert.deepEqual(official.body.checks, { plugin: true, cli: true, project: false });
    assert.deepEqual(official.calls, [
      ['plugin', 'marketplace', 'list', '--json'],
      ['plugin', 'list', '--marketplace', 'mcp-agent-lavatory', '--json'],
    ]);

    // Success: local trusted REPO_ROOT.
    const localRoot = runCase('local-root', [
      {
        name: 'mcp-agent-lavatory',
        root: REPO_ROOT,
        marketplaceSource: { sourceType: 'local', source: REPO_ROOT },
      },
    ]);
    assert.deepEqual(localRoot.body.checks, { plugin: true, cli: true, project: false });

    // Failure cases must not invoke plugin list.
    const failureCases = [
      ['missing-marketplace', []],
      [
        'wrong-git-source',
        [
          {
            name: 'mcp-agent-lavatory',
            root: REPO_ROOT,
            marketplaceSource: { sourceType: 'git', source: 'https://evil.example/agent-lavatory.git' },
          },
        ],
      ],
      [
        'wrong-local-root',
        [
          {
            name: 'mcp-agent-lavatory',
            root: path.join(tmp, 'other-repo'),
            marketplaceSource: { sourceType: 'local', source: path.join(tmp, 'other-repo') },
          },
        ],
      ],
      [
        'duplicate-marketplace',
        [
          {
            name: 'mcp-agent-lavatory',
            root: REPO_ROOT,
            marketplaceSource: { sourceType: 'git', source: OFFICIAL_GIT_URL },
          },
          {
            name: 'mcp-agent-lavatory',
            root: REPO_ROOT,
            marketplaceSource: { sourceType: 'local', source: REPO_ROOT },
          },
        ],
      ],
    ];

    for (const [label, marketplaces] of failureCases) {
      const { body, calls } = runCase(label, marketplaces);
      assert.deepEqual(body.checks, { plugin: false, cli: true, project: false }, `${label}: unexpected checks`);
      assert.deepEqual(calls, [['plugin', 'marketplace', 'list', '--json']], `${label}: plugin list must not run`);
    }

    assert.deepEqual(fs.readdirSync(home), []);
  });
});
