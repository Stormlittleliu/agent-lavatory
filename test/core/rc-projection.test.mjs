import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  initWorkspace,
  setFocus,
  applyBatch,
  readMap,
  readCards,
} from '../../src/core/lav-engine.mjs';

const CLI_PATH = fileURLToPath(new URL('../../src/cli/cli.mjs', import.meta.url));
const ENGINE_PATH = fileURLToPath(new URL('../../src/core/lav-engine.mjs', import.meta.url));

function makeTempDir(prefix = 'lav-rc-projection-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function runNode(script, args, { cwd, input, env, preload } = {}) {
  const fullArgs = [];
  if (preload) fullArgs.push('--import', pathToFileURL(preload).href);
  fullArgs.push(script, ...args);
  const proc = spawnSync(process.execPath, fullArgs, {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 20000,
    env: env ? { ...process.env, ...env } : process.env,
  });
  return {
    status: proc.status,
    stdout: proc.stdout || '',
    stderr: proc.stderr || '',
    error: proc.error,
  };
}

function runCli(workspace, args, { input, env, preload, json = true } = {}) {
  const fullArgs = [...args, '--workspace', workspace];
  if (json) fullArgs.push('--json');
  const proc = runNode(CLI_PATH, fullArgs, { cwd: workspace, input, env, preload });
  return { ...proc, json: tryParseJson(proc.stdout) };
}

function runCliAsync(workspace, args, { env, preload } = {}) {
  return new Promise((resolve) => {
    const fullArgs = [];
    if (preload) fullArgs.push('--import', pathToFileURL(preload).href);
    fullArgs.push(CLI_PATH, ...args, '--workspace', workspace, '--json');
    const child = spawn(process.execPath, fullArgs, {
      cwd: workspace,
      env: env ? { ...process.env, ...env } : process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 20000);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr, error, timedOut, json: null });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({
        status,
        stdout,
        stderr,
        error: undefined,
        timedOut,
        json: tryParseJson(stdout),
      });
    });
  });
}

function getCard(workspace, key) {
  const res = readCards({ workspace, keys: [key], full: true });
  assert.equal(res.ok, true, `readCards(${key}) failed: ${res.code || ''} ${res.message || ''}`);
  return res.cards[0];
}

function getFocus(workspace) {
  const map = readMap({ workspace });
  assert.equal(map.ok, true, `readMap failed: ${map.code || ''} ${map.message || ''}`);
  return map.focus;
}

function assertCommittedWarning(run, label) {
  assert.equal(run.error, undefined, `${label} must not time out`);
  assert.equal(run.status, 0, `${label}: ${run.stderr || run.stdout}`);
  assert.equal(run.json?.ok, true, `${label} ok`);
  assert.equal(run.json?.committed, true, `${label} committed`);
  assert.equal(run.json?.projection_warning, 'HANDOFF_REFRESH_FAILED', `${label} projection_warning`);
}

function assertRetryConflict(run, label) {
  assert.equal(run.status, 1, `${label}: ${run.stderr || run.stdout}`);
  assert.equal(run.json?.ok, false, `${label} retry ok`);
  assert.equal(run.json?.code, 'VERSION_CONFLICT', `${label} retry conflict`);
}

function breakHandoff(workspace) {
  const handoffPath = path.join(workspace, '.lavatory', 'HANDOFF.md');
  fs.rmSync(handoffPath, { recursive: true, force: true });
  fs.mkdirSync(handoffPath);
  fs.writeFileSync(path.join(handoffPath, 'blocker.txt'), 'not a file\n', 'utf8');
  assert.equal(fs.statSync(handoffPath).isDirectory(), true);
  return handoffPath;
}

async function waitForFileAsync(filePath, timeoutMs = 15000) {
  const started = Date.now();
  while (!fs.existsSync(filePath)) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Timed out waiting for coordination file ${path.basename(filePath)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function waitOrTimeout(promise, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(false);
    }, timeoutMs);
    promise.then(
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(true);
      },
    );
  });
}

// Child-side fs fault/slow injection for deterministic projection interleavings.
// All synchronization uses marker files, never fixed long sleeps.
function writePreload(controlDir) {
  const preloadPath = path.join(controlDir, 'preload.mjs');
  const source = [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const sleeper = new Int32Array(new SharedArrayBuffer(4));',
    'function waitForFileSync(file, timeoutMs) {',
    '  const started = Date.now();',
    '  while (!fs.existsSync(file)) {',
    "    if (Date.now() - started > timeoutMs) throw new Error('preload timeout waiting for ' + path.basename(file));",
    '    Atomics.wait(sleeper, 0, 0, 10);',
    '  }',
    '}',
    "const mode = process.env.LAV_RC_MODE;",
    "if (mode === 'wait-go') {",
    '  const engineUrl = process.env.LAV_RC_ENGINE_URL;',
    '  if (engineUrl) await import(engineUrl);',
    '  waitForFileSync(process.env.LAV_RC_GO, 20000);',
    "} else if (mode === 'slow') {",
    '  const ws = path.resolve(process.env.LAV_RC_WS);',
    "  const lavDir = path.join(ws, '.lavatory');",
    '  const origWriteFileSync = fs.writeFileSync;',
    '  let paused = false;',
    '  function isProjectionPath(target) {',
    "    if (!target || typeof target !== 'string') return false;",
    '    const full = path.resolve(target);',
    '    const rel = path.relative(lavDir, full);',
    "    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;",
    "    const norm = rel.replace(/\\\\/g, '/');",
    "    if (norm === '.internal' || norm.startsWith('.internal/')) return false;",
    '    if (/lock/i.test(norm)) return false;',
    "    return /HANDOFF/i.test(norm) || norm.startsWith('views/') || /(?:^|\\/)\\.[^/]+\\.(?:tmp|part|new)/i.test(norm);",
    '  }',
    '  fs.writeFileSync = function (target, data, ...rest) {',
    '    if (!paused && isProjectionPath(target)) {',
    '      paused = true;',
    "      origWriteFileSync.call(fs, process.env.LAV_RC_READY, JSON.stringify({ pid: process.pid, target: String(target) }) + '\\n');",
    '      waitForFileSync(process.env.LAV_RC_RELEASE, 20000);',
    '    }',
    '    return origWriteFileSync.call(fs, target, data, ...rest);',
    '  };',
    '  syncBuiltinESMExports();',
    "} else if (mode === 'fail-handoff') {",
    '  const targetPath = path.resolve(process.env.LAV_RC_FAIL_HANDOFF);',
    '  const fail = () => {',
    "    const err = new Error('injected HANDOFF entry replacement failure');",
    "    err.code = 'EIO';",
    '    throw err;',
    '  };',
    '  const origRenameSync = fs.renameSync;',
    '  fs.renameSync = function (src, dest) {',
    '    if (path.resolve(dest) === targetPath) fail();',
    '    return origRenameSync.call(fs, src, dest);',
    '  };',
    '  const origWriteFileSync = fs.writeFileSync;',
    '  fs.writeFileSync = function (target, data, ...rest) {',
    "    if (typeof target === 'string' && path.resolve(target) === targetPath) fail();",
    '    return origWriteFileSync.call(fs, target, data, ...rest);',
    '  };',
    '  syncBuiltinESMExports();',
    '}',
  ].join('\n');
  fs.writeFileSync(preloadPath, `${source}\n`, 'utf8');
  return preloadPath;
}

test('HANDOFF path as directory: ordinary writes and batch commit once with warning, text warns not to retry', () => {
  const dir = makeTempDir('lav-rc-handoff-failure-');
  try {
    const init = initWorkspace({ workspace: dir, projectId: 'rc-handoff-failure', domains: { core: 'Core' } });
    assert.equal(init.ok, true, init.message);
    assert.equal(setFocus({ workspace: dir, summary: 'projection baseline focus' }).ok, true);
    const seeded = applyBatch({
      workspace: dir,
      cards: [
        {
          key: 'proj-card',
          category: 'concept',
          domain: 'core',
          title: 'Projection Card',
          summary: 'projection original summary',
          body: 'alphaOriginalToken projection body',
          expectedVersion: 0,
        },
        {
          key: 'arch-card',
          category: 'note',
          domain: 'core',
          title: 'Archive Card',
          summary: 'archive original summary',
          body: 'archive original body',
          expectedVersion: 0,
        },
        {
          key: 'batch-old',
          category: 'decision',
          domain: 'core',
          title: 'Batch Old',
          summary: 'batch old summary',
          body: 'batch old body',
          expectedVersion: 0,
        },
      ],
    });
    assert.equal(seeded.ok, true, seeded.message);
    breakHandoff(dir);

    const focusRun = runCli(dir, ['focus', '--summary', 'projection focus committed']);
    assertCommittedWarning(focusRun, 'focus');
    assert.equal(focusRun.json?.card.version, 2);
    assert.equal(getFocus(dir).version, 2);
    assert.equal(getFocus(dir).summary, 'projection focus committed');

    const saveArgs = [
      'save', '--key', 'warn-card', '--category', 'decision', '--domain', 'core',
      '--title', 'Warning Card', '--summary', 'warning saved summary', '--body', 'warning saved body token',
    ];
    const saveRun = runCli(dir, saveArgs);
    assertCommittedWarning(saveRun, 'save');
    assert.equal(saveRun.json?.card.version, 1);
    assertRetryConflict(runCli(dir, saveArgs), 'save');
    assert.equal(getCard(dir, 'warn-card').version, 1);
    assert.equal(getCard(dir, 'warn-card').body, 'warning saved body token');

    const patchArgs = [
      'patch', '--key', 'proj-card', '--old', 'alphaOriginalToken', '--new', 'alphaPatchedToken',
      '--expected-version', '1',
    ];
    const patchRun = runCli(dir, patchArgs);
    assertCommittedWarning(patchRun, 'patch');
    assert.equal(patchRun.json?.card.version, 2);
    assertRetryConflict(runCli(dir, patchArgs), 'patch');
    const patched = getCard(dir, 'proj-card');
    assert.equal(patched.version, 2);
    assert.ok(patched.body.includes('alphaPatchedToken'));
    assert.ok(!patched.body.includes('alphaOriginalToken'));

    const archiveArgs = ['archive', '--key', 'arch-card', '--expected-version', '1'];
    const archiveRun = runCli(dir, archiveArgs);
    assertCommittedWarning(archiveRun, 'archive');
    assert.equal(archiveRun.json?.card.version, 2);
    assertRetryConflict(runCli(dir, archiveArgs), 'archive');
    const archived = getCard(dir, 'arch-card');
    assert.equal(archived.status, 'archived');
    assert.equal(archived.version, 2);

    const batchPayload = {
      focus: { summary: 'projection batch focus' },
      cards: [
        {
          key: 'batch-new',
          category: 'decision',
          domain: 'core',
          title: 'Batch New',
          summary: 'batch new summary',
          body: 'batch new body',
          expectedVersion: 0,
        },
      ],
      archive: [{ key: 'batch-old', expectedVersion: 1 }],
    };
    const batchRun = runCli(dir, ['apply', '--stdin'], { input: JSON.stringify(batchPayload) });
    assertCommittedWarning(batchRun, 'apply');
    assert.equal(batchRun.json?.focus.version, 3);
    assert.ok(batchRun.json?.saved.some((c) => c.key === 'batch-new' && c.version === 1));
    assert.ok(batchRun.json?.archived.some((c) => c.key === 'batch-old' && c.version === 2));
    assertRetryConflict(runCli(dir, ['apply', '--stdin'], { input: JSON.stringify(batchPayload) }), 'apply');
    assert.equal(getFocus(dir).version, 3);
    assert.equal(getFocus(dir).summary, 'projection batch focus');
    assert.equal(getCard(dir, 'batch-new').version, 1);
    assert.equal(getCard(dir, 'batch-old').status, 'archived');
    assert.equal(getCard(dir, 'batch-old').version, 2);

    const textRun = runCli(dir, ['focus', '--summary', 'projection text hint focus'], { json: false });
    assert.equal(textRun.error, undefined, 'text projection warning must not time out');
    assert.equal(textRun.status, 0, textRun.stderr || textRun.stdout);
    const text = `${textRun.stdout}\n${textRun.stderr}`;
    assert.match(text, /committed|已提交/i);
    assert.match(text, /(?:do not|don't|never|not)\s+(?:to\s+)?retry|勿重试|不要重试|无需重试|不必重试/i);
    assert.equal(getFocus(dir).version, 4);
    assert.equal(getFocus(dir).summary, 'projection text hint focus');
  } finally {
    cleanupDir(dir);
  }
});

test('multi-domain rebuild --json restores HANDOFF and views after a committed projection failure', () => {
  const dir = makeTempDir('lav-rc-rebuild-');
  try {
    const init = initWorkspace({
      workspace: dir,
      projectId: 'rc-rebuild',
      domains: { alpha: 'Alpha domain', beta: 'Beta domain' },
    });
    assert.equal(init.ok, true, init.message);
    const seeded = applyBatch({
      workspace: dir,
      focus: { summary: 'rebuild baseline focus' },
      cards: [
        {
          key: 'alpha-base',
          category: 'decision',
          domain: 'alpha',
          title: 'Alpha Base',
          summary: 'alpha base summary',
          body: 'A'.repeat(2400),
          expectedVersion: 0,
        },
        {
          key: 'beta-base',
          category: 'decision',
          domain: 'beta',
          title: 'Beta Base',
          summary: 'beta base summary',
          body: 'B'.repeat(2400),
          expectedVersion: 0,
        },
      ],
    });
    assert.equal(seeded.ok, true, seeded.message);
    const viewsDir = path.join(dir, '.lavatory', 'views');
    assert.equal(fs.existsSync(path.join(viewsDir, 'alpha.md')), true);
    assert.equal(fs.existsSync(path.join(viewsDir, 'beta.md')), true);

    const handoffPath = breakHandoff(dir);
    const apiBatch = applyBatch({
      workspace: dir,
      focus: { summary: 'rebuild api focus' },
      cards: [
        {
          key: 'rebuilt-card',
          category: 'note',
          domain: 'beta',
          title: 'Rebuilt Card',
          summary: 'rebuilt card summary',
          body: 'rebuilt card body token',
          expectedVersion: 0,
        },
      ],
    });
    assert.equal(apiBatch.ok, true, apiBatch.message);
    assert.equal(apiBatch.committed, true);
    assert.equal(apiBatch.projection_warning, 'HANDOFF_REFRESH_FAILED');

    fs.rmSync(handoffPath, { recursive: true, force: true });
    fs.rmSync(viewsDir, { recursive: true, force: true });
    const rebuildRun = runCli(dir, ['rebuild']);
    assert.equal(rebuildRun.error, undefined, 'rebuild must not time out');
    assert.equal(rebuildRun.status, 0, rebuildRun.stderr || rebuildRun.stdout);
    assert.equal(rebuildRun.json?.ok, true);

    assert.equal(fs.statSync(handoffPath).isFile(), true);
    const handoff = fs.readFileSync(handoffPath, 'utf8');
    assert.ok(handoff.includes('rebuilt-card'));
    assert.ok(handoff.includes('rebuilt card summary'));
    assert.ok(handoff.includes('rebuild api focus'));
    assert.equal(fs.existsSync(viewsDir), true);
    const alphaView = fs.readFileSync(path.join(viewsDir, 'alpha.md'), 'utf8');
    const betaView = fs.readFileSync(path.join(viewsDir, 'beta.md'), 'utf8');
    assert.ok(alphaView.includes('alpha-base'));
    assert.ok(betaView.includes('rebuilt-card'));
    assert.ok(betaView.includes('rebuilt card body token'));
    assert.equal(getCard(dir, 'rebuilt-card').version, 1);
    assert.equal(getFocus(dir).version, 2);
    assert.equal(getFocus(dir).summary, 'rebuild api focus');
  } finally {
    cleanupDir(dir);
  }
});

test('switching index views to inline: failed HANDOFF entry replacement keeps the old entry and referenced views intact', () => {
  const sandbox = makeTempDir('lav-rc-inline-switch-');
  try {
    const workspace = path.join(sandbox, 'workspace');
    const control = path.join(sandbox, 'control');
    fs.mkdirSync(workspace);
    fs.mkdirSync(control);
    const init = initWorkspace({
      workspace,
      projectId: 'rc-inline-switch',
      domains: { alpha: 'Alpha domain', beta: 'Beta domain' },
    });
    assert.equal(init.ok, true, init.message);
    const seeded = applyBatch({
      workspace,
      focus: { summary: 'inline switch baseline focus' },
      cards: [
        {
          key: 'alpha-base',
          category: 'decision',
          domain: 'alpha',
          title: 'Alpha Base',
          summary: 'alpha base summary',
          body: 'A'.repeat(2400),
          expectedVersion: 0,
        },
        {
          key: 'beta-base',
          category: 'decision',
          domain: 'beta',
          title: 'Beta Base',
          summary: 'beta base summary',
          body: 'B'.repeat(2400),
          expectedVersion: 0,
        },
      ],
    });
    assert.equal(seeded.ok, true, seeded.message);
    const handoffPath = path.join(workspace, '.lavatory', 'HANDOFF.md');
    const viewsDir = path.join(workspace, '.lavatory', 'views');
    const alphaViewPath = path.join(viewsDir, 'alpha.md');
    const betaViewPath = path.join(viewsDir, 'beta.md');
    const oldHandoff = fs.readFileSync(handoffPath, 'utf8');
    const oldAlphaView = fs.readFileSync(alphaViewPath, 'utf8');
    const oldBetaView = fs.readFileSync(betaViewPath, 'utf8');
    assert.ok(oldHandoff.includes('.lavatory/views/'));

    const preloadPath = writePreload(control);
    const archiveRun = runCli(workspace, ['archive', '--key', 'alpha-base', '--expected-version', '1'], {
      preload: preloadPath,
      env: { LAV_RC_MODE: 'fail-handoff', LAV_RC_FAIL_HANDOFF: handoffPath },
    });
    assertCommittedWarning(archiveRun, 'inline switch archive');
    assert.equal(getCard(workspace, 'alpha-base').status, 'archived');
    assert.equal(getCard(workspace, 'alpha-base').version, 2);

    // The old HANDOFF entry still points at the old views, so both must remain intact.
    assert.equal(fs.readFileSync(handoffPath, 'utf8'), oldHandoff);
    assert.equal(fs.existsSync(alphaViewPath), true);
    assert.equal(fs.existsSync(betaViewPath), true);
    assert.equal(fs.readFileSync(alphaViewPath, 'utf8'), oldAlphaView);
    assert.equal(fs.readFileSync(betaViewPath, 'utf8'), oldBetaView);

    // After the fault clears, rebuild completes the switch to inline and only then removes views.
    const rebuildRun = runCli(workspace, ['rebuild']);
    assert.equal(rebuildRun.error, undefined, 'rebuild must not time out');
    assert.equal(rebuildRun.status, 0, rebuildRun.stderr || rebuildRun.stdout);
    assert.equal(rebuildRun.json?.ok, true);
    const inlineHandoff = fs.readFileSync(handoffPath, 'utf8');
    assert.ok(inlineHandoff.includes('beta-base'));
    assert.ok(!inlineHandoff.includes('.lavatory/views/'));
    const residualViews = fs.existsSync(viewsDir)
      ? fs.readdirSync(viewsDir).filter((name) => name.toLowerCase().endsWith('.md'))
      : [];
    assert.deepEqual(residualViews, []);
  } finally {
    cleanupDir(sandbox);
  }
});

test('cross-process concurrent writes keep final cards and views current; injected slow projection actually pauses a writer', async () => {
  const sandbox = makeTempDir('lav-rc-concurrency-');
  const workspace = path.join(sandbox, 'workspace');
  const control = path.join(sandbox, 'control');
  const ready = path.join(control, 'a-ready');
  const release = path.join(control, 'release');
  const go = path.join(control, 'b-go');
  let slowWriter = null;
  let fastWriter = null;
  try {
    fs.mkdirSync(workspace);
    fs.mkdirSync(control);
    const init = initWorkspace({
      workspace,
      projectId: 'rc-concurrency',
      domains: { alpha: 'Alpha domain', beta: 'Beta domain' },
    });
    assert.equal(init.ok, true, init.message);
    const baseline = applyBatch({
      workspace,
      focus: { summary: 'concurrency baseline focus' },
      cards: [
        {
          key: 'alpha-base',
          category: 'concept',
          domain: 'alpha',
          title: 'Alpha Base',
          summary: 'alpha base summary',
          body: 'A'.repeat(2400),
          expectedVersion: 0,
        },
        {
          key: 'base-beta',
          category: 'decision',
          domain: 'beta',
          title: 'Base Beta',
          summary: 'base beta original summary',
          body: `base-beta-original-token ${'B'.repeat(2380)}`,
          expectedVersion: 0,
        },
      ],
    });
    assert.equal(baseline.ok, true, baseline.message);
    const viewsDir = path.join(workspace, '.lavatory', 'views');
    assert.equal(fs.existsSync(path.join(viewsDir, 'alpha.md')), true);
    assert.equal(fs.existsSync(path.join(viewsDir, 'beta.md')), true);

    const preloadPath = writePreload(control);
    const baseEnv = {
      LAV_RC_WS: workspace,
      LAV_RC_READY: ready,
      LAV_RC_RELEASE: release,
      LAV_RC_GO: go,
      LAV_RC_ENGINE_URL: pathToFileURL(ENGINE_PATH).href,
    };
    let slowSettled = false;
    slowWriter = runCliAsync(
      workspace,
      [
        'save', '--key', 'slow-alpha', '--category', 'concept', '--domain', 'alpha',
        '--title', 'Slow Alpha', '--summary', 'slow alpha summary', '--body', 'slow alpha body token',
      ],
      { preload: preloadPath, env: { ...baseEnv, LAV_RC_MODE: 'slow' } },
    );
    slowWriter.then(() => {
      slowSettled = true;
    });

    await waitForFileAsync(ready, 15000);
    assert.equal(slowSettled, false, 'slow writer must still be paused at the injected projection write');
    const readyInfo = JSON.parse(fs.readFileSync(ready, 'utf8'));
    assert.equal(readyInfo.pid > 0, true);
    assert.equal(readyInfo.target.includes('.internal'), false, 'slow injection must target projection files only');
    assert.equal(/lock/i.test(readyInfo.target), false, 'slow injection must not hit lock files');
    assert.ok(
      /HANDOFF|views|[.](?:tmp|part|new)/i.test(readyInfo.target),
      `slow injection must target projection/atomic temp path, got: ${readyInfo.target}`,
    );

    fastWriter = runCliAsync(
      workspace,
      [
        'save', '--key', 'base-beta', '--category', 'decision', '--domain', 'beta',
        '--title', 'Base Beta', '--summary', 'base beta updated summary token',
        '--body', `base-beta-updated-token ${'B'.repeat(2360)}`, '--expected-version', '1',
      ],
      { preload: preloadPath, env: { ...baseEnv, LAV_RC_MODE: 'wait-go' } },
    );
    fs.writeFileSync(go, 'go\n', 'utf8');
    // Release the slow writer after the fast writer finishes, or after a short
    // guard if a serialized implementation is waiting on the slow writer's lock.
    await waitOrTimeout(fastWriter, 1000);
    fs.writeFileSync(release, 'release\n', 'utf8');
    const [slowRun, fastRun] = await Promise.all([slowWriter, fastWriter]);

    assert.equal(slowRun.error, undefined, 'slow writer must not time out');
    assert.equal(fastRun.error, undefined, 'fast writer must not time out');
    assert.equal(slowRun.status, 0, slowRun.stderr || slowRun.stdout);
    assert.equal(fastRun.status, 0, fastRun.stderr || fastRun.stdout);
    assert.equal(slowRun.json?.ok, true);
    assert.equal(fastRun.json?.ok, true);
    assert.equal(slowSettled, true);

    const finalMap = readMap({ workspace });
    assert.equal(finalMap.ok, true, finalMap.message);
    assert.ok(finalMap.cards.some((c) => c.key === 'slow-alpha'));
    const finalBeta = getCard(workspace, 'base-beta');
    assert.equal(finalBeta.version, 2);
    assert.equal(finalBeta.summary, 'base beta updated summary token');
    assert.ok(finalBeta.body.includes('base-beta-updated-token'));

    const handoffPath = path.join(workspace, '.lavatory', 'HANDOFF.md');
    const alphaViewPath = path.join(viewsDir, 'alpha.md');
    const betaViewPath = path.join(viewsDir, 'beta.md');
    assert.equal(fs.statSync(handoffPath).isFile(), true);
    const handoff = fs.readFileSync(handoffPath, 'utf8');
    const alphaView = fs.readFileSync(alphaViewPath, 'utf8');
    const betaView = fs.readFileSync(betaViewPath, 'utf8');
    assert.ok(handoff.includes('slow-alpha'));
    assert.ok(handoff.includes('base-beta'));
    assert.ok(handoff.includes('base beta updated summary token'), 'HANDOFF must not regress to old card summary');
    assert.ok(alphaView.includes('slow-alpha'));
    assert.ok(betaView.includes('base-beta'));
    assert.ok(betaView.includes('base beta updated summary token'), 'beta view must not regress to old summary');
    const betaHeading = betaView.split('\n').find((line) => line.startsWith('## `base-beta`'));
    assert.ok(betaHeading, 'beta view must contain base-beta heading');
    assert.ok(betaHeading.endsWith('[v2]'), `beta view heading must stay at latest version, got: ${betaHeading}`);

    const rebuildRun = runCli(workspace, ['rebuild']);
    assert.equal(rebuildRun.error, undefined, 'rebuild must not time out');
    assert.equal(rebuildRun.status, 0, rebuildRun.stderr || rebuildRun.stdout);
    assert.equal(rebuildRun.json?.ok, true);
    assert.equal(fs.readFileSync(handoffPath, 'utf8'), handoff, 'final HANDOFF must equal canonical rebuild');
    assert.equal(fs.readFileSync(alphaViewPath, 'utf8'), alphaView, 'final alpha view must equal canonical rebuild');
    assert.equal(fs.readFileSync(betaViewPath, 'utf8'), betaView, 'final beta view must equal canonical rebuild');
  } finally {
    try {
      if (fs.existsSync(control) && !fs.existsSync(release)) {
        fs.writeFileSync(release, 'release\n', 'utf8');
      }
    } catch {
      // Best-effort release of temp child.
    }
    await Promise.allSettled([slowWriter, fastWriter].filter(Boolean));
    cleanupDir(sandbox);
  }
});
