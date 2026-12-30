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
  readMap,
  readCards,
  renderHandoff,
} from '../../src/core/lav-engine.mjs';

function makeTempDir(prefix = 'lav-focus-stamp-') {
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

function setFocusMeta(workspace, { version, updatedAt }) {
  withWorkspaceDb(workspace, (db) => {
    if (version !== undefined) {
      db.prepare("UPDATE cards SET version = ?, updated_at = ? WHERE key = 'current'").run(version, updatedAt);
    } else {
      db.prepare("UPDATE cards SET updated_at = ? WHERE key = 'current'").run(updatedAt);
    }
  });
}

function readHandoff(workspace) {
  return fs.readFileSync(path.join(workspace, '.lavatory', 'HANDOFF.md'), 'utf8');
}

function extractHandoffFocusLine(markdown) {
  const lines = markdown.split(/\r?\n/);
  const idx = lines.findIndex((l) => l.trim() === '## Focus');
  assert.notEqual(idx, -1, 'expected ## Focus section');
  return lines[idx + 1];
}

function extractFocusLine(formatted) {
  return formatted.split(/\r?\n/).find((l) => l.startsWith('Focus: ')) || null;
}

function seedWorkspace(dir, { cards = 2 } = {}) {
  const init = initWorkspace({
    workspace: dir,
    projectId: 'focus-stamp-demo',
    projectSummary: 'Temp workspace for focus stamp contract tests.',
    domains: {
      core: 'Core domain',
      api: 'API domain',
    },
  });
  assert.equal(init.ok, true);

  for (let i = 1; i <= cards; i += 1) {
    const dom = i % 2 === 1 ? 'core' : 'api';
    const saved = saveCard({
      workspace: dir,
      key: `card-${String(i).padStart(2, '0')}`,
      category: 'concept',
      domain: dom,
      title: `Card ${i}`,
      summary: `Summary for card ${i} with enough detail to exercise layout.`,
      body: `Body for card ${i}.`,
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true);
  }
}

test('same-text focus update advances v1 to v2 and keeps all read surfaces consistent', () => {
  const dir = makeTempDir('lav-focus-v1-v2-');
  try {
    seedWorkspace(dir, { cards: 2 });
    const summary = 'Ship focus timestamp formatting';
    const nextSteps = ['Verify all entry points'];

    const f1 = setFocus({ workspace: dir, summary, nextSteps });
    assert.equal(f1.ok, true);
    assert.equal(f1.card.version, 1);
    setFocusMeta(dir, { version: 1, updatedAt: '2026-06-01T08:05:42.123Z' });
    const r1 = renderHandoff({ workspace: dir });
    assert.equal(r1.ok, true);

    const expectedV1 = '[v1 · 2026-06-01 08:05 UTC]';
    assert.equal(extractHandoffFocusLine(readHandoff(dir)), `- ${summary} ${expectedV1}`);
    assert.equal(extractFocusLine(readMap({ workspace: dir }).formatted), `Focus: ${summary} ${expectedV1}`);
    assert.equal(extractFocusLine(readCards({ workspace: dir, all: true }).formatted), `Focus: ${summary} ${expectedV1}`);
    assert.equal(extractFocusLine(readCards({ workspace: dir, domain: 'core' }).formatted), `Focus: ${summary} ${expectedV1}`);

    // Same text update must advance version v1 -> v2 and update timestamp.
    const f2 = setFocus({ workspace: dir, summary, nextSteps });
    assert.equal(f2.ok, true);
    assert.equal(f2.card.version, 2);
    setFocusMeta(dir, { version: 2, updatedAt: '2026-06-02T17:30:00+08:00' });
    const r2 = renderHandoff({ workspace: dir });
    assert.equal(r2.ok, true);

    const expectedV2 = '[v2 · 2026-06-02 09:30 UTC]';
    assert.equal(extractHandoffFocusLine(readHandoff(dir)), `- ${summary} ${expectedV2}`);
    const mapRes = readMap({ workspace: dir });
    assert.equal(extractFocusLine(mapRes.formatted), `Focus: ${summary} ${expectedV2}`);
    // JSON schema / raw summary must remain unmutated.
    assert.equal(mapRes.focus.summary, summary);
    assert.equal(mapRes.focus.version, 2);
    assert.equal(mapRes.focus.updated_at, '2026-06-02T17:30:00+08:00');

    const readAllRes = readCards({ workspace: dir, all: true });
    assert.equal(extractFocusLine(readAllRes.formatted), `Focus: ${summary} ${expectedV2}`);
    assert.equal(readAllRes.focus.summary, summary);
    assert.equal(readAllRes.focus.version, 2);

    const readDomRes = readCards({ workspace: dir, domain: 'api' });
    assert.equal(extractFocusLine(readDomRes.formatted), `Focus: ${summary} ${expectedV2}`);

    // Keys-mode read does not display Focus header and must stay unchanged.
    const readKeyRes = readCards({ workspace: dir, keys: ['card-01'] });
    assert.equal(readKeyRes.ok, true);
    assert.equal(extractFocusLine(readKeyRes.formatted), null);
    assert.ok(!readKeyRes.formatted.includes(expectedV2));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('compact map appends the same focus stamp while keeping prefix and truncation', () => {
  const dir = makeTempDir('lav-focus-compact-');
  try {
    seedWorkspace(dir, { cards: 24 });
    const summary = 'Keep compact map focus stamp aligned with every other surface';
    const f = setFocus({ workspace: dir, summary, nextSteps: ['Check compact overview'] });
    assert.equal(f.ok, true);
    setFocusMeta(dir, { version: 3, updatedAt: '2026-07-15T14:22:09.000Z' });
    assert.equal(renderHandoff({ workspace: dir }).ok, true);

    const mapRes = readMap({ workspace: dir });
    assert.equal(mapRes.ok, true);
    assert.ok(mapRes.formatted.includes('(compact overview; pass --domain <name> for detail)'));
    const expected = '[v3 · 2026-07-15 14:22 UTC]';
    assert.equal(extractFocusLine(mapRes.formatted), `Focus: ${summary} ${expected}`);
    assert.equal(extractHandoffFocusLine(readHandoff(dir)), `- ${summary} ${expected}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no focus preserves existing empty behavior across HANDOFF, map, and read', () => {
  const dir = makeTempDir('lav-focus-none-');
  try {
    seedWorkspace(dir, { cards: 2 });
    assert.equal(extractHandoffFocusLine(readHandoff(dir)), '- (none set)');
    const mapRes = readMap({ workspace: dir });
    assert.equal(mapRes.has_focus, false);
    assert.equal(extractFocusLine(mapRes.formatted), null);
    assert.ok(!mapRes.formatted.includes('[v'));

    const readAllRes = readCards({ workspace: dir, all: true });
    assert.equal(readAllRes.focus, null);
    assert.equal(extractFocusLine(readAllRes.formatted), null);
    assert.ok(!readAllRes.formatted.includes('[v'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid focus updated_at does not crash, leak raw input, or fake current time', () => {
  const dir = makeTempDir('lav-focus-bad-date-');
  try {
    seedWorkspace(dir, { cards: 1 });
    const summary = 'Resilient against corrupt timestamps';
    const f = setFocus({ workspace: dir, summary, nextSteps: ['Verify fallback'] });
    assert.equal(f.ok, true);

    const nowYear = String(new Date().getUTCFullYear());
    const badDates = ['not-a-date', '', '2026-02-30T00:00:00Z', '1999-99-99T12:00:00Z'];
    for (const bad of badDates) {
      setFocusMeta(dir, { version: 4, updatedAt: bad });
      const rendered = renderHandoff({ workspace: dir });
      assert.equal(rendered.ok, true);

      const expectedLine = `${summary} [v4]`;
      const handoffLine = extractHandoffFocusLine(readHandoff(dir));
      const mapLine = extractFocusLine(readMap({ workspace: dir }).formatted);
      const readLine = extractFocusLine(readCards({ workspace: dir, all: true }).formatted);

      assert.equal(handoffLine, `- ${expectedLine}`);
      assert.equal(mapLine, `Focus: ${expectedLine}`);
      assert.equal(readLine, `Focus: ${expectedLine}`);

      for (const line of [handoffLine, mapLine, readLine]) {
        if (bad) assert.ok(!line.includes(bad), `must not leak raw invalid date "${bad}"`);
        assert.ok(!line.includes('UTC'), 'must not fabricate a UTC timestamp');
        assert.ok(!line.includes(nowYear), 'must not fabricate current year');
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('saving an ordinary card does not alter focus version or timestamp', () => {
  const dir = makeTempDir('lav-focus-ordinary-save-');
  try {
    seedWorkspace(dir, { cards: 1 });
    const summary = 'Stable focus across unrelated writes';
    const f = setFocus({ workspace: dir, summary, nextSteps: ['Keep watching'] });
    assert.equal(f.ok, true);
    setFocusMeta(dir, { version: 2, updatedAt: '2025-11-20T03:14:00.000Z' });
    assert.equal(renderHandoff({ workspace: dir }).ok, true);

    const beforeStamp = '[v2 · 2025-11-20 03:14 UTC]';
    assert.equal(extractHandoffFocusLine(readHandoff(dir)), `- ${summary} ${beforeStamp}`);

    const saved = saveCard({
      workspace: dir,
      key: 'ordinary-card',
      category: 'decision',
      domain: 'core',
      title: 'Ordinary Decision',
      summary: 'Unrelated ordinary card write.',
      body: 'Should not touch current focus metadata.',
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true);

    assert.equal(extractHandoffFocusLine(readHandoff(dir)), `- ${summary} ${beforeStamp}`);
    assert.equal(extractFocusLine(readMap({ workspace: dir }).formatted), `Focus: ${summary} ${beforeStamp}`);
    assert.equal(extractFocusLine(readCards({ workspace: dir, all: true }).formatted), `Focus: ${summary} ${beforeStamp}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
