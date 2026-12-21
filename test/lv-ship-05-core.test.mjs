import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { computeFileAnchor } from '../src/core/freshness.mjs';
import { renderHandoffView } from '../src/core/handoff-view.mjs';
import { listDocsWithFreshness } from '../src/core/queries.mjs';
import { openStore } from '../src/core/store.mjs';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

function openTestStore(t, project = 'lv-ship-05-core') {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-ship05-store-'));
  const store = openStore({ project, dataDir });
  t.after(() => {
    try {
      store.close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
  return { store, dataDir };
}

function saveDoc(store, key, fields = {}) {
  const result = store.doc_save({
    key,
    title: `Title ${key}`,
    body: `Body ${key}`,
    source: 'lv-ship-05-core-test',
    expected_version: 0,
    ...fields,
  });
  assert.equal(result.ok, true, `doc_save(${key}) must succeed: ${JSON.stringify(result)}`);
  return result.doc;
}

function assertNoLoneSurrogate(text, label) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        assert.fail(`${label}: found lone high surrogate at ${i}`);
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      assert.fail(`${label}: found lone low surrogate at ${i}`);
    }
  }
}

test('renderHandoffView puts alerts, excerpt budget, and excerpts before the index with safe fences', (t) => {
  const root = makeTempDir(t, 'lav-ship05-handoff-');
  fs.writeFileSync(path.join(root, 'src.txt'), 'v1\n', 'utf8');
  const goodAnchor = computeFileAnchor(root, 'src.txt');
  const staleAnchor = { ...goodAnchor, sha256: '0'.repeat(64) };

  const longHandoffBody = [
    '# Long Handoff',
    '',
    'Intro line.',
    '',
    '```js',
    'console.log("fence inside handoff");',
    '```',
    '',
    'long handoff detail '.repeat(180),
    '',
    'END_OF_LONG_HANDOFF',
  ].join('\n');
  assert.ok(longHandoffBody.length > 2000);

  const docs = [
    {
      key: 'a-long-handoff',
      version: 1,
      title: 'Long Handoff',
      kind: 'handoff',
      scopes: ['core'],
      anchors: [],
      polarity: null,
      recheck: null,
      body: longHandoffBody,
    },
    {
      key: 'b-decision',
      version: 1,
      title: 'Follow-up Decision',
      kind: 'decision',
      scopes: [],
      anchors: [],
      polarity: null,
      recheck: null,
      body: '# Follow-up Decision\n\nDECISION_FOLLOWUP_BODY stays visible after the long handoff.\n',
    },
    {
      key: 'neg-note',
      version: 1,
      title: 'Negative Note',
      kind: 'note',
      scopes: [],
      anchors: [goodAnchor],
      polarity: 'negative',
      recheck: 'Re-check src.txt before relying on this note.',
      body: 'Negative note body.',
    },
    {
      key: 'stale-note',
      version: 1,
      title: 'Stale Note',
      kind: 'note',
      scopes: [],
      anchors: [staleAnchor],
      polarity: null,
      recheck: null,
      body: 'Stale note body.',
    },
  ];

  const view = renderHandoffView({
    project: 'lv-ship-05',
    projectRoot: root,
    docs,
    generatedAt: '2026-01-02T03:04:05.000Z',
    version: '0.0.0-test',
  });

  const alertsIndex = view.indexOf('## Risk & Freshness Alerts');
  const excerptsIndex = view.indexOf('## Active Handoff & Decision Excerpts');
  const indexIndex = view.indexOf('## Active Documents Index');
  const recoveryIndex = view.indexOf('## Opt-In Recovery Commands');
  assert.ok(alertsIndex > 0, 'alerts section must be present');
  assert.ok(excerptsIndex > alertsIndex, 'excerpts must follow alerts');
  assert.ok(indexIndex > excerptsIndex, 'index must follow excerpts');
  assert.ok(recoveryIndex > indexIndex, 'recovery commands must follow index');

  const alertsSection = view.slice(alertsIndex, excerptsIndex);
  assert.ok(alertsSection.includes('neg-note@1'));
  assert.ok(alertsSection.includes('stale-note@1'));

  const excerptsSection = view.slice(excerptsIndex, indexIndex);
  assert.match(
    excerptsSection,
    /_Budget: 600 code points\/doc, 6000 total; showing 2 of 2 handoff\/decision doc\(s\) \(0 omitted\); expand via `lavatory read <key>` or MCP `doc_read`\._/,
  );
  assert.ok(excerptsSection.includes('### a-long-handoff@1 (handoff)'));
  assert.ok(excerptsSection.includes('### b-decision@1 (decision)'));
  assert.ok(excerptsSection.includes('DECISION_FOLLOWUP_BODY'));
  assert.ok(excerptsSection.includes('````text'), 'dynamic fence must exceed backticks in the excerpt');
  assert.equal(
    excerptsSection
      .split('\n')
      .some((line) => line === '````'),
    true,
    'dynamic fence must be closed cleanly',
  );
  assert.ok(
    excerptsSection.indexOf('### a-long-handoff@1 (handoff)') <
      excerptsSection.indexOf('### b-decision@1 (decision)'),
    'handoff excerpts must sort before decision excerpts',
  );

  const indexSection = view.slice(indexIndex, recoveryIndex);
  assert.ok(indexSection.includes('_Showing 4 active doc(s)._'));
  assert.ok(indexSection.includes('| a-long-handoff@1 |'));
  assert.ok(indexSection.includes('| b-decision@1 |'));
});

test('renderHandoffView caps alert lines, and the 15-doc fixture shows handoff content before char 1500', (t) => {
  const root = makeTempDir(t, 'lav-ship05-handoff-fixture-');
  fs.writeFileSync(path.join(root, 'src.txt'), 'v1\n', 'utf8');
  const goodAnchor = computeFileAnchor(root, 'src.txt');
  const staleAnchor = { ...goodAnchor, sha256: '1'.repeat(64) };

  const manyAlerts = [];
  for (let i = 1; i <= 12; i += 1) {
    manyAlerts.push({
      key: `alert-${String(i).padStart(2, '0')}`,
      version: 1,
      title: `Alert ${i}`,
      kind: 'note',
      scopes: [],
      anchors: [goodAnchor],
      polarity: 'negative',
      recheck: 'Re-check src.txt',
      body: `Alert body ${i}`,
    });
  }
  const cappedView = renderHandoffView({
    project: 'alerts',
    projectRoot: root,
    docs: manyAlerts,
    generatedAt: '2026-01-02T03:04:05.000Z',
    version: '0.0.0-test',
  });
  const cappedAlertsSection = cappedView.slice(
    cappedView.indexOf('## Risk & Freshness Alerts'),
    cappedView.indexOf('## Active Handoff & Decision Excerpts'),
  );
  assert.ok(cappedAlertsSection.includes('- alert-01@1'));
  assert.ok(cappedAlertsSection.includes('- alert-10@1'));
  assert.equal(cappedAlertsSection.includes('alert-11@1'), false);
  assert.equal(cappedAlertsSection.includes('alert-12@1'), false);
  assert.ok(cappedAlertsSection.includes('- ... (+2 more alerts)'));

  const docs15 = [
    {
      key: 'handoff-main',
      version: 3,
      title: 'Current handoff',
      kind: 'handoff',
      scopes: ['core'],
      anchors: [],
      polarity: null,
      recheck: null,
      body: [
        '# Current Handoff',
        '',
        'HANDOFF_FIRST_SCREEN_MARKER actionable next steps.',
        '',
        '## Section One',
        '',
        'Detailed handoff context. '.repeat(40),
      ].join('\n'),
    },
  ];
  for (let i = 1; i <= 10; i += 1) {
    docs15.push({
      key: `doc-${String(i).padStart(2, '0')}`,
      version: 1,
      title: `Document ${i}`,
      kind: i % 3 === 0 ? 'decision' : i % 2 === 0 ? 'plan' : 'note',
      scopes: [],
      anchors: [],
      polarity: null,
      recheck: null,
      body: `Body for document ${i}. `.repeat(20),
    });
  }
  for (let i = 11; i <= 13; i += 1) {
    docs15.push({
      key: `doc-${String(i).padStart(2, '0')}`,
      version: 1,
      title: `Document ${i}`,
      kind: 'report',
      scopes: [],
      anchors: [],
      polarity: null,
      recheck: null,
      body: `Body for document ${i}. `.repeat(20),
    });
  }
  docs15.push({
    key: 'risk-note',
    version: 1,
    title: 'Risk Note',
    kind: 'note',
    scopes: [],
    anchors: [staleAnchor],
    polarity: null,
    recheck: null,
    body: 'Risk content.',
  });
  assert.equal(docs15.length, 15);

  const view15 = renderHandoffView({
    project: 'fixture-15',
    projectRoot: root,
    docs: docs15,
    generatedAt: '2026-01-02T03:04:05.000Z',
    version: '0.0.0-test',
  });
  const markerIndex = view15.indexOf('HANDOFF_FIRST_SCREEN_MARKER');
  assert.ok(markerIndex > 0, 'handoff excerpt body must be rendered');
  assert.ok(markerIndex < 1500, `handoff excerpt must start well before char 1500 (got ${markerIndex})`);
  assert.ok(view15.indexOf('## Active Handoff & Decision Excerpts') < view15.indexOf('## Active Documents Index'));
  assert.ok(view15.indexOf('## Active Documents Index') > markerIndex);
});

test('renderHandoffView handles an empty store cleanly with explicit zero budgets', (t) => {
  const root = makeTempDir(t, 'lav-ship05-handoff-empty-');
  const view = renderHandoffView({
    project: 'empty-project',
    projectRoot: root,
    docs: [],
    generatedAt: '2026-01-02T03:04:05.000Z',
    version: '0.0.0-test',
  });
  assert.ok(view.startsWith('# Lavatory Handoff View\n'));
  assert.ok(view.includes('READ-ONLY DERIVED SNAPSHOT'));
  assert.equal(view.includes('## Risk & Freshness Alerts'), false);
  assert.ok(view.includes('## Active Handoff & Decision Excerpts'));
  assert.ok(
    view.includes('_Budget: 600 code points/doc, 6000 total; showing 0 of 0 handoff/decision doc(s) (0 omitted);'),
  );
  assert.ok(view.includes('_No active handoff or decision documents._'));
  assert.ok(view.includes('_No active documents._'));
  const excerptsIndex = view.indexOf('## Active Handoff & Decision Excerpts');
  const indexIndex = view.indexOf('## Active Documents Index');
  const recoveryIndex = view.indexOf('## Opt-In Recovery Commands');
  assert.ok(excerptsIndex >= 0 && indexIndex > excerptsIndex && recoveryIndex > indexIndex);
  assert.ok(view.includes('- CLI read: `lavatory read <key>`'));
  assert.ok(view.endsWith('\n'));
});

test('listDocsWithFreshness omits match without a query and returns contextual match objects for explicit queries', (t) => {
  const { store } = openTestStore(t);

  saveDoc(store, 'session-link', {
    title: 'Session linkage',
    body: 'Use parent_session_id to group child sessions.',
  });
  const updated = store.doc_save({
    key: 'session-link',
    title: 'Session linkage',
    body: 'Use parent_session_id to group child sessions cleanly.',
    source: 'lv-ship-05-core-test',
    expected_version: 1,
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.doc.version, 2);

  saveDoc(store, 'deploy-cn', {
    title: '部署手册',
    body: '发布前检查迁移脚本与回滚步骤。',
  });
  saveDoc(store, 'case-note', {
    title: 'Deployment Checklist',
    body: 'Run smoke tests after release.',
  });
  saveDoc(store, 'multi-a', {
    title: 'Multi A',
    body: 'sharedterm alpha context.',
  });
  saveDoc(store, 'multi-b', {
    title: 'Multi B',
    body: 'SHAREDTERM beta context.',
  });
  saveDoc(store, 'long-snippet', {
    title: 'Long Snippet',
    body: `start line\n\n${'背景😀 '.repeat(40)}\tCONTEXT_NEEDLE\t${'尾随内容✨ '.repeat(40)}`,
  });

  const all = listDocsWithFreshness(store, {});
  assert.equal(all.ok, true);
  assert.ok(all.items.length >= 6);
  for (const item of all.items) {
    assert.equal(Object.hasOwn(item, 'match'), false, `${item.key} must omit match without query`);
    assert.equal(Object.hasOwn(item, 'anchors'), false, `${item.key} must omit anchors`);
    assert.equal(typeof item.freshness_status, 'string');
  }
  const emptyQuery = listDocsWithFreshness(store, { query: '' });
  assert.equal(emptyQuery.ok, true);
  for (const item of emptyQuery.items) {
    assert.equal(Object.hasOwn(item, 'match'), false, `${item.key} must omit match for empty query`);
  }

  const byParentId = listDocsWithFreshness(store, { query: 'parent_session_id' });
  assert.equal(byParentId.ok, true);
  assert.equal(byParentId.total, 1);
  const sessionItem = byParentId.items[0];
  assert.equal(sessionItem.key, 'session-link');
  assert.deepEqual(sessionItem.match, {
    fields: ['body'],
    source: 'session-link@2',
    snippet: 'Use parent_session_id to group child sessions cleanly.',
  });
  assert.equal(Object.hasOwn(sessionItem, 'anchors'), false);
  assert.equal(typeof sessionItem.freshness_status, 'string');

  const byTitleChinese = listDocsWithFreshness(store, { query: '部署' });
  assert.equal(byTitleChinese.total, 1);
  assert.equal(byTitleChinese.items[0].key, 'deploy-cn');
  assert.deepEqual(byTitleChinese.items[0].match, {
    fields: ['title'],
    source: 'deploy-cn@1',
    snippet: '部署手册',
  });

  const byBodyChinese = listDocsWithFreshness(store, { query: '迁移脚本' });
  assert.equal(byBodyChinese.total, 1);
  assert.equal(byBodyChinese.items[0].key, 'deploy-cn');
  assert.deepEqual(byBodyChinese.items[0].match.fields, ['body']);
  assert.ok(byBodyChinese.items[0].match.snippet.includes('迁移脚本'));
  assert.equal(byBodyChinese.items[0].match.source, 'deploy-cn@1');

  const caseInsensitive = listDocsWithFreshness(store, { query: 'DEPLOYMENT' });
  assert.equal(caseInsensitive.total, 1);
  assert.equal(caseInsensitive.items[0].key, 'case-note');
  assert.deepEqual(caseInsensitive.items[0].match, {
    fields: ['title'],
    source: 'case-note@1',
    snippet: 'Deployment Checklist',
  });

  const caseInsensitiveBody = listDocsWithFreshness(store, { query: 'SMOKE TESTS' });
  assert.equal(caseInsensitiveBody.total, 1);
  assert.equal(caseInsensitiveBody.items[0].key, 'case-note');
  assert.deepEqual(caseInsensitiveBody.items[0].match.fields, ['body']);
  assert.ok(caseInsensitiveBody.items[0].match.snippet.includes('smoke tests'));

  const multi = listDocsWithFreshness(store, { query: 'sHaReDtErM' });
  assert.equal(multi.total, 2);
  assert.deepEqual(multi.items.map((item) => item.key), ['multi-a', 'multi-b']);
  assert.equal(multi.items[0].match.fields.includes('body'), true);
  assert.equal(multi.items[1].match.fields.includes('body'), true);
  assert.equal(multi.items[1].match.snippet.includes('SHAREDTERM'), true);

  const longMatch = listDocsWithFreshness(store, { query: 'context_needle' });
  assert.equal(longMatch.total, 1);
  assert.equal(longMatch.items[0].key, 'long-snippet');
  const { snippet } = longMatch.items[0].match;
  assert.ok(snippet.includes('CONTEXT_NEEDLE'));
  assert.ok([...snippet].length <= 160, `snippet must be <=160 code points (got ${[...snippet].length})`);
  assert.ok(snippet.startsWith('…') && snippet.endsWith('…'));
  assert.equal(/[\r\n\t]/.test(snippet), false, 'snippet whitespace must be collapsed');
  assertNoLoneSurrogate(snippet, 'long-match snippet');
  assert.deepEqual(longMatch.items[0].match.fields, ['body']);
});

test('listDocsWithFreshness paginates, handles zero matches, and isolates archived docs', (t) => {
  const { store } = openTestStore(t, 'lv-ship-05-core-queries');

  saveDoc(store, 'page-a', { title: 'Page A', body: 'alpha_needle one' });
  saveDoc(store, 'page-b', { title: 'Page B', body: 'alpha_needle two' });
  saveDoc(store, 'page-c', { title: 'Page C', body: 'alpha_needle three' });
  saveDoc(store, 'active-match', { title: 'Active Match', body: 'ARCHIVE_ONLY_TOKEN active copy' });
  saveDoc(store, 'archived-match', { title: 'Archived Match', body: 'ARCHIVE_ONLY_TOKEN archived copy' });
  const archived = store.doc_archive({ key: 'archived-match', expected_version: 1 });
  assert.equal(archived.ok, true);

  const page = listDocsWithFreshness(store, { query: 'alpha_needle', limit: 2, offset: 1 });
  assert.equal(page.ok, true);
  assert.equal(page.total, 3);
  assert.deepEqual(page.items.map((item) => item.key), ['page-b', 'page-c']);
  assert.deepEqual(page.items[0].match, {
    fields: ['body'],
    source: 'page-b@1',
    snippet: 'alpha_needle two',
  });
  assert.equal(page.items[1].match.source, 'page-c@1');

  const zero = listDocsWithFreshness(store, { query: '__definitely_no_such_term__' });
  assert.equal(zero.ok, true);
  assert.equal(zero.total, 0);
  assert.deepEqual(zero.items, []);
  assert.equal(zero.archived_count, 1);
  assert.deepEqual(zero.archived_keys, ['archived-match']);

  const isolated = listDocsWithFreshness(store, { query: 'ARCHIVE_ONLY_TOKEN' });
  assert.equal(isolated.ok, true);
  assert.equal(isolated.total, 1);
  assert.deepEqual(isolated.items.map((item) => item.key), ['active-match']);
  assert.equal(isolated.items[0].match.source, 'active-match@1');
  assert.equal(isolated.items[0].match.fields.includes('body'), true);
  assert.equal(isolated.archived_count, 1);
  assert.deepEqual(isolated.archived_keys, ['archived-match']);
  assert.equal(
    isolated.items.some((item) => item.key === 'archived-match'),
    false,
    'archived matching doc must not be returned among active items',
  );
});
