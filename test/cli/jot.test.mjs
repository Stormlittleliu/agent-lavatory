import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  archiveCard,
  initWorkspace,
  jotNote,
  makeJotKey,
  readCards,
  saveCard,
} from '../../src/core/lav-engine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(HERE, '../../src/cli/cli.mjs');

function withTempWorkspace(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'lav-jot-'));
  try {
    const init = initWorkspace({ workspace: dir, projectId: 'jot-test', projectSummary: 'jot tests' });
    assert.equal(init.ok, true);
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function hasLoneSurrogate(str) {
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = str.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

test('jotNote creates ordinary private note with deterministic hash key and refreshes HANDOFF', () => {
  withTempWorkspace((dir) => {
    const text = '记住 Windows SQLite 不要跨空闲会话持锁';
    const expectedKey = makeJotKey(text);
    assert.match(expectedKey, /^jot-[a-f0-9]{16}$/);

    const res = jotNote({ workspace: dir, text });
    assert.equal(res.ok, true);
    assert.equal(res.action, 'created');
    assert.equal(res.duplicate, false);
    assert.equal(res.card.key, expectedKey);
    assert.equal(res.card.category, 'note');
    assert.equal(res.card.domain, 'global');
    assert.equal(res.card.epistemic, 'observation');
    assert.equal(res.card.promotable, false);
    assert.equal(res.card.version, 1);
    assert.equal(res.card.body, text);

    const handoffPath = path.join(dir, '.lavatory', 'HANDOFF.md');
    assert.equal(existsSync(handoffPath), true);
    const handoff = readFileSync(handoffPath, 'utf8');
    assert.ok(handoff.includes(expectedKey), 'HANDOFF should include the new jot key');
  });
});

test('jotNote exact duplicate is idempotent and does not bump version (including CRLF vs LF)', () => {
  withTempWorkspace((dir) => {
    const first = jotNote({ workspace: dir, text: '第一行\n第二行' });
    assert.equal(first.ok, true);
    assert.equal(first.action, 'created');
    assert.equal(first.duplicate, false);
    assert.equal(first.card.version, 1);

    const dup = jotNote({ workspace: dir, text: '  第一行\r\n第二行  ' });
    assert.equal(dup.ok, true);
    assert.equal(dup.action, 'duplicate');
    assert.equal(dup.duplicate, true);
    assert.equal(dup.card.key, first.card.key);
    assert.equal(dup.card.version, 1);

    const stored = readCards({ workspace: dir, keys: [first.card.key], full: true });
    assert.equal(stored.ok, true);
    assert.equal(stored.cards[0].version, 1);
  });
});

test('jotNote rejects empty, whitespace, NUL, lone surrogate, and overlong inputs', () => {
  withTempWorkspace((dir) => {
    for (const bad of [undefined, null, '', '   \n\t  ', 'bad\u0000text', 'lone-\ud800-surrogate', 'x'.repeat(32001)]) {
      const res = jotNote({ workspace: dir, text: bad });
      assert.equal(res.ok, false);
      assert.equal(res.code, 'INVALID_INPUT');
    }
  });
});

test('jotNote rejects archived note without recreating or modifying it', () => {
  withTempWorkspace((dir) => {
    const text = '临时观察，稍后归档';
    const created = jotNote({ workspace: dir, text });
    assert.equal(created.ok, true);
    assert.equal(created.card.version, 1);

    const archived = archiveCard({ workspace: dir, key: created.card.key, expectedVersion: 1 });
    assert.equal(archived.ok, true);
    assert.equal(archived.card.version, 2);

    const again = jotNote({ workspace: dir, text });
    assert.equal(again.ok, false);
    assert.equal(again.code, 'JOT_ARCHIVED');

    const stored = readCards({ workspace: dir, keys: [created.card.key], full: true });
    assert.equal(stored.ok, true);
    assert.equal(stored.cards[0].status, 'archived');
    assert.equal(stored.cards[0].version, 2);
  });
});

test('jotNote refuses to overwrite existing decision card on same deterministic key', () => {
  withTempWorkspace((dir) => {
    const text = '受保护的决策碰撞测试文本';
    const key = makeJotKey(text);
    const decision = saveCard({
      workspace: dir,
      key,
      category: 'decision',
      domain: 'global',
      title: 'Existing Decision',
      summary: 'Do not overwrite this decision',
      body: 'Original decision body',
      expectedVersion: 0,
    });
    assert.equal(decision.ok, true);

    const attempt = jotNote({ workspace: dir, text });
    assert.equal(attempt.ok, false);
    assert.equal(attempt.code, 'JOT_COLLISION');

    const stored = readCards({ workspace: dir, keys: [key], full: true });
    assert.equal(stored.ok, true);
    assert.equal(stored.cards[0].category, 'decision');
    assert.equal(stored.cards[0].body, 'Original decision body');
    assert.equal(stored.cards[0].version, 1);
  });
});

test('jotNote refuses to overwrite existing note with different content (hash collision)', () => {
  withTempWorkspace((dir) => {
    const text = '新的哈希碰撞文本';
    const key = makeJotKey(text);
    const existing = saveCard({
      workspace: dir,
      key,
      category: 'note',
      domain: 'global',
      title: 'Existing Note',
      summary: 'Different existing body',
      body: 'Different body content',
      epistemic: 'observation',
      expectedVersion: 0,
    });
    assert.equal(existing.ok, true);

    const attempt = jotNote({ workspace: dir, text });
    assert.equal(attempt.ok, false);
    assert.equal(attempt.code, 'JOT_COLLISION');

    const stored = readCards({ workspace: dir, keys: [key], full: true });
    assert.equal(stored.ok, true);
    assert.equal(stored.cards[0].body, 'Different body content');
    assert.equal(stored.cards[0].version, 1);
  });
});

test('jotNote handles special characters, multiline, and surrogate-safe conservative truncation', () => {
  withTempWorkspace((dir) => {
    const longEmojiLine = `  \n${'🚀'.repeat(40)} "quotes" 'single' \\slash\`tick\` *md*\n第二行详情: SELECT * FROM cards;`;
    const res = jotNote({ workspace: dir, text: longEmojiLine });
    assert.equal(res.ok, true);
    assert.equal(hasLoneSurrogate(res.card.title), false);
    assert.equal(hasLoneSurrogate(res.card.summary), false);
    assert.ok(res.card.title.length <= 60);
    assert.ok(res.card.title.endsWith('…'));
    assert.ok(res.card.summary.length <= 120);
    assert.ok(res.card.summary.endsWith('…'));
    assert.ok(res.card.body.includes('SELECT * FROM cards;'));
    assert.ok(res.card.body.includes('\n第二行详情'));
  });
});

test('CLI jot, help write, and project thin shim .lavatory/tools/lav.mjs all work', () => {
  withTempWorkspace((dir) => {
    const helpRes = spawnSync(process.execPath, [CLI_PATH, 'help', 'write'], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /lavatory jot/);

    const cliCreate = spawnSync(
      process.execPath,
      [CLI_PATH, 'jot', '--workspace', dir, '--json', 'CLI 速记内容'],
      { cwd: dir, encoding: 'utf8' },
    );
    assert.equal(cliCreate.status, 0, cliCreate.stderr);
    const createdJson = JSON.parse(cliCreate.stdout);
    assert.equal(createdJson.ok, true);
    assert.equal(createdJson.action, 'created');
    assert.equal(createdJson.card.version, 1);

    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const shimDup = spawnSync(
      process.execPath,
      [shimPath, 'jot', '--json', 'CLI 速记内容'],
      { cwd: dir, encoding: 'utf8' },
    );
    assert.equal(shimDup.status, 0, shimDup.stderr);
    const dupJson = JSON.parse(shimDup.stdout);
    assert.equal(dupJson.ok, true);
    assert.equal(dupJson.action, 'duplicate');
    assert.equal(dupJson.duplicate, true);
    assert.equal(dupJson.card.key, createdJson.card.key);
    assert.equal(dupJson.card.version, 1);
  });
});

test('CLI jot supports -- before leading-dash body, --workspace before/after --json, and rejects missing --workspace without writing default project', () => {
  withTempWorkspace((dir) => {
    const dashBody = '--leading-dash-note --json';
    const dashRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'jot', '--workspace', dir, '--json', '--', '--leading-dash-note', '--json'],
      { cwd: dir, encoding: 'utf8' },
    );
    assert.equal(dashRes.status, 0, dashRes.stderr);
    const dashJson = JSON.parse(dashRes.stdout);
    assert.equal(dashJson.ok, true);
    assert.equal(dashJson.action, 'created');
    assert.equal(dashJson.card.body, dashBody);

    const wsFirstRes = spawnSync(
      process.execPath,
      [CLI_PATH, '--workspace', dir, 'jot', '--json', 'flag before cmd'],
      { cwd: dir, encoding: 'utf8' },
    );
    assert.equal(wsFirstRes.status, 0, wsFirstRes.stderr);
    const wsFirstJson = JSON.parse(wsFirstRes.stdout);
    assert.equal(wsFirstJson.ok, true);
    assert.equal(wsFirstJson.card.body, 'flag before cmd');

    const beforeKeys = new Set(readCards({ workspace: dir, all: true }).cards.map((c) => c.key));
    const missingCases = [
      [CLI_PATH, 'jot', 'should-not-write', '--workspace'],
      [CLI_PATH, 'jot', '--workspace', '--json', 'should-not-write'],
      [CLI_PATH, 'jot', '--workspace=', 'should-not-write'],
      [CLI_PATH, 'jot', '--workspace', '   ', 'should-not-write'],
      [CLI_PATH, 'jot', '--workspace', '--', '--should-not-write'],
      [CLI_PATH, '--workspace', '--json', 'jot', 'should-not-write'],
    ];
    for (const args of missingCases) {
      const bad = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
      assert.equal(bad.status, 1, `expected exit 1 for ${args.join(' ')}`);
    }
    const afterKeys = new Set(readCards({ workspace: dir, all: true }).cards.map((c) => c.key));
    assert.deepEqual(afterKeys, beforeKeys, 'missing --workspace must never write to the default project');
  });
});

test('jotNote multiline summary stays single-line in HANDOFF and TTY-safe in receipts', () => {
  withTempWorkspace((dir) => {
    const multiline = '第一行\u001b[31m标题\u001b[0m\n第二行内容\r\n第三行';
    const created = jotNote({ workspace: dir, text: multiline });
    assert.equal(created.ok, true);
    assert.equal(created.card.title.includes('\n'), false);
    assert.equal(created.card.summary.includes('\n'), false);
    assert.equal(created.card.summary.includes('\r'), false);

    const handoff = readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.ok(handoff.includes(created.card.key));
    const summaryLine = handoff.split('\n').find((line) => line.startsWith('> ') && line.includes('第二行内容'));
    assert.ok(summaryLine, 'HANDOFF inline summary line should be present on a single line');
    assert.equal(summaryLine.includes('\r'), false);
  });
});

test('CLI jot rejects bypasses via unknown leading flags, -- jot, duplicate --workspace/--root, and --workspace/--root conflicts without writing', () => {
  withTempWorkspace((dirA) => {
    withTempWorkspace((dirB) => {
      const beforeA = new Set(readCards({ workspace: dirA, all: true }).cards.map((c) => c.key));
      const beforeB = new Set(readCards({ workspace: dirB, all: true }).cards.map((c) => c.key));

      const invalidCases = [
        { args: [CLI_PATH, '--unknown=1', 'jot', '--workspace', dirA, '--json', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '--unknown', '--json=true', 'jot', '--workspace', dirA, 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '--unknown', '--json', 'jot', '--workspace', dirA, 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '--unknown', '--json', 'jot', '--workspace', dirA, 'init'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '--unknown', 'jot', '--workspace', dirA, '--json', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '-x', 'jot', '--workspace', dirA, '--json', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '-x', '--json', 'jot', '--workspace', dirA, 'init'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '--workspace', dirA, '--unknown=1', 'jot', '--json', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '--', 'jot', 'should-not-write'], code: 'INVALID_INPUT', json: false },
        { args: [CLI_PATH, '--json', '--', 'jot', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '--unknown', '--json', '--', 'jot', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '--workspace', dirA, '--json', '--', 'jot', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, 'jot', '--workspace', dirA, '--workspace', dirB, '--json', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, 'jot', '--workspace', dirA, `--workspace=${dirB}`, '--json', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '--workspace', dirA, 'jot', '--workspace', dirB, '--json', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, 'jot', '--root', dirA, '--root', dirB, '--json', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, 'jot', '--workspace', dirA, '--root', dirB, '--json', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, '--workspace', dirA, '--root', dirB, 'jot', '--json', 'should-not-write'], code: 'INVALID_INPUT', json: true },
        { args: [CLI_PATH, 'jot', `--workspace=${dirA}`, `--root=${dirB}`, '--json', 'should-not-write'], code: 'INVALID_INPUT', json: true },
      ];

      for (const { args, code, json } of invalidCases) {
        const res = spawnSync(process.execPath, args, { cwd: dirA, encoding: 'utf8' });
        assert.equal(res.status, 1, `expected exit 1 for ${args.join(' ')}`);
        if (json) {
          const parsed = JSON.parse(res.stdout);
          assert.equal(parsed.ok, false, `expected ok=false for ${args.join(' ')}`);
          assert.equal(parsed.code, code, `expected ${code} for ${args.join(' ')}`);
        } else {
          assert.match(res.stderr, new RegExp(`^${code}:`), `expected ${code} on stderr for ${args.join(' ')}`);
        }
      }

      const afterA = new Set(readCards({ workspace: dirA, all: true }).cards.map((c) => c.key));
      const afterB = new Set(readCards({ workspace: dirB, all: true }).cards.map((c) => c.key));
      assert.deepEqual(afterA, beforeA, 'invalid jot invocations must not write to dirA');
      assert.deepEqual(afterB, beforeB, 'invalid jot invocations must not write to dirB');

      const searchCompat = spawnSync(process.execPath, [CLI_PATH, '--json', 'search', 'jot'], {
        cwd: dirA,
        encoding: 'utf8',
      });
      assert.equal(searchCompat.status, 0, searchCompat.stderr);
      const searchJson = JSON.parse(searchCompat.stdout);
      assert.equal(searchJson.ok, true);
    });
  });
});
