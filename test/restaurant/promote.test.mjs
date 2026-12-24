import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  initWorkspace,
  saveCard,
  setFocus,
  archiveCard,
  readCards,
  promoteRestaurant,
} from '../../src/core/lav-engine.mjs';

const ENGINE_PATH = path.resolve('src/core/lav-engine.mjs');

function makeTempDir(prefix = 'lav-v03-promote-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(cwd, args) {
  return spawnSync(process.execPath, [ENGINE_PATH, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function walkFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, base));
    } else {
      out.push(path.relative(base, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

function readPromotedVersion(workspace, key) {
  const dbPath = path.join(workspace, '.lavatory', '.internal', 'lavatory.sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare('SELECT promoted_version FROM cards WHERE key = ?').get(key);
    return row ? row.promoted_version : undefined;
  } finally {
    db.close();
  }
}

function extractRelativeLinks(markdown) {
  const links = [];
  for (const m of markdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    const href = m[1].trim();
    if (!/^(?:https?:|mailto:|#)/i.test(href)) {
      links.push(href);
    }
  }
  return links;
}

function snapshotDir(dir) {
  if (!fs.existsSync(dir)) return null;
  const snap = {};
  for (const rel of walkFiles(dir)) {
    snap[rel] = fs.readFileSync(path.join(dir, rel), 'utf8');
  }
  return snap;
}

function seedBaselineWorkspace(dir) {
  initWorkspace({
    workspace: dir,
    projectId: 'promote-demo',
    projectSummary: 'Deterministic static promotion showcase',
    domains: {
      storage: 'SQLite single-file gatekeeper',
      protocol: 'Compact read/write contract',
    },
  });

  saveCard({
    workspace: dir,
    key: 'storage-model',
    category: 'concept',
    domain: 'storage',
    title: 'Short-Lived SQLite Gatekeeper',
    summary: 'Open per command and close in finally to prevent Windows locks',
    body: 'Each call opens the database briefly, executes its query or transaction, and closes immediately.',
    waypoints: ['storage-layer', 'lock-safety'],
    promotable: true,
    expectedVersion: 0,
  });

  saveCard({
    workspace: dir,
    key: 'proto-contract',
    category: 'concept',
    domain: 'protocol',
    title: 'Read vs Maintain Split',
    summary: 'Separate low-cost read operations from explicit maintenance calls',
    body: 'Default entry points expose only compact read operations to keep agent context lean.',
    promotable: true,
    expectedVersion: 0,
  });

  saveCard({
    workspace: dir,
    key: 'use-delete-journal',
    category: 'decision',
    domain: 'storage',
    title: 'Use DELETE Journal Mode',
    summary: 'Prefer DELETE journal over WAL for single-file portability',
    body: 'DELETE mode avoids lingering sidecar files when tools remove or archive the workspace directory.',
    waypoints: ['journal-mode'],
    promotable: true,
    expectedVersion: 0,
  });

  saveCard({
    workspace: dir,
    key: 'watchout-stale-cache',
    category: 'note',
    domain: 'storage',
    title: 'Avoid Cached DB Handles',
    summary: 'Cached handles break directory cleanup on Windows hosts',
    body: 'Keeping a connection open across idle turns prevents immediate directory deletion.',
    epistemic: 'negative',
    recheck: 'Re-test directory deletion immediately after an idle read call.',
    promotable: true,
    expectedVersion: 0,
  });
}

test('promote --dry-run computes would_write, would_remove, and unchanged without creating or altering .restaurant/', () => {
  const dir = makeTempDir();
  try {
    seedBaselineWorkspace(dir);

    // Dry run on fresh repo: does NOT create .restaurant/.
    const dryCli = runCli(dir, ['promote', '--dry-run', '--json']);
    assert.equal(dryCli.status, 0, dryCli.stderr);
    const dry1 = JSON.parse(dryCli.stdout);
    assert.equal(dry1.ok, true);
    assert.equal(dry1.applied, false);
    assert.equal(dry1.candidate_count, 4);
    assert.deepEqual(dry1.would_write, [
      'MENU.md',
      'concepts/protocol.md',
      'concepts/storage.md',
      'decisions/use-delete-journal.md',
      'watchouts.md',
    ]);
    assert.deepEqual(dry1.would_remove, []);
    assert.deepEqual(dry1.unchanged, []);
    assert.equal(fs.existsSync(path.join(dir, '.restaurant')), false);
    assert.equal(readPromotedVersion(dir, 'storage-model'), null);

    // Apply initial promotion.
    const apply1 = promoteRestaurant({ workspace: dir, apply: true });
    assert.equal(apply1.ok, true);

    // Now archive a decision and update a concept, then dry-run again.
    const dec = readCards({ workspace: dir, keys: ['use-delete-journal'] }).cards[0];
    archiveCard({ workspace: dir, key: 'use-delete-journal', expectedVersion: dec.version });

    const con = readCards({ workspace: dir, keys: ['storage-model'] }).cards[0];
    saveCard({
      workspace: dir,
      key: 'storage-model',
      category: 'concept',
      domain: 'storage',
      title: 'Short-Lived SQLite Gatekeeper',
      summary: 'Updated summary for diff check',
      body: 'Each call opens the database briefly, executes its query or transaction, and closes immediately.',
      promotable: true,
      expectedVersion: con.version,
    });

    const beforeSnap = snapshotDir(path.join(dir, '.restaurant'));
    const dry2Cli = runCli(dir, ['promote', '--dry-run', '--json']);
    assert.equal(dry2Cli.status, 0, dry2Cli.stderr);
    const dry2 = JSON.parse(dry2Cli.stdout);
    assert.equal(dry2.ok, true);
    assert.equal(dry2.applied, false);
    assert.deepEqual(dry2.would_write, ['MENU.md', 'concepts/storage.md']);
    assert.deepEqual(dry2.would_remove, ['decisions/use-delete-journal.md']);
    assert.deepEqual(dry2.unchanged, ['concepts/protocol.md', 'watchouts.md']);

    // Dry run must leave .restaurant/ byte-for-byte untouched.
    assert.deepEqual(snapshotDir(path.join(dir, '.restaurant')), beforeSnap);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('promote --apply writes pure-static .restaurant tree and updates promoted_version in SQLite', () => {
  const dir = makeTempDir();
  try {
    seedBaselineWorkspace(dir);

    const cli = runCli(dir, ['promote', '--apply', '--json']);
    assert.equal(cli.status, 0, cli.stderr);
    const res = JSON.parse(cli.stdout);
    assert.equal(res.ok, true);
    assert.equal(res.applied, true);
    assert.equal(res.candidate_count, 4);
    assert.deepEqual(res.written, [
      'MENU.md',
      'concepts/protocol.md',
      'concepts/storage.md',
      'decisions/use-delete-journal.md',
      'watchouts.md',
    ]);
    assert.deepEqual(res.removed, []);

    const restDir = path.join(dir, '.restaurant');
    const files = walkFiles(restDir);
    assert.deepEqual(files, [
      'MENU.md',
      'concepts/protocol.md',
      'concepts/storage.md',
      'decisions/use-delete-journal.md',
      'watchouts.md',
    ]);

    // promoted_version updated in SQLite and matches card version.
    for (const key of ['storage-model', 'proto-contract', 'use-delete-journal', 'watchout-stale-cache']) {
      const card = readCards({ workspace: dir, keys: [key] }).cards[0];
      assert.equal(card.promoted_version, 1);
      assert.equal(readPromotedVersion(dir, key), 1);
    }

    // Re-running apply with no changes reports all unchanged.
    const rerun = promoteRestaurant({ workspace: dir, apply: true });
    assert.equal(rerun.ok, true);
    assert.deepEqual(rerun.written, []);
    assert.deepEqual(rerun.removed, []);
    assert.equal(rerun.unchanged.length, 5);

    // Updating a card and re-promoting advances promoted_version.
    saveCard({
      workspace: dir,
      key: 'proto-contract',
      category: 'concept',
      domain: 'protocol',
      title: 'Read vs Maintain Split',
      summary: 'Refined separation between read and maintain phases',
      body: 'Keep default discovery commands read-only and explicit maintenance isolated.',
      promotable: true,
      expectedVersion: 1,
    });
    assert.equal(readPromotedVersion(dir, 'proto-contract'), 1);

    const apply2 = promoteRestaurant({ workspace: dir, apply: true });
    assert.equal(apply2.ok, true);
    assert.deepEqual(apply2.written, ['concepts/protocol.md']);
    assert.equal(readPromotedVersion(dir, 'proto-contract'), 2);

    const menu = fs.readFileSync(path.join(restDir, 'MENU.md'), 'utf8');
    assert.match(menu, /concepts\/storage\.md/);
    assert.match(menu, /concepts\/protocol\.md/);
    assert.match(menu, /decisions\/use-delete-journal\.md/);
    assert.match(menu, /watchouts\.md/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('promote hard-excludes focus, hypothesis notes, archived, superseded, and promotable=false cards', () => {
  const dir = makeTempDir();
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'exclude-demo',
      domains: { core: 'Core domain' },
    });

    // Focus via setFocus.
    setFocus({ workspace: dir, summary: 'SECRET FOCUS MUST NOT PROMOTE', body: 'In-flight task' });

    // Even attempting saveCard with category=focus and promotable=true stays excluded.
    const savedFocus = saveCard({
      workspace: dir,
      key: 'current',
      category: 'focus',
      domain: 'core',
      title: 'Current Focus',
      summary: 'Forced focus attempt',
      body: 'Should never appear in .restaurant',
      promotable: true,
      expectedVersion: 1,
    });
    assert.equal(savedFocus.ok, true);
    assert.equal(savedFocus.card.promotable, false);

    // Hypothesis note with promotable=true -> hard-excluded.
    const hyp = saveCard({
      workspace: dir,
      key: 'hyp-note',
      category: 'note',
      domain: 'core',
      title: 'Tentative Hypothesis',
      summary: 'Must never promote even with promotable=true',
      body: 'Unverified conjecture.',
      epistemic: 'hypothesis',
      recheck: 'Run benchmark to verify.',
      promotable: true,
      expectedVersion: 0,
    });
    assert.equal(hyp.ok, true);
    assert.equal(hyp.card.promotable, true);

    // Observation note with promotable=true -> included in watchouts.
    saveCard({
      workspace: dir,
      key: 'obs-note',
      category: 'note',
      domain: 'core',
      title: 'Verified Observation',
      summary: 'Durable pitfall worth promoting',
      body: 'Observed consistent behavior across repeated runs.',
      epistemic: 'observation',
      promotable: true,
      expectedVersion: 0,
    });

    // Archived concept -> excluded.
    saveCard({
      workspace: dir,
      key: 'archived-concept',
      category: 'concept',
      domain: 'core',
      title: 'Old Archived Concept',
      summary: 'Should not promote after archiving',
      body: 'No longer active.',
      promotable: true,
      expectedVersion: 0,
    });
    archiveCard({ workspace: dir, key: 'archived-concept', expectedVersion: 1 });

    // Superseded decision -> excluded; replacement -> included.
    saveCard({
      workspace: dir,
      key: 'old-decision',
      category: 'decision',
      domain: 'core',
      title: 'Legacy Decision',
      summary: 'Superseded decision must not promote',
      body: 'Replaced by new-decision.',
      promotable: true,
      expectedVersion: 0,
    });
    saveCard({
      workspace: dir,
      key: 'new-decision',
      category: 'decision',
      domain: 'core',
      title: 'Current Decision',
      summary: 'Active replacement decision',
      body: 'Current standard choice.',
      promotable: true,
      supersedes: ['old-decision'],
      expectedVersion: 0,
    });

    // promotable: false concept -> excluded.
    saveCard({
      workspace: dir,
      key: 'private-concept',
      category: 'concept',
      domain: 'core',
      title: 'Private Working Concept',
      summary: 'Explicitly marked non-promotable',
      body: 'Internal draft only.',
      promotable: false,
      expectedVersion: 0,
    });

    const res = promoteRestaurant({ workspace: dir, apply: true });
    assert.equal(res.ok, true);
    assert.equal(res.candidate_count, 2);

    const restDir = path.join(dir, '.restaurant');
    assert.deepEqual(walkFiles(restDir), [
      'MENU.md',
      'decisions/new-decision.md',
      'watchouts.md',
    ]);

    const allContent = walkFiles(restDir)
      .map((rel) => fs.readFileSync(path.join(restDir, rel), 'utf8'))
      .join('\n');
    assert.ok(!allContent.includes('Forced focus attempt'));
    assert.ok(!allContent.includes('Tentative Hypothesis'));
    assert.ok(!allContent.includes('Old Archived Concept'));
    assert.ok(!allContent.includes('Legacy Decision'));
    assert.ok(!allContent.includes('Private Working Concept'));
    assert.ok(allContent.includes('Current Decision'));
    assert.ok(allContent.includes('Verified Observation'));

    assert.equal(readPromotedVersion(dir, 'hyp-note'), null);
    assert.equal(readPromotedVersion(dir, 'archived-concept'), null);
    assert.equal(readPromotedVersion(dir, 'old-decision'), null);
    assert.equal(readPromotedVersion(dir, 'private-concept'), null);
    assert.equal(readPromotedVersion(dir, 'new-decision'), 1);
    assert.equal(readPromotedVersion(dir, 'obs-note'), 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('privacy and decoupling lint blocks --apply with PROMOTE_LINT_FAILED and leaves .restaurant/ untouched', () => {
  const cases = [
    { name: 'windows abs path', body: 'Config lives at C:\\Users\\alice\\secret here.', expectedCode: 'ABS_WINDOWS_PATH' },
    { name: 'posix /Users path', body: 'Project stored in /Users/alice/app directory.', expectedCode: 'ABS_POSIX_PATH' },
    { name: 'posix /home path', body: 'Key file located at /home/bob/key on server.', expectedCode: 'ABS_POSIX_PATH' },
    { name: 'sk- token', body: 'Token example sk-test000000000000 leaked.', expectedCode: 'SECRET_TOKEN' },
    { name: 'ghp_ token', body: 'PAT example ghp_000000000000 leaked.', expectedCode: 'SECRET_TOKEN' },
    { name: 'github_pat_ token', body: 'PAT example github_pat_000000000000 leaked.', expectedCode: 'SECRET_TOKEN' },
    { name: 'npm_ token', body: 'NPM token npm_000000000000 leaked.', expectedCode: 'SECRET_TOKEN' },
    { name: 'AKIA key', body: 'AWS key AKIA0000000000000000 leaked.', expectedCode: 'SECRET_TOKEN' },
    { name: 'RSA private key', body: '-----BEGIN RSA PRIVATE KEY-----\nfake\n-----END RSA PRIVATE KEY-----', expectedCode: 'SECRET_TOKEN' },
    { name: 'Bearer token', body: 'Authorization: Bearer testtoken0000000000', expectedCode: 'SECRET_TOKEN' },
    { name: 'source line anchor', body: 'See store.mjs:42 for the exact branch.', expectedCode: 'SOURCE_LINE_ANCHOR' },
    { name: 'deep relative path', body: 'Implemented inside src/core/store.mjs module.', expectedCode: 'DEEP_RELATIVE_PATH' },
    { name: 'script tag', body: 'Unsafe markup <script>alert(1)</script> here.', expectedCode: 'SCRIPT_CONTENT' },
    { name: 'javascript URL', body: 'Click [here](javascript:alert(1)) to run.', expectedCode: 'SCRIPT_CONTENT' },
  ];

  // Case A: lint failure when .restaurant/ does not yet exist.
  for (const tc of cases) {
    const dir = makeTempDir('lav-v03-lint-');
    try {
      initWorkspace({ workspace: dir, projectId: 'lint-demo', domains: { sec: 'Security' } });
      saveCard({
        workspace: dir,
        key: 'bad-card',
        category: 'concept',
        domain: 'sec',
        title: 'Lint Test Card',
        summary: 'Contains disallowed snippet',
        body: tc.body,
        promotable: true,
        expectedVersion: 0,
      });

      const res = promoteRestaurant({ workspace: dir, apply: true });
      assert.equal(res.ok, false, `Expected failure for ${tc.name}`);
      assert.equal(res.code, 'PROMOTE_LINT_FAILED', `Expected PROMOTE_LINT_FAILED for ${tc.name}`);
      assert.ok(
        res.findings.some((f) => f.code === tc.expectedCode),
        `Expected finding code ${tc.expectedCode} for ${tc.name}, got ${JSON.stringify(res.findings)}`,
      );
      assert.equal(fs.existsSync(path.join(dir, '.restaurant')), false, `.restaurant/ must not be created for ${tc.name}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Case B: lint failure via CLI when valid .restaurant/ already exists leaves it completely untouched.
  const existingDir = makeTempDir('lav-v03-lint-existing-');
  try {
    seedBaselineWorkspace(existingDir);
    assert.equal(promoteRestaurant({ workspace: existingDir, apply: true }).ok, true);
    const beforeSnap = snapshotDir(path.join(existingDir, '.restaurant'));

    saveCard({
      workspace: existingDir,
      key: 'leaky-note',
      category: 'note',
      domain: 'storage',
      title: 'Leaky Recheck',
      summary: 'Recheck leaks path',
      body: 'Safe body content.',
      epistemic: 'negative',
      recheck: 'Inspect /Users/alice/app before retiring.',
      promotable: true,
      expectedVersion: 0,
    });

    const cli = runCli(existingDir, ['promote', '--apply', '--json']);
    assert.equal(cli.status, 1);
    const parsed = JSON.parse(cli.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, 'PROMOTE_LINT_FAILED');
    assert.ok(parsed.findings.some((f) => f.field === 'recheck' && f.code === 'ABS_POSIX_PATH'));
    assert.deepEqual(snapshotDir(path.join(existingDir, '.restaurant')), beforeSnap);
  } finally {
    fs.rmSync(existingDir, { recursive: true, force: true });
  }
});

test('re-running promote --apply after archiving or un-promoting removes stale files and cleans empty subdirs', () => {
  const dir = makeTempDir();
  try {
    seedBaselineWorkspace(dir);
    assert.equal(promoteRestaurant({ workspace: dir, apply: true }).ok, true);

    const restDir = path.join(dir, '.restaurant');
    assert.ok(fs.existsSync(path.join(restDir, 'decisions', 'use-delete-journal.md')));
    assert.ok(fs.existsSync(path.join(restDir, 'watchouts.md')));
    assert.ok(fs.existsSync(path.join(restDir, 'concepts', 'storage.md')));

    // Archive the only decision and un-promote the watchout note.
    archiveCard({ workspace: dir, key: 'use-delete-journal', expectedVersion: 1 });
    saveCard({
      workspace: dir,
      key: 'watchout-stale-cache',
      category: 'note',
      domain: 'storage',
      title: 'Avoid Cached DB Handles',
      summary: 'Un-promoted watchout',
      body: 'Moved back to private memory.',
      epistemic: 'negative',
      recheck: 'Re-test directory deletion immediately after an idle read call.',
      promotable: false,
      expectedVersion: 1,
    });

    const res1 = promoteRestaurant({ workspace: dir, apply: true });
    assert.equal(res1.ok, true);
    assert.deepEqual(res1.removed, ['decisions/use-delete-journal.md', 'watchouts.md']);
    assert.equal(fs.existsSync(path.join(restDir, 'decisions', 'use-delete-journal.md')), false);
    assert.equal(fs.existsSync(path.join(restDir, 'decisions')), false, 'Empty decisions/ subdir must be removed');
    assert.equal(fs.existsSync(path.join(restDir, 'watchouts.md')), false);

    // Archive both remaining concepts -> concepts/ subdir removed cleanly too.
    archiveCard({ workspace: dir, key: 'storage-model', expectedVersion: 1 });
    archiveCard({ workspace: dir, key: 'proto-contract', expectedVersion: 1 });

    const res2 = promoteRestaurant({ workspace: dir, apply: true });
    assert.equal(res2.ok, true);
    assert.deepEqual(res2.removed, ['concepts/protocol.md', 'concepts/storage.md']);
    assert.equal(fs.existsSync(path.join(restDir, 'concepts')), false, 'Empty concepts/ subdir must be removed');
    assert.deepEqual(walkFiles(restDir), ['MENU.md']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('generated .restaurant/ contains only .md files, MENU.md <= 60 lines, and all MENU links resolve', () => {
  const dir = makeTempDir();
  try {
    initWorkspace({
      workspace: dir,
      projectId: 'static-menu-demo',
      projectSummary: 'Verifies link integrity and strict MENU.md line budget',
      domains: {
        alpha: 'Alpha concepts',
        beta: 'Beta concepts',
        gamma: 'Gamma concepts',
      },
    });

    for (const dom of ['alpha', 'beta', 'gamma']) {
      saveCard({
        workspace: dir,
        key: `${dom}-concept`,
        category: 'concept',
        domain: dom,
        title: `${dom} Architecture`,
        summary: `Core overview for ${dom}`,
        body: `Mechanism-level overview for the ${dom} domain.`,
        promotable: true,
        expectedVersion: 0,
      });
    }

    // Create 25 decisions (more than MENU.md display cap of 20) to verify line limit strictly.
    for (let i = 1; i <= 25; i += 1) {
      const id = String(i).padStart(2, '0');
      saveCard({
        workspace: dir,
        key: `dec-${id}`,
        category: 'decision',
        domain: i % 2 === 0 ? 'alpha' : 'beta',
        title: `Decision ${id}`,
        summary: `Summary for architecture decision ${id}`,
        body: `Rationale for decision ${id} kept cleanly decoupled.`,
        promotable: true,
        expectedVersion: 0,
      });
    }

    saveCard({
      workspace: dir,
      key: 'note-watchout',
      category: 'note',
      domain: 'gamma',
      title: 'Gamma Pitfall',
      summary: 'Watchout entry for link check',
      body: 'Always verify ordering invariants before writing.',
      epistemic: 'observation',
      promotable: true,
      expectedVersion: 0,
    });

    const res = promoteRestaurant({ workspace: dir, apply: true });
    assert.equal(res.ok, true);

    const restDir = path.join(dir, '.restaurant');
    const files = walkFiles(restDir);
    assert.ok(files.length > 0);
    for (const rel of files) {
      assert.ok(rel.endsWith('.md'), `Non-markdown file found in .restaurant/: ${rel}`);
      assert.ok(!/\.(?:js|mjs|cjs|sh|ps1|bat)$/i.test(rel), `Executable script found: ${rel}`);
    }

    const menuPath = path.join(restDir, 'MENU.md');
    const menu = fs.readFileSync(menuPath, 'utf8');
    const lineCount = menu.trimEnd().split('\n').length;
    assert.ok(lineCount <= 60, `Expected MENU.md <= 60 lines, got ${lineCount}`);

    const links = extractRelativeLinks(menu);
    assert.ok(links.length >= 4, 'Expected MENU.md to contain concept, decision, and watchout links');
    for (const href of links) {
      const resolved = path.resolve(restDir, href);
      assert.ok(
        resolved.startsWith(restDir + path.sep) && fs.existsSync(resolved),
        `Broken or escaping MENU.md link: ${href}`,
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
