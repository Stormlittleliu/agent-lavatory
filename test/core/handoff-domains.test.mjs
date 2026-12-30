import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initWorkspace, applyBatch, renderHandoff } from '../../src/core/lav-engine.mjs';

function withTempWorkspace(opts, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-handoff-domains-'));
  try {
    assert.equal(initWorkspace({ workspace: dir, ...opts }).ok, true);
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readHandoff(dir) {
  return fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
}

function extractSection(md, heading) {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) return null;
  const items = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '' || lines[i].startsWith('## ')) break;
    items.push(lines[i]);
  }
  return items;
}

function extractKeys(lines) {
  return (lines || []).map((l) => l.match(/`([a-z0-9][a-z0-9._-]*)`/)?.[1]).filter(Boolean);
}

function assertDomains(md) {
  assert.ok(md.trimEnd().split(/\r?\n/).length <= 50, 'HANDOFF must be <= 50 lines');
  const lines = extractSection(md, '## Domains');
  assert.ok(lines && lines.length <= 10, `Expected 1..10 domain rows, got ${lines?.length}`);
  return lines.map((line) => {
    const m = line.match(/^- `([a-z0-9][a-z0-9._-]*)` \((\d+)\)(?: — (.*))?(?: (\+\d+ more domains))?$/);
    assert.ok(m, `Unexpected ## Domains row: ${line}`);
    const hasDash = m[3] !== undefined;
    const detail = hasDash ? (m[4] ? `${m[3]} ${m[4]}` : m[3]) : m[4] || '';
    assert.ok(Number(m[2]) > 0, `Empty domain ${m[1]} must not appear`);
    assert.equal(line.isWellFormed(), true, `Split UTF-16 surrogate in: ${line}`);
    if (hasDash) assert.ok(detail.length <= 70, `Detail > 70 UTF-16 units (${detail.length}): ${detail}`);
    return { line, domain: m[1], count: Number(m[2]), detail };
  });
}

const card = (key, domain, extra = {}) => ({
  key,
  category: 'concept',
  domain,
  title: `Title ${key}`,
  summary: `Summary for ${key}.`,
  body: `BODY_LEAK_GUARD_${key} detailed text.`,
  expectedVersion: 0,
  ...extra,
});

const seed = (n, domains, prefix = 's') =>
  Array.from({ length: n }, (_, i) => card(`${prefix}-${String(i + 1).padStart(2, '0')}`, domains[i % domains.length]));

const batch = (dir, cards, focus, archive) =>
  assert.equal(applyBatch({ workspace: dir, cards, focus, archive }).ok, true);

test('18/19 threshold switches index to folded and preserves Watchouts and Key Decisions', () => {
  withTempWorkspace({ projectId: 'threshold', domains: { alpha: 'Alpha', beta: 'Beta' } }, (dir) => {
    const base = [
      ...seed(16, ['alpha', 'beta']),
      card('w-01', 'alpha', { category: 'note', epistemic: 'negative', recheck: 'Re-run.', summary: 'WATCHOUT_KEEP' }),
      card('d-01', 'beta', { category: 'decision', summary: 'DECISION_KEEP' }),
    ];
    batch(dir, base, { summary: 'Threshold check' });
    const r18 = renderHandoff({ workspace: dir });
    assert.equal(r18.mode, 'index');
    assert.equal(extractSection(readHandoff(dir), '## Domains'), null);

    batch(dir, [card('s-17', 'alpha')]);
    const r19 = renderHandoff({ workspace: dir });
    assert.equal(r19.mode, 'folded');
    const h19 = readHandoff(dir);
    assertDomains(h19);
    assert.ok(extractSection(h19, '## Watchouts').join('\n').includes('WATCHOUT_KEEP'));
    assert.ok(extractSection(h19, '## Key Decisions').join('\n').includes('DECISION_KEEP'));
  });
});

test('mixed global notes included in each view, omits empty domains, and exposes cross-domain views', () => {
  withTempWorkspace({ projectId: 'mixed', domains: { global: 'Shared rules', beta: 'Beta', alpha: 'Alpha', unused: 'Empty' } }, (dir) => {
    batch(dir, [card('g-01', 'global'), ...seed(9, ['alpha'], 'a'), ...seed(9, ['beta'], 'b')], { summary: 'Mixed' });
    assert.equal(renderHandoff({ workspace: dir }).mode, 'folded');
    const bullets = assertDomains(readHandoff(dir));
    assert.deepEqual(bullets.map((b) => b.domain), ['global', 'alpha', 'beta']);
    assert.match(bullets[0].detail, /included in each view/i);
    assert.doesNotMatch(bullets[0].detail, /global\.md/i);

    const viewsDir = path.join(dir, '.lavatory', 'views');
    assert.equal(fs.existsSync(path.join(viewsDir, 'global.md')), false);
    for (const [dom, key] of [['alpha', 'a-01'], ['beta', 'b-01']]) {
      const content = fs.readFileSync(path.join(viewsDir, `${dom}.md`), 'utf8');
      assert.ok(content.includes('`g-01`') && content.includes(`\`${key}\``));
    }
  });
});

test('pure global omits empty domains, keeps readable global.md, and treats global normally', () => {
  withTempWorkspace({ projectId: 'pure', domains: { global: 'Core global', empty: 'Unused' } }, (dir) => {
    batch(dir, seed(19, ['global'], 'g'), { summary: 'Pure global' });
    assert.equal(renderHandoff({ workspace: dir }).mode, 'folded');
    const bullets = assertDomains(readHandoff(dir));
    assert.deepEqual(bullets.map((b) => b.domain), ['global']);
    assert.equal(bullets[0].count, 19);
    assert.doesNotMatch(bullets[0].detail, /included in each view/i);
    assert.ok(fs.readFileSync(path.join(dir, '.lavatory', 'views', 'global.md'), 'utf8').includes('`g-01`'));
  });
});

test('more than 10 non-empty domains cap at 10 with +N more domains (including bare last domain) and rebuild identically', () => {
  const domains = { global: 'Shared base description long enough to test truncation', 'empty-a': 'EA', 'empty-b': 'EB' };
  const active = ['global'];
  for (let i = 1; i <= 11; i += 1) {
    const d = `d${String(i).padStart(2, '0')}`;
    if (i !== 9) domains[d] = `Domain ${i} description with extra context words`;
    active.push(d);
  }
  withTempWorkspace({ projectId: 'many', domains }, (dir) => {
    const cards = seed(20, active, 'm');
    cards[9] = card('a0-d09-recent', 'd09', { title: 'D09_RECENT_ONLY' });
    batch(dir, cards, { summary: 'Many domains' });
    assert.equal(renderHandoff({ workspace: dir }).ok, true);
    const h1 = readHandoff(dir);
    assert.ok(extractKeys(extractSection(h1, '## Recent Changes')).includes('a0-d09-recent'));
    const bullets = assertDomains(h1);
    assert.deepEqual(bullets.map((b) => b.domain), active.slice(0, 10));
    assert.equal(bullets[9].count, 1);
    assert.ok(bullets[9].line.endsWith(' +2 more domains'));
    assert.equal(bullets[9].detail.includes('e.g. '), false);
    assert.equal(renderHandoff({ workspace: dir }).ok, true);
    assert.equal(readHandoff(dir), h1);
  });
});

test('skips keys and duplicate summaries from Recent/Watchouts/Decisions and handles no-candidate domain', () => {
  withTempWorkspace({ projectId: 'dedup', domains: { alpha: 'Alpha ops', solo: 'Solo ops', filler: 'Filler ops' } }, (dir) => {
    const dupSum = 'DUP_DECISION_SUMMARY';
    batch(dir, [
      card('a0-alpha-recent', 'alpha', { title: 'ALPHA_RECENT_SKIP' }),
      card('a0-filler-recent', 'filler', { title: 'FILLER_RECENT' }),
      card('a0-solo-only', 'solo', { title: 'SOLO_SKIP' }),
      card('alpha-dec', 'alpha', { category: 'decision', title: 'ALPHA_DEC_SKIP', summary: dupSum }),
      card('alpha-dupsum', 'alpha', { title: 'ALPHA_DUPSUM_SKIP', summary: dupSum }),
      card('alpha-ok', 'alpha', { title: 'ALPHA_ELIGIBLE' }),
      card('alpha-watch', 'alpha', { category: 'note', epistemic: 'negative', recheck: 'Check.', title: 'ALPHA_WATCH_SKIP', summary: 'WATCH_SUM' }),
      ...seed(14, ['filler'], 'f'),
    ], { summary: 'Dedup' });

    const md = readHandoff(dir);
    assert.deepEqual(extractKeys(extractSection(md, '## Recent Changes')), ['a0-alpha-recent', 'a0-filler-recent', 'a0-solo-only']);
    const byDom = Object.fromEntries(assertDomains(md).map((b) => [b.domain, b]));
    assert.ok(byDom.alpha.detail.includes('e.g. ') && byDom.alpha.detail.includes('ALPHA_ELIGIBLE'));
    for (const skip of ['ALPHA_RECENT_SKIP', 'ALPHA_WATCH_SKIP', 'ALPHA_DEC_SKIP', 'ALPHA_DUPSUM_SKIP']) {
      assert.equal(byDom.alpha.detail.includes(skip), false);
    }
    assert.equal(byDom.solo.count, 1);
    assert.equal(byDom.solo.detail.includes('e.g. '), false);

    batch(dir, [], undefined, [{ key: 'alpha-ok', expectedVersion: 1 }]);
    const byDomAfter = Object.fromEntries(assertDomains(readHandoff(dir)).map((b) => [b.domain, b]));
    assert.equal(byDomAfter.alpha.detail.includes('ALPHA_ELIGIBLE'), false);
    assert.equal(byDomAfter.alpha.detail.includes('e.g. '), false);
  });
});

test('degenerate titles fall back to summary, keep long desc >= 32 units, and emoji stays well-formed', () => {
  const longDesc = 'Primary payment processing pipeline covering retries, webhooks, and ledger sync.';
  const domains = {
    eqkey: 'EqKey',
    eqdom: 'EqDom',
    eqdesc: 'Exact Desc Value',
    duptitle: 'DupTitle',
    longd: longDesc,
    emoji: 'Emoji 🚀✨',
    filler: 'Filler',
  };
  withTempWorkspace({ projectId: 'fallback', domains }, (dir) => {
    batch(dir, [
      card('a0-r-01', 'filler', { summary: 'SHOWN_RECENT_SUM' }),
      card('a0-r-02', 'filler'),
      card('a0-r-03', 'filler'),
      card('k-eqkey', 'eqkey', { title: 'k-eqkey', summary: 'FALLBACK_KEY' }),
      card('k-eqdom', 'eqdom', { title: 'eqdom', summary: 'FALLBACK_DOM' }),
      card('k-eqdesc', 'eqdesc', { title: 'Exact Desc Value', summary: 'FALLBACK_DESC' }),
      card('k-duptitle', 'duptitle', { title: 'SHOWN_RECENT_SUM', summary: 'INDEP_DUPTITLE_SUM' }),
      card('k-longd', 'longd', { title: 'Very long representative example title competing for the 70 unit budget' }),
      card('k-emoji', 'emoji', { title: `Go ${'🚀'.repeat(40)}`, body: 'EMOJI_BODY_SECRET' }),
      ...seed(11, ['filler'], 'x'),
    ], { summary: 'Fallback and emoji' });

    const md = readHandoff(dir);
    assert.deepEqual(extractKeys(extractSection(md, '## Recent Changes')), ['a0-r-01', 'a0-r-02', 'a0-r-03']);
    const byDom = Object.fromEntries(assertDomains(md).map((b) => [b.domain, b]));
    assert.ok(byDom.eqkey.detail.includes('e.g. FALLBACK_KEY'));
    assert.ok(byDom.eqdom.detail.includes('e.g. FALLBACK_DOM'));
    assert.ok(byDom.eqdesc.detail.includes('e.g. FALLBACK_DESC'));
    assert.ok(byDom.duptitle.detail.includes('e.g. INDEP_DUPTITLE_SUM'));
    assert.equal(byDom.duptitle.detail.includes('SHOWN_RECENT_SUM'), false);
    assert.ok(byDom.emoji.detail.includes('e.g. ') && byDom.emoji.detail.includes('🚀'));
    assert.equal(md.includes('BODY_LEAK_GUARD_') || md.includes('EMOJI_BODY_SECRET'), false);

    assert.ok(byDom.longd.detail.includes('e.g. '), `Expected desc and e.g.: ${byDom.longd.detail}`);
    const descPart = byDom.longd.detail.slice(0, byDom.longd.detail.indexOf('e.g. ')).replace(/[\s;,·—-]+$/, '');
    assert.ok(descPart.length >= 32, `Expected desc prefix >= 32 units, got ${descPart.length}`);
    assert.ok(longDesc.startsWith(descPart.replace(/…$/, '').trimEnd()));
    assert.ok(descPart.includes('covering'), `Expected chars 35-44 word "covering" retained: ${descPart}`);
    const longExTitle = 'Very long representative example title competing for the 70 unit budget';
    const exPrefix = byDom.longd.detail.slice(byDom.longd.detail.indexOf('e.g. ') + 5).replace(/…$/, '').trimEnd();
    assert.ok(exPrefix.length > 0 && longExTitle.startsWith(exPrefix), `Expected non-empty example prefix: ${byDom.longd.detail}`);
  });
});
