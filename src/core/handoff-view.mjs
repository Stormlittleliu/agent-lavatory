import { randomBytes } from 'node:crypto';
import { lstatSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { evaluateFreshness } from './freshness.mjs';
import { extractHeadings, summarize } from './store.mjs';
import { PACKAGE_VERSION } from './version.mjs';

const HANDOFF_BANNER =
  'READ-ONLY DERIVED SNAPSHOT — authoritative source is .lavatory/local/docs.sqlite; offline readers cannot verify live freshness; DO NOT reverse-import.';
const EXCERPT_KIND_ORDER = Object.freeze({ handoff: 0, decision: 1 });
const EXCERPT_MAX_CODE_POINTS = 600;
const EXCERPT_TOTAL_BUDGET_CODE_POINTS = 6000;
const ALERT_LINES_MAX = 10;
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_MAX_RETRIES = 3;
const RENAME_BACKOFF_MS = 25;

function compareKeys(left, right) {
  const a = left && typeof left.key === 'string' ? left.key : '';
  const b = right && typeof right.key === 'string' ? right.key : '';
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function escapeCell(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n|\r/g, ' ');
}

function clipExcerpt(text, maxContentCodePoints) {
  if (maxContentCodePoints <= 0) {
    return { text: '', truncated: false };
  }
  const chars = Array.from(text);
  if (chars.length <= maxContentCodePoints) {
    return { text, truncated: false };
  }
  if (maxContentCodePoints === 1) {
    return { text: '…', truncated: true };
  }
  return {
    text: chars.slice(0, maxContentCodePoints - 1).join('') + '…',
    truncated: true,
  };
}

function stripLeadingH1(body) {
  if (typeof body !== 'string') {
    return '';
  }
  const match = /^\s*#\s+([^\r\n]+)\r?\n+([\s\S]+)$/.exec(body);
  if (match && match[2].trim().length > 0) {
    return match[2];
  }
  return body;
}

function findH2HeadingCodePointOffsets(body) {
  const offsets = [];
  let fenceChar = null;
  let fenceLen = 0;
  let codePointOffset = 0;
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();
    const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const ch = marker[0];
      const len = marker.length;
      if (fenceChar === null) {
        fenceChar = ch;
        fenceLen = len;
      } else if (ch === fenceChar && len >= fenceLen && fenceMatch[2].trim() === '') {
        fenceChar = null;
        fenceLen = 0;
      }
    } else if (fenceChar === null && /^##\s+/.test(trimmed)) {
      offsets.push(codePointOffset);
    }
    codePointOffset += Array.from(rawLine).length + (i < lines.length - 1 ? 1 : 0);
  }
  return offsets;
}

function splitLongExcerpt(body, maxForDoc) {
  const chars = Array.from(body);
  if (chars.length <= maxForDoc) {
    return null;
  }
  const headingOffsets = findH2HeadingCodePointOffsets(body);
  if (headingOffsets.length < 2) {
    return null;
  }
  const separator = '\n…\n';
  const separatorLength = 3;
  const available = maxForDoc - separatorLength;
  if (available <= 1) {
    return null;
  }
  const lastHeading = headingOffsets[headingOffsets.length - 1];
  const headBudget = Math.floor(available * 0.4);
  const tailBudget = available - headBudget;
  if (headBudget <= 0 || tailBudget <= 0) {
    return null;
  }
  const tailEnd = Math.min(chars.length, lastHeading + tailBudget);
  if (tailEnd <= lastHeading) {
    return null;
  }
  const head = chars.slice(0, headBudget).join('');
  const tail = chars.slice(lastHeading, tailEnd).join('');
  return head + separator + tail;
}

function fenceFor(text) {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length);
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

function sleepSync(ms) {
  const buffer = new SharedArrayBuffer(4);
  const view = new Int32Array(buffer);
  Atomics.wait(view, 0, 0, ms);
}

function renameWithRetry(tempPath, targetPath) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(tempPath, targetPath);
      return;
    } catch (error) {
      const retryable =
        process.platform === 'win32' && RENAME_RETRY_CODES.has(error && error.code);
      if (!retryable || attempt >= RENAME_MAX_RETRIES) {
        throw error;
      }
      sleepSync(RENAME_BACKOFF_MS * (attempt + 1));
    }
  }
}

export function renderHandoffView({ project, projectRoot, docs, generatedAt, version }) {
  const inputDocs = Array.isArray(docs) ? docs : [];
  const sortedDocs = [...inputDocs].sort(compareKeys);
  const generated =
    typeof generatedAt === 'string' && generatedAt.length > 0
      ? generatedAt
      : new Date().toISOString();
  const viewVersion =
    typeof version === 'string' && version.length > 0 ? version : PACKAGE_VERSION;
  const projectLabel =
    typeof project === 'string' && project.length > 0 ? project : 'unknown';

  const docFreshness = new Map();
  for (const doc of sortedDocs) {
    docFreshness.set(doc, evaluateFreshness(doc.anchors, { root: projectRoot }).status);
  }
  const flaggedDocs = sortedDocs.filter((doc) => {
    const freshnessStatus = docFreshness.get(doc);
    const polarity = doc.polarity ?? null;
    return freshnessStatus === 'stale' || polarity === 'negative';
  });

  const lines = [
    '# Lavatory Handoff View',
    '',
    `- project: ${projectLabel}`,
    `- generated_at: ${generated}`,
    `- version: ${viewVersion}`,
    '',
    HANDOFF_BANNER,
    '',
  ];

  if (flaggedDocs.length > 0) {
    lines.push('## Risk & Freshness Alerts', '');
    const displayedAlerts = flaggedDocs.slice(0, ALERT_LINES_MAX);
    for (const doc of displayedAlerts) {
      const freshnessStatus = docFreshness.get(doc);
      const polarity = doc.polarity ?? 'none';
      const recheck =
        typeof doc.recheck === 'string' && doc.recheck.length > 0
          ? `; recheck: ${escapeCell(doc.recheck)}`
          : '';
      lines.push(
        `- ${escapeCell(`${doc.key}@${doc.version}`)} — polarity: ${escapeCell(polarity)}; freshness_status: ${escapeCell(freshnessStatus)}${recheck}`,
      );
    }
    const remainingAlerts = flaggedDocs.length - displayedAlerts.length;
    if (remainingAlerts > 0) {
      lines.push(`- ... (+${remainingAlerts} more alerts)`);
    }
    lines.push('');
  }

  lines.push('## Active Handoff & Decision Excerpts', '');

  const excerptDocs = sortedDocs
    .filter((doc) => doc.kind === 'handoff' || doc.kind === 'decision')
    .sort((left, right) => {
      const kindDiff =
        (EXCERPT_KIND_ORDER[left.kind] ?? 2) - (EXCERPT_KIND_ORDER[right.kind] ?? 2);
      if (kindDiff !== 0) return kindDiff;
      return compareKeys(left, right);
    });

  const excerptLines = [];
  let shownCount = 0;
  if (excerptDocs.length > 0) {
    let remainingBudget = EXCERPT_TOTAL_BUDGET_CODE_POINTS;
    for (const doc of excerptDocs) {
      if (remainingBudget <= 0) {
        break;
      }
      const body = typeof doc.body === 'string' ? doc.body : '';
      let maxForDoc = Math.min(EXCERPT_MAX_CODE_POINTS, remainingBudget);
      const split = splitLongExcerpt(body, maxForDoc);
      let clipped =
        split !== null
          ? { text: split, truncated: true }
          : clipExcerpt(body, maxForDoc);
      let cost = Array.from(clipped.text).length;
      if (clipped.truncated && cost > remainingBudget) {
        maxForDoc -= cost - remainingBudget;
        if (maxForDoc <= 0) {
          break;
        }
        clipped = clipExcerpt(body, maxForDoc);
        cost = Array.from(clipped.text).length;
      }
      const excerpt = clipped.text;
      remainingBudget -= cost;
      const title =
        typeof doc.title === 'string' && doc.title.trim().length > 0
          ? ` — ${String(doc.title).replace(/\s+/g, ' ').trim()}`
          : '';
      const fence = fenceFor(excerpt);
      excerptLines.push(
        `### ${doc.key}@${doc.version} (${doc.kind})${title}`,
        '',
        `${fence}text`,
        excerpt,
        fence,
        '',
      );
      shownCount += 1;
    }
  }

  const omittedCount = excerptDocs.length - shownCount;
  lines.push(
    `_Budget: ${EXCERPT_MAX_CODE_POINTS} code points/doc, ${EXCERPT_TOTAL_BUDGET_CODE_POINTS} total; showing ${shownCount} of ${excerptDocs.length} handoff/decision doc(s) (${omittedCount} omitted); expand via \`lavatory read <key>\` or MCP \`doc_read\`._`,
    '',
  );

  if (excerptDocs.length === 0) {
    lines.push('_No active handoff or decision documents._', '');
  } else {
    lines.push(...excerptLines);
  }

  lines.push('## Active Documents Index', '');

  if (sortedDocs.length === 0) {
    lines.push('_No active documents._');
  } else {
    lines.push(
      `_Showing ${sortedDocs.length} active doc(s)._`,
      '',
      '| key@version | kind | polarity | freshness_status | scopes | summary | headings |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const doc of sortedDocs) {
      const body = typeof doc.body === 'string' ? doc.body : '';
      const title = typeof doc.title === 'string' ? doc.title : '';
      const summary = summarize(stripLeadingH1(body), title);
      const headings = extractHeadings(body);
      const freshnessStatus = docFreshness.get(doc);
      const polarity = doc.polarity ?? 'none';
      const scopes =
        Array.isArray(doc.scopes) && doc.scopes.length > 0 ? doc.scopes.join(', ') : 'none';
      const headingsCell = headings.length > 0 ? headings.join('; ') : 'none';
      lines.push(
        `| ${escapeCell(`${doc.key}@${doc.version}`)} | ${escapeCell(doc.kind)} | ${escapeCell(polarity)} | ${escapeCell(freshnessStatus)} | ${escapeCell(scopes)} | ${escapeCell(summary)} | ${escapeCell(headingsCell)} |`,
      );
    }
  }

  lines.push(
    '',
    '## Opt-In Recovery Commands',
    '',
    '- CLI list: `lavatory list`',
    '- CLI read: `lavatory read <key>`',
    '- CLI refresh: `lavatory refresh`',
    '- MCP list: `doc_list`',
    '- MCP read: `doc_read`',
  );

  return lines.join('\n') + '\n';
}

export function refreshHandoffView(options = {}) {
  let target = null;
  try {
    const {
      projectRoot,
      project,
      store,
      version = PACKAGE_VERSION,
    } = options && typeof options === 'object' ? options : {};
    if (typeof projectRoot !== 'string' || projectRoot.length === 0) {
      throw new Error('projectRoot is required');
    }
    const lavatoryDir = path.join(projectRoot, '.lavatory');
    target = path.join(lavatoryDir, 'HANDOFF.md');
    const dirStat = lstatSync(lavatoryDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error('.lavatory must be an existing non-symlink directory');
    }
    const docs = store.snapshot();
    if (!Array.isArray(docs)) {
      throw new Error('store snapshot did not return an array');
    }
    const content = renderHandoffView({
      project,
      projectRoot,
      docs,
      generatedAt: new Date().toISOString(),
      version,
    });
    const tempPath = path.join(
      lavatoryDir,
      `.HANDOFF.md.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
    );
    try {
      writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      renameWithRetry(tempPath, target);
    } catch (error) {
      try {
        rmSync(tempPath, { force: true });
      } catch {
      }
      throw error;
    }
    return { ok: true, path: target, updated: true };
  } catch (error) {
    return {
      ok: false,
      path: target,
      updated: false,
      warning: {
        code: 'HANDOFF_VIEW_REFRESH_FAILED',
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
