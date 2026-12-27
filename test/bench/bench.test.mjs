import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

import { classifyToolCall, normalizeRelPath } from '../../bench/lib/ir.mjs';
import { parseDshTrace } from '../../bench/adapters/dsh.mjs';
import { parseClaudeTrace } from '../../bench/adapters/claude.mjs';
import { parseCodexTrace } from '../../bench/adapters/codex.mjs';
import { analyzeTrace, compareRuns, formatMarkdownReport } from '../../bench/analyze.mjs';
import { renderComparisonHtml } from '../../bench/render-html.mjs';
import { computeDirSnapshotHash, freezeSnapshot, materializeSnapshot } from '../../bench/matrix/builders.mjs';
import { aggregateMatrix, formatMatrixMarkdown } from '../../bench/matrix/aggregate.mjs';
import { renderMatrixHtml } from '../../bench/render-matrix-html.mjs';
import { buildScrubbedEnv, normalizePathValue, parseDumpedConfigPlugins } from '../../bench/env/dsh-env.mjs';
import {
  buildPythonChildEnv,
  ensurePytestShim,
  isPythonTask,
  normalizePythonCommand,
  resolveShell,
  runShellCommand,
} from '../../bench/env/python-env.mjs';
import {
  classifyTestExecution,
  computePreflightFingerprint,
  extractHiddenTestPatch,
  isVerificationInvalid,
  parsePytestSummary,
  PREFLIGHT_FINGERPRINT_VERSION,
  preflightTask,
  verifyWorkspacePatch,
} from '../../bench/matrix/verifier.mjs';
import {
  computeExecutionFingerprint,
  hashDirectoryContents,
  isResumableRun,
  localPluginContentFingerprint,
  materializeZeroHistoryWorkspace,
  validateResumeManifest,
} from '../../bench/run-matrix.mjs';
import { applyConsumer } from '../../bench/matrix/consumers.mjs';
import { initWorkspace, saveCard, renderHandoff } from '../../src/core/lav-engine.mjs';

function makeTmpDir(prefix = 'lav-bench-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('ir: normalizeRelPath handles Windows and POSIX paths safely', () => {
  assert.equal(normalizeRelPath('C:\\repo\\src\\parse\\parser.ts', 'C:\\repo'), 'src/parse/parser.ts');
  assert.equal(normalizeRelPath('/repo/src/index.ts', '/repo'), 'src/index.ts');
  assert.equal(normalizeRelPath('./src/a.ts', '/repo'), 'src/a.ts');
  assert.equal(normalizeRelPath('../outside.ts', '/repo'), null);
  assert.equal(normalizeRelPath('https://example.com/a.ts', '/repo'), null);
});

test('ir: classifyToolCall maps primitives and behavioral tags', () => {
  const handoff = classifyToolCall('read', { file_path: '.lavatory/HANDOFF.md' }, 'C:\\repo');
  assert.equal(handoff.primitive, 'READ');
  assert.ok(handoff.tags.includes('lavatory-handoff'));

  const internal = classifyToolCall('read', { file_path: '.lavatory/.internal/state.sqlite' }, 'C:\\repo');
  assert.ok(internal.tags.includes('lavatory-internal'));

  const strayMd = classifyToolCall('write_file', { Path: 'NOTES.md', Content: 'hi' }, 'C:\\repo');
  assert.equal(strayMd.primitive, 'MUTATE');
  assert.ok(strayMd.tags.includes('stray-md-write'));

  const formalMd = classifyToolCall('write_file', { Path: 'docs/guide.md', Content: 'hi' }, 'C:\\repo');
  assert.ok(!formalMd.tags.includes('stray-md-write'));

  const web = classifyToolCall('web_fetch', { url: 'https://example.com' }, 'C:\\repo');
  assert.equal(web.primitive, 'WEB');
  assert.ok(web.tags.includes('web-violation'));

  const shellOrient = classifyToolCall('pwsh', { command: 'git status --short' }, 'C:\\repo');
  assert.equal(shellOrient.primitive, 'ORIENT');

  const shellSearch = classifyToolCall('bash', { command: 'rg "foo" src/' }, 'C:\\repo');
  assert.equal(shellSearch.primitive, 'SEARCH');

  const shellVerify = classifyToolCall('pwsh', { command: 'npx vitest run tests/doc/parse.ts' }, 'C:\\repo');
  assert.equal(shellVerify.primitive, 'VERIFY');

  const shellNodeArrow = classifyToolCall('pwsh', { command: 'node --input-type=module -e "import { parse } from \'./src/index.ts\'; [1].map(x => x)"' }, 'C:\\repo');
  assert.equal(shellNodeArrow.primitive, 'VERIFY');

  const patch = classifyToolCall('apply_patch', { patch: '*** Begin Patch\n*** Update File: src/a.ts\n@@\n*** End Patch' }, 'C:\\repo');
  assert.equal(patch.primitive, 'MUTATE');
  assert.deepEqual(patch.targets, ['src/a.ts']);
});

test('dsh adapter: parses multi-frame concatenated zstd with per-step usage', () => {
  const dir = makeTmpDir();
  try {
    const f1 = JSON.stringify({ type: 'session', version: 4, id: 'sess-1', cwd: 'C:\\repo' }) + '\n' +
      JSON.stringify({ type: 'request/context', time: 1000, data: { model: 'deepseek-flash' } }) + '\n' +
      JSON.stringify({ type: 'system/message', time: 1000, data: { message: { content: 'sys prompt text' } } }) + '\n';
    const f2 = JSON.stringify({
      type: 'assistant/message',
      time: 2000,
      data: {
        turn: 1,
        step: 1,
        usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 4000, cacheWriteTokens: 0, totalTokens: 5100 },
        message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
      },
    }) + '\n' +
      JSON.stringify({
        type: 'tool/call',
        time: 2010,
        data: { turn: 1, step: 1, callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: '.lavatory/HANDOFF.md' }) },
      }) + '\n' +
      JSON.stringify({
        type: 'tool/result',
        time: 2020,
        data: { callId: 'c1', message: { toolCallId: 'c1', content: [{ type: 'text', text: 'x'.repeat(400) }] } },
      }) + '\n';

    const multi = Buffer.concat([
      zlib.zstdCompressSync(Buffer.from(f1, 'utf8')),
      zlib.zstdCompressSync(Buffer.from(f2, 'utf8')),
    ]);
    const zstdPath = path.join(dir, 'session.v4.jsonl.zstd');
    fs.writeFileSync(zstdPath, multi);

    const ir = parseDshTrace(zstdPath);
    assert.equal(ir.harness, 'dsh');
    assert.equal(ir.sessionId, 'sess-1');
    assert.equal(ir.model, 'deepseek-flash');
    assert.equal(ir.usageAvailable, true);
    assert.equal(ir.steps.length, 1);
    assert.equal(ir.steps[0].usage.ctxSize, 5000);
    assert.equal(ir.steps[0].usage.uncachedInput, 1000);
    assert.equal(ir.steps[0].usage.cacheRead, 4000);
    assert.equal(ir.steps[0].calls[0].resultBytes, 400);
    assert.ok(ir.steps[0].calls[0].tags.includes('lavatory-handoff'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dsh adapter: falls back cleanly to stdout.jsonl when zstd is missing', () => {
  const dir = makeTmpDir();
  try {
    const stdoutPath = path.join(dir, 'stdout.jsonl');
    const lines = [
      { type: 'session', sessionId: 'missing-sess', cwd: '/repo' },
      { type: 'thinking', text: 'check' },
      { type: 'tool_call', callId: 'c1', tool: 'read', input: { file_path: 'src/a.ts' } },
      { type: 'tool_result', callId: 'c1', status: 'completed', result: 'hello' },
      { type: 'final', text: 'all set' },
    ];
    fs.writeFileSync(stdoutPath, lines.map((l) => JSON.stringify(l)).join('\n'));
    const ir = parseDshTrace(stdoutPath, { dshSessionsRoot: path.join(dir, 'no-sessions') });
    assert.equal(ir.usageAvailable, false);
    assert.equal(ir.steps.length, 1);
    assert.equal(ir.steps[0].calls[0].primitive, 'READ');
    assert.equal(ir.finalText, 'all set');

    // Single-session isolated dshSessionsRoot fallback (even if stdout sessionId differs)
    const isoRoot = path.join(dir, 'iso-sessions');
    const nestedDir = path.join(isoRoot, '--ws--', 'actual-sess');
    fs.mkdirSync(nestedDir, { recursive: true });
    const v4 = JSON.stringify({ type: 'session', version: 4, id: 'actual-sess', cwd: '/repo' }) + '\n' +
      JSON.stringify({ type: 'assistant/message', time: 1000, data: { step: 1, usage: { inputTokens: 120, cacheReadTokens: 300, cacheWriteTokens: 0, outputTokens: 20 }, message: { content: [] } } }) + '\n';
    fs.writeFileSync(path.join(nestedDir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(v4, 'utf8')));
    const irFallback = parseDshTrace(stdoutPath, { dshSessionsRoot: isoRoot });
    assert.equal(irFallback.usageAvailable, true);
    assert.equal(irFallback.sessionId, 'actual-sess');
    assert.equal(irFallback.steps[0].usage.ctxSize, 420);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('claude adapter: deduplicates usage by message.id and keeps Anthropic exclusive cache math', () => {
  const dir = makeTmpDir();
  try {
    const file = path.join(dir, 'claude.jsonl');
    const usage1 = { input_tokens: 500, cache_read_input_tokens: 2000, cache_creation_input_tokens: 100, output_tokens: 40 };
    const lines = [
      { type: 'api-request-shape', sessionId: 'cl-1', shape: { system: [{ type: 'text', text: 'sys' }] } },
      { type: 'assistant', sessionId: 'cl-1', cwd: '/repo', message: { id: 'm1', model: 'claude-x', usage: usage1, content: [{ type: 'thinking', thinking: 'hmm' }] } },
      { type: 'assistant', sessionId: 'cl-1', cwd: '/repo', message: { id: 'm1', model: 'claude-x', usage: usage1, content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'src/a.ts' } }] } },
      { type: 'user', sessionId: 'cl-1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'code-body' }] } },
      { type: 'assistant', sessionId: 'cl-1', cwd: '/repo', message: { id: 'm2', model: 'claude-x', usage: { input_tokens: 300, cache_read_input_tokens: 2600, cache_creation_input_tokens: 0, output_tokens: 20 }, content: [{ type: 'text', text: 'done' }] } },
    ];
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'));
    const ir = parseClaudeTrace(file);
    assert.equal(ir.harness, 'claude');
    assert.equal(ir.steps.length, 2); // m1 merged into 1 step
    assert.equal(ir.steps[0].usage.uncachedInput, 500);
    assert.equal(ir.steps[0].usage.cacheRead, 2000);
    assert.equal(ir.steps[0].usage.cacheWrite, 100);
    assert.equal(ir.steps[0].usage.ctxSize, 2600);
    assert.equal(ir.steps[0].calls.length, 1);
    assert.equal(ir.steps[0].calls[0].resultBytes, Buffer.byteLength('code-body', 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('codex adapter: deduplicates response_id and applies OpenAI inclusive cache subtraction', () => {
  const dir = makeTmpDir();
  try {
    const file = path.join(dir, 'rollout-test.jsonl');
    const lines = [
      { type: 'session_meta', timestamp: '2026-12-25T10:00:00Z', payload: { session_id: 'cx-1', cwd: '/repo' } },
      { type: 'response_item', timestamp: '2026-12-25T10:00:01Z', payload: { type: 'function_call', call_id: 'fc1', name: 'read_file', arguments: JSON.stringify({ path: 'src/target.ts' }) } },
      { type: 'response_item', timestamp: '2026-12-25T10:00:02Z', payload: { type: 'function_call_output', call_id: 'fc1', output: 'abc123' } },
      { type: 'token_usage_record', timestamp: '2026-12-25T10:00:03Z', payload: { response_id: 'r1', model: 'gpt-x', usage: { input_tokens: 10000, cached_input_tokens: 8500, cache_write_input_tokens: 0, output_tokens: 50 } } },
      { type: 'token_usage_record', timestamp: '2026-12-25T10:00:03Z', payload: { response_id: 'r1', model: 'gpt-x', usage: { input_tokens: 10000, cached_input_tokens: 8500, cache_write_input_tokens: 0, output_tokens: 50 } } },
    ];
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'));
    const ir = parseCodexTrace(file);
    assert.equal(ir.harness, 'codex');
    assert.equal(ir.steps.length, 1);
    assert.equal(ir.steps[0].usage.uncachedInput, 1500);
    assert.equal(ir.steps[0].usage.cacheRead, 8500);
    assert.equal(ir.steps[0].usage.ctxSize, 10000);
    assert.equal(ir.steps[0].calls[0].resultBytes, 6);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('analyzeTrace & renderComparisonHtml: phases, backtracks, AUC, precision, constraints, valid inline JS', () => {
  const ir = {
    irVersion: '1.0',
    harness: 'dsh',
    sessionId: 's-lav',
    model: 'deepseek-flash',
    cwd: '/repo',
    usageAvailable: true,
    bootBytes: 1200,
    wallSeconds: 12,
    finalText: 'Need to update src/options.ts and src/stringify/stringify.ts',
    steps: [
      {
        step: 1,
        usage: { uncachedInput: 500, cacheRead: 2000, cacheWrite: 0, output: 50, ctxSize: 2500 },
        calls: [
          { callId: 'c1', rawTool: 'read', primitive: 'READ', targets: ['.lavatory/HANDOFF.md'], tags: ['lavatory-handoff'], inputBytes: 40, resultBytes: 800, isError: false },
          { callId: 'c2', rawTool: 'lav_map', primitive: 'READ', targets: [], tags: ['lavatory-cli'], inputBytes: 10, resultBytes: 200, isError: false },
        ],
      },
      {
        step: 2,
        usage: { uncachedInput: 400, cacheRead: 2500, cacheWrite: 0, output: 60, ctxSize: 2900 },
        calls: [
          { callId: 'c3', rawTool: 'lav_read', primitive: 'READ', targets: [], tags: ['lavatory-cli'], inputBytes: 10, resultBytes: 200, isError: false },
          { callId: 'c4', rawTool: 'read', primitive: 'READ', targets: ['src/options.ts'], tags: [], inputBytes: 20, resultBytes: 400, isError: false },
          { callId: 'c5', rawTool: 'read', primitive: 'READ', targets: ['src/waste.ts'], tags: [], inputBytes: 20, resultBytes: 1200, isError: false },
        ],
      },
      {
        step: 3,
        usage: { uncachedInput: 300, cacheRead: 2900, cacheWrite: 0, output: 80, ctxSize: 3200 },
        calls: [{ callId: 'c6', rawTool: 'edit', primitive: 'MUTATE', targets: ['src/options.ts'], tags: [], inputBytes: 50, resultBytes: 20, isError: false }],
      },
      {
        step: 4,
        usage: { uncachedInput: 200, cacheRead: 3200, cacheWrite: 0, output: 40, ctxSize: 3400 },
        calls: [{ callId: 'c7', rawTool: 'grep', primitive: 'SEARCH', targets: [], tags: [], inputBytes: 20, resultBytes: 100, isError: false }],
      },
      {
        step: 5,
        usage: { uncachedInput: 200, cacheRead: 3400, cacheWrite: 0, output: 50, ctxSize: 3600 },
        calls: [{ callId: 'c8', rawTool: 'edit', primitive: 'MUTATE', targets: ['src/stringify/stringify.ts'], tags: [], inputBytes: 40, resultBytes: 20, isError: false }],
      },
      {
        step: 6,
        usage: { uncachedInput: 100, cacheRead: 3600, cacheWrite: 0, output: 30, ctxSize: 3700 },
        calls: [{ callId: 'c9', rawTool: 'pwsh', primitive: 'VERIFY', targets: [], tags: [], inputBytes: 30, resultBytes: 100, isError: false }],
      },
    ],
  };

  const analyzed = analyzeTrace(ir, {
    id: 'demo-task',
    tier: 'Tier-D',
    arm: 'lavatory',
    goldFiles: ['src/options.ts', 'src/stringify/stringify.ts'],
    requiredConstraints: [
      { id: 'c-opt', label: 'options', patterns: ['options\\.ts'] },
      { id: 'c-miss', label: 'missing', patterns: ['nonexistent_symbol_xyz'] },
    ],
  });

  assert.equal(analyzed.metrics.stepsP1, 2);
  assert.equal(analyzed.metrics.stepsP2, 3);
  assert.equal(analyzed.metrics.stepsP3, 1);
  assert.equal(analyzed.metrics.stepsToFirstTarget, 2);
  assert.equal(analyzed.metrics.stepsToAllTargets, 5);
  assert.equal(analyzed.metrics.midEditBacktracks, 1);
  assert.equal(analyzed.metrics.readPrecisionFiles, 0.5);
  assert.equal(analyzed.metrics.readPrecisionBytes, 0.25);
  assert.equal(analyzed.metrics.prefixReplayAUC, 2500 + 2900 + 3200 + 3400 + 3600 + 3700);
  assert.equal(analyzed.metrics.coupledConstraintRecall, 0.5);
  assert.equal(analyzed.hygiene.readHandoffStep1, true);
  assert.equal(analyzed.hygiene.twoCallSplitCount, 1);
  assert.equal(analyzed.hygiene.webCallsCount, 0);

  // Errored read of missing .lavatory/HANDOFF.md must NOT count as readHandoffStep1
  const missingHandoffIr = {
    ...ir,
    steps: [
      {
        step: 1,
        usage: { uncachedInput: 100, cacheRead: 100, cacheWrite: 0, output: 10, ctxSize: 200 },
        calls: [{ callId: 'e1', rawTool: 'read', primitive: 'READ', targets: ['.lavatory/HANDOFF.md'], tags: ['lavatory-handoff'], inputBytes: 40, resultBytes: 50, isError: true }],
      },
    ],
  };
  assert.equal(analyzeTrace(missingHandoffIr, { id: 'err-handoff', arm: 'lavatory' }).hygiene.readHandoffStep1, false);

  const report = compareRuns([analyzed], { title: 'Test Report' });
  const md = formatMarkdownReport(report);
  assert.ok(md.includes('demo-task'));
  assert.ok(md.includes('Prefix AUC'));

  const html = renderComparisonHtml(report);
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, 'HTML should contain inline script');
  assert.doesNotThrow(() => new Function(match[1]));
});

test('run-dsh.mjs --dry-run creates valid manifest without calling LLM or network', () => {
  const dir = makeTmpDir('lav-bench-dry-');
  try {
    const out = execFileSync(
      process.execPath,
      ['bench/run-dsh.mjs', '--suite', 'bench/suites/yaml-v1.json', '--tasks', 'loc-option-pipeline', '--work-dir', dir, '--dry-run'],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.runCount, 3);
    assert.ok(fs.existsSync(parsed.manifestPath));
    const manifest = JSON.parse(fs.readFileSync(parsed.manifestPath, 'utf8'));
    assert.deepEqual(manifest.arms, ['bare', 'naive-agents', 'lavatory']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mit-slices-v1.json satisfies 9-repo x 7-slice MIT integrity and monotonic complexity', () => {
  const suitePath = path.resolve('bench/suites/mit-slices-v1.json');
  assert.ok(fs.existsSync(suitePath));
  const suite = JSON.parse(fs.readFileSync(suitePath, 'utf8'));

  assert.equal(suite.repos.length, 9);
  const repoTierCounts = { small: 0, medium: 0, large: 0 };
  for (const r of suite.repos) {
    assert.equal(r.license, 'MIT', `Repo ${r.repo} must be MIT`);
    assert.ok(r.sourceFileCount > 0, `Repo ${r.repo} must have source files`);
    repoTierCounts[r.repoTier] += 1;
  }
  assert.deepEqual(repoTierCounts, { small: 4, medium: 3, large: 2 });

  assert.equal(suite.tasks.length, 63);
  const shaRe = /^[0-9a-f]{40}$/;
  const seenIds = new Set();
  const seenRepoIssues = new Set();
  const seenRepoShas = new Set();

  const cmp = (a, b) => {
    if (a.goldFiles.length !== b.goldFiles.length) return a.goldFiles.length - b.goldFiles.length;
    if (a.uniqueSrcDirs !== b.uniqueSrcDirs) return a.uniqueSrcDirs - b.uniqueSrcDirs;
    return a.srcChurn - b.srcChurn;
  };

  for (const r of suite.repos) {
    const repoTasks = suite.tasks.filter((t) => t.repo === r.repo);
    assert.equal(repoTasks.length, 7, `Repo ${r.repo} must have 7 slices`);
    const s = repoTasks.filter((t) => t.fixTier === 'small').sort(cmp);
    const m = repoTasks.filter((t) => t.fixTier === 'medium').sort(cmp);
    const l = repoTasks.filter((t) => t.fixTier === 'large').sort(cmp);
    assert.equal(s.length, 3);
    assert.equal(m.length, 2);
    assert.equal(l.length, 2);
    assert.ok(cmp(s[s.length - 1], m[0]) <= 0, `${r.repo}: small must not exceed medium`);
    assert.ok(cmp(m[m.length - 1], l[0]) <= 0, `${r.repo}: medium must not exceed large`);
  }

  for (const t of suite.tasks) {
    assert.ok(!seenIds.has(t.id), `Duplicate task id ${t.id}`);
    seenIds.add(t.id);
    assert.match(t.mergeCommitSha, shaRe);
    assert.match(t.baseCommitSha, shaRe);
    assert.notEqual(t.mergeCommitSha, t.baseCommitSha);
    assert.ok(Number.isInteger(t.issueNumber) && t.issueNumber > 0);
    assert.ok(Array.isArray(t.goldFiles) && t.goldFiles.length >= 1);
    assert.ok(Array.isArray(t.testFiles) && t.testFiles.length >= 1);
    assert.ok(typeof t.issueTitle === 'string' && t.issueTitle.trim().length > 0);
    assert.ok(typeof t.prompt === 'string' && t.prompt.trim().length > 0);

    const ri = `${t.repo}#${t.issueNumber}`;
    assert.ok(!seenRepoIssues.has(ri), `Duplicate issue ${ri}`);
    seenRepoIssues.add(ri);
    const rs = `${t.repo}@${t.mergeCommitSha}`;
    assert.ok(!seenRepoShas.has(rs), `Duplicate merge sha ${rs}`);
    seenRepoShas.add(rs);
  }

  // Verify multi-repo dry-run preserves task-level baseCommitSha
  const dir = makeTmpDir('lav-bench-mit-dry-');
  try {
    const firstId = suite.tasks[0].id;
    const out = execFileSync(
      process.execPath,
      ['bench/run-dsh.mjs', '--suite', 'bench/suites/mit-slices-v1.json', '--tasks', firstId, '--work-dir', dir, '--dry-run'],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.runCount, 3);
    const manifest = JSON.parse(fs.readFileSync(parsed.manifestPath, 'utf8'));
    assert.equal(manifest.runs[0].baseCommitSha, suite.tasks[0].baseCommitSha);
    assert.equal(manifest.runs[0].repoUrl, suite.tasks[0].repoUrl);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('matrix builders: freezeSnapshot is deterministic and materializeSnapshot detects tampering', () => {
  const dir = makeTmpDir('lav-matrix-snap-');
  try {
    const repoDir = path.join(dir, 'repo');
    const srcSeed = path.join(dir, 'seed');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(srcSeed, { recursive: true });
    fs.writeFileSync(path.join(srcSeed, 'HANDOFF.md'), '# seeded handoff\n', 'utf8');

    const snapA = path.join(dir, 'snap-a');
    const snapB = path.join(dir, 'snap-b');
    const metaA = freezeSnapshot({
      builderSpec: { id: 'lav-test', kind: 'lavatory-seed', seedDir: srcSeed },
      repoDir,
      snapshotDir: snapA,
      repoMeta: { repo: 'demo/repo', baseCommitSha: '0'.repeat(40) },
    });
    const metaB = freezeSnapshot({
      builderSpec: { id: 'lav-test', kind: 'lavatory-seed', seedDir: srcSeed },
      repoDir,
      snapshotDir: snapB,
      repoMeta: { repo: 'demo/repo', baseCommitSha: '0'.repeat(40) },
    });
    assert.equal(metaA.snapshotHash, metaB.snapshotHash);
    assert.equal(metaA.fileCount, 1);

    const wsOk = path.join(dir, 'ws-ok');
    fs.mkdirSync(wsOk, { recursive: true });
    materializeSnapshot(snapA, wsOk);
    assert.ok(fs.existsSync(path.join(wsOk, '.lavatory', 'HANDOFF.md')));

    // Tamper 1 byte inside frozen snapshot and verify materializeSnapshot throws
    fs.writeFileSync(path.join(snapA, 'files', '.lavatory', 'HANDOFF.md'), '# tampered!\n', 'utf8');
    const wsBad = path.join(dir, 'ws-bad');
    fs.mkdirSync(wsBad, { recursive: true });
    assert.throws(() => materializeSnapshot(snapA, wsBad), /SNAPSHOT_HASH_MISMATCH/);

    const digestAfter = computeDirSnapshotHash(path.join(snapA, 'files'));
    assert.notEqual(digestAfter.snapshotHash, metaA.snapshotHash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('matrix aggregate: enforces column snapshotHash invariance, computes 3 delta views, valid HTML JS', () => {
  const mkIr = (ctxBase, stepsCount) => ({
    irVersion: '1.0',
    harness: 'dsh',
    sessionId: `s-${ctxBase}-${stepsCount}`,
    model: 'deepseek-flash',
    cwd: '/repo',
    usageAvailable: true,
    bootBytes: 100,
    wallSeconds: 10,
    finalText: 'ok',
    steps: Array.from({ length: stepsCount }, (_, i) => ({
      step: i + 1,
      usage: { uncachedInput: 100, cacheRead: ctxBase, cacheWrite: 0, output: 10, ctxSize: ctxBase + 100 },
      calls: [
        {
          callId: `c-${i}`,
          rawTool: i === stepsCount - 1 ? 'edit' : 'read',
          primitive: i === stepsCount - 1 ? 'MUTATE' : 'READ',
          targets: ['src/a.ts'],
          tags: [],
          inputBytes: 10,
          resultBytes: 100,
          isError: false,
        },
      ],
    })),
  });

  // 1. Mismatched snapshotHash in same column must throw
  assert.throws(
    () => aggregateMatrix({
      builders: [{ id: 'b1' }],
      consumers: [{ id: 'c1' }, { id: 'c2' }],
      runs: [
        { taskId: 't1', builderId: 'b1', consumerId: 'c1', rep: 1, snapshotHash: 'aaa', ir: mkIr(1000, 2) },
        { taskId: 't1', builderId: 'b1', consumerId: 'c2', rep: 1, snapshotHash: 'bbb', ir: mkIr(1000, 2) },
      ],
    }),
    /COLUMN_SNAPSHOT_MISMATCH/,
  );

  // 2. Valid 2x2x3 matrix
  const runs = [];
  const addCell = (builderId, consumerId, snapshotHash, stepList, ctxBase) => {
    stepList.forEach((steps, idx) => {
      runs.push({
        taskId: 't1',
        tier: 'Slice-S-S',
        builderId,
        consumerId,
        rep: idx + 1,
        snapshotHash,
        goldFiles: ['src/a.ts'],
        ir: mkIr(ctxBase, steps),
      });
    });
  };
  addCell('none', 'bare', 'hash-none', [8, 10, 12], 900); // median steps=10, ctx=1000, AUC=10000
  addCell('none', 'lav-l1', 'hash-none', [10, 10, 10], 900); // median steps=10
  addCell('lav', 'bare', 'hash-lav', [6, 8, 10], 900); // median steps=8 (-20% vs none::bare)
  addCell('lav', 'lav-l1', 'hash-lav', [4, 5, 6], 900); // median steps=5 (-50% vs none::bare, -37.5% vs lav::bare, -50% vs none::lav-l1)

  const report = aggregateMatrix({
    title: 'Unit 2D Matrix',
    builders: [{ id: 'none', label: 'None' }, { id: 'lav', label: 'Lav' }],
    consumers: [{ id: 'bare', label: 'Bare' }, { id: 'lav-l1', label: 'Lav L1' }],
    runs,
  });

  const cell = report.tasks[0].cells['lav::lav-l1'];
  assert.equal(cell.stats.stepsTotal.median, 5);
  assert.equal(cell.stats.stepsTotal.min, 4);
  assert.equal(cell.stats.stepsTotal.max, 6);
  assert.equal(cell.deltas.vsGlobalBaseline.stepsTotal, -50);
  assert.equal(cell.deltas.vsSameColumnBare.stepsTotal, -37.5);
  assert.equal(cell.deltas.vsSameRowNone.stepsTotal, -50);

  const md = formatMatrixMarkdown(report);
  assert.ok(md.includes('Column-Locked: Pure Consumer Effect'));
  assert.ok(md.includes('Row-Locked: Pure Builder Effect'));
  assert.ok(md.includes('#hash-lav'));

  const html = renderMatrixHtml(report);
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, 'Matrix HTML must contain inline script');
  assert.doesNotThrow(() => new Function(match[1]));

  // Failed S=0 API transport outages must be excluded from cell medians and never print -100%
  const outageReport = aggregateMatrix({
    builders: [{ id: 'none' }],
    consumers: [{ id: 'bare' }],
    runs: [
      { taskId: 't-out', builderId: 'none', consumerId: 'bare', rep: 1, snapshotHash: 'h', ok: false, ir: mkIr(0, 0) },
      { taskId: 't-out', builderId: 'none', consumerId: 'bare', rep: 2, snapshotHash: 'h', ok: true, ir: mkIr(900, 6) },
    ],
  });
  assert.equal(outageReport.tasks[0].cells['none::bare'].medians.stepsTotal, 6);
  assert.equal(outageReport.tasks[0].cells['none::bare'].hygiene.completedReps, 1);
  assert.equal(outageReport.tasks[0].cells['none::bare'].hygiene.failedReps, 1);

  // Multi-task overall aggregation & cumulative amortization break-even math
  const multiReport = aggregateMatrix({
    builders: [
      { id: 'none', label: 'None', buildCostUSD: 0 },
      { id: 'lav', label: 'Lav', buildCostUSD: 0 },
    ],
    consumers: [{ id: 'bare', label: 'Bare' }],
    snapshots: {
      'repoA::lav': { builderId: 'lav', snapshotHash: 'h1', buildCostUSD: 0.04 },
      'repoB::lav': { builderId: 'lav', snapshotHash: 'h2', buildCostUSD: 0.06 },
    },
    runs: [
      { taskId: 't1', builderId: 'none', consumerId: 'bare', rep: 1, snapshotHash: 'h0', ok: true, verification: { status: 'failed' }, ir: mkIr(1000, 10) },
      { taskId: 't2', builderId: 'none', consumerId: 'bare', rep: 1, snapshotHash: 'h0', ok: true, verification: { status: 'passed' }, ir: mkIr(1000, 10) },
      { taskId: 't1', builderId: 'lav', consumerId: 'bare', rep: 1, snapshotHash: 'h1', ok: true, verification: { status: 'passed' }, ir: mkIr(1000, 4) },
      { taskId: 't2', builderId: 'lav', consumerId: 'bare', rep: 1, snapshotHash: 'h2', ok: true, verification: { status: 'passed' }, ir: mkIr(1000, 4) },
    ],
  });
  assert.ok(multiReport.overall, 'multi-task report must include overall matrix');
  const ovLav = multiReport.overall.cells['lav::bare'];
  assert.equal(ovLav.hygiene.resolveReps, 2);
  assert.equal(ovLav.hygiene.verifiedReps, 2);
  assert.equal(multiReport.tasks[0].cells['lav::bare'].buildCostUSD, 0.04);
  assert.equal(multiReport.tasks[1].cells['lav::bare'].buildCostUSD, 0.06);
  assert.equal(ovLav.totalBuildCostUSD, 0.1);
  assert.equal(ovLav.avgBuildCostUSD, 0.05);
  assert.ok(ovLav.breakEvenRuns > 0, 'breakEvenRuns must be computed when saving cost');
  const savedPerRun = multiReport.overall.cells['none::bare'].medians.estCostUSD - ovLav.medians.estCostUSD;
  assert.equal(ovLav.breakEvenRuns, Math.ceil(0.05 / savedPerRun));
  const multiMd = formatMatrixMarkdown(multiReport);
  assert.ok(multiMd.includes('Cumulative Cost & Amortization Ledger'));
  assert.ok(multiMd.includes('$0.1000'));
  assert.ok(multiMd.includes('$0.0500'));
  const multiHtml = renderMatrixHtml(multiReport);
  const mScript = multiHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.doesNotThrow(() => new Function(mScript[1]));
});

test('run-matrix.mjs --dry-run isolates 3 parallel reps and locks snapshotHash per column', () => {
  const dir = makeTmpDir('lav-matrix-dry-');
  try {
    const out = execFileSync(
      process.execPath,
      ['bench/run-matrix.mjs', '--config', 'bench/suites/matrix-example.json', '--work-dir', dir, '--dry-run'],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.repsPerCell, 3);
    assert.equal(parsed.cellCount, 9); // 3 builders x 3 consumers
    assert.equal(parsed.runCount, 27); // 9 cells x 3 reps

    const manifest = JSON.parse(fs.readFileSync(parsed.manifestPath, 'utf8'));
    const seenWorkspaces = new Set();
    const seenTmps = new Set();
    const seenArtifacts = new Set();
    const colHashes = new Map();

    for (const r of manifest.runs) {
      assert.ok(!seenWorkspaces.has(r.workspaceDir), 'workspaceDir must be unique per rep');
      assert.ok(!seenTmps.has(r.tmpDir), 'tmpDir must be unique per rep');
      assert.ok(!seenArtifacts.has(r.artifactsDir), 'artifactsDir must be unique per rep');
      seenWorkspaces.add(r.workspaceDir);
      seenTmps.add(r.tmpDir);
      seenArtifacts.add(r.artifactsDir);

      const colKey = `${r.taskId}::${r.builderId}`;
      if (!colHashes.has(colKey)) colHashes.set(colKey, r.snapshotHash);
      else assert.equal(r.snapshotHash, colHashes.get(colKey), `column ${colKey} must share identical snapshotHash`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dsh-env: buildScrubbedEnv strips external agent env vars and keeps only DEEPSEEK_API_KEY', () => {
  const prev = {
    DSH_HOME: process.env.DSH_HOME,
    LAVATORY_MODE: process.env.LAVATORY_MODE,
    CLAUDE_CODE_USE_FOO: process.env.CLAUDE_CODE_USE_FOO,
  };
  process.env.DSH_HOME = '/dirty/dsh';
  process.env.LAVATORY_MODE = 'full';
  process.env.CLAUDE_CODE_USE_FOO = '1';
  try {
    const env = buildScrubbedEnv({ dshHome: '/iso/dsh', tmpDir: '/iso/tmp', apiKey: 'test-key-placeholder' });
    assert.equal(env.DSH_HOME, path.resolve('/iso/dsh'));
    assert.equal(env.TMP, path.resolve('/iso/tmp'));
    assert.equal(env.DEEPSEEK_API_KEY, 'test-key-placeholder');
    assert.equal(env.DSH_TELEMETRY_MODE, 'OFF');
    assert.equal(env.LAVATORY_MODE, undefined);
    assert.equal(env.CLAUDE_CODE_USE_FOO, undefined);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('dsh-env: parseDumpedConfigPlugins parses plugin ids and disabled flags accurately', () => {
  const sample = [
    '- id: web',
    "  name: '@deepseek-ai/dsh-web'",
    '  disabled: true',
    '- id: mcp-agent-lavatory',
    '  name: agent-lavatory/dsh-plugin',
    '  config: {}',
  ].join('\n');
  const map = parseDumpedConfigPlugins(sample);
  assert.equal(map.get('web').disabled, true);
  assert.equal(map.get('mcp-agent-lavatory').disabled, false);
  assert.equal(map.get('mcp-agent-lavatory').name, 'agent-lavatory/dsh-plugin');
});

test('zero-history workspace & hidden test verifier work end-to-end', () => {
  const dir = makeTmpDir('lav-zero-hist-');
  try {
    const srcRepo = path.join(dir, 'src-repo');
    fs.mkdirSync(srcRepo, { recursive: true });
    const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(['init', '-q'], srcRepo);
    git(['config', 'user.name', 't'], srcRepo);
    git(['config', 'user.email', 't@t'], srcRepo);
    fs.writeFileSync(path.join(srcRepo, 'app.js'), 'export const val = 1;\n', 'utf8');
    fs.writeFileSync(path.join(srcRepo, 'test.mjs'), 'import assert from "node:assert/strict"; import { val } from "./app.js"; assert.equal(val, 1);\n', 'utf8');
    git(['add', '-A'], srcRepo);
    git(['commit', '-qm', 'base'], srcRepo);
    const baseSha = git(['rev-parse', 'HEAD'], srcRepo);

    fs.writeFileSync(path.join(srcRepo, 'app.js'), 'export const val = 2;\n', 'utf8');
    fs.writeFileSync(path.join(srcRepo, 'test.mjs'), 'import assert from "node:assert/strict"; import { val } from "./app.js"; assert.equal(val, 2);\n', 'utf8');
    git(['add', '-A'], srcRepo);
    git(['commit', '-qm', 'fix issue'], srcRepo);
    const mergeSha = git(['rev-parse', 'HEAD'], srcRepo);

    const wsDir = path.join(dir, 'ws');
    materializeZeroHistoryWorkspace({ repoDir: srcRepo, commitRef: baseSha, workspaceDir: wsDir });
    const commitCount = Number(git(['rev-list', '--all', '--count'], wsDir));
    assert.equal(commitCount, 1, 'materialized workspace must physically contain only 1 commit');

    const patch = extractHiddenTestPatch({ repoDir: srcRepo, baseCommitSha: baseSha, mergeCommitSha: mergeSha, testFiles: ['test.mjs'] });
    assert.ok(patch.includes('assert.equal(val, 2)'));

    // Before fix -> hidden test should fail
    const failRes = verifyWorkspacePatch({ workspaceDir: wsDir, testPatch: patch, testCommand: 'node test.mjs', testFiles: ['test.mjs'] });
    assert.equal(failRes.status, 'failed');

    // After fix -> hidden test should pass
    fs.writeFileSync(path.join(wsDir, 'app.js'), 'export const val = 2;\n', 'utf8');
    const passRes = verifyWorkspacePatch({ workspaceDir: wsDir, testPatch: patch, testCommand: 'node test.mjs', testFiles: ['test.mjs'] });
    assert.equal(passRes.status, 'passed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('phase 1: renderHandoff includes compact ## Layout in inline mode and consumers avoid polluting foreign AGENTS.md', () => {
  const dir = makeTmpDir('lav-phase1-');
  try {
    fs.mkdirSync(path.join(dir, 'src', 'core'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'core', 'app.ts'), 'export const x = 1;\n', 'utf8');
    initWorkspace({ workspace: dir, projectId: 'demo-layout' });
    const saved = saveCard({
      workspace: dir,
      key: 'arch-overview',
      domain: 'global',
      category: 'concept',
      title: 'Core arch',
      summary: 'Simple library layout.',
      body: 'Main entry lives in src/core/app.ts.',
      recheck: 'Verify src/core/app.ts exists.',
      waypoints: ['src/core/app.ts'],
      confidence: 'verified',
      expectedVersion: 0,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const r = renderHandoff({ workspace: dir });
    assert.equal(r.ok, true);
    assert.equal(r.mode, 'inline');
    const handoff = fs.readFileSync(path.join(dir, '.lavatory', 'HANDOFF.md'), 'utf8');
    assert.ok(handoff.includes('## Layout'), 'inline HANDOFF must include ## Layout when dirs exist');
    assert.ok(handoff.includes('src/'), '## Layout must list src/');

    // Foreign AGENTS.md without .lavatory/ must NOT be appended to
    const foreignDir = makeTmpDir('lav-foreign-');
    try {
      const original = '# Foreign Guide\nDo not overwrite me.\n';
      fs.writeFileSync(path.join(foreignDir, 'AGENTS.md'), original, 'utf8');
      applyConsumer({
        consumerSpec: { id: 'lav-l1', kind: 'lav-l1-static', injectMode: 'agents-md' },
        workspaceDir: foreignDir,
        task: { prompt: 'hello' },
        writeWorkspace: true,
      });
      assert.equal(fs.readFileSync(path.join(foreignDir, 'AGENTS.md'), 'utf8'), original);
    } finally {
      fs.rmSync(foreignDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('core-9-v1.json satisfies Fail-to-Pass verified suite structure', () => {
  const suitePath = path.resolve('bench/suites/core-9-v1.json');
  assert.ok(fs.existsSync(suitePath), 'bench/suites/core-9-v1.json must exist');
  const suiteText = fs.readFileSync(suitePath, 'utf8');
  const suite = JSON.parse(suiteText);
  const shaRe = /^[0-9a-f]{40}$/;

  assert.ok(Array.isArray(suite.tasks) && suite.tasks.length >= 4, 'core-9-v1.json should contain verified slices');
  assert.ok(!/[A-Za-z]:\\Users\\/.test(suiteText), 'suite must not embed user-specific absolute Python paths');
  assert.ok(!suiteText.includes('py-venv\\\\Scripts\\\\python.exe'), 'suite must use portable python command tokens');
  for (const t of suite.tasks) {
    assert.equal(t.verifiedFailToPass, true, `Task ${t.id} must be Fail-to-Pass verified`);
    assert.ok(typeof t.issueBody === 'string' && t.issueBody.length >= 80, `Task ${t.id} issueBody must be >= 80 chars`);
    assert.match(t.baseCommitSha, shaRe, `Task ${t.id} baseCommitSha must be 40-char SHA`);
    assert.match(t.mergeCommitSha, shaRe, `Task ${t.id} mergeCommitSha must be 40-char SHA`);
    assert.notEqual(t.baseCommitSha, t.mergeCommitSha);
    assert.ok(Array.isArray(t.goldFiles) && t.goldFiles.length >= 1, `Task ${t.id} needs goldFiles`);
    assert.ok(Array.isArray(t.testFiles) && t.testFiles.length >= 1, `Task ${t.id} needs testFiles`);
    assert.ok(typeof t.testCommand === 'string' && t.testCommand.trim().length > 0, `Task ${t.id} needs testCommand`);
    assert.ok(!/[A-Za-z]:\\/.test(t.testCommand), `Task ${t.id} testCommand must not hardcode absolute paths`);
    const pyTestFiles = t.testFiles.filter((f) => /\.py$/i.test(f));
    for (const testFile of pyTestFiles) {
      assert.ok(t.testCommand.includes(testFile), `Task ${t.id} testCommand must include official test file ${testFile}`);
    }
  }
});

test('dsh-env: local scrubbed env never inherits API key and normalizes PATH', () => {
  const prevKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'host-secret-should-not-leak';
  try {
    const env = buildScrubbedEnv({
      dshHome: path.join(os.tmpdir(), 'lav-iso-dsh'),
      tmpDir: path.join(os.tmpdir(), 'lav-iso-tmp'),
      pathPrepend: ['/venv/bin'],
    });
    assert.equal(env.DEEPSEEK_API_KEY, undefined, 'local env must not inherit host API key');
    assert.equal(Object.keys(env).filter((k) => k.toLowerCase() === 'path').length, 1);
    assert.ok(env.PATH.startsWith('/venv/bin'), 'pathPrepend must be at PATH head');

    const explicit = buildScrubbedEnv({
      dshHome: path.join(os.tmpdir(), 'lav-iso-dsh'),
      tmpDir: path.join(os.tmpdir(), 'lav-iso-tmp'),
      apiKey: 'test-placeholder',
    });
    assert.equal(explicit.DEEPSEEK_API_KEY, 'test-placeholder');

    const leakedViaExtra = buildScrubbedEnv({
      tmpDir: path.join(os.tmpdir(), 'lav-iso-tmp'),
      extraEnv: { DEEPSEEK_API_KEY: 'extra-secret' },
    });
    assert.equal(leakedViaExtra.DEEPSEEK_API_KEY, undefined);

    assert.equal(normalizePathValue(['a', 'a'], { platform: 'linux', delimiter: ':' }), 'a');
    assert.equal(normalizePathValue('A;x;a', { platform: 'win32', delimiter: ';' }).toLowerCase(), 'a;x');
  } finally {
    if (prevKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prevKey;
  }
});

test('python-env: child env unifies interpreter/PATH/workspace imports/shim and keeps local env keyless', () => {
  const dir = makeTmpDir('lav-pyen-');
  const prevKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'host-secret-should-not-leak';
  try {
    const ws = path.join(dir, 'ws');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    const fakePy = path.join(dir, 'venv', 'Scripts', process.platform === 'win32' ? 'python.exe' : 'python');
    fs.mkdirSync(path.dirname(fakePy), { recursive: true });
    fs.writeFileSync(fakePy, '', 'utf8');
    const shim = ensurePytestShim({ dir: path.join(dir, 'bin'), pythonPath: fakePy });
    assert.ok(shim && fs.existsSync(path.join(shim, process.platform === 'win32' ? 'pytest.cmd' : 'pytest')));

    const env = buildPythonChildEnv({
      workspaceDir: ws,
      python: fakePy,
      tmpDir: path.join(dir, 'tmp'),
      pytestShimDir: shim,
    });
    assert.equal(env.DEEPSEEK_API_KEY, undefined);
    assert.equal(env.PYTHONDONTWRITEBYTECODE, '1');
    assert.equal(env.PYTHONUTF8, '1');
    const pathParts = env.PATH.split(path.delimiter);
    assert.equal(pathParts[0], shim);
    assert.equal(pathParts[1], path.dirname(fakePy));
    const pyPathParts = env.PYTHONPATH.split(path.delimiter);
    assert.equal(pyPathParts[0], path.resolve(ws));
    assert.equal(pyPathParts[1], path.join(path.resolve(ws), 'src'));

    const modelEnv = buildPythonChildEnv({
      workspaceDir: ws,
      python: fakePy,
      tmpDir: path.join(dir, 'tmp-model'),
      dshHome: path.join(dir, 'dsh'),
      apiKey: 'test-placeholder',
    });
    assert.equal(modelEnv.DEEPSEEK_API_KEY, 'test-placeholder');

    const legacy = normalizePythonCommand(
      '"C:\\Users\\someone\\AppData\\Local\\Temp\\lav-bench\\py-venv\\Scripts\\python.exe" -m pytest -q "testing/a.py"',
      fakePy,
      { platform: 'win32' },
    );
    assert.ok(legacy.startsWith(`"${fakePy}" -m pytest`), legacy);
    const barePytest = normalizePythonCommand('pytest -q testing/a.py', fakePy, { platform: 'win32' });
    assert.ok(barePytest.startsWith(`"${fakePy}" -m pytest`), barePytest);
    assert.equal(isPythonTask({ language: 'Python' }), true);
    assert.equal(isPythonTask({ language: 'TypeScript', testCommand: 'node test.mjs' }), false);
  } finally {
    if (prevKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prevKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifier: classifies missing deps/commands/timeouts/collection errors as invalid infra results', () => {
  const passed = classifyTestExecution({ status: 0, stdout: '3 passed in 0.10s', stderr: '', durationMs: 1 });
  assert.equal(passed.status, 'passed');
  assert.equal(passed.invalid, false);

  const failed = classifyTestExecution({
    status: 1,
    stdout: 'FAILED testing/test_x.py::test_a - assert\n1 failed, 2 passed in 0.10s',
    stderr: '',
    durationMs: 1,
  });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.invalid, false);

  const missingDep = classifyTestExecution({
    status: 2,
    stdout: "ERROR collecting testing/acceptance_test.py\nModuleNotFoundError: No module named 'setuptools'\n1 error in 0.10s",
    stderr: '',
  });
  assert.equal(missingDep.reasonClass, 'missing_dependency');
  assert.equal(missingDep.invalid, true);

  const collection = classifyTestExecution({
    status: 2,
    stdout: 'ERROR collecting testing/test_x.py\nImportError: boom\n1 error in 0.10s',
    stderr: '',
  });
  assert.equal(collection.status, 'collection_error');
  assert.equal(collection.invalid, true);

  const timeout = classifyTestExecution({ status: null, timedOut: true, stdout: '', stderr: '' });
  assert.equal(timeout.status, 'timeout');
  assert.equal(timeout.invalid, true);

  const commandError = classifyTestExecution({ status: null, error: 'ENOENT', errorMessage: 'spawn ENOENT', stdout: '', stderr: '' });
  assert.equal(commandError.status, 'command_error');
  assert.equal(commandError.invalid, true);

  const noTests = classifyTestExecution({ status: 5, stdout: 'no tests ran in 0.01s', stderr: '' });
  assert.equal(noTests.status, 'no_tests_collected');
  assert.equal(noTests.invalid, true);

  const innerCollectionText = classifyTestExecution({
    status: 1,
    stdout: 'FAILED testing/test_mark.py::test_a - inner\nInterrupted: 1 error during collection\n1 failed, 109 passed in 1.00s',
    stderr: '',
  });
  assert.equal(innerCollectionText.status, 'failed');
  assert.equal(innerCollectionText.invalid, false);
});

test('verifier: 3-phase preflight verifies target red->green and blocks empty/non-red patches', () => {
  const dir = makeTmpDir('lav-preflight-');
  try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    const git = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(['init', '-q']);
    git(['config', 'user.name', 't']);
    git(['config', 'user.email', 't@t']);
    fs.writeFileSync(path.join(repo, 'app.mjs'), 'export const val = 1;\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'test.mjs'), 'import assert from "node:assert/strict"; import { val } from "./app.mjs"; assert.equal(val, 1);\n', 'utf8');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    const baseSha = git(['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(repo, 'app.mjs'), 'export const val = 2;\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'test.mjs'), 'import assert from "node:assert/strict"; import { val } from "./app.mjs"; assert.equal(val, 2);\n', 'utf8');
    git(['add', '-A']);
    git(['commit', '-qm', 'fix']);
    const mergeSha = git(['rev-parse', 'HEAD']);

    const workRoot = path.join(dir, 'work');
    const task = {
      id: 'synth-f2p',
      repoUrl: 'https://example.invalid/demo/repo.git',
      language: 'JavaScript',
      baseCommitSha: baseSha,
      mergeCommitSha: mergeSha,
      goldFiles: ['app.mjs'],
      testFiles: ['test.mjs'],
      testCommand: 'node test.mjs',
      setupCommand: null,
    };
    const res = preflightTask({ task, suite: {}, repoDir: repo, workRoot, timeoutMs: 60000 });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.phases.original.status, 'passed');
    assert.equal(res.phases.testPatch.status, 'failed');
    assert.equal(res.phases.officialFix.status, 'passed');
    assert.ok(fs.existsSync(res.phases.original.logPath));
    assert.ok(fs.existsSync(res.phases.testPatch.logPath));
    assert.ok(fs.existsSync(res.phases.officialFix.logPath));

    const resRepeat = preflightTask({ task, suite: {}, repoDir: repo, workRoot, timeoutMs: 60000 });
    assert.equal(resRepeat.ok, true, JSON.stringify(resRepeat));
    assert.equal(resRepeat.fingerprint, res.fingerprint);

    // Empty official test patch must block.
    git(['checkout', '-q', '-B', 'app-only', baseSha]);
    fs.writeFileSync(path.join(repo, 'app.mjs'), 'export const val = 3;\n', 'utf8');
    git(['add', '-A']);
    git(['commit', '-qm', 'app-only']);
    const appOnlySha = git(['rev-parse', 'HEAD']);
    const emptyTask = { ...task, id: 'synth-empty-patch', mergeCommitSha: appOnlySha };
    const emptyRes = preflightTask({ task: emptyTask, suite: {}, repoDir: repo, workRoot, timeoutMs: 60000 });
    assert.equal(emptyRes.ok, false);
    assert.equal(emptyRes.reasonCode, 'empty_test_patch');

    // Non-empty test patch that does not make the target red must block.
    git(['checkout', '-q', '-B', 'nonred', baseSha]);
    fs.writeFileSync(path.join(repo, 'app.mjs'), 'export const val = 2;\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'test.mjs'), 'import assert from "node:assert/strict"; import { val } from "./app.mjs"; // official comment\nassert.equal(val, 1);\n', 'utf8');
    git(['add', '-A']);
    git(['commit', '-qm', 'non-red test patch']);
    const nonRedSha = git(['rev-parse', 'HEAD']);
    const nonRedTask = { ...task, id: 'synth-not-red', baseCommitSha: baseSha, mergeCommitSha: nonRedSha };
    const nonRedRes = preflightTask({ task: nonRedTask, suite: {}, repoDir: repo, workRoot, timeoutMs: 60000 });
    assert.equal(nonRedRes.ok, false);
    assert.equal(nonRedRes.reasonCode, 'test_patch_not_red');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('matrix aggregate: excludes invalid verification/infra reps from medians and model failures', () => {
  const mkIr = (ctxBase, stepsCount) => ({
    irVersion: '1.0',
    harness: 'dsh',
    sessionId: `s-${ctxBase}-${stepsCount}`,
    model: 'deepseek-flash',
    cwd: '/repo',
    usageAvailable: true,
    bootBytes: 100,
    wallSeconds: 10,
    finalText: 'ok',
    steps: Array.from({ length: stepsCount }, (_, i) => ({
      step: i + 1,
      usage: { uncachedInput: 100, cacheRead: ctxBase, cacheWrite: 0, output: 10, ctxSize: ctxBase + 100 },
      calls: [{ callId: `c-${i}`, rawTool: 'read', primitive: 'READ', targets: ['src/a.ts'], tags: [], inputBytes: 10, resultBytes: 100, isError: false }],
    })),
  });
  const report = aggregateMatrix({
    builders: [{ id: 'none' }],
    consumers: [{ id: 'bare' }],
    runs: [
      { taskId: 't1', builderId: 'none', consumerId: 'bare', rep: 1, snapshotHash: 'h', ok: true, verification: { status: 'passed' }, ir: mkIr(1000, 4) },
      { taskId: 't1', builderId: 'none', consumerId: 'bare', rep: 2, snapshotHash: 'h', ok: true, verification: { status: 'failed' }, ir: mkIr(1000, 6) },
      { taskId: 't1', builderId: 'none', consumerId: 'bare', rep: 3, snapshotHash: 'h', ok: true, verification: { status: 'env_error', invalid: true, reasonClass: 'missing_dependency' }, ir: mkIr(1000, 20) },
      { taskId: 't1', builderId: 'none', consumerId: 'bare', rep: 4, snapshotHash: 'h', ok: true, verification: { status: 'empty_patch', invalid: true }, ir: mkIr(1000, 30) },
      { taskId: 't1', builderId: 'none', consumerId: 'bare', rep: 5, snapshotHash: 'h', ok: false, verification: { status: 'timeout', invalid: true }, ir: mkIr(0, 0) },
      { taskId: 't1', builderId: 'none', consumerId: 'bare', rep: 6, snapshotHash: 'h', ok: true, verification: { status: 'failed', exitCode: 2, counts: { failed: 1, errors: 0 } }, ir: mkIr(1000, 40) },
      { taskId: 't1', builderId: 'none', consumerId: 'bare', rep: 7, snapshotHash: 'h', ok: true, verification: { status: 'failed', exitCode: 1, counts: { failed: 1, errors: 1 } }, ir: mkIr(1000, 50) },
      { taskId: 't1', builderId: 'none', consumerId: 'bare', rep: 8, snapshotHash: 'h', ok: true, verification: { status: 'failed', exitCode: 1, counts: { failed: 0, errors: 0 } }, ir: mkIr(1000, 60) },
    ],
  });
  const cell = report.tasks[0].cells['none::bare'];
  assert.equal(cell.medians.stepsTotal, 5);
  assert.equal(cell.hygiene.completedReps, 2);
  assert.equal(cell.hygiene.failedReps, 6);
  assert.equal(cell.hygiene.infraFailedReps, 6);
  assert.equal(cell.hygiene.verificationInvalidReps, 6);
  assert.equal(cell.hygiene.modelFailedReps, 1);
  assert.equal(cell.hygiene.verifiedReps, 2);
  assert.equal(cell.hygiene.resolveReps, 1);
});

test('run-matrix: resume only reuses runs matching preflight fingerprint and valid verification', () => {
  const snapshotHash = 'snap-hash';
  const preflightFingerprint = 'preflight-fp';
  const good = {
    ok: true,
    snapshotHash,
    preflightFingerprint,
    preflightFingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
    verification: { status: 'failed' },
  };
  const opts = { snapshotHash, preflightFingerprint, preflightFingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION };
  assert.equal(isResumableRun(good, opts), true);
  assert.equal(isResumableRun({ ...good, preflightFingerprintVersion: undefined }, opts), false, 'old fingerprint version must rerun');
  assert.equal(isResumableRun({ ...good, preflightFingerprintVersion: 1 }, opts), false);
  assert.equal(isResumableRun({ ...good, preflightFingerprint: null }, opts), false, 'legacy run without preflight receipt must rerun');
  assert.equal(isResumableRun({ ...good, preflightFingerprint: 'old' }, opts), false);
  assert.equal(isResumableRun({ ...good, snapshotHash: 'other' }, opts), false);
  assert.equal(isResumableRun({ ...good, verification: { status: 'skipped', reason: 'no hidden test patch' } }, opts), false);
  assert.equal(isResumableRun({ ...good, verification: { status: 'env_error', invalid: true } }, opts), false);
  assert.equal(isResumableRun({ ...good, verification: { status: 'failed', exitCode: 2, counts: { failed: 1, errors: 0 } } }, opts), false);
  assert.equal(isResumableRun({ ...good, verification: { status: 'failed', exitCode: 1, counts: { failed: 1, errors: 1 } } }, opts), false);
  assert.equal(isResumableRun({ ...good, ok: false }, opts), false);
});

test('python-env/verifier: pwsh preserves native exit 2-5 and infra exits are never valid failures', () => {
  const dir = makeTmpDir('lav-exit-');
  const env = buildScrubbedEnv({ tmpDir: path.join(dir, 'tmp') });
  try {
    const shell = resolveShell();
    for (const code of [2, 3, 4, 5]) {
      const res = runShellCommand(`node -e "process.exit(${code})"`, { cwd: dir, env, timeoutMs: 10000 });
      assert.equal(res.status, code, `shell=${shell.type} expected native exit ${code}, got ${res.status} err=${res.error}`);
    }
    const missing = runShellCommand('"Z:/missing/python.exe" -m pytest', { cwd: dir, env, timeoutMs: 10000 });
    assert.notEqual(missing.status, 0, 'missing pwsh command must not exit 0');
    const missingClass = classifyTestExecution(missing);
    assert.equal(missingClass.invalid, true);
    assert.notEqual(missingClass.status, 'passed');
    const missingDeclared = classifyTestExecution({
      ...missing,
      declaredTestCommand: '"Z:/missing/python.exe" -m pytest',
    });
    assert.equal(missingDeclared.status, 'command_error');
    assert.equal(missingDeclared.invalid, true);
    assert.equal(isVerificationInvalid(missingDeclared), true);
    for (const [code, expectedStatus] of [
      [2, 'collection_error'],
      [3, 'internal_error'],
      [4, 'usage_error'],
      [5, 'no_tests_collected'],
    ]) {
      const v = verifyWorkspacePatch({
        workspaceDir: dir,
        testPatch: null,
        applyTestPatch: false,
        testCommand: `node -e "process.exit(${code})"`,
        env,
        timeoutMs: 10000,
      });
      assert.equal(v.exitCode, code);
      assert.equal(v.status, expectedStatus);
      assert.equal(v.invalid, true);
      assert.equal(isVerificationInvalid(v), true);
    }
    const noSummary = verifyWorkspacePatch({
      workspaceDir: dir,
      testPatch: null,
      applyTestPatch: false,
      testCommand: 'node -e "console.log(\'=== test session starts ===\'); process.exit(1)"',
      env,
      timeoutMs: 10000,
    });
    assert.equal(noSummary.status, 'invalid_failure');
    assert.equal(noSummary.reasonClass, 'invalid_failure_summary');
    assert.equal(noSummary.invalid, true);
    assert.equal(isVerificationInvalid(noSummary), true);

    const withErrorSummary = verifyWorkspacePatch({
      workspaceDir: dir,
      testPatch: null,
      applyTestPatch: false,
      testCommand: 'node -e "console.log(\'1 failed, 1 error in 0.10s\'); process.exit(1)"',
      env,
      timeoutMs: 10000,
    });
    assert.equal(withErrorSummary.status, 'collection_error');
    assert.equal(withErrorSummary.reasonClass, 'pytest_error_in_summary');
    assert.equal(withErrorSummary.invalid, true);
    assert.equal(isVerificationInvalid(withErrorSummary), true);

    const validFail = verifyWorkspacePatch({
      workspaceDir: dir,
      testPatch: null,
      applyTestPatch: false,
      testCommand: 'node -e "console.log(\'1 failed, 3 passed in 0.10s\'); process.exit(1)"',
      env,
      timeoutMs: 10000,
    });
    assert.equal(validFail.status, 'failed');
    assert.equal(validFail.invalid, false);
    assert.equal(isVerificationInvalid(validFail), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifier: pytest summary counts require a strict full summary line (quiet/standard only)', () => {
  const warningOnly = parsePytestSummary('warning: 1 failed attempt');
  assert.equal(warningOnly.failed, 0);
  assert.equal(warningOnly.total, 0);
  const quiet = parsePytestSummary('....\n1 failed, 2 passed, 1 skipped in 0.10s\n');
  assert.equal(quiet.failed, 1);
  assert.equal(quiet.passed, 2);
  assert.equal(quiet.skipped, 1);
  const standard = parsePytestSummary('================ 3 passed, 1 warning in 0.05s ================');
  assert.equal(standard.passed, 3);
  assert.equal(standard.warnings, 1);
  const duration = parsePytestSummary('2 passed in 12.34s (0:00:12)');
  assert.equal(duration.passed, 2);
  const noSummary = parsePytestSummary('1 failed');
  assert.equal(noSummary.failed, 0);
  assert.equal(noSummary.total, 0);

  const warningClass = classifyTestExecution({
    status: 1,
    stdout: 'warning: 1 failed attempt',
    stderr: '',
    declaredTestCommand: 'pytest',
  });
  assert.notEqual(warningClass.status, 'failed');
  assert.equal(warningClass.invalid, true);
  assert.equal(isVerificationInvalid(warningClass), true);
  assert.equal(warningClass.reasonClass, 'invalid_failure_summary');

  const missingDuration = classifyTestExecution({
    status: 1,
    stdout: '1 failed',
    stderr: '',
    declaredTestCommand: 'pytest -q',
  });
  assert.notEqual(missingDuration.status, 'failed');
  assert.equal(missingDuration.invalid, true);
});

test('resume fingerprint: includes interpreter/deps, consumer config, local plugin content; rejects old fingerprints', () => {
  const task = {
    id: 't-fp',
    issueNumber: 1,
    baseCommitSha: 'a'.repeat(40),
    mergeCommitSha: 'b'.repeat(40),
    testFiles: ['testing/test_x.py'],
    goldFiles: ['src/x.py'],
    testCommand: 'python -m pytest -q testing/test_x.py',
    setupCommand: null,
    language: 'Python',
  };
  const runtimeBase = {
    ok: true,
    pythonPath: '/py',
    version: '3.13.9',
    versionFull: '3.13.9 full',
    implementation: 'CPython',
    distributions: ['pytest==9.2.0', 'setuptools==84.2.1', 'xmlschema==4.3.2'],
  };
  const baseArgs = {
    task,
    baseCommitSha: task.baseCommitSha,
    mergeCommitSha: task.mergeCommitSha,
    testFiles: task.testFiles,
    goldFiles: task.goldFiles,
    testPatch: 'test patch',
    fixPatch: 'fix patch',
    pythonPath: '/py',
    pythonRuntime: runtimeBase,
  };
  const fpBase = computePreflightFingerprint(baseArgs);
  assert.notEqual(
    computePreflightFingerprint({ ...baseArgs, pythonRuntime: { ...runtimeBase, version: '3.14.0' } }),
    fpBase,
    'interpreter version change must change fingerprint',
  );
  assert.notEqual(
    computePreflightFingerprint({ ...baseArgs, pythonRuntime: { ...runtimeBase, distributions: ['pytest==9.2.1', 'setuptools==84.2.1', 'xmlschema==4.3.2'] } }),
    fpBase,
    'dependency version change must change fingerprint',
  );
  assert.equal(
    computePreflightFingerprint({ ...baseArgs, pythonRuntime: { ...runtimeBase, distributions: [...runtimeBase.distributions] } }),
    fpBase,
  );
  assert.equal(PREFLIGHT_FINGERPRINT_VERSION, 2);

  const dir = makeTmpDir('lav-fp-');
  try {
    const pluginDir = path.join(dir, 'plugin');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'package.json'), '{"name":"local-plugin"}\n', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'index.js'), 'export const x = 1;\n', 'utf8');
    const configPath = path.join(dir, 'matrix.json');
    const consumer = {
      id: 'c1',
      kind: 'dsh-plugin',
      profileName: 'bench-lav-local',
      injectMode: 'agents-md',
      plugins: [{ kind: 'local-pack', repoDir: pluginDir }],
    };
    const digestBefore = localPluginContentFingerprint(consumer, { configPath });
    const execBefore = computeExecutionFingerprint({ taskPreflightFingerprint: fpBase, consumerSpec: consumer, configPath });
    assert.notEqual(
      computeExecutionFingerprint({ taskPreflightFingerprint: fpBase, consumerSpec: { ...consumer, injectMode: 'prompt-only' }, configPath }),
      execBefore,
      'consumer actual config change must change execution fingerprint',
    );
    fs.writeFileSync(path.join(pluginDir, 'index.js'), 'export const x = 2;\n', 'utf8');
    const digestAfter = localPluginContentFingerprint(consumer, { configPath });
    assert.notEqual(digestAfter[0].digest, digestBefore[0].digest, 'local plugin content change must change digest');
    assert.notEqual(
      computeExecutionFingerprint({ taskPreflightFingerprint: fpBase, consumerSpec: consumer, configPath }),
      execBefore,
      'local plugin content change must change execution fingerprint',
    );
    assert.notEqual(hashDirectoryContents(pluginDir).digest, digestBefore[0].digest);
    const relConsumer = { ...consumer, plugins: [{ kind: 'local-pack', repoDir: './plugin' }] };
    assert.equal(localPluginContentFingerprint(relConsumer, { configPath })[0].resolvedDir, path.resolve(dir, 'plugin'));

    const manifestGood = {
      dryRun: false,
      preflightFingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
      taskIds: ['t1'],
      builderIds: ['b1'],
      consumerIds: ['c1'],
      selectedTaskReps: { t1: 1 },
      configPath,
      configSha256: 'cfg-sha',
      suitePath: path.join(dir, 'suite.json'),
      suiteSha256: 'suite-sha',
      runRoot: path.join(dir, 'run'),
    };
    const expected = {
      dryRun: false,
      preflightFingerprintVersion: PREFLIGHT_FINGERPRINT_VERSION,
      taskIds: ['t1'],
      builderIds: ['b1'],
      consumerIds: ['c1'],
      selectedTaskReps: { t1: 1 },
      configPath,
      configSha256: 'cfg-sha',
      suitePath: path.join(dir, 'suite.json'),
      suiteSha256: 'suite-sha',
    };
    assert.equal(validateResumeManifest({ manifest: manifestGood, expected }).ok, true);
    assert.equal(validateResumeManifest({ manifest: { ...manifestGood, preflightFingerprintVersion: 1 }, expected }).code, 'RESUME_OLD_FINGERPRINT_VERSION');
    assert.equal(validateResumeManifest({ manifest: { ...manifestGood, preflightFingerprintVersion: undefined }, expected }).code, 'RESUME_OLD_FINGERPRINT_VERSION');
    assert.equal(validateResumeManifest({ manifest: { ...manifestGood, dryRun: true }, expected }).code, 'RESUME_DRY_RUN_MODE_MISMATCH');
    assert.equal(validateResumeManifest({ manifest: { ...manifestGood, taskIds: ['t1', 't2'] }, expected }).code, 'RESUME_TASK_SELECTION_MISMATCH');
    assert.equal(validateResumeManifest({ manifest: { ...manifestGood, configSha256: 'changed' }, expected }).code, 'RESUME_CONFIG_CHANGED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('run-matrix resume rejects dry-run cross, subset overwrite, config changes before touching manifest', () => {
  const dir = makeTmpDir('lav-resume-neg-');
  try {
    const suitePath = path.join(dir, 'suite.json');
    const configPath = path.join(dir, 'matrix.json');
    const workDir = path.join(dir, 'work');
    const task = (id) => ({
      id,
      repo: 'demo/repo',
      repoUrl: 'https://example.invalid/demo/repo.git',
      baseCommitSha: '1'.repeat(40),
      goldFiles: ['a.ts'],
      testFiles: ['test.ts'],
      testCommand: 'node test.ts',
      prompt: 'x',
    });
    const suiteObj = { suiteId: 'resume-neg', title: 'Resume Neg', tasks: [task('t1'), task('t2')] };
    const configObj = {
      title: 'Resume Neg',
      suite: './suite.json',
      tasks: ['t1', 't2'],
      reps: 1,
      builders: [{ id: 'none', label: 'None', kind: 'none' }],
      consumers: [{ id: 'bare', label: 'Bare', kind: 'bare', profileName: 'bench-bare', plugins: [] }],
    };
    fs.writeFileSync(suitePath, JSON.stringify(suiteObj, null, 2), 'utf8');
    fs.writeFileSync(configPath, JSON.stringify(configObj, null, 2), 'utf8');
    const run = (args) => {
      try {
        const out = execFileSync(process.execPath, ['bench/run-matrix.mjs', ...args], {
          cwd: path.resolve('.'),
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { status: 0, stdout: out, stderr: '' };
      } catch (err) {
        return {
          status: err.status ?? 1,
          stdout: String(err.stdout || ''),
          stderr: String(err.stderr || ''),
        };
      }
    };
    const dry = run(['--config', configPath, '--work-dir', workDir, '--dry-run']);
    assert.equal(dry.status, 0, dry.stderr);
    const dryOut = JSON.parse(dry.stdout);
    const manifestPath = dryOut.manifestPath;
    const manifestBefore = fs.readFileSync(manifestPath);
    const manifestText = manifestBefore.toString('utf8');
    assert.ok(manifestText.includes('"taskIds"'));
    assert.ok(!fs.existsSync(manifestPath + '.tmp'));

    const assertRejected = (result, code, pathToCheck = manifestPath, bytesBefore = manifestBefore) => {
      assert.notEqual(result.status, 0, `expected rejection ${code}`);
      assert.ok(result.stderr.includes(code), `stderr=${result.stderr}`);
      assert.deepEqual(fs.readFileSync(pathToCheck), bytesBefore, 'rejected resume must not modify manifest bytes');
    };

    const subset = run(['--config', configPath, '--work-dir', workDir, '--dry-run', '--resume', manifestPath, '--tasks', 't1']);
    assertRejected(subset, 'RESUME_TASK_SELECTION_MISMATCH');

    const preflightDir = path.join(dir, 'preflight-should-not-run');
    const dryToLive = run([
      '--config', configPath, '--work-dir', workDir, '--resume', manifestPath,
      '--tasks', 't1,t2', '--preflight-work-dir', preflightDir,
    ]);
    assertRejected(dryToLive, 'RESUME_DRY_RUN_MODE_MISMATCH');
    assert.equal(fs.existsSync(preflightDir), false, 'mode mismatch must reject before preflight writes');

    const liveFakePath = path.join(dir, 'live-fake-manifest.json');
    const liveFakeText = manifestText.replace('"dryRun": true', '"dryRun": false');
    assert.notEqual(liveFakeText, manifestText);
    fs.writeFileSync(liveFakePath, liveFakeText, 'utf8');
    const liveFakeBytes = fs.readFileSync(liveFakePath);
    const liveToDry = run(['--config', configPath, '--work-dir', workDir, '--dry-run', '--resume', liveFakePath]);
    assertRejected(liveToDry, 'RESUME_DRY_RUN_MODE_MISMATCH', liveFakePath, liveFakeBytes);

    const oldFpPath = path.join(dir, 'old-fingerprint-manifest.json');
    const oldFpText = manifestText.replace('"preflightFingerprintVersion": 2', '"preflightFingerprintVersion": 1');
    assert.notEqual(oldFpText, manifestText);
    fs.writeFileSync(oldFpPath, oldFpText, 'utf8');
    const oldFpBytes = fs.readFileSync(oldFpPath);
    const oldFpRes = run(['--config', configPath, '--work-dir', workDir, '--dry-run', '--resume', oldFpPath]);
    assertRejected(oldFpRes, 'RESUME_OLD_FINGERPRINT_VERSION', oldFpPath, oldFpBytes);

    configObj.title = 'Resume Neg Changed';
    fs.writeFileSync(configPath, JSON.stringify(configObj, null, 2), 'utf8');
    const configChanged = run(['--config', configPath, '--work-dir', workDir, '--dry-run', '--resume', manifestPath]);
    assertRejected(configChanged, 'RESUME_CONFIG_CHANGED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
