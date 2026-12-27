function escapeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function renderComparisonHtml(report) {
  const title = report?.title || 'Agent Lavatory — Harness Lifecycle & Token Economics Report';
  const payload = escapeJsonForScript(report);

  return `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title.replace(/</g, '&lt;')}</title>
<style>
  :root {
    --bg: #0f1117;
    --panel: #171a24;
    --panel-2: #1f2433;
    --border: #2c3347;
    --text: #e6ebf5;
    --muted: #8e9bb5;
    --bare: #64748b;
    --naive: #f59e0b;
    --lav: #10b981;
    --hit: #10b981;
    --backtrack: #ef4444;
    --orient: #38bdf8;
    --search: #818cf8;
    --read: #22d3ee;
    --mutate: #f97316;
    --verify: #a855f7;
    --wasted: #f43f5e;
  }
  [data-theme="light"] {
    --bg: #f6f8fb;
    --panel: #ffffff;
    --panel-2: #eef2f7;
    --border: #d5dce6;
    --text: #111827;
    --muted: #4b5563;
    --bare: #475569;
    --naive: #d97706;
    --lav: #059669;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.45;
  }
  .wrap { max-width: 1320px; margin: 0 auto; padding: 20px; }
  header {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 12px; border-bottom: 1px solid var(--border); padding-bottom: 14px; margin-bottom: 18px;
  }
  h1 { font-size: 20px; margin: 0; }
  .sub { color: var(--muted); font-size: 13px; margin-top: 4px; }
  button {
    background: var(--panel); color: var(--text); border: 1px solid var(--border);
    border-radius: 6px; padding: 6px 12px; cursor: pointer; font-size: 13px;
  }
  button.active { border-color: var(--lav); background: var(--panel-2); font-weight: 600; }
  .tabs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
  .kpi-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: 12px; margin-bottom: 18px;
  }
  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px;
  }
  .card h3 { margin: 0 0 8px 0; font-size: 14px; display: flex; justify-content: space-between; align-items: center; }
  .arm-badge {
    font-size: 11px; padding: 2px 8px; border-radius: 999px; color: #fff; font-weight: 600;
  }
  .arm-bare { background: var(--bare); }
  .arm-naive-agents { background: var(--naive); }
  .arm-lavatory { background: var(--lav); }
  .metric-row { display: flex; justify-content: space-between; font-size: 12.5px; padding: 3px 0; border-bottom: 1px dashed var(--border); }
  .metric-row:last-child { border-bottom: none; }
  .metric-label { color: var(--muted); }
  .metric-val { font-variant-numeric: tabular-nums; font-weight: 600; }
  .good { color: #10b981; }
  .warn { color: #f59e0b; }
  .bad { color: #ef4444; }
  .guardrails { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .pill {
    font-size: 11px; padding: 2px 7px; border-radius: 999px;
    border: 1px solid var(--border); background: var(--panel-2);
  }
  .pill.ok { border-color: #10b981; color: #10b981; }
  .pill.fail { border-color: #ef4444; color: #ef4444; }
  .chart-wrap { margin-bottom: 18px; }
  svg { width: 100%; height: auto; display: block; }
  .legend { display: flex; gap: 14px; font-size: 12px; color: var(--muted); margin-bottom: 8px; flex-wrap: wrap; }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 5px; vertical-align: middle; }
  .timeline-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
    gap: 12px;
  }
  .step-row {
    display: grid; grid-template-columns: 44px 58px 1fr; gap: 8px;
    align-items: start; font-size: 12px; padding: 6px 0; border-bottom: 1px solid var(--border);
  }
  .step-num { color: var(--muted); font-variant-numeric: tabular-nums; }
  .phase-tag {
    font-size: 10px; text-align: center; padding: 2px 4px; border-radius: 4px;
    background: var(--panel-2); color: var(--muted); font-weight: 600;
  }
  .phase-P2 { background: rgba(249, 115, 22, 0.18); color: #fb923c; }
  .phase-P3 { background: rgba(168, 85, 247, 0.18); color: #c084fc; }
  .badge {
    display: inline-block; font-size: 10.5px; padding: 1px 6px; margin: 1px 4px 1px 0;
    border-radius: 4px; background: var(--panel-2); border: 1px solid var(--border);
  }
  .b-lavatory-hit { border-color: #10b981; color: #10b981; }
  .b-backtrack { border-color: #ef4444; color: #ef4444; font-weight: 600; }
  .b-target-read { border-color: #22d3ee; color: #22d3ee; }
  .b-wasted-read { border-color: #f43f5e; color: #f43f5e; }
  .b-orient { border-color: #38bdf8; color: #38bdf8; }
  .b-mutate { border-color: #f97316; color: #f97316; }
  .b-verify { border-color: #a855f7; color: #a855f7; }
  .b-search { border-color: #818cf8; color: #818cf8; }
  .b-web { border-color: #ef4444; background: rgba(239, 68, 68, 0.15); color: #ef4444; }
  .step-targets { color: var(--muted); font-size: 11px; margin-top: 2px; word-break: break-all; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1 id="report-title"></h1>
      <div class="sub" id="report-meta"></div>
    </div>
    <button id="theme-toggle" type="button">Toggle Theme</button>
  </header>
  <div class="tabs" id="task-tabs"></div>
  <div class="kpi-grid" id="kpi-grid"></div>
  <div class="card chart-wrap">
    <h3>Context Curve &amp; Prefix Replay AUC (ctxSize per step)</h3>
    <div class="legend" id="chart-legend"></div>
    <svg id="auc-chart" viewBox="0 0 900 260" aria-label="Context size per step chart"></svg>
  </div>
  <div class="timeline-grid" id="timeline-grid"></div>
</div>
<script>
const REPORT = ${payload};

function fmtNum(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return 'n/a';
  return Number(n).toLocaleString('en-US');
}
function fmtPct(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return 'n/a';
  return (Number(n) * 100).toFixed(1) + '%';
}
function fmtDelta(val, base) {
  if (val === null || val === undefined || base === null || base === undefined || base === 0) return '';
  const pct = ((val - base) / base) * 100;
  const sign = pct > 0 ? '+' : '';
  return ' (' + sign + pct.toFixed(1) + '%)';
}
function armColor(arm) {
  if (arm === 'lavatory') return '#10b981';
  if (arm === 'naive-agents') return '#f59e0b';
  return '#64748b';
}
function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

document.getElementById('report-title').textContent = REPORT.title || 'Agent Lavatory Benchmark Report';
document.getElementById('report-meta').textContent =
  'IR v' + (REPORT.irVersion || '1.0') + ' · Generated ' + (REPORT.generatedAt || '') +
  ' · ' + (REPORT.tasks ? REPORT.tasks.length : 0) + ' task(s)';

document.getElementById('theme-toggle').addEventListener('click', function () {
  const root = document.documentElement;
  root.setAttribute('data-theme', root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
});

let activeTaskId = REPORT.tasks && REPORT.tasks.length > 0 ? REPORT.tasks[0].taskId : null;

function renderTabs() {
  const wrap = document.getElementById('task-tabs');
  wrap.innerHTML = '';
  for (const t of (REPORT.tasks || [])) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = t.taskId + (t.tier ? ' [' + t.tier + ']' : '');
    if (t.taskId === activeTaskId) btn.classList.add('active');
    btn.addEventListener('click', function () {
      activeTaskId = t.taskId;
      renderAll();
    });
    wrap.appendChild(btn);
  }
}

function renderKpis(task) {
  const grid = document.getElementById('kpi-grid');
  grid.innerHTML = '';
  const runs = task.runs || [];
  const bare = runs.find(function (r) { return r.arm === 'bare'; }) || null;
  for (const r of runs) {
    const m = r.metrics || {};
    const h = r.hygiene || {};
    const card = document.createElement('div');
    card.className = 'card';
    const dStep = bare && r !== bare ? fmtDelta(m.stepsTotal, bare.metrics.stepsTotal) : '';
    const dP1 = bare && r !== bare ? fmtDelta(m.p1TotalTokens, bare.metrics.p1TotalTokens) : '';
    const dAuc = bare && r !== bare ? fmtDelta(m.prefixReplayAUC, bare.metrics.prefixReplayAUC) : '';
    const dTot = bare && r !== bare ? fmtDelta(m.totalTokens, bare.metrics.totalTokens) : '';
    const rows = [
      ['Harness / Model', esc((r.harness || '?') + ' / ' + (r.model || 'n/a'))],
      ['Steps (P1/P2/P3)', fmtNum(m.stepsTotal) + ' (' + m.stepsP1 + '/' + m.stepsP2 + '/' + m.stepsP3 + ')' + dStep],
      ['First Target / First Edit', fmtNum(m.stepsToFirstTarget) + ' / ' + (m.stepsToFirstEdit ?? 'loc-only')],
      ['Blind Orient (P1)', fmtNum(m.blindOrientCallsP1)],
      ['Read Precision (files/bytes)', fmtPct(m.readPrecisionFiles) + ' / ' + fmtPct(m.readPrecisionBytes)],
      ['Mid-Edit Backtracks', fmtNum(m.midEditBacktracks)],
      ['P1 Exploration Tokens', fmtNum(m.p1TotalTokens) + dP1],
      ['Prefix Replay AUC', fmtNum(m.prefixReplayAUC) + dAuc],
      ['Total Tokens / Peak Ctx', fmtNum(m.totalTokens) + dTot + ' / ' + fmtNum(m.peakCtx)],
      ['Cache Hit Rate', fmtPct(m.cacheHitRate)],
    ];
    if (m.coupledConstraintRecall !== null && m.coupledConstraintRecall !== undefined) {
      rows.push(['Constraint Recall', fmtPct(m.coupledConstraintRecall)]);
    }
    const pills = [
      '<span class="pill ' + (h.webCallsCount === 0 ? 'ok' : 'fail') + '">web=' + (h.webCallsCount ?? 0) + '</span>',
      '<span class="pill ' + (h.strayMdWrites === 0 ? 'ok' : 'fail') + '">strayMd=' + (h.strayMdWrites ?? 0) + '</span>',
      '<span class="pill ' + (!h.touchedInternal ? 'ok' : 'fail') + '">.internal=' + (h.touchedInternal ? 'YES' : '0') + '</span>',
      h.readHandoffStep1 ? '<span class="pill ok">HANDOFF@S1</span>' : '',
      h.twoCallSplitCount > 0 ? '<span class="pill fail">2-call-split=' + h.twoCallSplitCount + '</span>' : '',
    ].filter(Boolean).join('');
    card.innerHTML =
      '<h3><span>' + esc(r.label || r.arm) + '</span><span class="arm-badge arm-' + esc(r.arm) + '">' + esc(r.arm) + '</span></h3>' +
      rows.map(function (kv) {
        return '<div class="metric-row"><span class="metric-label">' + kv[0] + '</span><span class="metric-val">' + kv[1] + '</span></div>';
      }).join('') +
      '<div class="guardrails">' + pills + '</div>';
    grid.appendChild(card);
  }
}

function renderChart(task) {
  const svg = document.getElementById('auc-chart');
  const legend = document.getElementById('chart-legend');
  const runs = (task.runs || []).filter(function (r) {
    return (r.stepSeries || []).some(function (p) { return p.ctxSize > 0; });
  });
  legend.innerHTML = runs.map(function (r) {
    return '<span><span class="dot" style="background:' + armColor(r.arm) + '"></span>' +
      esc(r.label || r.arm) + ' (AUC=' + fmtNum(r.metrics.prefixReplayAUC) + ')</span>';
  }).join('');
  if (runs.length === 0) {
    svg.innerHTML = '<text x="450" y="130" text-anchor="middle" fill="#8e9bb5" font-size="14">No token usage data available for this task</text>';
    return;
  }
  const W = 900, H = 260, padL = 64, padR = 20, padT = 16, padB = 34;
  const maxStep = Math.max.apply(null, runs.map(function (r) { return r.stepSeries.length; }));
  const maxCtx = Math.max.apply(null, runs.map(function (r) {
    return Math.max.apply(null, r.stepSeries.map(function (p) { return p.ctxSize || 0; }));
  }));
  const sx = function (s) { return maxStep <= 1 ? padL : padL + ((s - 1) / (maxStep - 1)) * (W - padL - padR); };
  const sy = function (c) { return maxCtx <= 0 ? (H - padB) : padT + (1 - (c / maxCtx)) * (H - padT - padB); };
  let out = '';
  for (let i = 0; i <= 4; i++) {
    const val = Math.round((maxCtx / 4) * i);
    const y = sy(val);
    out += '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="rgba(142,155,181,0.2)" stroke-dasharray="4 4"/>';
    out += '<text x="' + (padL - 8) + '" y="' + (y + 4) + '" text-anchor="end" fill="#8e9bb5" font-size="11">' + Math.round(val / 1000) + 'k</text>';
  }
  for (const r of runs) {
    const color = armColor(r.arm);
    const pts = r.stepSeries.filter(function (p) { return p.ctxSize > 0; })
      .map(function (p) { return sx(p.step).toFixed(1) + ',' + sy(p.ctxSize).toFixed(1); });
    if (pts.length > 0) {
      const first = r.stepSeries.find(function (p) { return p.ctxSize > 0; });
      const last = r.stepSeries[r.stepSeries.length - 1];
      const areaPts = pts.join(' ') + ' ' + sx(last.step).toFixed(1) + ',' + (H - padB) + ' ' + sx(first.step).toFixed(1) + ',' + (H - padB);
      out += '<polygon points="' + areaPts + '" fill="' + color + '" fill-opacity="0.09"/>';
      out += '<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + color + '" stroke-width="2.4"/>';
    }
  }
  out += '<text x="' + (W / 2) + '" y="' + (H - 8) + '" text-anchor="middle" fill="#8e9bb5" font-size="11">Step (1 .. ' + maxStep + ')</text>';
  svg.innerHTML = out;
}

function renderTimelines(task) {
  const wrap = document.getElementById('timeline-grid');
  wrap.innerHTML = '';
  for (const r of (task.runs || [])) {
    const card = document.createElement('div');
    card.className = 'card';
    const rows = (r.timeline || []).map(function (s) {
      const badges = (s.badges || []).map(function (b) {
        return '<span class="badge b-' + esc(b) + '">' + esc(b) + '</span>';
      }).join('');
      const targets = (s.targets || []).slice(0, 4).map(esc).join(', ');
      const ctxLabel = s.ctxSize ? (' · ' + Math.round(s.ctxSize / 1000) + 'k') : '';
      return '<div class="step-row">' +
        '<div class="step-num">S' + s.step + '</div>' +
        '<div class="phase-tag phase-' + esc(s.phase) + '">' + esc(s.phase) + '</div>' +
        '<div><div>' + badges + '<span style="color:var(--muted);font-size:11px">' + esc(ctxLabel) + '</span></div>' +
        (targets ? '<div class="step-targets">' + targets + '</div>' : '') +
        '</div></div>';
    }).join('');
    card.innerHTML =
      '<h3><span>' + esc(r.label || r.arm) + ' Timeline</span><span class="arm-badge arm-' + esc(r.arm) + '">' + esc(r.arm) + '</span></h3>' +
      rows;
    wrap.appendChild(card);
  }
}

function renderAll() {
  renderTabs();
  const task = (REPORT.tasks || []).find(function (t) { return t.taskId === activeTaskId; });
  if (!task) return;
  renderKpis(task);
  renderChart(task);
  renderTimelines(task);
}

renderAll();
</script>
</body>
</html>`;
}
