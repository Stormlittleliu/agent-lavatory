#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PACKAGE_VERSION } from '../src/core/version.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const CARD_KEY = 'verify-installed-card';
const CARD_MARKER_V1 = 'VERIFY_INSTALLED_MARKER_V1';
const CARD_MARKER_V2 = 'VERIFY_INSTALLED_MARKER_V2';
const CARD_MARKER_STALE = 'VERIFY_INSTALLED_MARKER_STALE';
const BODY_V1 = `Installed package verification card marker ${CARD_MARKER_V1}.`;
const BODY_V2 = `Installed package verification card updated marker ${CARD_MARKER_V2}.`;
const BODY_STALE = `Stale write must not persist ${CARD_MARKER_STALE}.`;
const CONVENTION_KEY = 'handoff-first';
const CONVENTION_TITLE = 'Handoff Convention';
const CONVENTION_SUMMARY = 'Read HANDOFF.md first on handoff';
const CONVENTION_BODY = 'On every handoff, open .lavatory/HANDOFF.md first, then read this convention before editing.';
const EXPECTED_ENGINE_VERSION = PACKAGE_VERSION;
const DOCTOR_KEYS = [
  'engine_version',
  'git_privacy',
  'handoff',
  'initialized',
  'node_version',
  'ok',
  'project_engine_version',
  'schema_version',
  'version',
];
const GIT_PRIVACY_VALUES = new Set(['ignored', 'tracked', 'not_ignored', 'not_git', 'unknown']);
const DSH_CHECK_SOURCE = `
import assert from 'node:assert/strict';
const mod = await import('agent-lavatory/dsh-plugin');
assert.equal(mod.name, 'mcp-agent-lavatory');
assert.ok(Array.isArray(mod.inject), 'inject must be an array');
assert.deepEqual(mod.inject, [], 'inject must be empty');
assert.ok(mod.default && typeof mod.default === 'object', 'default export missing');
assert.ok(Array.isArray(mod.default.inject), 'default inject must be an array');
assert.deepEqual(mod.default.inject, [], 'default inject must be empty');
assert.equal(typeof mod.apply, 'function', 'apply must be exported');
let registrations = 0;
const ctx = { on() { registrations += 1; throw new Error('default apply must not register'); } };
const dispose = mod.apply(ctx, {});
assert.equal(typeof dispose, 'function', 'apply must return dispose');
assert.equal(registrations, 0, 'default apply must not register');
dispose();
assert.equal(registrations, 0, 'default apply dispose must not register');
`;

const failures = [];

function messageOf(err) {
  return err instanceof Error ? err.message : String(err);
}

function report(name, ok, detail = '') {
  const line = `${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`;
  if (ok) console.log(line);
  else console.error(line);
  if (!ok) failures.push(detail ? `${name}: ${detail}` : name);
}

async function check(name, fn) {
  try {
    const detail = await fn();
    report(name, true, typeof detail === 'string' ? detail : '');
    return true;
  } catch (err) {
    report(name, false, messageOf(err));
    return false;
  }
}

function lstatOrNull(target) {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

function assertFile(target, label) {
  const st = lstatOrNull(target);
  assert.ok(st, `${label} missing: ${target}`);
  assert.ok(st.isFile(), `${label} is not a regular file: ${target}`);
  assert.ok(st.size > 0, `${label} is empty: ${target}`);
}

function assertAbsent(target, label) {
  assert.equal(lstatOrNull(target), null, `${label} must be absent: ${target}`);
}

function resolveInside(pkgRoot, relativePath, label) {
  assert.equal(typeof relativePath, 'string', `${label} must be a string path`);
  const resolved = path.resolve(pkgRoot, relativePath);
  const rel = path.relative(pkgRoot, resolved);
  assert.ok(
    rel && !rel.startsWith('..') && !path.isAbsolute(rel),
    `${label} escapes installed package root: ${relativePath}`,
  );
  return resolved;
}

function makeIsolatedEnv(extraEnv = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string') continue;
    if (/^LAVATORY_/i.test(key)) continue;
    env[key] = value;
  }
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = String(value);
  }
  return env;
}

function runNode(args, { cwd, input, env: extraEnv, expectedStatus = 0, timeoutMs = 15000, label = 'node' } = {}) {
  const res = spawnSync(process.execPath, args, {
    cwd,
    input,
    env: makeIsolatedEnv(extraEnv),
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  });
  if (res.error) {
    if (res.error.code === 'ETIMEDOUT') {
      throw new Error(`${label} timed out after ${timeoutMs}ms`);
    }
    throw new Error(`${label} failed to run: ${res.error.message}`);
  }
  if (res.signal) throw new Error(`${label} terminated by signal ${res.signal}`);
  assert.equal(
    res.status,
    expectedStatus,
    `${label} exited ${res.status}, expected ${expectedStatus}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
  );
  return res;
}

function parseJsonOutput(res, label) {
  try {
    return JSON.parse(res.stdout);
  } catch (err) {
    throw new Error(
      `${label} did not emit valid JSON: ${messageOf(err)}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`,
    );
  }
}

function assertDoctorContract(doctor, { initialized, projectEngineVersion, schemaVersion }) {
  assert.deepEqual(Object.keys(doctor).sort(), DOCTOR_KEYS);
  assert.equal(doctor.ok, true, 'doctor.ok must be true');
  assert.equal(typeof doctor.version, 'string', 'doctor.version must be a string');
  assert.ok(doctor.version.length > 0, 'doctor.version must be non-empty');
  assert.equal(doctor.engine_version, EXPECTED_ENGINE_VERSION, 'doctor.engine_version mismatch');
  if (initialized) {
    assert.equal(typeof doctor.project_engine_version, 'string', 'project_engine_version must be a string');
    assert.equal(doctor.project_engine_version, projectEngineVersion);
  } else {
    assert.equal(doctor.project_engine_version, null, 'project_engine_version must be null before init');
  }
  if (schemaVersion === null) {
    assert.equal(doctor.schema_version, null, 'schema_version must be null before init');
  } else {
    assert.equal(doctor.schema_version, schemaVersion, 'doctor.schema_version mismatch');
  }
  assert.equal(typeof doctor.node_version, 'string', 'doctor.node_version must be a string');
  assert.equal(
    String(doctor.node_version).replace(/^v/, ''),
    process.versions.node,
    'doctor.node_version mismatch',
  );
  assert.equal(doctor.initialized, initialized, 'doctor.initialized mismatch');
  assert.ok(
    GIT_PRIVACY_VALUES.has(doctor.git_privacy),
    `doctor.git_privacy has unexpected value ${doctor.git_privacy}`,
  );
  assert.ok(
    doctor.handoff === 'present' || doctor.handoff === 'missing',
    `doctor.handoff has unexpected value ${doctor.handoff}`,
  );
}

function cardSaveArgs(shimPath, body, expectedVersion) {
  return [
    shimPath,
    'save',
    '--key',
    CARD_KEY,
    '--category',
    'decision',
    '--domain',
    'verify',
    '--title',
    'Verify Installed Card',
    '--summary',
    'Installed package write verification',
    '--body',
    body,
    '--expected-version',
    String(expectedVersion),
    '--json',
  ];
}

function readCardViaShim(shimPath, workspace, label) {
  const res = runNode([shimPath, 'read', CARD_KEY, '--json'], { cwd: workspace, label });
  const json = parseJsonOutput(res, label);
  assert.equal(json.ok, true, 'shim read did not return ok=true');
  assert.equal(json.cards?.length, 1, 'expected exactly one returned card');
  return json.cards[0];
}

function withTimeout(promise, timeoutMs, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err && err.code === 'ESRCH') return false;
    return true;
  }
}

async function importSdkModule(installedRoot, specifier) {
  const resolver = createRequire(path.join(installedRoot, 'package.json'));
  const resolved = resolver.resolve(specifier);
  return import(pathToFileURL(resolved).href);
}

async function verifyMcpReadonlySession({
  installedRoot,
  launcherPath,
  args = [],
  cwd,
  roots,
  labelPrefix = 'MCP',
  clientName = 'verify-installed-client',
}) {
  const { Client } = await importSdkModule(
    installedRoot,
    '@modelcontextprotocol/sdk/client/index.js',
  );
  const { StdioClientTransport } = await importSdkModule(
    installedRoot,
    '@modelcontextprotocol/sdk/client/stdio.js',
  );

  let stderr = '';
  let listRootsCalls = 0;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [launcherPath, ...args],
    cwd,
    env: makeIsolatedEnv(),
    stderr: 'pipe',
  });
  if (transport.stderr) {
    transport.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
  }
  const client = new Client(
    { name: clientName, version: '1.0.0' },
    roots === undefined ? {} : { capabilities: { roots: { listChanged: true } } },
  );
  if (roots !== undefined) {
    const { ListRootsRequestSchema } = await importSdkModule(
      installedRoot,
      '@modelcontextprotocol/sdk/types.js',
    );
    client.setRequestHandler(ListRootsRequestSchema, async () => {
      listRootsCalls += 1;
      return { roots };
    });
  }
  let pid = null;
  let closeError = null;
  try {
    await withTimeout(
      client.connect(transport, { timeout: 10000 }),
      15000,
      `${labelPrefix} initialize handshake`,
    );
    pid = transport.pid;

    const listed = await withTimeout(
      client.listTools(undefined, { timeout: 10000 }),
      15000,
      `${labelPrefix} tools/list`,
    );
    const names = listed.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, ['lav_map', 'lav_read', 'lav_search']);
    for (const tool of listed.tools) {
      assert.equal(
        tool.annotations?.readOnlyHint,
        true,
        `tool ${tool.name} must be declared read-only`,
      );
    }

    const readRes = await withTimeout(
      client.callTool(
        { name: 'lav_read', arguments: { keys: [CARD_KEY], full: true } },
        undefined,
        { timeout: 10000 },
      ),
      15000,
      `${labelPrefix} tools/call lav_read`,
    );
    assert.notEqual(
      readRes.isError,
      true,
      `lav_read returned an error: ${JSON.stringify(readRes.content)}`,
    );
    assert.ok(
      Array.isArray(readRes.content) && readRes.content.length === 1,
      'expected exactly one MCP text content item',
    );
    assert.equal(readRes.content[0].type, 'text');
    const text = readRes.content[0].text;
    assert.ok(text.includes(CARD_KEY), 'MCP read response missing card key');
    assert.ok(text.includes(CARD_MARKER_V2), 'MCP read response missing current card marker');
    assert.equal(text.includes(CARD_MARKER_STALE), false);
    if (roots !== undefined) {
      assert.equal(
        listRootsCalls,
        1,
        `expected ListRoots to be called once, got ${listRootsCalls}`,
      );
    }
  } catch (err) {
    if (stderr.trim()) {
      throw new Error(`${messageOf(err)} (${labelPrefix} stderr: ${stderr.trim()})`);
    }
    throw err;
  } finally {
    try {
      await withTimeout(client.close(), 7000, `${labelPrefix} client close`);
    } catch (err) {
      closeError = err;
      if (typeof pid === 'number') {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Process already exited.
        }
      }
    }
  }
  if (closeError) throw closeError;
  if (typeof pid !== 'number') throw new Error(`${labelPrefix} server process id unavailable`);
  if (isProcessAlive(pid)) {
    throw new Error(`${labelPrefix} server process ${pid} remained alive after client close`);
  }
}

function finish() {
  if (failures.length > 0) {
    console.error(`\nverify-installed: FAILED (${failures.length} check(s) failed)`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
  } else {
    console.log('\nverify-installed: OK');
    process.exitCode = 0;
  }
}

async function main() {
  const prefixArg = process.argv[2];
  if (!prefixArg) {
    console.error('Usage: node scripts/verify-installed.mjs <prefix>');
    process.exitCode = 2;
    return;
  }

  const prefix = path.resolve(prefixArg);
  const installedRoot = path.join(prefix, 'node_modules', 'agent-lavatory');
  const packageJsonPath = path.join(installedRoot, 'package.json');
  let installedPkg = null;

  const installed = await check(
    'installed package at <prefix>/node_modules/agent-lavatory',
    () => {
      const prefixStat = lstatOrNull(prefix);
      assert.ok(prefixStat, `prefix does not exist: ${prefix}`);
      assert.ok(prefixStat.isDirectory(), `prefix is not a directory: ${prefix}`);
      assertFile(packageJsonPath, 'installed package.json');
      installedPkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
      assert.equal(installedPkg.name, 'agent-lavatory', 'installed package name must be agent-lavatory');
      assert.equal(typeof installedPkg.version, 'string', 'installed package version must be a string');
      assert.match(
        installedPkg.version,
        /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/,
        'installed package version must be semver',
      );
      assert.equal(
        installedPkg.version,
        EXPECTED_ENGINE_VERSION,
        `installed package version must be ${EXPECTED_ENGINE_VERSION}`,
      );
      return `${installedPkg.name}@${installedPkg.version}`;
    },
  );
  if (!installed) {
    finish();
    return;
  }

  await check('installed version matches repository package version', () => {
    const repoPkgPath = path.join(REPO_ROOT, 'package.json');
    const repoPkg = JSON.parse(fs.readFileSync(repoPkgPath, 'utf8'));
    assert.equal(typeof repoPkg.version, 'string', 'repository package version missing');
    assert.equal(
      installedPkg.version,
      repoPkg.version,
      `installed ${installedPkg.version} != repository ${repoPkg.version}`,
    );
    return installedPkg.version;
  });

  let cliPath = null;
  let launcherPath = null;
  await check('installed bin entries resolve inside installed package', () => {
    const bins = installedPkg.bin;
    assert.ok(bins && typeof bins === 'object', 'package.json bin missing');
    assert.equal(typeof bins.lavatory, 'string', 'bin.lavatory missing');
    assert.equal(typeof bins['agent-lavatory'], 'string', 'bin.agent-lavatory missing');
    cliPath = resolveInside(installedRoot, bins.lavatory, 'bin.lavatory');
    launcherPath = resolveInside(installedRoot, bins['agent-lavatory'], 'bin.agent-lavatory');
    assertFile(cliPath, 'installed CLI entry');
    assertFile(launcherPath, 'installed launcher entry');
    return `${path.relative(installedRoot, cliPath)}, ${path.relative(installedRoot, launcherPath)}`;
  });

  for (const [label, binPath] of [['CLI', cliPath], ['launcher', launcherPath]]) {
    if (!binPath) continue;
    await check(`installed ${label} --version matches installed package version`, () => {
      const res = runNode([binPath, '--version'], {
        cwd: REPO_ROOT,
        label: `installed ${label} --version`,
      });
      assert.equal(res.stdout.trim(), `agent-lavatory ${installedPkg.version}`);
      return res.stdout.trim();
    });
  }

  await check('README.en.md is present in installed package', () => {
    const readmeEn = path.join(installedRoot, 'README.en.md');
    assertFile(readmeEn, 'README.en.md');
    return `${fs.statSync(readmeEn).size}B`;
  });

  await check('installed package has no assets/hero.jpg', () => {
    assertAbsent(
      path.join(installedRoot, 'assets', 'hero.jpg'),
      'installed package assets/hero.jpg',
    );
    return 'absent';
  });

  await check('installed package has no root .lavatory', () => {
    assertAbsent(path.join(installedRoot, '.lavatory'), 'installed package root .lavatory');
    return 'absent';
  });

  await check('installed package has no bench directory', () => {
    assertAbsent(path.join(installedRoot, 'bench'), 'installed package bench');
    return 'absent';
  });

  await check('installed package has no test directory', () => {
    assertAbsent(path.join(installedRoot, 'test'), 'installed package test');
    return 'absent';
  });

  await check('installed package has no src/cli/passive-replay.mjs', () => {
    assertAbsent(
      path.join(installedRoot, 'src', 'cli', 'passive-replay.mjs'),
      'installed package src/cli/passive-replay.mjs',
    );
    return 'absent';
  });

  await check('default DSH adapter declares no inject and apply does not register', () => {
    runNode(['--input-type=module', '-e', DSH_CHECK_SOURCE], {
      cwd: prefix,
      label: 'installed DSH adapter export check',
    });
    return 'inject=[]; default apply registrations=0';
  });

  let tempRoot = null;
  try {
    const tempReady = await check('create script-owned temp directory', () => {
      tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lavatory-verify-installed-'));
      return tempRoot;
    });

    if (tempReady && cliPath && launcherPath) {
      const workspace = path.join(tempRoot, 'workspace');
      let initJson = null;
      const initOk = await check('installed CLI init creates workspace and local shim', () => {
        const res = runNode(
          [
            cliPath,
            'init',
            '--workspace',
            workspace,
            '--project',
            'verify-installed',
            '--summary',
            'Installed package verification',
            '--domain',
            'verify:Verification',
            '--json',
          ],
          { cwd: tempRoot, label: 'installed init' },
        );
        initJson = parseJsonOutput(res, 'installed init');
        assert.equal(initJson.ok, true, 'init did not return ok=true');
        assert.equal(initJson.project?.project_id, 'verify-installed');
        assertFile(path.join(workspace, '.lavatory', 'tools', 'lav.mjs'), 'local .lavatory/tools/lav.mjs');
        return `project=${initJson.project.project_id}`;
      });

      if (initOk) {
        const shimPath = path.join(workspace, '.lavatory', 'tools', 'lav.mjs');

        await check('project shim --version includes engine version matching installed package', () => {
          const res = runNode([shimPath, '--version'], {
            cwd: workspace,
            label: 'project shim --version',
          });
          const output = res.stdout.trim();
          assert.ok(output.length > 0, 'project shim --version emitted no version');
          assert.ok(
            output.includes(EXPECTED_ENGINE_VERSION),
            `project shim --version must include engine version ${EXPECTED_ENGINE_VERSION}, got: ${output}`,
          );
          assert.ok(
            output.includes(installedPkg.version),
            `project shim --version must include installed version ${installedPkg.version}, got: ${output}`,
          );
          return output;
        });

        await check('local shim writes a valid test card', () => {
          const res = runNode(cardSaveArgs(shimPath, BODY_V1, 0), {
            cwd: workspace,
            label: 'local shim save',
          });
          const json = parseJsonOutput(res, 'local shim save');
          assert.equal(json.ok, true, 'shim save did not return ok=true');
          assert.equal(json.card?.key, CARD_KEY);
          assert.equal(json.card?.version, 1);
          assert.equal(json.card?.body, BODY_V1);
          return `card v${json.card.version}`;
        });

        await check('new process reads card back and HANDOFF exposes it', () => {
          const card = readCardViaShim(shimPath, workspace, 'local shim read');
          assert.equal(card.key, CARD_KEY);
          assert.equal(card.version, 1);
          assert.equal(card.body, BODY_V1);

          const handoffPath = path.join(workspace, '.lavatory', 'HANDOFF.md');
          assertFile(handoffPath, 'HANDOFF.md');
          const handoff = fs.readFileSync(handoffPath, 'utf8');
          assert.ok(handoff.includes(CARD_KEY), 'HANDOFF.md does not mention the test card key');
          assert.ok(handoff.includes(CARD_MARKER_V1), 'HANDOFF.md does not expose the test card body');
          return 'read + HANDOFF ok';
        });

        await check('repeated init preserves existing card version', () => {
          const res = runNode([cliPath, 'init', '--workspace', workspace, '--json'], {
            cwd: tempRoot,
            label: 'repeat init',
          });
          const json = parseJsonOutput(res, 'repeat init');
          assert.equal(json.ok, true, 'repeat init did not return ok=true');
          assert.equal(json.project?.project_id, 'verify-installed');
          if (initJson?.project?.created_at) {
            assert.equal(json.project?.created_at, initJson.project.created_at);
          }
          const card = readCardViaShim(shimPath, workspace, 'local shim read after repeat init');
          assert.equal(card.version, 1);
          assert.equal(card.body, BODY_V1);
          return 'card v1 preserved';
        });

        await check('repeated init leaves a meaningful convention readable by a new process', () => {
          const saveRes = runNode(
            [
              shimPath,
              'save',
              '--key',
              CONVENTION_KEY,
              '--category',
              'concept',
              '--domain',
              'verify',
              '--title',
              CONVENTION_TITLE,
              '--summary',
              CONVENTION_SUMMARY,
              '--body',
              CONVENTION_BODY,
              '--expected-version',
              '0',
              '--json',
            ],
            { cwd: workspace, label: 'save meaningful convention' },
          );
          const saveJson = parseJsonOutput(saveRes, 'save meaningful convention');
          assert.equal(saveJson.ok, true, 'convention save did not return ok=true');
          assert.equal(saveJson.card?.key, CONVENTION_KEY);
          assert.equal(saveJson.card?.version, 1);

          const repeatRes = runNode([cliPath, 'init', '--workspace', workspace, '--json'], {
            cwd: tempRoot,
            label: 'repeat init after convention',
          });
          const repeatJson = parseJsonOutput(repeatRes, 'repeat init after convention');
          assert.equal(repeatJson.ok, true, 'repeat init after convention did not return ok=true');
          assert.equal(repeatJson.project?.project_id, 'verify-installed');

          const readRes = runNode([shimPath, 'read', CONVENTION_KEY, '--json'], {
            cwd: tempRoot,
            label: 'read convention in new process',
          });
          const readJson = parseJsonOutput(readRes, 'read convention in new process');
          assert.equal(readJson.ok, true, 'convention read did not return ok=true');
          assert.equal(readJson.cards?.length, 1, 'expected exactly one convention card');
          const card = readJson.cards[0];
          assert.equal(card.key, CONVENTION_KEY);
          assert.equal(card.category, 'concept');
          assert.equal(card.title, CONVENTION_TITLE);
          assert.equal(card.summary, CONVENTION_SUMMARY);
          assert.equal(card.body, CONVENTION_BODY);
          return 'meaningful convention preserved across init and readable by a new process';
        });

        await check('stale expectedVersion write is rejected', () => {
          const updateRes = runNode(cardSaveArgs(shimPath, BODY_V2, 1), {
            cwd: workspace,
            label: 'local shim update',
          });
          const updateJson = parseJsonOutput(updateRes, 'local shim update');
          assert.equal(updateJson.ok, true);
          assert.equal(updateJson.card?.version, 2);

          const staleRes = runNode(cardSaveArgs(shimPath, BODY_STALE, 1), {
            cwd: workspace,
            expectedStatus: 1,
            label: 'stale expectedVersion save',
          });
          const staleJson = parseJsonOutput(staleRes, 'stale expectedVersion save');
          assert.equal(staleJson.ok, false);
          assert.equal(staleJson.code, 'VERSION_CONFLICT');
          assert.equal(staleJson.current_version, 2);

          const card = readCardViaShim(shimPath, workspace, 'local shim read after stale write');
          assert.equal(card.version, 2);
          assert.equal(card.body, BODY_V2);
          assert.equal(card.body.includes(CARD_MARKER_STALE), false);
          return 'VERSION_CONFLICT current_version=2';
        });

        await check('doctor --json is redacted, contract-shaped, read-only, and safe when uninitialized', () => {
          const token = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
          const envCanary = `VERIFY_INSTALLED_DOCTOR_ENV_${token}`;
          const doctorRes = runNode([cliPath, 'doctor', '--workspace', workspace, '--json'], {
            cwd: tempRoot,
            label: 'installed CLI doctor',
            env: { VERIFY_INSTALLED_DOCTOR_CANARY: envCanary },
          });
          const doctor = parseJsonOutput(doctorRes, 'installed CLI doctor');
          assertDoctorContract(doctor, {
            initialized: true,
            projectEngineVersion: EXPECTED_ENGINE_VERSION,
            schemaVersion: 3,
          });
          assert.equal(doctor.version, installedPkg.version);
          assert.equal(doctor.handoff, 'present');
          const combined = `${doctorRes.stdout}\n${doctorRes.stderr}`;
          for (const secret of [
            workspace,
            tempRoot,
            path.basename(workspace),
            'verify-installed',
            'Installed package verification',
            'verify:Verification',
            BODY_V1,
            BODY_V2,
            CARD_MARKER_V1,
            CARD_MARKER_V2,
            CONVENTION_TITLE,
            CONVENTION_SUMMARY,
            CONVENTION_BODY,
            CONVENTION_KEY,
            'VERIFY_INSTALLED_DOCTOR_CANARY',
            envCanary,
            '.lavatory',
          ]) {
            assert.equal(combined.includes(secret), false, `doctor output leaked ${secret}`);
          }

          const shimDoctorRes = runNode(
            [shimPath, 'doctor', '--workspace', workspace, '--json'],
            {
              cwd: tempRoot,
              label: 'project shim doctor',
              env: { VERIFY_INSTALLED_DOCTOR_CANARY: envCanary },
            },
          );
          const shimDoctor = parseJsonOutput(shimDoctorRes, 'project shim doctor');
          assertDoctorContract(shimDoctor, {
            initialized: true,
            projectEngineVersion: EXPECTED_ENGINE_VERSION,
            schemaVersion: 3,
          });
          assert.equal(shimDoctor.handoff, 'present');
          const shimCombined = `${shimDoctorRes.stdout}\n${shimDoctorRes.stderr}`;
          assert.equal(shimCombined.includes(envCanary), false);
          assert.equal(shimCombined.includes(workspace), false);
          assert.equal(shimCombined.includes(CONVENTION_BODY), false);

          const uninitDir = path.join(tempRoot, '未初始化 doctor 路径');
          fs.mkdirSync(uninitDir, { recursive: true });
          const beforeEntries = fs.readdirSync(uninitDir).sort();
          const uninitRes = runNode([cliPath, 'doctor', '--workspace', uninitDir, '--json'], {
            cwd: tempRoot,
            label: 'installed CLI doctor uninitialized',
            env: { VERIFY_INSTALLED_DOCTOR_CANARY: envCanary },
          });
          const uninit = parseJsonOutput(uninitRes, 'installed CLI doctor uninitialized');
          assertDoctorContract(uninit, {
            initialized: false,
            projectEngineVersion: null,
            schemaVersion: null,
          });
          assert.equal(uninit.handoff, 'missing');
          const uninitCombined = `${uninitRes.stdout}\n${uninitRes.stderr}`;
          for (const secret of [
            uninitDir,
            path.basename(uninitDir),
            envCanary,
            'VERIFY_INSTALLED_DOCTOR_CANARY',
            '.lavatory',
          ]) {
            assert.equal(uninitCombined.includes(secret), false, `uninitialized doctor output leaked ${secret}`);
          }
          assert.equal(fs.existsSync(path.join(uninitDir, '.lavatory')), false);
          assert.deepEqual(fs.readdirSync(uninitDir).sort(), beforeEntries);
          return 'fixed keys, redacted, uninitialized read-only';
        });

        await check('shim applies UTF-8 BOM stdin/file payloads under a unicode space path', () => {
          const bomWorkspace = path.join(tempRoot, '中文 空格 BOM 项目');
          const initRes = runNode(
            [
              cliPath,
              'init',
              '--workspace',
              bomWorkspace,
              '--project',
              'verify-bom',
              '--summary',
              'BOM 中文 路径 验证',
              '--domain',
              'core:Core logic',
              '--json',
            ],
            { cwd: tempRoot, label: 'init BOM workspace' },
          );
          const initJson = parseJsonOutput(initRes, 'init BOM workspace');
          assert.equal(initJson.ok, true, 'BOM workspace init did not return ok=true');

          const bomShim = path.join(bomWorkspace, '.lavatory', 'tools', 'lav.mjs');
          const stdinPayload = {
            focus: {
              summary: 'BOM stdin 焦点',
              next_steps: ['确认 BOM 已剥离'],
            },
            cards: [
              {
                key: 'bom-stdin-card',
                category: 'note',
                domain: 'core',
                title: 'BOM Stdin Card',
                summary: 'Payload arrives via stdin with UTF-8 BOM',
                body: 'BOM_STDIN_BODY 中文正文',
              },
            ],
          };
          const stdinRes = runNode([bomShim, 'apply', '--stdin', '--json'], {
            cwd: bomWorkspace,
            input: `\uFEFF${JSON.stringify(stdinPayload)}`,
            label: 'BOM stdin apply',
          });
          const stdinJson = parseJsonOutput(stdinRes, 'BOM stdin apply');
          assert.equal(stdinJson.ok, true, 'BOM stdin apply did not return ok=true');
          assert.equal(stdinJson.saved?.length, 1);
          assert.equal(stdinJson.focus?.version, 1);

          const filePayload = {
            cards: [
              {
                key: 'bom-file-card',
                category: 'decision',
                domain: 'core',
                title: 'BOM File Card',
                summary: 'Payload arrives via file with UTF-8 BOM',
                body: 'BOM_FILE_BODY 中文文件正文',
              },
            ],
          };
          const bomFileName = '载荷 BOM 文件.json';
          fs.writeFileSync(
            path.join(bomWorkspace, bomFileName),
            Buffer.concat([
              Buffer.from([0xef, 0xbb, 0xbf]),
              Buffer.from(JSON.stringify(filePayload), 'utf8'),
            ]),
          );
          const fileRes = runNode([bomShim, 'apply', '--file', bomFileName, '--json'], {
            cwd: bomWorkspace,
            label: 'BOM file apply',
          });
          const fileJson = parseJsonOutput(fileRes, 'BOM file apply');
          assert.equal(fileJson.ok, true, 'BOM file apply did not return ok=true');
          assert.equal(fileJson.saved?.length, 1);

          const mapRes = runNode([bomShim, 'map', '--json'], {
            cwd: tempRoot,
            label: 'BOM map in new process',
          });
          const mapJson = parseJsonOutput(mapRes, 'BOM map in new process');
          assert.equal(mapJson.ok, true);
          assert.equal(mapJson.focus?.summary, 'BOM stdin 焦点');
          assert.ok(mapJson.cards?.some((card) => card.key === 'bom-stdin-card'));
          assert.ok(mapJson.cards?.some((card) => card.key === 'bom-file-card'));

          const readRes = runNode([bomShim, 'read', 'bom-file-card', '--json'], {
            cwd: tempRoot,
            label: 'BOM read in new process',
          });
          const readJson = parseJsonOutput(readRes, 'BOM read in new process');
          assert.equal(readJson.ok, true);
          assert.equal(readJson.cards?.length, 1);
          assert.match(readJson.cards[0].body, /BOM_FILE_BODY 中文文件正文/);
          return 'BOM stdin+file under unicode space path';
        });

        await check('installed CLI features --json returns ok=true and action=list', () => {
          const res = runNode([cliPath, 'features', '--json'], {
            cwd: workspace,
            label: 'installed CLI features --json',
          });
          const json = parseJsonOutput(res, 'installed CLI features --json');
          assert.equal(json.ok, true, 'features --json did not return ok=true');
          assert.equal(json.action, 'list', 'features --json action must be list');
          return 'ok=true, action=list';
        });

        await check(
          'default no-mode MCP stdio exposes 3 read-only tools and reads card',
          async () => {
            await verifyMcpReadonlySession({
              installedRoot,
              launcherPath,
              cwd: workspace,
            });
            return '3 readonly tools, card read, process closed';
          },
        );

        await check(
          'AGY --mode readonly --client-root resolves workspace via single root and reads card',
          async () => {
            assert.notEqual(path.resolve(tempRoot), path.resolve(workspace));
            await verifyMcpReadonlySession({
              installedRoot,
              launcherPath,
              args: ['--mode', 'readonly', '--client-root'],
              cwd: tempRoot,
              roots: [{ uri: pathToFileURL(workspace).href }],
              labelPrefix: 'MCP client-root',
              clientName: 'verify-installed-client-root',
            });
            return 'client-root listRoots=1, 3 readonly tools, card read, process closed';
          },
        );
      }

      const jotWorkspace = path.join(tempRoot, 'jot-dedup-workspace');
      let jotFirstKey = null;
      let jotFirstSummary = null;
      await check('installed CLI jot deduplicates repeated short Chinese notes via show --json', () => {
        const jotText = '安装后中文记录去重验证';
        const callCliJson = (args, label, cwd = jotWorkspace) => {
          const json = parseJsonOutput(
            runNode([cliPath, ...args, '--workspace', jotWorkspace, '--json'], { cwd, label }),
            label,
          );
          assert.equal(json.ok, true, `${label} did not return ok=true`);
          return json;
        };
        const assertJot = (json, expectedDup, label) => {
          assert.equal(json.duplicate, expectedDup, `${label} duplicate must be ${expectedDup}`);
          assert.equal(typeof json.card?.key, 'string', `${label} card.key must be a string`);
          assert.ok(json.card.key.length > 0, `${label} card.key must be non-empty`);
          assert.equal(json.card.version, 1, `${label} card.version must be 1`);
          return json.card.key;
        };

        callCliJson(
          ['init', '--project', 'verify-jot-dedup', '--summary', 'Installed package jot dedup verification'],
          'installed jot init',
          tempRoot,
        );
        const firstKey = assertJot(callCliJson(['jot', jotText], 'installed CLI jot (first)'), false, 'first jot');
        const secondKey = assertJot(callCliJson(['jot', jotText], 'installed CLI jot (duplicate)'), true, 'duplicate jot');
        assert.equal(secondKey, firstKey, 'duplicate jot card.key must match first jot card.key');

        const showJson = callCliJson(['show'], 'installed CLI show --json after duplicate jot');
        assert.ok(Array.isArray(showJson.cards), 'show --json cards must be an array');
        assert.equal(showJson.cards.length, 1, `expected 1 card after duplicate jot, got ${showJson.cards.length}`);
        assert.equal(showJson.counts?.active, 1, `expected counts.active=1, got ${showJson.counts?.active}`);
        const card = showJson.cards[0];
        assert.equal(card.key, firstKey, 'show --json card.key must match jot card.key');
        assert.equal(card.version, 1, 'show --json card.version must be 1');
        assert.equal(card.summary, jotText, 'show --json card.summary must match jot text');
        jotFirstKey = firstKey;
        jotFirstSummary = jotText;
        return `1 card, key=${firstKey}, active=1, duplicate=false->true, v1`;
      });

      if (jotFirstKey) {
        let jotDomain = null;
        let jotUpdatedBody = null;
        await check('installed CLI read KEY --json matches show and detects stale v1 snapshot after v2 update', () => {
          const callCliJson = (args, label) => {
            const json = parseJsonOutput(
              runNode([cliPath, ...args, '--workspace', jotWorkspace, '--json'], { cwd: tempRoot, label }),
              label,
            );
            assert.equal(json.ok, true, `${label} did not return ok=true`);
            return json;
          };

          const readV1 = callCliJson(['read', jotFirstKey], 'installed CLI read v1');
          assert.ok(Array.isArray(readV1.cards), 'read v1 cards must be an array');
          assert.equal(readV1.cards.length, 1, `expected 1 card from read v1, got ${readV1.cards.length}`);
          const cardV1 = readV1.cards[0];
          assert.equal(cardV1.key, jotFirstKey, 'read v1 card.key must match jot key');
          assert.equal(cardV1.version, 1, 'read v1 card.version must be 1');
          assert.equal(cardV1.status, 'active', 'read v1 card.status must be active');

          const showV1 = callCliJson(['show'], 'installed CLI show v1 compare');
          assert.equal(showV1.cards?.length, 1, 'show v1 must contain 1 card');
          assert.equal(showV1.cards[0].key, cardV1.key, 'show v1 key must match read v1 key');
          assert.equal(showV1.cards[0].version, cardV1.version, 'show v1 version must match read v1 version');
          assert.equal(showV1.cards[0].summary, jotFirstSummary, 'show v1 summary must match jot text');

          const updatedSummary = '安装后中文记录已更新至v2';
          const updatedBody = 'VERIFY_INSTALLED_JOT_UPDATED_V2';
          const domain = cardV1.domain || 'global';
          const savedV2 = callCliJson(
            [
              'save',
              '--key',
              jotFirstKey,
              '--category',
              'note',
              '--domain',
              domain,
              '--title',
              cardV1.title || 'Jot Verification Note',
              '--summary',
              updatedSummary,
              '--body',
              updatedBody,
              '--expected-version',
              '1',
            ],
            'installed CLI save jot card to v2',
          );
          assert.equal(savedV2.card?.key, jotFirstKey, 'save v2 card.key must match jot key');
          assert.equal(savedV2.card?.version, 2, 'save v2 card.version must be 2');
          assert.equal(savedV2.card?.status, 'active', 'save v2 card.status must be active');

          const readV2 = callCliJson(['read', jotFirstKey], 'installed CLI read v2');
          assert.ok(Array.isArray(readV2.cards), 'read v2 cards must be an array');
          assert.equal(readV2.cards.length, 1, `expected 1 card from read v2, got ${readV2.cards.length}`);
          const cardV2 = readV2.cards[0];
          assert.equal(cardV2.key, jotFirstKey, 'read v2 card.key must match jot key');
          assert.equal(cardV2.version, 2, 'read v2 card.version must be 2');
          assert.equal(cardV2.status, 'active', 'read v2 card.status must be active');
          assert.notEqual(cardV2.version, cardV1.version, 'v1 snapshot must be stale after v2 update');
          assert.equal(cardV2.summary, updatedSummary, 'read v2 summary must reflect update');
          assert.equal(cardV2.body, updatedBody, 'read v2 body must reflect update');

          const showV2 = callCliJson(['show'], 'installed CLI show v2 after update');
          assert.equal(showV2.cards?.length, 1, `expected no duplicates after v2 update, got ${showV2.cards?.length}`);
          assert.equal(showV2.counts?.active, 1, `expected counts.active=1 after v2 update, got ${showV2.counts?.active}`);
          assert.equal(showV2.cards[0].key, jotFirstKey, 'show v2 key must match jot key');
          assert.equal(showV2.cards[0].version, 2, 'show v2 version must be 2');
          assert.equal(showV2.cards[0].summary, updatedSummary, 'show v2 summary must reflect update');
          jotDomain = domain;
          jotUpdatedBody = updatedBody;
          return `read/show aligned v1->v2, status=active, key=${jotFirstKey}, no duplicates`;
        });

        if (jotUpdatedBody && jotDomain) {
          await check('installed CLI show --html after v2 update renders domain distribution, verify command, v2, and redacts body', () => {
            const htmlRes = runNode(
              [cliPath, 'show', '--html', '--workspace', jotWorkspace],
              { cwd: tempRoot, label: 'installed CLI show --html after v2 update' },
            );
            const html = htmlRes.stdout;
            assert.match(html, /^<!doctype html>/i, 'show --html must emit an HTML document');
            assert.ok(html.includes('class="domain-panel"'), 'show --html missing domain-panel section');
            assert.ok(html.includes('领域分布'), 'show --html missing 领域分布 title');
            assert.ok(
              html.includes(`<td class="domain-col-name">${jotDomain}</td>`),
              `show --html missing domain ${jotDomain} in domain distribution table`,
            );
            const verifyCmd = `lavatory read ${jotFirstKey}`;
            assert.ok(html.includes(`<code>${verifyCmd}</code>`), `show --html missing verify command: ${verifyCmd}`);
            assert.ok(html.includes('<code>status=active</code>'), 'show --html missing status=active verify hint');
            assert.ok(html.includes('<code>v2</code>'), 'show --html missing v2 in verify hint');
            assert.ok(html.includes('<span class="meta-version">v2</span>'), 'show --html missing v2 in card metadata');
            assert.equal(html.includes(jotUpdatedBody), false, `show --html leaked card body marker ${jotUpdatedBody}`);
            assert.equal(
              htmlRes.stderr.includes(jotUpdatedBody),
              false,
              `show --html stderr leaked card body marker ${jotUpdatedBody}`,
            );
            return `html domain=${jotDomain}, verify=${verifyCmd}, v2, body marker redacted`;
          });
        }
      }
    } else if (!cliPath || !launcherPath) {
      await check('functional checks require installed bin entries', () => {
        throw new Error('installed bin entries are unavailable');
      });
    }
  } finally {
    if (tempRoot) {
      let cleaned = true;
      let cleanupDetail = tempRoot;
      try {
        fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch (err) {
        cleaned = false;
        cleanupDetail = messageOf(err);
      }
      report('remove script-owned temp directory', cleaned, cleanupDetail);
    }
  }

  finish();
}

main().catch((err) => {
  console.error(`FAIL verification aborted — ${messageOf(err)}`);
  process.exitCode = 1;
});
