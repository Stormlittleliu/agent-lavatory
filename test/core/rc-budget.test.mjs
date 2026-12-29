import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  initWorkspace,
  saveCard,
  renderHandoff,
} from '../../src/core/lav-engine.mjs';

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function makeTempDir(prefix = 'lav-rc-budget-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('single card with 150 short lines downgrades HANDOFF from inline to index and preserves body view', () => {
  const dir = makeTempDir('lav-rc-line-budget-');
  try {
    const init = initWorkspace({
      workspace: dir,
      projectId: 'line-budget-demo',
      projectSummary: 'Regression test for HANDOFF inline line budget.',
      domains: { notes: 'Short lines domain' },
    });
    assert.equal(init.ok, true);

    const lines = Array.from({ length: 150 }, (_, i) => `L${String(i + 1).padStart(3, '0')}`);
    const body = lines.join('\n');
    assert.ok(body.length < 4200, 'body must stay under HANDOFF_TINY_BODY_CHAR_LIMIT');

    const saved = saveCard({
      workspace: dir,
      key: 'short-lines-card',
      category: 'concept',
      domain: 'notes',
      title: 'Many short lines card',
      summary: 'Body has 150 short lines within the char budget.',
      body,
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true);

    const rendered = renderHandoff({ workspace: dir });
    assert.equal(rendered.ok, true);
    assert.equal(rendered.mode, 'index');
    assert.ok(rendered.lines <= 50, `expected index HANDOFF <= 50 lines, got ${rendered.lines}`);
    assert.ok(rendered.views_written.includes('notes.md'));

    const handoff = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.ok(handoff.includes('## Active Cards (pick what to EXCLUDE)'));
    assert.ok(!handoff.includes('## Active Cards (complete — no extra read call needed)'));
    assert.ok(!handoff.includes('L150'));
    assert.ok(handoff.trimEnd().split('\n').length <= 50);

    const viewPath = path.join(dir, '.lavatory', 'views', 'notes.md');
    assert.ok(fs.existsSync(viewPath));
    const viewContent = fs.readFileSync(viewPath, 'utf8');
    assert.ok(viewContent.includes('`short-lines-card`'));
    assert.ok(viewContent.includes('L001'));
    assert.ok(viewContent.includes('L075'));
    assert.ok(viewContent.includes('L150'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('folded HANDOFF Recent Changes truncates 50 fire emojis without replacement character', () => {
  const dir = makeTempDir('lav-rc-emoji-');
  try {
    const init = initWorkspace({
      workspace: dir,
      projectId: 'emoji-budget-demo',
      projectSummary: 'Regression test for surrogate-safe summary truncation.',
      domains: { notes: 'Emoji truncation domain' },
    });
    assert.equal(init.ok, true);

    for (let i = 1; i <= 18; i += 1) {
      const id = String(i).padStart(2, '0');
      const saved = saveCard({
        workspace: dir,
        key: `card-${id}`,
        category: 'concept',
        domain: 'notes',
        title: `Filler card ${id}`,
        summary: `Plain ASCII summary for filler card ${id}.`,
        body: `Body content for filler card ${id}.`,
        expectedVersion: 0,
      });
      assert.equal(saved.ok, true);
    }

    const emojiSummary = '🔥'.repeat(50);
    assert.equal(emojiSummary.length, 100);
    const target = saveCard({
      workspace: dir,
      key: 'aaa-emoji-recent',
      category: 'concept',
      domain: 'notes',
      title: 'Emoji recent summary card',
      summary: emojiSummary,
      body: 'Verifies folded Recent Changes truncates by code points.',
      expectedVersion: 0,
    });
    assert.equal(target.ok, true);

    const rendered = renderHandoff({ workspace: dir });
    assert.equal(rendered.ok, true);
    assert.equal(rendered.mode, 'folded');
    assert.ok(rendered.lines <= 50, `expected folded HANDOFF <= 50 lines, got ${rendered.lines}`);

    const handoff = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.ok(handoff.includes('## Recent Changes'));
    const recentLine = handoff
      .split('\n')
      .find((line) => line.includes('`aaa-emoji-recent` [notes]:'));
    assert.ok(recentLine, 'expected aaa-emoji-recent in ## Recent Changes');
    assert.ok(recentLine.includes('🔥'));
    assert.ok(recentLine.endsWith('…'));
    assert.ok(!recentLine.includes('\uFFFD'), 'truncated summary must not contain replacement character U+FFFD');
    assert.equal(LONE_SURROGATE_RE.test(recentLine), false, 'truncated summary must not contain lone UTF-16 surrogates');
    assert.ok(!handoff.includes('\uFFFD'), 'HANDOFF.md must not contain replacement character U+FFFD');
    assert.equal(LONE_SURROGATE_RE.test(handoff), false, 'HANDOFF.md must not contain lone UTF-16 surrogates');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
