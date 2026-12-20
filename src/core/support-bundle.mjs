import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PACKAGE_VERSION } from './version.mjs';
import { resolveLocalProject } from './local-project.mjs';
import { diagnoseProject } from './doctor.mjs';
import { redactShareText } from './share-export.mjs';
import { readDiagnosticLogs } from './diagnostics.mjs';

export const SUPPORT_BUNDLE_FORMAT = 'lavatory-support-bundle';
export const SUPPORT_BUNDLE_VERSION = 1;

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function resolveResiduePath(local) {
  if (!local || typeof local !== 'object') return null;

  const pathKeys = [
    'residuePath',
    'residueDbPath',
    'residueSqlitePath',
    'residueFile',
    'residueDb',
    'residue',
  ];

  for (const key of pathKeys) {
    const value = local[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }

  if (local.paths && typeof local.paths === 'object') {
    for (const key of pathKeys) {
      const value = local.paths[key];
      if (typeof value === 'string' && value.length > 0) return value;
    }
  }

  if (typeof local.dataDir === 'string' && local.dataDir.length > 0) {
    return path.join(local.dataDir, 'residue.sqlite');
  }

  return null;
}

function probeActualCapture(local) {
  if (!local) return 'not_observed';

  const residuePath = resolveResiduePath(local);
  if (!residuePath) return 'not_observed';

  let stat;
  try {
    stat = fs.lstatSync(residuePath);
  } catch (error) {
    return error && error.code === 'ENOENT' ? 'not_observed' : 'unknown';
  }

  if (stat.isSymbolicLink() || !stat.isFile()) return 'not_observed';

  try {
    const db = new DatabaseSync(residuePath, { readOnly: true });
    try {
      const row = db.prepare('SELECT COUNT(*) AS count FROM residue_events').get();
      const rawCount = row && typeof row === 'object'
        ? (row.count ?? row.n ?? 0)
        : 0;
      const count = Number(rawCount);
      if (!Number.isFinite(count)) return 'unknown';
      return count > 0 ? 'observed_events' : 'db_present_empty';
    } finally {
      db.close();
    }
  } catch {
    return 'unknown';
  }
}

function extractProjectDiagnostics(diagnostic) {
  const d = diagnostic && typeof diagnostic === 'object' ? diagnostic : null;
  const hasValidProjectId =
    d?.mode === 'local' && /^lav-[0-9a-f]{32}$/.test(String(d?.project || ''));
  return {
    mode: d?.mode ?? null,
    state: d?.state ?? null,
    reason_code: d?.reason_code ?? d?.reasonCode ?? null,
    docs_db_exists: Boolean(d?.docsDbExists),
    residue_db_exists: Boolean(d?.residueDbExists),
    capture_registered: Boolean(d?.captureRegistered),
    legacy_doc_count: Number(d?.legacyArchive?.docCount || 0),
    project_id_present: Boolean(hasValidProjectId),
  };
}

function classifyStorageFile(relativePath) {
  const normalized = relativePath.split(path.sep).join('/').toLowerCase();
  const segments = normalized.split('/').filter(Boolean);
  const base = segments[segments.length - 1] || '';

  if (normalized === 'handoff.md') {
    return 'derived_bytes';
  }

  if (/(?:\.sqlite3?|\.db)(?:-(?:wal|shm|journal))?$/.test(base)) {
    return 'databases_bytes';
  }

  if (
    segments.some((segment) => segment === 'logs' || segment === 'log' || segment === 'diagnostics') ||
    /\.(?:log|jsonl|ndjson)$/.test(base)
  ) {
    return 'logs_bytes';
  }

  if (
    segments.some(
      (segment) =>
        segment === 'databases' ||
        segment === 'database' ||
        segment === 'db',
    )
  ) {
    return 'databases_bytes';
  }

  if (
    segments.some(
      (segment) =>
        segment === 'derived' ||
        segment === 'cache' ||
        segment === 'index' ||
        segment === 'tmp' ||
        segment === 'temp',
    )
  ) {
    return 'derived_bytes';
  }

  return 'other_bytes';
}

function computeStorageTotals(root) {
  const totals = {
    databases_bytes: 0,
    derived_bytes: 0,
    logs_bytes: 0,
    other_bytes: 0,
    total_bytes: 0,
  };

  const base = path.join(root, '.lavatory');
  let baseStat;
  try {
    baseStat = fs.lstatSync(base);
  } catch {
    return totals;
  }

  if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) return totals;

  const walk = (directory, relativePrefix) => {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const name = typeof entry === 'string' ? entry : entry.name;
      if (typeof name !== 'string' || name.length === 0) continue;

      const fullPath = path.join(directory, name);
      const relativePath = relativePrefix
        ? path.join(relativePrefix, name)
        : name;

      let stat;
      try {
        stat = fs.lstatSync(fullPath);
      } catch {
        continue;
      }

      if (stat.isSymbolicLink()) continue;

      if (stat.isDirectory()) {
        walk(fullPath, relativePath);
        continue;
      }

      if (!stat.isFile()) continue;

      const key = classifyStorageFile(relativePath);
      const size = Number.isFinite(stat.size) ? stat.size : 0;
      totals[key] += size;
      totals.total_bytes += size;
    }
  };

  walk(base, '');
  return totals;
}

function assertRedactionSafe(content, root) {
  let redacted;
  try {
    redacted = redactShareText(content, { projectRoot: root });
  } catch {
    throw codedError(
      'SUPPORT_BUNDLE_REDACTION_FAILED',
      'Support bundle redaction verification failed.',
    );
  }

  if (!redacted || typeof redacted !== 'object' || redacted.text !== content) {
    throw codedError(
      'SUPPORT_BUNDLE_REDACTION_FAILED',
      'Support bundle content changed during redaction verification.',
    );
  }

  const leakPatterns = [
    /[A-Za-z]:\\/,
    /(^|[\s"])\\\\[^\s"\\]+/,
    /file:\/\//,
    /~\//,
    /(?:^|[\s"])\/(?:Users|home|root|tmp|opt|etc|var|mnt|Volumes)\//,
  ];

  for (const pattern of leakPatterns) {
    if (pattern.test(content)) {
      throw codedError(
        'SUPPORT_BUNDLE_REDACTION_FAILED',
        'Support bundle content failed the path leakage check.',
      );
    }
  }
}

function isInsideDotLavatory(root, resolvedOutPath) {
  const lavatoryRoot = path.resolve(root, '.lavatory');
  let realLavatoryRoot = lavatoryRoot;
  try {
    realLavatoryRoot = fs.realpathSync.native(lavatoryRoot);
  } catch {
  }

  const resolved = path.resolve(resolvedOutPath);
  for (const base of [lavatoryRoot, realLavatoryRoot]) {
    const relative = path.relative(base, resolved);
    const insideLavatoryRoot =
      relative === '' ||
      (!path.isAbsolute(relative) &&
        relative !== '..' &&
        !relative.startsWith(`..${path.sep}`));
    if (insideLavatoryRoot) return true;
  }

  const segments = resolved.split(/[\\/]+/).filter(Boolean);
  return segments.some((segment) =>
    process.platform === 'win32'
      ? segment.toLowerCase() === '.lavatory'
      : segment === '.lavatory',
  );
}

function resolveNearestExistingRealPath(resolvedOutPath) {
  let current = resolvedOutPath;
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      if (current === resolvedOutPath) return real;
      return path.join(real, path.relative(current, resolvedOutPath));
    } catch (error) {
      if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) {
        throw codedError(
          'SUPPORT_BUNDLE_SYMLINK_REJECTED',
          'Unable to verify that the output path has no symbolic links.',
        );
      }
      const parent = path.dirname(current);
      if (parent === current) return resolvedOutPath;
      current = parent;
    }
  }
}

function validateOutputPath(root, outPath) {
  if (typeof outPath !== 'string' || outPath.trim().length === 0) {
    throw codedError(
      'SUPPORT_BUNDLE_PATH_REQUIRED',
      'An absolute output path is required when applying a support bundle.',
    );
  }

  if (!path.isAbsolute(outPath)) {
    throw codedError(
      'SUPPORT_BUNDLE_PATH_NOT_ABSOLUTE',
      'The support bundle output path must be absolute.',
    );
  }

  const resolvedOutPath = path.resolve(outPath);
  let outStat = null;
  try {
    outStat = fs.lstatSync(resolvedOutPath);
  } catch (error) {
    if (!error || error.code !== 'ENOENT') {
      throw codedError(
        'SUPPORT_BUNDLE_SYMLINK_REJECTED',
        'Unable to verify that the output path has no symbolic links.',
      );
    }
  }
  if (outStat !== null && outStat.isSymbolicLink()) {
    throw codedError(
      'SUPPORT_BUNDLE_SYMLINK_REJECTED',
      'The output path must not be a symbolic link.',
    );
  }
  const canonicalOutPath = resolveNearestExistingRealPath(resolvedOutPath);

  if (
    isInsideDotLavatory(root, resolvedOutPath) ||
    isInsideDotLavatory(root, canonicalOutPath)
  ) {
    throw codedError(
      'SUPPORT_BUNDLE_PATH_INVALID',
      'The support bundle output path must not be inside .lavatory.',
    );
  }

  if (outStat !== null) {
    throw codedError(
      'SUPPORT_BUNDLE_EXISTS',
      'The support bundle output path already exists.',
    );
  }
}

function validateConfirmSha256(confirmSha256, previewSha256) {
  const normalizedConfirm = typeof confirmSha256 === 'string'
    ? confirmSha256.trim().toLowerCase()
    : '';
  if (!/^[0-9a-f]{64}$/.test(normalizedConfirm)) {
    throw codedError(
      'SUPPORT_BUNDLE_CONFIRM_REQUIRED',
      'A 64-character hexadecimal preview checksum is required to apply a support bundle.',
    );
  }

  if (normalizedConfirm !== previewSha256) {
    throw codedError(
      'SUPPORT_BUNDLE_CONFIRM_MISMATCH',
      'The confirmation checksum does not match the support bundle preview.',
    );
  }
}

export function buildSupportBundle({
  root = process.cwd(),
  env = process.env,
  last = 50,
  outPath = null,
  apply = false,
  confirmSha256 = null,
} = {}) {
  let diagnostic = null;
  try {
    diagnostic = diagnoseProject({ cwd: root, env });
  } catch {
    diagnostic = null;
  }

  const project = extractProjectDiagnostics(diagnostic);

  let local = null;
  try {
    local = resolveLocalProject({ cwd: root, env });
  } catch {
    local = null;
  }

  const actualCapture = probeActualCapture(local);

  const capabilities = {
    installed: true,
    running: 'cli',
    registered: diagnostic?.captureRegistered
      ? 'local_capture_registered'
      : 'unknown',
    actual_capture: actualCapture,
    unknown: [
      'host_mcp_registration',
      'live_host_hooks',
      'external_network',
    ],
  };

  let logRes = null;
  try {
    logRes = readDiagnosticLogs({ dataDir: local?.dataDir, last });
  } catch {
    logRes = null;
  }

  const logEvents = Array.isArray(logRes?.events) ? logRes.events : [];
  const logCount = Number.isFinite(Number(logRes?.count))
    ? Number(logRes.count)
    : logEvents.length;

  const storage = computeStorageTotals(local?.root || root);

  const bundle = {
    format: SUPPORT_BUNDLE_FORMAT,
    format_version: SUPPORT_BUNDLE_VERSION,
    app_version: PACKAGE_VERSION,
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    project,
    capabilities,
    storage,
    logs: {
      count: logCount,
      events: logEvents,
    },
  };

  const content = `${JSON.stringify(bundle, null, 2)}\n`;
  assertRedactionSafe(content, root);

  const previewSha256 = crypto
    .createHash('sha256')
    .update(content, 'utf8')
    .digest('hex');
  const bytes = Buffer.byteLength(content, 'utf8');

  if (!apply) {
    return {
      ok: true,
      apply: false,
      format: SUPPORT_BUNDLE_FORMAT,
      format_version: SUPPORT_BUNDLE_VERSION,
      preview_sha256: previewSha256,
      bytes,
      bundle,
    };
  }

  validateOutputPath(root, outPath);
  validateConfirmSha256(confirmSha256, previewSha256);

  try {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, content, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      throw codedError(
        'SUPPORT_BUNDLE_EXISTS',
        'The support bundle output path already exists.',
      );
    }
    throw error;
  }

  return {
    ok: true,
    apply: true,
    out_path: outPath,
    sha256: previewSha256,
    bytes,
  };
}
