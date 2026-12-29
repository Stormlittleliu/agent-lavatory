import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..', '..');
const SHOW_INSIGHTS_PATH = path.resolve(REPO_ROOT, 'src', 'cli', 'show-insights.mjs');
const SHOW_HTML_PATH = path.resolve(REPO_ROOT, 'src', 'cli', 'show-html.mjs');
const SHOW_PATH = path.resolve(REPO_ROOT, 'src', 'cli', 'show.mjs');

async function loadModules() {
  const [{ summarizeCards }, { renderHtml }, { renderTerminal }] = await Promise.all([
    import(pathToFileURL(SHOW_INSIGHTS_PATH).href),
    import(pathToFileURL(SHOW_HTML_PATH).href),
    import(pathToFileURL(SHOW_PATH).href),
  ]);
  assert.equal(typeof summarizeCards, 'function', 'summarizeCards must be exported as a function');
  assert.equal(typeof renderHtml, 'function', 'renderHtml must be exported as a function');
  assert.equal(typeof renderTerminal, 'function', 'renderTerminal must be exported as a function');
  return { summarizeCards, renderHtml, renderTerminal };
}

function makeReport(cards = [], overrides = {}) {
  return {
    ok: true,
    project: 'insights-fixture',
    package_version: '0.4.2-rc.1',
    counts: {
      active: cards.length,
      archived: 0,
      superseded: 0,
      updated: cards.filter((c) => Number.isSafeInteger(c.version) && c.version > 1).length,
      decisions: cards.filter((c) => c.category === 'decision').length,
    },
    cards,
    hints: [],
    ...overrides,
  };
}

function assertNoRawXss(html) {
  const lower = html.toLowerCase();
  assert.doesNotMatch(lower, /<script>\s*alert/);
  assert.doesNotMatch(lower, /<img\s+src=x/);
  assert.doesNotMatch(lower, /<svg\s+onload/);
}

test('summarizeCards handles empty input', async () => {
  const { summarizeCards } = await loadModules();
  assert.deepEqual(summarizeCards([]), {
    first: 0,
    multi: 0,
    unknown: 0,
    domains: [],
  });
});

test('summarizeCards classifies versions strictly (positive safe integers only)', async () => {
  const { summarizeCards } = await loadModules();
  const cards = [
    { key: 'v1', domain: 'core', version: 1, updated_at: '2026-12-01T00:00:00Z' },
    { key: 'v2', domain: 'core', version: 2, updated_at: '2026-12-02T00:00:00Z' },
    { key: 'vmax', domain: 'core', version: Number.MAX_SAFE_INTEGER, updated_at: '2026-12-03T00:00:00Z' },
    { key: 'v0', domain: 'edge', version: 0, updated_at: '2026-12-01T00:00:00Z' },
    { key: 'vneg', domain: 'edge', version: -1, updated_at: '2026-12-01T00:00:00Z' },
    { key: 'vfloat', domain: 'edge', version: 1.5, updated_at: '2026-12-01T00:00:00Z' },
    { key: 'vnan', domain: 'edge', version: Number.NaN, updated_at: '2026-12-01T00:00:00Z' },
    { key: 'vinf', domain: 'edge', version: Number.POSITIVE_INFINITY, updated_at: '2026-12-01T00:00:00Z' },
    { key: 'vninf', domain: 'edge', version: Number.NEGATIVE_INFINITY, updated_at: '2026-12-01T00:00:00Z' },
    { key: 'vstr1', domain: 'edge', version: '1', updated_at: '2026-12-01T00:00:00Z' },
    { key: 'vnull', domain: 'edge', version: null, updated_at: '2026-12-01T00:00:00Z' },
    { key: 'vundef', domain: 'edge', version: undefined, updated_at: '2026-12-01T00:00:00Z' },
    { key: 'vunsafe', domain: 'edge', version: Number.MAX_SAFE_INTEGER + 1, updated_at: '2026-12-01T00:00:00Z' },
    { key: 'vbool', domain: 'edge', version: true, updated_at: '2026-12-01T00:00:00Z' },
  ];

  const result = summarizeCards(cards);
  assert.equal(result.first, 1);
  assert.equal(result.multi, 2);
  assert.equal(result.unknown, 11);

  const core = result.domains.find((d) => d.domain === 'core');
  const edge = result.domains.find((d) => d.domain === 'edge');
  assert.deepEqual(core, {
    domain: 'core',
    total: 3,
    first: 1,
    multi: 2,
    unknown: 0,
    latest: '2026-12-03',
  });
  assert.deepEqual(edge, {
    domain: 'edge',
    total: 11,
    first: 0,
    multi: 0,
    unknown: 11,
    latest: '2026-12-01',
  });
});

test('summarizeCards defaults missing domain to 未分域 and sorts by total desc then domain code unit asc', async () => {
  const { summarizeCards } = await loadModules();
  const cards = [
    { key: 'k1', domain: 'z', version: 1, updated_at: '2026-01-01T00:00:00Z' },
    { key: 'k2', domain: 'a', version: 1, updated_at: '2026-01-01T00:00:00Z' },
    { key: 'k3', domain: 'B', version: 1, updated_at: '2026-01-01T00:00:00Z' },
    { key: 'k4', domain: '', version: 1, updated_at: '2026-01-02T00:00:00Z' },
    { key: 'k5', domain: '   ', version: 2, updated_at: '2026-01-03T00:00:00Z' },
    { key: 'k6', domain: undefined, version: 1, updated_at: '2026-01-01T00:00:00Z' },
    { key: 'k7', domain: 'mid', version: 1, updated_at: '2026-01-04T00:00:00Z' },
    { key: 'k8', domain: 'mid', version: 2, updated_at: '2026-01-05T00:00:00Z' },
  ];

  const result = summarizeCards(cards);
  assert.deepEqual(
    result.domains.map((d) => ({ domain: d.domain, total: d.total })),
    [
      { domain: '未分域', total: 3 },
      { domain: 'mid', total: 2 },
      // Code unit order: 'B' (0x42) < 'a' (0x61) < 'z' (0x7A)
      { domain: 'B', total: 1 },
      { domain: 'a', total: 1 },
      { domain: 'z', total: 1 },
    ],
  );
  assert.equal(result.domains[0].latest, '2026-01-03');
  assert.equal(result.domains[1].latest, '2026-01-05');
});

test('summarizeCards normalizes latest date to UTC YYYY-MM-DD across timezones and returns null when invalid', async () => {
  const { summarizeCards } = await loadModules();
  const cards = [
    // 2026-12-29 23:30 -02:00 === 2026-12-30 01:30 UTC
    { key: 'tz-west', domain: 'west', version: 1, updated_at: '2026-12-29T23:30:00-02:00' },
    // 2026-12-30 01:30 +08:00 === 2026-12-29 17:30 UTC
    { key: 'tz-east', domain: 'east', version: 1, updated_at: '2026-12-30T01:30:00+08:00' },
    // Mixed valid and invalid in same domain
    { key: 'mixed-bad', domain: 'mixed', version: 1, updated_at: 'not-a-date' },
    { key: 'mixed-good', domain: 'mixed', version: 1, updated_at: '2026-06-15T23:59:59+05:30' },
    // Only invalid / missing timestamps
    { key: 'none-1', domain: 'nodate', version: 1, updated_at: '' },
    { key: 'none-2', domain: 'nodate', version: 2, updated_at: 'invalid' },
    { key: 'none-3', domain: 'nodate', version: 1, updated_at: null },
  ];

  const result = summarizeCards(cards);
  const byDomain = new Map(result.domains.map((d) => [d.domain, d]));
  assert.equal(byDomain.get('west').latest, '2026-12-30');
  assert.equal(byDomain.get('east').latest, '2026-12-29');
  assert.equal(byDomain.get('mixed').latest, '2026-06-15');
  assert.equal(byDomain.get('nodate').latest, null);
});

test('summarizeCards does not mutate input array or card objects', async () => {
  const { summarizeCards } = await loadModules();
  const cards = [
    Object.freeze({ key: 'c1', domain: 'alpha', version: 1, updated_at: '2026-05-01T00:00:00Z' }),
    Object.freeze({ key: 'c2', domain: '', version: 2, updated_at: '2026-05-02T00:00:00Z' }),
  ];
  Object.freeze(cards);
  const snapshot = structuredClone(cards);

  const summary = summarizeCards(cards);
  assert.deepEqual(cards, snapshot);
  assert.equal(summary.first, 1);
  assert.equal(summary.multi, 1);
  assert.equal(summary.unknown, 0);
});

test('renderHtml normal report shows 首版, 多版本, 领域分布, scope note, and valid read command without claiming already read', async () => {
  const { renderHtml } = await loadModules();
  const boundaryKey = `a${'b'.repeat(79)}`; // length 80 (max allowed)
  const cards = [
    {
      key: 'valid-card.v1_a-b',
      title: 'Valid First Version',
      category: 'concept',
      domain: 'core',
      summary: 'First version summary',
      version: 1,
      promoted_version: null,
      updated_at: '2026-12-29T01:00:00.000Z',
    },
    {
      key: boundaryKey,
      title: 'Boundary Key Card',
      category: 'decision',
      domain: '',
      summary: 'Multi version summary',
      version: 2,
      promoted_version: null,
      updated_at: '2026-12-29T02:00:00.000Z',
    },
  ];

  const html = renderHtml(makeReport(cards));
  assert.ok(html.includes('首版'), 'normal HTML must include 首版');
  assert.ok(html.includes('多版本'), 'normal HTML must include 多版本');
  assert.ok(html.includes('领域分布'), 'normal HTML must include 领域分布');
  assert.ok(html.includes('有效卡'), 'normal HTML must state active-card scope');
  assert.ok(html.includes('未分域'), 'normal HTML must display 未分域 for empty domain');
  assert.ok(html.includes('lavatory read valid-card.v1_a-b'), 'valid key v1 must output lavatory read command');
  assert.ok(html.includes(`lavatory read ${boundaryKey}`), '80-char valid key v2 must output lavatory read command');
  assert.ok(html.includes('status=active'), 'read verification hint must reference status=active');
  assert.ok(html.includes('v1') && html.includes('v2'), 'read verification hint must reference vN');
  assert.doesNotMatch(html, /已读取本卡|已完成读取|已读该卡/);
});

test('renderHtml does not emit lavatory read command for illegal keys or non-positive-safe-integer versions', async () => {
  const { renderHtml } = await loadModules();
  const illegalKeys = [
    'UpperCase',
    '-leading-dash',
    '.leading-dot',
    'has space',
    'evil;rm -rf /',
    'a'.repeat(81),
    '中文key',
    '',
  ];
  const cards = [
    ...illegalKeys.map((key, idx) => ({
      key,
      title: `Illegal ${idx}`,
      category: 'note',
      domain: 'sec',
      summary: `Illegal key case ${idx}`,
      version: 1,
      promoted_version: null,
      updated_at: '2026-12-29T00:00:00.000Z',
    })),
    {
      key: 'bad-ver-zero',
      title: 'Version Zero',
      category: 'note',
      domain: 'sec',
      summary: 'Non-positive version',
      version: 0,
      promoted_version: null,
      updated_at: '2026-12-29T00:00:00.000Z',
    },
    {
      key: 'bad-ver-float',
      title: 'Version Float',
      category: 'note',
      domain: 'sec',
      summary: 'Float version',
      version: 1.5,
      promoted_version: null,
      updated_at: '2026-12-29T00:00:00.000Z',
    },
    {
      key: 'bad-ver-str',
      title: 'Version String',
      category: 'note',
      domain: 'sec',
      summary: 'String version',
      version: '2',
      promoted_version: null,
      updated_at: '2026-12-29T00:00:00.000Z',
    },
    {
      key: 'bad-ver-unsafe',
      title: 'Version Unsafe',
      category: 'note',
      domain: 'sec',
      summary: 'Unsafe integer version',
      version: Number.MAX_SAFE_INTEGER + 1,
      promoted_version: null,
      updated_at: '2026-12-29T00:00:00.000Z',
    },
  ];

  const html = renderHtml(makeReport(cards));
  assert.doesNotMatch(html, /lavatory read /, 'illegal keys and invalid versions must not construct lavatory read commands');
});

test('renderHtml omits insights sections on empty and error reports', async () => {
  const { renderHtml } = await loadModules();

  const emptyHtml = renderHtml(makeReport([]));
  assert.equal(emptyHtml.includes('首版'), false, 'empty HTML must not show 首版');
  assert.equal(emptyHtml.includes('多版本'), false, 'empty HTML must not show 多版本');
  assert.equal(emptyHtml.includes('领域分布'), false, 'empty HTML must not show 领域分布');
  assert.doesNotMatch(emptyHtml, /lavatory read /);

  const historyOnlyHtml = renderHtml(makeReport([], {
    counts: { active: 0, archived: 2, superseded: 1, updated: 0, decisions: 0 },
  }));
  assert.equal(historyOnlyHtml.includes('首版'), false, 'history-only empty HTML must not show 首版');
  assert.equal(historyOnlyHtml.includes('多版本'), false, 'history-only empty HTML must not show 多版本');
  assert.equal(historyOnlyHtml.includes('领域分布'), false, 'history-only empty HTML must not show 领域分布');

  const errorHtml = renderHtml({
    ok: false,
    code: 'NOT_INITIALIZED',
    error: '<script>alert("err")</script>',
    cards: [
      {
        key: 'stray-card',
        title: 'Stray',
        category: 'note',
        domain: 'core',
        summary: 'Should not show insights on error',
        version: 1,
        promoted_version: null,
        updated_at: '2026-12-29T00:00:00.000Z',
      },
    ],
  });
  assert.equal(errorHtml.includes('首版'), false, 'error HTML must not show 首版');
  assert.equal(errorHtml.includes('多版本'), false, 'error HTML must not show 多版本');
  assert.equal(errorHtml.includes('领域分布'), false, 'error HTML must not show 领域分布');
  assert.equal(errorHtml.includes('stray-card'), false, 'error HTML must not render stray card key');
  assert.equal(errorHtml.includes('Should not show insights on error'), false, 'error HTML must not render stray card summary');
  assert.doesNotMatch(errorHtml, /lavatory read /);
  assert.doesNotMatch(errorHtml, /id="empty-state"/);
  assert.doesNotMatch(errorHtml, /暂无有效卡片 · 两步开始/);
  assert.doesNotMatch(errorHtml, /已有历史记录/);
  assert.ok(errorHtml.includes('NOT_INITIALIZED'));
  assertNoRawXss(errorHtml);
});

test('renderTerminal shows 首版, 多版本, 领域分布 only when cards exist', async () => {
  const { renderTerminal } = await loadModules();

  const emptyText = renderTerminal(makeReport([]));
  assert.equal(emptyText.includes('首版'), false, 'empty terminal output must not show 首版');
  assert.equal(emptyText.includes('多版本'), false, 'empty terminal output must not show 多版本');
  assert.equal(emptyText.includes('领域分布'), false, 'empty terminal output must not show 领域分布');

  const normalText = renderTerminal(makeReport([
    {
      key: 'term-card-1',
      title: 'Term Card 1',
      category: 'concept',
      domain: 'core',
      summary: 'First',
      version: 1,
      promoted_version: null,
      updated_at: '2026-12-29T01:00:00Z',
    },
    {
      key: 'term-card-2',
      title: 'Term Card 2',
      category: 'decision',
      domain: '',
      summary: 'Second',
      version: 3,
      promoted_version: null,
      updated_at: '2026-12-29T02:00:00Z',
    },
  ]));
  assert.ok(normalText.includes('首版'), 'normal terminal output must include 首版');
  assert.ok(normalText.includes('多版本'), 'normal terminal output must include 多版本');
  assert.ok(normalText.includes('领域分布'), 'normal terminal output must include 领域分布');
  assert.ok(normalText.includes('core'));
  assert.ok(normalText.includes('未分域'));
});

test('renderHtml and renderTerminal safely escape malicious domain, key, title, and summary', async () => {
  const { renderHtml, renderTerminal } = await loadModules();
  const maliciousDomain = '<script>alert("D")</script>\nINJECT';
  const maliciousKey = '<img src=x onerror=alert(1)>';
  const maliciousTitle = '<svg onload=alert(1)> & "T"';
  const maliciousSummary = 'Summary <script>alert(2)</script> & \'S\'';

  const report = makeReport([
    {
      key: maliciousKey,
      title: maliciousTitle,
      category: 'note',
      domain: maliciousDomain,
      summary: maliciousSummary,
      version: 1,
      promoted_version: null,
      updated_at: '2026-12-29T00:00:00.000Z',
    },
  ]);

  const html = renderHtml(report);
  assertNoRawXss(html);
  assert.match(html, /(?:&lt;|&#0*60;|&#x0*3c;)script/i);
  assert.match(html, /(?:&lt;|&#0*60;|&#x0*3c;)img/i);
  assert.match(html, /(?:&lt;|&#0*60;|&#x0*3c;)svg/i);
  assert.doesNotMatch(html, /lavatory read /);

  const terminal = renderTerminal(report);
  assert.ok(terminal.includes('\\nINJECT'), 'terminal output must escape newline control chars');
  assert.equal(terminal.includes('\nINJECT'), false, 'terminal output must not emit raw injected newline');
});

test('renderHtml normalizes card, recent, and domain dates to UTC YYYY-MM-DD and shows — for invalid values', async () => {
  const { extractUtcDate, renderHtml } = await import(pathToFileURL(SHOW_INSIGHTS_PATH).href)
    .then(async (insights) => ({
      extractUtcDate: insights.extractUtcDate,
      renderHtml: (await import(pathToFileURL(SHOW_HTML_PATH).href)).renderHtml,
    }));
  assert.equal(typeof extractUtcDate, 'function', 'extractUtcDate must be exported as a function');
  assert.equal(extractUtcDate('2026-12-29T23:30:00-02:00'), '2026-12-30');
  assert.equal(extractUtcDate('2026-12-30T01:30:00+08:00'), '2026-12-29');
  assert.equal(extractUtcDate('not-a-date'), null);

  const cards = [
    {
      key: 'tz-west-card',
      title: 'West Offset Card',
      category: 'concept',
      domain: 'west',
      summary: 'UTC cross-day forward',
      version: 1,
      promoted_version: null,
      updated_at: '2026-12-29T23:30:00-02:00',
    },
    {
      key: 'tz-east-card',
      title: 'East Offset Card',
      category: 'note',
      domain: 'east',
      summary: 'UTC cross-day backward',
      version: 2,
      promoted_version: null,
      updated_at: '2026-12-30T01:30:00+08:00',
    },
    {
      key: 'bad-date-card',
      title: 'Invalid Date Card',
      category: 'note',
      domain: 'nodate',
      summary: 'Invalid updated_at',
      version: 1,
      promoted_version: null,
      updated_at: 'not-a-date',
    },
  ];

  const html = renderHtml(makeReport(cards));

  // Card list & card facts (UTC normalized)
  assert.match(html, /class="meta-date" datetime="2026-12-29T23:30:00-02:00">2026-12-30<\/time>/);
  assert.match(html, /<dt>更新时间<\/dt><dd><time datetime="2026-12-29T23:30:00-02:00">2026-12-30<\/time><\/dd>/);
  assert.match(html, /class="meta-date" datetime="2026-12-30T01:30:00\+08:00">2026-12-29<\/time>/);
  assert.match(html, /<dt>更新时间<\/dt><dd><time datetime="2026-12-30T01:30:00\+08:00">2026-12-29<\/time><\/dd>/);
  assert.match(html, /class="meta-date" datetime="not-a-date">—<\/time>/);
  assert.match(html, /<dt>更新时间<\/dt><dd><time datetime="not-a-date">—<\/time><\/dd>/);

  // Recent changes section
  const recentMatch = html.match(/<section class="recent-panel"[\s\S]*?<\/section>/);
  assert.ok(recentMatch, 'HTML must contain recent-panel');
  const recentHtml = recentMatch[0];
  assert.ok(recentHtml.includes('<time>2026-12-30</time>'), 'recent-panel must show UTC date 2026-12-30');
  assert.ok(recentHtml.includes('<time>2026-12-29</time>'), 'recent-panel must show UTC date 2026-12-29');
  assert.ok(recentHtml.includes('<time>—</time>'), 'recent-panel must show — for invalid date');
  assert.equal(recentHtml.includes('not-a-date'), false, 'recent-panel must not show raw invalid date');

  // Domain distribution table
  const domainMatch = html.match(/<details class="domain-panel"[\s\S]*?<\/details>/);
  assert.ok(domainMatch, 'HTML must contain domain-panel');
  const domainHtml = domainMatch[0];
  assert.ok(domainHtml.includes('<time datetime="2026-12-30">2026-12-30</time>'), 'domain-panel must show UTC date 2026-12-30');
  assert.ok(domainHtml.includes('<time datetime="2026-12-29">2026-12-29</time>'), 'domain-panel must show UTC date 2026-12-29');
  assert.ok(domainHtml.includes('<td class="domain-col-date">—</td>'), 'domain-panel must show — for invalid date');
});
