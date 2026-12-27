function escapeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function renderMatrixHtml(report) {
  const title = report?.title || 'Agent Lavatory — 2D Builder × Consumer Matrix Report';
  const payload = escapeJsonForScript(report);

  return `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${String(title).replace(/</g, '&lt;')}</title>
<style>
  :root {
    --bg: #0f1117;
    --panel: #171a24;
    --panel-2: #1f2433;
    --border: #2c3347;
    --text: #e6ebf5;
    --muted: #8e9bb5;
    --good: #10b981;
    --warn: #f59e0b;
    --bad: #ef4444;
    --accent: #38bdf8;
    --rep1: #10b981;
    --rep2: #38bdf8;
    --rep3: #f59e0b;
  }
  [data-theme="light"] {
    --bg: #f6f8fb;
    --panel: #ffffff;
    --panel-2: #eef2f7;
    --border: #d5dce6;
    --text: #111827;
    --muted: #4b5563;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.45;
  }
  .wrap { max-width: 1400px; margin: 0 auto; padding: 20px; }
  header {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 12px; border-bottom: 1px solid var(--border); padding-bottom: 14px; margin-bottom: 16px;
  }
  h1 { font-size: 20px; margin: 0; }
  .sub { color: var(--muted); font-size: 13px; margin-top: 4px; }
  .controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 14px; }
  button, select {
    background: var(--panel); color: var(--text); border: 1px solid var(--border);
    border-radius: 6px; padding: 6px 12px; cursor: pointer; font-size: 13px;
  }
  button.active { border-color: var(--good); background: var(--panel-2); font-weight: 600; }
  .tabs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px; margin-bottom: 16px;
  }
  table.matrix { width: 100%; border-collapse: collapse; table-layout: fixed; }
  table.matrix th, table.matrix td {
    border: 1px solid var(--border); padding: 10px; text-align: left; vertical-align: top; font-size: 12.5px;
  }
  table.matrix th { background: var(--panel-2); }
  table.matrix td.cell-btn { cursor: pointer; transition: border-color 0.15s, background 0.15s; }
  table.matrix td.cell-btn:hover { border-color: var(--accent); }
  table.matrix td.cell-selected { outline: 2px solid var(--accent); outline-offset: -2px; }
  .hash-badge {
    display: inline-block; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10.5px; color: var(--accent); background: rgba(56,189,248,0.12);
    border: 1px solid rgba(56,189,248,0.35); border-radius: 4px; padding: 1px 5px; margin-top: 4px;
  }
  .cell-val { font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .cell-range { color: var(--muted); font-size: 11px; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .delta {
    display: inline-block; font-size: 11px; font-weight: 600; padding: 1px 6px;
    border-radius: 999px; margin-top: 4px;
  }
  .d-good { background: rgba(16,185,129,0.18); color: var(--good); }
  .d-bad { background: rgba(239,68,68,0.18); color: var(--bad); }
  .d-flat { background: rgba(142,155,181,0.18); color: var(--muted); }
  .cell-pills { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
  .pill {
    font-size: 10.5px; padding: 1px 6px; border-radius: 999px;
    border: 1px solid var(--border); background: var(--panel-2);
  }
  .pill.ok { border-color: var(--good); color: var(--good); }
  .pill.fail { border-color: var(--bad); color: var(--bad); }
  svg { width: 100%; height: auto; display: block; }
  .legend { display: flex; gap: 14px; font-size: 12px; color: var(--muted); margin-bottom: 8px; flex-wrap: wrap; }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 5px; vertical-align: middle; }
  .rep-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 12px; margin-top: 12px; }
  .rep-box { background: var(--panel-2); border: 1px solid var(--border); border-radius: 8px; padding: 10px; }
  .rep-box h4 { margin: 0 0 6px 0; font-size: 13px; display: flex; justify-content: space-between; }
  .step-row {
    display: grid; grid-template-columns: 38px 42px 1fr; gap: 6px;
    font-size: 11.5px; padding: 4px 0; border-bottom: 1px solid var(--border);
  }
  .step-row:last-child { border-bottom: none; }
  .badge {
    display: inline-block; font-size: 10px; padding: 1px 5px; margin-right: 3px;
    border-radius: 3px; border: 1px solid var(--border); background: var(--panel);
  }
  .b-lavatory-hit { border-color: #10b981; color: #10b981; }
  .b-backtrack { border-color: #ef4444; color: #ef4444; font-weight: 600; }
  .b-target-read { border-color: #22d3ee; color: #22d3ee; }
  .b-wasted-read { border-color: #f43f5e; color: #f43f5e; }
  .b-orient { border-color: #38bdf8; color: #38bdf8; }
  .b-mutate { border-color: #f97316; color: #f97316; }
  .b-verify { border-color: #a855f7; color: #a855f7; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1 id="title"></h1>
      <div class="sub" id="meta"></div>
    </div>
    <button id="theme-toggle" type="button">Toggle Theme</button>
  </header>
  <div class="tabs" id="task-tabs"></div>
  <div class="controls">
    <label>Metric:
      <select id="metric-select">
        <option value="prefixReplayAUC">Prefix Replay AUC (lower is better)</option>
        <option value="estCostUSD">Est Cost USD (lower is better)</option>
        <option value="p1TotalTokens">P1 Exploration Tokens (lower is better)</option>
        <option value="stepsTotal">Total Steps (lower is better)</option>
        <option value="totalUncachedInput">Total Uncached Input (lower is better)</option>
        <option value="midEditBacktracks">Mid-Edit Backtracks (lower is better)</option>
        <option value="readPrecisionBytes">Read Precision Bytes (higher is better)</option>
        <option value="peakCtx">Peak Context (lower is better)</option>
      </select>
    </label>
    <label>Delta Reference:
      <select id="delta-select">
        <option value="vsGlobalBaseline">vs Global Baseline</option>
        <option value="vsSameColumnBare">Lock Column (Consumer Effect)</option>
        <option value="vsSameRowNone">Lock Row (Builder Effect)</option>
      </select>
    </label>
  </div>
  <div class="card">
    <table class="matrix" id="matrix-table"></table>
  </div>
  <div class="card" id="inspector-card">
    <h3 id="inspector-title" style="margin:0 0 8px 0;">Select a cell to inspect parallel replicates</h3>
    <div class="legend" id="rep-legend"></div>
    <svg id="rep-chart" viewBox="0 0 900 220" aria-label="Replicate context curves"></svg>
    <div class="rep-grid" id="rep-grid"></div>
  </div>
</div>
<script>
const REPORT = ${payload};
const HIGHER_IS_BETTER = { readPrecisionBytes: true, readPrecisionFiles: true, cacheHitRate: true, coupledConstraintRecall: true };
const REP_COLORS = ['#10b981', '#38bdf8', '#f59e0b', '#a855f7'];

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function fmt(val, metric) {
  if (val === null || val === undefined || Number.isNaN(val)) return 'n/a';
  if (metric === 'estCostUSD') return '$' + Number(val).toFixed(4);
  if (HIGHER_IS_BETTER[metric]) return (Number(val) * 100).toFixed(1) + '%';
  return Number(val).toLocaleString('en-US', { maximumFractionDigits: 1 });
}

document.getElementById('title').textContent = REPORT.title || '2D Matrix Report';
document.getElementById('meta').textContent =
  'IR v' + (REPORT.irVersion || '1.0') + ' · Generated ' + (REPORT.generatedAt || '') +
  ' · Baseline: ' + (REPORT.baseline ? (REPORT.baseline.builderId + ' × ' + REPORT.baseline.consumerId) : 'n/a');

document.getElementById('theme-toggle').addEventListener('click', function () {
  const root = document.documentElement;
  root.setAttribute('data-theme', root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
});

function allSections() {
  if (REPORT.tasks && REPORT.tasks.length > 1 && REPORT.overall) {
    return [REPORT.overall].concat(REPORT.tasks);
  }
  return REPORT.tasks || [];
}

let activeTaskId = allSections()[0] ? allSections()[0].taskId : null;
let activeCellKey = null;

function getTask() {
  return allSections().find(function (t) { return t.taskId === activeTaskId; }) || null;
}

function renderTabs() {
  const el = document.getElementById('task-tabs');
  el.innerHTML = '';
  for (const t of allSections()) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = t.taskId + (t.tier ? ' [' + t.tier + ']' : '');
    if (t.taskId === activeTaskId) btn.classList.add('active');
    btn.addEventListener('click', function () {
      activeTaskId = t.taskId;
      activeCellKey = null;
      renderAll();
    });
    el.appendChild(btn);
  }
}

function renderMatrix() {
  const task = getTask();
  const table = document.getElementById('matrix-table');
  if (!task) { table.innerHTML = ''; return; }
  const metric = document.getElementById('metric-select').value;
  const deltaMode = document.getElementById('delta-select').value;
  const higherBetter = Boolean(HIGHER_IS_BETTER[metric]);

  let html = '<thead><tr><th style="width:180px">Consumer \\\\ Builder</th>';
  for (const b of REPORT.builders) {
    const snap = task.columnSnapshots && task.columnSnapshots[b.id];
    html += '<th><div>' + esc(b.label) + '</div>' +
      (snap ? '<span class="hash-badge">#' + esc(snap.slice(0, 8)) + '</span>' : '<span class="hash-badge">no-hash</span>') +
      '</th>';
  }
  html += '</tr></thead><tbody>';

  for (const c of REPORT.consumers) {
    html += '<tr><th>' + esc(c.label) + '</th>';
    for (const b of REPORT.builders) {
      const cellKey = b.id + '::' + c.id;
      const cell = task.cells[cellKey];
      if (!cell) {
        html += '<td style="color:var(--muted)">—</td>';
        continue;
      }
      if (!activeCellKey) activeCellKey = cellKey;
      const st = cell.stats[metric] || {};
      const dMap = cell.deltas[deltaMode] || {};
      const dVal = dMap[metric];
      let dClass = 'd-flat';
      let dText = '';
      if (dVal !== null && dVal !== undefined) {
        const isGood = higherBetter ? dVal > 0 : dVal < 0;
        const isBad = higherBetter ? dVal < 0 : dVal > 0;
        dClass = isGood ? 'd-good' : (isBad ? 'd-bad' : 'd-flat');
        dText = (dVal > 0 ? '+' : '') + dVal.toFixed(1) + '%';
      }
      const bgTint = dClass === 'd-good'
        ? 'rgba(16,185,129,0.08)'
        : (dClass === 'd-bad' ? 'rgba(239,68,68,0.08)' : 'transparent');
      const sel = cellKey === activeCellKey ? ' cell-selected' : '';
      const h = cell.hygiene;
      if (h.completedReps === 0) {
        html += '<td class="cell-btn' + sel + '" data-cell="' + esc(cellKey) + '" style="background:rgba(239,68,68,0.08)">' +
          '<div class="cell-val" style="color:var(--bad)">INVALID</div>' +
          '<div class="cell-range">0/' + h.repsTotal + ' ok (API/timeout)</div>' +
          '<div class="cell-pills">' +
            '<span class="pill ' + (h.offlineReps === h.repsTotal ? 'ok' : 'fail') + '">web=0 ' + h.offlineReps + '/' + h.repsTotal + '</span>' +
          '</div>' +
        '</td>';
        continue;
      }
      html += '<td class="cell-btn' + sel + '" data-cell="' + esc(cellKey) + '" style="background:' + bgTint + '">' +
        '<div class="cell-val">' + fmt(st.median, metric) + '</div>' +
        '<div class="cell-range">min ' + fmt(st.min, metric) + ' · max ' + fmt(st.max, metric) + '</div>' +
        (dText ? '<span class="delta ' + dClass + '">' + esc(dText) + '</span>' : '') +
        '<div class="cell-pills">' +
          (h.verifiedReps > 0 ? '<span class="pill ' + (h.resolveReps === h.verifiedReps ? 'ok' : 'fail') + '">Pass ' + h.resolveReps + '/' + h.verifiedReps + '</span>' : '') +
          '<span class="pill ' + (h.offlineReps === h.repsTotal ? 'ok' : 'fail') + '">web=0 ' + h.offlineReps + '/' + h.repsTotal + '</span>' +
          '<span class="pill ' + (h.zeroStrayMdReps === h.repsTotal ? 'ok' : 'fail') + '">md=0 ' + h.zeroStrayMdReps + '/' + h.repsTotal + '</span>' +
          (h.handoffStep1Reps > 0 ? '<span class="pill ok">H@S1 ' + h.handoffStep1Reps + '/' + h.repsTotal + '</span>' : '') +
          (h.bareContaminated ? '<span class="pill fail">CONTAM</span>' : '') +
          (cell.breakEvenRuns ? '<span class="pill ok">BE=' + cell.breakEvenRuns + 'r</span>' : '') +
        '</div>' +
      '</td>';
    }
    html += '</tr>';
  }
  html += '</tbody>';
  table.innerHTML = html;

  table.querySelectorAll('td.cell-btn').forEach(function (td) {
    td.addEventListener('click', function () {
      activeCellKey = td.getAttribute('data-cell');
      renderMatrix();
      renderInspector();
    });
  });
}

function renderInspector() {
  const task = getTask();
  const titleEl = document.getElementById('inspector-title');
  const legendEl = document.getElementById('rep-legend');
  const svg = document.getElementById('rep-chart');
  const grid = document.getElementById('rep-grid');
  if (!task || !activeCellKey || !task.cells[activeCellKey]) {
    titleEl.textContent = 'Select a cell to inspect parallel replicates';
    legendEl.innerHTML = '';
    svg.innerHTML = '';
    grid.innerHTML = '';
    return;
  }
  const cell = task.cells[activeCellKey];
  titleEl.textContent = 'Cell Inspector: ' + cell.builderId + ' × ' + cell.consumerId +
    (cell.snapshotHash ? ' (snapshot #' + cell.snapshotHash.slice(0, 8) + ')' : '');

  const reps = cell.reps || [];
  legendEl.innerHTML = reps.map(function (r, idx) {
    const col = REP_COLORS[idx % REP_COLORS.length];
    return '<span><span class="dot" style="background:' + col + '"></span>rep-' + r.rep +
      ' (Steps=' + r.metrics.stepsTotal + ', AUC=' + fmt(r.metrics.prefixReplayAUC, 'prefixReplayAUC') + ')</span>';
  }).join('');

  const withCtx = reps.filter(function (r) {
    return (r.stepSeries || []).some(function (p) { return p.ctxSize > 0; });
  });
  if (withCtx.length === 0) {
    svg.innerHTML = '<text x="450" y="110" text-anchor="middle" fill="#8e9bb5" font-size="13">No token usage data in replicates</text>';
  } else {
    const W = 900, H = 220, padL = 56, padR = 16, padT = 14, padB = 28;
    const maxStep = Math.max.apply(null, withCtx.map(function (r) { return r.stepSeries.length; }));
    const maxCtx = Math.max.apply(null, withCtx.map(function (r) {
      return Math.max.apply(null, r.stepSeries.map(function (p) { return p.ctxSize || 0; }));
    }));
    const sx = function (s) { return maxStep <= 1 ? padL : padL + ((s - 1) / (maxStep - 1)) * (W - padL - padR); };
    const sy = function (c) { return maxCtx <= 0 ? H - padB : padT + (1 - c / maxCtx) * (H - padT - padB); };
    let out = '';
    for (let i = 0; i <= 4; i++) {
      const val = Math.round((maxCtx / 4) * i);
      const y = sy(val);
      out += '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="rgba(142,155,181,0.2)" stroke-dasharray="4 4"/>';
      out += '<text x="' + (padL - 6) + '" y="' + (y + 4) + '" text-anchor="end" fill="#8e9bb5" font-size="10.5">' + Math.round(val / 1000) + 'k</text>';
    }
    reps.forEach(function (r, idx) {
      const col = REP_COLORS[idx % REP_COLORS.length];
      const pts = (r.stepSeries || []).filter(function (p) { return p.ctxSize > 0; })
        .map(function (p) { return sx(p.step).toFixed(1) + ',' + sy(p.ctxSize).toFixed(1); });
      if (pts.length > 0) {
        out += '<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + col + '" stroke-width="2.2"/>';
      }
    });
    svg.innerHTML = out;
  }

  grid.innerHTML = reps.map(function (r) {
    const rows = (r.timeline || []).slice(0, 30).map(function (s) {
      const badges = (s.badges || []).map(function (b) {
        return '<span class="badge b-' + esc(b) + '">' + esc(b) + '</span>';
      }).join('');
      return '<div class="step-row"><div>S' + s.step + '</div><div style="color:var(--muted)">' + esc(s.phase) + '</div><div>' + badges + '</div></div>';
    }).join('');
    return '<div class="rep-box"><h4><span>rep-' + r.rep + '</span><span style="color:var(--muted);font-weight:400">' +
      esc((r.harness || '?') + ' · ' + (r.sessionId ? r.sessionId.slice(0, 12) : 'no-session')) + '</span></h4>' +
      rows + '</div>';
  }).join('');
}

function renderAll() {
  renderTabs();
  renderMatrix();
  renderInspector();
}

document.getElementById('metric-select').addEventListener('change', renderMatrix);
document.getElementById('delta-select').addEventListener('change', renderMatrix);
renderAll();
</script>
</body>
</html>`;
}
