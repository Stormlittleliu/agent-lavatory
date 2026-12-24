import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  SCHEMA_VERSION,
  initWorkspace,
  readMap,
  searchCards,
  readCards,
  readPublicMenu,
  inspectWorkspace,
  setFocus,
  saveCard,
  applyBatch,
  patchCard,
  archiveCard,
  listInbox,
  readInboxItem,
  clearInboxItem,
  promoteRestaurant,
  auditWorkspace,
  exportMarkdown,
} from '../../src/core/lav-engine.mjs';

const ENGINE_PATH = path.resolve('src/core/lav-engine.mjs');

function makeTempDir(prefix = 'lav-v03-core-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('lav-engine has zero external dependencies', () => {
  const src = fs.readFileSync(ENGINE_PATH, 'utf8');
  const imports = [...src.matchAll(/^import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  assert.ok(imports.length > 0);
  for (const spec of imports) {
    assert.ok(spec.startsWith('node:'), `Expected only node: built-in imports, got "${spec}"`);
  }
});

test('initWorkspace creates v3 layout, sinks engine verbatim, updates .gitignore idempotently, and is immediately removable', () => {
  const dir = makeTempDir();
  try {
    const r1 = initWorkspace({
      workspace: dir,
      projectId: 'Demo Repo',
      projectSummary: 'Short decoupled overview',
      domains: { storage: 'L1 SQLite gatekeeper', shell: 'Thin CLI and MCP' },
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.schema_version, SCHEMA_VERSION);
    assert.equal(r1.created.gitignore_updated, true);

    assert.ok(fs.existsSync(path.join(dir, '.lavatory', 'HANDOFF.md')));
    assert.ok(fs.existsSync(path.join(dir, '.lavatory', 'tools', 'lav.mjs')));
    assert.ok(fs.existsSync(path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs')));
    assert.ok(fs.existsSync(path.join(dir, '.lavatory', 'inbox')));
    assert.equal(fs.existsSync(path.join(dir, '.lavatory', '.internal', 'project.json')), false);
    assert.ok(fs.existsSync(path.join(dir, '.lavatory', '.internal', 'lavatory.sqlite')));

    // Metadata lives inside SQLite project_meta; legacy project.json migrates & gets deleted on init.
    assert.equal(readMap({ workspace: dir }).project.project_id, 'demo-repo');
    const migDir = makeTempDir('lav-v03-migrate-');
    try {
      const legacyJson = path.join(migDir, '.lavatory', '.internal', 'project.json');
      fs.mkdirSync(path.dirname(legacyJson), { recursive: true });
      fs.writeFileSync(legacyJson, JSON.stringify({ project_id: 'mig-repo', project_summary: 'Migrated', domains: { ops: 'Ops' } }));
      initWorkspace({ workspace: migDir });
      assert.equal(fs.existsSync(legacyJson), false);
      assert.equal(readMap({ workspace: migDir }).project.project_id, 'mig-repo');
      assert.equal(readMap({ workspace: migDir }).project.domains.ops, 'Ops');
    } finally {
      fs.rmSync(migDir, { recursive: true, force: true });
    }

    // Thin shim is <= 250 bytes; internal engine is byte-identical to src/core/lav-engine.mjs.
    const shim = fs.readFileSync(path.join(dir, '.lavatory', 'tools', 'lav.mjs'), 'utf8');
    assert.ok(Buffer.byteLength(shim, 'utf8') <= 250, `Expected thin shim <=250B, got ${Buffer.byteLength(shim, 'utf8')}`);
    assert.ok(shim.includes('../.internal/lav-engine.mjs'));
    assert.ok(shim.includes('read --all'));
    assert.equal(
      fs.readFileSync(path.join(dir, '.lavatory', '.internal', 'lav-engine.mjs'), 'utf8'),
      fs.readFileSync(ENGINE_PATH, 'utf8'),
    );

    // Re-running init does not duplicate .gitignore entry.
    const r2 = initWorkspace({ workspace: dir });
    assert.equal(r2.ok, true);
    assert.equal(r2.created.gitignore_updated, false);
    const gi = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
    assert.equal(gi.match(/\.lavatory\//g)?.length, 1);

    // Zero persistent SQLite locks on Windows.
    fs.rmSync(path.join(dir, '.lavatory'), { recursive: true, force: true });
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('single-slot focus overwrites current, never stacks, and refreshes HANDOFF.md <= 50 lines', () => {
  const dir = makeTempDir();
  try {
    initWorkspace({ workspace: dir, projectId: 'focus-demo', projectSummary: 'Focus test' });
    const f1 = setFocus({ workspace: dir, summary: 'First task', nextSteps: ['Step one'] });
    assert.equal(f1.ok, true);
    assert.equal(f1.card.key, 'current');
    assert.equal(f1.card.version, 1);

    const f2 = setFocus({ workspace: dir, summary: 'Second task', body: 'Do step two now' });
    assert.equal(f2.ok, true);
    assert.equal(f2.card.key, 'current');
    assert.equal(f2.card.version, 2);

    const insp = inspectWorkspace({ workspace: dir });
    assert.equal(insp.counts.by_category.focus, 1);

    const handoff = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.ok(handoff.includes('Second task'));
    assert.ok(!handoff.includes('First task'));
    assert.ok(handoff.includes('Do NOT read `.lavatory/.internal/`'));
    assert.ok(handoff.trimEnd().split('\n').length <= 50);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('card validation, recheck enforcement, optimistic lock, patch, supersede, and archive hide old entries', () => {
  const dir = makeTempDir();
  try {
    initWorkspace({ workspace: dir, projectId: 'gate-demo', domains: { storage: 'Persistence layer' } });

    // Negative note without recheck -> rejected.
    const badNeg = saveCard({
      workspace: dir,
      key: 'bad-neg',
      category: 'note',
      domain: 'storage',
      title: 'No recheck',
      summary: 'Should fail',
      body: 'Missing recheck procedure.',
      epistemic: 'negative',
      expectedVersion: 0,
    });
    assert.equal(badNeg.ok, false);
    assert.equal(badNeg.code, 'RECHECK_REQUIRED');

    // Hypothesis without recheck -> rejected.
    const badHyp = saveCard({
      workspace: dir,
      key: 'bad-hyp',
      category: 'note',
      title: 'No recheck hyp',
      summary: 'Should fail',
      body: 'Missing recheck.',
      epistemic: 'hypothesis',
      expectedVersion: 0,
    });
    assert.equal(badHyp.ok, false);
    assert.equal(badHyp.code, 'RECHECK_REQUIRED');

    // Valid negative note with recheck.
    const neg = saveCard({
      workspace: dir,
      key: 'wal-windows-lock',
      category: 'note',
      domain: 'storage',
      title: 'Long-lived WAL locks deletes on Windows',
      summary: 'Use short-lived DELETE-mode connections to prevent Windows file locks.',
      body: 'Holding open SQLite handles prevents removing the directory on Windows.',
      epistemic: 'negative',
      recheck: 'Open, close, and immediately delete a temp .sqlite directory.',
      waypoints: ['DELETE journal', 'busy_timeout'],
      promotable: true,
      expectedVersion: 0,
    });
    assert.equal(neg.ok, true);
    assert.equal(neg.card.version, 1);

    // Duplicate create -> VERSION_CONFLICT.
    const dup = saveCard({
      workspace: dir,
      key: 'wal-windows-lock',
      category: 'note',
      title: 'Dup',
      summary: 'Dup',
      body: 'Dup',
      epistemic: 'observation',
      expectedVersion: 0,
    });
    assert.equal(dup.ok, false);
    assert.equal(dup.code, 'VERSION_CONFLICT');
    assert.equal(dup.current_version, 1);

    // Patch missing & ambiguous & ok.
    assert.equal(
      patchCard({ workspace: dir, key: 'wal-windows-lock', oldText: 'NONEXISTENT', newText: 'x', expectedVersion: 1 }).code,
      'PATCH_NOT_FOUND',
    );
    const patched = patchCard({
      workspace: dir,
      key: 'wal-windows-lock',
      oldText: 'Holding open SQLite handles',
      newText: 'Keeping persistent SQLite handles open',
      expectedVersion: 1,
    });
    assert.equal(patched.ok, true);
    assert.equal(patched.card.version, 2);

    // Create old decision then supersede it.
    const d1 = saveCard({
      workspace: dir,
      key: 'use-json-store',
      category: 'decision',
      domain: 'storage',
      title: 'Use JSON file store',
      summary: 'Store L1 memory in plain JSON.',
      body: 'Rejected later due to missing gating.',
      expectedVersion: 0,
    });
    assert.equal(d1.ok, true);

    const d2 = saveCard({
      workspace: dir,
      key: 'use-sqlite-gate',
      category: 'decision',
      domain: 'storage',
      title: 'Use SQLite gatekeeper for L1',
      summary: 'L1 uses short-lived SQLite to block vacuum-reading and enforce state.',
      body: 'Prevents agents from grepping archived notes into context.',
      waypoints: ['lavatory.sqlite', 'map'],
      supersedes: 'use-json-store',
      expectedVersion: 0,
    });
    assert.equal(d2.ok, true);

    // Archived decoy.
    const arch = saveCard({
      workspace: dir,
      key: 'obsolete-note',
      category: 'note',
      domain: 'storage',
      title: 'Old decoy zzzunique',
      summary: 'Must never leak into default map or search.',
      body: 'zzzunique decoy body content',
      expectedVersion: 0,
    });
    assert.equal(arch.ok, true);
    const archRes = archiveCard({ workspace: dir, key: 'obsolete-note', expectedVersion: 1 });
    assert.equal(archRes.ok, true);

    // Default map hides superseded and archived entries.
    const map = readMap({ workspace: dir });
    assert.equal(map.ok, true);
    const keys = map.cards.map((c) => c.key);
    assert.ok(keys.includes('use-sqlite-gate'));
    assert.ok(keys.includes('wal-windows-lock'));
    assert.ok(!keys.includes('use-json-store'));
    assert.ok(!keys.includes('obsolete-note'));
    assert.equal(map.archived_count, 1);
    assert.equal(map.superseded_count, 1);

    // Search hides archived and superseded, returns snippets only.
    const decoySearch = searchCards({ workspace: dir, query: 'zzzunique' });
    assert.equal(decoySearch.ok, true);
    assert.equal(decoySearch.total, 0);
    assert.ok(decoySearch.fallback_hint.includes('source code'));

    const hitSearch = searchCards({ workspace: dir, query: 'vacuum' });
    assert.equal(hitSearch.ok, true);
    assert.equal(hitSearch.total, 1);
    assert.equal(hitSearch.hits[0].key, 'use-sqlite-gate');
    assert.equal('body' in hitSearch.hits[0], false);

    // Batch read with Epistemic Header.
    const batch = readCards({ workspace: dir, keys: ['use-sqlite-gate', 'wal-windows-lock', 'missing-key'] });
    assert.equal(batch.ok, true);
    assert.equal(batch.cards.length, 2);
    assert.deepEqual(batch.missing, ['missing-key']);
    assert.ok(batch.cards[1].header.includes('recheck:'));
    assert.ok(batch.cards[0].header.includes('waypoints:'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CJK search fallback, BODY_OVER_BUDGET slicing, inbox lifecycle, and export guard', () => {
  const dir = makeTempDir();
  const outDir = makeTempDir('lav-v03-export-');
  try {
    initWorkspace({ workspace: dir, projectId: 'cjk-demo', domains: { funnel: '读取漏斗' } });
    const longBody = `Intro summary.\n${'A'.repeat(4200)}`;
    const saved = saveCard({
      workspace: dir,
      key: 'read-funnel',
      category: 'concept',
      domain: 'funnel',
      title: '三级读取漏斗',
      summary: '通过门牌、地图、批量精读逐层收敛上下文。',
      body: longBody,
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.warnings, ['BODY_OVER_BUDGET']);

    // CJK search works via safe LIKE fallback.
    const s = searchCards({ workspace: dir, query: '收敛上下文' });
    assert.equal(s.ok, true);
    assert.equal(s.total, 1);
    assert.equal(s.hits[0].key, 'read-funnel');

    // Truncated by default, full with flag.
    const shortRead = readCards({ workspace: dir, keys: ['read-funnel'] });
    assert.equal(shortRead.cards[0].truncated, true);
    assert.ok(shortRead.cards[0].body.length < longBody.length);
    const fullRead = readCards({ workspace: dir, keys: ['read-funnel'], full: true });
    assert.equal(fullRead.cards[0].truncated, false);
    assert.equal(fullRead.cards[0].body.length, longBody.length);

    // Inbox round-trip shows up in map.
    fs.writeFileSync(path.join(dir, '.lavatory', 'inbox', 'draft.md'), '# Draft\nCheck caching behavior.\n', 'utf8');
    assert.equal(readMap({ workspace: dir }).inbox_pending, 1);
    assert.equal(listInbox({ workspace: dir }).total, 1);
    assert.ok(readInboxItem({ workspace: dir, name: 'draft.md' }).content.includes('caching'));
    assert.equal(clearInboxItem({ workspace: dir, name: 'draft.md' }).ok, true);
    assert.equal(readMap({ workspace: dir }).inbox_pending, 0);

    // Export blocks inside .lavatory/, allows external abs dir.
    assert.equal(exportMarkdown({ workspace: dir, outDir: path.join(dir, '.lavatory', 'dump') }).code, 'INVALID_INPUT');
    const exp = exportMarkdown({ workspace: dir, outDir });
    assert.equal(exp.ok, true);
    assert.ok(fs.existsSync(path.join(outDir, 'INDEX.md')));
    assert.ok(fs.existsSync(path.join(outDir, 'read-funnel.md')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test('standalone zero-node_modules sunk lav.mjs runs full lifecycle CLI including stdin/body-file and immediate delete', () => {
  const dir = makeTempDir('lav-v03-standalone-');
  const scriptCopy = path.join(dir, 'standalone-lav.mjs');
  const bodyFile = path.join(dir, 'body.md');
  try {
    fs.copyFileSync(ENGINE_PATH, scriptCopy);
    fs.writeFileSync(bodyFile, 'Decoupled decision body with "quotes" and $dollars.', 'utf8');

    const run = (args, input) => {
      const res = spawnSync(process.execPath, [scriptCopy, ...args], {
        cwd: dir,
        encoding: 'utf8',
        input,
      });
      return res;
    };

    // Phase-split help.
    const readHelp = run(['--help']);
    assert.equal(readHelp.status, 0);
    assert.ok(readHelp.stdout.includes('lav map'));
    assert.ok(!readHelp.stdout.includes('lav promote'));
    assert.ok(readHelp.stdout.includes('lav help write'));

    const writeHelp = run(['help', 'write']);
    assert.equal(writeHelp.status, 0);
    assert.ok(writeHelp.stdout.includes('lav promote'));
    assert.ok(writeHelp.stdout.includes('lav save'));

    // Init via standalone copy.
    assert.equal(run(['init', '--project', 'solo', '--summary', 'Solo test', '--domain', 'core:Core domain']).status, 0);

    // Focus via --stdin.
    const fRes = run(['focus', '--summary', 'Verify standalone sunk engine', '--stdin'], 'Next: promote to .restaurant\n');
    assert.equal(fRes.status, 0, fRes.stderr);

    // Save via --body-file (PowerShell-safe quotes/dollars).
    const sRes = run([
      'save',
      '--key', 'solo-decision',
      '--category', 'decision',
      '--domain', 'core',
      '--title', 'Single-file engine',
      '--summary', 'Sink one zero-dep file so bare agents need no plugin.',
      '--body-file', bodyFile,
    ]);
    assert.equal(sRes.status, 0, sRes.stderr);

    // Map (full and unknown domain fallback).
    const mRes = run(['map', '--domain', 'unknown-dom', '--json']);
    assert.equal(mRes.status, 0, mRes.stderr);
    const mJson = JSON.parse(mRes.stdout);
    assert.equal(mJson.domain_empty, true);
    assert.ok(mJson.available_domains.includes('core'));

    // Sunk .lavatory/tools/lav.mjs run from a DIFFERENT cwd still targets its owning repo, and --root works.
    const otherCwd = makeTempDir('lav-v03-other-cwd-');
    try {
      const sunk = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
      const inferred = spawnSync(process.execPath, [sunk, 'map', '--json'], { cwd: otherCwd, encoding: 'utf8' });
      assert.equal(inferred.status, 0, inferred.stderr);
      assert.equal(JSON.parse(inferred.stdout).project.project_id, 'solo');

      const byRoot = spawnSync(process.execPath, [scriptCopy, 'map', '--root', dir, '--json'], { cwd: otherCwd, encoding: 'utf8' });
      assert.equal(byRoot.status, 0, byRoot.stderr);
      assert.equal(JSON.parse(byRoot.stdout).project.project_id, 'solo');
    } finally {
      fs.rmSync(otherCwd, { recursive: true, force: true });
    }

    // Promote dry-run then apply.
    assert.equal(run(['promote', '--dry-run']).status, 0);
    const pApply = run(['promote', '--apply']);
    assert.equal(pApply.status, 0, pApply.stderr);
    assert.ok(fs.existsSync(path.join(dir, '.restaurant', 'MENU.md')));
    assert.ok(fs.existsSync(path.join(dir, '.restaurant', 'decisions', 'solo-decision.md')));

    const menuRes = readPublicMenu({ workspace: dir });
    assert.equal(menuRes.ok, true);
    assert.ok(menuRes.menu.includes('solo-decision.md'));

    // Cleanly delete .lavatory immediately (zero locks).
    fs.rmSync(path.join(dir, '.lavatory'), { recursive: true, force: true });
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('exclusion layer read, HANDOFF sibling inline/fold, and atomic applyBatch / lav apply --stdin', () => {
  const dir = makeTempDir('lav-v03-layer-');
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'layer-demo',
      projectSummary: 'Exclusion layer read test',
      domains: {
        storage: 'DB persistence',
        shell: 'Thin CLI wrapper',
        restaurant: 'Static public menu',
      },
    });

    // Atomic 1-call applyBatch creates 3 cards + focus in one transaction.
    const batch = applyBatch({
      workspace: dir,
      cards: [
        {
          key: 'id-card',
          category: 'concept',
          domain: 'global',
          title: 'Project identity',
          summary: 'Global overview card.',
          body: 'Global context body.',
        },
        {
          key: 'storage-dec',
          category: 'decision',
          domain: 'storage',
          title: 'SQLite gate',
          summary: 'Short-lived DELETE SQLite.',
          body: 'B'.repeat(900),
        },
        {
          key: 'shell-dec',
          category: 'decision',
          domain: 'shell',
          title: 'Thin shim',
          summary: 'Keep tools/lav.mjs tiny.',
          body: 'C'.repeat(900),
        },
        {
          key: 'rest-dec',
          category: 'decision',
          domain: 'restaurant',
          title: 'Static menu',
          summary: 'Zero-script Markdown.',
          body: 'D'.repeat(900),
        },
      ],
      focus: {
        summary: 'Verify exclusion reads and batch rollback.',
        nextSteps: ['Run layer read', 'Test rollback'],
      },
    });
    assert.equal(batch.ok, true);
    assert.equal(batch.saved.length, 4);
    assert.equal(batch.focus.version, 1);

    // HANDOFF inlines all 4 sibling cards (<= 18).
    const hInline = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.ok(hInline.includes('Active Cards (pick what to EXCLUDE)'));
    assert.ok(hInline.includes('`storage-dec`'));
    assert.ok(hInline.includes('`rest-dec`'));
    assert.ok(hInline.trimEnd().split('\n').length <= 50);

    // Exclusion layer read via --all --exclude-domain.
    const excl = readCards({
      workspace: dir,
      all: true,
      excludeDomains: ['restaurant', 'shell'],
    });
    assert.equal(excl.ok, true);
    assert.equal(excl.mode, 'layer');
    assert.deepEqual(excl.cards.map((c) => c.key), ['id-card', 'storage-dec']);
    assert.deepEqual(excl.excluded_domains, ['restaurant', 'shell']);
    assert.equal(excl.deferred.length, 0);
    assert.ok(excl.formatted.startsWith('Layer Read: returned=2/4 cards | focus=1 | excluded=2 (domains: restaurant, shell) | deferred=0'));
    const mapText = readMap({ workspace: dir }).formatted;
    assert.ok(mapText.includes('cards=4 | focus=1 | archived=0 | superseded=0'));

    // Domain filter includes global + target domain and reports other_domains footer.
    const domRead = readCards({ workspace: dir, domain: 'storage' });
    assert.equal(domRead.ok, true);
    assert.deepEqual(domRead.cards.map((c) => c.key), ['id-card', 'storage-dec']);
    assert.equal(domRead.other_domains.length, 2);
    assert.ok(domRead.formatted.includes('Other domains: restaurant (1), shell (1)'));

    // Budget cap triggers deferred summary list (never silently drops).
    const capped = readCards({ workspace: dir, all: true, maxChars: 1200 });
    assert.equal(capped.ok, true);
    assert.ok(capped.cards.length >= 1);
    assert.ok(capped.deferred.length >= 1);
    assert.ok(capped.formatted.includes('## Deferred (over max_chars budget)'));

    // Rollback on conflict: neither new card nor focus change lands.
    const badBatch = applyBatch({
      workspace: dir,
      cards: [
        {
          key: 'should-not-persist',
          category: 'note',
          title: 'Temp',
          summary: 'Temp',
          body: 'Should roll back.',
        },
        {
          key: 'storage-dec',
          category: 'decision',
          domain: 'storage',
          title: 'Conflict',
          summary: 'Conflict',
          body: 'Bad version.',
          expectedVersion: 99,
        },
      ],
      focus: { summary: 'Should NOT overwrite focus.' },
    });
    assert.equal(badBatch.ok, false);
    assert.equal(badBatch.code, 'VERSION_CONFLICT');
    assert.equal(readMap({ workspace: dir }).cards.some((c) => c.key === 'should-not-persist'), false);
    assert.equal(readMap({ workspace: dir }).focus.summary, 'Verify exclusion reads and batch rollback.');

    // CLI `lav apply --stdin` works via the thin shim.
    const shim = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const cliBatch = spawnSync(process.execPath, [shim, 'apply', '--stdin', '--json'], {
      cwd: dir,
      encoding: 'utf8',
      input: JSON.stringify({
        cards: [
          {
            key: 'cli-card',
            category: 'note',
            domain: 'shell',
            title: 'Added via apply',
            summary: 'One-call stdin batch.',
            body: 'Works atomically.',
          },
        ],
        archive: [{ key: 'rest-dec', expectedVersion: 1 }],
        focus: { summary: 'Updated via lav apply --stdin' },
      }),
    });
    assert.equal(cliBatch.status, 0, cliBatch.stderr);
    const cliJson = JSON.parse(cliBatch.stdout);
    assert.equal(cliJson.ok, true);
    assert.equal(cliJson.saved.length, 1);
    assert.equal(cliJson.archived.length, 1);
    assert.equal(cliJson.focus.version, 2);

    // > 18 active cards folds HANDOFF.md back to domain counts (<= 50 lines).
    const extraCards = [];
    for (let i = 1; i <= 16; i += 1) {
      extraCards.push({
        key: `extra-${String(i).padStart(2, '0')}`,
        category: 'note',
        domain: i % 2 === 0 ? 'storage' : 'shell',
        title: `Extra ${i}`,
        summary: `Extra card ${i}.`,
        body: `Body ${i}.`,
      });
    }
    const fill = applyBatch({ workspace: dir, cards: extraCards });
    assert.equal(fill.ok, true);
    const hFolded = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.ok(hFolded.includes('## Domains'));
    assert.ok(!hFolded.includes('Active Cards (pick what to EXCLUDE)'));
    assert.ok(hFolded.trimEnd().split('\n').length <= 50);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('adaptive tiny-repo inline HANDOFF.md, conditional MENU footer, auditWorkspace, and onboard-prompt', () => {
  const dir = makeTempDir('lav-v03-tiny-audit-');
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'queue.mjs'), 'export const QUEUE_BACKEND = "postgres";\n', 'utf8');

    initWorkspace({
      workspace: dir,
      projectId: 'tiny-demo',
      projectSummary: 'Small queue service',
      domains: { queue: 'Retry queue' },
    });

    saveCard({
      workspace: dir,
      key: 'queue-choice',
      category: 'decision',
      domain: 'queue',
      title: 'Use Postgres',
      summary: 'Persist retries in Postgres.',
      body: 'Atomic invoice updates.',
      waypoints: ['QUEUE_BACKEND', 'MISSING_SYMBOL_XYZ'],
      expectedVersion: 0,
    });
    saveCard({
      workspace: dir,
      key: 'open-hyp',
      category: 'note',
      domain: 'queue',
      title: 'Burst hypothesis',
      summary: 'Bursts might saturate pool.',
      body: 'Check pool sizing.',
      epistemic: 'hypothesis',
      recheck: 'Run load test.',
      expectedVersion: 0,
    });

    // Tiny repo (2 cards, short bodies, no .restaurant/) -> inline full-body HANDOFF, stop signal, no read --all prompt, no MENU.md reference.
    const hTiny = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.ok(hTiny.includes('Complete snapshot: all 2 active card(s) are inlined below — no extra lav read needed.'));
    assert.ok(!hTiny.includes('1-call read:'));
    assert.ok(hTiny.includes('Active Cards (complete — no extra read call needed)'));
    assert.ok(hTiny.includes('Atomic invoice updates.'));
    assert.ok(!hTiny.includes('.restaurant/MENU.md'));
    assert.ok(hTiny.trimEnd().split('\n').length <= 48);
    assert.ok(hTiny.length <= 3200);

    // Promote -> MENU.md now exists, re-render includes MENU.md footer.
    const p = promoteRestaurant({ workspace: dir, apply: true });
    assert.equal(p.ok, true);
    setFocus({ workspace: dir, summary: 'Ready to verify.' });
    const hAfterMenu = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.ok(hAfterMenu.includes('.restaurant/MENU.md'));

    // Update queue-choice so version > promoted_version.
    saveCard({
      workspace: dir,
      key: 'queue-choice',
      category: 'decision',
      domain: 'queue',
      title: 'Use Postgres',
      summary: 'Persist retries in Postgres.',
      body: 'Atomic invoice updates with backoff.',
      waypoints: ['QUEUE_BACKEND', 'MISSING_SYMBOL_XYZ'],
      expectedVersion: 1,
    });

    // Audit detects unpromoted card, stale hypothesis (with staleDays=0), and missing waypoint soft warning.
    const audit = auditWorkspace({ workspace: dir, staleDays: 0 });
    assert.equal(audit.ok, true);
    assert.deepEqual(audit.unpromoted.map((u) => u.key), ['queue-choice']);
    assert.deepEqual(audit.stale_hypotheses.map((h) => h.key), ['open-hyp']);
    assert.equal(audit.soft_waypoint_warnings.length, 1);
    assert.deepEqual(audit.soft_waypoint_warnings[0].missing_waypoints, ['MISSING_SYMBOL_XYZ']);
    assert.ok(audit.formatted.includes('Waypoint drift (soft)'));

    // CLI `onboard-prompt` prints 1-shot apply prompt and exits 0.
    const shim = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
    const op = spawnSync(process.execPath, [shim, 'onboard-prompt'], { cwd: dir, encoding: 'utf8' });
    assert.equal(op.status, 0);
    assert.ok(op.stdout.includes('apply --stdin'));
    assert.ok(op.stdout.includes('lav.mjs audit'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
