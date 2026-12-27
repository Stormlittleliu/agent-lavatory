#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadTrace } from '../adapters/index.mjs';
import { analyzeTrace } from '../analyze.mjs';
import { IR_VERSION } from '../lib/ir.mjs';
import { renderMatrixHtml } from '../render-matrix-html.mjs';
import { isVerificationInvalid } from './verifier.mjs';

const DEFAULT_PRICING = {
  uncachedInput: 0.28,
  cacheRead: 0.028,
  cacheWrite: 0.28,
  output: 0.42,
};

export function estimateCostUSD(metrics, pricing = DEFAULT_PRICING) {
  if (!metrics) return 0;
  const p = { ...DEFAULT_PRICING, ...(pricing || {}) };
  const cost =
    ((metrics.totalUncachedInput || 0) / 1e6) * p.uncachedInput +
    ((metrics.totalCacheRead || 0) / 1e6) * p.cacheRead +
    ((metrics.totalCacheWrite || 0) / 1e6) * p.cacheWrite +
    ((metrics.totalOutput || 0) / 1e6) * p.output;
  return Number(cost.toFixed(6));
}

const AGG_METRICS = [
  'stepsTotal',
  'stepsP1',
  'stepsToFirstTarget',
  'stepsToFirstEdit',
  'blindOrientCallsP1',
  'readPrecisionFiles',
  'readPrecisionBytes',
  'midEditBacktracks',
  'p1TotalTokens',
  'totalUncachedInput',
  'totalTokens',
  'estCostUSD',
  'peakCtx',
  'prefixReplayAUC',
  'cacheHitRate',
  'coupledConstraintRecall',
  'wallSeconds',
];

function repInfraInvalid(rep) {
  if (!rep) return true;
  if (rep.infraError) return true;
  if (rep.ok === false) return true;
  if (isVerificationInvalid(rep.verification)) return true;
  return false;
}

function repValidForStats(rep) {
  return Boolean(rep && rep.ok && rep.metrics && rep.metrics.stepsTotal > 0 && !repInfraInvalid(rep));
}

export function computeStats(values) {
  const nums = (values || []).filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) return { count: 0, median: null, min: null, max: null, mean: null };
  const mid = Math.floor(nums.length / 2);
  const median = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  const sum = nums.reduce((a, b) => a + b, 0);
  return {
    count: nums.length,
    median: Number(median.toFixed(4)),
    min: nums[0],
    max: nums[nums.length - 1],
    mean: Number((sum / nums.length).toFixed(4)),
  };
}

function pctDelta(val, base) {
  if (val === null || val === undefined || base === null || base === undefined || base === 0) return null;
  return Number((((val - base) / base) * 100).toFixed(1));
}

function computeDeltaMap(cell, refCell) {
  if (!cell || !refCell) return null;
  const out = {};
  for (const key of [
    'stepsTotal',
    'stepsP1',
    'p1TotalTokens',
    'totalUncachedInput',
    'totalTokens',
    'estCostUSD',
    'peakCtx',
    'prefixReplayAUC',
    'midEditBacktracks',
    'readPrecisionBytes',
    'readPrecisionFiles',
  ]) {
    out[key] = pctDelta(cell.medians[key], refCell.medians[key]);
  }
  return out;
}

export function aggregateMatrix(matrixInput, options = {}) {
  const runs = Array.isArray(matrixInput.runs) ? matrixInput.runs : [];
  const allowMixedSnapshots = Boolean(options.allowMixedSnapshots);
  const pricing = options.pricingUSDPerMTok || matrixInput.pricingUSDPerMTok || DEFAULT_PRICING;

  const builderMap = new Map();
  for (const b of matrixInput.builders || []) {
    builderMap.set(b.id, {
      id: b.id,
      label: b.label || b.id,
      kind: b.kind || 'unknown',
      version: b.version || null,
      buildCostUSD: b.buildCostUSD ?? 0,
      buildTokens: b.buildTokens ?? 0,
    });
  }
  const consumerMap = new Map();
  for (const c of matrixInput.consumers || []) {
    consumerMap.set(c.id, { id: c.id, label: c.label || c.id, kind: c.kind || 'unknown', version: c.version || null });
  }

  for (const r of runs) {
    if (!builderMap.has(r.builderId)) {
      builderMap.set(r.builderId, { id: r.builderId, label: r.builderId, kind: 'unknown', version: null });
    }
    if (!consumerMap.has(r.consumerId)) {
      consumerMap.set(r.consumerId, { id: r.consumerId, label: r.consumerId, kind: 'unknown', version: null });
    }
  }

  const builders = [...builderMap.values()];
  const consumers = [...consumerMap.values()];

  // Hard Column Invariance Check: every (taskId, builderId) column MUST share one exact snapshotHash
  const columnHashMap = new Map();
  for (const r of runs) {
    const colKey = `${r.taskId}::${r.builderId}`;
    const hash = r.snapshotHash ?? null;
    if (!columnHashMap.has(colKey)) {
      columnHashMap.set(colKey, hash);
    } else if (!allowMixedSnapshots && columnHashMap.get(colKey) !== hash) {
      const err = new Error(
        `COLUMN_SNAPSHOT_MISMATCH for column (${r.taskId}, ${r.builderId}): expected snapshotHash=${columnHashMap.get(colKey)}, got ${hash} on consumer="${r.consumerId}" rep=${r.rep}`,
      );
      err.code = 'COLUMN_SNAPSHOT_MISMATCH';
      throw err;
    }
  }

  const byTask = new Map();
  for (const r of runs) {
    if (!byTask.has(r.taskId)) {
      byTask.set(r.taskId, {
        taskId: r.taskId,
        repo: r.repo || null,
        tier: r.tier || null,
        fixTier: r.fixTier || null,
        columnSnapshots: {},
        cellRuns: new Map(),
      });
    }
    const tEntry = byTask.get(r.taskId);
    tEntry.columnSnapshots[r.builderId] = columnHashMap.get(`${r.taskId}::${r.builderId}`);

    const cellKey = `${r.builderId}::${r.consumerId}`;
    if (!tEntry.cellRuns.has(cellKey)) {
      tEntry.cellRuns.set(cellKey, {
        builderId: r.builderId,
        consumerId: r.consumerId,
        snapshotHash: r.snapshotHash ?? null,
        reps: [],
      });
    }

    const ir = r.ir || loadTrace(r.tracePath || r.trace, {
      harness: r.harness || 'auto',
      goldFiles: r.goldFiles || [],
      dshSessionsRoot: r.dshSessionsRoot,
    });
    const analyzed = analyzeTrace(ir, {
      id: r.taskId,
      tier: r.tier,
      arm: r.consumerId === 'bare' ? 'bare' : (r.builderId === 'naive-agents-md' ? 'naive-agents' : 'lavatory'),
      label: `${r.builderId} × ${r.consumerId} #${r.rep ?? 1}`,
      goldFiles: r.goldFiles || [],
      requiredConstraints: r.requiredConstraints || [],
      hiddenPass: r.hiddenPass || null,
    });

    const repEstCost = estimateCostUSD(analyzed.metrics, pricing);
    analyzed.metrics.estCostUSD = repEstCost;
    const verification = r.verification || null;

    tEntry.cellRuns.get(cellKey).reps.push({
      rep: r.rep ?? (tEntry.cellRuns.get(cellKey).reps.length + 1),
      ok: r.ok !== undefined ? Boolean(r.ok) : true,
      snapshotHash: r.snapshotHash ?? null,
      workspaceDir: r.workspaceDir || null,
      tmpDir: r.tmpDir || null,
      dshHomeDir: r.dshHomeDir || null,
      artifactsDir: r.artifactsDir || null,
      sessionId: analyzed.sessionId,
      harness: analyzed.harness,
      model: analyzed.model,
      usageAvailable: analyzed.usageAvailable,
      wallSeconds: analyzed.wallSeconds,
      verification,
      metrics: analyzed.metrics,
      hygiene: analyzed.hygiene,
      stepSeries: analyzed.stepSeries,
      timeline: analyzed.timeline,
    });
  }

  const baselineBuilderId =
    options.baselineBuilderId ||
    (builderMap.has('none') ? 'none' : builders[0]?.id || null);
  const baselineConsumerId =
    options.baselineConsumerId ||
    (consumerMap.has('bare') ? 'bare' : consumers[0]?.id || null);

  const tasks = [];
  for (const tEntry of byTask.values()) {
    const cells = {};
    for (const [cellKey, group] of tEntry.cellRuns.entries()) {
      group.reps.sort((a, b) => a.rep - b.rep);
      const stats = {};
      const medians = {};
      // Only aggregate completed, valid reps (exclude API transport errors / S=0 dead runs from medians!)
      const validReps = group.reps.filter(repValidForStats);
      const infraInvalidReps = group.reps.filter(repInfraInvalid);
      const verificationInvalidReps = group.reps.filter((rep) => isVerificationInvalid(rep.verification));
      for (const mKey of AGG_METRICS) {
        const vals = validReps.map((rep) => (mKey === 'wallSeconds' ? rep.wallSeconds : rep.metrics[mKey]));
        stats[mKey] = computeStats(vals);
        medians[mKey] = stats[mKey].median;
      }
      const hygiene = {
        repsTotal: group.reps.length,
        completedReps: validReps.length,
        failedReps: group.reps.length - validReps.length,
        infraFailedReps: infraInvalidReps.length,
        verificationInvalidReps: verificationInvalidReps.length,
        modelFailedReps: validReps.filter((rep) => rep.verification?.status === 'failed').length,
        verifiedReps: validReps.filter((rep) => rep.verification && (rep.verification.status === 'passed' || rep.verification.status === 'failed')).length,
        resolveReps: validReps.filter((rep) => rep.verification?.status === 'passed').length,
        offlineReps: group.reps.filter((rep) => rep.hygiene.webCallsCount === 0).length,
        zeroStrayMdReps: group.reps.filter((rep) => rep.hygiene.strayMdWrites === 0).length,
        zeroInternalReps: group.reps.filter((rep) => !rep.hygiene.touchedInternal).length,
        handoffStep1Reps: group.reps.filter((rep) => rep.hygiene.readHandoffStep1).length,
        bareContaminated: group.consumerId === 'bare' && group.reps.some((rep) => rep.hygiene.usedLavCli),
      };
      cells[cellKey] = {
        cellKey,
        builderId: group.builderId,
        consumerId: group.consumerId,
        snapshotHash: group.snapshotHash,
        stats,
        medians,
        hygiene,
        reps: group.reps,
        deltas: {
          vsGlobalBaseline: null,
          vsSameColumnBare: null,
          vsSameRowNone: null,
        },
      };
    }

    const globalRef = cells[`${baselineBuilderId}::${baselineConsumerId}`] || null;
    const snapByHash = new Map();
    for (const s of Object.values(matrixInput.snapshots || {})) {
      if (s && s.snapshotHash) snapByHash.set(s.snapshotHash, s);
    }
    for (const cell of Object.values(cells)) {
      const colRef = cells[`${cell.builderId}::${baselineConsumerId}`] || null;
      const rowRef = cells[`${baselineBuilderId}::${cell.consumerId}`] || null;
      cell.deltas.vsGlobalBaseline = computeDeltaMap(cell, globalRef);
      cell.deltas.vsSameColumnBare = computeDeltaMap(cell, colRef);
      cell.deltas.vsSameRowNone = computeDeltaMap(cell, rowRef);

      const bMeta = builderMap.get(cell.builderId);
      const snapMeta = cell.snapshotHash ? snapByHash.get(cell.snapshotHash) : null;
      const buildCost = Number(snapMeta?.buildCostUSD ?? bMeta?.buildCostUSD ?? 0);
      const savedPerRun = rowRef && rowRef.medians.estCostUSD !== null && cell.medians.estCostUSD !== null
        ? rowRef.medians.estCostUSD - cell.medians.estCostUSD
        : 0;
      cell.buildCostUSD = buildCost;
      cell.breakEvenRuns = buildCost > 0 && savedPerRun > 0 ? Math.ceil(buildCost / savedPerRun) : null;
    }

    tasks.push({
      taskId: tEntry.taskId,
      repo: tEntry.repo,
      tier: tEntry.tier,
      fixTier: tEntry.fixTier,
      columnSnapshots: tEntry.columnSnapshots,
      cells,
    });
  }

  // Compute Overall (All-Tasks Aggregate Matrix) + Cumulative Amortization Ledger
  const overallCells = {};
  if (tasks.length > 0) {
    const snapCostByBuilder = new Map();
    const snapCountByBuilder = new Map();
    const seenSnapKeys = new Set();
    for (const [k, s] of Object.entries(matrixInput.snapshots || {})) {
      if (s && s.builderId) {
        const dedupKey = s.snapshotHash ? `${s.builderId}::${s.snapshotHash}` : k;
        if (seenSnapKeys.has(dedupKey)) continue;
        seenSnapKeys.add(dedupKey);
        snapCostByBuilder.set(s.builderId, (snapCostByBuilder.get(s.builderId) || 0) + Number(s.buildCostUSD || 0));
        snapCountByBuilder.set(s.builderId, (snapCountByBuilder.get(s.builderId) || 0) + 1);
      }
    }
    for (const b of builders) {
      for (const c of consumers) {
        const cellKey = `${b.id}::${c.id}`;
        const allReps = [];
        const taskMedCosts = [];
        for (const t of tasks) {
          const tc = t.cells[cellKey];
          if (!tc) continue;
          allReps.push(...tc.reps);
          if (tc.medians.estCostUSD !== null && tc.medians.estCostUSD !== undefined) {
            taskMedCosts.push(tc.medians.estCostUSD);
          }
        }
        if (allReps.length === 0) continue;
        const validReps = allReps.filter(repValidForStats);
        const infraInvalidReps = allReps.filter(repInfraInvalid);
        const verificationInvalidReps = allReps.filter((rep) => isVerificationInvalid(rep.verification));
        const stats = {};
        const medians = {};
        for (const mKey of AGG_METRICS) {
          const vals = validReps.map((rep) => (mKey === 'wallSeconds' ? rep.wallSeconds : rep.metrics[mKey]));
          stats[mKey] = computeStats(vals);
          medians[mKey] = stats[mKey].median;
        }
        const hygiene = {
          repsTotal: allReps.length,
          completedReps: validReps.length,
          failedReps: allReps.length - validReps.length,
          infraFailedReps: infraInvalidReps.length,
          verificationInvalidReps: verificationInvalidReps.length,
          modelFailedReps: validReps.filter((rep) => rep.verification?.status === 'failed').length,
          verifiedReps: validReps.filter((rep) => rep.verification && (rep.verification.status === 'passed' || rep.verification.status === 'failed')).length,
          resolveReps: validReps.filter((rep) => rep.verification?.status === 'passed').length,
          offlineReps: allReps.filter((rep) => rep.hygiene.webCallsCount === 0).length,
          zeroStrayMdReps: allReps.filter((rep) => rep.hygiene.strayMdWrites === 0).length,
          zeroInternalReps: allReps.filter((rep) => !rep.hygiene.touchedInternal).length,
          handoffStep1Reps: allReps.filter((rep) => rep.hygiene.readHandoffStep1).length,
          bareContaminated: c.id === 'bare' && allReps.some((rep) => rep.hygiene.usedLavCli),
        };
        const totalBuildCostUSD = Number((snapCostByBuilder.get(b.id) ?? Number(b.buildCostUSD || 0)).toFixed(6));
        const snapCount = Math.max(1, snapCountByBuilder.get(b.id) || 1);
        const avgBuildCostUSD = Number((totalBuildCostUSD / snapCount).toFixed(6));
        const totalRunCostUSD = Number(taskMedCosts.reduce((a, v) => a + v, 0).toFixed(6));
        overallCells[cellKey] = {
          cellKey,
          builderId: b.id,
          consumerId: c.id,
          snapshotHash: null,
          stats,
          medians,
          hygiene,
          snapshotCount: snapCountByBuilder.get(b.id) || 0,
          avgBuildCostUSD,
          totalBuildCostUSD,
          totalRunCostUSD,
          cumulativeTotalCostUSD: Number((totalBuildCostUSD + totalRunCostUSD).toFixed(6)),
          breakEvenRuns: null,
          reps: [],
          deltas: { vsGlobalBaseline: null, vsSameColumnBare: null, vsSameRowNone: null },
        };
      }
    }
    const overallGlobal = overallCells[`${baselineBuilderId}::${baselineConsumerId}`] || null;
    for (const cell of Object.values(overallCells)) {
      const colRef = overallCells[`${cell.builderId}::${baselineConsumerId}`] || null;
      const rowRef = overallCells[`${baselineBuilderId}::${cell.consumerId}`] || null;
      cell.deltas.vsGlobalBaseline = computeDeltaMap(cell, overallGlobal);
      cell.deltas.vsSameColumnBare = computeDeltaMap(cell, colRef);
      cell.deltas.vsSameRowNone = computeDeltaMap(cell, rowRef);
      const savedPerRun = overallGlobal && overallGlobal.medians.estCostUSD !== null && cell.medians.estCostUSD !== null
        ? overallGlobal.medians.estCostUSD - cell.medians.estCostUSD
        : 0;
      cell.breakEvenRuns = cell.avgBuildCostUSD > 0 && savedPerRun > 0
        ? Math.ceil(cell.avgBuildCostUSD / savedPerRun)
        : null;
    }
  }

  return {
    irVersion: IR_VERSION,
    reportType: 'matrix-2d',
    title: options.title || matrixInput.title || 'Agent Lavatory — 2D Builder × Consumer Matrix Report',
    suiteId: matrixInput.suiteId || null,
    generatedAt: new Date().toISOString(),
    baseline: { builderId: baselineBuilderId, consumerId: baselineConsumerId },
    builders,
    consumers,
    overall: Object.keys(overallCells).length > 0 ? { taskId: 'OVERALL', tier: `${tasks.length} tasks`, columnSnapshots: {}, cells: overallCells } : null,
    tasks,
  };
}

function fmtCompact(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return 'n/a';
  if (Math.abs(n) >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n * 10) / 10);
}

function fmtDeltaTag(pct) {
  if (pct === null || pct === undefined) return '';
  return ` (${pct > 0 ? '+' : ''}${pct.toFixed(1)}%)`;
}

export function formatMatrixMarkdown(report) {
  const lines = [
    `# ${report.title}`,
    '',
    `- **IR Version**: \`${report.irVersion}\``,
    `- **Generated**: \`${report.generatedAt}\``,
    `- **Baseline**: \`${report.baseline.builderId} × ${report.baseline.consumerId}\``,
    '',
  ];

  const renderSections = report.tasks && report.tasks.length > 1 && report.overall
    ? [report.overall, ...report.tasks]
    : (report.tasks || []);

  for (const task of renderSections) {
    lines.push(`## ${task.taskId}${task.tier ? ` (${task.tier})` : ''}`, '');
    const headerCols = report.builders.map((b) => {
      const h = task.columnSnapshots[b.id];
      return `${b.label}${h ? ` \`#${h.slice(0, 8)}\`` : ''}`;
    });
    lines.push(`| Consumer \\ Builder | ${headerCols.join(' | ')} |`);
    lines.push(`|---|${report.builders.map(() => '---').join('|')}|`);

    for (const c of report.consumers) {
      const rowCells = report.builders.map((b) => {
        const cell = task.cells[`${b.id}::${c.id}`];
        if (!cell) return '—';
        const m = cell.medians;
        const h = cell.hygiene;
        const d = cell.deltas.vsGlobalBaseline || {};
        if (h.completedReps === 0) {
          return `INVALID (0/${h.repsTotal} valid)<br>infra/verification failure (modelFail=${h.modelFailedReps}, invalid=${h.verificationInvalidReps})<br>web=0(${h.offlineReps}/${h.repsTotal})`;
        }
        const okTag = h.completedReps < h.repsTotal ? `ok=${h.completedReps}/${h.repsTotal} | ` : '';
        const resolveTag = h.verifiedReps > 0 ? `Pass=${h.resolveReps}/${h.verifiedReps}` : 'Pass=unverified';
        const costTag = m.estCostUSD !== null && m.estCostUSD !== undefined ? `$${m.estCostUSD.toFixed(4)}` : 'n/a';
        const beTag = cell.breakEvenRuns ? `BE=${cell.breakEvenRuns}r` : null;
        return [
          `${okTag}${resolveTag} | ${costTag}`,
          `S=${fmtCompact(m.stepsTotal)}(P1:${fmtCompact(m.stepsP1)})${fmtDeltaTag(d.stepsTotal)}`,
          `P1=${fmtCompact(m.p1TotalTokens)} | AUC=${fmtCompact(m.prefixReplayAUC)}${fmtDeltaTag(d.prefixReplayAUC)}`,
          `BT=${fmtCompact(m.midEditBacktracks)} | web=0(${h.offlineReps}/${h.repsTotal})${h.bareContaminated ? ' ⚠️CONTAM' : ''}`,
          beTag,
        ].filter(Boolean).join('<br>');
      });
      lines.push(`| **${c.label}** | ${rowCells.join(' | ')} |`);
    }
    lines.push('');

    // Column-locked comparison (Consumer effect on identical frozen memory)
    lines.push(`### Column-Locked: Pure Consumer Effect (vs \`${report.baseline.consumerId}\` in same column)`, '');
    lines.push('| Builder (snapshot) | Consumer | Δ Steps | Δ P1 Tokens | Δ Uncached In | Δ Prefix AUC | Δ Backtracks |');
    lines.push('|---|---|---:|---:|---:|---:|---:|');
    for (const b of report.builders) {
      const snap = task.columnSnapshots[b.id] ? `#${task.columnSnapshots[b.id].slice(0, 8)}` : 'n/a';
      for (const c of report.consumers) {
        const cell = task.cells[`${b.id}::${c.id}`];
        if (!cell || !cell.deltas.vsSameColumnBare) continue;
        const d = cell.deltas.vsSameColumnBare;
        lines.push(
          `| ${b.label} (\`${snap}\`) | **${c.label}** | ${d.stepsTotal ?? '—'}% | ${d.p1TotalTokens ?? '—'}% | ${d.totalUncachedInput ?? '—'}% | ${d.prefixReplayAUC ?? '—'}% | ${d.midEditBacktracks ?? '—'}% |`,
        );
      }
    }
    lines.push('');

    // Row-locked comparison (Builder effect under identical consumer)
    lines.push(`### Row-Locked: Pure Builder Effect (vs \`${report.baseline.builderId}\` in same row)`, '');
    lines.push('| Consumer | Builder | Δ Steps | Δ P1 Tokens | Δ Uncached In | Δ Prefix AUC | Δ Backtracks |');
    lines.push('|---|---|---:|---:|---:|---:|---:|');
    for (const c of report.consumers) {
      for (const b of report.builders) {
        const cell = task.cells[`${b.id}::${c.id}`];
        if (!cell || !cell.deltas.vsSameRowNone) continue;
        const d = cell.deltas.vsSameRowNone;
        lines.push(
          `| ${c.label} | **${b.label}** | ${d.stepsTotal ?? '—'}% | ${d.p1TotalTokens ?? '—'}% | ${d.totalUncachedInput ?? '—'}% | ${d.prefixReplayAUC ?? '—'}% | ${d.midEditBacktracks ?? '—'}% |`,
        );
      }
    }
    lines.push('');

    if (task.taskId === 'OVERALL') {
      lines.push('### Cumulative Cost & Amortization Ledger', '');
      lines.push('| Builder × Consumer | Build Cost ($) | Run Cost ($) | Cumulative Total ($) | Avg Build ($) | Break-Even (runs) |');
      lines.push('|---|---:|---:|---:|---:|---:|');
      for (const b of report.builders) {
        for (const c of report.consumers) {
          const cell = task.cells[`${b.id}::${c.id}`];
          if (!cell) continue;
          const be = cell.breakEvenRuns ? `${cell.breakEvenRuns}` : '—';
          lines.push(
            `| ${b.label} × ${c.label} | $${Number(cell.totalBuildCostUSD || 0).toFixed(4)} | $${Number(cell.totalRunCostUSD || 0).toFixed(4)} | $${Number(cell.cumulativeTotalCostUSD || 0).toFixed(4)} | $${Number(cell.avgBuildCostUSD || 0).toFixed(4)} | ${be} |`,
          );
        }
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--manifest' && next) { opts.manifest = next; i += 1; }
    else if (a === '--out-md' && next) { opts.outMd = next; i += 1; }
    else if (a === '--out-html' && next) { opts.outHtml = next; i += 1; }
    else if (a === '--out-json' && next) { opts.outJson = next; i += 1; }
    else if (a === '--title' && next) { opts.title = next; i += 1; }
    else if (a === '--allow-mixed-snapshots') { opts.allowMixedSnapshots = true; }
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.manifest) {
    process.stderr.write(
      'Usage: node bench/matrix/aggregate.mjs --manifest <matrix-manifest.json> [--out-md <file>] [--out-html <file>] [--out-json <file>]\n',
    );
    process.exit(1);
  }
  const manifestPath = path.resolve(opts.manifest);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const report = aggregateMatrix(manifest, {
    title: opts.title,
    allowMixedSnapshots: opts.allowMixedSnapshots,
  });

  if (opts.outMd) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outMd)), { recursive: true });
    fs.writeFileSync(opts.outMd, formatMatrixMarkdown(report), 'utf8');
  }
  if (opts.outJson) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outJson)), { recursive: true });
    fs.writeFileSync(opts.outJson, JSON.stringify(report, null, 2), 'utf8');
  }
  if (opts.outHtml) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outHtml)), { recursive: true });
    fs.writeFileSync(opts.outHtml, renderMatrixHtml(report), 'utf8');
  }
  if (!opts.outMd && !opts.outJson && !opts.outHtml) {
    process.stdout.write(`${formatMatrixMarkdown(report)}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
