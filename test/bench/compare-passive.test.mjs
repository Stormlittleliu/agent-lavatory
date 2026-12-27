import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initWorkspace, saveCard } from '../../src/core/lav-engine.mjs';
import { createObserver } from '../../bench/policy-diff.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(HERE, '../../bench/compare-passive.mjs');
const REPLAY_PATH = path.resolve(HERE, '../../src/cli/passive-replay.mjs');
const REPORT_FIELDS = [
  'events',
  'candidateEvents',
  'differences',
  'direct',
  'downstream',
  'rate',
  'candidateRate',
  'baseline',
  'strict',
  'examples',
];
const REASONS = ['selected', 'empty', 'duplicate', 'budget', 'fallback'];

function makeProject(prefix = 'lav-compare-passive-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const init = initWorkspace({
    workspace: dir,
    projectId: 'compare-passive',
    domains: { core: 'Core' },
  });
  assert.equal(init.ok, true, init.message);
  return dir;
}

function makeDir(prefix = 'lav-compare-passive-outside-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function saveOk(dir, spec) {
  const result = saveCard({
    workspace: dir,
    category: 'concept',
    domain: 'core',
    body: 'Compare passive test card body.',
    expectedVersion: 0,
    ...spec,
  });
  assert.equal(result.ok, true, result.message);
}

function toInput(lines) {
  const body = lines
    .map((line) => (typeof line === 'string' ? line : JSON.stringify(line)))
    .join('\n');
  return body ? `${body}\n` : '';
}

function run(script, args, input) {
  return spawnSync(process.execPath, [script, ...args], { input, encoding: 'utf8' });
}

function parseSingleJson(stdout) {
  assert.ok(stdout.endsWith('\n'));
  const body = stdout.slice(0, -1);
  assert.equal(body.includes('\n'), false);
  return JSON.parse(body);
}

function compare(dir, lines) {
  const result = run(CLI_PATH, ['--workspace', dir], toInput(lines));
  assert.equal(result.stderr, '');
  return { result, out: parseSingleJson(result.stdout) };
}

function snapshot(dir) {
  const entries = [];
  function walk(current, relative) {
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      const rel = relative ? path.join(relative, item.name) : item.name;
      const abs = path.join(current, item.name);
      if (item.isDirectory()) {
        entries.push(`d:${rel}`);
        walk(abs, rel);
      } else if (item.isFile()) {
        entries.push(`f:${rel}:${fs.statSync(abs).size}`);
      }
    }
  }
  walk(dir, '');
  return entries.sort();
}

function assertReportShape(out) {
  assert.equal(out.ok, true);
  assert.ok(Number.isInteger(out.skipped) && out.skipped >= 0);
  for (const field of REPORT_FIELDS) assert.ok(Object.hasOwn(out, field), field);
  for (const field of ['events', 'candidateEvents', 'differences', 'direct', 'downstream']) {
    assert.ok(Number.isInteger(out[field]) && out[field] >= 0, field);
  }
  assert.equal(out.rate, out.events === 0 ? null : out.differences / out.events);
  assert.equal(
    out.candidateRate,
    out.candidateEvents === 0 ? null : out.differences / out.candidateEvents,
  );
  for (const side of ['baseline', 'strict']) {
    const bucket = out[side];
    assert.ok(Number.isInteger(bucket.hits) && bucket.hits >= 0, side);
    assert.deepEqual(Object.keys(bucket.reasons).sort(), [...REASONS].sort());
    for (const reason of REASONS) {
      assert.ok(Number.isInteger(bucket.reasons[reason]) && bucket.reasons[reason] >= 0);
    }
    const total = REASONS.reduce((sum, reason) => sum + bucket.reasons[reason], 0);
    assert.equal(total, out.events);
    assert.equal(bucket.hits, bucket.reasons.selected);
  }
  assert.ok(Array.isArray(out.examples) && out.examples.length <= 8);
  for (const example of out.examples) {
    assert.ok(Number.isInteger(example.seq) && example.seq >= 1);
    for (const side of ['baseline', 'strict']) {
      const hit = example[side];
      assert.ok(
        hit === null ||
          (typeof hit.key === 'string' && Number.isInteger(hit.version) && hit.version > 0),
      );
    }
    assert.ok(REASONS.includes(example.baselineReason));
    assert.ok(REASONS.includes(example.strictReason));
    assert.ok(example.classification === 'direct' || example.classification === 'downstream');
  }
}

test('rejects invalid workspaces and returns the observer empty report with a generic code', () => {
  const initDir = makeProject();
  const otherDir = makeDir();
  try {
    const secret = JSON.stringify({
      host: 'codex',
      payload: { session_id: 'INPUT_SECRET_SESSION', secret: 'INPUT_SECRET_SENTINEL' },
    });
    const cases = [
      { args: [], code: 'WORKSPACE_REQUIRED' },
      { args: ['--workspace'], code: 'WORKSPACE_REQUIRED' },
      { args: ['--workspace', 'relative/workspace'], code: 'WORKSPACE_NOT_ABSOLUTE' },
      { args: ['--workspace', otherDir], code: 'NOT_INITIALIZED' },
      { args: ['--workspace', path.join(initDir, 'sub')], code: 'NOT_INITIALIZED' },
      { args: ['--workspace', initDir, '--bogus'], code: 'INVALID_ARGUMENT' },
    ];
    for (const item of cases) {
      const result = run(CLI_PATH, item.args, secret);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, '');
      const out = parseSingleJson(result.stdout);
      assert.deepEqual(out, {
        ok: false,
        code: item.code,
        skipped: 0,
        ...createObserver().report(),
      });
      for (const value of [initDir, otherDir, 'INPUT_SECRET_SESSION', 'INPUT_SECRET_SENTINEL']) {
        assert.equal(result.stdout.includes(value), false);
      }
    }
    assert.equal(fs.existsSync(path.join(otherDir, '.lavatory')), false);
  } finally {
    fs.rmSync(initDir, { recursive: true, force: true });
    fs.rmSync(otherDir, { recursive: true, force: true });
  }
});

test('handles all hosts, redacts sentinels, and never writes', () => {
  const dir = makeProject();
  try {
    saveOk(dir, {
      key: 'core-card',
      title: 'CORE_TITLE_SENTINEL',
      summary: 'CORE_SUMMARY_SENTINEL',
      body: 'CORE_BODY_SENTINEL',
      waypoints: ['src/core.js'],
    });
    saveOk(dir, {
      key: 'docs-card',
      title: 'DOCS_TITLE_SENTINEL',
      summary: 'DOCS_SUMMARY_SENTINEL',
      body: 'DOCS_BODY_SENTINEL',
      waypoints: ['docs/guide.md'],
    });
    const abs = (name) => path.join(dir, name);
    const lines = [
      {
        host: 'claude',
        payload: {
          session_id: 'claude-sid',
          cwd: dir,
          tool_calls: [{ tool_name: 'Read', tool_input: { file_path: abs('src/core.js') } }],
        },
      },
      {
        host: 'codex',
        payload: {
          session_id: 'codex-sid',
          cwd: dir,
          tool_name: 'write_file',
          tool_input: { file_path: abs('docs/guide.md') },
        },
      },
      {
        host: 'gemini',
        payload: {
          session_id: 'gemini-sid',
          cwd: dir,
          tool_name: 'replace',
          tool_input: { file_path: abs('src/core.js') },
        },
      },
      {
        host: 'antigravity',
        payload: {
          session_id: 'antigravity-sid',
          cwd: dir,
          tool_name: 'save_file',
          tool_input: { path: abs('src/core.js') },
        },
      },
      {
        host: 'dsh',
        payload: {
          sid: 'dsh-sid',
          agent: 'dsh-agent',
          cwd: dir,
          tool_name: 'edit',
          tool_input: { filePath: abs('docs/guide.md') },
        },
      },
    ];
    const before = snapshot(dir);
    const { result, out } = compare(dir, lines);
    assert.equal(result.status, 0);
    assertReportShape(out);
    assert.equal(out.events, 5);
    assert.equal(out.candidateEvents, 5);
    assert.equal(out.skipped, 0);
    assert.equal(out.differences, 0);
    assert.equal(out.baseline.hits, 5);
    assert.equal(out.strict.hits, 5);
    assert.deepEqual(out.examples, []);
    assert.deepEqual(snapshot(dir), before);
    for (const value of [
      'CORE_TITLE_SENTINEL',
      'CORE_SUMMARY_SENTINEL',
      'CORE_BODY_SENTINEL',
      'DOCS_TITLE_SENTINEL',
      'DOCS_SUMMARY_SENTINEL',
      'DOCS_BODY_SENTINEL',
      dir,
    ]) {
      assert.equal(result.stdout.includes(value), false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('skips bad lines and empty values and rejects root escape paths', () => {
  const dir = makeProject();
  const outside = makeDir();
  try {
    saveOk(dir, { key: 'live-card', title: 'Live', summary: 'Live', waypoints: ['src/live.js'] });
    const livePath = path.join(dir, 'src', 'live.js');
    const outsidePath = path.join(outside, 'src', 'live.js');
    const read = (session, cwd, filePath, extra = {}) => ({
      host: 'codex',
      payload: {
        session_id: session,
        cwd,
        tool_name: 'read_file',
        tool_input: { file_path: filePath },
        ...extra,
      },
    });
    const lines = [
      '',
      '   ',
      '{"host":"codex","payload":{"secret":"RAW_INPUT_SENTINEL"',
      'null',
      '[]',
      '"text"',
      JSON.stringify({ host: 7, payload: {} }),
      JSON.stringify({ host: 'unknown', payload: { secret: 'UNKNOWN_SENTINEL' } }),
      JSON.stringify({ host: 'codex', payload: null }),
      JSON.stringify({ host: 'codex', payload: {} }),
      JSON.stringify(read('  ', dir, livePath)),
      JSON.stringify({
        host: 'codex',
        payload: { session_id: 's-empty', cwd: dir, tool_name: 'read_file', tool_input: {} },
      }),
      JSON.stringify(read('s-failed', dir, livePath, { is_error: true, secret: 'FAILED_SENTINEL' })),
      JSON.stringify({
        host: 'codex',
        payload: { session_id: 's-shell', cwd: dir, tool_name: 'Bash', tool_input: { command: 'cat x' } },
      }),
      read('s-outside-abs', dir, outsidePath),
      read('s-traversal', dir, '../outside/src/live.js'),
      read('s-outside-cwd', outside, livePath),
      read('s-reserved', dir, path.join(dir, '.lavatory', 'HANDOFF.md')),
      read('s-inside', dir, livePath),
    ];

    const { result, out } = compare(dir, lines);
    assert.equal(result.status, 0);
    assertReportShape(out);
    assert.equal(out.events, 5);
    assert.equal(out.skipped, 12);
    assert.equal(out.candidateEvents, 1);
    assert.equal(out.differences, 0);
    assert.equal(out.baseline.hits, 1);
    assert.deepEqual(out.baseline.reasons, {
      selected: 1,
      empty: 4,
      duplicate: 0,
      budget: 0,
      fallback: 0,
    });
    for (const value of [
      'RAW_INPUT_SENTINEL',
      'UNKNOWN_SENTINEL',
      'FAILED_SENTINEL',
      outsidePath,
      outside,
      dir,
      '.lavatory',
    ]) {
      assert.equal(result.stdout.includes(value), false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('matches legacy replay baseline and reports exact reasons/differences on a fixed track', () => {
  const dir = makeProject();
  try {
    saveOk(dir, { key: 'broad', title: 'Broad', summary: 'Broad', waypoints: ['src/app'] });
    saveOk(dir, {
      key: 'narrow',
      title: 'Narrow',
      summary: 'Narrow',
      waypoints: ['src/app/feature.js'],
    });
    saveOk(dir, { key: 'other', title: 'Other', summary: 'Other', waypoints: ['src/other.js'] });
    const abs = (name) => path.join(dir, name);
    const event = (file) => ({
      host: 'codex',
      payload: {
        session_id: 's1',
        cwd: dir,
        tool_name: 'read_file',
        tool_input: { file_path: abs(file) },
      },
    });
    const lines = [
      event('src/app/feature.js'),
      event('src/app/feature.js'),
      event('src/app/other.js'),
      event('src/other.js'),
      event('src/app/feature.js'),
      event('src/none.js'),
      '{"host":"codex","payload":{"secret":"LEGACY_BAD_SENTINEL"',
    ];
    const input = toInput(lines);

    const replayResult = run(REPLAY_PATH, ['--workspace', dir], input);
    assert.equal(replayResult.status, 0);
    assert.equal(replayResult.stderr, '');
    const replay = parseSingleJson(replayResult.stdout);
    assert.equal(replay.ok, true);

    const { result, out } = compare(dir, lines);
    assert.equal(result.status, 0);
    assertReportShape(out);
    assert.equal(out.events, replay.events);
    assert.equal(out.skipped, replay.skipped);
    assert.equal(out.events, 6);
    assert.equal(out.skipped, 1);
    assert.equal(out.baseline.hits, replay.hits.length);
    assert.equal(out.baseline.hits, 2);
    assert.equal(out.strict.hits, 2);
    assert.deepEqual(out.baseline.reasons, {
      selected: 2,
      empty: 1,
      duplicate: 2,
      budget: 1,
      fallback: 0,
    });
    assert.deepEqual(out.strict.reasons, {
      selected: 2,
      empty: 1,
      duplicate: 1,
      budget: 1,
      fallback: 1,
    });
    assert.equal(out.candidateEvents, 5);
    assert.equal(out.differences, 2);
    assert.equal(out.direct, 1);
    assert.equal(out.downstream, 1);
    assert.equal(out.rate, 2 / 6);
    assert.equal(out.candidateRate, 2 / 5);
    assert.deepEqual(out.examples, [
      {
        seq: 2,
        baseline: { key: 'broad', version: 1 },
        strict: null,
        baselineReason: 'selected',
        strictReason: 'fallback',
        classification: 'direct',
      },
      {
        seq: 3,
        baseline: null,
        strict: { key: 'broad', version: 1 },
        baselineReason: 'duplicate',
        strictReason: 'selected',
        classification: 'downstream',
      },
    ]);
    assert.equal(result.stdout.includes('LEGACY_BAD_SENTINEL'), false);
    assert.equal(result.stdout.includes(dir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
