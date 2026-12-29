#!/usr/bin/env node
import { summarizeCards } from './show-insights.mjs';

const SHOW_HELP = [
  'lavatory — Agent Lavatory (show)',
  '',
  '用法: lavatory show [--workspace <dir>] [--json | --html | --open]',
  '',
  '说明:',
  '  只读查看当前工作区的焦点、统计、复核证据和有效卡片列表。',
  '  报告包含 .lavatory 中的私有卡片摘要，请勿公开分享或提交。',
  '  默认输出中文终端摘要；--json 输出结构化 JSON；--html 输出中文 HTML 报告；--open 在本地浏览器中打开 HTML 报告。',
  '',
  '参数:',
  '  --workspace <dir>  指定工作区目录（也可写成 --workspace=<dir>，或放在 show 之前）',
  '  --json             输出 JSON（仅 stdout；错误返回结构化 JSON，退出码非 0）',
  '  --html             输出 HTML（仅 stdout）',
  '  --open             生成私有临时 HTML 报告并在本地默认浏览器中打开（与 --json / --html 互斥）',
  '  --help             显示本帮助',
  '',
  '示例:',
  '  lavatory show',
  '  lavatory show --workspace . --json',
  '  lavatory show --workspace . --html',
  '  lavatory show --workspace . --open',
  '  lavatory --workspace . show --json',
].join('\n');

export function escapeControls(value) {
  const text = value === null || value === undefined ? '' : String(value);
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09) out += '\\t';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x0d) out += '\\r';
    else if (code === 0x08) out += '\\b';
    else if (code === 0x0c) out += '\\f';
    else if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
    } else {
      out += text[i];
    }
  }
  return out;
}

function safeText(value, fallback = '-') {
  if (value === null || value === undefined || value === '') return fallback;
  return escapeControls(value);
}

function safeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : safeText(value, '0');
}

function versionWithPrefix(value) {
  const text = safeText(value);
  return /^[vV]/.test(text) ? text : `v${text}`;
}

function invalidInput(message) {
  return { ok: false, code: 'INVALID_INPUT', error: message };
}

function parseShowArgs(args) {
  const options = { workspace: undefined, json: false, html: false, open: false, help: false };
  let workspaceSet = false;
  let error = null;
  const seen = new Set();
  const failOnce = (message) => {
    if (!error) error = invalidInput(message);
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--workspace') {
      if (seen.has('workspace')) {
        failOnce('参数 --workspace 重复（duplicate option）。');
      } else {
        seen.add('workspace');
      }
      const next = args[i + 1];
      if (next === undefined || next.startsWith('-')) {
        failOnce('参数 --workspace 缺少路径值（missing value）。');
        continue;
      }
      i += 1;
      if (next.length === 0) {
        failOnce('参数 --workspace 缺少路径值（missing value）。');
        continue;
      }
      if (!workspaceSet) {
        workspaceSet = true;
        options.workspace = next;
      }
      continue;
    }
    if (token.startsWith('--workspace=')) {
      if (seen.has('workspace')) {
        failOnce('参数 --workspace 重复（duplicate option）。');
      } else {
        seen.add('workspace');
      }
      const value = token.slice('--workspace='.length);
      if (value.length === 0) {
        failOnce('参数 --workspace 缺少路径值（missing value）。');
      } else if (!workspaceSet) {
        workspaceSet = true;
        options.workspace = value;
      }
      continue;
    }
    if (token === '--json') {
      if (seen.has('json')) {
        failOnce('参数 --json 重复（duplicate option）。');
      } else {
        seen.add('json');
        options.json = true;
      }
      continue;
    }
    if (token.startsWith('--json=')) {
      failOnce('参数 --json 不接受值（unexpected value）。');
      continue;
    }
    if (token === '--html') {
      if (seen.has('html')) {
        failOnce('参数 --html 重复（duplicate option）。');
      } else {
        seen.add('html');
        options.html = true;
      }
      continue;
    }
    if (token.startsWith('--html=')) {
      failOnce('参数 --html 不接受值（unexpected value）。');
      continue;
    }
    if (token === '--open') {
      if (seen.has('open')) {
        failOnce('参数 --open 重复（duplicate option）。');
      } else {
        seen.add('open');
        options.open = true;
      }
      continue;
    }
    if (token.startsWith('--open=')) {
      failOnce('参数 --open 不接受值（unexpected value）。');
      continue;
    }
    if (token === '--help' || token === '-h') {
      if (seen.has('help')) {
        failOnce('参数 --help 重复（duplicate option）。');
      } else {
        seen.add('help');
        options.help = true;
      }
      continue;
    }
    failOnce(`未知参数 "${escapeControls(token)}"（unknown option）。`);
  }

  if (!error) {
    if (options.json && options.html) {
      error = invalidInput('参数 --json 与 --html 互斥（mutually exclusive）。');
    } else if (options.json && options.open) {
      error = invalidInput('参数 --json 与 --open 互斥（mutually exclusive）。');
    } else if (options.html && options.open) {
      error = invalidInput('参数 --html 与 --open 互斥（mutually exclusive）。');
    }
  }
  return { ok: !error, error, options };
}

function normalizeFailure(result) {
  const code = result && typeof result.code === 'string' && result.code ? result.code : 'SHOW_ERROR';
  const rawError = result && typeof result === 'object'
    ? (result.error ?? result.message ?? '')
    : result;
  const error = typeof rawError === 'string' && rawError ? rawError : String(rawError || 'show 执行失败');
  return { ok: false, code, error };
}

function emitFailure(failure, format, io = process) {
  const payload = normalizeFailure(failure);
  if (format === 'json') {
    io.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    io.stderr.write(`错误 [${payload.code}]: ${escapeControls(payload.error)}\n`);
  }
  return 1;
}

export function renderTerminal(report) {
  const lines = [];
  const cards = Array.isArray(report?.cards) ? report.cards : [];
  const hints = Array.isArray(report?.hints) ? report.hints : [];
  const counts = report?.counts && typeof report.counts === 'object' ? report.counts : {};

  const packageVersion = report?.package_version
    ? safeText(report.package_version)
    : '无';
  lines.push(`项目: ${safeText(report?.project)} | 包版本: ${packageVersion}`);

  const focus =
    cards.find((card) => card && card.category === 'focus') ||
    cards.find((card) => card && card.key === 'current') ||
    null;
  if (focus) {
    lines.push(`焦点: ${safeText(focus.summary)} | 版本 v${safeText(focus.version)}`);
  } else {
    lines.push('焦点: 未设置');
  }

  lines.push(
    `统计: 有效=${safeNumber(counts.active)} | 归档=${safeNumber(counts.archived)} | 已替代=${safeNumber(counts.superseded)} | 已更新=${safeNumber(counts.updated)} | 决策=${safeNumber(counts.decisions)}`,
  );

  const reviewHints = [];
  const promotionHints = [];
  for (const hint of hints) {
    const kind = hint && typeof hint.kind === 'string' ? hint.kind : '';
    if (kind === 'promotion_gap') promotionHints.push(hint);
    else reviewHints.push(hint);
  }

  if (reviewHints.length === 0) {
    lines.push('复核证据 (0): 无');
  } else {
    lines.push(`复核证据 (${reviewHints.length}) [保守建议: 仅核对证据，不自动删改，不确定保留]:`);
    for (const hint of reviewHints) {
      const kind = hint && typeof hint.kind === 'string' ? hint.kind : '';
      if (kind === 'focus_version') {
        lines.push(
          `  - 焦点提到 ${safeText(hint?.recorded)} · package.json ${safeText(hint?.current)}`,
        );
      } else if (kind === 'missing_file') {
        lines.push(
          `  - 缺失文件 [${safeText(hint?.key)}] ${safeText(hint?.recorded)} (${safeText(hint?.current)})`,
        );
      } else {
        lines.push(
          `  - 复核(${safeText(kind, '未知')}) [${safeText(hint?.key)}] recorded=${safeText(hint?.recorded)} | current=${safeText(hint?.current)}`,
        );
      }
    }
  }

  if (promotionHints.length > 0) {
    lines.push(`可选公开同步 (非告警, ${promotionHints.length}):`);
    for (const hint of promotionHints) {
      lines.push(
        `  - 公开版本差异 [${safeText(hint?.key)}] 上次公开记录 ${versionWithPrefix(hint?.recorded)} → 本地 ${versionWithPrefix(hint?.current)}`,
      );
    }
  }

  if (cards.length === 0) {
    const archived = Number(counts.archived) || 0;
    const superseded = Number(counts.superseded) || 0;
    lines.push('有效卡片 (0): 无');
    if (archived > 0 || superseded > 0) {
      lines.push(`说明: 当前无有效卡片，已有历史记录（归档=${safeNumber(counts.archived)}，已替代=${safeNumber(counts.superseded)}）。`);
      lines.push('提示: 如需记录新普通笔记，在项目根目录先运行 lavatory jot "一条示例笔记"，再运行 lavatory show（或 lavatory show --open）查看最新快照。');
    } else {
      lines.push('提示: 在项目根目录按顺序运行：');
      lines.push('  1) lavatory jot "一条示例笔记"（记一条仅保存在本机的项目笔记）');
      lines.push('  2) lavatory show --open（重新生成并打开快照；终端查看用 lavatory show）');
    }
  } else {
    const insights = summarizeCards(cards);
    const unknownPart = insights.unknown > 0 ? ` | 未知=${insights.unknown}` : '';
    lines.push(`版本分布 (当前有效卡): 首版=${insights.first} | 多版本=${insights.multi}${unknownPart}`);
    const topDomains = insights.domains.slice(0, 3).map((item) => {
      const latestPart = item.latest ? `, ${item.latest}` : '';
      return `${safeText(item.domain)}(${item.total}${latestPart})`;
    });
    const remaining = insights.domains.length - topDomains.length;
    lines.push(`领域分布 (卡片数, 最近更新 UTC): ${topDomains.join(' / ')}${remaining > 0 ? ` | 其余 ${remaining} 域` : ''}`);
    lines.push(`有效卡片 (${cards.length}):`);
    for (const card of cards) {
      lines.push(`  - [${safeText(card?.key)}] ${safeText(card?.title)} | v${safeText(card?.version)}`);
    }
    lines.push('核验: 在同一项目运行 lavatory read <key>，对照 status=active 和版本号。');
  }

  return lines.join('\n');
}

function findShowCommandIndex(argv) {
  let i = 0;
  while (i < argv.length) {
    const token = argv[i];
    if (token === '--workspace') {
      if (i + 1 >= argv.length) return -1;
      const value = argv[i + 1];
      if (typeof value !== 'string' || value.startsWith('-')) return -1;
      i += 2;
      continue;
    }
    if (token.startsWith('--workspace=')) {
      i += 1;
      continue;
    }
    break;
  }
  return argv[i] === 'show' ? i : -1;
}

export async function runShow(
  argv = process.argv.slice(2),
  { commandIndex, openOptions, stdout = process.stdout, stderr = process.stderr } = {},
) {
  const io = { stdout, stderr };
  const index = Number.isInteger(commandIndex) ? commandIndex : findShowCommandIndex(argv);
  const args = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (i !== index) args.push(argv[i]);
  }

  const jsonRequested = args.some(
    (token) => token === '--json' || (typeof token === 'string' && token.startsWith('--json=')),
  );
  const parsed = parseShowArgs(args);
  if (!parsed.ok) {
    return emitFailure(parsed.error, jsonRequested || parsed.options.json ? 'json' : 'terminal', io);
  }
  if (parsed.options.help) {
    io.stdout.write(`${SHOW_HELP}\n`);
    return 0;
  }

  const format = parsed.options.json ? 'json' : parsed.options.html ? 'html' : 'terminal';
  try {
    const { buildReport } = await import('./show-report.mjs');
    if (typeof buildReport !== 'function') {
      throw Object.assign(new Error('show-report.mjs 未导出 buildReport'), { code: 'MODULE_EXPORT_MISSING' });
    }
    const report = parsed.options.workspace === undefined
      ? await buildReport()
      : await buildReport({ workspace: parsed.options.workspace });
    if (!report || typeof report !== 'object' || report.ok !== true) {
      return emitFailure(report, format, io);
    }
    if (format === 'json') {
      io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      return 0;
    }
    if (format === 'html') {
      const { renderHtml } = await import('./show-html.mjs');
      if (typeof renderHtml !== 'function') {
        throw Object.assign(new Error('show-html.mjs 未导出 renderHtml'), { code: 'MODULE_EXPORT_MISSING' });
      }
      const html = renderHtml(report);
      if (typeof html !== 'string') {
        throw Object.assign(new Error('renderHtml 必须返回字符串'), { code: 'INVALID_HTML_OUTPUT' });
      }
      io.stdout.write(html);
      return 0;
    }
    if (parsed.options.open) {
      const { openHtmlReport } = await import('./show-open.mjs');
      if (typeof openHtmlReport !== 'function') {
        throw Object.assign(new Error('show-open.mjs 未导出 openHtmlReport'), { code: 'MODULE_EXPORT_MISSING' });
      }
      const openResult = await openHtmlReport(report, {
        workspace: parsed.options.workspace,
        ...(openOptions && typeof openOptions === 'object' ? openOptions : {}),
      });
      if (!openResult || openResult.ok !== true) {
        return emitFailure(openResult, format, io);
      }
      io.stdout.write(`已生成并打开报告: ${openResult.filePath}\n`);
      return 0;
    }
    io.stdout.write(`${renderTerminal(report)}\n`);
    return 0;
  } catch (err) {
    const failure = err && typeof err === 'object' && typeof err.code === 'string'
      ? { ok: false, code: err.code, error: err instanceof Error ? err.message : String(err) }
      : { ok: false, code: 'INTERNAL_ERROR', error: err instanceof Error ? err.message : String(err) };
    return emitFailure(failure, format, io);
  }
}
