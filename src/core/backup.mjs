import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import { resolveLocalProject } from './local-project.mjs';
import { PACKAGE_VERSION } from './version.mjs';
import { importLegacy } from '../capture/local-import.mjs';
import { refreshHandoffView } from './handoff-view.mjs';
import { openStore } from './store.mjs';

export const BACKUP_FORMAT = 'lavatory-backup';
export const BACKUP_FORMAT_VERSION = 1;

const ALLOWED_BACKUP_FILES = Object.freeze([
  'project.json',
  '.gitignore',
  'docs.sqlite',
  'residue.sqlite',
]);
const REQUIRED_BACKUP_FILES = Object.freeze([
  'project.json',
  '.gitignore',
  'docs.sqlite',
]);
const PROJECT_ID_RE = /^lav-[0-9a-f]{32}$/;
const VALID_DOC_STATUSES = new Set(['active', 'superseded', 'archived']);

function codedError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function comparePath(target) {
  const resolved = path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function pathsEqual(left, right) {
  return comparePath(left) === comparePath(right);
}

function isSameOrInside(child, parent) {
  const childPath = comparePath(child);
  const parentPath = comparePath(parent);
  if (childPath === parentPath) return true;
  const prefix = parentPath.endsWith(path.sep) ? parentPath : parentPath + path.sep;
  return childPath.startsWith(prefix);
}

function resolveNearestExistingRealPath(targetPath) {
  const resolved = path.resolve(targetPath);
  let current = resolved;
  for (;;) {
    try {
      const real = realpathSync.native(current);
      if (current === resolved) return real;
      return path.join(real, path.relative(current, resolved));
    } catch (error) {
      if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) throw error;
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      current = parent;
    }
  }
}

function lstatIfExists(targetPath) {
  try {
    return lstatSync(targetPath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

function assertRegularNonSymlinkFile(filePath, {
  symlinkCode,
  invalidCode,
  label,
}) {
  let stat;
  try {
    stat = lstatSync(filePath);
  } catch {
    throw codedError(invalidCode, `${label} is missing`);
  }
  if (stat.isSymbolicLink()) {
    throw codedError(symlinkCode, `${label} must not be a symbolic link`);
  }
  if (!stat.isFile()) {
    throw codedError(invalidCode, `${label} must be a regular file`);
  }
  return stat;
}

function validateProjectMarkerFile(filePath, expectedId, {
  symlinkCode,
  invalidCode,
}) {
  assertRegularNonSymlinkFile(filePath, {
    symlinkCode,
    invalidCode,
    label: 'project.json',
  });
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    throw codedError(invalidCode, 'project.json is not valid JSON');
  }
  if (
    parsed === null
    || typeof parsed !== 'object'
    || Array.isArray(parsed)
    || parsed.version !== 1
    || parsed.id !== expectedId
  ) {
    throw codedError(
      invalidCode,
      'project.json must contain { version: 1, id: <project id> }',
    );
  }
  return parsed;
}

function validateGitignoreFile(filePath, { symlinkCode, invalidCode }) {
  assertRegularNonSymlinkFile(filePath, {
    symlinkCode,
    invalidCode,
    label: '.gitignore',
  });
  let content;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch {
    throw codedError(invalidCode, '.gitignore could not be read');
  }
  if (content !== '*\n' && content !== '*\r\n') {
    throw codedError(invalidCode, '.gitignore content must be "*\\n" or "*\\r\\n"');
  }
  return content;
}

function hashFile(filePath) {
  const data = readFileSync(filePath);
  return {
    bytes: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
  };
}

function firstColumnValue(row) {
  if (!row) return undefined;
  const values = Object.values(row);
  return values.length > 0 ? values[0] : undefined;
}

function assertSqliteIntegrity(db, corruptCode) {
  let value;
  try {
    value = firstColumnValue(db.prepare('PRAGMA integrity_check').get());
  } catch (error) {
    throw codedError(
      corruptCode,
      `SQLite integrity_check failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (value !== 'ok') {
    throw codedError(corruptCode, `SQLite integrity_check failed: ${String(value)}`);
  }
}

function openReadOnlyDatabase(dbPath, corruptCode) {
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    throw codedError(
      corruptCode,
      `Unable to open SQLite database read-only: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function closeQuietly(db) {
  if (!db) return;
  try {
    db.close();
  } catch {
  }
}

function readDocsCounts(db, corruptCode = 'BACKUP_CORRUPT_DB') {
  try {
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'docs'")
      .get();
    if (!table) {
      throw new Error('docs table is missing');
    }
    const total = Number(firstColumnValue(
      db.prepare('SELECT COUNT(*) AS n FROM "docs"').get(),
    ));
    const active = Number(firstColumnValue(
      db.prepare('SELECT COUNT(*) AS n FROM "docs" WHERE "status" = \'active\'').get(),
    ));
    const archived = Number(firstColumnValue(
      db.prepare('SELECT COUNT(*) AS n FROM "docs" WHERE "status" = \'archived\'').get(),
    ));
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(active) || !Number.isSafeInteger(archived)) {
      throw new Error('invalid docs row counts');
    }
    return {
      docs_total: total,
      docs_active: active,
      docs_archived: archived,
    };
  } catch (error) {
    if (error && typeof error.code === 'string' && error.code.startsWith('BACKUP_')) {
      throw error;
    }
    throw codedError(
      corruptCode,
      `Unable to count docs rows: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function readResidueCount(db, corruptCode = 'BACKUP_CORRUPT_DB') {
  try {
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'residue_events'")
      .get();
    if (!table) {
      throw new Error('residue_events table is missing');
    }
    const count = Number(firstColumnValue(
      db.prepare('SELECT COUNT(*) AS n FROM "residue_events"').get(),
    ));
    if (!Number.isSafeInteger(count)) {
      throw new Error('invalid residue_events row count');
    }
    return count;
  } catch (error) {
    if (error && typeof error.code === 'string' && error.code.startsWith('BACKUP_')) {
      throw error;
    }
    throw codedError(
      corruptCode,
      `Unable to count residue_events rows: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function assertDocsProjectMatches(db, expectedProjectId, corruptCode = 'BACKUP_CORRUPT_DB') {
  if (typeof expectedProjectId !== 'string' || expectedProjectId.length === 0) return;
  let foreignCount;
  try {
    foreignCount = Number(firstColumnValue(
      db
        .prepare('SELECT COUNT(*) AS n FROM "docs" WHERE "project" IS NOT ?')
        .get(expectedProjectId),
    ));
  } catch (error) {
    if (error && typeof error.code === 'string' && error.code.startsWith('BACKUP_')) {
      throw error;
    }
    throw codedError(
      corruptCode,
      `Unable to verify docs.sqlite project ownership: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Number.isSafeInteger(foreignCount) || foreignCount < 0) {
    throw codedError(corruptCode, 'invalid docs project ownership count');
  }
  if (foreignCount > 0) {
    throw codedError(
      'BACKUP_PROJECT_ID_MISMATCH',
      `docs.sqlite contains ${foreignCount} row(s) belonging to another project`,
    );
  }
}

function assertResidueProjectMatches(db, expectedProjectId, corruptCode = 'BACKUP_CORRUPT_DB') {
  if (typeof expectedProjectId !== 'string' || expectedProjectId.length === 0) return;
  let columns;
  try {
    columns = db.prepare('PRAGMA table_info("residue_events")').all();
  } catch (error) {
    if (error && typeof error.code === 'string' && error.code.startsWith('BACKUP_')) {
      throw error;
    }
    throw codedError(
      corruptCode,
      `Unable to inspect residue_events schema: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const projectColumn = columns.find((row) => String(row.name).toLowerCase() === 'project')
    || columns.find((row) => String(row.name).toLowerCase() === 'project_id');
  if (!projectColumn) {
    throw codedError(corruptCode, 'residue_events table is missing a project column');
  }
  const rawColumnName = String(projectColumn.name);
  const quotedColumn = `"${rawColumnName.replace(/"/g, '""')}"`;
  const isNotNull = Number(projectColumn.notnull) === 1;
  const whereClause = isNotNull
    ? `${quotedColumn} <> ?`
    : `${quotedColumn} IS NOT NULL AND ${quotedColumn} <> ?`;
  let foreignCount;
  try {
    foreignCount = Number(firstColumnValue(
      db
        .prepare(`SELECT COUNT(*) AS n FROM "residue_events" WHERE ${whereClause}`)
        .get(expectedProjectId),
    ));
  } catch (error) {
    if (error && typeof error.code === 'string' && error.code.startsWith('BACKUP_')) {
      throw error;
    }
    throw codedError(
      corruptCode,
      `Unable to verify residue.sqlite project ownership: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Number.isSafeInteger(foreignCount) || foreignCount < 0) {
    throw codedError(corruptCode, 'invalid residue project ownership count');
  }
  if (foreignCount > 0) {
    throw codedError(
      'BACKUP_PROJECT_ID_MISMATCH',
      `residue.sqlite contains ${foreignCount} row(s) belonging to another project`,
    );
  }
}

function verifyDocsDatabase(dbPath, expectedCounts, {
  corruptCode = 'BACKUP_CORRUPT_DB',
  mismatchCode = 'BACKUP_COUNTS_MISMATCH',
  expectedProjectId = null,
} = {}) {
  const db = openReadOnlyDatabase(dbPath, corruptCode);
  try {
    assertSqliteIntegrity(db, corruptCode);
    const counts = readDocsCounts(db, corruptCode);
    assertDocsProjectMatches(db, expectedProjectId, corruptCode);
    if (expectedCounts !== null) {
      if (
        expectedCounts === null
        || typeof expectedCounts !== 'object'
        || Array.isArray(expectedCounts)
        || counts.docs_total !== expectedCounts.docs_total
        || counts.docs_active !== expectedCounts.docs_active
        || counts.docs_archived !== expectedCounts.docs_archived
      ) {
        throw codedError(
          mismatchCode,
          'docs.sqlite counts do not match manifest.counts',
        );
      }
    }
    return counts;
  } finally {
    closeQuietly(db);
  }
}

function verifyResidueDatabase(dbPath, expectedCount, {
  corruptCode = 'BACKUP_CORRUPT_DB',
  mismatchCode = 'BACKUP_COUNTS_MISMATCH',
  expectedProjectId = null,
} = {}) {
  const db = openReadOnlyDatabase(dbPath, corruptCode);
  try {
    assertSqliteIntegrity(db, corruptCode);
    const count = readResidueCount(db, corruptCode);
    assertResidueProjectMatches(db, expectedProjectId, corruptCode);
    if (expectedCount !== null && count !== expectedCount) {
      throw codedError(
        mismatchCode,
        'residue.sqlite counts do not match manifest.counts',
      );
    }
    return count;
  } finally {
    closeQuietly(db);
  }
}

async function snapshotSqliteDatabase(srcPath, destPath) {
  let srcDb = null;
  try {
    try {
      srcDb = new DatabaseSync(srcPath, { readOnly: true });
    } catch (error) {
      throw codedError(
        'BACKUP_CORRUPT_DB',
        `Unable to open source SQLite database: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    srcDb.exec('PRAGMA busy_timeout = 5000');
    assertSqliteIntegrity(srcDb, 'BACKUP_CORRUPT_DB');
    await sqliteBackup(srcDb, destPath);
  } finally {
    closeQuietly(srcDb);
  }
}

function walFileIsNonEmpty(dataDir, filename) {
  const walPath = path.join(dataDir, filename);
  try {
    const stat = statSync(walPath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

export async function createBackup({
  root,
  outDir,
  includeResidue = false,
  env = process.env,
} = {}) {
  const local = resolveLocalProject({ cwd: root, env });
  if (!local) {
    throw codedError(
      'LAVATORY_NOT_INITIALIZED',
      'No .lavatory project marker was found for this root',
    );
  }

  if (typeof outDir !== 'string' || outDir.length === 0 || !path.isAbsolute(outDir)) {
    throw codedError('BACKUP_DIR_NOT_ABSOLUTE', 'outDir must be a non-empty absolute path');
  }
  const lavatoryDir = path.join(local.root, '.lavatory');
  const outStat = lstatIfExists(outDir);
  if (outStat !== null && outStat.isSymbolicLink()) {
    throw codedError('BACKUP_SYMLINK_REJECTED', 'outDir must not be a symbolic link');
  }
  const resolvedOutDir = resolveNearestExistingRealPath(outDir);
  const resolvedLavatoryDir = resolveNearestExistingRealPath(lavatoryDir);
  const resolvedRoot = resolveNearestExistingRealPath(local.root);
  if (
    isSameOrInside(outDir, lavatoryDir)
    || pathsEqual(outDir, local.root)
    || isSameOrInside(resolvedOutDir, resolvedLavatoryDir)
    || pathsEqual(resolvedOutDir, resolvedRoot)
  ) {
    throw codedError(
      'BACKUP_DIR_INVALID',
      'outDir must not equal the project root or be inside .lavatory',
    );
  }
  if (outStat !== null) {
    throw codedError('BACKUP_DIR_EXISTS', 'outDir already exists');
  }

  const markerPath = path.join(lavatoryDir, 'project.json');
  const gitignorePath = path.join(lavatoryDir, '.gitignore');
  const srcDocsPath = path.join(local.dataDir, 'docs.sqlite');
  validateProjectMarkerFile(markerPath, local.project, {
    symlinkCode: 'BACKUP_SYMLINK_REJECTED',
    invalidCode: 'BACKUP_SOURCE_INVALID',
  });
  validateGitignoreFile(gitignorePath, {
    symlinkCode: 'BACKUP_SYMLINK_REJECTED',
    invalidCode: 'BACKUP_SOURCE_INVALID',
  });
  assertRegularNonSymlinkFile(srcDocsPath, {
    symlinkCode: 'BACKUP_SYMLINK_REJECTED',
    invalidCode: 'BACKUP_SOURCE_INVALID',
    label: 'docs.sqlite',
  });

  let srcResiduePath = null;
  if (includeResidue === true) {
    const candidate = path.join(local.dataDir, 'residue.sqlite');
    const residueStat = lstatIfExists(candidate);
    if (residueStat !== null) {
      if (residueStat.isSymbolicLink()) {
        throw codedError('BACKUP_SYMLINK_REJECTED', 'residue.sqlite must not be a symbolic link');
      }
      if (!residueStat.isFile()) {
        throw codedError('BACKUP_SOURCE_INVALID', 'residue.sqlite must be a regular file');
      }
      srcResiduePath = candidate;
    }
  }
  const hasResidue = srcResiduePath !== null;

  mkdirSync(path.dirname(outDir), { recursive: true });
  let createdOutDir = false;
  try {
    try {
      mkdirSync(outDir);
    } catch (error) {
      if (error && error.code === 'EEXIST') {
        throw codedError('BACKUP_DIR_EXISTS', 'outDir already exists');
      }
      throw error;
    }
    createdOutDir = true;
    copyFileSync(markerPath, path.join(outDir, 'project.json'));
    copyFileSync(gitignorePath, path.join(outDir, '.gitignore'));

    const destDocsPath = path.join(outDir, 'docs.sqlite');
    await snapshotSqliteDatabase(srcDocsPath, destDocsPath);
    const docsCounts = verifyDocsDatabase(destDocsPath, null, {
      corruptCode: 'BACKUP_CORRUPT_DB',
      expectedProjectId: local.project,
    });

    let residueCount = 0;
    if (hasResidue) {
      const destResiduePath = path.join(outDir, 'residue.sqlite');
      await snapshotSqliteDatabase(srcResiduePath, destResiduePath);
      residueCount = verifyResidueDatabase(destResiduePath, null, {
        corruptCode: 'BACKUP_CORRUPT_DB',
        expectedProjectId: local.project,
      });
    }

    const docsWalActive = walFileIsNonEmpty(local.dataDir, 'docs.sqlite-wal');
    const residueWalActive = includeResidue === true
      ? walFileIsNonEmpty(local.dataDir, 'residue.sqlite-wal')
      : false;
    const quiescent = !docsWalActive && !residueWalActive;

    const consistency = {
      scope: hasResidue ? 'docs_and_residue' : 'docs_only',
      mode: 'sqlite_online_backup',
      quiescent,
      cross_db_point_in_time: hasResidue
        ? (quiescent ? 'quiescent_verified' : 'non_atomic_cross_db')
        : 'single_db',
      note: hasResidue && !quiescent
        ? 'docs.sqlite and residue.sqlite were snapshotted sequentially while WAL was non-empty; not guaranteed same point-in-time.'
        : 'Consistent SQLite snapshot.',
    };

    const backedUpNames = ['project.json', '.gitignore', 'docs.sqlite'];
    if (hasResidue) backedUpNames.push('residue.sqlite');
    const files = backedUpNames.map((name) => {
      const digest = hashFile(path.join(outDir, name));
      return { path: name, bytes: digest.bytes, sha256: digest.sha256 };
    });

    const counts = {
      docs_total: docsCounts.docs_total,
      docs_active: docsCounts.docs_active,
      docs_archived: docsCounts.docs_archived,
      residue_events: hasResidue ? residueCount : 0,
    };

    const manifest = {
      format: BACKUP_FORMAT,
      format_version: BACKUP_FORMAT_VERSION,
      app_version: PACKAGE_VERSION,
      storage_version: {
        project_marker: 1,
        docs_schema: 1,
        residue_schema: 1,
      },
      project_id: local.project,
      created_at: new Date().toISOString(),
      include_residue: hasResidue,
      consistency,
      files,
      counts,
    };

    writeFileSync(
      path.join(outDir, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { encoding: 'utf8' },
    );

    return {
      ok: true,
      backup_dir: outDir,
      project_id: local.project,
      format_version: BACKUP_FORMAT_VERSION,
      include_residue: hasResidue,
      consistency,
      counts,
      files,
    };
  } catch (err) {
    if (createdOutDir) {
      rmSync(outDir, { recursive: true, force: true });
    }
    throw err;
  }
}

function parseManifest(backupDir) {
  const manifestPath = path.join(backupDir, 'manifest.json');
  const manifestStat = lstatIfExists(manifestPath);
  if (manifestStat === null) {
    throw codedError('BACKUP_MANIFEST_INVALID', 'manifest.json is missing');
  }
  if (manifestStat.isSymbolicLink()) {
    throw codedError('BACKUP_SYMLINK_REJECTED', 'manifest.json must not be a symbolic link');
  }
  if (!manifestStat.isFile()) {
    throw codedError('BACKUP_MANIFEST_INVALID', 'manifest.json must be a regular file');
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    throw codedError('BACKUP_MANIFEST_INVALID', 'manifest.json is not valid JSON');
  }
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw codedError('BACKUP_MANIFEST_INVALID', 'manifest.json must contain an object');
  }
  return manifest;
}

function validateManifestAndFiles(backupDir, manifest, expectedProjectId) {
  if (manifest.format !== BACKUP_FORMAT) {
    throw codedError('BACKUP_MANIFEST_INVALID', 'manifest.format is not a lavatory backup');
  }
  if (!Number.isInteger(manifest.format_version)) {
    throw codedError('BACKUP_MANIFEST_INVALID', 'manifest.format_version must be an integer');
  }
  if (manifest.format_version > BACKUP_FORMAT_VERSION) {
    throw codedError(
      'BACKUP_UNSUPPORTED_VERSION',
      `Backup format version ${manifest.format_version} is newer than supported version ${BACKUP_FORMAT_VERSION}`,
    );
  }
  if (manifest.format_version < 1) {
    throw codedError('BACKUP_MANIFEST_INVALID', 'manifest.format_version must be at least 1');
  }

  if (typeof manifest.project_id !== 'string' || !PROJECT_ID_RE.test(manifest.project_id)) {
    throw codedError('BACKUP_PROJECT_ID_INVALID', 'manifest.project_id is invalid');
  }
  if (expectedProjectId && expectedProjectId !== manifest.project_id) {
    throw codedError(
      'BACKUP_PROJECT_ID_MISMATCH',
      'manifest.project_id does not match expectedProjectId',
    );
  }

  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw codedError('BACKUP_MANIFEST_INVALID', 'manifest.files must be a non-empty array');
  }

  const counts = manifest.counts;
  if (counts === null || typeof counts !== 'object' || Array.isArray(counts)) {
    throw codedError('BACKUP_MANIFEST_INVALID', 'manifest.counts must be an object');
  }
  for (const field of ['docs_total', 'docs_active', 'docs_archived', 'residue_events']) {
    if (!Number.isSafeInteger(counts[field]) || counts[field] < 0) {
      throw codedError(
        'BACKUP_MANIFEST_INVALID',
        `manifest.counts.${field} must be a non-negative integer`,
      );
    }
  }

  const allowedSet = new Set(ALLOWED_BACKUP_FILES);
  const seen = new Set();
  for (const entry of manifest.files) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw codedError('BACKUP_MANIFEST_INVALID', 'manifest.files entries must be objects');
    }
    const entryPath = entry.path;
    if (
      typeof entryPath !== 'string'
      || entryPath.length === 0
      || entryPath.includes('..')
      || entryPath.includes('/')
      || entryPath.includes('\\')
      || !allowedSet.has(entryPath)
    ) {
      throw codedError('BACKUP_PATH_ESCAPE', 'manifest.files contains a disallowed path');
    }
    if (seen.has(entryPath)) {
      throw codedError('BACKUP_MANIFEST_INVALID', `manifest.files contains duplicate path ${entryPath}`);
    }
    seen.add(entryPath);
    if (
      !Number.isSafeInteger(entry.bytes)
      || entry.bytes < 0
      || typeof entry.sha256 !== 'string'
      || !/^[0-9a-f]{64}$/.test(entry.sha256)
    ) {
      throw codedError('BACKUP_MANIFEST_INVALID', `manifest.files entry for ${entryPath} is invalid`);
    }
  }
  for (const required of REQUIRED_BACKUP_FILES) {
    if (!seen.has(required)) {
      throw codedError('BACKUP_MANIFEST_INVALID', `manifest.files is missing ${required}`);
    }
  }

  for (const entry of manifest.files) {
    const filePath = path.join(backupDir, entry.path);
    const stat = lstatIfExists(filePath);
    if (stat === null) {
      throw codedError('BACKUP_MANIFEST_INVALID', `backup file ${entry.path} is missing`);
    }
    if (stat.isSymbolicLink()) {
      throw codedError('BACKUP_SYMLINK_REJECTED', `backup file ${entry.path} must not be a symbolic link`);
    }
    if (!stat.isFile()) {
      throw codedError('BACKUP_MANIFEST_INVALID', `backup file ${entry.path} must be a regular file`);
    }
    const digest = hashFile(filePath);
    if (digest.bytes !== entry.bytes || digest.sha256 !== entry.sha256) {
      throw codedError('BACKUP_CHECKSUM_MISMATCH', `checksum mismatch for ${entry.path}`);
    }
  }

  return { seen, hasResidueInManifest: seen.has('residue.sqlite') };
}

function validateBackupDirectory(backupDir) {
  if (typeof backupDir !== 'string' || backupDir.length === 0 || !path.isAbsolute(backupDir)) {
    throw codedError('BACKUP_DIR_NOT_ABSOLUTE', 'backupDir must be a non-empty absolute path');
  }
  const stat = lstatIfExists(backupDir);
  if (stat === null) {
    throw codedError('BACKUP_DIR_NOT_FOUND', 'backupDir does not exist');
  }
  if (stat.isSymbolicLink()) {
    throw codedError('BACKUP_SYMLINK_REJECTED', 'backupDir must not be a symbolic link');
  }
  if (!stat.isDirectory()) {
    throw codedError('BACKUP_DIR_INVALID', 'backupDir must be a directory');
  }
}

function validateRestoreTarget(targetDir, backupDir) {
  if (typeof targetDir !== 'string' || targetDir.length === 0 || !path.isAbsolute(targetDir)) {
    throw codedError('RESTORE_TARGET_NOT_ABSOLUTE', 'targetDir must be a non-empty absolute path');
  }
  const stat = lstatIfExists(targetDir);
  if (stat !== null && stat.isSymbolicLink()) {
    throw codedError('RESTORE_SYMLINK_REJECTED', 'targetDir must not be a symbolic link');
  }
  const resolvedTargetDir = resolveNearestExistingRealPath(targetDir);
  const resolvedBackupDir = resolveNearestExistingRealPath(backupDir);
  if (
    isSameOrInside(targetDir, backupDir)
    || isSameOrInside(resolvedTargetDir, resolvedBackupDir)
  ) {
    throw codedError(
      'RESTORE_TARGET_INVALID',
      'targetDir must not be inside or equal to backupDir',
    );
  }
  if (stat !== null) {
    if (!stat.isDirectory()) {
      throw codedError('RESTORE_TARGET_CONFLICT', 'targetDir exists and is not a directory');
    }
    let entries;
    try {
      entries = readdirSync(targetDir);
    } catch {
      throw codedError('RESTORE_TARGET_CONFLICT', 'targetDir cannot be read');
    }
    if (entries.length !== 0) {
      throw codedError('RESTORE_TARGET_CONFLICT', 'targetDir already exists and is not empty');
    }
  }
}

export async function restoreBackup({
  backupDir,
  targetDir,
  apply = false,
  expectedProjectId = null,
  includeResidue = null,
  env = process.env,
} = {}) {
  void env;
  validateBackupDirectory(backupDir);
  const manifest = parseManifest(backupDir);
  const { hasResidueInManifest } = validateManifestAndFiles(
    backupDir,
    manifest,
    expectedProjectId,
  );

  const willRestoreResidue = includeResidue === null
    ? Boolean(manifest.include_residue && hasResidueInManifest)
    : Boolean(includeResidue && hasResidueInManifest);
  if (includeResidue === true && !hasResidueInManifest) {
    throw codedError('BACKUP_RESIDUE_NOT_PRESENT', 'Backup does not contain residue.sqlite');
  }

  const backupMarkerPath = path.join(backupDir, 'project.json');
  const backupGitignorePath = path.join(backupDir, '.gitignore');
  const backupDocsPath = path.join(backupDir, 'docs.sqlite');
  const backupResiduePath = path.join(backupDir, 'residue.sqlite');

  validateProjectMarkerFile(backupMarkerPath, manifest.project_id, {
    symlinkCode: 'BACKUP_SYMLINK_REJECTED',
    invalidCode: 'BACKUP_MANIFEST_INVALID',
  });
  validateGitignoreFile(backupGitignorePath, {
    symlinkCode: 'BACKUP_SYMLINK_REJECTED',
    invalidCode: 'BACKUP_MANIFEST_INVALID',
  });

  const docsCounts = verifyDocsDatabase(backupDocsPath, manifest.counts, {
    corruptCode: 'BACKUP_CORRUPT_DB',
    mismatchCode: 'BACKUP_COUNTS_MISMATCH',
    expectedProjectId: manifest.project_id,
  });
  if (willRestoreResidue) {
    const expectedResidue = manifest.counts.residue_events;
    verifyResidueDatabase(backupResiduePath, expectedResidue, {
      corruptCode: 'BACKUP_CORRUPT_DB',
      mismatchCode: 'BACKUP_COUNTS_MISMATCH',
      expectedProjectId: manifest.project_id,
    });
  }

  validateRestoreTarget(targetDir, backupDir);

  if (!apply) {
    return {
      ok: true,
      apply: false,
      backup_dir: backupDir,
      target_dir: targetDir,
      project_id: manifest.project_id,
      format_version: manifest.format_version,
      consistency: manifest.consistency,
      counts: manifest.counts,
      files: manifest.files,
      will_restore_residue: willRestoreResidue,
    };
  }

  let stageDir = null;
  let targetCreated = false;
  let targetExisted = false;
  let lavatoryWritten = false;
  const destLavatoryDir = path.join(targetDir, '.lavatory');

  try {
    stageDir = mkdtempSync(path.join(os.tmpdir(), 'lavatory-restore-'));
    const stageLavatoryDir = path.join(stageDir, '.lavatory');
    const stageLocalDir = path.join(stageLavatoryDir, 'local');
    mkdirSync(stageLocalDir, { recursive: true });

    const stagedDestinations = new Map([
      ['project.json', path.join(stageLavatoryDir, 'project.json')],
      ['.gitignore', path.join(stageLavatoryDir, '.gitignore')],
      ['docs.sqlite', path.join(stageLocalDir, 'docs.sqlite')],
      ['residue.sqlite', path.join(stageLocalDir, 'residue.sqlite')],
    ]);

    for (const entry of manifest.files) {
      if (entry.path === 'residue.sqlite' && !willRestoreResidue) {
        continue;
      }
      const destination = stagedDestinations.get(entry.path);
      copyFileSync(path.join(backupDir, entry.path), destination);
    }

    for (const entry of manifest.files) {
      if (entry.path === 'residue.sqlite' && !willRestoreResidue) {
        continue;
      }
      const stagedPath = stagedDestinations.get(entry.path);
      const digest = hashFile(stagedPath);
      if (digest.bytes !== entry.bytes || digest.sha256 !== entry.sha256) {
        throw codedError(
          'BACKUP_CHECKSUM_MISMATCH',
          `staged checksum mismatch for ${entry.path}`,
        );
      }
    }

    verifyDocsDatabase(path.join(stageLocalDir, 'docs.sqlite'), manifest.counts, {
      corruptCode: 'BACKUP_CORRUPT_DB',
      mismatchCode: 'BACKUP_COUNTS_MISMATCH',
      expectedProjectId: manifest.project_id,
    });
    if (willRestoreResidue) {
      const expectedResidue = manifest.counts.residue_events;
      verifyResidueDatabase(
        path.join(stageLocalDir, 'residue.sqlite'),
        expectedResidue,
        {
          corruptCode: 'BACKUP_CORRUPT_DB',
          mismatchCode: 'BACKUP_COUNTS_MISMATCH',
          expectedProjectId: manifest.project_id,
        },
      );
    }

    const targetStat = lstatIfExists(targetDir);
    if (targetStat !== null) {
      targetExisted = true;
      if (!targetStat.isDirectory() || readdirSync(targetDir).length !== 0) {
        throw codedError('RESTORE_TARGET_CONFLICT', 'targetDir already exists and is not empty');
      }
    } else {
      mkdirSync(targetDir, { recursive: true });
      targetCreated = true;
    }
    void targetExisted;

    if (lstatIfExists(destLavatoryDir) !== null) {
      throw codedError('RESTORE_TARGET_CONFLICT', 'targetDir already contains .lavatory');
    }
    lavatoryWritten = true;
    cpSync(stageLavatoryDir, destLavatoryDir, { recursive: true });

    let store = null;
    try {
      store = openStore({
        project: manifest.project_id,
        dataDir: path.join(destLavatoryDir, 'local'),
      });
      const handoff = refreshHandoffView({
        projectRoot: targetDir,
        project: manifest.project_id,
        store,
      });
      if (!handoff || handoff.ok !== true) {
        throw codedError(
          'RESTORE_HANDOFF_FAILED',
          handoff && handoff.warning && handoff.warning.message
            ? handoff.warning.message
            : 'Failed to refresh HANDOFF.md',
        );
      }
    } finally {
      closeQuietly(store);
    }

    return {
      ok: true,
      apply: true,
      backup_dir: backupDir,
      target_dir: targetDir,
      project_id: manifest.project_id,
      counts: manifest.counts,
      handoff_refreshed: true,
      will_restore_residue: willRestoreResidue,
    };
  } catch (err) {
    if (stageDir) {
      try {
        rmSync(stageDir, { recursive: true, force: true });
      } catch {
      }
    }
    if (lavatoryWritten) {
      try {
        rmSync(destLavatoryDir, { recursive: true, force: true });
      } catch {
      }
    }
    if (targetCreated) {
      try {
        rmdirSync(targetDir);
      } catch {
      }
    }
    throw err;
  } finally {
    if (stageDir) {
      try {
        rmSync(stageDir, { recursive: true, force: true });
      } catch {
      }
    }
  }
}

function readLegacyRowsReadOnly(docsPath) {
  const stat = lstatIfExists(docsPath);
  if (stat === null || stat.isSymbolicLink() || !stat.isFile()) {
    return [];
  }
  const db = new DatabaseSync(docsPath, { readOnly: true });
  try {
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'docs'")
      .get();
    if (!table) return [];
    const columns = new Set(
      db.prepare('PRAGMA table_info("docs")').all().map((row) => String(row.name).toLowerCase()),
    );
    const columnExpr = (name, alias = name) => (
      columns.has(name) ? `"${name}" AS "${alias}"` : `NULL AS "${alias}"`
    );
    const select = [
      columnExpr('id'),
      columnExpr('key'),
      columnExpr('version'),
      columnExpr('status'),
      columnExpr('project'),
    ].join(', ');
    return db.prepare(`SELECT ${select} FROM "docs"`).all();
  } finally {
    closeQuietly(db);
  }
}

function collectUnmappableRecords(sourceHome) {
  if (typeof sourceHome !== 'string' || sourceHome.length === 0) {
    return [];
  }
  const docsPath = path.join(sourceHome, 'docs.sqlite');
  const rows = readLegacyRowsReadOnly(docsPath);
  const unmappable = [];
  for (const row of rows) {
    const reasons = [];
    const key = row.key;
    if (key === null || key === undefined || key === '') {
      reasons.push('null_or_empty_key');
    } else if (typeof key !== 'string') {
      reasons.push('invalid_key');
    }
    if (!Number.isSafeInteger(row.version) || row.version < 1) {
      reasons.push('invalid_version');
    }
    if (typeof row.status !== 'string' || !VALID_DOC_STATUSES.has(row.status)) {
      reasons.push('invalid_status');
    }
    if (typeof row.id !== 'string' || row.id.trim().length === 0) {
      reasons.push('missing_id');
    }
    if (reasons.length > 0) {
      unmappable.push({
        id: row.id ?? null,
        key: row.key ?? null,
        version: row.version ?? null,
        status: row.status ?? null,
        project: row.project ?? null,
        reason: reasons.join(', '),
      });
    }
  }
  return unmappable;
}

function verifyLegacyReadback(local, result) {
  const expectedDocs = Number(result && result.docs) || 0;
  const expectedEvents = Number(result && result.events) || 0;
  const docsPath = path.join(local.dataDir, 'docs.sqlite');

  if (expectedDocs > 0 || lstatIfExists(docsPath) !== null) {
    const stat = lstatIfExists(docsPath);
    if (stat === null || stat.isSymbolicLink() || !stat.isFile()) {
      throw codedError(
        'LEGACY_IMPORT_READBACK_FAILED',
        'target docs.sqlite is missing after apply',
      );
    }
    let db = null;
    try {
      db = new DatabaseSync(docsPath, { readOnly: true });
      const table = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'docs'")
        .get();
      let count = 0;
      if (table) {
        const row = db
          .prepare('SELECT COUNT(*) AS n FROM "docs" WHERE "project" = ?')
          .get(local.project);
        count = Number(firstColumnValue(row)) || 0;
      }
      if (count < expectedDocs) {
        throw codedError(
          'LEGACY_IMPORT_READBACK_FAILED',
          `target docs count ${count} is less than migrated docs count ${expectedDocs}`,
        );
      }
    } catch (error) {
      if (error && typeof error.code === 'string' && error.code.startsWith('LEGACY_IMPORT_')) {
        throw error;
      }
      throw codedError(
        'LEGACY_IMPORT_READBACK_FAILED',
        `target docs readback failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      closeQuietly(db);
    }
  }

  if (expectedEvents > 0) {
    const residuePath = path.join(local.dataDir, 'residue.sqlite');
    const stat = lstatIfExists(residuePath);
    if (stat === null || stat.isSymbolicLink() || !stat.isFile()) {
      throw codedError(
        'LEGACY_IMPORT_READBACK_FAILED',
        'target residue.sqlite is missing after apply',
      );
    }
    let db = null;
    try {
      db = new DatabaseSync(residuePath, { readOnly: true });
      const table = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'residue_events'")
        .get();
      let count = 0;
      if (table) {
        const row = db
          .prepare('SELECT COUNT(*) AS n FROM "residue_events" WHERE "project" = ?')
          .get(local.project);
        count = Number(firstColumnValue(row)) || 0;
      }
      if (count < expectedEvents) {
        throw codedError(
          'LEGACY_IMPORT_READBACK_FAILED',
          `target residue_events count ${count} is less than migrated events count ${expectedEvents}`,
        );
      }
    } catch (error) {
      if (error && typeof error.code === 'string' && error.code.startsWith('LEGACY_IMPORT_')) {
        throw error;
      }
      throw codedError(
        'LEGACY_IMPORT_READBACK_FAILED',
        `target residue readback failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      closeQuietly(db);
    }
  }
}

export function rehearseLegacyMigration({
  local,
  sourceProject,
  apply = false,
  env = process.env,
} = {}) {
  const sourceEnv = env && typeof env === 'object' ? env : {};
  const sourceHome = sourceEnv.LAVATORY_HOME || sourceEnv.PROJECT_DOCS_HOME;
  const unmappableRecords = collectUnmappableRecords(sourceHome);
  const result = importLegacy({ local, sourceProject, apply, env });

  let readbackVerified = false;
  let idempotentVerified = false;
  if (apply) {
    verifyLegacyReadback(local, result);
    const dryRun = importLegacy({ local, sourceProject, apply: false, env });
    if (dryRun.addedDocs !== 0 || dryRun.addedEvents !== 0) {
      throw codedError(
        'LEGACY_IMPORT_NOT_IDEMPOTENT',
        `legacy import dry-run after apply was not idempotent (addedDocs=${dryRun.addedDocs}, addedEvents=${dryRun.addedEvents})`,
      );
    }
    readbackVerified = true;
    idempotentVerified = true;
  }

  return {
    ok: true,
    apply,
    source_project: sourceProject,
    result,
    unmappable_records: unmappableRecords,
    agent_proposal_only: true,
    readback_verified: readbackVerified,
    idempotent_verified: idempotentVerified,
  };
}
