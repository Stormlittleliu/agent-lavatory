import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ENGINE_VERSION, SCHEMA_VERSION } from '../../src/core/lav-engine.mjs';

const CLI_PATH = path.resolve('src/cli/cli.mjs');
const PACKAGE_VERSION = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')).version;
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
].sort();
const GIT_PRIVACY = new Set(['ignored', 'tracked', 'not_ignored', 'not_git', 'unknown']);

function tempRoot(prefix = 'lav-rc-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    // Best-effort cleanup of temporary test directories only.
  }
}

function runNode(script, args, { cwd, input, env, timeout = 20000 } = {}) {
  const merged = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') merged[key] = value;
  }
  delete merged.LAVATORY_MODE;
  delete merged.LAVATORY_WORKSPACE;
  for (const [key, value] of Object.entries(env || {})) {
    if (value === undefined) delete merged[key];
    else merged[key] = value;
  }
  return spawnSync(process.execPath, [script, ...args], {
    cwd, input, encoding: 'utf8', timeout, maxBuffer: 10 * 1024 * 1024, env: merged,
  });
}

const runCli = (args, opts = {}) => runNode(CLI_PATH, args, opts);

function cliJson(args, opts = {}) {
  const res = runCli(args, opts);
  assert.equal(res.error, undefined, `CLI spawn failed: ${res.error?.message}`);
  let json;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    assert.fail(`Expected JSON (status=${res.status}) stdout=${JSON.stringify(res.stdout)} stderr=${JSON.stringify(res.stderr)}`);
  }
  return { res, json };
}

function cliOk(args, opts = {}) {
  const { res, json } = cliJson(args, opts);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(json.ok, true);
  return json;
}

function cliFail(args, opts = {}) {
  const { res, json } = cliJson(args, opts);
  assert.equal(res.status, 1, res.stderr);
  assert.equal(json.ok, false);
  assert.ok(typeof json.code === 'string' && json.code.length > 0);
  return json;
}

const initProject = (dir, { projectId = 'rc-demo', summary = 'RC test project' } = {}) =>
  cliOk(['init', '--workspace', dir, '--project', projectId, '--summary', summary, '--domain', 'core:Core logic', '--json'], { cwd: dir });

const mapJson = (dir) => cliOk(['map', '--workspace', dir, '--json'], { cwd: dir });

const readCard = (dir, key) => cliOk(['read', '--workspace', dir, key, '--json'], { cwd: dir }).cards[0];

function applyStdin(dir, payload, { ok = true } = {}) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const args = ['apply', '--workspace', dir, '--stdin', '--json'];
  return (ok ? cliOk : cliFail)(args, { cwd: dir, input });
}

function focus(dir, summary, { expectedVersion, ok = true } = {}) {
  const args = ['focus', '--workspace', dir, '--summary', summary];
  if (expectedVersion !== undefined) args.push('--expected-version', String(expectedVersion));
  args.push('--json');
  return (ok ? cliOk : cliFail)(args, { cwd: dir });
}

function saveArgs(dir, key, { category = 'note', title = `Title ${key}`, summary = `Summary ${key}`, body = `BODY_${key}`, extra = [] } = {}) {
  return ['save', '--workspace', dir, '--key', key, '--category', category, '--domain', 'core', '--title', title, '--summary', summary, '--body', body, ...extra, '--json'];
}

const save = (dir, key, opts = {}) => cliOk(saveArgs(dir, key, opts), { cwd: dir });

const card = (key, overrides = {}) => ({
  key, category: 'note', domain: 'core', title: `Title ${key}`, summary: `Summary ${key}`, body: `BODY_${key}`, ...overrides,
});

function hashFile(file) {
  try {
    return fs.existsSync(file) && fs.statSync(file).isFile()
      ? createHash('sha256').update(fs.readFileSync(file)).digest('hex')
      : null;
  } catch {
    return null;
  }
}

function visibleState(dir) {
  const lav = path.join(dir, '.lavatory');
  const has = fs.existsSync(lav);
  const tools = has ? path.join(lav, 'tools') : null;
  return {
    root: fs.readdirSync(dir).sort(),
    lavatory: has ? fs.readdirSync(lav).sort() : null,
    handoff: has ? hashFile(path.join(lav, 'HANDOFF.md')) : null,
    tools: tools && fs.existsSync(tools)
      ? fs.readdirSync(tools).sort().map((name) => [name, hashFile(path.join(tools, name))])
      : null,
  };
}

function assertDoctorShape(doctor, { initialized, handoff }) {
  assert.deepEqual(Object.keys(doctor).sort(), DOCTOR_KEYS);
  assert.equal(doctor.ok, true);
  assert.equal(doctor.version, PACKAGE_VERSION);
  assert.equal(doctor.engine_version, PACKAGE_VERSION);
  assert.equal(doctor.engine_version, ENGINE_VERSION);
  assert.equal(typeof doctor.node_version, 'string');
  assert.ok(doctor.node_version.length > 0);
  assert.equal(doctor.initialized, initialized);
  assert.ok(GIT_PRIVACY.has(doctor.git_privacy), `unexpected git_privacy=${doctor.git_privacy}`);
  assert.equal(doctor.handoff, handoff);
}

test('doctor --json reports contract shape, redacts project data/paths/env, and has no side effects', () => {
  const root = tempRoot('lav-rc-doctor-');
  const token = createHash('sha256').update(`${process.pid}-${Date.now()}-${Math.random()}`).digest('hex').slice(0, 12);
  const uninitDir = path.join(root, `未初始化 ${token}`);
  const envCanary = `ENV_CANARY_${token}`;
  try {
    assert.equal(ENGINE_VERSION, PACKAGE_VERSION);
    assert.equal(SCHEMA_VERSION, 3);
    fs.mkdirSync(uninitDir, { recursive: true });
    const uninitBefore = fs.readdirSync(uninitDir).sort();
    const { res: uRes, json: u } = cliJson(
      ['doctor', '--workspace', uninitDir, '--json'],
      { cwd: uninitDir, env: { LAVATORY_DOCTOR_CANARY: envCanary } },
    );
    assert.equal(uRes.status, 0, uRes.stderr);
    assertDoctorShape(u, { initialized: false, handoff: 'missing' });
    assert.equal(u.project_engine_version, null);
    assert.equal(u.schema_version, null);
    const uText = `${uRes.stdout}\n${uRes.stderr}`;
    for (const value of [envCanary, uninitDir, path.basename(uninitDir)]) assert.equal(uText.includes(value), false);
    assert.equal(fs.existsSync(path.join(uninitDir, '.lavatory')), false);
    assert.deepEqual(fs.readdirSync(uninitDir).sort(), uninitBefore);

    const projectId = `rc-doctor-secret-${token}`;
    const summaryCanary = `SUMMARY_CANARY_${token}`;
    const bodyCanary = `BODY_CANARY_${token}`;
    const focusCanary = `FOCUS_CANARY_${token}`;
    const workspace = path.join(root, `医生 脱敏 路径 ${token}`);
    fs.mkdirSync(workspace, { recursive: true });
    initProject(workspace, { projectId, summary: summaryCanary });
    save(workspace, 'doctor-body-card', { body: bodyCanary });
    focus(workspace, focusCanary);
    const visibleBefore = visibleState(workspace);
    const mapBefore = mapJson(workspace);
    const { res: dRes, json: d } = cliJson(
      ['doctor', '--workspace', workspace, '--json'],
      { cwd: workspace, env: { LAVATORY_DOCTOR_CANARY: envCanary } },
    );
    assert.equal(dRes.status, 0, dRes.stderr);
    assertDoctorShape(d, { initialized: true, handoff: 'present' });
    assert.equal(typeof d.project_engine_version, 'string');
    assert.ok(d.project_engine_version.length > 0);
    assert.equal(d.schema_version, SCHEMA_VERSION);
    const dText = `${dRes.stdout}\n${dRes.stderr}`;
    for (const secret of [projectId, summaryCanary, bodyCanary, focusCanary, envCanary, workspace, path.basename(workspace)]) {
      assert.equal(dText.includes(secret), false, `doctor output leaked ${secret}`);
    }
    assert.deepEqual(visibleState(workspace), visibleBefore);
    assert.deepEqual(mapJson(workspace), mapBefore);
  } finally {
    cleanup(root);
  }
});

test('generated shim --version includes engine version', () => {
  const dir = tempRoot('lav-rc-shim-');
  try {
    initProject(dir, { projectId: 'shim-version' });
    const shim = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    assert.equal(fs.existsSync(shim), true);
    const res = runNode(shim, ['--version'], { cwd: dir });
    assert.equal(res.error, undefined);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes(PACKAGE_VERSION), `shim --version got ${JSON.stringify(res.stdout)}`);
    assert.ok(res.stdout.includes(ENGINE_VERSION));
  } finally {
    cleanup(dir);
  }
});

test('apply accepts UTF-8 BOM via stdin/file and works in Chinese/space paths', () => {
  const root = tempRoot('lav-rc-bom-');
  const dir = path.join(root, '中文 空格 项目');
  try {
    fs.mkdirSync(dir, { recursive: true });
    initProject(dir, { projectId: 'bom-unicode', summary: '中文 摘要' });
    save(dir, 'zh-card', { title: '中文 标题', summary: '中文 摘要', body: '中文 正文' });
    const stdinJson = applyStdin(dir, `\uFEFF${JSON.stringify({
      focus: { summary: '中文 焦点', next_steps: ['确认 BOM'] },
      cards: [card('bom-stdin', { body: 'STDIN_BODY 中文' })],
    })}`);
    assert.equal(stdinJson.saved.length, 1);
    assert.equal(stdinJson.focus.version, 1);
    const fileName = '载荷 文件 BOM.json';
    const filePayload = { cards: [card('bom-file', { category: 'decision', body: 'FILE_BODY 中文' })] };
    fs.writeFileSync(
      path.join(dir, fileName),
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(filePayload), 'utf8')]),
    );
    const fileJson = cliOk(['apply', '--workspace', dir, '--file', fileName, '--json'], { cwd: dir });
    assert.equal(fileJson.saved.length, 1);
    const map = mapJson(dir);
    assert.equal(map.focus.summary, '中文 焦点');
    assert.ok(map.cards.some((c) => c.key === 'zh-card'));
    assert.ok(map.cards.some((c) => c.key === 'bom-stdin'));
    assert.ok(map.cards.some((c) => c.key === 'bom-file'));
    assert.match(readCard(dir, 'zh-card').body, /中文 正文/);
    assert.match(readCard(dir, 'bom-stdin').body, /STDIN_BODY 中文/);
    assert.match(readCard(dir, 'bom-file').body, /FILE_BODY 中文/);
  } finally {
    cleanup(root);
  }
});

test('focus CAS and current/duplicate/double-focus guards preserve atomic rollback semantics', () => {
  const dir = tempRoot('lav-rc-focus-');
  try {
    initProject(dir, { projectId: 'focus-contract' });
    assert.equal(focus(dir, 'Legacy one').card.version, 1);
    assert.equal(focus(dir, 'Legacy two wins').card.version, 2);
    assert.equal(mapJson(dir).focus.summary, 'Legacy two wins');

    assert.equal(focus(dir, 'CAS v3', { expectedVersion: 2 }).card.version, 3);
    assert.equal(focus(dir, 'Stale CLI', { expectedVersion: 2, ok: false }).code, 'VERSION_CONFLICT');
    assert.equal(mapJson(dir).focus.summary, 'CAS v3');
    assert.equal(applyStdin(dir, { focus: { summary: 'Batch camel v4', expectedVersion: 3 } }).focus.version, 4);
    assert.equal(applyStdin(dir, { focus: { summary: 'Batch snake v5', expected_version: 4 } }).focus.version, 5);
    const staleBatch = applyStdin(dir, {
      focus: { summary: 'Stale batch must fail', expected_version: 4 },
      cards: [card('cas-rollback-card')],
    }, { ok: false });
    assert.equal(staleBatch.code, 'VERSION_CONFLICT');
    let map = mapJson(dir);
    assert.equal(map.focus.summary, 'Batch snake v5');
    assert.equal(map.focus.version, 5);
    assert.equal(map.cards.some((c) => c.key === 'cas-rollback-card'), false);
    assert.equal(focus(dir, 'Legacy after CAS wins').card.version, 6);
    assert.equal(mapJson(dir).focus.summary, 'Legacy after CAS wins');

    cliFail(saveArgs(dir, 'current', { category: 'concept', extra: ['--expected-version', '6'] }), { cwd: dir });
    cliFail(['apply', '--workspace', dir, '--stdin', '--json'], {
      cwd: dir,
      input: JSON.stringify({ cards: [card('current'), card('current-batch-rollback')] }),
    });
    map = mapJson(dir);
    assert.equal(map.focus.key, 'current');
    assert.equal(map.focus.category, 'focus');
    assert.equal(map.focus.summary, 'Legacy after CAS wins');
    assert.equal(map.cards.some((c) => c.key === 'current'), false);
    assert.equal(map.cards.some((c) => c.key === 'current-batch-rollback'), false);

    for (const payload of [
      { focus: { summary: 'First focus' }, cards: [card('current', { category: 'focus', title: 'Current Focus' }), card('double-focus-rollback')] },
      { cards: [card('current', { category: 'focus', title: 'Current Focus' }), card('current', { category: 'focus', title: 'Current Focus' })] },
    ]) {
      cliFail(['apply', '--workspace', dir, '--stdin', '--json'], { cwd: dir, input: JSON.stringify(payload) });
    }
    map = mapJson(dir);
    assert.equal(map.focus.summary, 'Legacy after CAS wins');
    assert.equal(map.focus.version, 6);
    assert.equal(map.cards.some((c) => c.key === 'double-focus-rollback'), false);

    save(dir, 'dup-card', { category: 'decision', title: 'Original', summary: 'Original summary', body: 'ORIGINAL_BODY' });
    assert.equal(
      cliFail(saveArgs(dir, 'dup-card', { category: 'decision', title: 'Overwrite', summary: 'Overwrite', body: 'OVERWRITE_BODY' }), { cwd: dir }).code,
      'VERSION_CONFLICT',
    );
    assert.equal(applyStdin(dir, { cards: [card('dup-card', { category: 'note', body: 'BATCH_OVERWRITE' })] }, { ok: false }).code, 'VERSION_CONFLICT');
    const dup = readCard(dir, 'dup-card');
    assert.equal(dup.version, 1);
    assert.equal(dup.title, 'Original');
    assert.match(dup.body, /ORIGINAL_BODY/);

    save(dir, 'rollback-keep', { category: 'decision', body: 'KEEP_BODY' });
    assert.equal(applyStdin(dir, {
      focus: { summary: 'Stale focus', expectedVersion: 99 },
      cards: [card('rollback-new')],
      archive: [{ key: 'rollback-keep', expectedVersion: 1 }],
    }, { ok: false }).code, 'VERSION_CONFLICT');
    map = mapJson(dir);
    assert.equal(map.focus.summary, 'Legacy after CAS wins');
    assert.equal(map.cards.some((c) => c.key === 'rollback-new'), false);
    const kept = readCard(dir, 'rollback-keep');
    assert.equal(kept.status, 'active');
    assert.equal(kept.version, 1);
    assert.match(kept.body, /KEEP_BODY/);
  } finally {
    cleanup(dir);
  }
});
