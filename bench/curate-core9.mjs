#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { preflightTask } from './matrix/verifier.mjs';
import {
  pytestVersionSetupCommand,
  resolveBenchPython,
  resolveRepoMirror,
} from './env/python-env.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIRRORS_DIR = path.join(os.tmpdir(), 'lav-bench', 'mirrors');
const PROXY_URL = process.env.BENCH_PROXY || null;
const DEFAULT_OUT = path.join(REPO_ROOT, 'bench', 'suites', 'core-9-v1.json');
const DEFAULT_CATALOG = path.join(REPO_ROOT, 'bench', 'reports', 'core-9-v1-catalog.md');

const CANDIDATE_REPOS = [
  { repo: 'Delgan/loguru', repoTier: 'small', lang: 'Python', testRunner: 'pytest' },
  { repo: 'pytest-dev/pytest', repoTier: 'medium', lang: 'Python', testRunner: 'pytest' },
  { repo: 'eemeli/yaml', repoTier: 'large', lang: 'TypeScript', testRunner: 'vitest' },
];

const MIT_SLICE_PATH = path.join(REPO_ROOT, 'bench', 'suites', 'mit-slices-v1.json');
const CODE_EXT_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py)$/i;
const TEST_PATH_RE = /(?:^|\/)(?:tests?|__tests__|spec|test_[^/]+\.py|[^/]+_test\.py|[^/]+\.(?:test|spec)\.[cm]?[jt]sx?)(?:\/|$)/i;
const NON_SRC_DIR_RE = /(?:^|\/)(?:docs?|examples?|benchmarks?|bench|scripts?|fixtures?|dist|build|out|coverage|node_modules|\.github|\.vscode|site|website|playground|demo|demos|tools|typings)(?:\/|$)/i;
const FEAT_NOISE_RE = /(?:\[feat\]|^feat(?:\([^)]*\))?:|\badd support\b|\bimplement\b|\brefactor\b|\bsupport for\b|\bnew feature\b|\bbump\b|\brelease\b|\bdocs?\b|\b(?:ruff|lint|flake8|mypy|typing|chore|style|format|cleanup|deprecate|enable\s+ruff|RET\d+)\b)/i;
const PR_CHATTER_RE = /\b(?:thanks for reviewing|thank you for continuing|codecov is a false alarm|added the AI attribution|looking forward to its appearance)\b/i;
const SKIP_ISSUES = new Set(['Delgan/loguru#961']);

function isTestFile(p) { return TEST_PATH_RE.test(p); }
function isSourceFile(p) {
  if (!CODE_EXT_RE.test(p) || isTestFile(p) || NON_SRC_DIR_RE.test(p) || p.endsWith('.d.ts')) return false;
  return true;
}

function decodeHtml(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|pre|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function fetchIssueBody(repo, issueNumber, proxy) {
  // 1. Query GitHub REST API FIRST for exact opening issue title/body and unambiguous PR rejection
  try {
    const apiArgs = proxy
      ? ['-x', proxy, '-fsSL', '--max-time', '10', '-A', 'agent-lavatory-bench', `https://api.github.com/repos/${repo}/issues/${issueNumber}`]
      : ['-fsSL', '--max-time', '10', '-A', 'agent-lavatory-bench', `https://api.github.com/repos/${repo}/issues/${issueNumber}`];
    const j = JSON.parse(execFileSync('curl', apiArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    if (j.pull_request) {
      return { issueTitle: '', issueBody: '', isPullRequest: true };
    }
    const issueTitle = typeof j.title === 'string' ? j.title.trim() : '';
    let body = typeof j.body === 'string' ? j.body.trim() : '';
    if (PR_CHATTER_RE.test(body)) {
      return { issueTitle: '', issueBody: '', isPullRequest: false, rejectedChatter: true };
    }
    if (body.length > 1800) body = `${body.slice(0, 1800).trimEnd()}\n... [truncated]`;
    return { issueTitle, issueBody: body, isPullRequest: false };
  } catch {
    // Fall back to HTML scraping only if REST API fails or rate-limits
  }

  const url = `https://github.com/${repo}/issues/${issueNumber}`;
  try {
    const args = proxy
      ? ['-x', proxy, '-fsSL', '-w', '\n__EFFECTIVE_URL__:%{url_effective}', '--max-time', '12', '-A', 'agent-lavatory-bench', url]
      : ['-fsSL', '-w', '\n__EFFECTIVE_URL__:%{url_effective}', '--max-time', '12', '-A', 'agent-lavatory-bench', url];
    const raw = execFileSync('curl', args, { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    const markerIdx = raw.lastIndexOf('\n__EFFECTIVE_URL__:');
    const html = markerIdx >= 0 ? raw.slice(0, markerIdx) : raw;
    const effectiveUrl = markerIdx >= 0 ? raw.slice(markerIdx + '\n__EFFECTIVE_URL__:'.length).trim() : '';

    if (effectiveUrl.includes('/pull/')) {
      return { issueTitle: '', issueBody: '', isPullRequest: true };
    }

    const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
    const issueTitle = titleMatch ? decodeHtml(titleMatch[1]).replace(/\s*·\s*(?:Issue|Pull Request)\s*#\d+.*$/i, '').replace(/\s*by\s+[^·]+$/i, '').trim() : '';

    let body = '';
    const issueJsonMatch = html.match(/"issue"\s*:\s*\{[\s\S]{0,1200}?"body"\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (issueJsonMatch) {
      try { body = decodeHtml(JSON.parse(`"${issueJsonMatch[1]}"`)); } catch { body = ''; }
    }
    if (!body) {
      const testIdMatch = html.match(/data-testid="issue-body"[\s\S]{0,4000}?class="[^"]*markdown-body[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      if (testIdMatch) body = decodeHtml(testIdMatch[1]);
    }
    if (!body) {
      const classic = html.match(/<td[^>]*class="[^"]*comment-body[^"]*"[^>]*>([\s\S]*?)<\/td>/i);
      if (classic) body = decodeHtml(classic[1]);
    }
    if (PR_CHATTER_RE.test(body)) {
      return { issueTitle: '', issueBody: '', isPullRequest: false, rejectedChatter: true };
    }
    if (body.length > 1800) body = `${body.slice(0, 1800).trimEnd()}\n... [truncated]`;
    return { issueTitle, issueBody: body, isPullRequest: false };
  } catch {
    return { issueTitle: '', issueBody: '', isPullRequest: false };
  }
}

function getMirror(repo) {
  return resolveRepoMirror(`https://github.com/${repo}.git`, { mirrorsDir: MIRRORS_DIR });
}

function testFailToPass({ repoDir, baseCommitSha, mergeCommitSha, goldFiles, testFiles, testRunner, workRoot }) {
  if (testRunner !== 'pytest') return { ok: false, reason: `unsupported testRunner: ${testRunner}` };
  // Include every official pytest test file (test_*.py and *_test.py); never
  // narrow acceptance to a hand-picked subset.
  const pytestTargets = testFiles.filter((f) => f.endsWith('.py') && /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/i.test(f));
  if (pytestTargets.length === 0) return { ok: false, reason: 'no runnable pytest test files' };
  const testCommand = `python -m pytest -q ${pytestTargets.map((f) => `"${f}"`).join(' ')}`;

  // pytest's git archive omits setuptools_scm-generated _version.py.
  let setupCommand = null;
  try {
    execFileSync('git', ['cat-file', '-e', `${baseCommitSha}:src/_pytest`], { cwd: repoDir, stdio: 'ignore' });
    let hasVersion = false;
    try {
      execFileSync('git', ['cat-file', '-e', `${baseCommitSha}:src/_pytest/_version.py`], { cwd: repoDir, stdio: 'ignore' });
      hasVersion = true;
    } catch {
      hasVersion = false;
    }
    if (!hasVersion) setupCommand = pytestVersionSetupCommand();
  } catch {
    setupCommand = null;
  }

  const python = resolveBenchPython({ python: process.env.BENCH_PYTHON || null });
  const result = preflightTask({
    task: {
      id: `pytest-candidate-${baseCommitSha.slice(0, 8)}`,
      repo: 'pytest-dev/pytest',
      language: 'Python',
      baseCommitSha,
      mergeCommitSha,
      goldFiles,
      testFiles: pytestTargets,
      testCommand,
      setupCommand,
    },
    suite: {},
    repoDir,
    python,
    workRoot,
    timeoutMs: 180000,
    setupTimeoutMs: 60000,
  });
  if (!result.ok) {
    return {
      ok: false,
      reason: `preflight ${result.reasonCode || result.status}: ${String(result.reason || '').replace(/\s+/g, ' ').slice(0, 260)}`,
    };
  }
  return { ok: true, testCommand, setupCommand, preflight: result };
}

function mineRecentBugPool(mirrorDir, repo, minYear = 2023) {
  const SEP = '\x1f';
  const REC = '\x1e';
  const logOut = execFileSync('git', ['log', '--first-parent', '-n', '2500', `--format=%H${SEP}%P${SEP}%cI${SEP}%s${SEP}%b${REC}`], {
    cwd: mirrorDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const records = logOut.split(REC).map((r) => r.trim()).filter(Boolean);
  const issueRe = /(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+(?:https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/issues\/|gh-|#)(\d+)/gi;
  const prRe = /^(?:Merge pull request #(\d+))|.*\(#(\d+)\)\s*$/;
  const allParenNumsRe = /\(#(\d+)\)/g;
  const out = [];
  const seen = new Set();

  for (const rec of records) {
    const parts = rec.split(SEP);
    if (parts.length < 4) continue;
    const [sha, parentsRaw, date, subject, body = ''] = parts;
    const year = Number(String(date).slice(0, 4));
    if (year < minYear) continue;
    const parents = parentsRaw.split(' ').filter(Boolean);
    if (!parents[0]) continue;
    if (FEAT_NOISE_RE.test(subject)) continue;

    issueRe.lastIndex = 0;
    const issues = [];
    let m;
    while ((m = issueRe.exec(`${subject}\n${body}`)) !== null) issues.push(Number(m[1]));
    const prMatch = prRe.exec(subject.trim());
    const prNum = prMatch ? Number(prMatch[1] || prMatch[2]) : null;
    allParenNumsRe.lastIndex = 0;
    const subjectRefs = [];
    while ((m = allParenNumsRe.exec(subject)) !== null) {
      const n = Number(m[1]);
      if (n !== prNum) subjectRefs.push(n);
    }
    const issueNum = issues.find((n) => n !== prNum) ?? subjectRefs[0] ?? null;
    if (!issueNum || seen.has(issueNum) || SKIP_ISSUES.has(`${repo}#${issueNum}`)) continue;

    let numstat;
    try {
      numstat = execFileSync('git', ['diff', '--numstat', parents[0], sha], {
        cwd: mirrorDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch { continue; }

    const goldFiles = [];
    const testFiles = [];
    let srcChurn = 0;
    for (const line of numstat.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [a, d, f] = line.split('\t');
      if (!f || a === '-' || d === '-') continue;
      if (isTestFile(f)) testFiles.push(f);
      else if (isSourceFile(f)) {
        goldFiles.push(f);
        srcChurn += (Number(a) || 0) + (Number(d) || 0);
      }
    }
    if (goldFiles.length < 1 || goldFiles.length > 12 || testFiles.length < 1 || srcChurn < 2 || srcChurn > 600) continue;
    if (!testFiles.some((f) => f.endsWith('.py') && /(?:^|\/)test_[^/]+\.py$/i.test(f))) continue;

    seen.add(issueNum);
    out.push({
      mergeCommitSha: sha,
      baseCommitSha: parents[0],
      commitDate: date,
      commitSubject: subject.trim(),
      issueNumber: issueNum,
      prNumber: prNum,
      goldFiles: goldFiles.sort(),
      testFiles: testFiles.sort(),
      srcChurn,
      uniqueSrcDirs: new Set(goldFiles.map((f) => path.posix.dirname(f))).size,
    });
    if (out.length >= 45) break;
  }
  return out;
}

function main() {
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-core9-verify-'));
  const proxy = PROXY_URL;
  const targets = [
    { repo: 'pytest-dev/pytest', repoTier: 'medium', lang: 'Python', testRunner: 'pytest', minYear: 2024, perBand: 2 },
  ];

  const curatedTasks = [];
  const repoMetas = [];

  try {
    for (const spec of targets) {
      const mirrorDir = getMirror(spec.repo);
      if (!mirrorDir) {
        console.warn(`Missing mirror for ${spec.repo}`);
        continue;
      }
      console.log(`Mining recent bug pool for ${spec.repo} (>= ${spec.minYear})...`);
      const pool = mineRecentBugPool(mirrorDir, spec.repo, spec.minYear);
      console.log(`  pool size: ${pool.length}`);

      const cmp = (a, b) => (a.goldFiles.length - b.goldFiles.length) || (a.uniqueSrcDirs - b.uniqueSrcDirs) || (a.srcChurn - b.srcChurn);
      const sorted = [...pool].sort(cmp);

      // Partition into 3 complexity bands and pick first verified Fail-to-Pass + real issueBody >= 80 chars from each
      const n = sorted.length;
      const bands = [
        { fixTier: 'small', items: sorted.slice(0, Math.max(1, Math.floor(n * 0.4))).reverse() },
        { fixTier: 'medium', items: sorted.slice(Math.floor(n * 0.4), Math.max(Math.floor(n * 0.4) + 1, Math.floor(n * 0.72))).reverse() },
        { fixTier: 'large', items: sorted.slice(Math.floor(n * 0.72)).reverse() },
      ];

      let pickedForRepo = 0;
      const bandTarget = spec.perBand || 1;
      for (const band of bands) {
        let pickedForBand = 0;
        for (const cand of band.items) {
          if (pickedForBand >= bandTarget) break;
          const f2p = testFailToPass({
            repoDir: mirrorDir,
            baseCommitSha: cand.baseCommitSha,
            mergeCommitSha: cand.mergeCommitSha,
            goldFiles: cand.goldFiles,
            testFiles: cand.testFiles,
            testRunner: spec.testRunner,
            workRoot,
          });
          if (!f2p.ok) {
            console.log(`    [skip ${band.fixTier} #${cand.issueNumber}] ${f2p.reason}`);
            continue;
          }
          const { issueTitle, issueBody, isPullRequest, rejectedChatter } = fetchIssueBody(spec.repo, cand.issueNumber, proxy);
          if (isPullRequest) {
            console.log(`    [skip ${band.fixTier} #${cand.issueNumber}] redirected to PR`);
            continue;
          }
          if (rejectedChatter) {
            console.log(`    [skip ${band.fixTier} #${cand.issueNumber}] rejected PR chatter noise`);
            continue;
          }
          if (!issueBody || issueBody.length < 120) {
            console.log(`    [skip ${band.fixTier} #${cand.issueNumber}] issueBody too short (${issueBody.length})`);
            continue;
          }
          const slug = spec.repo.toLowerCase().replace(/[^a-z0-9]+/g, '-');
          const code = band.fixTier[0].toUpperCase();
          const found = {
            id: `${slug}-${code}-${cand.issueNumber}`,
            repo: spec.repo,
            repoUrl: `https://github.com/${spec.repo}.git`,
            repoTier: spec.repoTier,
            language: spec.lang,
            tier: `Core-${spec.repoTier[0].toUpperCase()}-${code}`,
            fixTier: band.fixTier,
            mode: 'fix',
            issueNumber: cand.issueNumber,
            prNumber: cand.prNumber,
            issueUrl: `https://github.com/${spec.repo}/issues/${cand.issueNumber}`,
            issueTitle: issueTitle || cand.commitSubject,
            issueBody,
            commitSubject: cand.commitSubject,
            commitDate: cand.commitDate,
            baseCommitSha: cand.baseCommitSha,
            mergeCommitSha: cand.mergeCommitSha,
            goldFiles: cand.goldFiles,
            testFiles: cand.testFiles,
            srcChurn: cand.srcChurn,
            uniqueSrcDirs: cand.uniqueSrcDirs,
            testCommand: f2p.testCommand,
            setupCommand: f2p.setupCommand || null,
            verifiedFailToPass: true,
            prompt: `Fix GitHub issue #${cand.issueNumber} in ${spec.repo}: "${issueTitle || cand.commitSubject}"\n\nIssue description:\n${issueBody}\n\nDiagnose the root cause in this checkout, implement the minimal correct fix, add or update relevant unit tests, and run the relevant test command to verify. Do NOT use any network calls.`,
          };
          console.log(`    [VERIFIED] ${found.id} (${cand.goldFiles.length}f/${cand.srcChurn}L, body=${issueBody.length}c)`);
          curatedTasks.push(found);
          pickedForBand += 1;
          pickedForRepo += 1;
        }
      }

      if (pickedForRepo > 0) {
        repoMetas.push({
          repo: spec.repo,
          repoUrl: `https://github.com/${spec.repo}.git`,
          repoTier: spec.repoTier,
          language: spec.lang,
          license: 'MIT',
          verifiedSlices: pickedForRepo,
        });
      }
    }

    const suite = {
      suiteId: 'core-verified-v1',
      title: 'Agent Lavatory — Fail-to-Pass Verified MIT Bug-Fix Core Suite',
      generatedAt: new Date().toISOString(),
      offlineRule: 'STRICT OFFLINE RULE: Do NOT use web_search, web_fetch, curl, or any network call. Work strictly inside the workspace.',
      repos: repoMetas,
      tasks: curatedTasks,
    };

    fs.mkdirSync(path.dirname(DEFAULT_OUT), { recursive: true });
    fs.writeFileSync(DEFAULT_OUT, JSON.stringify(suite, null, 2), 'utf8');

    const md = [
      `# Verified Fail-to-Pass Core Bug-Fix Suite (\`${suite.suiteId}\`)`,
      '',
      `- **Generated**: \`${suite.generatedAt}\``,
      `- **Verified Slices**: \`${suite.tasks.length}\` across \`${suite.repos.length}\` SPDX-MIT repos (100% locally verified \`base -> FAIL\`, \`fix -> PASS\`)`,
      '',
      '| Slice ID | Repo | Repo Tier | Fix Tier | Issue | Gold Files | Churn | Body Chars | Test Command |',
      '|---|---|---|---|---|---:|---:|---:|---|',
      ...suite.tasks.map((t) =>
        `| \`${t.id}\` | ${t.repo} | \`${t.repoTier}\` | \`${t.fixTier}\` | [#${t.issueNumber}](${t.issueUrl}) ${t.issueTitle.replace(/\|/g, '\\|').slice(0, 50)} | ${t.goldFiles.length} | ${t.srcChurn} | ${t.issueBody.length} | \`${t.testCommand}\` |`,
      ),
      '',
    ].join('\n');
    fs.mkdirSync(path.dirname(DEFAULT_CATALOG), { recursive: true });
    fs.writeFileSync(DEFAULT_CATALOG, md, 'utf8');

    console.log(`Wrote ${DEFAULT_OUT} (${suite.tasks.length} verified Fail-to-Pass slices)`);
    console.log(`Wrote ${DEFAULT_CATALOG}`);
  } finally {
    try { fs.rmSync(workRoot, { recursive: true, force: true }); } catch {}
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
