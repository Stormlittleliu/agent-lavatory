import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI_PATH = path.resolve(REPO_ROOT, 'src', 'cli', 'cli.mjs');
const GIT_ENV_KEYS = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
];
const withTmp = (prefix, fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
function childEnv(overrides = {}) {
  const env = { ...process.env };
  for (const k of ['LAVATORY_MODE', 'LAVATORY_WORKSPACE', 'LAVATORY_CONFIG_DIR', 'LAVATORY_MD_NUDGE', ...GIT_ENV_KEYS]) delete env[k];
  for (const k of Object.keys(env)) if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(k)) delete env[k];
  for (const [k, v] of Object.entries(overrides)) v === undefined ? delete env[k] : (env[k] = v);
  return env;
}
const runNode = (entry, args, { cwd = REPO_ROOT, env } = {}) =>
  spawnSync(process.execPath, [entry, ...args], { cwd, encoding: 'utf8', timeout: 15000, env: childEnv(env), windowsHide: true });
const runCli = (args, opts) => runNode(CLI_PATH, args, opts);
const runShim = (shim, args, opts) => runNode(shim, args, opts);
function runGit(dir, args) {
  const res = spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 15000, env: childEnv(), windowsHide: true });
  assert.equal(res.error, undefined, res.error?.message);
  assert.equal(res.status, 0, res.stderr || res.stdout);
}
const initRepo = (dir) => { fs.mkdirSync(dir, { recursive: true }); runGit(dir, ['init', '--quiet']); return dir; };
const parseLine = (raw, label) => {
  const s = String(raw ?? '').replace(/\r?\n$/, '');
  assert.ok(s.length > 0 && !/[\r\n]/.test(s), `${label}: expected single-line JSON, got: ${raw}`);
  return JSON.parse(s);
};
function assertOk(res, status, label = 'setup') {
  assert.equal(res.error, undefined, `${label}: ${res.error?.message ?? ''}`);
  assert.equal(res.status, 0, `${label}: exit ${res.status}\n${res.stdout}\n${res.stderr}`);
  assert.deepEqual(parseLine(res.stdout, label), {
    ok: true, status, git_privacy: 'ignored', handoff: 'present', map: true, host: 'not_configured_by_setup',
  });
}
function assertFail(res, label = 'setup', forbidden = []) {
  assert.equal(res.error, undefined, `${label}: ${res.error?.message ?? ''}`);
  assert.notEqual(res.status, 0, `${label}: expected non-zero\n${res.stdout}\n${res.stderr}`);
  const body = parseLine(res.stdout, label);
  assert.equal(body.ok, false, `${label}: ${JSON.stringify(body)}`);
  assert.ok(typeof body.code === 'string' && body.code.trim().length > 0, `${label}: missing code`);
  const out = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  for (const tok of forbidden.filter(Boolean)) {
    for (const v of [tok, tok.replaceAll('\\', '/')]) assert.equal(out.includes(v), false, `${label}: leaked ${v}`);
  }
}
function trySymlink(target, link, kind) {
  try { fs.symlinkSync(target, link, kind); return true; } catch (e) {
    if (e?.code !== 'EPERM' && e?.code !== 'EACCES') throw e;
    if (kind !== 'dir' || process.platform !== 'win32') return false;
    try { fs.symlinkSync(target, link, 'junction'); return true; } catch (je) {
      if (je?.code === 'EPERM' || je?.code === 'EACCES') return false;
      throw je;
    }
  }
}
const stripIgnore = (repo) => {
  for (const rel of ['.gitignore', path.join('.git', 'info', 'exclude')]) {
    const p = path.join(repo, rel);
    if (fs.existsSync(p)) fs.writeFileSync(p, fs.readFileSync(p, 'utf8').split(/\r?\n/).filter((l) => !/\.lavatory/i.test(l)).join('\n'), 'utf8');
  }
};

test('setup installs on spaced/Chinese path without touching host config and shim works', () => {
  withTmp('lav-setup-cn-', (tmp) => {
    const repo = initRepo(path.join(tmp, '测试 项目空间')), cwd = path.join(tmp, 'cwd'), home = path.join(tmp, 'home');
    fs.mkdirSync(cwd); fs.mkdirSync(home);
    const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), LAVATORY_CONFIG_DIR: path.join(home, 'lav-config') };
    assertOk(runCli(['setup', '--workspace', repo, '--json'], { cwd, env }), 'installed', 'fresh');
    const lav = path.join(repo, '.lavatory'), handoff = path.join(lav, 'HANDOFF.md'), shim = path.join(lav, 'tools', 'lav.mjs');
    for (const [p, isDir] of [[lav, true], [handoff, false], [shim, false]]) {
      const st = fs.lstatSync(p);
      assert.equal(isDir ? st.isDirectory() : st.isFile(), true);
      assert.equal(st.isSymbolicLink(), false);
    }
    assert.deepEqual(fs.readdirSync(home), []);
    assert.equal(JSON.parse(runShim(shim, ['map', '--json'], { cwd, env }).stdout).ok, true);
    const sentinel = '跨目录中文路径 shim 读写验证 SENTINEL_INIT_01';
    assert.equal(JSON.parse(runShim(shim, ['save', '--key', 'setup-smoke', '--category', 'note', '--domain', 'global', '--title', '安装冒烟', '--summary', '验证 shim 可用', '--body', sentinel, '--json'], { cwd, env }).stdout).ok, true);
    assert.equal(JSON.parse(runShim(shim, ['read', 'setup-smoke', '--full', '--json'], { cwd, env }).stdout).cards[0].body, sentinel);
  });
});

test('setup rerun returns already_ready and leaves existing cards, handoff, shim, and engine unchanged', () => {
  withTmp('lav-setup-rerun-', (tmp) => {
    const repo = initRepo(path.join(tmp, '重跑 项目')), cwd = path.join(tmp, 'cwd');
    fs.mkdirSync(cwd);
    assertOk(runCli(['setup', '--workspace', repo, '--json'], { cwd }), 'installed', 'first');
    const shim = path.join(repo, '.lavatory', 'tools', 'lav.mjs');
    const files = [path.join(repo, '.lavatory', 'HANDOFF.md'), shim, path.join(repo, '.lavatory', '.internal', 'lav-engine.mjs')];
    const sentinel = 'PRESERVE_BODY_SENTINEL_7e4c 必须保留';
    assert.equal(runShim(shim, ['save', '--key', 'keep-me', '--category', 'decision', '--domain', 'global', '--title', '保留决策', '--summary', '重跑不得覆盖', '--body', sentinel, '--json'], { cwd }).status, 0);
    const snap = files.map((p) => [p, fs.readFileSync(p, 'utf8')]);
    assert.ok(snap[0][1].includes('keep-me'));
    assertOk(runCli(['setup', '--workspace', repo, '--json'], { cwd }), 'already_ready', 'second');
    const card = JSON.parse(runShim(shim, ['read', 'keep-me', '--full', '--json'], { cwd }).stdout).cards[0];
    assert.equal(card.version, 1); assert.equal(card.body, sentinel);
    for (const [p, before] of snap) assert.equal(fs.readFileSync(p, 'utf8'), before, `${path.basename(p)} changed`);
  });
});

test('setup rejects tampered shim-only or engine-only without executing or repairing', () => {
  for (const [label, rel] of [['tampered shim only', ['tools', 'lav.mjs']], ['tampered engine only', ['.internal', 'lav-engine.mjs']]]) {
    withTmp('lav-setup-tamper-', (tmp) => {
      const repo = initRepo(path.join(tmp, 'repo')), marker = path.join(tmp, 'SHOULD_NOT_EXIST.txt');
      assertOk(runCli(['setup', '--workspace', repo, '--json']), 'installed', `init ${label}`);
      const target = path.join(repo, '.lavatory', ...rel);
      const payload = `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, 'executed', 'utf8');\nconsole.log('{"ok":true}');\n`;
      fs.writeFileSync(target, payload, 'utf8');
      assertFail(runCli(['setup', '--workspace', repo, '--json']), label, [repo, marker]);
      assert.equal(fs.existsSync(marker), false, `${label}: must not execute`);
      assert.equal(fs.readFileSync(target, 'utf8'), payload, `${label}: must not repair`);
    });
  }
});

test('setup rejects invalid args, wrong order, extra args, and git env overrides', () => {
  withTmp('lav-setup-args-', (tmp) => {
    const repo = initRepo(path.join(tmp, 'SECRET_ARGS_DIR_9a1b')), other = initRepo(path.join(tmp, 'OTHER_GIT_DIR'));
    for (const a of [
      ['setup'], ['setup', '--json'], ['setup', '--workspace', repo], ['setup', '--json', '--workspace', repo],
      ['setup', `--workspace=${repo}`, '--json'], ['setup', '--workspace', repo, '--json=true'],
      ['setup', '--workspace', repo, '--json', '--extra'], ['setup', '--workspace', repo, 'extra', '--json'],
      ['--workspace', repo, 'setup', '--json'], ['setup', '--workspace', '', '--json'],
      ['setup', '--workspace', repo, '--workspace', repo, '--json'], ['setup', '--workspace', repo, '--json', '--json'],
    ]) assertFail(runCli(a), JSON.stringify(a), [repo, 'SECRET_ARGS_DIR_9a1b']);
    for (const [k, env] of [
      ['GIT_DIR', { GIT_DIR: path.join(other, '.git') }], ['GIT_WORK_TREE', { GIT_WORK_TREE: other }],
      ['GIT_CONFIG_COUNT', { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'false' }],
    ]) assertFail(runCli(['setup', '--workspace', repo, '--json'], { env }), `env:${k}`, [repo, other]);
    assert.equal(fs.existsSync(path.join(repo, '.lavatory')), false);
  });
});

test('setup rejects missing, file, relative, non-git, and git-subdir workspaces', () => {
  withTmp('lav-setup-dir-', (tmp) => {
    const missing = path.join(tmp, 'SECRET_MISSING_2b4c'), file = path.join(tmp, 'SECRET_FILE_5d6e.txt');
    const plain = path.join(tmp, 'SECRET_PLAIN_7f8g'), repo = initRepo(path.join(tmp, 'SECRET_REPO_1h2j')), sub = path.join(repo, 'SECRET_SUB_3k4m');
    fs.writeFileSync(file, 'SECRET_FILE_BODY_SENTINEL', 'utf8'); fs.mkdirSync(plain); fs.mkdirSync(sub);
    for (const [label, ws, forbid] of [
      ['missing', missing, [missing, 'SECRET_MISSING_2b4c']], ['file', file, [file, 'SECRET_FILE_5d6e.txt', 'SECRET_FILE_BODY_SENTINEL']],
      ['relative', path.basename(repo), [repo, 'SECRET_REPO_1h2j']], ['non-git', plain, [plain, 'SECRET_PLAIN_7f8g']], ['subdir', sub, [sub, 'SECRET_SUB_3k4m']],
    ]) assertFail(runCli(['setup', '--workspace', ws, '--json'], { cwd: tmp }), label, forbid);
    for (const d of [plain, sub, repo]) assert.equal(fs.existsSync(path.join(d, '.lavatory')), false);
  });
});

test('setup rejects incomplete, corrupted, or git-exposed stores without repairing', () => {
  withTmp('lav-setup-store-', (tmp) => {
    const bare = initRepo(path.join(tmp, 'SECRET_BARE_11a'));
    fs.mkdirSync(path.join(bare, '.lavatory')); fs.writeFileSync(path.join(bare, '.lavatory', 'note.txt'), 'BARE_SENTINEL_111', 'utf8');
    assertFail(runCli(['setup', '--workspace', bare, '--json']), 'bare', [bare, 'SECRET_BARE_11a', 'BARE_SENTINEL_111']);
    assert.equal(fs.existsSync(path.join(bare, '.lavatory', 'HANDOFF.md')), false);
    for (const [name, rel] of [['no-handoff', ['HANDOFF.md']], ['no-shim', ['tools', 'lav.mjs']]]) {
      const r = initRepo(path.join(tmp, `SECRET_${name}`)); assertOk(runCli(['setup', '--workspace', r, '--json']), 'installed', name);
      const p = path.join(r, '.lavatory', ...rel); fs.rmSync(p);
      assertFail(runCli(['setup', '--workspace', r, '--json']), name, [r, `SECRET_${name}`]); assert.equal(fs.existsSync(p), false);
    }
    const badDb = initRepo(path.join(tmp, 'SECRET_DB_44d')); assertOk(runCli(['setup', '--workspace', badDb, '--json']), 'installed', 'init-db');
    const dbRel = fs.readdirSync(path.join(badDb, '.lavatory'), { recursive: true }).find((e) => typeof e === 'string' && /\.(db|sqlite|sqlite3)$/i.test(e));
    const dbPath = path.join(badDb, '.lavatory', dbRel); fs.writeFileSync(dbPath, 'CORRUPT_DB_SENTINEL_444', 'utf8');
    assertFail(runCli(['setup', '--workspace', badDb, '--json']), 'corrupt-db', [badDb, 'CORRUPT_DB_SENTINEL_444']);
    assert.equal(fs.readFileSync(dbPath, 'utf8'), 'CORRUPT_DB_SENTINEL_444');
    const tracked = initRepo(path.join(tmp, 'SECRET_TRACKED_55e')); assertOk(runCli(['setup', '--workspace', tracked, '--json']), 'installed', 'init-tracked');
    runGit(tracked, ['add', '-f', '.lavatory/HANDOFF.md']); assertFail(runCli(['setup', '--workspace', tracked, '--json']), 'tracked', [tracked, 'SECRET_TRACKED_55e']);
    const unignored = initRepo(path.join(tmp, 'SECRET_UNIGNORED_66f')); assertOk(runCli(['setup', '--workspace', unignored, '--json']), 'installed', 'init-unignored');
    stripIgnore(unignored); assertFail(runCli(['setup', '--workspace', unignored, '--json']), 'unignored', [unignored, 'SECRET_UNIGNORED_66f']);
  });
});

test('setup rejects symlinked workspace, .lavatory dir, .gitignore, shim, and handoff', async (t) => {
  await t.test('directory symlinks/junctions', (st) => withTmp('lav-setup-dirlink-', (tmp) => {
    const target = initRepo(path.join(tmp, 'SECRET_TARGET_77g')), linkRepo = path.join(tmp, 'SECRET_LINK_78h');
    const lavRepo = initRepo(path.join(tmp, 'SECRET_LAV_79i')), extLav = path.join(tmp, 'SECRET_EXT_LAV_80j'); fs.mkdirSync(extLav);
    let ran = false;
    if (trySymlink(target, linkRepo, 'dir')) { ran = true; assertFail(runCli(['setup', '--workspace', linkRepo, '--json']), 'symlink-repo', [linkRepo, target]); }
    if (trySymlink(extLav, path.join(lavRepo, '.lavatory'), 'dir')) { ran = true; assertFail(runCli(['setup', '--workspace', lavRepo, '--json']), 'symlink-lav', [lavRepo, extLav]); }
    if (!ran) st.skip('OS denied creating directory symlinks/junctions');
  }));
  await t.test('file symlinks (.gitignore, shim, HANDOFF.md)', (st) => withTmp('lav-setup-filelink-', (tmp) => {
    const ext = path.join(tmp, 'SECRET_EXT_82l.txt'); fs.writeFileSync(ext, 'SYMLINK_SECRET_822', 'utf8');
    const giRepo = initRepo(path.join(tmp, 'SECRET_GI_LINK')); let ran = false;
    if (trySymlink(ext, path.join(giRepo, '.gitignore'), 'file')) {
      ran = true; assertFail(runCli(['setup', '--workspace', giRepo, '--json']), 'symlink-gitignore', [giRepo, ext, 'SYMLINK_SECRET_822']);
      assert.equal(fs.existsSync(path.join(giRepo, '.lavatory')), false);
    }
    const repo = initRepo(path.join(tmp, 'SECRET_FILE_LINK_81k')); assertOk(runCli(['setup', '--workspace', repo, '--json']), 'installed', 'init-file-link');
    for (const rel of [['tools', 'lav.mjs'], ['HANDOFF.md']]) {
      const p = path.join(repo, '.lavatory', ...rel), orig = fs.readFileSync(p, 'utf8'); fs.rmSync(p);
      if (trySymlink(ext, p, 'file')) { ran = true; assertFail(runCli(['setup', '--workspace', repo, '--json']), `symlink-${rel.at(-1)}`, [repo, ext, 'SYMLINK_SECRET_822']); fs.rmSync(p); }
      fs.writeFileSync(p, orig, 'utf8');
    }
    if (!ran) st.skip('Windows/OS restricted file symlink creation (.gitignore, shim, HANDOFF.md)');
  }));
});

test('setup allows Codex http/credential GIT_CONFIG_COUNT entries but rejects when GIT_INDEX_FILE is also set', () => {
  withTmp('lav-setup-codex-env-', (tmp) => {
    const allowedRepo = initRepo(path.join(tmp, 'SECRET_CODEX_OK_1'));
    const mixedRepo = initRepo(path.join(tmp, 'SECRET_CODEX_MIX_2'));
    const fakeIndex = path.join(tmp, 'SECRET_INDEX_FILE');
    const codexEnv = {
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'http.https://example.invalid.extraheader',
      GIT_CONFIG_VALUE_0: 'AUTHORIZATION: bearer DUMMY_TOKEN_NOT_REAL',
      GIT_CONFIG_KEY_1: 'credential.https://example.invalid.helper',
      GIT_CONFIG_VALUE_1: '',
    };
    assertOk(runCli(['setup', '--workspace', allowedRepo, '--json'], { env: codexEnv }), 'installed', 'codex-http-credential');
    assertFail(
      runCli(['setup', '--workspace', mixedRepo, '--json'], { env: { ...codexEnv, GIT_INDEX_FILE: fakeIndex } }),
      'codex-with-git-index-file',
      [mixedRepo, fakeIndex, 'DUMMY_TOKEN_NOT_REAL'],
    );
    assert.equal(fs.existsSync(path.join(mixedRepo, '.lavatory')), false);
  });
});
