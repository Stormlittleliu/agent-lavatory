import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  initWorkspace,
  saveCard,
  applyBatch,
  patchCard,
  archiveCard,
  renderHandoff,
  readCards,
  searchCards,
} from '../../src/core/lav-engine.mjs';

const CLI_PATH = fileURLToPath(new URL('../../src/cli/cli.mjs', import.meta.url));

function makeTempDir(prefix = 'lav-maint-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readFullCard(workspace, key) {
  const res = readCards({ workspace, keys: [key], full: true });
  assert.equal(res.ok, true, res.message);
  return res.cards[0];
}

function pickMeta(card) {
  return {
    key: card.key,
    category: card.category,
    domain: card.domain,
    title: card.title,
    epistemic: card.epistemic,
    recheck: card.recheck,
    waypoints: card.waypoints,
    status: card.status,
    superseded_by: card.superseded_by,
    promotable: card.promotable,
    promoted_version: card.promoted_version,
    created_at: card.created_at,
  };
}

function assertCardUnchanged(workspace, key, before) {
  const after = readFullCard(workspace, key);
  assert.equal(after.version, before.version, 'version must not change on rejected patch');
  assert.equal(after.summary, before.summary, 'summary must not change on rejected patch');
  assert.equal(after.body, before.body, 'body must not change on rejected patch');
  assert.equal(after.status, before.status, 'status must not change on rejected patch');
  assert.equal(after.updated_at, before.updated_at, 'updated_at must not change on rejected patch');
  return after;
}

function runCliJson(workspace, args) {
  const proc = spawnSync(
    process.execPath,
    [CLI_PATH, ...args, '--workspace', workspace, '--json'],
    { cwd: workspace, encoding: 'utf8' },
  );
  let json = null;
  try {
    json = JSON.parse(proc.stdout);
  } catch {
    json = null;
  }
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr, json };
}

function runCliJsonAsync(workspace, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [CLI_PATH, ...args, '--workspace', workspace, '--json'],
      { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (status) => {
      let json = null;
      try {
        json = JSON.parse(stdout);
      } catch {
        json = null;
      }
      resolve({ status, stdout, stderr, json });
    });
  });
}

test('patchCard optional summary updates atomically, refreshes FTS, preserves metadata, and rejects invalid or inactive targets', () => {
  const dir = makeTempDir('lav-maint-patch-');
  try {
    const init = initWorkspace({
      workspace: dir,
      projectId: 'maint-patch',
      domains: { core: 'Core maintenance' },
    });
    assert.equal(init.ok, true);

    const saved = saveCard({
      workspace: dir,
      key: 'core-card',
      category: 'note',
      domain: 'core',
      title: 'Maintenance Card',
      summary: 'oldsummarytoken baseline summary',
      body: 'oldbodytoken baseline body.',
      epistemic: 'observation',
      recheck: 'Re-run the patch regression.',
      waypoints: ['src/core/lav-engine.mjs'],
      promotable: true,
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true, saved.message);
    const initial = readFullCard(dir, 'core-card');
    assert.equal(initial.version, 1);

    // Omitting summary preserves it while patching body and refreshing FTS.
    const omitted = patchCard({
      workspace: dir,
      key: 'core-card',
      oldText: 'oldbodytoken',
      newText: 'newbodytoken',
      expectedVersion: 1,
    });
    assert.equal(omitted.ok, true, omitted.message);
    assert.equal(omitted.card.version, 2);
    assert.equal(omitted.card.summary, initial.summary);
    assert.equal(omitted.card.body, 'newbodytoken baseline body.');
    assert.deepEqual(pickMeta(readFullCard(dir, 'core-card')), pickMeta(initial));
    assert.equal(searchCards({ workspace: dir, query: 'oldbodytoken' }).total, 0);
    assert.equal(searchCards({ workspace: dir, query: 'newbodytoken' }).total, 1);
    assert.equal(searchCards({ workspace: dir, query: 'oldsummarytoken' }).total, 1);
    assert.equal(searchCards({ workspace: dir, query: 'newsummarytoken' }).total, 0);

    // Providing summary updates summary + body in one optimistic-lock write.
    const withSummary = patchCard({
      workspace: dir,
      key: 'core-card',
      oldText: 'newbodytoken',
      newText: 'finalbodytoken',
      summary: 'newsummarytoken updated summary',
      expectedVersion: 2,
    });
    assert.equal(withSummary.ok, true, withSummary.message);
    assert.equal(withSummary.card.version, 3);
    assert.equal(withSummary.card.summary, 'newsummarytoken updated summary');
    assert.equal(withSummary.card.body, 'finalbodytoken baseline body.');
    assert.deepEqual(pickMeta(readFullCard(dir, 'core-card')), pickMeta(initial));
    assert.equal(searchCards({ workspace: dir, query: 'oldsummarytoken' }).total, 0);
    assert.equal(searchCards({ workspace: dir, query: 'newsummarytoken' }).total, 1);
    assert.equal(searchCards({ workspace: dir, query: 'newbodytoken' }).total, 0);
    assert.equal(searchCards({ workspace: dir, query: 'finalbodytoken' }).total, 1);

    const baseline = readFullCard(dir, 'core-card');

    // Empty and non-string/bare summary values are rejected without touching the card.
    for (const badSummary of ['', '   ', true]) {
      const bad = patchCard({
        workspace: dir,
        key: 'core-card',
        oldText: 'finalbodytoken',
        newText: 'shouldnotland',
        summary: badSummary,
        expectedVersion: 3,
      });
      assert.equal(bad.ok, false, `summary=${JSON.stringify(badSummary)} must be rejected`);
      assert.ok(typeof bad.code === 'string' && bad.code.length > 0);
      assertCardUnchanged(dir, 'core-card', baseline);
      assert.equal(searchCards({ workspace: dir, query: 'shouldnotland' }).total, 0);
    }

    // Duplicate replacement target is ambiguous; a valid summary must not partially land.
    const dupSaved = saveCard({
      workspace: dir,
      key: 'dup-card',
      category: 'concept',
      domain: 'core',
      title: 'Duplicate Target Card',
      summary: 'dupsummarytoken initial summary',
      body: 'dupelem appears here and dupelem appears again.',
      expectedVersion: 0,
    });
    assert.equal(dupSaved.ok, true, dupSaved.message);
    const dupBefore = readFullCard(dir, 'dup-card');
    const ambiguous = patchCard({
      workspace: dir,
      key: 'dup-card',
      oldText: 'dupelem',
      newText: 'replacedonce',
      summary: 'blockedsummarytoken must not land',
      expectedVersion: 1,
    });
    assert.equal(ambiguous.ok, false);
    assert.equal(ambiguous.code, 'PATCH_AMBIGUOUS');
    assertCardUnchanged(dir, 'dup-card', dupBefore);
    assert.equal(searchCards({ workspace: dir, query: 'blockedsummarytoken' }).total, 0);

    // Missing replacement target is also atomic with summary.
    const missing = patchCard({
      workspace: dir,
      key: 'core-card',
      oldText: 'missingtargettoken',
      newText: 'neverapplied',
      summary: 'missingtargetsummarytoken must not land',
      expectedVersion: 3,
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'PATCH_NOT_FOUND');
    assertCardUnchanged(dir, 'core-card', baseline);
    assert.equal(searchCards({ workspace: dir, query: 'missingtargetsummarytoken' }).total, 0);

    // Stale expectedVersion rejects both fields atomically.
    const stale = patchCard({
      workspace: dir,
      key: 'core-card',
      oldText: 'finalbodytoken',
      newText: 'stalenewbody',
      summary: 'stalesummarytoken must not land',
      expectedVersion: 2,
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'VERSION_CONFLICT');
    assert.equal(stale.current_version, 3);
    assertCardUnchanged(dir, 'core-card', baseline);
    assert.equal(searchCards({ workspace: dir, query: 'stalesummarytoken' }).total, 0);

    // Archived card rejects even when expectedVersion matches its current version.
    const archSaved = saveCard({
      workspace: dir,
      key: 'arch-card',
      category: 'concept',
      domain: 'core',
      title: 'Archived Card',
      summary: 'archsummarytoken initial',
      body: 'archbodytoken initial body.',
      expectedVersion: 0,
    });
    assert.equal(archSaved.ok, true, archSaved.message);
    const arch = archiveCard({ workspace: dir, key: 'arch-card', expectedVersion: 1 });
    assert.equal(arch.ok, true, arch.message);
    const archBefore = readFullCard(dir, 'arch-card');
    assert.equal(archBefore.status, 'archived');
    assert.equal(archBefore.version, 2);
    const patchArchived = patchCard({
      workspace: dir,
      key: 'arch-card',
      oldText: 'archbodytoken',
      newText: 'archbodyhacked',
      summary: 'archsummaryhacked must not land',
      expectedVersion: 2,
    });
    assert.equal(patchArchived.ok, false);
    assert.ok(typeof patchArchived.code === 'string' && patchArchived.code.length > 0);
    assertCardUnchanged(dir, 'arch-card', archBefore);
    assert.equal(readFullCard(dir, 'arch-card').summary, archBefore.summary);

    // Superseded card rejects even when expectedVersion matches its current version.
    const oldSaved = saveCard({
      workspace: dir,
      key: 'old-superseded',
      category: 'decision',
      domain: 'core',
      title: 'Old Superseded Decision',
      summary: 'oldsupersummarytoken initial',
      body: 'oldsupersededbodytoken initial body.',
      expectedVersion: 0,
    });
    assert.equal(oldSaved.ok, true, oldSaved.message);
    const replacement = saveCard({
      workspace: dir,
      key: 'new-replacement',
      category: 'decision',
      domain: 'core',
      title: 'New Replacement Decision',
      summary: 'newsupersummarytoken replacement',
      body: 'newsupersededbodytoken replacement body.',
      supersedes: 'old-superseded',
      expectedVersion: 0,
    });
    assert.equal(replacement.ok, true, replacement.message);
    const supersededBefore = readFullCard(dir, 'old-superseded');
    assert.equal(supersededBefore.status, 'superseded');
    assert.equal(supersededBefore.superseded_by, 'new-replacement');
    assert.equal(supersededBefore.version, 2);
    const patchSuperseded = patchCard({
      workspace: dir,
      key: 'old-superseded',
      oldText: 'oldsupersededbodytoken',
      newText: 'supersededbodyhacked',
      summary: 'supersededhacked must not land',
      expectedVersion: 2,
    });
    assert.equal(patchSuperseded.ok, false);
    assert.ok(typeof patchSuperseded.code === 'string' && patchSuperseded.code.length > 0);
    assertCardUnchanged(dir, 'old-superseded', supersededBefore);
    assert.equal(readFullCard(dir, 'old-superseded').summary, supersededBefore.summary);
    assert.equal(readFullCard(dir, 'new-replacement').version, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI patch --summary is atomic for success, empty, bare, ambiguous, stale, archived, and superseded targets', () => {
  const dir = makeTempDir('lav-maint-cli-');
  try {
    const init = initWorkspace({
      workspace: dir,
      projectId: 'maint-cli',
      domains: { core: 'Core CLI' },
    });
    assert.equal(init.ok, true);

    const saved = saveCard({
      workspace: dir,
      key: 'cli-card',
      category: 'note',
      domain: 'core',
      title: 'CLI Maintenance Card',
      summary: 'clioldsummarytoken initial summary',
      body: 'clioldbodytoken unique context.',
      epistemic: 'observation',
      recheck: 'Re-run CLI patch regression.',
      waypoints: ['src/core/lav-engine.mjs'],
      promotable: true,
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true, saved.message);
    const initial = readFullCard(dir, 'cli-card');

    const okRun = runCliJson(dir, [
      'patch',
      '--key', 'cli-card',
      '--old', 'clioldbodytoken',
      '--new', 'clinewbodytoken',
      '--summary', 'clinewsummarytoken updated summary',
      '--expected-version', '1',
    ]);
    assert.equal(okRun.status, 0, okRun.stderr || okRun.stdout);
    assert.equal(okRun.json?.ok, true);
    assert.equal(okRun.json.card.version, 2);
    assert.equal(okRun.json.card.summary, 'clinewsummarytoken updated summary');
    assert.equal(okRun.json.card.body, 'clinewbodytoken unique context.');
    assert.deepEqual(pickMeta(readFullCard(dir, 'cli-card')), pickMeta(initial));
    assert.equal(searchCards({ workspace: dir, query: 'clioldsummarytoken' }).total, 0);
    assert.equal(searchCards({ workspace: dir, query: 'clinewsummarytoken' }).total, 1);
    assert.equal(searchCards({ workspace: dir, query: 'clioldbodytoken' }).total, 0);
    assert.equal(searchCards({ workspace: dir, query: 'clinewbodytoken' }).total, 1);
    const baseline = readFullCard(dir, 'cli-card');

    // Empty --summary rejects atomically: neither body nor summary lands.
    const empty = runCliJson(dir, [
      'patch',
      '--key', 'cli-card',
      '--old', 'clinewbodytoken',
      '--new', 'emptybodyhacked',
      '--summary=',
      '--expected-version', '2',
    ]);
    assert.equal(empty.status, 1);
    assert.equal(empty.json?.ok, false);
    assert.equal(empty.json?.code, 'INVALID_INPUT');
    assertCardUnchanged(dir, 'cli-card', baseline);

    // Bare --summary without a value is rejected, not treated as omitted.
    const bare = runCliJson(dir, [
      'patch',
      '--key', 'cli-card',
      '--old', 'clinewbodytoken',
      '--new', 'barebodyhacked',
      '--summary',
      '--expected-version', '2',
    ]);
    assert.equal(bare.status, 1);
    assert.equal(bare.json?.ok, false);
    assert.ok(typeof bare.json?.code === 'string' && bare.json.code.length > 0);
    assertCardUnchanged(dir, 'cli-card', baseline);

    // Duplicate target rejects atomically even with a valid summary.
    const dupSaved = saveCard({
      workspace: dir,
      key: 'cli-dup-card',
      category: 'concept',
      domain: 'core',
      title: 'CLI Duplicate Target',
      summary: 'clidupinitial summary',
      body: 'clidupelem one and clidupelem two.',
      expectedVersion: 0,
    });
    assert.equal(dupSaved.ok, true, dupSaved.message);
    const dupBefore = readFullCard(dir, 'cli-dup-card');
    const dupRun = runCliJson(dir, [
      'patch',
      '--key', 'cli-dup-card',
      '--old', 'clidupelem',
      '--new', 'clidupreplaced',
      '--summary', 'clidupsummarytoken must not land',
      '--expected-version', '1',
    ]);
    assert.equal(dupRun.status, 1);
    assert.equal(dupRun.json?.ok, false);
    assert.equal(dupRun.json?.code, 'PATCH_AMBIGUOUS');
    assertCardUnchanged(dir, 'cli-dup-card', dupBefore);
    assert.equal(searchCards({ workspace: dir, query: 'clidupsummarytoken' }).total, 0);

    // Stale version rejects atomically.
    const stale = runCliJson(dir, [
      'patch',
      '--key', 'cli-card',
      '--old', 'clinewbodytoken',
      '--new', 'stalebodyhacked',
      '--summary', 'clistalesummarytoken must not land',
      '--expected-version', '1',
    ]);
    assert.equal(stale.status, 1);
    assert.equal(stale.json?.ok, false);
    assert.equal(stale.json?.code, 'VERSION_CONFLICT');
    assert.equal(stale.json?.current_version, 2);
    assertCardUnchanged(dir, 'cli-card', baseline);
    assert.equal(searchCards({ workspace: dir, query: 'clistalesummarytoken' }).total, 0);

    // Archived target rejects atomically.
    const archSaved = saveCard({
      workspace: dir,
      key: 'cli-arch-card',
      category: 'concept',
      domain: 'core',
      title: 'CLI Archived Card',
      summary: 'cliarchinitial summary',
      body: 'cliarcholdtoken initial body.',
      expectedVersion: 0,
    });
    assert.equal(archSaved.ok, true, archSaved.message);
    const arch = archiveCard({ workspace: dir, key: 'cli-arch-card', expectedVersion: 1 });
    assert.equal(arch.ok, true, arch.message);
    const archBefore = readFullCard(dir, 'cli-arch-card');
    const archRun = runCliJson(dir, [
      'patch',
      '--key', 'cli-arch-card',
      '--old', 'cliarcholdtoken',
      '--new', 'cliarchnewtoken',
      '--summary', 'cliarchnewsummary must not land',
      '--expected-version', '2',
    ]);
    assert.equal(archRun.status, 1);
    assert.equal(archRun.json?.ok, false);
    assertCardUnchanged(dir, 'cli-arch-card', archBefore);

    // Superseded target rejects atomically.
    const oldSaved = saveCard({
      workspace: dir,
      key: 'cli-old-superseded',
      category: 'decision',
      domain: 'core',
      title: 'CLI Old Superseded',
      summary: 'clioldsupersummary initial',
      body: 'clioldsupersededbodytoken initial body.',
      expectedVersion: 0,
    });
    assert.equal(oldSaved.ok, true, oldSaved.message);
    const replacement = saveCard({
      workspace: dir,
      key: 'cli-new-replacement',
      category: 'decision',
      domain: 'core',
      title: 'CLI New Replacement',
      summary: 'clinewreplacement summary',
      body: 'clinewreplacementbody replacement body.',
      supersedes: 'cli-old-superseded',
      expectedVersion: 0,
    });
    assert.equal(replacement.ok, true, replacement.message);
    const supersededBefore = readFullCard(dir, 'cli-old-superseded');
    const supersededRun = runCliJson(dir, [
      'patch',
      '--key', 'cli-old-superseded',
      '--old', 'clioldsupersededbodytoken',
      '--new', 'clisupersededhacked',
      '--summary', 'clisupersededsummary must not land',
      '--expected-version', '2',
    ]);
    assert.equal(supersededRun.status, 1);
    assert.equal(supersededRun.json?.ok, false);
    assertCardUnchanged(dir, 'cli-old-superseded', supersededBefore);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('same-key concurrent double write succeeds exactly once', async () => {
  const dir = makeTempDir('lav-maint-race-');
  try {
    const init = initWorkspace({
      workspace: dir,
      projectId: 'maint-race',
      domains: { core: 'Core race' },
    });
    assert.equal(init.ok, true);
    const saved = saveCard({
      workspace: dir,
      key: 'race-card',
      category: 'concept',
      domain: 'core',
      title: 'Race Card',
      summary: 'raceinitialsummary token',
      body: 'alphaOld betaOld',
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true, saved.message);

    const argsA = [
      'patch',
      '--key', 'race-card',
      '--old', 'alphaOld',
      '--new', 'alphaNew',
      '--summary', 'racewinalphatoken summary',
      '--expected-version', '1',
    ];
    const argsB = [
      'patch',
      '--key', 'race-card',
      '--old', 'betaOld',
      '--new', 'betaNew',
      '--summary', 'racewinbetatoken summary',
      '--expected-version', '1',
    ];

    const [resA, resB] = await Promise.all([
      runCliJsonAsync(dir, argsA),
      runCliJsonAsync(dir, argsB),
    ]);
    const results = [resA, resB];
    const winners = results.filter((r) => r.status === 0 && r.json?.ok === true);
    const losers = results.filter((r) => r.status === 1 && r.json?.ok === false);
    assert.equal(
      winners.length,
      1,
      `expected exactly one winner, got A=${JSON.stringify(resA)} B=${JSON.stringify(resB)}`,
    );
    assert.equal(losers.length, 1, 'expected exactly one losing write');
    assert.equal(losers[0].json.code, 'VERSION_CONFLICT');

    const finalCard = readFullCard(dir, 'race-card');
    assert.equal(finalCard.version, 2, 'version must advance exactly once');
    const winnerSummary = winners[0].json.card.summary;
    const loserIsAlpha = winnerSummary === 'racewinbetatoken summary';
    assert.ok(
      winnerSummary === 'racewinalphatoken summary' || winnerSummary === 'racewinbetatoken summary',
      `unexpected winner summary: ${winnerSummary}`,
    );
    assert.equal(finalCard.summary, winnerSummary);
    assert.equal(finalCard.body, loserIsAlpha ? 'alphaOld betaNew' : 'alphaNew betaOld');
    assert.equal(searchCards({ workspace: dir, query: 'raceinitialsummary' }).total, 0);
    assert.equal(
      searchCards({ workspace: dir, query: loserIsAlpha ? 'racewinalphatoken' : 'racewinbetatoken' }).total,
      0,
    );
    assert.equal(
      searchCards({ workspace: dir, query: loserIsAlpha ? 'racewinbetatoken' : 'racewinalphatoken' }).total,
      1,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('static domain views and inline HANDOFF card titles append [vN] at the end', () => {
  const viewsDir = makeTempDir('lav-maint-views-');
  const inlineDir = makeTempDir('lav-maint-inline-');
  try {
    const viewsInit = initWorkspace({
      workspace: viewsDir,
      projectId: 'view-version',
      domains: { alpha: 'Alpha domain', beta: 'Beta domain' },
    });
    assert.equal(viewsInit.ok, true);
    const created = applyBatch({
      workspace: viewsDir,
      cards: [
        {
          key: 'alpha-card',
          category: 'decision',
          domain: 'alpha',
          title: 'Alpha Title',
          summary: 'Alpha summary.',
          body: 'A'.repeat(2400),
        },
        {
          key: 'beta-card',
          category: 'concept',
          domain: 'beta',
          title: 'Beta Title',
          summary: 'Beta summary.',
          body: 'B'.repeat(2400),
        },
      ],
    });
    assert.equal(created.ok, true, created.message);
    assert.equal(created.handoff.mode, 'index');

    const updated = saveCard({
      workspace: viewsDir,
      key: 'alpha-card',
      category: 'decision',
      domain: 'alpha',
      title: 'Alpha Title',
      summary: 'Alpha summary v2.',
      body: 'A'.repeat(2400),
      expectedVersion: 1,
    });
    assert.equal(updated.ok, true, updated.message);
    assert.equal(updated.card.version, 2);

    const alphaView = fs.readFileSync(path.join(viewsDir, '.lavatory', 'views', 'alpha.md'), 'utf8');
    const betaView = fs.readFileSync(path.join(viewsDir, '.lavatory', 'views', 'beta.md'), 'utf8');
    const alphaLine = alphaView.split('\n').find((line) => line.startsWith('## `alpha-card`'));
    const betaLine = betaView.split('\n').find((line) => line.startsWith('## `beta-card`'));
    assert.ok(alphaLine, 'alpha view must contain alpha-card heading');
    assert.ok(betaLine, 'beta view must contain beta-card heading');
    assert.ok(alphaLine.includes('Alpha Title'));
    assert.ok(betaLine.includes('Beta Title'));
    assert.ok(alphaLine.endsWith('[v2]'), `alpha view heading must end with [v2], got: ${alphaLine}`);
    assert.ok(betaLine.endsWith('[v1]'), `beta view heading must end with [v1], got: ${betaLine}`);

    const inlineInit = initWorkspace({
      workspace: inlineDir,
      projectId: 'inline-version',
      domains: { core: 'Core inline' },
    });
    assert.equal(inlineInit.ok, true);
    const inlineCreated = applyBatch({
      workspace: inlineDir,
      cards: [
        {
          key: 'inline-one',
          category: 'concept',
          domain: 'core',
          title: 'Inline One',
          summary: 'Inline summary one.',
          body: 'Inline body one.',
        },
        {
          key: 'inline-two',
          category: 'decision',
          domain: 'core',
          title: 'Inline Two',
          summary: 'Inline summary two.',
          body: 'Inline body two.',
        },
      ],
    });
    assert.equal(inlineCreated.ok, true, inlineCreated.message);
    assert.equal(inlineCreated.handoff.mode, 'inline');

    const inlineUpdated = saveCard({
      workspace: inlineDir,
      key: 'inline-one',
      category: 'concept',
      domain: 'core',
      title: 'Inline One',
      summary: 'Inline summary one v2.',
      body: 'Inline body one v2.',
      expectedVersion: 1,
    });
    assert.equal(inlineUpdated.ok, true, inlineUpdated.message);
    assert.equal(inlineUpdated.card.version, 2);
    const rerendered = renderHandoff({ workspace: inlineDir });
    assert.equal(rerendered.ok, true, rerendered.message);
    assert.equal(rerendered.mode, 'inline');

    const handoff = fs.readFileSync(path.join(inlineDir, '.lavatory', 'HANDOFF.md'), 'utf8');
    const oneLine = handoff.split('\n').find((line) => line.startsWith('### `inline-one`'));
    const twoLine = handoff.split('\n').find((line) => line.startsWith('### `inline-two`'));
    assert.ok(oneLine, 'inline HANDOFF must contain inline-one heading');
    assert.ok(twoLine, 'inline HANDOFF must contain inline-two heading');
    assert.ok(oneLine.includes('Inline One'));
    assert.ok(twoLine.includes('Inline Two'));
    assert.ok(oneLine.endsWith('[v2]'), `inline heading must end with [v2], got: ${oneLine}`);
    assert.ok(twoLine.endsWith('[v1]'), `inline heading must end with [v1], got: ${twoLine}`);
  } finally {
    fs.rmSync(viewsDir, { recursive: true, force: true });
    fs.rmSync(inlineDir, { recursive: true, force: true });
  }
});

test('inline 6400-char boundary keeps original inline mode without [vN] suffixes when they push it over', () => {
  const directions = [];
  const makeEdgeWorkspace = (projectId, bodyLengths) => {
    const dir = makeTempDir('lav-maint-boundary-');
    directions.push(dir);
    const init = initWorkspace({
      workspace: dir,
      projectId,
      domains: { core: 'Core boundary' },
    });
    assert.equal(init.ok, true);
    const cards = bodyLengths.map((len, idx) => ({
      key: `edge-${String(idx + 1).padStart(2, '0')}`,
      category: 'decision',
      domain: 'core',
      title: 'T'.repeat(80),
      summary: 'S'.repeat(120),
      body: 'B'.repeat(len),
    }));
    const res = applyBatch({ workspace: dir, cards });
    assert.equal(res.ok, true, res.message);
    const handoff = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    return { dir, res, handoff };
  };

  const stripInlineVersionSuffix = (text) =>
    text
      .split('\n')
      .map((line) => (line.startsWith('### `') ? line.replace(/ \[v\d+\]$/, '') : line))
      .join('\n');

  try {
    const projectId = 'edge-boundary';
    const cardCount = 9;
    const baseBodyLengths = Array(cardCount).fill(300);
    const base = makeEdgeWorkspace(projectId, baseBodyLengths);
    assert.equal(base.res.handoff.mode, 'inline');
    const basePreVersionLength = stripInlineVersionSuffix(base.handoff).length;
    const targetPreVersionLength = 6400;
    const delta = targetPreVersionLength - basePreVersionLength;
    assert.ok(delta > 0, `boundary fixture baseline should be below 6400, got ${basePreVersionLength}`);

    const targetBodyLengths = [...baseBodyLengths];
    targetBodyLengths[0] += delta;
    const totalBodyChars = targetBodyLengths.reduce((sum, n) => sum + n, 0);
    assert.ok(
      totalBodyChars <= 4200,
      `boundary fixture must stay inside inline body budget, got ${totalBodyChars}`,
    );

    const target = makeEdgeWorkspace(projectId, targetBodyLengths);
    assert.equal(
      stripInlineVersionSuffix(target.handoff).length,
      targetPreVersionLength,
      'fixture pre-version length must land exactly on the 6400-char boundary',
    );
    assert.ok(
      targetPreVersionLength + cardCount * ' [v1]'.length > 6400,
      'adding [v1] to every card must exceed 6400 chars',
    );

    assert.equal(target.res.handoff.mode, 'inline');
    assert.equal(target.handoff.length, targetPreVersionLength);
    assert.ok(target.handoff.length <= 6400);
    assert.ok(target.handoff.includes('Complete snapshot:'));
    const inlineHeadings = target.handoff
      .split('\n')
      .filter((line) => line.startsWith('### `edge-'));
    assert.equal(inlineHeadings.length, cardCount);
    for (const line of inlineHeadings) {
      assert.ok(
        !/ \[v\d+\]$/.test(line),
        `version-less inline fallback heading must not carry [vN], got: ${line}`,
      );
    }
    assert.deepEqual(target.res.handoff.views_written, []);
    assert.equal(fs.existsSync(path.join(target.dir, '.lavatory', 'views')), false);
  } finally {
    for (const dir of directions) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
