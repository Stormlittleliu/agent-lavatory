#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const DEFAULT_SUITE = path.join(REPO_ROOT, 'bench', 'suites', 'yaml-v1.json');
const LAV_RULE_PATH = path.join(REPO_ROOT, 'plugin', 'rules', 'AGENTS.md');

function parseArgs(argv) {
  const opts = {
    suite: DEFAULT_SUITE,
    arms: ['bare', 'naive-agents', 'lavatory'],
    tasks: null,
    workDir: path.join(os.tmpdir(), 'lav-bench'),
    cacheRepo: null,
    lavatorySeed: null,
    dshBin: process.env.DSH_BIN || 'dsh',
    dryRun: false,
    analyze: false,
    timeoutMs: 300000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--suite' && next) { opts.suite = path.resolve(next); i += 1; }
    else if (a === '--arms' && next) { opts.arms = next.split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (a === '--tasks' && next) { opts.tasks = next.split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (a === '--work-dir' && next) { opts.workDir = path.resolve(next); i += 1; }
    else if (a === '--cache-repo' && next) { opts.cacheRepo = path.resolve(next); i += 1; }
    else if (a === '--lavatory-seed' && next) { opts.lavatorySeed = path.resolve(next); i += 1; }
    else if (a === '--dsh-bin' && next) { opts.dshBin = next; i += 1; }
    else if (a === '--timeout-ms' && next) { opts.timeoutMs = Number(next) || 300000; i += 1; }
    else if (a === '--dry-run') { opts.dryRun = true; }
    else if (a === '--analyze') { opts.analyze = true; }
  }
  return opts;
}

function listTreeSummary(rootDir, maxDepth = 2) {
  const lines = [];
  const walk = (dir, depth, prefix) => {
    if (depth > maxDepth) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => !['.git', 'node_modules', '.lavatory', 'dist', 'build'].includes(e.name))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      lines.push(`${prefix}${e.name}${e.isDirectory() ? '/' : ''}`);
      if (e.isDirectory() && depth < maxDepth) {
        walk(path.join(dir, e.name), depth + 1, `${prefix}  `);
      }
    }
  };
  walk(rootDir, 0, '');
  return lines.join('\n');
}

export function generateNaiveAgentsMd(repoDir, suite) {
  const tree = listTreeSummary(repoDir, 2);
  let pkgInfo = '';
  const pkgPath = path.join(repoDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = Object.entries(pkg.scripts || {})
        .slice(0, 12)
        .map(([k, v]) => `- \`npm run ${k}\`: \`${v}\``)
        .join('\n');
      pkgInfo = `## Package & Scripts\n- Name: \`${pkg.name || 'unknown'}\`\n- Version: \`${pkg.version || 'unknown'}\`\n${scripts}\n`;
    } catch {
      pkgInfo = '';
    }
  }
  return [
    `# Repository Guide (${suite.suiteId})`,
    '',
    'This file provides a broad architectural overview of the repository for coding agents.',
    'Before making any changes, carefully inspect the relevant source modules, understand all surrounding helpers, and verify behavior with the project test suite.',
    '',
    '## High-Level Architecture',
    '- Review the directory layout below before locating target files.',
    '- Inspect neighboring files and shared utilities in the same folder to avoid missing conventions or edge cases.',
    '- Follow existing TypeScript/JavaScript formatting and error-handling patterns strictly.',
    '- Keep public exports, types, and unit tests aligned whenever behavior changes.',
    '- Run thorough verification and edge-case checks after any code modification.',
    '',
    pkgInfo,
    '## Directory Layout (depth 2)',
    '```text',
    tree,
    '```',
    '',
    '## Coding & Review Checklist',
    '1. Confirm current `git status` and repository layout.',
    '2. Read related modules and tests before editing or concluding localization.',
    '3. Double-check edge cases, compatibility modes, and serialization/parsing invariants.',
    '4. Avoid leaving temporary scripts or stray markdown notes behind.',
    '',
  ].join('\n');
}

function copyDirRecursive(src, dst) {
  fs.cpSync(src, dst, { recursive: true, force: true });
}

function runGit(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function ensureBaseCheckout(repoUrl, baseCommit, opts, baseDir) {
  if (opts.cacheRepo && fs.existsSync(opts.cacheRepo)) {
    return opts.cacheRepo;
  }
  if (!fs.existsSync(path.join(baseDir, '.git'))) {
    fs.mkdirSync(path.dirname(baseDir), { recursive: true });
    execFileSync('git', ['clone', '--no-checkout', repoUrl, baseDir], { stdio: 'inherit' });
  }
  if (baseCommit) {
    try {
      runGit(['cat-file', '-e', `${baseCommit}^{commit}`], baseDir);
    } catch {
      runGit(['fetch', 'origin', baseCommit], baseDir);
    }
    runGit(['checkout', '--detach', baseCommit], baseDir);
  }
  return baseDir;
}

function repoSlugFromUrl(repoUrl) {
  const m = String(repoUrl || '').match(/[:/]([^/:]+\/[^/:]+?)(?:\.git)?$/);
  return (m ? m[1] : 'repo').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function prepareArmWorkspace(arm, sourceRepoDir, armDir, suite, baseCommit, opts) {
  if (fs.existsSync(armDir)) {
    fs.rmSync(armDir, { recursive: true, force: true });
  }
  fs.mkdirSync(path.dirname(armDir), { recursive: true });
  if (fs.existsSync(path.join(sourceRepoDir, '.git'))) {
    execFileSync('git', ['clone', '--local', '--shared', sourceRepoDir, armDir], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (baseCommit) {
      try {
        runGit(['checkout', '--detach', baseCommit], armDir);
      } catch {
        // Allow local cache repos that are already on a custom snapshot.
      }
    }
  } else {
    copyDirRecursive(sourceRepoDir, armDir);
  }

  // Ensure clean baseline without pre-existing AGENTS.md/.lavatory unless arm adds them
  if (arm === 'naive-agents') {
    fs.writeFileSync(path.join(armDir, 'AGENTS.md'), generateNaiveAgentsMd(armDir, suite), 'utf8');
  } else if (arm === 'lavatory') {
    if (opts.lavatorySeed && fs.existsSync(opts.lavatorySeed)) {
      copyDirRecursive(opts.lavatorySeed, path.join(armDir, '.lavatory'));
    } else {
      fs.mkdirSync(path.join(armDir, '.lavatory'), { recursive: true });
    }
    if (fs.existsSync(LAV_RULE_PATH)) {
      fs.copyFileSync(LAV_RULE_PATH, path.join(armDir, 'AGENTS.md'));
    }
  }
}

function buildPrompt(task, arm, suite) {
  const parts = [];
  if (arm === 'lavatory' && fs.existsSync(LAV_RULE_PATH)) {
    parts.push(fs.readFileSync(LAV_RULE_PATH, 'utf8').trim());
    parts.push('');
  }
  parts.push(suite.offlineRule || 'STRICT OFFLINE RULE: Do NOT use web_search, web_fetch, curl, or any network call.');
  parts.push('');
  parts.push(task.prompt);
  return parts.join('\n');
}

function runDshOnce({ dshBin, cwd, prompt, outDir, timeoutMs }) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'prompt.txt'), prompt, 'utf8');
  const res = spawnSync(
    dshBin,
    ['headless', '--json', '--cwd', cwd, '--prompt', prompt],
    {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      shell: process.platform === 'win32',
    },
  );
  fs.writeFileSync(path.join(outDir, 'stdout.jsonl'), res.stdout || '', 'utf8');
  fs.writeFileSync(path.join(outDir, 'stderr.log'), res.stderr || '', 'utf8');
  const result = {
    ok: res.status === 0,
    exitCode: res.status,
    error: res.error ? res.error.message : null,
  };
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
  return result;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const suite = JSON.parse(fs.readFileSync(opts.suite, 'utf8'));
  const selectedTasks = opts.tasks
    ? suite.tasks.filter((t) => opts.tasks.includes(t.id))
    : suite.tasks;

  if (selectedTasks.length === 0) {
    process.stderr.write(`No matching tasks in suite ${suite.suiteId}\n`);
    process.exit(1);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runRoot = path.join(opts.workDir, suite.suiteId, stamp);
  fs.mkdirSync(runRoot, { recursive: true });

  const plan = {
    suiteId: suite.suiteId,
    title: suite.title,
    baseCommit: suite.baseCommit,
    runRoot,
    dryRun: opts.dryRun,
    arms: opts.arms,
    tasks: selectedTasks.map((t) => t.id),
    runs: [],
  };

  if (opts.dryRun) {
    for (const task of selectedTasks) {
      const taskRepoUrl = task.repoUrl || suite.repoUrl;
      const taskBaseCommit = task.baseCommitSha || task.baseCommit || suite.baseCommit;
      for (const arm of opts.arms) {
        const armDir = path.join(runRoot, 'workspaces', `${task.id}-${arm}`);
        const traceDir = path.join(runRoot, 'traces', `${task.id}-${arm}`);
        const prompt = buildPrompt(task, arm, suite);
        plan.runs.push({
          taskId: task.id,
          repo: task.repo || null,
          repoUrl: taskRepoUrl || null,
          baseCommitSha: taskBaseCommit || null,
          tier: task.tier,
          fixTier: task.fixTier || null,
          arm,
          label: `${arm} (${task.id})`,
          harness: 'dsh',
          cwd: armDir,
          trace: path.join(traceDir, 'stdout.jsonl'),
          goldFiles: task.goldFiles,
          testFiles: task.testFiles || [],
          requiredConstraints: task.requiredConstraints || [],
          promptPreviewBytes: Buffer.byteLength(prompt, 'utf8'),
        });
      }
    }
    const manifestPath = path.join(runRoot, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(plan, null, 2), 'utf8');
    process.stdout.write(`${JSON.stringify({ ok: true, dryRun: true, manifestPath, runCount: plan.runs.length }, null, 2)}\n`);
    return;
  }

  for (const task of selectedTasks) {
    const taskRepoUrl = task.repoUrl || suite.repoUrl;
    const taskBaseCommit = task.baseCommitSha || task.baseCommit || suite.baseCommit;
    const cacheSlug = suite.repoUrl && !task.repoUrl ? suite.suiteId : repoSlugFromUrl(taskRepoUrl);
    const baseDir = ensureBaseCheckout(taskRepoUrl, taskBaseCommit, opts, path.join(opts.workDir, 'cache', cacheSlug));
    for (const arm of opts.arms) {
      const armDir = path.join(runRoot, 'workspaces', `${task.id}-${arm}`);
      const traceDir = path.join(runRoot, 'traces', `${task.id}-${arm}`);
      prepareArmWorkspace(arm, baseDir, armDir, suite, taskBaseCommit, opts);
      const prompt = buildPrompt(task, arm, suite);
      const outcome = runDshOnce({
        dshBin: opts.dshBin,
        cwd: armDir,
        prompt,
        outDir: traceDir,
        timeoutMs: opts.timeoutMs,
      });
      plan.runs.push({
        taskId: task.id,
        repo: task.repo || null,
        repoUrl: taskRepoUrl || null,
        baseCommitSha: taskBaseCommit || null,
        tier: task.tier,
        fixTier: task.fixTier || null,
        arm,
        label: arm,
        harness: 'dsh',
        trace: path.join(traceDir, 'stdout.jsonl'),
        goldFiles: task.goldFiles,
        testFiles: task.testFiles || [],
        requiredConstraints: task.requiredConstraints || [],
        ok: outcome.ok,
      });
    }
  }

  const manifestPath = path.join(runRoot, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(plan, null, 2), 'utf8');

  if (opts.analyze) {
    const analyzeScript = path.join(REPO_ROOT, 'bench', 'analyze.mjs');
    execFileSync(process.execPath, [
      analyzeScript,
      '--manifest', manifestPath,
      '--out-md', path.join(runRoot, 'report.md'),
      '--out-html', path.join(runRoot, 'report.html'),
      '--out-json', path.join(runRoot, 'report.json'),
    ], { stdio: 'inherit' });
  }

  process.stdout.write(`${JSON.stringify({ ok: true, dryRun: false, manifestPath, runCount: plan.runs.length }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
