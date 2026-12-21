import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../src/core/store.mjs';
import { resolveProject } from '../src/core/project.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'cli.mjs');

async function makeTempRoot(t, prefix = 'lavatory-cli-') {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function controlledEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  return Object.assign(env, extra);
}

function runCli(args, { cwd, env }) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
}

function save(store, key, title, body, extra = {}) {
  const res = store.doc_save({
    key,
    title,
    body,
    source: 'cli-v02-test',
    expected_version: 0,
    ...extra,
  });
  assert.equal(res.ok, true, `doc_save ${key}`);
  return res.doc;
}

test('list omits bodies and read emits the exact document body', async (t) => {
  const root = await makeTempRoot(t);
  const dataDir = path.join(root, 'data');
  const workDir = path.join(root, 'work');
  await mkdir(workDir, { recursive: true });

  const bodyA = '# 标题\n\n第一行\n\n- 😀 emoji\n尾行\n';
  const bodyB = '正文没有结尾换行😀';
  const store = openStore({ project: 'cli-test', dataDir });
  save(store, 'doc-a', '文档 A', bodyA, { kind: 'decision', scopes: ['topic-a', 'topic-b'] });
  save(store, 'doc-b', '文档 B', bodyB);
  save(store, 'doc-c', '已归档 C', '不会出现在列表');
  const archived = store.doc_archive({ key: 'doc-c', expected_version: 1 });
  assert.equal(archived.ok, true);
  store.close();

  const env = controlledEnv({ LAVATORY_PROJECT: 'cli-test', LAVATORY_HOME: dataDir });
  const list = runCli(['list'], { cwd: workDir, env });
  assert.equal(list.status, 0, list.stderr);
  assert.equal(list.stderr, '');
  const items = JSON.parse(list.stdout);
  assert.deepEqual(items.map((item) => item.key), ['doc-a', 'doc-b']);
  for (const item of items) {
    assert.equal(Object.hasOwn(item, 'body'), false);
    assert.equal(typeof item.summary, 'string');
    assert.ok(Array.isArray(item.scopes));
    assert.equal(typeof item.kind, 'string');
  }
  const a = items.find((item) => item.key === 'doc-a');
  assert.equal(a.title, '文档 A');
  assert.equal(a.kind, 'decision');
  assert.deepEqual(a.scopes, ['topic-a', 'topic-b']);
  assert.equal(a.version, 1);

  const readA = runCli(['read', 'doc-a'], { cwd: workDir, env });
  assert.equal(readA.status, 0, readA.stderr);
  assert.equal(readA.stderr, '');
  assert.equal(readA.stdout, bodyA);
  const readB = runCli(['read', 'doc-b'], { cwd: workDir, env });
  assert.equal(readB.status, 0, readB.stderr);
  assert.equal(readB.stdout, bodyB);

  const missing = runCli(['read', 'missing-key'], { cwd: workDir, env });
  assert.notEqual(missing.status, 0);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /NOT_FOUND/);
});

test('export writes only active documents with exact contents and valid manifest hashes', async (t) => {
  const root = await makeTempRoot(t);
  const dataDir = path.join(root, 'data');
  const workDir = path.join(root, 'work');
  await mkdir(workDir, { recursive: true });

  const bodies = {
    'doc-a': '# 导出\n\n带 emoji 😀 和空行\n\n',
    'doc-b': '第二篇：末尾没有换行',
  };
  const store = openStore({ project: 'export-test', dataDir });
  save(store, 'doc-a', '导出 A', bodies['doc-a'], { kind: 'handoff', scopes: ['export'] });
  save(store, 'doc-b', '导出 B', bodies['doc-b'], { kind: 'plan' });
  save(store, 'doc-archived', '归档', '不应被导出');
  assert.equal(store.doc_archive({ key: 'doc-archived', expected_version: 1 }).ok, true);
  store.close();

  const target = path.join(root, 'export-ok');
  const env = controlledEnv({ LAVATORY_PROJECT: 'export-test', LAVATORY_HOME: dataDir });
  const result = runCli(['export', target], { cwd: workDir, env });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');

  const manifest = JSON.parse(await readFile(path.join(target, 'manifest.json'), 'utf8'));
  assert.equal(manifest.project, 'export-test');
  assert.equal(manifest.items.length, 2);
  assert.deepEqual(manifest.items.map((item) => item.key).sort(), ['doc-a', 'doc-b']);

  for (const item of manifest.items) {
    assert.equal(Object.hasOwn(item, 'body'), false);
    assert.match(item.file, /^doc-[0-9a-f-]{36}\.md$/i);
    assert.equal(item.source, 'cli-v02-test');
    assert.equal(typeof item.kind, 'string');
    assert.ok(Array.isArray(item.scopes));
    const bytes = await readFile(path.join(target, item.file));
    assert.equal(bytes.toString('utf8'), bodies[item.key]);
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(item.sha256, digest);
  }
  const names = (await readdir(target)).sort();
  assert.deepEqual(
    names,
    ['manifest.json', ...manifest.items.map((item) => item.file)].sort(),
  );
  assert.equal(manifest.items.some((item) => item.key === 'doc-archived'), false);
});

test('export refuses existing targets without overwriting them', async (t) => {
  const root = await makeTempRoot(t);
  const dataDir = path.join(root, 'data');
  const workDir = path.join(root, 'work');
  const target = path.join(root, 'existing');
  await mkdir(workDir, { recursive: true });
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'sentinel.txt'), 'keep', 'utf8');

  const env = controlledEnv({ LAVATORY_PROJECT: 'cli-test', LAVATORY_HOME: dataDir });
  const result = runCli(['export', target], { cwd: workDir, env });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /EXPORT_DIR_EXISTS/);
  assert.equal(await readFile(path.join(target, 'sentinel.txt'), 'utf8'), 'keep');
  assert.equal(existsSync(path.join(target, 'manifest.json')), false);
});

test('export rejects targets inside cwd and symlinked parents that resolve into cwd', async (t) => {
  const root = await makeTempRoot(t);
  const dataDir = path.join(root, 'data');
  const workDir = path.join(root, 'work');
  await mkdir(workDir, { recursive: true });
  const env = controlledEnv({ LAVATORY_PROJECT: 'cli-test', LAVATORY_HOME: dataDir });

  const inside = path.join(workDir, 'inside-export');
  const insideResult = runCli(['export', inside], { cwd: workDir, env });
  assert.notEqual(insideResult.status, 0);
  assert.match(insideResult.stderr, /EXPORT_DIR_INSIDE_CWD/);
  assert.equal(existsSync(inside), false);

  const linkPath = path.join(root, 'escape-link');
  try {
    await symlink(workDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error && (error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'ENOTSUP')) {
      t.skip(`本机不允许创建目录链接：${error.code}`);
      return;
    }
    throw error;
  }

  const linkedTarget = path.join(linkPath, 'through-link');
  const linkedResult = runCli(['export', linkedTarget], { cwd: workDir, env });
  assert.notEqual(linkedResult.status, 0);
  assert.match(linkedResult.stderr, /EXPORT_DIR_INSIDE_CWD/);
  assert.equal(existsSync(linkedTarget), false);
});

test('CLI honors legacy environment aliases and derives the project namespace from cwd by default', async (t) => {
  const root = await makeTempRoot(t);
  const legacyData = path.join(root, 'legacy-data');
  const legacyWork = path.join(root, 'legacy-work');
  await mkdir(legacyWork, { recursive: true });
  const legacyStore = openStore({ project: 'legacy-project', dataDir: legacyData });
  save(legacyStore, 'legacy-doc', 'Legacy', 'legacy body');
  legacyStore.close();

  const legacy = runCli(['list'], {
    cwd: legacyWork,
    env: controlledEnv({ PROJECT_DOCS_PROJECT: 'legacy-project', PROJECT_DOCS_HOME: legacyData }),
  });
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.deepEqual(JSON.parse(legacy.stdout).map((item) => item.key), ['legacy-doc']);

  const projectRoot = path.join(root, 'project-root');
  const defaultData = path.join(root, 'default-data');
  await mkdir(path.join(projectRoot, '.git'), { recursive: true });
  const derivedProject = resolveProject({ cwd: projectRoot, env: {} });
  const derivedStore = openStore({ project: derivedProject, dataDir: defaultData });
  save(derivedStore, 'derived-doc', 'Derived', 'derived body');
  derivedStore.close();

  const derived = runCli(['list'], {
    cwd: projectRoot,
    env: controlledEnv({ LAVATORY_HOME: defaultData }),
  });
  assert.equal(derived.status, 0, derived.stderr);
  assert.deepEqual(JSON.parse(derived.stdout).map((item) => item.key), ['derived-doc']);
});

test('usage errors exit non-zero and name the lavatory command', async (t) => {
  const root = await makeTempRoot(t);
  const env = controlledEnv({ LAVATORY_PROJECT: 'cli-test', LAVATORY_HOME: path.join(root, 'data') });

  const noArgs = runCli([], { cwd: root, env });
  assert.notEqual(noArgs.status, 0);
  assert.match(noArgs.stderr, /Usage: lavatory/);

  const extraArg = runCli(['list', 'extra'], { cwd: root, env });
  assert.notEqual(extraArg.status, 0);
  assert.match(extraArg.stderr, /Usage: lavatory list/);
});

test('doctor reports transparent local and archive binding diagnostics without mutating stores', async (t) => {
  const root = await makeTempRoot(t);
  const archiveHome = path.join(root, 'archive-home');
  const archiveWork = path.join(root, 'archive-work');
  await mkdir(path.join(archiveWork, '.git'), { recursive: true });

  const archRes = runCli(['doctor', '--json'], {
    cwd: archiveWork,
    env: controlledEnv({ LAVATORY_HOME: archiveHome, LAVATORY_HISTORY: '1' }),
  });
  assert.equal(archRes.status, 0, archRes.stderr);
  const archJson = JSON.parse(archRes.stdout);
  assert.equal(archJson.mode, 'archive');
  assert.equal(archJson.root, null);
  assert.equal(archJson.project, resolveProject({ cwd: archiveWork, env: {} }));
  assert.equal(archJson.dataDir, path.normalize(archiveHome));
  assert.equal(archJson.docsDbExists, false);
  assert.equal(archJson.residueDbExists, false);
  assert.equal(archJson.captureRegistered, false);
  assert.deepEqual(archJson.activeEnvKeys, ['LAVATORY_HISTORY', 'LAVATORY_HOME']);
  assert.equal(existsSync(archiveHome), false);

  const localWork = path.join(root, 'local-work');
  await mkdir(localWork, { recursive: true });
  const initRes = runCli(['init'], { cwd: localWork, env: controlledEnv({ LAVATORY_HOME: archiveHome }) });
  assert.equal(initRes.status, 0, initRes.stderr);

  const localJsonRes = runCli(['doctor', '--json'], {
    cwd: localWork,
    env: controlledEnv({ LAVATORY_HOME: archiveHome }),
  });
  assert.equal(localJsonRes.status, 0, localJsonRes.stderr);
  const localJson = JSON.parse(localJsonRes.stdout);
  assert.equal(localJson.mode, 'local');
  assert.match(localJson.project, /^lav-[0-9a-f]{32}$/);
  assert.equal(localJson.docsDbExists, false);
  assert.equal(localJson.residueDbExists, false);
  assert.equal(localJson.captureRegistered, false);

  const localTextRes = runCli(['doctor'], {
    cwd: localWork,
    env: controlledEnv({ LAVATORY_HOME: archiveHome }),
  });
  assert.equal(localTextRes.status, 0, localTextRes.stderr);
  assert.match(localTextRes.stdout, /^mode: local/m);
  assert.match(localTextRes.stdout, /^activeEnvKeys: LAVATORY_HOME/m);

  const badDoctor = runCli(['doctor', '--bogus'], { cwd: localWork, env: controlledEnv({}) });
  assert.notEqual(badDoctor.status, 0);
  assert.match(badDoctor.stderr, /Usage: lavatory doctor \[--json\]/);
});
