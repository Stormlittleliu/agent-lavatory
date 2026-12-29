import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  initWorkspace,
  setFocus,
  saveCard,
  archiveCard,
  renderHandoff,
} from '../../src/core/lav-engine.mjs';

function makeTempDir(prefix = 'lav-handoff-recent-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function withWorkspaceDb(workspace, fn) {
  const dbPath = path.join(workspace, '.lavatory', '.internal', 'lavatory.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 3000;');
    return fn(db);
  } finally {
    db.close();
  }
}

function setCardUpdatedAt(workspace, key, iso) {
  withWorkspaceDb(workspace, (db) => {
    db.prepare('UPDATE cards SET updated_at = ? WHERE key = ?').run(iso, key);
  });
}

function readHandoff(workspace) {
  return fs.readFileSync(path.join(workspace, '.lavatory', 'HANDOFF.md'), 'utf8');
}

function extractSection(markdown, heading) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('## ')) {
      end = i;
      break;
    }
  }
  return {
    start,
    end,
    lines: lines.slice(start + 1, end).filter((line) => line.trim().length > 0),
    text: lines.slice(start + 1, end).join('\n'),
  };
}

function extractBullets(section) {
  if (!section) return [];
  return section.lines.filter((line) => line.startsWith('- '));
}

function extractBulletKeys(bullets) {
  return bullets
    .map((line) => {
      const m = line.match(/`([a-z0-9][a-z0-9._-]*)`/);
      return m ? m[1] : null;
    })
    .filter(Boolean);
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count += 1;
    idx += needle.length;
  }
  return count;
}

function seedLargeWorkspace(dir, { totalCards = 20 } = {}) {
  const init = initWorkspace({
    workspace: dir,
    projectId: 'large-handoff-demo',
    projectSummary: 'Contract test project for HANDOFF Recent Changes.',
    domains: {
      alpha: 'Alpha subsystem',
      beta: 'Beta subsystem',
      gamma: 'Gamma subsystem',
    },
  });
  assert.equal(init.ok, true);

  const domains = ['alpha', 'beta', 'gamma'];
  for (let i = 1; i <= totalCards; i += 1) {
    const key = `card-${String(i).padStart(2, '0')}`;
    const dom = domains[(i - 1) % domains.length];
    const res = saveCard({
      workspace: dir,
      key,
      category: 'concept',
      domain: dom,
      title: `Concept ${i}`,
      summary: `Unique summary token for ${key}.`,
      body: `Detailed explanation for ${key}.`,
      expectedVersion: 0,
    });
    assert.equal(res.ok, true);
    setCardUpdatedAt(dir, key, `2026-01-${String(Math.min(i, 28)).padStart(2, '0')}T00:00:00.000Z`);
  }

  const focus = setFocus({
    workspace: dir,
    summary: 'Current active focus task',
    nextSteps: ['Verify HANDOFF Recent Changes contract'],
  });
  assert.equal(focus.ok, true);
  setCardUpdatedAt(dir, 'current', '2026-12-31T23:59:59.000Z');
}

test('large project adds ## Recent Changes after ## Focus with at most 3 latest non-focus cards and <= 50 lines', () => {
  const dir = makeTempDir();
  try {
    seedLargeWorkspace(dir, { totalCards: 20 });
    setCardUpdatedAt(dir, 'card-17', '2026-06-01T10:00:00.000Z');
    setCardUpdatedAt(dir, 'card-18', '2026-06-02T10:00:00.000Z');
    setCardUpdatedAt(dir, 'card-19', '2026-06-03T10:00:00.000Z');
    setCardUpdatedAt(dir, 'card-20', '2026-06-04T10:00:00.000Z');

    const rendered = renderHandoff({ workspace: dir });
    assert.equal(rendered.ok, true);
    assert.equal(rendered.mode, 'folded');

    const handoff = readHandoff(dir);
    const lines = handoff.trimEnd().split('\n');
    assert.ok(lines.length <= 50, `Expected folded HANDOFF <= 50 lines, got ${lines.length}`);

    const focus = extractSection(handoff, '## Focus');
    const recent = extractSection(handoff, '## Recent Changes');
    const domains = extractSection(handoff, '## Domains');

    assert.ok(focus, 'Expected ## Focus section');
    assert.ok(recent, 'Expected ## Recent Changes section in large project');
    assert.ok(recent.start > focus.start, '## Recent Changes must appear after ## Focus');
    if (domains) {
      assert.ok(recent.start < domains.start, '## Recent Changes should appear before ## Domains');
    }

    const bullets = extractBullets(recent);
    assert.equal(bullets.length, 3, `Expected exactly 3 recent items, got ${bullets.length}`);

    const keys = extractBulletKeys(bullets);
    assert.deepEqual(keys, ['card-20', 'card-19', 'card-18']);
    assert.ok(!keys.includes('current'), 'Focus card must not appear in ## Recent Changes');
    assert.ok(!keys.includes('card-17'), '4th oldest card must be excluded by top-3 cap');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('## Recent Changes excludes archived and superseded cards even when their timestamps are newest', () => {
  const dir = makeTempDir();
  try {
    seedLargeWorkspace(dir, { totalCards: 20 });

    const arch = archiveCard({ workspace: dir, key: 'card-01', expectedVersion: 1 });
    assert.equal(arch.ok, true);

    const repl = saveCard({
      workspace: dir,
      key: 'card-02-v2',
      category: 'concept',
      domain: 'beta',
      title: 'Replacement for card-02',
      summary: 'Active replacement card summary.',
      body: 'Supersedes card-02 with updated details.',
      supersedes: ['card-02'],
      expectedVersion: 0,
    });
    assert.equal(repl.ok, true);

    // Give archived and superseded rows newer timestamps than active cards.
    setCardUpdatedAt(dir, 'card-01', '2026-09-10T00:00:00.000Z');
    setCardUpdatedAt(dir, 'card-02', '2026-09-09T00:00:00.000Z');
    setCardUpdatedAt(dir, 'card-02-v2', '2026-09-08T00:00:00.000Z');
    setCardUpdatedAt(dir, 'card-20', '2026-09-07T00:00:00.000Z');
    setCardUpdatedAt(dir, 'card-19', '2026-09-06T00:00:00.000Z');
    setCardUpdatedAt(dir, 'card-18', '2026-09-05T00:00:00.000Z');

    const rendered = renderHandoff({ workspace: dir });
    assert.equal(rendered.ok, true);

    const recent = extractSection(readHandoff(dir), '## Recent Changes');
    assert.ok(recent, 'Expected ## Recent Changes section');
    const keys = extractBulletKeys(extractBullets(recent));
    assert.ok(!keys.includes('card-01'), 'Archived card must be excluded');
    assert.ok(!keys.includes('card-02'), 'Superseded card must be excluded');
    assert.deepEqual(keys, ['card-02-v2', 'card-20', 'card-19']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('## Recent Changes deduplicates keys and does not repeat summaries already shown in Watchouts or Key Decisions', () => {
  const dir = makeTempDir();
  try {
    seedLargeWorkspace(dir, { totalCards: 19 });

    const watchoutSummary = 'WATCHOUT_UNIQUE_SUMMARY_DEDUP_CHECK';
    const decisionSummary = 'DECISION_UNIQUE_SUMMARY_DEDUP_CHECK';

    const w = saveCard({
      workspace: dir,
      key: 'watchout-newest',
      category: 'note',
      domain: 'alpha',
      title: 'Newest watchout',
      summary: watchoutSummary,
      body: 'Verified negative mechanism watchout.',
      epistemic: 'negative',
      recheck: 'Re-run targeted check.',
      expectedVersion: 0,
    });
    assert.equal(w.ok, true);

    const d = saveCard({
      workspace: dir,
      key: 'decision-newest',
      category: 'decision',
      domain: 'beta',
      title: 'Newest decision',
      summary: decisionSummary,
      body: 'Durable architecture decision.',
      expectedVersion: 0,
    });
    assert.equal(d.ok, true);

    setCardUpdatedAt(dir, 'watchout-newest', '2026-08-20T00:00:00.000Z');
    setCardUpdatedAt(dir, 'decision-newest', '2026-08-19T00:00:00.000Z');
    setCardUpdatedAt(dir, 'card-19', '2026-08-18T00:00:00.000Z');
    setCardUpdatedAt(dir, 'card-18', '2026-08-17T00:00:00.000Z');
    setCardUpdatedAt(dir, 'card-17', '2026-08-16T00:00:00.000Z');

    const rendered = renderHandoff({ workspace: dir });
    assert.equal(rendered.ok, true);
    assert.equal(rendered.mode, 'folded');

    const handoff = readHandoff(dir);
    const recent = extractSection(handoff, '## Recent Changes');
    assert.ok(recent, 'Expected ## Recent Changes section');

    const keys = extractBulletKeys(extractBullets(recent));
    assert.ok(keys.length <= 3, `Expected <= 3 recent items, got ${keys.length}`);
    assert.equal(new Set(keys).size, keys.length, 'Recent Changes must not contain duplicate keys');

    assert.equal(
      countOccurrences(handoff, watchoutSummary),
      1,
      'Watchout summary already shown in HANDOFF must not be repeated in ## Recent Changes',
    );
    assert.equal(
      countOccurrences(handoff, decisionSummary),
      1,
      'Key Decision summary already shown in HANDOFF must not be repeated in ## Recent Changes',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('## Recent Changes ordering is deterministic and stable on tied updated_at timestamps', () => {
  const dir = makeTempDir();
  try {
    seedLargeWorkspace(dir, { totalCards: 20 });
    const tiedTs = '2026-07-15T12:00:00.000Z';
    for (const key of ['card-03', 'card-01', 'card-04', 'card-02']) {
      setCardUpdatedAt(dir, key, tiedTs);
    }

    const r1 = renderHandoff({ workspace: dir });
    assert.equal(r1.ok, true);
    const recent1 = extractSection(readHandoff(dir), '## Recent Changes');
    assert.ok(recent1, 'Expected ## Recent Changes section');

    const r2 = renderHandoff({ workspace: dir });
    assert.equal(r2.ok, true);
    const recent2 = extractSection(readHandoff(dir), '## Recent Changes');
    assert.ok(recent2, 'Expected ## Recent Changes section');

    assert.equal(recent1.text, recent2.text, '## Recent Changes must be byte-stable across rebuilds');
    const keys = extractBulletKeys(extractBullets(recent1));
    assert.deepEqual(keys, ['card-01', 'card-02', 'card-03']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('small project preserves inline mode without ## Recent Changes', () => {
  const dir = makeTempDir();
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'small-inline-demo',
      projectSummary: 'Small project contract test.',
      domains: { core: 'Core module' },
    });
    for (let i = 1; i <= 3; i += 1) {
      const res = saveCard({
        workspace: dir,
        key: `small-card-${i}`,
        category: 'concept',
        domain: 'core',
        title: `Small Card ${i}`,
        summary: `Compact summary ${i}.`,
        body: `Short body ${i}.`,
        expectedVersion: 0,
      });
      assert.equal(res.ok, true);
    }
    setFocus({ workspace: dir, summary: 'Small focus', nextSteps: ['Keep inline'] });

    const rendered = renderHandoff({ workspace: dir });
    assert.equal(rendered.ok, true);
    assert.equal(rendered.mode, 'inline');

    const handoff = readHandoff(dir);
    assert.ok(handoff.includes('## Active Cards (complete — no extra read call needed)'));
    assert.equal(extractSection(handoff, '## Recent Changes'), null, 'Small inline HANDOFF must not add ## Recent Changes');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('large project HANDOFF includes a concise jot hint', () => {
  const dir = makeTempDir();
  try {
    seedLargeWorkspace(dir, { totalCards: 20 });
    const rendered = renderHandoff({ workspace: dir });
    assert.equal(rendered.ok, true);
    assert.equal(rendered.mode, 'folded');

    const handoff = readHandoff(dir);
    const jotLines = handoff.split(/\r?\n/).filter((line) => /\bjot\b/i.test(line));
    assert.ok(jotLines.length >= 1, 'Expected a short jot hint line in HANDOFF.md');
    for (const line of jotLines) {
      assert.ok(line.length <= 160, `Expected concise jot hint (<= 160 chars), got ${line.length}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
