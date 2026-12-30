import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildReport } from '../../src/cli/show-report.mjs';
import { createPathIndex } from '../../src/core/passive.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..', '..');
const CLI_PATH = path.resolve(REPO_ROOT, 'src', 'cli', 'cli.mjs');

function makeChildEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  delete env.LAVATORY_MODE;
  delete env.LAVATORY_WORKSPACE;
  return env;
}

function runJsonOk(args, cwd) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    env: makeChildEnv(),
  });
  assert.equal(res.error, undefined, `spawn failed: ${res.error?.message || ''}`);
  assert.equal(res.status, 0, `${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  return JSON.parse(res.stdout);
}

function createNoGitProject(t, projectId = 'show-files-fixture') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-show-files-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    `${JSON.stringify({ name: projectId, version: '1.0.0' }, null, 2)}\n`,
    'utf8',
  );
  const init = runJsonOk(
    [
      'init',
      '--workspace',
      dir,
      '--project',
      projectId,
      '--summary',
      'No-git fixture project',
      '--domain',
      'core:Core domain',
      '--json',
    ],
    dir,
  );
  assert.equal(init.ok, true);
  return dir;
}

function saveCard(dir, { key, category = 'note', domain = 'core', title, summary, body, expectedVersion = 0, supersedes }) {
  const args = [
    'save',
    '--workspace',
    dir,
    '--key',
    key,
    '--category',
    category,
    '--domain',
    domain,
    '--title',
    title || key,
    '--summary',
    summary,
    '--body',
    body || `Body for ${key}`,
    '--expected-version',
    String(expectedVersion),
    '--json',
  ];
  if (supersedes) args.push('--supersedes', supersedes);
  const res = runJsonOk(args, dir);
  assert.equal(res.ok, true);
  return res;
}

test('missing_file detects missing ./dir/file.ext and ./file.ext without git and clears after recovery', (t) => {
  const dir = createNoGitProject(t);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'present.ts'), 'export const ok = true;\n', 'utf8');

  saveCard(dir, {
    key: 'card-missing',
    summary: '检查 `./src/missing.ts`、`./root-missing.mjs` 与 `./src/present.ts`，重复 `./src/missing.ts` 去重。',
  });

  const before = buildReport({ workspace: dir });
  assert.equal(before.ok, true);
  const missingHints = before.hints.filter((h) => h.kind === 'missing_file');
  assert.deepEqual(missingHints, [
    { kind: 'missing_file', key: 'card-missing', recorded: './src/missing.ts', current: 'missing' },
    { kind: 'missing_file', key: 'card-missing', recorded: './root-missing.mjs', current: 'missing' },
  ]);

  fs.writeFileSync(path.join(dir, 'src', 'missing.ts'), 'export const recovered = true;\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'root-missing.mjs'), 'export default 1;\n', 'utf8');

  const after = buildReport({ workspace: dir });
  assert.equal(after.ok, true);
  assert.deepEqual(after.hints.filter((h) => h.kind === 'missing_file'), []);
});

test('missing_file ignores non-active cards, body/title, code fences, double backticks, and example contexts', (t) => {
  const dir = createNoGitProject(t);

  saveCard(dir, {
    key: 'card-superseded-old',
    summary: '旧卡引用 `./src/old-missing.ts`',
  });
  saveCard(dir, {
    key: 'card-superseded-new',
    summary: '新卡无缺失文件',
    supersedes: 'card-superseded-old',
  });
  saveCard(dir, {
    key: 'card-archived',
    summary: '归档卡引用 `./src/archived-missing.ts`',
  });
  runJsonOk(['archive', '--workspace', dir, '--key', 'card-archived', '--expected-version', '1', '--json'], dir);

  saveCard(dir, {
    key: 'card-noise-1',
    title: 'Title `./src/in-title.ts`',
    body: 'Body `./src/in-body.ts`',
    summary: '双反引号 ``./src/double.ts`` 围栏 ```ts\n`./src/fence.ts`\n```',
  });
  saveCard(dir, {
    key: 'card-noise-2',
    summary: '例如 `./src/ex1.ts`，比如 `./src/ex2.ts`，示例 `./src/ex3.ts`。',
  });
  saveCard(dir, {
    key: 'card-noise-3',
    summary: 'For example `./src/ex4.ts`, e.g. `./src/ex5.ts`, `./src/ex6.ts` (example).',
  });

  const report = buildReport({ workspace: dir });
  assert.equal(report.ok, true);
  assert.deepEqual(report.hints.filter((h) => h.kind === 'missing_file'), []);
});

test('missing_file rejects unsafe paths, wildcards, templates, node_modules, Windows device names, and ADS', (t) => {
  const dir = createNoGitProject(t);
  const summaries = [
    '`/abs/file.ts` `C:/win/file.ts` `src/no-dot-slash.ts` `./.git/config`',
    '`./.lavatory/state.json` `./src/.hidden/file.ts` `./../escape.ts` `./src/../a.ts`',
    '`./src\\backslash.ts` `https://example.com/a.ts` `./src/*.ts` `./src/file?.ts`',
    '`./src/[id].ts` `./src/${name}.ts` `./src/{{tpl}}.ts` `./src/<id>.ts`',
    '`./node_modules/pkg/index.js` `./CON.txt` `./src/nul.js` `./src/COM1.ts`',
    '`./src/file.ts:stream` `./no-ext` `./LPT9/a.ts`',
  ];
  summaries.forEach((summary, idx) => {
    saveCard(dir, { key: `card-reject-${idx}`, summary });
  });

  const report = buildReport({ workspace: dir });
  assert.equal(report.ok, true);
  assert.deepEqual(report.hints.filter((h) => h.kind === 'missing_file'), []);
});

test('missing_file rejects symlink/junction intermediates and non-ENOENT errors like ENOTDIR', (t) => {
  const dir = createNoGitProject(t);
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-outside-'));
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'regular-file'), 'not a dir\n', 'utf8');
  fs.symlinkSync(outsideDir, path.join(dir, 'linked-dir'), process.platform === 'win32' ? 'junction' : 'dir');

  saveCard(dir, {
    key: 'card-fs-errors',
    summary: '联接目录 `./linked-dir/missing.ts` 与非目录中间层 `./regular-file/child.ts` 不应误报。',
  });

  const report = buildReport({ workspace: dir });
  assert.equal(report.ok, true);
  assert.deepEqual(report.hints.filter((h) => h.kind === 'missing_file'), []);
});

test('missing_file caps total unique filesystem checks per report', (t) => {
  const dir = createNoGitProject(t);
  let idx = 0;
  for (let c = 0; c < 30; c += 1) {
    const refs = [];
    for (let j = 0; j < 8; j += 1) {
      refs.push(`\`./a/m${idx}.ts\``);
      idx += 1;
    }
    saveCard(dir, {
      key: `card-cap-${c}`,
      summary: refs.join(' '),
    });
  }

  const report = buildReport({ workspace: dir });
  assert.equal(report.ok, true);
  const missingHints = report.hints.filter((h) => h.kind === 'missing_file');
  assert.equal(missingHints.length, 200);
});

test('patch --summary adds ./src/proof.mjs without changing waypoints or body and drives missing_file', (t) => {
  const dir = createNoGitProject(t);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'trigger.mjs'), 'export const trigger = true;\n', 'utf8');

  const key = 'card-decision-proof';
  const saved = runJsonOk(
    [
      'save',
      '--workspace',
      dir,
      '--key',
      key,
      '--category',
      'decision',
      '--domain',
      'core',
      '--title',
      'Decision proof path',
      '--summary',
      '保留触发器校验语义。',
      '--body',
      'Decision body: keep trigger behavior unchanged.',
      '--waypoint',
      'src/trigger.mjs',
      '--expected-version',
      '0',
      '--json',
    ],
    dir,
  );
  assert.equal(saved.ok, true);

  const firstRead = runJsonOk(['read', key, '--workspace', dir, '--full', '--json'], dir);
  assert.equal(firstRead.ok, true);
  assert.equal(firstRead.cards.length, 1);
  const beforeCard = firstRead.cards[0];
  assert.equal(beforeCard.key, key);
  assert.equal(beforeCard.status, 'active');
  assert.equal(beforeCard.category, 'decision');
  assert.equal(beforeCard.version, 1);
  assert.deepEqual(beforeCard.waypoints, ['src/trigger.mjs']);

  const updatedSummary = `${beforeCard.summary} 证据见 \`./src/proof.mjs\``;
  const patched = runJsonOk(
    [
      'patch',
      '--workspace',
      dir,
      '--key',
      key,
      '--summary',
      updatedSummary,
      '--expected-version',
      String(beforeCard.version),
      '--json',
    ],
    dir,
  );
  assert.equal(patched.ok, true);

  const secondRead = runJsonOk(['read', key, '--workspace', dir, '--full', '--json'], dir);
  assert.equal(secondRead.ok, true);
  assert.equal(secondRead.cards.length, 1);
  const afterCard = secondRead.cards[0];
  assert.equal(afterCard.body, beforeCard.body);
  assert.deepEqual(afterCard.waypoints, beforeCard.waypoints);
  assert.equal(afterCard.summary, updatedSummary);
  assert.equal(afterCard.version, beforeCard.version + 1);

  const index = createPathIndex({ root: dir, cards: [afterCard] });
  assert.deepEqual(
    index.match({
      host: 'claude',
      sid: 's1',
      agent: 'main',
      cwd: dir,
      paths: ['src/trigger.mjs'],
    }),
    [{ key: afterCard.key, version: afterCard.version, depth: 2, fallback: false }],
  );
  assert.deepEqual(
    index.match({
      host: 'claude',
      sid: 's1',
      agent: 'main',
      cwd: dir,
      paths: ['src/proof.mjs'],
    }),
    [],
  );

  const before = buildReport({ workspace: dir });
  assert.equal(before.ok, true);
  assert.deepEqual(
    before.hints.filter((h) => h.kind === 'missing_file'),
    [{ kind: 'missing_file', key: afterCard.key, recorded: './src/proof.mjs', current: 'missing' }],
  );

  fs.writeFileSync(path.join(dir, 'src', 'proof.mjs'), 'export const proof = true;\n', 'utf8');
  const after = buildReport({ workspace: dir });
  assert.equal(after.ok, true);
  assert.deepEqual(after.hints.filter((h) => h.kind === 'missing_file'), []);
});
