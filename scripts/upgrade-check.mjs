#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROUNDS = Number(process.env.LAVATORY_UPGRADE_ROUNDS || 10);
const PACKAGE_NAME = 'agent-lavatory';
const OLD_VERSION = '0.1.0';
const CANDIDATE_VERSION = '0.2.0';
const OLD_REF = '5d14373';
const FORBIDDEN_RE = /(^|\/)(\.lavatory|\.git|test|\.env)|\.sqlite/i;
const REQUIRED_NPM_FLAGS = ['--offline', '--no-audit', '--no-fund'];
const SKIP_NAMES = new Set(['.lavatory', '.git', 'test', 'node_modules', '.env']);

const assert = (condition, message) => {
  if (!condition) {
    throw new Error(message);
  }
};

if (!Number.isSafeInteger(ROUNDS) || ROUNDS < 1) {
  throw new Error(`LAVATORY_UPGRADE_ROUNDS must be a positive integer, got ${String(process.env.LAVATORY_UPGRADE_ROUNDS)}`);
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(scriptDir, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lavatory-upgrade-10x-'));
const startedAt = Date.now();

function quoteCmdArg(value) {
  const text = String(value);
  if (text.length === 0) return '""';
  if (!/[\s"&<>|^()%!]/.test(text)) return text;
  return `"${text.replaceAll('"', '\\"')}"`;
}

function commandFailure(command, args, result) {
  if (result.error) {
    return new Error(`${command} ${args.join(' ')} failed to start: ${result.error.message}`);
  }
  const detail = [result.stderr, result.stdout]
    .filter((part) => typeof part === 'string' && part.trim().length > 0)
    .join('\n')
    .trim();
  const status = result.status !== null ? `exit ${result.status}` : `signal ${String(result.signal)}`;
  return new Error(`${command} ${args.join(' ')} failed with ${status}${detail ? `:\n${detail}` : ''}`);
}

function runNpm(args, cwd) {
  const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  let finalArgs = [...args];
  const subcommand = finalArgs[0];
  if (subcommand === 'install' || subcommand === 'uninstall') {
    const missing = REQUIRED_NPM_FLAGS.filter((flag) => !finalArgs.includes(flag));
    finalArgs = [subcommand, ...missing, ...finalArgs.slice(1)];
  }
  const isWindows = process.platform === 'win32';
  const childArgs = isWindows ? finalArgs.map(quoteCmdArg) : finalArgs;
  const env = {
    ...process.env,
    npm_config_offline: 'true',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
  };
  const result = spawnSync(npmCommand, childArgs, {
    cwd,
    env,
    encoding: 'utf8',
    shell: isWindows,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw commandFailure(npmCommand, finalArgs, result);
  }
  return result;
}

function runTool(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? workspace,
    env: process.env,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw commandFailure(command, args, result);
  }
  return result;
}

function runLav(lavBin, args, cwd, env, label) {
  assert(fs.existsSync(lavBin), `${label}: lavatory bin is missing at ${lavBin}`);
  const isWindows = process.platform === 'win32';
  const command = isWindows ? quoteCmdArg(lavBin) : lavBin;
  const childArgs = isWindows ? args.map(quoteCmdArg) : args;
  const result = spawnSync(command, childArgs, {
    cwd,
    env,
    encoding: 'utf8',
    shell: isWindows,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw commandFailure(lavBin, args, result);
  }
  return result;
}

function parseJsonOutput(result, label) {
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(
      `${label}: expected JSON stdout (${error instanceof Error ? error.message : String(error)})` +
      `\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function verifyTarball(tarball, label) {
  const listing = runTool('tar', ['-tzf', tarball], { cwd: tmp });
  const entries = listing.stdout.split(/\r?\n/).filter((entry) => entry.length > 0);
  const forbidden = entries.filter((entry) => FORBIDDEN_RE.test(entry.replaceAll('\\', '/')));
  assert(
    forbidden.length === 0,
    `${label} tarball contains forbidden files (${forbidden.length}): ${forbidden.slice(0, 10).join(', ')}`,
  );
  return {
    sha256: sha256File(tarball),
    forbiddenCount: forbidden.length,
  };
}

function packDirectory(sourceDir, packsDir, label) {
  fs.mkdirSync(packsDir, { recursive: true });
  runNpm(['pack', '--pack-destination', packsDir], sourceDir);
  const tarballs = fs.readdirSync(packsDir)
    .filter((name) => name.endsWith('.tgz'))
    .sort();
  assert(
    tarballs.length === 1,
    `${label} pack: expected exactly one .tgz in ${packsDir}, found ${tarballs.length}`,
  );
  return path.join(packsDir, tarballs[0]);
}

function shouldSkipName(name) {
  return SKIP_NAMES.has(name) || /^\.env(?:\.|$)/i.test(name) || /\.sqlite/i.test(name);
}

function copyRecursive(sourcePath, targetPath) {
  const name = path.basename(sourcePath);
  if (shouldSkipName(name)) {
    return;
  }
  const stat = fs.lstatSync(sourcePath);
  if (stat.isSymbolicLink()) {
    const followed = fs.statSync(sourcePath);
    if (followed.isFile()) {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.copyFileSync(sourcePath, targetPath);
    } else if (followed.isDirectory()) {
      fs.mkdirSync(targetPath, { recursive: true });
      for (const entry of fs.readdirSync(sourcePath, { withFileTypes: true })) {
        if (shouldSkipName(entry.name)) continue;
        copyRecursive(path.join(sourcePath, entry.name), path.join(targetPath, entry.name));
      }
    }
    return;
  }
  if (stat.isDirectory()) {
    fs.mkdirSync(targetPath, { recursive: true });
    for (const entry of fs.readdirSync(sourcePath, { withFileTypes: true })) {
      if (shouldSkipName(entry.name)) continue;
      copyRecursive(path.join(sourcePath, entry.name), path.join(targetPath, entry.name));
    }
    return;
  }
  if (stat.isFile()) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.copyFileSync(sourcePath, targetPath);
  }
}

function buildCandidateSource(candidateSource) {
  fs.mkdirSync(candidateSource, { recursive: true });
  const workspacePackage = JSON.parse(
    fs.readFileSync(path.join(workspace, 'package.json'), 'utf8'),
  );
  assert(
    workspacePackage.name === PACKAGE_NAME,
    `workspace package.name must be ${PACKAGE_NAME}, got ${String(workspacePackage.name)}`,
  );
  const entries = [
    ...(Array.isArray(workspacePackage.files) ? workspacePackage.files : []),
    'package.json',
    'README.md',
    'LICENSE',
  ];
  const seen = new Set();
  for (const rawEntry of entries) {
    if (typeof rawEntry !== 'string' || rawEntry.length === 0) continue;
    const normalized = path.posix.normalize(rawEntry.replaceAll('\\', '/'));
    if (
      normalized === '.' ||
      normalized.startsWith('/') ||
      normalized.startsWith('../') ||
      /^[A-Za-z]:/.test(normalized) ||
      normalized.split('/').some((segment) => segment === '..')
    ) {
      throw new Error(`Invalid package.json files entry: ${rawEntry}`);
    }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    const sourcePath = path.join(workspace, ...normalized.split('/'));
    if (!fs.existsSync(sourcePath)) continue;
    copyRecursive(sourcePath, path.join(candidateSource, ...normalized.split('/')));
  }

  const candidatePackagePath = path.join(candidateSource, 'package.json');
  assert(
    fs.existsSync(candidatePackagePath),
    `candidate source package.json missing at ${candidatePackagePath}`,
  );
  const candidatePackage = JSON.parse(fs.readFileSync(candidatePackagePath, 'utf8'));
  const candidateVersion = candidatePackage.version;
  assert(
    candidateVersion === CANDIDATE_VERSION,
    `candidate package.version must be ${CANDIDATE_VERSION}, got ${String(candidateVersion)}`,
  );
  return candidateVersion;
}

let summaryData;

try {
  // Build the old 0.1.0 tarball from the pinned git commit.
  const oldTar = path.join(tmp, 'old-src.tar');
  const oldSrc = path.join(tmp, 'old-src');
  fs.mkdirSync(oldSrc, { recursive: true });
  runTool('git', ['archive', '--format=tar', OLD_REF, '-o', oldTar], { cwd: workspace });
  runTool('tar', ['-xf', oldTar, '-C', oldSrc], { cwd: tmp });

  const oldPackage = JSON.parse(fs.readFileSync(path.join(oldSrc, 'package.json'), 'utf8'));
  assert(
    oldPackage.version === OLD_VERSION,
    `old source version must be ${OLD_VERSION}, got ${String(oldPackage.version)}`,
  );

  const oldTgz = packDirectory(oldSrc, path.join(tmp, 'packs-old'), 'old');
  const oldCheck = verifyTarball(oldTgz, 'old');
  const oldSha = oldCheck.sha256;

  // Build the candidate 0.2.0 tarball from the workspace allowlist.
  const candidateSource = path.join(tmp, 'cand-src');
  const candidateVersion = buildCandidateSource(candidateSource);
  assert(
    candidateVersion === CANDIDATE_VERSION,
    `candidate version must be ${CANDIDATE_VERSION}, got ${String(candidateVersion)}`,
  );
  const candTgz = packDirectory(candidateSource, path.join(tmp, 'packs-cand'), 'candidate');
  const candCheck = verifyTarball(candTgz, 'candidate');
  const candSha = candCheck.sha256;

  assert(
    candCheck.forbiddenCount === 0,
    `candidate tarball contains forbidden files (${candCheck.forbiddenCount})`,
  );
  assert(candSha !== oldSha, `old and candidate tarballs have identical SHA-256: ${oldSha}`);
  const hashesDiffer = candSha !== oldSha;

  for (let round = 1; round <= ROUNDS; round += 1) {
    const roundDir = path.join(tmp, `r${round}`);
    const prefix = path.join(roundDir, 'prefix');
    const proj = path.join(roundDir, 'proj');
    const emptyHome = path.join(roundDir, 'empty-home');
    fs.mkdirSync(prefix, { recursive: true });
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(emptyHome, { recursive: true });

    const env = { ...process.env, LAVATORY_HOME: emptyHome };
    for (const name of [
      'LAVATORY_ROOT',
      'LAVATORY_PROJECT',
      'PROJECT_DOCS_PROJECT',
      'PROJECT_DOCS_HOME',
      'LAVATORY_ALLOW_PROJECTS',
    ]) {
      delete env[name];
    }
    const lavBin = path.join(
      prefix,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'lavatory.cmd' : 'lavatory',
    );
    const docKey = `r${round}-doc`;
    const docsDbPath = path.join(proj, '.lavatory', 'local', 'docs.sqlite');

    // Step A: install old 0.1.0, initialize the project, and seed two versions.
    runNpm(['install', '--prefix', prefix, oldTgz], prefix);
    runLav(lavBin, ['init'], proj, env, `round ${round} init`);

    const oldPackageRoot = path.join(prefix, 'node_modules', PACKAGE_NAME);
    const [{ resolveLocalProject }, { openStore }] = await Promise.all([
      import(pathToFileURL(path.join(oldPackageRoot, 'src', 'core', 'local-project.mjs')).href),
      import(pathToFileURL(path.join(oldPackageRoot, 'src', 'core', 'store.mjs')).href),
    ]);
    assert(
      typeof resolveLocalProject === 'function',
      `round ${round}: old resolveLocalProject export missing`,
    );
    assert(typeof openStore === 'function', `round ${round}: old openStore export missing`);

    const local = resolveLocalProject({ cwd: proj, env });
    assert(local && typeof local.project === 'string', `round ${round}: failed to resolve local project`);
    assert(typeof local.dataDir === 'string', `round ${round}: local dataDir missing`);

    const store = openStore({ project: local.project, dataDir: local.dataDir });
    try {
      const savedV1 = store.doc_save({
        key: docKey,
        title: `Upgrade check round ${round}`,
        body: `Round ${round} document body version 1.`,
        source: 'upgrade-check',
        expected_version: 0,
      });
      assert(
        savedV1 && savedV1.ok === true && savedV1.doc && savedV1.doc.version === 1,
        `round ${round}: doc_save v1 failed: ${JSON.stringify(savedV1)}`,
      );
      const savedV2 = store.doc_save({
        key: docKey,
        title: `Upgrade check round ${round}`,
        body: `Round ${round} document body version 2.`,
        source: 'upgrade-check',
        expected_version: 1,
      });
      assert(
        savedV2 && savedV2.ok === true && savedV2.doc && savedV2.doc.version === 2,
        `round ${round}: doc_save v2 failed: ${JSON.stringify(savedV2)}`,
      );
    } finally {
      store.close();
    }

    // Step B: upgrade to the candidate and verify CLI/data compatibility.
    runNpm(['install', '--prefix', prefix, candTgz], prefix);
    const versionB = runLav(
      lavBin,
      ['--version'],
      proj,
      env,
      `round ${round} version after upgrade`,
    ).stdout.trim();
    assert(
      versionB === candidateVersion,
      `round ${round}: candidate version was ${JSON.stringify(versionB)}, expected ${candidateVersion}`,
    );
    const doctorB = parseJsonOutput(
      runLav(lavBin, ['doctor', '--json'], proj, env, `round ${round} doctor after upgrade`),
      `round ${round} doctor after upgrade`,
    );
    assert(
      doctorB.state === 'healthy',
      `round ${round}: doctor state after upgrade was ${String(doctorB.state)} (${String(doctorB.reason_code)})`,
    );
    const listB = parseJsonOutput(
      runLav(lavBin, ['list', '--json'], proj, env, `round ${round} list after upgrade`),
      `round ${round} list after upgrade`,
    );
    assert(
      listB && listB.total === 1,
      `round ${round}: list total after upgrade was ${String(listB && listB.total)}, expected 1`,
    );
    const readB = parseJsonOutput(
      runLav(lavBin, ['read', docKey, '--json'], proj, env, `round ${round} read after upgrade`),
      `round ${round} read after upgrade`,
    );
    assert(
      readB && readB.doc && readB.doc.version === 2,
      `round ${round}: read doc.version after upgrade was ${String(readB && readB.doc && readB.doc.version)}, expected 2`,
    );

    // Step C: uninstall the package but retain the local project data.
    runNpm(['uninstall', '--prefix', prefix, PACKAGE_NAME], prefix);
    assert(
      !fs.existsSync(lavBin),
      `round ${round}: lavatory bin still exists after uninstall: ${lavBin}`,
    );
    assert(
      fs.existsSync(docsDbPath),
      `round ${round}: local docs.sqlite was not retained at ${docsDbPath}`,
    );

    // Step D: reinstall the candidate and verify data is still readable.
    runNpm(['install', '--prefix', prefix, candTgz], prefix);
    const versionD = runLav(
      lavBin,
      ['--version'],
      proj,
      env,
      `round ${round} version after reinstall`,
    ).stdout.trim();
    assert(
      versionD === candidateVersion,
      `round ${round}: version after reinstall was ${JSON.stringify(versionD)}, expected ${candidateVersion}`,
    );
    const readD = parseJsonOutput(
      runLav(lavBin, ['read', docKey, '--json'], proj, env, `round ${round} read after reinstall`),
      `round ${round} read after reinstall`,
    );
    assert(
      readD && readD.doc && readD.doc.version === 2,
      `round ${round}: read doc.version after reinstall was ${String(readD && readD.doc && readD.doc.version)}, expected 2`,
    );

    // Step E: roll back to old 0.1.0 and verify it still reads the retained data.
    runNpm(['install', '--prefix', prefix, oldTgz], prefix);
    const doctorE = parseJsonOutput(
      runLav(lavBin, ['doctor', '--json'], proj, env, `round ${round} doctor after rollback`),
      `round ${round} doctor after rollback`,
    );
    assert(
      doctorE.mode === 'local' && doctorE.docsDbExists === true,
      `round ${round}: doctor after rollback expected mode='local' and docsDbExists=true, got mode=${String(doctorE.mode)} docsDbExists=${String(doctorE.docsDbExists)}`,
    );
    assert(
      doctorE.state === undefined || doctorE.state === 'healthy',
      `round ${round}: doctor state after rollback was ${String(doctorE.state)} (${String(doctorE.reason_code)})`,
    );
    const readE = parseJsonOutput(
      runLav(lavBin, ['read', docKey, '--json'], proj, env, `round ${round} read after rollback`),
      `round ${round} read after rollback`,
    );
    assert(
      readE && readE.doc && readE.doc.version === 2,
      `round ${round}: read doc.version after rollback was ${String(readE && readE.doc && readE.doc.version)}, expected 2`,
    );
  }

  summaryData = {
    ok: true,
    rounds: ROUNDS,
    old_version: OLD_VERSION,
    candidate_version: candidateVersion,
    old_tgz_sha256: oldSha,
    candidate_tgz_sha256: candSha,
    hashes_differ: hashesDiffer,
    offline_mode: true,
    forbidden_files_old: oldCheck.forbiddenCount,
    forbidden_files_candidate: candCheck.forbiddenCount,
  };
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const summary = {
  ...summaryData,
  duration_ms: Date.now() - startedAt,
};
process.stdout.write(`${JSON.stringify(summary)}\n`);
