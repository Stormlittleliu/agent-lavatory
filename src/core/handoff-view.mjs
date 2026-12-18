import { randomBytes } from 'node:crypto';
import { lstatSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { evaluateFreshness } from './freshness.mjs';
import { extractHeadings, summarize } from './store.mjs';

const HANDOFF_BANNER =
  'READ-ONLY DERIVED SNAPSHOT — authoritative source is .lavatory/local/docs.sqlite; offline readers cannot verify live freshness; DO NOT reverse-import.';
const EXCERPT_KIND_ORDER = Object.freeze({ handoff: 0, decision: 1 });
const EXCERPT_MAX_CODE_POINTS = 600;
const EXCERPT_TOTAL_BUDGET_CODE_POINTS = 6000;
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
  const chars = [];
  for (const character of text) {
    if (chars.length >= maxContentCodePoints) {
      return { text: chars.join('') + '…', truncated: true };
    }
    chars.push(character);
  }
  return { text: chars.join(''), truncated: false };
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
    typeof version === 'string' && version.length > 0 ? version : '0.8.1';
  const projectLabel =
    typeof project === 'string' && project.length > 0 ? project : 'unknown';

  const lines = [
    '# Lavatory Handoff View',
    '',
    `- project: ${projectLabel}`,
    `- generated_at: ${generated}`,
    `- version: ${viewVersion}`,
    '',
    HANDOFF_BANNER,
    '',
    '## Active Documents Index',
    '',
  ];

  if (sortedDocs.length === 0) {
    lines.push('_No active documents._');
  } else {
    lines.push(
      '| key@version | kind | polarity | freshness_status | scopes | summary | headings |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const doc of sortedDocs) {
      const body = typeof doc.body === 'string' ? doc.body : '';
      const title = typeof doc.title === 'string' ? doc.title : '';
      const summary = summarize(body, title);
      const headings = extractHeadings(body);
      const freshnessStatus = evaluateFreshness(doc.anchors, { root: projectRoot }).status;
      const polarity = doc.polarity ?? 'none';
      const scopes =
        Array.isArray(doc.scopes) && doc.scopes.length > 0 ? doc.scopes.join(', ') : 'none';
      const headingsCell = headings.length > 0 ? headings.join('; ') : 'none';
      lines.push(
        `| ${escapeCell(`${doc.key}@${doc.version}`)} | ${escapeCell(doc.kind)} | ${escapeCell(polarity)} | ${escapeCell(freshnessStatus)} | ${escapeCell(scopes)} | ${escapeCell(summary)} | ${escapeCell(headingsCell)} |`,
      );
    }
  }

  lines.push('', '## Active Handoff & Decision Excerpts', '');

  const excerptDocs = sortedDocs
    .filter((doc) => doc.kind === 'handoff' || doc.kind === 'decision')
    .sort((left, right) => {
      const kindDiff =
        (EXCERPT_KIND_ORDER[left.kind] ?? 2) - (EXCERPT_KIND_ORDER[right.kind] ?? 2);
      if (kindDiff !== 0) return kindDiff;
      return compareKeys(left, right);
    });

  if (excerptDocs.length === 0) {
    lines.push('_No active handoff or decision documents._');
  } else {
    let remainingBudget = EXCERPT_TOTAL_BUDGET_CODE_POINTS;
    for (const doc of excerptDocs) {
      if (remainingBudget <= 0) {
        break;
      }
      const body = typeof doc.body === 'string' ? doc.body : '';
      let maxForDoc = Math.min(EXCERPT_MAX_CODE_POINTS, remainingBudget);
      let clipped = clipExcerpt(body, maxForDoc);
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
      lines.push(
        `### ${doc.key}@${doc.version} (${doc.kind})${title}`,
        '',
        `${fence}text`,
        excerpt,
        fence,
        '',
      );
    }
  }

  lines.push(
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
      version = '0.8.1',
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
