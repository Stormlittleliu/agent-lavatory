import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { generateNaiveAgentsMd } from '../run-dsh.mjs';
import { OFFLINE_PATCH_PATH, buildScrubbedEnv, loadRuntimePin, materializeRepDshHome } from '../env/dsh-env.mjs';
import { parseDshTrace } from '../adapters/dsh.mjs';
import { analyzeTrace } from '../analyze.mjs';
import { estimateCostUSD } from './aggregate.mjs';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const CLI_ENTRY = path.join(REPO_ROOT, 'src', 'cli', 'cli.mjs');

function walkFiles(rootDir) {
  const out = [];
  if (!fs.existsSync(rootDir)) return out;
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, abs).split(path.sep).join('/');
        out.push({ abs, rel });
      }
    }
  };
  walk(rootDir);
  return out;
}

export function computeDirSnapshotHash(dir) {
  const files = walkFiles(dir);
  const master = crypto.createHash('sha256');
  let totalBytes = 0;
  const entries = [];

  for (const f of files) {
    const buf = fs.readFileSync(f.abs);
    const fileHash = crypto.createHash('sha256').update(buf).digest('hex');
    totalBytes += buf.length;
    master.update(`${f.rel}\0${fileHash}\0${buf.length}\n`);
    entries.push({ path: f.rel, sha256: fileHash, bytes: buf.length });
  }

  return {
    snapshotHash: master.digest('hex'),
    fileCount: entries.length,
    totalBytes,
    files: entries,
  };
}

function runEndogenousDshBuilder({ dshEnv, bareProfileTemplate, workspaceDir, promptText, tmpDir, dshHomeDir, timeoutSec = 300, retries = 2 }) {
  const maxAttempts = 1 + Math.max(0, retries);
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      if (attempt > 1) {
        const waitMs = 5000 * (attempt - 1);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
      }
      if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
      if (fs.existsSync(dshHomeDir)) fs.rmSync(dshHomeDir, { recursive: true, force: true });
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.mkdirSync(dshHomeDir, { recursive: true });
      materializeRepDshHome({
        templateDshHome: bareProfileTemplate.templateDshHome,
        profileName: bareProfileTemplate.profileName,
        repDshHome: dshHomeDir,
      });
      const env = buildScrubbedEnv({ dshHome: dshHomeDir, tmpDir });
      const args = [
        '--profile', bareProfileTemplate.profileName,
        '--patch', OFFLINE_PATCH_PATH,
        '--permission-mode', 'workspace-write',
        '--approval-policy', 'never',
        '--json',
        '-',
      ];
      const stdout = execFileSync(dshEnv.dshBin, args, {
        cwd: workspaceDir,
        env,
        input: promptText,
        encoding: 'utf8',
        timeout: timeoutSec * 1000,
        maxBuffer: 32 * 1024 * 1024,
        shell: process.platform === 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const stdoutPath = path.join(tmpDir, 'builder-stdout.jsonl');
      fs.writeFileSync(stdoutPath, stdout || '', 'utf8');
      const ir = parseDshTrace(stdoutPath, { dshSessionsRoot: path.join(dshHomeDir, 'sessions') });
      const analyzed = analyzeTrace(ir, { id: 'builder', arm: 'builder' });
      const pin = loadRuntimePin();
      if ((analyzed.metrics.stepsTotal || 0) <= 0) {
        throw new Error('Builder session produced 0 steps');
      }
      return {
        buildTokens: analyzed.metrics.totalTokens || 0,
        buildCostUSD: estimateCostUSD(analyzed.metrics, pin.pricingUSDPerMTok),
        buildWallSeconds: analyzed.wallSeconds ?? null,
        buildSteps: analyzed.metrics.stepsTotal || 0,
      };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('runEndogenousDshBuilder failed after retries');
}

export function freezeSnapshot({ builderSpec, repoDir, snapshotDir, repoMeta = {}, suite = {}, dshEnv = null, bareProfileTemplate = null }) {
  if (!builderSpec || !builderSpec.id) {
    throw new Error('builderSpec.id is required');
  }
  const filesDir = path.join(snapshotDir, 'files');
  const metaPath = path.join(snapshotDir, 'snapshot.json');

  // Reset snapshot directory so every freeze is deterministic and immutable
  if (fs.existsSync(snapshotDir)) {
    fs.rmSync(snapshotDir, { recursive: true, force: true });
  }
  fs.mkdirSync(filesDir, { recursive: true });

  let buildMeta = {
    buildTokens: builderSpec.buildTokens ?? 0,
    buildCostUSD: builderSpec.buildCostUSD ?? 0,
    buildWallSeconds: null,
    buildSteps: 0,
  };

  const kind = builderSpec.kind || 'none';
  if (kind === 'none') {
    // Empty snapshot (baseline column)
  } else if (kind === 'naive-agents-md') {
    const content = generateNaiveAgentsMd(repoDir, {
      suiteId: repoMeta.repo || suite.suiteId || 'repo',
    });
    fs.writeFileSync(path.join(filesDir, 'AGENTS.md'), content, 'utf8');
  } else if (kind === 'llm-agents-md') {
    if (!dshEnv || !bareProfileTemplate) {
      throw new Error(`Builder "${builderSpec.id}" (llm-agents-md) requires live dshEnv and bareProfileTemplate`);
    }
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-build-agents-'));
    try {
      const wsDir = path.join(tmpRoot, 'ws');
      const tmpDir = path.join(tmpRoot, 'tmp');
      const dshHomeDir = path.join(tmpRoot, 'dsh-home');
      fs.mkdirSync(wsDir, { recursive: true });
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.cpSync(repoDir, wsDir, { recursive: true, force: true, filter: (src) => !src.includes(`${path.sep}.git`) && !src.includes(`${path.sep}node_modules`) });
      const prompt = [
        'STRICT OFFLINE RULE: Do NOT use web_search, web_fetch, curl, or any network call.',
        'Explore this repository and write a concise, high-signal `AGENTS.md` at the repository root (under 120 lines) to help future coding agents navigate the repo accurately: architecture overview, key directory layout, non-obvious gotchas/invariants, and how to run tests. Do NOT modify any other files.',
      ].join('\n\n');
      buildMeta = runEndogenousDshBuilder({ dshEnv, bareProfileTemplate, workspaceDir: wsDir, promptText: prompt, tmpDir, dshHomeDir, timeoutSec: builderSpec.timeoutSec || 300 });
      const generated = path.join(wsDir, 'AGENTS.md');
      if (!fs.existsSync(generated)) {
        throw new Error(`Builder "${builderSpec.id}" did not produce AGENTS.md`);
      }
      fs.copyFileSync(generated, path.join(filesDir, 'AGENTS.md'));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  } else if (kind === 'lavatory-onboard') {
    if (!dshEnv || !bareProfileTemplate) {
      throw new Error(`Builder "${builderSpec.id}" (lavatory-onboard) requires live dshEnv and bareProfileTemplate`);
    }
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-build-onboard-'));
    try {
      const wsDir = path.join(tmpRoot, 'ws');
      const tmpDir = path.join(tmpRoot, 'tmp');
      const dshHomeDir = path.join(tmpRoot, 'dsh-home');
      fs.mkdirSync(wsDir, { recursive: true });
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.cpSync(repoDir, wsDir, { recursive: true, force: true, filter: (src) => !src.includes(`${path.sep}.git`) && !src.includes(`${path.sep}node_modules`) });
      execFileSync(process.execPath, [CLI_ENTRY, 'init'], { cwd: wsDir, stdio: ['ignore', 'pipe', 'pipe'] });
      const prepOut = execFileSync(process.execPath, [CLI_ENTRY, 'prep'], { cwd: wsDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const onboardPrompt = execFileSync(process.execPath, [CLI_ENTRY, 'onboard-prompt'], { cwd: wsDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const prompt = [
        'STRICT OFFLINE RULE: Do NOT use web_search, web_fetch, curl, or any network call.',
        onboardPrompt.trim(),
        'Here is the deterministic 0-LLM `lav prep` output for this repository:',
        prepOut.trim(),
        'Save 5-8 concise, high-signal cards (at least 2 `note:negative` watchouts!) and 1 Focus using `node .lavatory/tools/lav.mjs apply --stdin --strict`. Do NOT modify any source files or create stray markdown docs.',
      ].join('\n\n');
      buildMeta = runEndogenousDshBuilder({ dshEnv, bareProfileTemplate, workspaceDir: wsDir, promptText: prompt, tmpDir, dshHomeDir, timeoutSec: builderSpec.timeoutSec || 360 });
      const handoffPath = path.join(wsDir, '.lavatory', 'HANDOFF.md');
      if (!fs.existsSync(handoffPath) || fs.statSync(handoffPath).size <= 200) {
        throw new Error(`Builder "${builderSpec.id}" did not produce a valid .lavatory/HANDOFF.md (>200 bytes)`);
      }
      fs.cpSync(path.join(wsDir, '.lavatory'), path.join(filesDir, '.lavatory'), { recursive: true, force: true });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  } else if (kind === 'lavatory-seed') {
    const targetLav = path.join(filesDir, '.lavatory');
    if (builderSpec.seedDir && fs.existsSync(builderSpec.seedDir)) {
      fs.cpSync(path.resolve(builderSpec.seedDir), targetLav, { recursive: true, force: true });
    } else if (builderSpec.autoInit) {
      const tmpInit = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-snap-init-'));
      try {
        execFileSync(process.execPath, [CLI_ENTRY, 'init'], { cwd: tmpInit, stdio: ['ignore', 'pipe', 'pipe'] });
        fs.cpSync(path.join(tmpInit, '.lavatory'), targetLav, { recursive: true, force: true });
      } finally {
        fs.rmSync(tmpInit, { recursive: true, force: true });
      }
    } else {
      throw new Error(`Builder "${builderSpec.id}" (lavatory-seed) requires seedDir or autoInit: true`);
    }
  } else if (kind === 'external-dir') {
    if (!builderSpec.sourceDir || !fs.existsSync(builderSpec.sourceDir)) {
      throw new Error(`Builder "${builderSpec.id}" (external-dir) missing sourceDir: ${builderSpec.sourceDir}`);
    }
    const mountRel = builderSpec.mountPath ? String(builderSpec.mountPath).replace(/^[\\/]+/, '') : '';
    const dst = mountRel ? path.join(filesDir, mountRel) : filesDir;
    fs.mkdirSync(dst, { recursive: true });
    fs.cpSync(path.resolve(builderSpec.sourceDir), dst, { recursive: true, force: true });
  } else if (kind === 'external-cmd') {
    if (!builderSpec.command) {
      throw new Error(`Builder "${builderSpec.id}" (external-cmd) requires command`);
    }
    const tmpWork = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-snap-cmd-'));
    try {
      execFileSync(builderSpec.command, {
        cwd: tmpWork,
        shell: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          BENCH_REPO_DIR: path.resolve(repoDir),
          BENCH_SNAPSHOT_DIR: path.resolve(filesDir),
          BENCH_BUILDER_ID: builderSpec.id,
        },
      });
    } finally {
      fs.rmSync(tmpWork, { recursive: true, force: true });
    }
  } else {
    throw new Error(`Unsupported builder kind "${kind}" for builder "${builderSpec.id}"`);
  }

  const digest = computeDirSnapshotHash(filesDir);
  const meta = {
    builderId: builderSpec.id,
    label: builderSpec.label || builderSpec.id,
    version: builderSpec.version || null,
    kind,
    repo: repoMeta.repo || null,
    baseCommitSha: repoMeta.baseCommitSha || null,
    snapshotHash: digest.snapshotHash,
    fileCount: digest.fileCount,
    totalBytes: digest.totalBytes,
    buildTokens: buildMeta.buildTokens,
    buildCostUSD: buildMeta.buildCostUSD,
    buildWallSeconds: buildMeta.buildWallSeconds,
    buildSteps: buildMeta.buildSteps,
    files: digest.files,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
  return meta;
}

export function readSnapshotMeta(snapshotDir) {
  const metaPath = path.join(snapshotDir, 'snapshot.json');
  if (!fs.existsSync(metaPath)) {
    throw new Error(`Snapshot metadata missing: ${metaPath}`);
  }
  return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
}

export function materializeSnapshot(snapshotDir, workspaceDir) {
  const meta = readSnapshotMeta(snapshotDir);
  const filesDir = path.join(snapshotDir, 'files');
  const actual = computeDirSnapshotHash(filesDir);
  if (actual.snapshotHash !== meta.snapshotHash) {
    const err = new Error(
      `SNAPSHOT_HASH_MISMATCH for builder "${meta.builderId}": expected ${meta.snapshotHash}, got ${actual.snapshotHash}`,
    );
    err.code = 'SNAPSHOT_HASH_MISMATCH';
    throw err;
  }
  if (actual.fileCount > 0) {
    fs.cpSync(filesDir, workspaceDir, { recursive: true, force: true });
  }
  return meta;
}
