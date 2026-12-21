import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initLocalProject, resolveLocalProject } from '../src/core/local-project.mjs';

const roots = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'lav-project-test-'));
  roots.push(dir);
  return dir;
}
function symlinkDir(target, link) {
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

test('empty directory stays unmanaged without marker or explicit root', () => {
  const empty = temp();
  assert.equal(resolveLocalProject({ cwd: empty, env: {} }), null);
  assert.equal(resolveLocalProject({ cwd: empty, env: { LAVATORY_HOME: temp(), LAVATORY_PROJECT: 'lav-' + '0'.repeat(32) } }), null);
});

test('init creates only the private layout with independent IDs', () => {
  const a = temp();
  const b = temp();
  const pa = initLocalProject(a);
  const pb = initLocalProject(b);
  assert.deepEqual(readdirSync(a), ['.lavatory']);
  assert.match(pa.project, /^lav-[0-9a-f]{32}$/);
  assert.notEqual(pa.project, pb.project);
  assert.equal(pa.root, realpathSync.native(a));
  assert.equal(pa.dataDir, join(pa.root, '.lavatory', 'local'));
  assert.equal(readFileSync(join(a, '.lavatory', '.gitignore'), 'utf8'), '*\n');
  assert.equal(JSON.parse(readFileSync(join(a, '.lavatory', 'project.json'), 'utf8')).id, pa.project);
  const deep = join(a, 'nested', 'deeper');
  mkdirSync(deep, { recursive: true });
  assert.deepEqual(resolveLocalProject({ cwd: deep, env: {} }), pa);
  assert.deepEqual(resolveLocalProject({ cwd: a, env: { LAVATORY_HOME: b } }), pa);
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(a, '.lavatory')).mode & 0o777, 0o700);
    assert.equal(statSync(pa.dataDir).mode & 0o777, 0o700);
    assert.equal(statSync(join(a, '.lavatory', 'project.json')).mode & 0o777, 0o600);
    assert.equal(statSync(join(a, '.lavatory', '.gitignore')).mode & 0o777, 0o600);
  }
});

test('rename and repeated init preserve the ID and data; env project must match', () => {
  const base = temp();
  const before = join(base, 'before');
  mkdirSync(before);
  const first = initLocalProject(before);
  const moved = join(base, 'after');
  renameSync(before, moved);
  const resolved = resolveLocalProject({ cwd: moved, env: {} });
  assert.equal(resolved.project, first.project);
  assert.equal(resolved.root, realpathSync.native(moved));
  const sentinel = join(resolved.dataDir, 'docs.sqlite');
  writeFileSync(sentinel, 'keep');
  assert.deepEqual(initLocalProject(moved), resolved);
  assert.equal(readFileSync(sentinel, 'utf8'), 'keep');
  assert.equal(resolveLocalProject({ cwd: moved, env: { LAVATORY_PROJECT: first.project } }).project, first.project);
  assert.equal(resolveLocalProject({ cwd: moved, env: { PROJECT_DOCS_PROJECT: first.project } }).project, first.project);
  assert.throws(() => resolveLocalProject({ cwd: moved, env: { LAVATORY_PROJECT: 'lav-mismatch' } }), (error) => error.code === 'LAVATORY_PROJECT_CONFLICT');
  assert.throws(() => resolveLocalProject({ cwd: moved, env: { PROJECT_DOCS_PROJECT: 'legacy-mismatch' } }), (error) => error.code === 'LAVATORY_PROJECT_CONFLICT');
});

test('explicit absolute root wins and invalid or corrupt targets never fall back', () => {
  const cwdProject = temp();
  const explicitProject = temp();
  const elsewhere = temp();
  const pc = initLocalProject(cwdProject);
  const pe = initLocalProject(explicitProject);
  assert.deepEqual(resolveLocalProject({ cwd: cwdProject, env: { LAVATORY_ROOT: explicitProject, LAVATORY_PROJECT: pe.project, LAVATORY_HOME: elsewhere } }), pe);
  assert.throws(() => resolveLocalProject({ cwd: cwdProject, env: { LAVATORY_ROOT: explicitProject, LAVATORY_PROJECT: pc.project } }), (error) => error.code === 'LAVATORY_PROJECT_CONFLICT');
  for (const bad of ['', 'relative/root', join(elsewhere, 'missing')]) {
    assert.throws(() => resolveLocalProject({ cwd: cwdProject, env: { LAVATORY_ROOT: bad } }), (error) => error.code === 'LAVATORY_ROOT_INVALID');
  }
  assert.throws(() => resolveLocalProject({ cwd: cwdProject, env: { LAVATORY_ROOT: elsewhere } }), (error) => error.code === 'LAVATORY_ROOT_INVALID');
  const broken = temp();
  mkdirSync(join(broken, '.lavatory'));
  writeFileSync(join(broken, '.lavatory', 'project.json'), JSON.stringify({ version: 1, id: 'bad' }));
  assert.throws(() => resolveLocalProject({ cwd: cwdProject, env: { LAVATORY_ROOT: broken } }), (error) => error.code === 'LAVATORY_MARKER_INVALID');
});

test('discovery stops at .git and picks the nearest marker', () => {
  const outer = temp();
  initLocalProject(outer);
  const repo = join(outer, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const sub = join(repo, 'sub');
  mkdirSync(sub, { recursive: true });
  assert.equal(resolveLocalProject({ cwd: sub, env: {} }), null);
  const inner = join(repo, 'inner');
  mkdirSync(join(inner, '.git'), { recursive: true });
  const pi = initLocalProject(inner);
  assert.deepEqual(resolveLocalProject({ cwd: inner, env: {} }), pi);
  const nested = join(outer, 'nested');
  mkdirSync(nested);
  const pn = initLocalProject(nested);
  assert.deepEqual(resolveLocalProject({ cwd: nested, env: {} }), pn);
});

test('corrupt markers and incomplete layouts are rejected without repair', () => {
  const root = temp();
  const project = initLocalProject(root);
  const marker = join(root, '.lavatory', 'project.json');
  writeFileSync(marker, JSON.stringify({ version: 2, id: project.project }));
  assert.throws(() => resolveLocalProject({ cwd: root, env: {} }), (error) => error.code === 'LAVATORY_MARKER_INVALID');
  assert.throws(() => initLocalProject(root), (error) => error.code === 'LAVATORY_MARKER_INVALID');
  assert.match(readFileSync(marker, 'utf8'), /"version":2/);
  const missing = temp();
  const pm = initLocalProject(missing);
  rmSync(pm.dataDir, { recursive: true, force: true });
  assert.throws(() => resolveLocalProject({ cwd: missing, env: {} }), (error) => error.code === 'LAVATORY_LAYOUT_INVALID');
  const extraKeys = temp();
  const pe = initLocalProject(extraKeys);
  const extraMarker = join(extraKeys, '.lavatory', 'project.json');
  writeFileSync(extraMarker, JSON.stringify({ version: 1, id: pe.project, extra: true }));
  assert.throws(() => resolveLocalProject({ cwd: extraKeys, env: {} }), (error) => error.code === 'LAVATORY_MARKER_INVALID');
  assert.throws(() => initLocalProject(extraKeys), (error) => error.code === 'LAVATORY_MARKER_INVALID');
  const fake = temp();
  writeFileSync(join(fake, '.lavatory'), 'not-a-directory');
  assert.throws(() => resolveLocalProject({ cwd: fake, env: {} }), (error) => error.code === 'LAVATORY_MARKER_INVALID');
});

test('manifest .gitignore must strictly be * with LF or CRLF and is never repaired', () => {
  const missing = temp();
  initLocalProject(missing);
  const ignore = join(missing, '.lavatory', '.gitignore');
  rmSync(ignore);
  assert.throws(() => resolveLocalProject({ cwd: missing, env: {} }), (error) => error.code === 'LAVATORY_LAYOUT_INVALID');
  assert.throws(() => initLocalProject(missing), (error) => error.code === 'LAVATORY_LAYOUT_INVALID');
  assert.equal(readdirSync(join(missing, '.lavatory')).includes('.gitignore'), false);

  for (const content of ['', '*', '# comment\n', '**\n', '*\n*\n', 'local\n', ' \t*\r\n', '\uFEFF*\n', '* \n']) {
    const root = temp();
    initLocalProject(root);
    const ignorePath = join(root, '.lavatory', '.gitignore');
    writeFileSync(ignorePath, content);
    assert.throws(() => resolveLocalProject({ cwd: root, env: {} }), (error) => error.code === 'LAVATORY_LAYOUT_INVALID');
    assert.throws(() => initLocalProject(root), (error) => error.code === 'LAVATORY_LAYOUT_INVALID');
    assert.equal(readFileSync(ignorePath, 'utf8'), content);
  }

  for (const valid of ['*\n', '*\r\n']) {
    const validRoot = temp();
    const project = initLocalProject(validRoot);
    writeFileSync(join(validRoot, '.lavatory', '.gitignore'), valid);
    assert.deepEqual(resolveLocalProject({ cwd: validRoot, env: {} }), project);
  }

  const hardlinked = temp();
  initLocalProject(hardlinked);
  const realIgnore = join(hardlinked, '.lavatory', '.gitignore');
  linkSync(realIgnore, join(hardlinked, 'ignore-alias'));
  assert.throws(() => resolveLocalProject({ cwd: hardlinked, env: {} }), (error) => error.code === 'LAVATORY_LAYOUT_INVALID');
  assert.throws(() => initLocalProject(hardlinked), (error) => error.code === 'LAVATORY_LAYOUT_INVALID');
});

test('symlinks, junctions, hardlinks and non-files are rejected', () => {
  const base = temp();
  const project = join(base, 'project');
  mkdirSync(project);
  initLocalProject(project);
  const realLav = join(base, 'real-lavatory');
  renameSync(join(project, '.lavatory'), realLav);
  symlinkDir(realLav, join(project, '.lavatory'));
  assert.throws(() => resolveLocalProject({ cwd: project, env: {} }), (error) => error.code === 'LAVATORY_MARKER_INVALID');
  const rootLink = join(base, 'root-link');
  symlinkDir(project, rootLink);
  assert.throws(() => resolveLocalProject({ cwd: base, env: { LAVATORY_ROOT: rootLink } }), (error) => error.code === 'LAVATORY_ROOT_INVALID');
  const hard = temp();
  const ph = initLocalProject(hard);
  const docs = join(ph.dataDir, 'docs.sqlite');
  writeFileSync(docs, 'data');
  linkSync(docs, join(hard, 'docs-alias.sqlite'));
  assert.throws(() => resolveLocalProject({ cwd: hard, env: {} }), (error) => error.code === 'LAVATORY_LAYOUT_INVALID');
  const linked = temp();
  const pl = initLocalProject(linked);
  const targetDir = join(linked, 'target-dir');
  mkdirSync(targetDir);
  symlinkDir(targetDir, join(pl.dataDir, 'residue.sqlite-journal'));
  assert.throws(() => resolveLocalProject({ cwd: linked, env: {} }), (error) => error.code === 'LAVATORY_LAYOUT_INVALID');
  const nonFile = temp();
  const pn = initLocalProject(nonFile);
  mkdirSync(join(pn.dataDir, 'docs.sqlite-wal'));
  assert.throws(() => resolveLocalProject({ cwd: nonFile, env: {} }), (error) => error.code === 'LAVATORY_LAYOUT_INVALID');
});
