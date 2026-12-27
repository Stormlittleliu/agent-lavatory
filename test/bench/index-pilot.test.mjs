import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_ROOT,
  UNKNOWN,
  measureRoot,
  parseDshSession,
} from '../../bench/index-pilot/measure.mjs';
import { decompressMultiFrameZstd } from '../../bench/adapters/dsh.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MEASURE_SCRIPT = path.join(REPO_ROOT, 'bench', 'index-pilot', 'measure.mjs');

function makeTmpDir(prefix = 'lav-index-pilot-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeSessionZstd(filePath, events, frames = 3) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lines = events.map((ev) => JSON.stringify(ev));
  const chunks = [];
  const chunkSize = Math.max(1, Math.ceil(lines.length / frames));
  for (let i = 0; i < lines.length; i += chunkSize) {
    const chunk = `${lines.slice(i, i + chunkSize).join('\n')}\n`;
    chunks.push(zlib.zstdCompressSync(Buffer.from(chunk, 'utf8')));
  }
  fs.writeFileSync(filePath, Buffer.concat(chunks));
}

function usage(inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens) {
  return { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens };
}

function assistant(step, usageObj, text) {
  const data = { step, message: { role: 'assistant', content: text ? [{ type: 'text', text }] : [] } };
  if (usageObj) data.usage = usageObj;
  return { type: 'assistant/message', time: 1000 * step, data };
}

function toolCall(step, callId, name, args) {
  return {
    type: 'tool/call',
    time: 1000 * step + 1,
    data: { step, callId, name, arguments: JSON.stringify(args) },
  };
}

function toolResult(step, callId, text, extra = {}) {
  return {
    type: 'tool/result',
    time: 1000 * step + 2,
    data: {
      callId,
      ...extra,
      message: { toolCallId: callId, content: [{ type: 'text', text }] },
    },
  };
}

function parseEvents(events, targets = ['src/t.js']) {
  const raw = events.map((ev) => JSON.stringify(ev)).join('\n');
  return parseDshSession(raw, {
    task: { id: 't1', targets, meta: { exitCode: 0 } },
  });
}

function cleanFixtureEvents() {
  return [
    { type: 'session', version: 4, id: 'sess-alpha-1', cwd: '/repo' },
    { type: 'system/message', time: 900, data: { message: { content: 'system prompt' } } },
    assistant(1, usage(1000, 2000, 300, 100), 'locate target'),
    toolCall(1, 'c1', 'grep', { pattern: 'needle', path: 'src/target.ts' }),
    toolResult(1, 'c1', 'src/target.ts:1: needle'),
    assistant(2, usage(500, 3000, 0, 50), 'read unrelated'),
    toolCall(2, 'c2', 'read', { file_path: 'src/other.ts' }),
    toolResult(2, 'c2', 'export const other = 1;'),
    assistant(3, usage(200, 3500, 0, 40), 'read target batch'),
    toolCall(3, 'c3', 'read', { file_path: 'src/target.ts' }),
    toolCall(3, 'c4', 'read', { file_path: 'src/second.ts' }),
    toolCall(3, 'c5', 'read', { file_path: 'src/other.ts' }),
    toolCall(3, 'c6', 'grep', { pattern: 'needle', path: 'src/second.ts' }),
    toolResult(3, 'c3', 'export const answer = 42;'),
    toolResult(3, 'c4', 'export const second = true;'),
    toolResult(3, 'c5', 'export const other = 1;'),
    toolResult(3, 'c6', 'src/second.ts:3: needle'),
    assistant(4, usage(100, 3600, 0, 30), 'FINAL_ALPHA_1'),
  ];
}

function setupFixture(root) {
  fs.mkdirSync(path.join(root, 'runs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'freeze.json'), JSON.stringify({
    index: 'synthetic-index-v1',
    tasks: [
      { id: 'task-alpha', targets: ['src/target.ts', 'src/second.ts'], prompt: 'Find the target behavior.' },
      { id: 'task-beta', targets: ['lib/x.js'], prompt: 'Explain lib/x.js.' },
    ],
  }, null, 2));

  const addRun = ({ task, rep, arm, exitCode = 0, events, sessionId = null, meta = {} }) => {
    const runName = `${task}-${rep}-${arm}`;
    const runDir = path.join(root, 'runs', runName);
    const sessionsRoot = path.join(runDir, 'dsh-home', 'sessions');
    const sessionIdActual = sessionId || `sess-${runName}`;
    const sessionPath = path.join(sessionsRoot, '--isolated--', sessionIdActual, 'session.v4.jsonl.zstd');
    writeSessionZstd(sessionPath, events);
    fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify({
      dshSessionsRoot: sessionsRoot,
      exitCode,
      sessionId: sessionIdActual,
      ...meta,
    }, null, 2));
  };

  addRun({
    task: 'task-alpha',
    rep: 1,
    arm: 'index',
    events: cleanFixtureEvents(),
    sessionId: 'sess-alpha-1',
  });

  // Negative control: grep only lists the target and a failed read returns an error.
  addRun({
    task: 'task-alpha',
    rep: 2,
    arm: 'bare',
    events: [
      { type: 'session', version: 4, id: 'sess-alpha-2', cwd: '/repo' },
      assistant(1, usage(400, 1000, 0, 20), 'search'),
      toolCall(1, 'g1', 'grep', { pattern: 'answer', path: 'src/target.ts' }),
      toolResult(1, 'g1', 'src/target.ts:1: export const answer'),
      assistant(2, usage(100, 1400, 0, 10), 'try read'),
      toolCall(2, 'r1', 'read', { file_path: 'src/target.ts' }),
      toolResult(2, 'r1', 'Error: ENOENT no such file', { isError: true }),
      assistant(3, usage(50, 1500, 0, 10), 'FINAL_ALPHA_2'),
    ],
    sessionId: 'sess-alpha-2',
  });

  // Negative control: one assistant step is missing usage, MCP tool used, nonzero exit.
  addRun({
    task: 'task-beta',
    rep: 1,
    arm: 'index',
    exitCode: 7,
    events: [
      { type: 'session', version: 4, id: 'sess-beta-1', cwd: '/repo' },
      assistant(1, null, 'use mcp'),
      toolCall(1, 'm1', 'mcp__filesystem__read_file', { path: 'lib/x.js' }),
      toolResult(1, 'm1', 'module.exports = 1;'),
      assistant(2, usage(100, 500, 0, 25), 'FINAL_BETA_MCP'),
    ],
    sessionId: 'sess-beta-1',
  });
}

test('index-pilot: DEFAULT_ROOT matches the fixed experiment root formula', () => {
  assert.equal(DEFAULT_ROOT, path.join(os.tmpdir(), 'lav-index-1226-v1'));
});

test('index-pilot: measures real tokens, target first read, next-round cumulative input, batches, and contamination', () => {
  const root = makeTmpDir();
  try {
    setupFixture(root);
    const result = measureRoot(root);

    const metrics = JSON.parse(fs.readFileSync(path.join(root, 'metrics.json'), 'utf8'));
    const blind = JSON.parse(fs.readFileSync(path.join(root, 'blind.json'), 'utf8'));
    assert.equal(result.metrics.schema, 'lav-index-pilot/metrics/v1');
    assert.equal(metrics.cases.length, 3);

    const clean = metrics.cases.find((c) => c.taskId === 'task-alpha' && c.rep === 1);
    assert.ok(clean);
    assert.equal(clean.arm, 'index');
    // Step 1: 1000+2000+300=3300 input, 100 output.
    // Step 2: 500+3000=3500 input, 50 output.
    // Step 3: 200+3500=3700 input, 40 output.
    // Step 4: 100+3600=3700 input, 30 output.
    assert.equal(clean.totalInputTokens, 14200);
    assert.equal(clean.totalOutputTokens, 220);
    assert.equal(clean.totalTokens, 14420);
    assert.equal(clean.totalUncachedInputTokens, 1800);
    assert.equal(clean.totalCacheReadTokens, 12100);
    assert.equal(clean.totalCacheWriteTokens, 300);
    assert.equal(clean.firstRoundInputTokens, 3300);
    assert.equal(clean.rounds, 4);
    assert.equal(clean.firstTargetReadStep, 3);
    assert.equal(clean.cumulativeInputThroughReadStep, 3300 + 3500 + 3700);
    assert.equal(clean.cumulativeInputIncludingNextRound, 3300 + 3500 + 3700 + 3700);
    assert.equal(clean.nextRoundStep, 4);
    // Batch at step 3: c3/c4/c5 are successful content reads, c6 grep is not a read.
    assert.equal(clean.toolBatchToolCallCount, 4);
    assert.equal(clean.toolBatchReadCount, 3);
    assert.equal(clean.toolBatchReadCallCount, 3);
    assert.equal(clean.toolBatchTargetReadCount, 2);
    assert.equal(clean.mcp, false);
    assert.equal(clean.exception, false);
    assert.equal(clean.missingUsage, false);
    assert.equal(clean.contamination.corruptLines, 0);
    assert.deepEqual(clean.unknownMetrics, []);

    const grepAndError = metrics.cases.find((c) => c.taskId === 'task-alpha' && c.rep === 2);
    assert.ok(grepAndError);
    // grep only listed the filename and the read failed: no actual target content read.
    assert.equal(grepAndError.firstTargetReadStep, UNKNOWN);
    assert.equal(grepAndError.cumulativeInputThroughReadStep, UNKNOWN);
    assert.equal(grepAndError.cumulativeInputIncludingNextRound, UNKNOWN);
    assert.equal(grepAndError.toolBatchReadCount, UNKNOWN);
    assert.equal(grepAndError.toolBatchToolCallCount, UNKNOWN);
    assert.equal(grepAndError.totalInputTokens, 1400 + 1500 + 1550);
    assert.equal(grepAndError.exception, true);
    assert.ok(grepAndError.contamination.toolErrorCount >= 1);
    assert.ok(grepAndError.unknownMetrics.includes('firstTargetReadStep'));

    const missingUsage = metrics.cases.find((c) => c.taskId === 'task-beta');
    assert.ok(missingUsage);
    assert.equal(missingUsage.missingUsage, true);
    assert.equal(missingUsage.totalInputTokens, UNKNOWN);
    assert.equal(missingUsage.totalOutputTokens, UNKNOWN);
    assert.equal(missingUsage.firstRoundInputTokens, UNKNOWN);
    assert.equal(missingUsage.rounds, 2);
    assert.equal(missingUsage.mcp, true);
    assert.equal(missingUsage.exception, true);
    assert.equal(missingUsage.contamination.exitCodeNonZero, true);
    assert.equal(missingUsage.contamination.mcpToolCalls, 1);
    // Read call occurs at step 1 even though its usage is missing; cumulative input is unknown.
    assert.equal(missingUsage.firstTargetReadStep, 1);
    assert.equal(missingUsage.cumulativeInputThroughReadStep, UNKNOWN);
    assert.equal(missingUsage.cumulativeInputIncludingNextRound, UNKNOWN);
    assert.equal(missingUsage.toolBatchReadCount, 1);
    assert.ok(missingUsage.unknownMetrics.includes('totalInputTokens'));

    // Blind file contains only blind id, task id, and final answer, shuffled and opaque.
    assert.equal(Array.isArray(blind), true);
    assert.equal(blind.length, 3);
    for (const entry of blind) {
      assert.deepEqual(Object.keys(entry).sort(), ['blindId', 'finalAnswer', 'taskId']);
      assert.match(entry.blindId, /^blind-[0-9a-f]{16}$/);
    }
    assert.equal(new Set(blind.map((e) => e.blindId)).size, 3);
    assert.deepEqual(new Set(blind.map((e) => e.taskId)), new Set(['task-alpha', 'task-beta']));
    assert.deepEqual(
      new Set(blind.map((e) => e.finalAnswer)),
      new Set(['FINAL_ALPHA_1', 'FINAL_ALPHA_2', 'FINAL_BETA_MCP']),
    );
    assert.ok(!JSON.stringify(blind).includes('"arm"'));
    assert.ok(!JSON.stringify(blind).includes('index'));
    assert.ok(!JSON.stringify(blind).includes('bare'));
    assert.notDeepEqual(
      blind.map((e) => e.blindId),
      metrics.cases.map((c) => c.blindId),
      'blind entries must be shuffled relative to case order',
    );

    // metrics.json carries the blind-id mapping with the real group labels.
    assert.equal(Object.keys(metrics.blindMap).length, 3);
    for (const entry of blind) {
      const mapped = metrics.blindMap[entry.blindId];
      assert.ok(mapped);
      assert.equal(mapped.taskId, entry.taskId);
      const caseRow = metrics.cases.find((c) => c.blindId === entry.blindId);
      assert.ok(caseRow);
      assert.equal(caseRow.taskId, mapped.taskId);
      assert.equal(caseRow.rep, mapped.rep);
      assert.equal(caseRow.arm, mapped.arm);
      assert.equal(caseRow.runId, mapped.runId);
    }

    // Stable blind ids and order across re-measurement.
    const second = measureRoot(root);
    assert.equal(JSON.stringify(second.blind), JSON.stringify(blind));
    assert.deepEqual(second.metrics.blindMap, metrics.blindMap);

    // Parsing the same raw session directly stays consistent.
    const rawSession = decompressMultiFrameZstd(
      fs.readFileSync(
        path.join(root, 'runs', 'task-alpha-1-index', 'dsh-home', 'sessions', '--isolated--', 'sess-alpha-1', 'session.v4.jsonl.zstd'),
      ),
    );
    const parsed = parseDshSession(rawSession, {
      task: { id: 'task-alpha', targets: ['src/target.ts', 'src/second.ts'] },
    });
    assert.equal(parsed.finalAnswer, 'FINAL_ALPHA_1');
    assert.equal(parsed.metrics.firstTargetReadStep, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('index-pilot: CLI no-arg run uses the fixed os.tmpdir()/lav-index-1226-v1 root', () => {
  const tempParent = makeTmpDir('lav-index-cli-root-');
  try {
    const root = path.join(tempParent, 'lav-index-1226-v1');
    setupFixture(root);
    const env = { ...process.env, TEMP: tempParent, TMP: tempParent, TMPDIR: tempParent };
    const res = spawnSync(process.execPath, [MEASURE_SCRIPT], {
      cwd: REPO_ROOT,
      env,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    const summary = JSON.parse(res.stdout.trim());
    assert.equal(summary.ok, true);
    assert.equal(summary.cases, 3);
    assert.equal(path.resolve(summary.metricsPath), path.join(root, 'metrics.json'));
    assert.equal(path.resolve(summary.blindPath), path.join(root, 'blind.json'));
    assert.ok(fs.existsSync(path.join(root, 'metrics.json')));
    assert.ok(fs.existsSync(path.join(root, 'blind.json')));
  } finally {
    fs.rmSync(tempParent, { recursive: true, force: true });
  }
});

test('index-pilot: no data / malformed inputs fail strictly without fabricating outputs', () => {
  const root = makeTmpDir();
  try {
    // Missing freeze.json
    assert.throws(() => measureRoot(root), /freeze\.json|Experiment root/);
    assert.equal(fs.existsSync(path.join(root, 'metrics.json')), false);

    // Valid freeze but missing runs directory
    fs.writeFileSync(path.join(root, 'freeze.json'), JSON.stringify({
      index: 'idx',
      tasks: [{ id: 't1', targets: ['src/a.ts'], prompt: 'do it' }],
    }));
    assert.throws(() => measureRoot(root), /runs directory/);
    assert.equal(fs.existsSync(path.join(root, 'metrics.json')), false);

    // Empty runs directory
    fs.mkdirSync(path.join(root, 'runs'));
    assert.throws(() => measureRoot(root), /No run data/);
    assert.equal(fs.existsSync(path.join(root, 'blind.json')), false);

    // Run directory with missing meta.json
    fs.mkdirSync(path.join(root, 'runs', 't1-1-index'));
    assert.throws(() => measureRoot(root), /meta\.json/);

    // Meta with relative dshSessionsRoot
    fs.writeFileSync(path.join(root, 'runs', 't1-1-index', 'meta.json'), JSON.stringify({
      dshSessionsRoot: 'relative/sessions',
      exitCode: 0,
    }));
    assert.throws(() => measureRoot(root), /absolute dshSessionsRoot/);

    // Absolute sessions root but no official zstd session
    const sessionsRoot = path.join(root, 'sessions-empty');
    fs.mkdirSync(sessionsRoot, { recursive: true });
    fs.writeFileSync(path.join(root, 'runs', 't1-1-index', 'meta.json'), JSON.stringify({
      dshSessionsRoot: sessionsRoot,
      exitCode: 0,
    }));
    assert.throws(() => measureRoot(root), /No official DSH session/);

    // Multiple sessions with no sessionId must error rather than read an arbitrary session.
    const multiRoot = path.join(root, 'sessions-multi');
    writeSessionZstd(path.join(multiRoot, 'a', 'session.v4.jsonl.zstd'), [
      { type: 'session', version: 4, id: 'a', cwd: '/repo' },
      assistant(1, usage(1, 0, 0, 1), 'a'),
    ]);
    writeSessionZstd(path.join(multiRoot, 'b', 'session.v4.jsonl.zstd'), [
      { type: 'session', version: 4, id: 'b', cwd: '/repo' },
      assistant(1, usage(1, 0, 0, 1), 'b'),
    ]);
    fs.writeFileSync(path.join(root, 'runs', 't1-1-index', 'meta.json'), JSON.stringify({
      dshSessionsRoot: multiRoot,
      exitCode: 0,
    }));
    assert.throws(() => measureRoot(root), /Multiple DSH session files/);
    assert.equal(fs.existsSync(path.join(root, 'metrics.json')), false);

    // CLI propagates strict failure with a nonzero exit code.
    const res = spawnSync(process.execPath, [MEASURE_SCRIPT, '--root', root], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /index-pilot measurement failed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('index-pilot: freeze targets must be safe relative paths', () => {
  const root = makeTmpDir();
  try {
    fs.mkdirSync(path.join(root, 'runs'));
    fs.writeFileSync(path.join(root, 'freeze.json'), JSON.stringify({
      index: 'idx',
      tasks: [{ id: 't1', targets: ['../outside.ts'], prompt: 'x' }],
    }));
    assert.throws(() => measureRoot(root), /invalid relative target/);

    fs.writeFileSync(path.join(root, 'freeze.json'), JSON.stringify({
      index: 'idx',
      tasks: [{ id: 't1', targets: ['C:\\abs\\file.ts'], prompt: 'x' }],
    }));
    assert.throws(() => measureRoot(root), /invalid relative target/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('index-pilot negative: exact canonical path matching rejects src/t.js.bak for target src/t.js', () => {
  const directEvents = [
    { type: 'session', version: 4, id: 's-path-direct', cwd: '/repo' },
    assistant(1, usage(100, 20, 0, 10), 'read backup'),
    toolCall(1, 'c1', 'read', { file_path: 'src/t.js.bak' }),
    toolResult(1, 'c1', 'export const backup = true;'),
    assistant(2, usage(10, 120, 0, 5), 'done'),
  ];
  const direct = parseEvents(directEvents, ['src/t.js']);
  assert.equal(direct.metrics.firstTargetReadStep, UNKNOWN);
  assert.equal(direct.metrics.successfulTargetReadCount, 0);
  assert.equal(direct.metrics.readCallCount, 1);

  const shellEvents = [
    { type: 'session', version: 4, id: 's-path-shell', cwd: '/repo' },
    assistant(1, usage(100, 20, 0, 10), 'read backup via shell'),
    toolCall(1, 'c1', 'pwsh', { command: 'Get-Content ./src/t.js.bak' }),
    toolResult(1, 'c1', 'export const backup = true;'),
    assistant(2, usage(10, 120, 0, 5), 'done'),
  ];
  const shell = parseEvents(shellEvents, ['src/t.js']);
  assert.equal(shell.metrics.firstTargetReadStep, UNKNOWN);
  assert.equal(shell.metrics.successfulTargetReadCount, 0);

  const exactEvents = [
    { type: 'session', version: 4, id: 's-path-exact', cwd: '/repo' },
    assistant(1, usage(100, 20, 0, 10), 'read exact'),
    toolCall(1, 'c1', 'read', { file_path: './src/t.js' }),
    toolResult(1, 'c1', 'export const exact = true;'),
    assistant(2, usage(10, 120, 0, 5), 'done'),
  ];
  const exact = parseEvents(exactEvents, ['src/t.js']);
  assert.equal(exact.metrics.firstTargetReadStep, 1);
  assert.equal(exact.metrics.successfulTargetReadCount, 1);
});

test('index-pilot negative: source containing ENOENT with isError:false is not an error and is counted', () => {
  const events = [
    { type: 'session', version: 4, id: 's-enoent-src', cwd: '/repo' },
    assistant(1, usage(100, 20, 0, 10), 'read source'),
    toolCall(1, 'c1', 'read', { file_path: 'src/t.js' }),
    toolResult(1, 'c1', "export const message = 'ENOENT'; // normal source text"),
    assistant(2, usage(10, 120, 0, 5), 'done'),
  ];
  const parsed = parseEvents(events, ['src/t.js']);
  assert.equal(parsed.metrics.firstTargetReadStep, 1);
  assert.equal(parsed.metrics.successfulTargetReadCount, 1);
  assert.equal(parsed.metrics.readCallCount, 1);
  assert.equal(parsed.contamination.toolErrorCount, 0);
  assert.equal(parsed.contamination.exception, false);
});

test('index-pilot negative: usage with only outputTokens leaves input metrics unknown and flags missingUsage', () => {
  const events = [
    { type: 'session', version: 4, id: 's-usage-partial', cwd: '/repo' },
    assistant(1, { outputTokens: 20 }, 'read source'),
    toolCall(1, 'c1', 'read', { file_path: 'src/t.js' }),
    toolResult(1, 'c1', 'export const value = 1;'),
    assistant(2, usage(100, 0, 0, 5), 'done'),
  ];
  const parsed = parseEvents(events, ['src/t.js']);
  assert.equal(parsed.metrics.totalInputTokens, UNKNOWN);
  assert.equal(parsed.metrics.totalUncachedInputTokens, UNKNOWN);
  assert.equal(parsed.metrics.totalCacheReadTokens, UNKNOWN);
  assert.equal(parsed.metrics.totalCacheWriteTokens, UNKNOWN);
  assert.equal(parsed.metrics.totalOutputTokens, 25);
  assert.equal(parsed.metrics.totalTokens, UNKNOWN);
  assert.equal(parsed.metrics.firstRoundInputTokens, UNKNOWN);
  assert.equal(parsed.metrics.cumulativeInputThroughReadStep, UNKNOWN);
  assert.equal(parsed.metrics.cumulativeInputIncludingNextRound, UNKNOWN);
  assert.equal(parsed.contamination.missingUsage, true);
  assert.ok(parsed.unknownMetrics.includes('totalInputTokens'));
  assert.ok(parsed.unknownMetrics.includes('firstRoundInputTokens'));
});

test('index-pilot negative: target read on the final round has unknown next-round cumulative input', () => {
  const events = [
    { type: 'session', version: 4, id: 's-no-next', cwd: '/repo' },
    assistant(1, usage(100, 200, 0, 10), 'read then stop'),
    toolCall(1, 'c1', 'read', { file_path: 'src/t.js' }),
    toolResult(1, 'c1', 'export const value = 1;'),
  ];
  const parsed = parseEvents(events, ['src/t.js']);
  assert.equal(parsed.metrics.firstTargetReadStep, 1);
  assert.equal(parsed.metrics.cumulativeInputThroughReadStep, 300);
  assert.equal(parsed.metrics.cumulativeInputIncludingNextRound, UNKNOWN);
  assert.equal(parsed.metrics.nextRoundStep, UNKNOWN);
  assert.equal(parsed.contamination.missingUsage, false);
  assert.ok(parsed.unknownMetrics.includes('cumulativeInputIncludingNextRound'));
  assert.ok(parsed.unknownMetrics.includes('nextRoundStep'));
});
