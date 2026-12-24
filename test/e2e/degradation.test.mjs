import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  initWorkspace,
  readMap,
  searchCards,
  readCards,
  readPublicMenu,
  setFocus,
  saveCard,
  clearInboxItem,
  renderHandoff,
  promoteRestaurant,
} from '../../src/core/lav-engine.mjs';

function makeTempDir(prefix = 'lav-v03-degrade-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runSunkCli(cwd, args, { input } = {}) {
  const sunk = path.join(cwd, '.lavatory', 'tools', 'lav.mjs');
  return spawnSync(process.execPath, [sunk, ...args], {
    cwd,
    input,
    encoding: 'utf8',
  });
}

test('Rung 1 (Unknown domain): domain_empty, compact overview < 1500 chars with hygiene hint, grouped search and fallback_hint', () => {
  const dir = makeTempDir('lav-v03-rung1-');
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'rung1-demo',
      projectSummary: 'Tests unknown-domain graceful degradation',
      domains: {
        storage: 'SQLite persistence',
        protocol: 'CLI and MCP contract',
        ui: 'Static presentation layer',
      },
    });
    setFocus({ workspace: dir, summary: 'Verify global map stays compact at scale' });

    const domainCycle = ['storage', 'protocol', 'ui'];
    for (let i = 1; i <= 28; i += 1) {
      const dom = domainCycle[(i - 1) % domainCycle.length];
      saveCard({
        workspace: dir,
        key: `card-${String(i).padStart(2, '0')}`,
        category: i % 3 === 0 ? 'decision' : 'concept',
        domain: dom,
        title: `Card ${i} (${dom})`,
        summary: `Concise architectural summary number ${i} for the ${dom} subsystem`,
        body: `Detailed mechanism note ${i} covering quartztoken invariants in ${dom}.`,
        expectedVersion: 0,
      });
    }

    // Unknown domain returns domain_empty=true and lists available_domains.
    const unknown = readMap({ workspace: dir, domain: 'nonexistent' });
    assert.equal(unknown.ok, true);
    assert.equal(unknown.domain_empty, true);
    assert.deepEqual(unknown.available_domains, ['protocol', 'storage', 'ui']);
    assert.match(unknown.formatted, /No cards in domain "nonexistent"/);
    assert.match(unknown.formatted, /protocol, storage, ui/);

    // Global map without domain compacts below 1,500 chars even with 28 active cards and shows > 25 hygiene hint.
    const globalMap = readMap({ workspace: dir });
    assert.equal(globalMap.ok, true);
    assert.equal(globalMap.active_non_focus, 28);
    assert.ok(
      globalMap.formatted.length < 1500,
      `Expected compact overview < 1500 chars, got ${globalMap.formatted.length}`,
    );
    assert.ok(globalMap.hygiene_hint, 'Expected hygiene_hint when active cards > 25');
    assert.match(globalMap.hygiene_hint, />\s*25/);
    assert.ok(globalMap.formatted.includes(globalMap.hygiene_hint));

    // Search groups hits by domain.
    const hitSearch = searchCards({ workspace: dir, query: 'quartztoken', limit: 12 });
    assert.equal(hitSearch.ok, true);
    assert.ok(hitSearch.total > 0);
    assert.ok(Object.keys(hitSearch.by_domain).length >= 2);
    assert.equal(hitSearch.fallback_hint, null);
    for (const dom of Object.keys(hitSearch.by_domain)) {
      assert.match(hitSearch.formatted, new RegExp(`\\[${dom}\\]`));
    }

    // Zero hits returns explicit fallback_hint directing agent to source code.
    const missSearch = searchCards({ workspace: dir, query: 'zzznomatchtoken999' });
    assert.equal(missSearch.ok, true);
    assert.equal(missSearch.total, 0);
    assert.ok(missSearch.fallback_hint);
    assert.match(missSearch.fallback_hint, /source code/i);
    assert.match(missSearch.fallback_hint, /protocol, storage, ui/);
    assert.equal(missSearch.formatted, missSearch.fallback_hint);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Rung 2 (No plugin / sunk tool): zero node_modules CLI works end-to-end and allows immediate .lavatory/ deletion', () => {
  const dir = makeTempDir('lav-v03-rung2-');
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'rung2-demo',
      projectSummary: 'Zero-plugin sunk tool execution test',
      domains: { runtime: 'Embedded CLI execution' },
    });

    // Confirm zero node_modules anywhere inside temp repo and zero .internal/project.json.
    assert.equal(fs.existsSync(path.join(dir, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(dir, '.lavatory', 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(dir, '.lavatory', '.internal', 'project.json')), false);

    // Confirm defused thin shim (<= 250B) forwarding into .lavatory/.internal/lav-engine.mjs.
    const shimPath = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const internalEnginePath = path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs');
    assert.equal(fs.existsSync(shimPath), true);
    assert.equal(fs.existsSync(internalEnginePath), true);
    const shimContent = fs.readFileSync(shimPath, 'utf8');
    const shimBytes = Buffer.byteLength(shimContent, 'utf8');
    assert.ok(shimBytes <= 250, `Expected thin shim <= 250B, got ${shimBytes}B`);
    assert.ok(shimContent.trimEnd().split('\n').length <= 4, 'Expected thin shim <= 4 lines');
    assert.match(shimContent, /\.\.\/\.internal\/lav-engine\.mjs/);
    assert.ok(fs.statSync(internalEnginePath).size > 10000, 'Expected full engine in .internal/lav-engine.mjs');

    // focus --stdin
    const focusRes = runSunkCli(
      dir,
      ['focus', '--summary', 'Run via sunk tool only', '--stdin', '--json'],
      { input: 'Verify stdin focus write without any plugin.\n' },
    );
    assert.equal(focusRes.status, 0, focusRes.stderr);
    const focusJson = JSON.parse(focusRes.stdout);
    assert.equal(focusJson.ok, true);
    assert.equal(focusJson.card.key, 'current');
    assert.match(focusJson.card.body, /stdin focus write/);

    // save --body-file
    const bodyFile = path.join(dir, 'draft-body.txt');
    fs.writeFileSync(bodyFile, 'Sunk tool reads this body from file with obsidiantoken marker.\n', 'utf8');
    const saveRes = runSunkCli(dir, [
      'save',
      '--key', 'sunk-card',
      '--category', 'concept',
      '--domain', 'runtime',
      '--title', 'Sunk Tool Card',
      '--summary', 'Saved via standalone lav.mjs with --body-file',
      '--body-file', bodyFile,
      '--json',
    ]);
    assert.equal(saveRes.status, 0, saveRes.stderr);
    assert.equal(JSON.parse(saveRes.stdout).ok, true);

    // map
    const mapRes = runSunkCli(dir, ['map', '--domain', 'runtime', '--json']);
    assert.equal(mapRes.status, 0, mapRes.stderr);
    const mapJson = JSON.parse(mapRes.stdout);
    assert.equal(mapJson.ok, true);
    assert.equal(mapJson.focus.summary, 'Run via sunk tool only');
    assert.ok(mapJson.cards.some((c) => c.key === 'sunk-card'));

    // search
    const searchRes = runSunkCli(dir, ['search', 'obsidiantoken', '--json']);
    assert.equal(searchRes.status, 0, searchRes.stderr);
    const searchJson = JSON.parse(searchRes.stdout);
    assert.equal(searchJson.ok, true);
    assert.equal(searchJson.total, 1);
    assert.equal(searchJson.hits[0].key, 'sunk-card');

    // read
    const readRes = runSunkCli(dir, ['read', 'sunk-card', '--json']);
    assert.equal(readRes.status, 0, readRes.stderr);
    const readJson = JSON.parse(readRes.stdout);
    assert.equal(readJson.ok, true);
    assert.match(readJson.cards[0].body, /obsidiantoken/);

    // Windows-safe immediate delete of .lavatory/ right after CLI calls.
    fs.rmSync(path.join(dir, '.lavatory'), { recursive: true, force: true });
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Rung 3 (No shell): HANDOFF.md <= 50 lines, static .restaurant/MENU.md without .lavatory/, and inbox drop/visibility/clear', () => {
  const dir = makeTempDir('lav-v03-rung3-');
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'rung3-demo',
      projectSummary: 'No-shell snapshot and static menu test',
      domains: { core: 'Core module overview' },
    });
    setFocus({ workspace: dir, summary: 'Complete no-shell verification', nextSteps: ['Inspect HANDOFF.md'] });
    saveCard({
      workspace: dir,
      key: 'core-overview',
      category: 'concept',
      domain: 'core',
      title: 'Core Overview',
      summary: 'High-level architecture summary',
      body: 'Static overview readable without any tool execution.',
      promotable: true,
      expectedVersion: 0,
    });
    saveCard({
      workspace: dir,
      key: 'core-decision',
      category: 'decision',
      domain: 'core',
      title: 'Keep Docs Static',
      summary: 'Public menu uses plain markdown only',
      body: 'No scripts or runtime dependencies are allowed in the public layer.',
      promotable: true,
      expectedVersion: 0,
    });

    // Before promoting .restaurant/MENU.md, tiny-repo HANDOFF.md inlines full bodies and omits MENU.md footer.
    const handoffPath = path.join(dir, '.lavatory', 'HANDOFF.md');
    const handoffBeforePromote = fs.readFileSync(handoffPath, 'utf8');
    assert.ok(handoffBeforePromote.trimEnd().split('\n').length <= 48);
    assert.match(handoffBeforePromote, /## Active Cards \(complete — no extra read call needed\)/);
    assert.match(handoffBeforePromote, /Static overview readable without any tool execution\./);
    assert.doesNotMatch(handoffBeforePromote, /\.restaurant\/MENU\.md/);
    assert.match(handoffBeforePromote, /No shell\? Drop drafts in `\.lavatory\/inbox\/`\./);

    // Promote public menu before checking static readability without .lavatory/.
    assert.equal(promoteRestaurant({ workspace: dir, apply: true }).ok, true);

    // Drop a draft into .lavatory/inbox/note.md.
    const inboxFile = path.join(dir, '.lavatory', 'inbox', 'note.md');
    fs.writeFileSync(inboxFile, '# Draft Note\n\nPending finding dropped without shell.\n', 'utf8');

    // map immediately reflects inbox_pending: 1.
    const mapWithInbox = readMap({ workspace: dir });
    assert.equal(mapWithInbox.ok, true);
    assert.equal(mapWithInbox.inbox_pending, 1);
    assert.match(mapWithInbox.formatted, /inbox: 1 pending/);

    // Re-render HANDOFF.md to reflect the newly dropped inbox file.
    const rh = renderHandoff({ workspace: dir });
    assert.equal(rh.ok, true);
    assert.ok(rh.lines <= 50);

    const handoff = fs.readFileSync(handoffPath, 'utf8');
    assert.ok(handoff.trimEnd().split('\n').length <= 50);
    assert.match(handoff, /Do NOT read `\.lavatory\/\.internal\/`/);
    assert.match(handoff, /Complete no-shell verification/);
    assert.match(handoff, /## Active Cards \(complete — no extra read call needed\)/);
    assert.match(handoff, /\(core\/concept\)/);
    assert.match(handoff, /core-overview/);
    assert.match(handoff, /core-decision/);
    assert.match(handoff, /Inbox: 1 pending draft\(s\)/);

    // Clear inbox item -> removes file, map shows 0, HANDOFF.md updates.
    const cleared = clearInboxItem({ workspace: dir, name: 'note.md' });
    assert.equal(cleared.ok, true);
    assert.equal(fs.existsSync(inboxFile), false);
    assert.equal(readMap({ workspace: dir }).inbox_pending, 0);
    const handoffAfter = fs.readFileSync(handoffPath, 'utf8');
    assert.ok(!handoffAfter.includes('Inbox: 1 pending'));
    assert.match(handoffAfter, /\.restaurant\/MENU\.md/);

    // Remove .lavatory/ entirely -> static .restaurant/MENU.md remains readable.
    fs.rmSync(path.join(dir, '.lavatory'), { recursive: true, force: true });
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);

    const menu = readPublicMenu({ workspace: dir });
    assert.equal(menu.ok, true);
    assert.match(menu.menu, /Core Overview|core/);
    assert.match(menu.menu, /Keep Docs Static/);
    assert.ok(menu.files.includes('MENU.md'));
    assert.ok(menu.files.includes('concepts/core.md'));
    assert.ok(menu.files.includes('decisions/core-decision.md'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Rung 4 (Stale / uncertain info): recheck and waypoints in read header, atomic supersedes hides old decision', () => {
  const dir = makeTempDir('lav-v03-rung4-');
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'rung4-demo',
      domains: { cache: 'Caching layer' },
    });

    // Negative note with recheck + waypoints.
    const neg = saveCard({
      workspace: dir,
      key: 'neg-mmap',
      category: 'note',
      domain: 'cache',
      title: 'Avoid Unbounded mmap',
      summary: 'Large mappings risk address-space exhaustion on 32-bit builds',
      body: 'Observed mapping failures under tight virtual memory caps.',
      epistemic: 'negative',
      recheck: 'Re-run stress test if target drops 32-bit support.',
      waypoints: ['mmap-guard', 'memory-cap'],
      expectedVersion: 0,
    });
    assert.equal(neg.ok, true);

    // Hypothesis note with recheck + waypoints.
    const hyp = saveCard({
      workspace: dir,
      key: 'hyp-lru',
      category: 'note',
      domain: 'cache',
      title: 'LRU Size Hypothesis',
      summary: '512 entries may hit >95% cache hit ratio',
      body: 'Initial estimate before profiling production workload.',
      epistemic: 'hypothesis',
      recheck: 'Benchmark hit rate on representative trace.',
      waypoints: ['cache-sizing'],
      expectedVersion: 0,
    });
    assert.equal(hyp.ok, true);

    const readNotes = readCards({ workspace: dir, keys: ['neg-mmap', 'hyp-lru'] });
    assert.equal(readNotes.ok, true);
    const negCard = readNotes.cards.find((c) => c.key === 'neg-mmap');
    const hypCard = readNotes.cards.find((c) => c.key === 'hyp-lru');

    assert.match(negCard.header, /epistemic=negative/);
    assert.match(negCard.header, /recheck: Re-run stress test if target drops 32-bit support\./);
    assert.match(negCard.header, /waypoints: mmap-guard, memory-cap/);

    assert.match(hypCard.header, /epistemic=hypothesis/);
    assert.match(hypCard.header, /recheck: Benchmark hit rate on representative trace\./);
    assert.match(hypCard.header, /waypoints: cache-sizing/);

    // Atomic supersedes: new decision retires old decision cleanly.
    saveCard({
      workspace: dir,
      key: 'dec-cache-v1',
      category: 'decision',
      domain: 'cache',
      title: 'Use Unbounded Map Cache',
      summary: 'Store all entries in memory indefinitely',
      body: 'Simple approach with uniquecachephrase marker.',
      expectedVersion: 0,
    });
    const sup = saveCard({
      workspace: dir,
      key: 'dec-cache-v2',
      category: 'decision',
      domain: 'cache',
      title: 'Use Bounded LRU Cache',
      summary: 'Cap cache entries to prevent runaway growth',
      body: 'Replaces unbounded cache with fixed-size LRU and uniquecachephrase marker.',
      supersedes: ['dec-cache-v1'],
      expectedVersion: 0,
    });
    assert.equal(sup.ok, true);
    assert.deepEqual(sup.superseded, ['dec-cache-v1']);

    // Default map and search never show the superseded decision.
    const defaultMap = readMap({ workspace: dir, domain: 'cache' });
    assert.ok(defaultMap.cards.some((c) => c.key === 'dec-cache-v2'));
    assert.ok(!defaultMap.cards.some((c) => c.key === 'dec-cache-v1'));

    const search = searchCards({ workspace: dir, query: 'uniquecachephrase' });
    assert.equal(search.total, 1);
    assert.equal(search.hits[0].key, 'dec-cache-v2');

    // Direct read of old decision shows superseded status and superseded_by in Epistemic Header.
    const oldRead = readCards({ workspace: dir, keys: ['dec-cache-v1'] });
    assert.equal(oldRead.ok, true);
    assert.equal(oldRead.cards[0].status, 'superseded');
    assert.equal(oldRead.cards[0].superseded_by, 'dec-cache-v2');
    assert.match(oldRead.cards[0].header, /status=superseded/);
    assert.match(oldRead.cards[0].header, /superseded_by: dec-cache-v2/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Rung 5 (Ignored rules / stray .md): initWorkspace preserves stray PLAN.md and gitignores .lavatory/', () => {
  const dir = makeTempDir('lav-v03-rung5-');
  try {
    const planPath = path.join(dir, 'PLAN.md');
    const planContent = '# User Working Plan\n\nDo not delete or move this file.\n';
    fs.writeFileSync(planPath, planContent, 'utf8');

    const giPath = path.join(dir, '.gitignore');
    fs.writeFileSync(giPath, 'node_modules/\n*.log\n', 'utf8');

    const res = initWorkspace({
      workspace: dir,
      projectId: 'rung5-demo',
      projectSummary: 'Coexists cleanly with user markdown files',
    });
    assert.equal(res.ok, true);
    assert.equal(res.created.gitignore_updated, true);

    // Stray PLAN.md untouched in repo root.
    assert.equal(fs.existsSync(planPath), true);
    assert.equal(fs.readFileSync(planPath, 'utf8'), planContent);

    // Existing .gitignore preserved and .lavatory/ appended.
    const gi = fs.readFileSync(giPath, 'utf8');
    assert.match(gi, /^node_modules\//m);
    assert.match(gi, /^\*\.log$/m);
    assert.match(gi, /^\.lavatory\/$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('1-call exclusion layer read, sibling HANDOFF.md threshold (<= 18 vs > 18), and deferred overflow', () => {
  const dir = makeTempDir('lav-v03-layer-');
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'layer-demo',
      projectSummary: 'Verifies 1-call exclusion layer read and sibling HANDOFF.md',
      domains: {
        alpha: 'Core pipeline',
        beta: 'Storage engine',
        gamma: 'Static publishing',
      },
    });
    setFocus({ workspace: dir, summary: 'Validate layer read behavior' });

    // Seed 6 active non-focus cards (<= 18 -> HANDOFF.md lists siblings directly).
    const seed = [
      { key: 'g-arch', domain: 'global', category: 'concept', title: 'Global Architecture', summary: 'Top-level architecture invariants', body: 'Global card body '.repeat(60) },
      { key: 'a-one', domain: 'alpha', category: 'concept', title: 'Alpha One', summary: 'First alpha invariant', body: 'Alpha one body '.repeat(80) },
      { key: 'a-two', domain: 'alpha', category: 'decision', title: 'Alpha Two', summary: 'Second alpha decision', body: 'Alpha two body '.repeat(80) },
      { key: 'b-one', domain: 'beta', category: 'concept', title: 'Beta One', summary: 'First beta invariant', body: 'Beta one body '.repeat(80) },
      { key: 'b-two', domain: 'beta', category: 'note', epistemic: 'observation', title: 'Beta Two', summary: 'Beta observation note', body: 'Beta two body '.repeat(80) },
      { key: 'c-one', domain: 'gamma', category: 'concept', title: 'Gamma One', summary: 'First gamma invariant', body: 'Gamma one body '.repeat(80) },
    ];
    for (const c of seed) {
      assert.equal(saveCard({ workspace: dir, ...c, expectedVersion: 0 }).ok, true);
    }

    const handoffPath = path.join(dir, '.lavatory', 'HANDOFF.md');
    const handoffInline = fs.readFileSync(handoffPath, 'utf8');
    assert.ok(handoffInline.trimEnd().split('\n').length <= 50);
    assert.match(handoffInline, /## Active Cards \(pick what to EXCLUDE\)/);
    for (const c of seed) {
      assert.match(handoffInline, new RegExp(`\`${c.key}\``));
    }

    // 1-call exclusion layer read via CLI (--all --exclude-domain).
    const exclRes = runSunkCli(dir, ['read', '--all', '--exclude-domain', 'beta,gamma', '--json']);
    assert.equal(exclRes.status, 0, exclRes.stderr);
    const exclJson = JSON.parse(exclRes.stdout);
    assert.equal(exclJson.ok, true);
    assert.equal(exclJson.mode, 'layer');
    assert.deepEqual(exclJson.cards.map((c) => c.key).sort(), ['a-one', 'a-two', 'g-arch']);
    assert.deepEqual(exclJson.excluded_domains, ['beta', 'gamma']);
    assert.deepEqual(exclJson.excluded_keys.sort(), ['b-one', 'b-two', 'c-one']);
    assert.equal(exclJson.deferred.length, 0);
    assert.match(exclJson.formatted, /Layer Read: returned=3\/6 cards \| focus=1 \| excluded=3 \(domains: beta, gamma\) \| deferred=0/);

    // Plain-text CLI output includes receipt line.
    const exclTxt = runSunkCli(dir, ['read', '--all', '--exclude-domain', 'beta']);
    assert.equal(exclTxt.status, 0, exclTxt.stderr);
    assert.match(exclTxt.stdout, /Layer Read: returned=4\/6 cards \| focus=1 \| excluded=2 \(domains: beta\) \| deferred=0/);

    // max_chars overflow triggers ## Deferred summary list.
    const defRes = runSunkCli(dir, ['read', '--all', '--max-chars', '1000', '--json']);
    assert.equal(defRes.status, 0, defRes.stderr);
    const defJson = JSON.parse(defRes.stdout);
    assert.equal(defJson.ok, true);
    assert.ok(defJson.cards.length >= 1);
    assert.ok(defJson.deferred.length >= 1, 'Expected at least one deferred card under max-chars=1000');
    assert.match(defJson.formatted, new RegExp(`deferred=${defJson.deferred.length}`));
    assert.match(defJson.formatted, /## Deferred \(over max_chars budget\)/);
    for (const d of defJson.deferred) {
      assert.match(defJson.formatted, new RegExp(`- ${d.key} \\(${d.domain}/${d.category}\\):`));
    }

    // --domain read includes global + domain and reports other_domains footer.
    const domRes = runSunkCli(dir, ['read', '--domain', 'alpha', '--json']);
    assert.equal(domRes.status, 0, domRes.stderr);
    const domJson = JSON.parse(domRes.stdout);
    assert.equal(domJson.ok, true);
    assert.deepEqual(domJson.cards.map((c) => c.key).sort(), ['a-one', 'a-two', 'g-arch']);
    assert.deepEqual(domJson.other_domains, [
      { domain: 'beta', count: 2 },
      { domain: 'gamma', count: 1 },
    ]);
    assert.match(domJson.formatted, /Other domains: beta \(2\), gamma \(1\)/);

    // Add 13 more cards (total 19 > 18) -> HANDOFF.md folds back to ## Domains counts.
    for (let i = 1; i <= 13; i += 1) {
      assert.equal(
        saveCard({
          workspace: dir,
          key: `extra-${String(i).padStart(2, '0')}`,
          category: 'concept',
          domain: i % 2 === 0 ? 'beta' : 'gamma',
          title: `Extra ${i}`,
          summary: `Extra card ${i} pushing active count over 18`,
          body: `Extra body ${i}`,
          expectedVersion: 0,
        }).ok,
        true,
      );
    }
    const handoffFolded = fs.readFileSync(handoffPath, 'utf8');
    assert.ok(handoffFolded.trimEnd().split('\n').length <= 50);
    assert.doesNotMatch(handoffFolded, /## Active Cards \(pick what to EXCLUDE\)/);
    assert.match(handoffFolded, /## Domains/);
    assert.match(handoffFolded, /`alpha` \(2\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('1-call atomic batch write: lav apply --stdin commits cards/supersedes/archive/focus and rolls back on conflict', () => {
  const dir = makeTempDir('lav-v03-apply-');
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'apply-demo',
      projectSummary: 'Verifies atomic lav apply --stdin transactions',
      domains: { core: 'Core module' },
    });

    // Seed two existing cards: one to supersede, one to archive.
    assert.equal(
      saveCard({
        workspace: dir,
        key: 'old-decision',
        category: 'decision',
        domain: 'core',
        title: 'Old Decision',
        summary: 'Superseded by atomic apply',
        body: 'Initial decision body.',
        expectedVersion: 0,
      }).ok,
      true,
    );
    assert.equal(
      saveCard({
        workspace: dir,
        key: 'stale-note',
        category: 'note',
        domain: 'core',
        title: 'Stale Note',
        summary: 'To be archived in batch',
        body: 'No longer relevant.',
        expectedVersion: 0,
      }).ok,
      true,
    );

    const payload = {
      focus: {
        summary: 'Batch applied successfully',
        nextSteps: ['Verify HANDOFF.md refreshed once'],
      },
      cards: [
        {
          key: 'new-decision',
          category: 'decision',
          domain: 'core',
          title: 'New Decision',
          summary: 'Replaces old-decision atomically',
          body: 'Committed inside the same SQLite transaction.',
          supersedes: ['old-decision'],
          expectedVersion: 0,
        },
        {
          key: 'fresh-concept',
          category: 'concept',
          domain: 'core',
          title: 'Fresh Concept',
          summary: 'Added alongside decision and archive',
          body: 'Part of single-call batch write.',
          expectedVersion: 0,
        },
      ],
      archive: [
        { key: 'stale-note', expectedVersion: 1 },
      ],
    };

    const okRes = runSunkCli(dir, ['apply', '--stdin', '--json'], {
      input: JSON.stringify(payload),
    });
    assert.equal(okRes.status, 0, okRes.stderr);
    const okJson = JSON.parse(okRes.stdout);
    assert.equal(okJson.ok, true);
    assert.equal(okJson.saved.length, 2);
    assert.deepEqual(okJson.superseded, ['old-decision']);
    assert.deepEqual(okJson.archived, [{ key: 'stale-note', version: 2 }]);
    assert.equal(okJson.focus.summary, 'Batch applied successfully');

    // HANDOFF.md reflects the new focus and active sibling cards, excluding superseded/archived.
    const handoff = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.match(handoff, /Batch applied successfully/);
    assert.match(handoff, /`new-decision`/);
    assert.match(handoff, /`fresh-concept`/);
    assert.doesNotMatch(handoff, /`old-decision`/);
    assert.doesNotMatch(handoff, /`stale-note`/);

    // Map confirms active set has only new-decision and fresh-concept.
    const mapAfter = readMap({ workspace: dir });
    assert.equal(mapAfter.ok, true);
    assert.equal(mapAfter.active_non_focus, 2);
    assert.equal(mapAfter.archived_count, 1);
    assert.equal(mapAfter.superseded_count, 1);

    // Conflicting archive version rolls back the ENTIRE batch (new card and focus unchanged).
    const badPayload = {
      focus: { summary: 'Should NOT persist on rollback' },
      cards: [
        {
          key: 'rollback-card',
          category: 'concept',
          domain: 'core',
          title: 'Rollback Card',
          summary: 'Must not exist after failed transaction',
          body: 'Should be rolled back.',
          expectedVersion: 0,
        },
      ],
      archive: [
        { key: 'fresh-concept', expectedVersion: 99 },
      ],
    };
    const badRes = runSunkCli(dir, ['apply', '--stdin', '--json'], {
      input: JSON.stringify(badPayload),
    });
    assert.equal(badRes.status, 1);
    const badJson = JSON.parse(badRes.stdout);
    assert.equal(badJson.ok, false);
    assert.equal(badJson.code, 'VERSION_CONFLICT');

    const mapAfterRollback = readMap({ workspace: dir });
    assert.equal(mapAfterRollback.focus.summary, 'Batch applied successfully');
    assert.ok(!mapAfterRollback.cards.some((c) => c.key === 'rollback-card'));
    assert.equal(mapAfterRollback.active_non_focus, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lav audit (unpromoted + soft waypoint drift) and lav onboard-prompt', () => {
  const dir = makeTempDir('lav-v03-audit-');
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'audit-demo',
      projectSummary: 'Verifies SQLite project_meta, audit warnings, and onboard-prompt',
      domains: { core: 'Core module' },
    });

    // Zero .internal/project.json — metadata lives in SQLite project_meta.
    assert.equal(fs.existsSync(path.join(dir, '.lavatory', '.internal', 'project.json')), false);

    // Live source file matches one waypoint, while another waypoint has drifted.
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'app.js'), 'export function presentSymbol() { return true; }\n', 'utf8');

    assert.equal(
      saveCard({
        workspace: dir,
        key: 'card-present',
        category: 'concept',
        domain: 'core',
        title: 'Live Symbol Card',
        summary: 'Tracks a waypoint present in source',
        body: 'Refers to presentSymbol in src/app.js.',
        waypoints: ['presentSymbol'],
        promotable: false,
        expectedVersion: 0,
      }).ok,
      true,
    );
    assert.equal(
      saveCard({
        workspace: dir,
        key: 'card-drifted',
        category: 'decision',
        domain: 'core',
        title: 'Drifted Promotable Card',
        summary: 'Unpromoted decision with missing waypoint',
        body: 'Historical note referencing vanishedSymbol.',
        waypoints: ['vanishedSymbol'],
        promotable: true,
        expectedVersion: 0,
      }).ok,
      true,
    );

    const auditRes = runSunkCli(dir, ['audit', '--json']);
    assert.equal(auditRes.status, 0, auditRes.stderr);
    const auditJson = JSON.parse(auditRes.stdout);
    assert.equal(auditJson.ok, true);
    assert.ok(auditJson.unpromoted.some((u) => u.key === 'card-drifted'));
    assert.ok(!auditJson.unpromoted.some((u) => u.key === 'card-present'));
    assert.equal(auditJson.soft_waypoint_warnings.length, 1);
    assert.equal(auditJson.soft_waypoint_warnings[0].key, 'card-drifted');
    assert.deepEqual(auditJson.soft_waypoint_warnings[0].missing_waypoints, ['vanishedSymbol']);
    assert.match(auditJson.formatted, /- Unpromoted \(1\): card-drifted@v1/);
    assert.match(auditJson.formatted, /- Waypoint drift \(soft\): card-drifted missing \[vanishedSymbol\]/);

    const promptRes = runSunkCli(dir, ['onboard-prompt']);
    assert.equal(promptRes.status, 0, promptRes.stderr);
    assert.match(promptRes.stdout, /apply --stdin/);
    assert.match(promptRes.stdout, /node \.lavatory\/tools\/lav\.mjs audit/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
