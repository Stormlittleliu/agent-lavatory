import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildOpenCommand, isPathInside, openHtmlReport, resolveSafeTempRoot } from '../../src/cli/show-open.mjs';
import { renderTerminal, runShow } from '../../src/cli/show.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..', '..');
const CLI_PATH = path.resolve(REPO_ROOT, 'src', 'cli', 'cli.mjs');

function makeReport(overrides = {}) {
  return {
    ok: true,
    project: 'secret-project-slug',
    package_version: '0.4.1',
    counts: { active: 1, archived: 0, superseded: 0, updated: 0, decisions: 1 },
    hints: [
      {
        kind: 'missing_file',
        key: 'secret-card-key',
        recorded: './src/missing.ts',
        current: 'missing',
      },
    ],
    cards: [
      {
        key: 'secret-card-key',
        title: 'SecretCardTitle',
        category: 'decision',
        version: 1,
        summary: 'Refs `./src/missing.ts`',
        review_needed: true,
      },
    ],
    ...overrides,
  };
}

function makeMockSpawn({ mode = 'stay-open', exitCode = 0, errorMessage = 'ENOENT' } = {}) {
  const calls = [];
  const spawnFn = (command, args, options) => {
    calls.push({ command, args, options });
    if (mode === 'throw') {
      throw new Error(errorMessage);
    }
    const child = new EventEmitter();
    child.unrefCalled = false;
    child.unref = () => {
      child.unrefCalled = true;
    };
    if (mode === 'error') {
      queueMicrotask(() => child.emit('error', new Error(errorMessage)));
    } else if (mode === 'exit') {
      queueMicrotask(() => child.emit('exit', exitCode, null));
    }
    return child;
  };
  return { spawnFn, calls };
}

function runCli(args, { cwd = REPO_ROOT } = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

const EXPECTED_WIN_RUNDLL32 = path.win32.join(
  process.env.SystemRoot || process.env.SYSTEMROOT || process.env.windir || 'C:\\Windows',
  'System32',
  'rundll32.exe',
);

test('buildOpenCommand & openHtmlReport support win32, darwin, and linux without shell', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-open-test-'));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-ws-test-'));
  t.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  const expected = [
    { platform: 'win32', command: EXPECTED_WIN_RUNDLL32, argsPrefix: ['url.dll,FileProtocolHandler'] },
    { platform: 'darwin', command: 'open', argsPrefix: [] },
    { platform: 'linux', command: 'xdg-open', argsPrefix: [] },
  ];

  const report = makeReport();
  for (const item of expected) {
    const { spawnFn, calls } = makeMockSpawn({ mode: 'stay-open' });
    const res = await openHtmlReport(report, {
      workspace,
      tempRoot,
      platform: item.platform,
      spawnFn,
      graceMs: 10,
    });

    assert.equal(res.ok, true, `${item.platform} should succeed: ${res.error || ''}`);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, item.command);
    assert.deepEqual(calls[0].args, [...item.argsPrefix, res.filePath]);
    assert.equal(calls[0].options.shell, false);
    assert.equal(calls[0].options.detached, true);
    assert.equal(calls[0].options.cwd, path.dirname(res.filePath));
    assert.notEqual(calls[0].options.cwd, REPO_ROOT);
    assert.notEqual(calls[0].options.cwd, workspace);
    assert.equal(fs.existsSync(res.filePath), true);
    const html = fs.readFileSync(res.filePath, 'utf8');
    assert.match(html, /<!doctype html>/i);
    assert.match(html, /SecretCardTitle/);
  }

  const customEnvCmd = buildOpenCommand('C:\\temp\\report.html', 'win32', {
    env: { SystemRoot: 'D:\\Win' },
  });
  assert.equal(customEnvCmd.ok, true);
  assert.equal(customEnvCmd.command, 'D:\\Win\\System32\\rundll32.exe');
});

test('openHtmlReport keeps path free of card metadata, enforces private permissions, and preserves old files', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-open-sec-'));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-ws-sec-'));
  t.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  const report = makeReport();
  const { spawnFn } = makeMockSpawn({ mode: 'exit', exitCode: 0 });
  const first = await openHtmlReport(report, {
    workspace,
    tempRoot,
    platform: 'linux',
    spawnFn,
    graceMs: 10,
  });
  const second = await openHtmlReport(report, {
    workspace,
    tempRoot,
    platform: 'linux',
    spawnFn,
    graceMs: 10,
  });

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.notEqual(first.filePath, second.filePath);
  assert.equal(fs.existsSync(first.filePath), true, 'old report file must not be deleted');
  assert.equal(fs.existsSync(second.filePath), true);

  for (const filePath of [first.filePath, second.filePath]) {
    assert.equal(path.basename(filePath), 'report.html');
    const rel = path.relative(tempRoot, filePath);
    assert.equal(rel.includes('secret-card-key'), false);
    assert.equal(rel.includes('SecretCardTitle'), false);
    assert.equal(rel.includes('secret-project-slug'), false);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.dirname(filePath)).mode & 0o777, 0o700);
      assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
    }
  }
});

test('isPathInside treats ..notes subdirectories as inside and only rejects exact .. or ..+sep escapes', () => {
  const parent = path.resolve(os.tmpdir(), 'lav-parent-dir');
  assert.equal(isPathInside(parent, parent), true);
  assert.equal(isPathInside(path.join(parent, '..notes'), parent), true);
  assert.equal(isPathInside(path.join(parent, '..notes', 'nested'), parent), true);
  assert.equal(isPathInside(path.dirname(parent), parent), false);
  assert.equal(isPathInside(path.join(path.dirname(parent), 'other'), parent), false);
});

test('resolveSafeTempRoot and openHtmlReport reject temp directories inside repo, workspace, other git repos, or .lavatory projects', async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-ws-inside-'));
  const nestedTemp = path.join(workspace, 'tmp-inside');
  fs.mkdirSync(nestedTemp, { recursive: true });

  const otherGitRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-other-git-'));
  const otherGitSub = path.join(otherGitRepo, 'a', 'b');
  fs.mkdirSync(path.join(otherGitRepo, '.git'), { recursive: true });
  fs.mkdirSync(otherGitSub, { recursive: true });

  const nonGitLavatory = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-nongit-'));
  const nonGitLavSub = path.join(nonGitLavatory, 'nested', 'tmp');
  fs.mkdirSync(path.join(nonGitLavatory, '.lavatory'), { recursive: true });
  fs.mkdirSync(nonGitLavSub, { recursive: true });

  const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-link-test-'));
  const junctionPath = path.join(linkDir, 'alias-to-git');
  fs.symlinkSync(otherGitSub, junctionPath, process.platform === 'win32' ? 'junction' : 'dir');

  t.after(() => {
    fs.rmSync(linkDir, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(otherGitRepo, { recursive: true, force: true });
    fs.rmSync(nonGitLavatory, { recursive: true, force: true });
  });

  const { spawnFn, calls } = makeMockSpawn();
  const insideWs = await openHtmlReport(makeReport(), {
    workspace,
    tempRoot: nestedTemp,
    platform: 'win32',
    spawnFn,
    graceMs: 10,
  });
  assert.equal(insideWs.ok, false);
  assert.equal(insideWs.code, 'UNSAFE_TEMP_DIR');
  assert.equal(calls.length, 0);
  assert.equal(fs.readdirSync(nestedTemp).length, 0);

  const insideRepo = resolveSafeTempRoot({
    tempRoot: path.join(REPO_ROOT, 'src'),
    workspace,
  });
  assert.equal(insideRepo.ok, false);
  assert.equal(insideRepo.code, 'UNSAFE_TEMP_DIR');

  const insideOtherGit = resolveSafeTempRoot({
    tempRoot: otherGitSub,
    workspace,
  });
  assert.equal(insideOtherGit.ok, false);
  assert.equal(insideOtherGit.code, 'UNSAFE_TEMP_DIR');

  const insideNonGitLav = resolveSafeTempRoot({
    tempRoot: nonGitLavSub,
    workspace,
  });
  assert.equal(insideNonGitLav.ok, false);
  assert.equal(insideNonGitLav.code, 'UNSAFE_TEMP_DIR');

  const viaAlias = resolveSafeTempRoot({
    tempRoot: junctionPath,
    workspace,
  });
  assert.equal(viaAlias.ok, false);
  assert.equal(viaAlias.code, 'UNSAFE_TEMP_DIR');
});

test('openHtmlReport returns fallback filePath on spawn error, non-zero exit, throw, or unsupported platform', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-open-fail-'));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-ws-fail-'));
  t.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  const report = makeReport();
  const cases = [
    { name: 'error event', platform: 'linux', mock: { mode: 'error', errorMessage: 'spawn xdg-open ENOENT' }, code: 'OPEN_FAILED' },
    { name: 'non-zero exit', platform: 'darwin', mock: { mode: 'exit', exitCode: 2 }, code: 'OPEN_FAILED' },
    { name: 'sync throw', platform: 'win32', mock: { mode: 'throw', errorMessage: 'boom' }, code: 'OPEN_FAILED' },
    { name: 'unsupported platform', platform: 'freebsd', mock: { mode: 'stay-open' }, code: 'UNSUPPORTED_PLATFORM' },
  ];

  for (const c of cases) {
    const { spawnFn } = makeMockSpawn(c.mock);
    const res = await openHtmlReport(report, {
      workspace,
      tempRoot,
      platform: c.platform,
      spawnFn,
      graceMs: 10,
    });
    assert.equal(res.ok, false, `${c.name} should fail`);
    assert.equal(res.code, c.code);
    assert.ok(res.filePath, `${c.name} should return fallback filePath`);
    assert.equal(res.error.includes(res.filePath), true, `${c.name} error should include fallback path`);
    assert.equal(fs.existsSync(res.filePath), true, `${c.name} should keep generated html file`);
  }

  const directCmd = buildOpenCommand('/tmp/report.html', 'aix');
  assert.equal(directCmd.ok, false);
  assert.equal(directCmd.code, 'UNSUPPORTED_PLATFORM');
});

test('show --open rejects conflicting flags and unexpected values, and --help documents --open', () => {
  const helpRes = runCli(['show', '--help']);
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /--open/);

  const conflictCases = [
    ['show', '--json', '--open'],
    ['show', '--open', '--json'],
    ['show', '--html', '--open'],
    ['show', '--open', '--html'],
    ['show', '--open', '--open'],
    ['show', '--open=1'],
  ];

  for (const args of conflictCases) {
    const res = runCli(args);
    assert.notEqual(res.status, 0, `${args.join(' ')} must fail`);
    if (args.includes('--json')) {
      const payload = JSON.parse(res.stdout);
      assert.equal(payload.ok, false);
      assert.equal(payload.code, 'INVALID_INPUT');
    } else {
      assert.match(res.stderr, /INVALID_INPUT/);
    }
  }
});

test('renderTerminal formats missing_file hints and runShow --open uses injected launcher', async (t) => {
  const terminal = renderTerminal(makeReport());
  assert.match(terminal, /缺失文件 \[secret-card-key\] \.\/src\/missing\.ts \(missing\)/);

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-runshow-ws-'));
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-runshow-tmp-'));
  t.after(() => {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const initRes = runCli(['init', '--workspace', ws, '--project', 'open-cli-test']);
  assert.equal(initRes.status, 0, initRes.stderr || initRes.stdout);

  let stdout = '';
  let stderr = '';
  const io = {
    stdout: { write: (chunk) => { stdout += String(chunk); return true; } },
    stderr: { write: (chunk) => { stderr += String(chunk); return true; } },
  };

  const okMock = makeMockSpawn({ mode: 'stay-open' });
  const exitOk = await runShow(['--workspace', ws, '--open'], {
    ...io,
    openOptions: { tempRoot, platform: 'win32', spawnFn: okMock.spawnFn, graceMs: 10 },
  });
  assert.equal(exitOk, 0);
  assert.equal(stderr, '');
  assert.match(stdout, /report\.html/);
  assert.equal(okMock.calls.length, 1);
  assert.equal(okMock.calls[0].command, EXPECTED_WIN_RUNDLL32);
  assert.notEqual(okMock.calls[0].options.cwd, ws);
  assert.notEqual(okMock.calls[0].options.cwd, REPO_ROOT);

  stdout = '';
  stderr = '';
  const failMock = makeMockSpawn({ mode: 'error', errorMessage: 'no browser' });
  const exitFail = await runShow(['--workspace', ws, '--open'], {
    ...io,
    openOptions: { tempRoot, platform: 'linux', spawnFn: failMock.spawnFn, graceMs: 10 },
  });
  assert.equal(exitFail, 1);
  assert.match(stderr, /OPEN_FAILED/);
  assert.match(stderr, /report\.html/);
});
