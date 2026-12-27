#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const MIRRORS_DIR = path.join(os.tmpdir(), 'lav-bench', 'mirrors');
const PROXY_URL = 'http://127.0.0.1:7897';
const DEFAULT_SUITE_OUT = path.join(REPO_ROOT, 'bench', 'suites', 'mit-slices-v1.json');
const DEFAULT_CATALOG_OUT = path.join(REPO_ROOT, 'bench', 'reports', 'mit-slices-v1-catalog.md');

export const PRIMARY_REPOS = [
  // Small (4)
  { repo: 'sindresorhus/ky', repoTier: 'small', lang: 'TypeScript', partial: false },
  { repo: 'tj/commander.js', repoTier: 'small', lang: 'JavaScript', partial: false },
  { repo: 'Delgan/loguru', repoTier: 'small', lang: 'Python', partial: false },
  { repo: 'unjs/ufo', repoTier: 'small', lang: 'TypeScript', partial: false },
  // Medium (3)
  { repo: 'axios/axios', repoTier: 'medium', lang: 'JavaScript', partial: false },
  { repo: 'honojs/hono', repoTier: 'medium', lang: 'TypeScript', partial: false },
  { repo: 'pytest-dev/pytest', repoTier: 'medium', lang: 'Python', partial: false },
  // Large (2)
  { repo: 'vitejs/vite', repoTier: 'large', lang: 'TypeScript', partial: true },
  { repo: 'sveltejs/svelte', repoTier: 'large', lang: 'JavaScript', partial: true },
];

export const BACKUP_REPOS = {
  small: [
    { repo: 'sindresorhus/got', repoTier: 'small', lang: 'TypeScript', partial: false },
    { repo: 'iamkun/dayjs', repoTier: 'small', lang: 'JavaScript', partial: false },
  ],
  medium: [
    { repo: 'preactjs/preact', repoTier: 'medium', lang: 'JavaScript', partial: false },
    { repo: 'colinhacks/zod', repoTier: 'medium', lang: 'TypeScript', partial: false },
  ],
  large: [
    { repo: 'Textualize/textual', repoTier: 'large', lang: 'Python', partial: true },
    { repo: 'colinhacks/zod', repoTier: 'large', lang: 'TypeScript', partial: false },
  ],
};

const CODE_EXT_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py)$/i;
const TEST_PATH_RE = /(?:^|\/)(?:tests?|__tests__|spec|test_[^/]+\.py|[^/]+_test\.py|[^/]+\.(?:test|spec)\.[cm]?[jt]sx?)(?:\/|$)/i;
const NON_SRC_DIR_RE = /(?:^|\/)(?:docs?|examples?|benchmarks?|bench|scripts?|fixtures?|dist|build|out|coverage|node_modules|\.github|\.vscode|site|website|playground|demo|demos|tools|typings)(?:\/|$)/i;
const ROOT_CONFIG_RE = /^(?:[^/]*\.config\.[^/]+|setup\.py|conftest\.py|noxfile\.py|jest\.[^/]+|vitest\.[^/]+|eslint[^/]*|rollup[^/]*|vite\.[^/]+)$/i;

const ISSUE_REF_RE = /(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?|addresses)\s+(?:https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/issues\/|gh-|#)(\d+)/gi;
const MERGE_PR_RE = /^Merge pull request #(\d+)\b/i;
const SQUASH_PR_RE = /\(#(\d+)\)\s*$/;
const HASH_ANY_RE = /#(\d+)\b/g;

const NOISE_SUBJECT_RE = /^(?:v?\d+\.\d+(?:\.\d+)?|release\b|bump\b|chore(?:\([^)]*\))?:|docs?(?:\([^)]*\))?:|ci(?:\([^)]*\))?:|build(?:\([^)]*\))?:|style(?:\([^)]*\))?:|revert\b|merge branch\b|update\s+(?:deps|dependencies|readme|changelog|docs?))/i;
const BOT_RE = /\b(?:dependabot|renovate)\b/i;
const FIX_HINT_RE = /\b(?:fix(?:es|ed)?|bug|close[sd]?|resolve[sd]?|regression|error|crash|handle|prevent|avoid|correct)\b/i;

function isTestFile(p) {
  return TEST_PATH_RE.test(p);
}

function isSourceFile(p) {
  if (!CODE_EXT_RE.test(p)) return false;
  if (isTestFile(p)) return false;
  if (NON_SRC_DIR_RE.test(p)) return false;
  if (!p.includes('/') && ROOT_CONFIG_RE.test(p)) return false;
  if (p.endsWith('.d.ts')) return false;
  return true;
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

async function probeUrl(url, useProxy) {
  const start = Date.now();
  try {
    const args = useProxy
      ? ['-x', PROXY_URL, '-fsSL', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null', '--max-time', '6', '-w', '%{http_code}', url]
      : ['-fsSL', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null', '--max-time', '6', '-w', '%{http_code}', url];
    const code = execFileSync('curl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (code === '200' || code === '301' || code === '302') {
      return Date.now() - start;
    }
    return Infinity;
  } catch {
    return Infinity;
  }
}

async function pickFastestTransport() {
  if (process.argv.includes('--no-proxy')) {
    console.log('Transport: --no-proxy set -> using direct');
    return null;
  }
  const url = 'https://github.com/sindresorhus/ky.git/info/refs?service=git-upload-pack';
  const proxyMs = await probeUrl(url, true);
  if (Number.isFinite(proxyMs)) {
    console.log(`Transport probe: proxy(7897)=${proxyMs}ms -> preferring Clash 7897`);
    return PROXY_URL;
  }
  const directMs = await probeUrl(url, false);
  console.log(`Transport probe: proxy(7897)=fail, direct=${Number.isFinite(directMs) ? directMs + 'ms' : 'fail'} -> using direct`);
  return null;
}

function gitCmd(args, { cwd, proxyUrl, maxBuffer = 64 * 1024 * 1024 } = {}) {
  const prefix = proxyUrl ? ['-c', `http.proxy=${proxyUrl}`, '-c', `https.proxy=${proxyUrl}`] : [];
  return execFileSync('git', [...prefix, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function ensureMirror(repo, proxyUrl, usePartial = false) {
  fs.mkdirSync(MIRRORS_DIR, { recursive: true });
  const slug = repo.replace('/', '__');
  const mirrorDir = path.join(MIRRORS_DIR, `${slug}.git`);
  const repoUrl = `https://github.com/${repo}.git`;
  if (!fs.existsSync(path.join(mirrorDir, 'HEAD'))) {
    const modeArgs = usePartial
      ? ['clone', '--filter=blob:none', '--bare', '--no-tags', '--single-branch', repoUrl, mirrorDir]
      : ['clone', '--bare', '--no-tags', '--single-branch', repoUrl, mirrorDir];
    console.log(`Cloning ${usePartial ? 'treeless' : 'full'} bare mirror: ${repo} -> ${mirrorDir}`);
    gitCmd(modeArgs, { proxyUrl });
  }
  return { mirrorDir, repoUrl };
}

function getRepoStats(mirrorDir, proxyUrl) {
  const filesRaw = gitCmd(['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: mirrorDir, proxyUrl });
  const files = filesRaw.split(/\r?\n/).filter(Boolean);
  let sourceFileCount = 0;
  let testFileCount = 0;
  let licenseFile = null;
  for (const f of files) {
    if (!licenseFile && /^licen[cs]e(?:\.[^/]+)?$/i.test(f)) licenseFile = f;
    if (isTestFile(f)) testFileCount += 1;
    else if (isSourceFile(f)) sourceFileCount += 1;
  }

  let licenseSpdx = 'UNKNOWN';
  if (licenseFile) {
    try {
      const licText = gitCmd(['show', `HEAD:${licenseFile}`], { cwd: mirrorDir, proxyUrl });
      if (/MIT License|Permission is hereby granted, free of charge/i.test(licText)) {
        licenseSpdx = 'MIT';
      }
    } catch {
      // Leave UNKNOWN
    }
  }
  return { totalFiles: files.length, sourceFileCount, testFileCount, license: licenseSpdx };
}

function extractCommitRefs(subject, body) {
  const text = `${subject}\n${body || ''}`;
  const issues = [];
  ISSUE_REF_RE.lastIndex = 0;
  let m;
  while ((m = ISSUE_REF_RE.exec(text)) !== null) {
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > 0 && !issues.includes(n)) issues.push(n);
  }

  let prNumber = null;
  const mergeMatch = MERGE_PR_RE.exec(subject);
  if (mergeMatch) prNumber = Number(mergeMatch[1]);
  else {
    const squashMatch = SQUASH_PR_RE.exec(subject);
    if (squashMatch) prNumber = Number(squashMatch[1]);
  }

  if (issues.length === 0 && prNumber !== null) {
    // Check if body/subject references another #N distinct from PR
    const allNums = [];
    HASH_ANY_RE.lastIndex = 0;
    let h;
    while ((h = HASH_ANY_RE.exec(text)) !== null) {
      const n = Number(h[1]);
      if (Number.isInteger(n) && n > 0 && n !== prNumber && !allNums.includes(n)) allNums.push(n);
    }
    if (allNums.length > 0 && FIX_HINT_RE.test(text)) {
      issues.push(allNums[0]);
    }
  }

  return { issues, prNumber };
}

function mineCandidates(mirrorDir, proxyUrl, maxCommits = 3000, maxInspect = 180) {
  const SEP = '\x1f';
  const REC = '\x1e';
  const format = `%H${SEP}%P${SEP}%cI${SEP}%s${SEP}%b${REC}`;
  const logOut = gitCmd(['log', '--first-parent', `-n`, String(maxCommits), `--format=${format}`], { cwd: mirrorDir, proxyUrl });
  const records = logOut.split(REC).map((r) => r.trim()).filter(Boolean);

  const rawCandidates = [];
  for (const rec of records) {
    const parts = rec.split(SEP);
    if (parts.length < 4) continue;
    const [sha, parentsRaw, date, subject, body = ''] = parts;
    const parents = parentsRaw.split(' ').filter(Boolean);
    if (parents.length === 0) continue; // root commit
    if (NOISE_SUBJECT_RE.test(subject.trim()) || BOT_RE.test(subject) || BOT_RE.test(body)) continue;

    const { issues, prNumber } = extractCommitRefs(subject, body);
    const hasExplicitIssue = issues.length > 0;
    const isFixLike = FIX_HINT_RE.test(subject) || FIX_HINT_RE.test(body);

    // Strictly require explicit linked issue OR fix commit with PR number fallback only if distinct issue pool is sparse
    if (!hasExplicitIssue) {
      if (prNumber && /^fix(?:\([^)]*\))?[:\s]/i.test(subject.trim())) {
        rawCandidates.push({
          mergeCommitSha: sha,
          baseCommitSha: parents[0],
          isMergeCommit: parents.length >= 2,
          commitDate: date,
          subject: subject.trim(),
          issueNumber: prNumber,
          prNumber,
          distinctIssuePr: false,
          explicitClose: false,
        });
      }
      continue;
    }

    const issueNumber = issues.find((n) => n !== prNumber) ?? issues[0];
    rawCandidates.push({
      mergeCommitSha: sha,
      baseCommitSha: parents[0],
      isMergeCommit: parents.length >= 2,
      commitDate: date,
      subject: subject.trim(),
      issueNumber,
      prNumber,
      distinctIssuePr: prNumber !== null && issueNumber !== prNumber,
      explicitClose: true,
    });
  }

  // Prioritize explicit close + distinct issue/PR + merge commit, preserving recency order
  rawCandidates.sort((a, b) => {
    if (a.explicitClose !== b.explicitClose) return a.explicitClose ? -1 : 1;
    if (a.distinctIssuePr !== b.distinctIssuePr) return a.distinctIssuePr ? -1 : 1;
    return 0; // preserve git recency order
  });

  // Phase 1 (0 blob fetches): fast tree-only scan with --name-only
  const treeMatched = [];
  const seenIssue = new Set();
  const seenSha = new Set();
  const toScan = rawCandidates.slice(0, maxInspect);

  for (const cand of toScan) {
    if (seenIssue.has(cand.issueNumber) || seenSha.has(cand.mergeCommitSha)) continue;
    let nameOut;
    try {
      nameOut = gitCmd(['diff', '--name-only', cand.baseCommitSha, cand.mergeCommitSha], { cwd: mirrorDir, proxyUrl });
    } catch {
      continue;
    }

    const goldFiles = [];
    const testFiles = [];
    let otherFilesCount = 0;
    for (const rawFile of nameOut.split(/\r?\n/)) {
      const filePath = rawFile.trim();
      if (!filePath) continue;
      if (isTestFile(filePath)) testFiles.push(filePath);
      else if (isSourceFile(filePath)) goldFiles.push(filePath);
      else otherFilesCount += 1;
    }
    if (goldFiles.length < 1 || goldFiles.length > 25) continue;
    if (testFiles.length < 1) continue;

    seenIssue.add(cand.issueNumber);
    seenSha.add(cand.mergeCommitSha);
    treeMatched.push({
      ...cand,
      goldFiles: goldFiles.sort(),
      testFiles: testFiles.sort(),
      otherFilesCount,
      uniqueSrcDirs: new Set(goldFiles.map((f) => path.posix.dirname(f))).size,
      mergeType: cand.isMergeCommit ? 'merge' : 'squash-merge',
    });
  }

  // Phase 2: fetch numstat ONLY for a balanced shortlist (<= 21 commits on partial clones, all up to 40 on full)
  const isPartial = Boolean(process.env._LAV_PARTIAL_CLONE === '1');
  const oneFile = treeMatched.filter((c) => c.goldFiles.length === 1).slice(0, isPartial ? 9 : 20);
  const twoFile = treeMatched.filter((c) => c.goldFiles.length === 2).slice(0, isPartial ? 6 : 15);
  const multiFile = treeMatched.filter((c) => c.goldFiles.length >= 3).sort((a, b) => a.goldFiles.length - b.goldFiles.length).slice(0, isPartial ? 6 : 15);
  const shortlist = [...oneFile, ...twoFile, ...multiFile];

  const qualified = [];
  for (const cand of shortlist) {
    let numstat;
    try {
      numstat = gitCmd(['diff', '--numstat', cand.baseCommitSha, cand.mergeCommitSha], { cwd: mirrorDir, proxyUrl });
    } catch {
      continue;
    }
    let srcChurn = 0;
    let sawBinaryOnly = false;
    let srcCount = 0;
    for (const line of numstat.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const cols = line.split('\t');
      if (cols.length < 3) continue;
      const [addStr, delStr, filePath] = cols;
      if (addStr === '-' || delStr === '-') {
        if (isSourceFile(filePath)) sawBinaryOnly = true;
        continue;
      }
      if (isSourceFile(filePath)) {
        srcChurn += (Number(addStr) || 0) + (Number(delStr) || 0);
        srcCount += 1;
      }
    }
    if (sawBinaryOnly && srcCount === 0) continue;
    if (srcChurn < 2 || srcChurn > 2500) continue;

    qualified.push({
      ...cand,
      srcChurn,
    });
  }

  return { totalScanned: records.length, candidateCount: rawCandidates.length, treeMatchedCount: treeMatched.length, qualified };
}

function complexityCmp(a, b) {
  if (a.goldFiles.length !== b.goldFiles.length) return a.goldFiles.length - b.goldFiles.length;
  if (a.uniqueSrcDirs !== b.uniqueSrcDirs) return a.uniqueSrcDirs - b.uniqueSrcDirs;
  return a.srcChurn - b.srcChurn;
}

function preferenceScore(c) {
  return (c.explicitClose ? 4 : 0) + (c.distinctIssuePr ? 2 : 0) + (c.isMergeCommit ? 1 : 0);
}

function pickFromPool(pool, count, usedShas, usedIssues, preferHigher = false) {
  const avail = pool.filter((c) => !usedShas.has(c.mergeCommitSha) && !usedIssues.has(c.issueNumber));
  if (avail.length < count) return null;
  // Sort by preferenceScore desc, then recency (commitDate desc)
  avail.sort((a, b) => {
    const ps = preferenceScore(b) - preferenceScore(a);
    if (ps !== 0) return ps;
    if (preferHigher && b.goldFiles.length !== a.goldFiles.length) return b.goldFiles.length - a.goldFiles.length;
    return b.commitDate.localeCompare(a.commitDate);
  });
  const picked = avail.slice(0, count);
  for (const p of picked) {
    usedShas.add(p.mergeCommitSha);
    usedIssues.add(p.issueNumber);
  }
  return picked;
}

function stratifyRepoSlices(qualified) {
  if (qualified.length < 7) return null;
  const sorted = [...qualified].sort(complexityCmp);
  const n = sorted.length;

  // Partition into 3 strictly non-overlapping complexity bands so max(small) <= min(medium) <= min(large).
  const lowEnd = Math.max(3, Math.floor(n * 0.4));
  const midEnd = Math.max(lowEnd + 2, Math.min(n - 2, Math.floor(n * 0.72)));

  const lowBand = sorted.slice(0, lowEnd);
  const midBand = sorted.slice(lowEnd, midEnd);
  const highBand = sorted.slice(midEnd);

  const usedShas = new Set();
  const usedIssues = new Set();

  const smallPicks = pickFromPool(lowBand, 3, usedShas, usedIssues, false);
  const mediumPicks = pickFromPool(midBand, 2, usedShas, usedIssues, false);
  const largePicks = pickFromPool(highBand, 2, usedShas, usedIssues, true);
  if (!smallPicks || !mediumPicks || !largePicks) return null;

  return {
    small: smallPicks.sort(complexityCmp),
    medium: mediumPicks.sort(complexityCmp),
    large: largePicks.sort(complexityCmp),
  };
}

function fetchIssueTitleViaCurl(repo, issueNumber, proxyUrl) {
  const url = `https://github.com/${repo}/issues/${issueNumber}`;
  try {
    const args = proxyUrl
      ? ['-x', proxyUrl, '-fsSL', '--max-time', '10', '-A', 'agent-lavatory-bench', url]
      : ['-fsSL', '--max-time', '10', '-A', 'agent-lavatory-bench', url];
    const html = execFileSync('curl', args, { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = html.match(/<title>([\s\S]*?)<\/title>/i);
    if (!m) return null;
    let title = decodeHtmlEntities(m[1].replace(/\s+/g, ' ').trim());
    // Strip GitHub suffix: "Title · Issue #123 · owner/repo" or "Title by author · Pull Request #123 · owner/repo"
    title = title.replace(/\s*·\s*(?:Issue|Pull Request)\s*#\d+.*$/i, '').trim();
    title = title.replace(/\s*by\s+[^·]+$/i, '').trim();
    return title || null;
  } catch {
    return null;
  }
}

async function enrichTitlesWithConcurrency(tasks, proxyUrl, concurrency = 5) {
  let idx = 0;
  let enrichedCount = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (idx < tasks.length) {
      const i = idx;
      idx += 1;
      const t = tasks[i];
      const fetched = fetchIssueTitleViaCurl(t.repo, t.issueNumber, proxyUrl);
      if (fetched) {
        t.issueTitle = fetched;
        enrichedCount += 1;
      }
      t.prompt = `Fix GitHub issue #${t.issueNumber} in ${t.repo}: "${t.issueTitle}". Reproduce or diagnose the root cause inside this repository checkout, implement the minimal correct fix, add or update relevant tests, and verify with the repository test runner. Do NOT inspect git history beyond HEAD or use any network calls.`;
    }
  });
  await Promise.all(workers);
  return enrichedCount;
}

function repoSlug(repo) {
  return repo.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

async function tryCurateRepo(spec, proxyUrl) {
  const usePartial = Boolean(spec.partial);
  const { mirrorDir, repoUrl } = ensureMirror(spec.repo, proxyUrl, usePartial);
  const stats = getRepoStats(mirrorDir, proxyUrl);
  if (stats.license !== 'MIT') {
    console.warn(`  [SKIP] ${spec.repo}: license=${stats.license} (expected MIT)`);
    return null;
  }
  process.env._LAV_PARTIAL_CLONE = usePartial ? '1' : '0';
  const mined = mineCandidates(mirrorDir, proxyUrl, 3000, usePartial ? 350 : 250);
  const stratified = stratifyRepoSlices(mined.qualified);
  if (!stratified) {
    console.warn(`  [SKIP] ${spec.repo}: only ${mined.qualified.length} qualified fixes (treeMatched=${mined.treeMatchedCount}, scanned=${mined.totalScanned}, rawCands=${mined.candidateCount})`);
    return null;
  }
  console.log(
    `  [OK] ${spec.repo} (${spec.repoTier}, ${spec.lang}, src=${stats.sourceFileCount}, tests=${stats.testFileCount}): ` +
    `qualified=${mined.qualified.length} | small=[${stratified.small.map((c) => `${c.goldFiles.length}f/${c.srcChurn}L`).join(', ')}] ` +
    `med=[${stratified.medium.map((c) => `${c.goldFiles.length}f/${c.srcChurn}L`).join(', ')}] ` +
    `large=[${stratified.large.map((c) => `${c.goldFiles.length}f/${c.srcChurn}L`).join(', ')}]`,
  );
  return {
    meta: {
      repo: spec.repo,
      repoUrl,
      repoTier: spec.repoTier,
      language: spec.lang,
      license: stats.license,
      sourceFileCount: stats.sourceFileCount,
      testFileCount: stats.testFileCount,
      totalFiles: stats.totalFiles,
      qualifiedFixPool: mined.qualified.length,
    },
    stratified,
  };
}

function buildCatalogMarkdown(suite) {
  const lines = [
    `# MIT Historical Issue-Fix Slice Catalog (\`${suite.suiteId}\`)`,
    '',
    `- **Generated**: \`${suite.generatedAt}\``,
    `- **Repositories**: \`${suite.repos.length}\` SPDX-MIT repos (` +
      `small: \`${suite.repos.filter((r) => r.repoTier === 'small').length}\`, ` +
      `medium: \`${suite.repos.filter((r) => r.repoTier === 'medium').length}\`, ` +
      `large: \`${suite.repos.filter((r) => r.repoTier === 'large').length}\`)`,
    `- **Total Verified Slices**: \`${suite.tasks.length}\` (\`3 small + 2 medium + 2 large\` per repo)`,
    '',
    '## Repository Summary',
    '',
    '| Repo | Tier | Lang | License | Source Files | Test Files | Qualified Pool |',
    '|---|---|---|---|---:|---:|---:|',
  ];
  for (const r of suite.repos) {
    lines.push(
      `| [${r.repo}](https://github.com/${r.repo}) | \`${r.repoTier}\` | ${r.language} | \`${r.license}\` | ${r.sourceFileCount} | ${r.testFileCount} | ${r.qualifiedFixPool} |`,
    );
  }
  lines.push('');

  for (const r of suite.repos) {
    lines.push(`## ${r.repo} (\`${r.repoTier}\`, ${r.language}, ${r.sourceFileCount} src files)`, '');
    lines.push('| Slice ID | Fix Tier | Issue | Merge Commit | Base SHA | Type | Gold Files | Src Churn | Test Files |');
    lines.push('|---|---|---|---|---|---|---:|---:|---:|');
    const tasks = suite.tasks.filter((t) => t.repo === r.repo);
    for (const t of tasks) {
      const shortMerge = t.mergeCommitSha.slice(0, 8);
      const shortBase = t.baseCommitSha.slice(0, 8);
      const safeTitle = String(t.issueTitle).replace(/\|/g, '\\|').slice(0, 60);
      lines.push(
        `| \`${t.id}\` | \`${t.fixTier}\` | [#${t.issueNumber}](${t.issueUrl}) ${safeTitle} | [\`${shortMerge}\`](${t.mergeCommitUrl}) | \`${shortBase}\` | \`${t.mergeType}\` | ${t.goldFiles.length} | ${t.srcChurn} | ${t.testFiles.length} |`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function main() {
  const proxyUrl = await pickFastestTransport();
  const curatedRepos = [];
  const usedNames = new Set();

  for (const spec of PRIMARY_REPOS) {
    let res = await tryCurateRepo(spec, proxyUrl);
    if (!res) {
      const backups = BACKUP_REPOS[spec.repoTier] || [];
      for (const b of backups) {
        if (usedNames.has(b.repo)) continue;
        console.log(`  Trying backup (${spec.repoTier}): ${b.repo}`);
        res = await tryCurateRepo(b, proxyUrl);
        if (res) break;
      }
    }
    if (!res) {
      throw new Error(`Unable to curate enough slices for slot ${spec.repo} (${spec.repoTier})`);
    }
    usedNames.add(res.meta.repo);
    curatedRepos.push(res);
  }

  const tasks = [];
  for (const entry of curatedRepos) {
    const r = entry.meta;
    const slug = repoSlug(r.repo);
    for (const fixTier of ['small', 'medium', 'large']) {
      for (const item of entry.stratified[fixTier]) {
        const tierCode = fixTier === 'small' ? 'S' : (fixTier === 'medium' ? 'M' : 'L');
        tasks.push({
          id: `${slug}-${tierCode}-${item.issueNumber}`,
          repo: r.repo,
          repoUrl: r.repoUrl,
          repoTier: r.repoTier,
          language: r.language,
          tier: `Slice-${r.repoTier[0].toUpperCase()}-${tierCode}`,
          fixTier,
          mode: 'fix',
          issueNumber: item.issueNumber,
          prNumber: item.prNumber,
          issueUrl: `https://github.com/${r.repo}/issues/${item.issueNumber}`,
          issueTitle: item.subject,
          commitSubject: item.subject,
          mergeCommitSha: item.mergeCommitSha,
          mergeCommitUrl: `https://github.com/${r.repo}/commit/${item.mergeCommitSha}`,
          baseCommitSha: item.baseCommitSha,
          mergeType: item.mergeType,
          commitDate: item.commitDate,
          srcChurn: item.srcChurn,
          uniqueSrcDirs: item.uniqueSrcDirs,
          goldFiles: item.goldFiles,
          testFiles: item.testFiles,
          requiredConstraints: [],
          prompt: '',
        });
      }
    }
  }

  console.log(`Enriching ${tasks.length} real GitHub issue titles...`);
  const enriched = await enrichTitlesWithConcurrency(tasks, proxyUrl, 5);
  console.log(`Enriched ${enriched}/${tasks.length} issue titles from GitHub.`);

  const suite = {
    suiteId: 'mit-slices-v1',
    title: 'Agent Lavatory — MIT Stratified Historical Issue-Fix Slices (9 Repos × 7 Slices)',
    generatedAt: new Date().toISOString(),
    offlineRule: 'STRICT OFFLINE RULE: Do NOT use web_search, web_fetch, curl, or any network call. Work strictly inside the workspace.',
    repos: curatedRepos.map((e) => e.meta),
    tasks,
  };

  fs.mkdirSync(path.dirname(DEFAULT_SUITE_OUT), { recursive: true });
  fs.writeFileSync(DEFAULT_SUITE_OUT, JSON.stringify(suite, null, 2), 'utf8');

  fs.mkdirSync(path.dirname(DEFAULT_CATALOG_OUT), { recursive: true });
  fs.writeFileSync(DEFAULT_CATALOG_OUT, buildCatalogMarkdown(suite), 'utf8');

  console.log(`Wrote ${DEFAULT_SUITE_OUT} (${tasks.length} slices across ${suite.repos.length} MIT repos)`);
  console.log(`Wrote ${DEFAULT_CATALOG_OUT}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
