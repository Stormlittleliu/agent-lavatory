#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadTrace } from './adapters/index.mjs';
import { IR_VERSION, isSourceFilePath, normalizeRelPath, toPosix } from './lib/ir.mjs';
import { renderComparisonHtml } from './render-html.mjs';

function normFile(f, cwd) {
  return normalizeRelPath(f, cwd) || toPosix(f).replace(/^\.\//, '');
}

function isGoldMatch(filePath, goldSet) {
  if (!filePath) return false;
  return goldSet.has(filePath);
}

export function analyzeTrace(ir, taskSpec = {}) {
  const cwd = ir.cwd || null;
  const steps = Array.isArray(ir.steps) ? ir.steps : [];
  const providedGold = (taskSpec.goldFiles || []).map((f) => normFile(f, cwd));

  // Identify repo mutations (excluding stray temporary sandbox scripts under .tmp-*)
  const allMutatedFiles = new Set();
  let firstMutateStep = null;
  let lastMutateStep = null;

  for (const s of steps) {
    for (const c of s.calls || []) {
      if (c.primitive !== 'MUTATE') continue;
      const realTargets = (c.targets || []).filter((t) => !/(?:^|\/)\.tmp[-_]/i.test(t));
      const isLavWrite = c.tags?.includes('lavatory-cli') || realTargets.every((t) => t.startsWith('.lavatory/'));
      if (isLavWrite && realTargets.length === 0) continue;
      if (realTargets.length > 0 && !realTargets.every((t) => t.startsWith('.lavatory/'))) {
        if (firstMutateStep === null) firstMutateStep = s.step;
        lastMutateStep = s.step;
        for (const t of realTargets) {
          if (!t.startsWith('.lavatory/')) allMutatedFiles.add(t);
        }
      }
    }
  }

  const effectiveGold = new Set(providedGold.length > 0 ? providedGold : [...allMutatedFiles]);

  // Phase segmentation
  const phaseOfStep = (stepNum) => {
    if (firstMutateStep === null) return 'P1';
    if (stepNum < firstMutateStep) return 'P1';
    if (stepNum <= lastMutateStep) return 'P2';
    return 'P3';
  };

  let stepsP1 = 0;
  let stepsP2 = 0;
  let stepsP3 = 0;
  let blindOrientCallsP1 = 0;
  let blindOrientCallsTotal = 0;
  let midEditBacktracks = 0;

  let stepsToFirstTarget = null;
  let stepsToAllTargets = null;
  const hitTargets = new Set();

  const readSrcFiles = new Set();
  const readSrcFirstStep = new Map();
  const readSrcBytesMap = new Map();
  const handoffReads = [];

  let webCallsCount = 0;
  let strayMdWrites = 0;
  let touchedInternal = false;
  let readHandoffStep1 = false;
  let usedLavCli = false;
  let twoCallSplitCount = 0;

  let p1UncachedInput = 0;
  let p1CacheRead = 0;
  let p1CacheWrite = 0;
  let p1Output = 0;
  let totalUncachedInput = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalOutput = 0;
  let peakCtx = 0;
  let prefixReplayAUC = 0;
  let bootCtx = null;

  const stepSeries = [];
  const timeline = [];
  const totalSteps = steps.length;
  let prevHadLavMap = false;

  for (const s of steps) {
    const phase = phaseOfStep(s.step);
    if (phase === 'P1') stepsP1 += 1;
    else if (phase === 'P2') stepsP2 += 1;
    else stepsP3 += 1;

    if (s.usage) {
      const { uncachedInput = 0, cacheRead = 0, cacheWrite = 0, output = 0, ctxSize = 0 } = s.usage;
      if (bootCtx === null && ctxSize > 0) bootCtx = ctxSize;
      totalUncachedInput += uncachedInput;
      totalCacheRead += cacheRead;
      totalCacheWrite += cacheWrite;
      totalOutput += output;
      if (phase === 'P1') {
        p1UncachedInput += uncachedInput;
        p1CacheRead += cacheRead;
        p1CacheWrite += cacheWrite;
        p1Output += output;
      }
      if (ctxSize > peakCtx) peakCtx = ctxSize;
      prefixReplayAUC += ctxSize;
      stepSeries.push({ step: s.step, phase, ctxSize, uncachedInput, cacheRead, output });
    } else {
      stepSeries.push({ step: s.step, phase, ctxSize: 0, uncachedInput: 0, cacheRead: 0, output: 0 });
    }

    const badges = new Set();
    const stepTargets = new Set();
    let stepHasBacktrack = false;
    let stepHasLavMap = false;
    let stepHasLavRead = false;

    for (const c of s.calls || []) {
      const tags = new Set(c.tags || []);
      const targets = (c.targets || []).map((t) => normFile(t, cwd));
      for (const t of targets) stepTargets.add(t);

      if (tags.has('web-violation') || c.primitive === 'WEB') {
        webCallsCount += 1;
        badges.add('web');
      }
      if (tags.has('stray-md-write')) {
        strayMdWrites += 1;
      }
      if (tags.has('lavatory-internal')) {
        touchedInternal = true;
      }
      if (tags.has('lavatory-handoff') && !c.isError) {
        badges.add('lavatory-hit');
        if (s.step === 1) readHandoffStep1 = true;
        handoffReads.push({ step: s.step, bytes: c.resultBytes || 0 });
      }
      if (tags.has('lavatory-view') && !c.isError) {
        badges.add('lavatory-hit');
        handoffReads.push({ step: s.step, bytes: c.resultBytes || 0 });
      }
      if (tags.has('lavatory-cli')) {
        usedLavCli = true;
        badges.add('lavatory-hit');
        handoffReads.push({ step: s.step, bytes: c.resultBytes || 0 });
        if (/lav_map|\bmap\b/i.test(c.rawTool)) stepHasLavMap = true;
        if (/lav_read|\bread\b/i.test(c.rawTool)) stepHasLavRead = true;
      }

      if (c.primitive === 'ORIENT') {
        blindOrientCallsTotal += 1;
        if (phase === 'P1') blindOrientCallsP1 += 1;
        badges.add('orient');
        if (phase === 'P2' && s.step < lastMutateStep) stepHasBacktrack = true;
      } else if (c.primitive === 'SEARCH') {
        badges.add('search');
        if (phase === 'P2' && s.step < lastMutateStep) stepHasBacktrack = true;
      } else if (c.primitive === 'MUTATE') {
        badges.add('mutate');
        for (const t of targets) {
          if (isGoldMatch(t, effectiveGold)) {
            if (stepsToFirstTarget === null) stepsToFirstTarget = s.step;
            hitTargets.add(t);
          }
        }
      } else if (c.primitive === 'VERIFY') {
        badges.add('verify');
      } else if (c.primitive === 'READ') {
        let sawNewNonGold = false;
        for (const t of targets) {
          if (!isSourceFilePath(t)) continue;
          const firstSeen = !readSrcFirstStep.has(t);
          if (firstSeen) readSrcFirstStep.set(t, s.step);
          readSrcFiles.add(t);
          readSrcBytesMap.set(t, (readSrcBytesMap.get(t) || 0) + (c.resultBytes || 0));
          if (isGoldMatch(t, effectiveGold)) {
            if (stepsToFirstTarget === null) stepsToFirstTarget = s.step;
            hitTargets.add(t);
            badges.add('target-read');
          } else {
            badges.add('wasted-read');
            if (firstSeen) sawNewNonGold = true;
          }
        }
        if (phase === 'P2' && s.step < lastMutateStep && sawNewNonGold) {
          stepHasBacktrack = true;
        }
      }
    }

    if (prevHadLavMap && stepHasLavRead && !stepHasLavMap) {
      twoCallSplitCount += 1;
    }
    prevHadLavMap = stepHasLavMap;

    if (stepHasBacktrack) {
      midEditBacktracks += 1;
      badges.add('backtrack');
    }

    if (effectiveGold.size > 0 && stepsToAllTargets === null && hitTargets.size === effectiveGold.size) {
      stepsToAllTargets = s.step;
    }

    timeline.push({
      step: s.step,
      phase,
      badges: [...badges],
      targets: [...stepTargets],
      ctxSize: s.usage?.ctxSize ?? 0,
    });
  }

  let readSrcBytes = 0;
  let goldReadFiles = 0;
  let goldReadBytes = 0;
  let estWastedReadReplayTokens = 0;
  for (const f of readSrcFiles) {
    const bytes = readSrcBytesMap.get(f) || 0;
    readSrcBytes += bytes;
    if (isGoldMatch(f, effectiveGold)) {
      goldReadFiles += 1;
      goldReadBytes += bytes;
    } else {
      const firstStep = readSrcFirstStep.get(f) ?? totalSteps;
      const remainingSteps = Math.max(0, totalSteps - firstStep);
      estWastedReadReplayTokens += Math.round(bytes / 4) * remainingSteps;
    }
  }

  let estHandoffReplayTokens = 0;
  for (const hr of handoffReads) {
    const remainingSteps = Math.max(0, totalSteps - hr.step);
    estHandoffReplayTokens += Math.round(hr.bytes / 4) * remainingSteps;
  }

  // Coupled constraint recall (for Tier C / Tier D prompts)
  const requiredConstraints = Array.isArray(taskSpec.requiredConstraints) ? taskSpec.requiredConstraints : [];
  const constraintCorpus = `${ir.finalText || ''}\n${[...allMutatedFiles].join('\n')}\n${[...readSrcFiles].join('\n')}`;
  const constraintDetails = requiredConstraints.map((rc) => {
    const patterns = Array.isArray(rc.patterns) ? rc.patterns : [];
    const matched = patterns.some((pat) => {
      try {
        return new RegExp(pat, 'i').test(constraintCorpus);
      } catch {
        return constraintCorpus.toLowerCase().includes(String(pat).toLowerCase());
      }
    });
    return { id: rc.id, label: rc.label || rc.id, matched };
  });
  const coupledConstraintRecall =
    requiredConstraints.length > 0
      ? Number((constraintDetails.filter((d) => d.matched).length / requiredConstraints.length).toFixed(4))
      : null;

  const totalInputAll = totalUncachedInput + totalCacheRead + totalCacheWrite;
  const cacheHitRate = totalInputAll > 0 ? Number((totalCacheRead / totalInputAll).toFixed(4)) : null;
  const p1TotalTokens = p1UncachedInput + p1CacheRead + p1CacheWrite + p1Output;
  const totalTokens = totalUncachedInput + totalCacheRead + totalCacheWrite + totalOutput;

  return {
    taskId: taskSpec.id || ir.sessionId || 'unnamed-task',
    tier: taskSpec.tier || null,
    arm: taskSpec.arm || 'unknown',
    label: taskSpec.label || taskSpec.arm || 'unknown',
    harness: ir.harness,
    model: ir.model,
    sessionId: ir.sessionId,
    usageAvailable: ir.usageAvailable,
    wallSeconds: ir.wallSeconds,
    hiddenPass: taskSpec.hiddenPass || null,
    metrics: {
      stepsTotal: totalSteps,
      stepsP1,
      stepsP2,
      stepsP3,
      stepsToFirstTarget,
      stepsToAllTargets,
      stepsToFirstEdit: firstMutateStep,
      blindOrientCallsP1,
      blindOrientCallsTotal,
      readSrcFilesCount: readSrcFiles.size,
      readSrcBytes,
      targetFilesHit: hitTargets.size,
      targetFilesGold: effectiveGold.size,
      readPrecisionFiles: readSrcFiles.size > 0 ? Number((goldReadFiles / readSrcFiles.size).toFixed(4)) : null,
      readPrecisionBytes: readSrcBytes > 0 ? Number((goldReadBytes / readSrcBytes).toFixed(4)) : null,
      usageDropFiles: Math.max(0, readSrcFiles.size - goldReadFiles),
      midEditBacktracks,
      coupledConstraintRecall,
      bootCtx,
      p1UncachedInput,
      p1CacheRead,
      p1TotalTokens,
      totalUncachedInput,
      totalCacheRead,
      totalCacheWrite,
      totalOutput,
      totalTokens,
      peakCtx,
      cacheHitRate,
      prefixReplayAUC,
      estWastedReadReplayTokens,
      estHandoffReplayTokens,
      netReplayBalance: estWastedReadReplayTokens - estHandoffReplayTokens,
    },
    hygiene: {
      bootBytes: ir.bootBytes || 0,
      webCallsCount,
      strayMdWrites,
      touchedInternal,
      readHandoffStep1,
      usedLavCli,
      twoCallSplitCount,
    },
    constraintDetails,
    stepSeries,
    timeline,
  };
}

function pctDelta(val, base) {
  if (val === null || val === undefined || base === null || base === undefined || base === 0) return null;
  return Number((((val - base) / base) * 100).toFixed(1));
}

export function compareRuns(analyzedRuns, options = {}) {
  const byTask = new Map();
  for (const run of analyzedRuns) {
    if (!byTask.has(run.taskId)) {
      byTask.set(run.taskId, { taskId: run.taskId, tier: run.tier, runs: [] });
    }
    byTask.get(run.taskId).runs.push(run);
  }

  const tasks = [];
  for (const entry of byTask.values()) {
    const bare = entry.runs.find((r) => r.arm === 'bare') || null;
    const naive = entry.runs.find((r) => r.arm === 'naive-agents') || null;
    const deltasVsBare = {};
    const deltasVsNaive = {};
    for (const r of entry.runs) {
      if (bare && r !== bare) {
        deltasVsBare[r.arm] = {
          stepsTotalPct: pctDelta(r.metrics.stepsTotal, bare.metrics.stepsTotal),
          p1TotalTokensPct: pctDelta(r.metrics.p1TotalTokens, bare.metrics.p1TotalTokens),
          prefixReplayAUCPct: pctDelta(r.metrics.prefixReplayAUC, bare.metrics.prefixReplayAUC),
          totalUncachedInputPct: pctDelta(r.metrics.totalUncachedInput, bare.metrics.totalUncachedInput),
          totalTokensPct: pctDelta(r.metrics.totalTokens, bare.metrics.totalTokens),
          peakCtxPct: pctDelta(r.metrics.peakCtx, bare.metrics.peakCtx),
        };
      }
      if (naive && r !== naive) {
        deltasVsNaive[r.arm] = {
          stepsTotalPct: pctDelta(r.metrics.stepsTotal, naive.metrics.stepsTotal),
          p1TotalTokensPct: pctDelta(r.metrics.p1TotalTokens, naive.metrics.p1TotalTokens),
          prefixReplayAUCPct: pctDelta(r.metrics.prefixReplayAUC, naive.metrics.prefixReplayAUC),
          totalTokensPct: pctDelta(r.metrics.totalTokens, naive.metrics.totalTokens),
        };
      }
    }
    tasks.push({
      taskId: entry.taskId,
      tier: entry.tier,
      runs: entry.runs,
      deltasVsBare,
      deltasVsNaive,
    });
  }

  return {
    irVersion: IR_VERSION,
    title: options.title || 'Agent Lavatory — Harness Lifecycle & Token Economics Report',
    generatedAt: new Date().toISOString(),
    tasks,
  };
}

function fmtPctDelta(pct) {
  if (pct === null || pct === undefined) return '';
  return ` (${pct > 0 ? '+' : ''}${pct.toFixed(1)}%)`;
}

export function formatMarkdownReport(report) {
  const lines = [
    `# ${report.title}`,
    '',
    `- **IR Version**: \`${report.irVersion}\``,
    `- **Generated**: \`${report.generatedAt}\``,
    '',
  ];

  for (const task of report.tasks || []) {
    const bare = task.runs.find((r) => r.arm === 'bare');
    lines.push(`## ${task.taskId}${task.tier ? ` (${task.tier})` : ''}`, '');
    lines.push(
      '| Arm | Steps (P1/P2/P3) | 1st Target / Edit | Orient (P1) | Read Prec (F/B) | Backtracks | P1 Tokens | Uncached In | Total Tokens | Peak Ctx | Prefix AUC | Cache Hit | Hygiene |',
    );
    lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|');
    for (const r of task.runs) {
      const m = r.metrics;
      const h = r.hygiene;
      const d = bare && r !== bare ? (task.deltasVsBare[r.arm] || {}) : {};
      const precF = m.readPrecisionFiles !== null ? `${(m.readPrecisionFiles * 100).toFixed(0)}%` : 'n/a';
      const precB = m.readPrecisionBytes !== null ? `${(m.readPrecisionBytes * 100).toFixed(0)}%` : 'n/a';
      const cachePct = m.cacheHitRate !== null ? `${(m.cacheHitRate * 100).toFixed(1)}%` : 'n/a';
      const hyg = [
        `web=${h.webCallsCount}`,
        `md=${h.strayMdWrites}`,
        `int=${h.touchedInternal ? 1 : 0}`,
        h.readHandoffStep1 ? 'H@S1' : null,
        h.twoCallSplitCount > 0 ? `split=${h.twoCallSplitCount}` : null,
      ].filter(Boolean).join(', ');
      lines.push(
        `| **${r.label}** | ${m.stepsTotal}${fmtPctDelta(d.stepsTotalPct)} (${m.stepsP1}/${m.stepsP2}/${m.stepsP3}) | ${m.stepsToFirstTarget ?? '-'} / ${m.stepsToFirstEdit ?? 'loc'} | ${m.blindOrientCallsP1} | ${precF} / ${precB} | ${m.midEditBacktracks} | ${m.p1TotalTokens.toLocaleString('en-US')}${fmtPctDelta(d.p1TotalTokensPct)} | ${m.totalUncachedInput.toLocaleString('en-US')}${fmtPctDelta(d.totalUncachedInputPct)} | ${m.totalTokens.toLocaleString('en-US')}${fmtPctDelta(d.totalTokensPct)} | ${m.peakCtx.toLocaleString('en-US')}${fmtPctDelta(d.peakCtxPct)} | ${m.prefixReplayAUC.toLocaleString('en-US')}${fmtPctDelta(d.prefixReplayAUCPct)} | ${cachePct} | ${hyg} |`,
      );
    }
    lines.push('');
    const replayNotes = task.runs.map((r) => {
      const m = r.metrics;
      return `- **${r.label}**: wasted-read replay est = \`${m.estWastedReadReplayTokens.toLocaleString('en-US')}\`, handoff/lav replay est = \`${m.estHandoffReplayTokens.toLocaleString('en-US')}\`, net = \`${m.netReplayBalance.toLocaleString('en-US')}\`${r.hiddenPass ? `, hidden tests = \`${r.hiddenPass.passed}/${r.hiddenPass.total}\`` : ''}`;
    });
    lines.push(...replayNotes, '');
  }

  return lines.join('\n');
}

function parseCliArgs(argv) {
  const opts = { harness: 'auto' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--trace' && next) { opts.trace = next; i += 1; }
    else if (a === '--harness' && next) { opts.harness = next; i += 1; }
    else if (a === '--gold-files' && next) { opts.goldFiles = next.split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (a === '--manifest' && next) { opts.manifest = next; i += 1; }
    else if (a === '--out-md' && next) { opts.outMd = next; i += 1; }
    else if (a === '--out-html' && next) { opts.outHtml = next; i += 1; }
    else if (a === '--out-json' && next) { opts.outJson = next; i += 1; }
    else if (a === '--title' && next) { opts.title = next; i += 1; }
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  let report;

  if (opts.manifest) {
    const manifestPath = path.resolve(opts.manifest);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const runs = [];
    for (const item of manifest.runs || []) {
      const tracePath = path.isAbsolute(item.trace) ? item.trace : path.resolve(path.dirname(manifestPath), item.trace);
      const ir = loadTrace(tracePath, {
        harness: item.harness || 'auto',
        goldFiles: item.goldFiles || [],
        dshSessionsRoot: item.dshSessionsRoot,
      });
      runs.push(analyzeTrace(ir, {
        id: item.taskId || item.id,
        tier: item.tier,
        arm: item.arm,
        label: item.label || item.arm,
        goldFiles: item.goldFiles || [],
        requiredConstraints: item.requiredConstraints || [],
        hiddenPass: item.hiddenPass || null,
      }));
    }
    report = compareRuns(runs, { title: opts.title || manifest.title });
  } else if (opts.trace) {
    const ir = loadTrace(opts.trace, { harness: opts.harness, goldFiles: opts.goldFiles || [] });
    const analyzed = analyzeTrace(ir, {
      id: path.basename(opts.trace),
      arm: 'single',
      goldFiles: opts.goldFiles || [],
    });
    report = compareRuns([analyzed], { title: opts.title || `Trace Analysis — ${path.basename(opts.trace)}` });
  } else {
    process.stderr.write(
      'Usage:\n  node bench/analyze.mjs --trace <path> [--harness auto|dsh|claude|codex] [--gold-files a,b]\n  node bench/analyze.mjs --manifest <compare.json> [--out-md <file>] [--out-html <file>] [--out-json <file>]\n',
    );
    process.exit(1);
  }

  const md = formatMarkdownReport(report);
  if (opts.outMd) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outMd)), { recursive: true });
    fs.writeFileSync(opts.outMd, md, 'utf8');
  }
  if (opts.outJson) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outJson)), { recursive: true });
    fs.writeFileSync(opts.outJson, JSON.stringify(report, null, 2), 'utf8');
  }
  if (opts.outHtml) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outHtml)), { recursive: true });
    fs.writeFileSync(opts.outHtml, renderComparisonHtml(report), 'utf8');
  }
  if (!opts.outMd && !opts.outJson && !opts.outHtml) {
    process.stdout.write(`${md}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
