import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { resolveLocalProject } from './local-project.mjs';
import {
  preferredEnvValue,
  resolveDefaultDataDir,
  resolveProject,
} from './project.mjs';
import {
  isLocalCaptureRegistered,
  resolveRegistryUserDataDir,
} from '../capture/local-capture-registry.mjs';

const UNVERIFIED = Object.freeze([
  'Whether any live MCP server process is currently attached to this project',
  'Whether live capture hooks are installed and firing in host clients',
  'Whether a running process currently holds a lock on the databases',
  'Freshness of document anchors against files outside this read-only check',
]);

function safeExists(target) {
  if (typeof target !== 'string' || target.length === 0) {
    return false;
  }
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function canonicalPath(target) {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function samePath(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') {
    return false;
  }
  const a = canonicalPath(left);
  const b = canonicalPath(right);
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function errorCode(error) {
  if (error && typeof error === 'object' && typeof error.code === 'string' && error.code.length > 0) {
    return error.code;
  }
  return 'UNKNOWN_ERROR';
}

function errorMessage(error) {
  if (error instanceof Error && typeof error.message === 'string' && error.message.length > 0) {
    return error.message;
  }
  if (error && typeof error === 'object' && typeof error.message === 'string' && error.message.length > 0) {
    return error.message;
  }
  if (typeof error === 'string' && error.length > 0) {
    return error;
  }
  return errorCode(error);
}

function classifyDatabaseError(error) {
  const text = [
    error?.code,
    error?.errcode,
    error?.message,
  ]
    .filter((part) => part !== undefined && part !== null)
    .map((part) => String(part))
    .join(' ')
    .toLowerCase();
  if (
    text.includes('not a database') ||
    text.includes('sqlite_notadb') ||
    text.includes('corrupt') ||
    text.includes('malformed') ||
    text.includes('encrypted') ||
    text.includes('no such table') ||
    text.includes('no such column')
  ) {
    return 'DOCS_DB_CORRUPT';
  }
  return 'DOCS_DB_UNREADABLE';
}

function hasDocsTable(db) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get('docs');
  return row !== undefined;
}

const HANDOFF_SNAPSHOT_READ_BYTES = 8 * 1024;

function inspectHandoffSnapshot(local) {
  const handoffPath = path.join(local.root, '.lavatory', 'HANDOFF.md');
  let stat;
  try {
    stat = fs.lstatSync(handoffPath);
  } catch {
    return { exists: false, suggestsActiveDocs: false };
  }
  if (!stat.isFile()) {
    return { exists: true, suggestsActiveDocs: false };
  }
  let content = '';
  let fd = null;
  try {
    fd = fs.openSync(handoffPath, 'r');
    const buffer = Buffer.alloc(HANDOFF_SNAPSHOT_READ_BYTES);
    const bytesRead = fs.readSync(fd, buffer, 0, HANDOFF_SNAPSHOT_READ_BYTES, 0);
    content = buffer.subarray(0, bytesRead).toString('utf8');
  } catch {
    return { exists: true, suggestsActiveDocs: false };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Best-effort close; diagnostics must not fail on cleanup.
      }
    }
  }
  const hasIndex = content.includes('## Active Documents Index');
  const hasExcerpts = content.includes('## Active Handoff & Decision Excerpts');
  const hasNoActiveDocs = content.includes('_No active documents._');
  const hasActiveTableRow = /^\|\s*[a-z0-9][a-z0-9._-]*@\d+\s*\|/m.test(content);
  const suggestsActiveDocs =
    hasActiveTableRow || ((hasIndex || hasExcerpts) && !hasNoActiveDocs);
  return { exists: true, suggestsActiveDocs };
}

function inspectLocalDocsDb(local) {
  const dbPath = path.join(local.dataDir, 'docs.sqlite');
  if (!safeExists(dbPath)) {
    return { ok: true, exists: false, activeDocCount: 0 };
  }
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    if (!hasDocsTable(db)) {
      return {
        ok: false,
        exists: true,
        reason_code: 'DOCS_DB_CORRUPT',
        message: 'local docs.sqlite is missing the docs table',
      };
    }
    const projects = db.prepare('SELECT DISTINCT project FROM docs').all();
    for (const row of projects) {
      if (row.project !== local.project) {
        return {
          ok: false,
          exists: true,
          reason_code: 'PROJECT_ID_MISMATCH',
          message:
            'local docs.sqlite contains documents for project ' +
            `${String(row.project)} but the local marker is ${local.project}`,
        };
      }
    }
    const countRow = db
      .prepare("SELECT COUNT(*) AS total FROM docs WHERE project = ? AND status = 'active'")
      .get(local.project);
    return {
      ok: true,
      exists: true,
      activeDocCount: Number(countRow?.total ?? 0),
    };
  } catch (error) {
    return {
      ok: false,
      exists: true,
      reason_code: classifyDatabaseError(error),
      message: errorMessage(error),
    };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Best-effort close; diagnostics must not fail on cleanup.
      }
    }
  }
}

function inspectLegacyDocsDb(dbPath, legacyProject) {
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    if (!hasDocsTable(db)) {
      return {
        ok: false,
        docCount: 0,
        reason_code: 'DOCS_DB_CORRUPT',
        message: 'legacy archive docs.sqlite is missing the docs table',
      };
    }
    const countRow = db
      .prepare('SELECT COUNT(*) AS total FROM docs WHERE project = ?')
      .get(legacyProject);
    return {
      ok: true,
      docCount: Number(countRow?.total ?? 0),
    };
  } catch (error) {
    return {
      ok: false,
      docCount: 0,
      reason_code: classifyDatabaseError(error),
      message: errorMessage(error),
    };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Best-effort close; diagnostics must not fail on cleanup.
      }
    }
  }
}

function nextStepsFor(state, reasonCode, legacyProject) {
  const legacyRef =
    typeof legacyProject === 'string' && legacyProject.length > 0
      ? legacyProject
      : '<legacy-project>';
  if (state === 'uninitialized') {
    return [
      'Run `lavatory init` in the project root to create local .lavatory/ storage.',
      'If you expected legacy data, verify LAVATORY_HOME and the project identity.',
    ];
  }
  if (state === 'legacy_only') {
    return [
      'Run `lavatory init` in the project root to create local .lavatory/ storage.',
      `Preview migration with \`lavatory import-legacy ${legacyRef}\` (dry-run) before using \`--apply\`.`,
    ];
  }
  if (state === 'healthy') {
    return [
      'No action needed; local storage is valid and no conflicting legacy rows were detected.',
    ];
  }
  if (state === 'dual_store_conflict') {
    return [
      'Choose one source of truth: local .lavatory/ is active and legacy archive rows still exist.',
      `Preview reconciliation with \`lavatory import-legacy ${legacyRef}\`; back up and retire the legacy archive after verifying the local copy.`,
    ];
  }
  switch (reasonCode) {
    case 'PROJECT_ID_MISMATCH':
      return [
        'Stop using this local docs.sqlite; its rows belong to a different project ID than .lavatory/project.json.',
        'Back up the affected files, restore the matching .lavatory/ marker/database pair, or initialize a clean project and import verified data.',
      ];
    case 'DOCS_DB_CORRUPT':
      return [
        'Back up the affected docs.sqlite and verify its integrity before writing anything.',
        'Restore a healthy copy or recover documents from export/backup, then rerun `lavatory doctor --json`.',
      ];
    case 'DOCS_DB_UNREADABLE':
      return [
        'Check that the affected docs.sqlite exists as a regular readable file and is not locked by another process.',
        'Fix filesystem permissions or close the locking process, then rerun `lavatory doctor --json`.',
      ];
    case 'DOCS_DB_MISSING_WITH_SNAPSHOT':
      return [
        'Verify backups or exports before writing any new documents; local docs.sqlite is missing while .lavatory/HANDOFF.md references prior active documents.',
        'Restore the matching .lavatory/local/docs.sqlite from backup/export, or explicitly confirm the prior history is intentionally gone before continuing.',
      ];
    case 'LAVATORY_MARKER_INVALID':
      return [
        'Inspect .lavatory/project.json; restore a valid version-1 marker or move the corrupt .lavatory/ aside before re-initializing.',
        'Do not write to any database under the invalid marker until the marker is repaired.',
      ];
    case 'LAVATORY_ROOT_INVALID':
      return [
        'Set LAVATORY_ROOT to an absolute existing project directory containing a valid .lavatory/ marker, or unset it.',
      ];
    case 'LAVATORY_HOME_INVALID':
      return [
        'Set LAVATORY_HOME (or PROJECT_DOCS_HOME) to an absolute directory path, or unset it to use the default data directory.',
      ];
    case 'LAVATORY_PROJECT_CONFLICT':
      return [
        'Unset LAVATORY_PROJECT/PROJECT_DOCS_PROJECT or align it with the id in .lavatory/project.json.',
      ];
    case 'LAVATORY_LAYOUT_INVALID':
      return [
        'Inspect .lavatory/ layout: it must contain .gitignore ("*"), project.json, and the local/ directory.',
      ];
    case 'CAPTURE_REGISTRY_INVALID':
      return [
        'Inspect capture-roots.json in the configured data directory and repair invalid JSON/schema or permissions.',
        'Re-register only after the registry is readable; capture stays disabled while the registry is invalid.',
      ];
    default:
      return [
        `Inspect and fix the reported condition (${reasonCode}), then rerun \`lavatory doctor --json\`.`,
      ];
  }
}

export function diagnoseProject({ cwd = process.cwd(), env = process.env } = {}) {
  const activeEnv = env && typeof env === 'object' ? env : {};
  const activeEnvKeys = Object.keys(activeEnv)
    .filter(
      (name) =>
        (name.startsWith('LAVATORY_') || name.startsWith('PROJECT_DOCS_')) &&
        typeof activeEnv[name] === 'string' &&
        activeEnv[name].length > 0,
    )
    .sort();

  let cwdReal;
  let cwdFailure = null;
  try {
    cwdReal = fs.realpathSync.native(cwd);
  } catch (error) {
    cwdFailure = error;
    try {
      cwdReal = path.resolve(cwd);
    } catch {
      cwdReal = typeof cwd === 'string' ? cwd : '';
    }
  }

  let local = null;
  let localFailure = cwdFailure;
  if (!localFailure) {
    try {
      local = resolveLocalProject({ cwd: cwdReal, env: activeEnv });
    } catch (error) {
      localFailure = error;
    }
  }
  const localFailureCode = localFailure ? errorCode(localFailure) : null;

  let archiveDataDir = null;
  let homeFailure = null;
  try {
    const configuredHome = preferredEnvValue(
      activeEnv,
      'LAVATORY_HOME',
      'PROJECT_DOCS_HOME',
    );
    if (configuredHome !== undefined) {
      if (!path.isAbsolute(configuredHome)) {
        homeFailure = {
          code: 'LAVATORY_HOME_INVALID',
          message: 'LAVATORY_HOME must be an absolute path',
        };
        archiveDataDir = configuredHome;
      } else {
        archiveDataDir = path.normalize(configuredHome);
      }
    } else {
      archiveDataDir = resolveDefaultDataDir();
    }
  } catch (error) {
    homeFailure = {
      code: 'LAVATORY_HOME_INVALID',
      message: errorMessage(error),
    };
    archiveDataDir = null;
  }

  const dataDir = local ? local.dataDir : archiveDataDir;
  const docsDbExists = dataDir
    ? safeExists(path.join(dataDir, 'docs.sqlite'))
    : false;
  const residueDbExists = dataDir
    ? safeExists(path.join(dataDir, 'residue.sqlite'))
    : false;

  const envWithoutLocal = { ...activeEnv };
  delete envWithoutLocal.LAVATORY_ROOT;
  if (local) {
    delete envWithoutLocal.LAVATORY_PROJECT;
    delete envWithoutLocal.PROJECT_DOCS_PROJECT;
  }

  let derivedProject = null;
  try {
    derivedProject = resolveProject({
      cwd: local ? local.root : cwdReal,
      env: envWithoutLocal,
    });
  } catch {
    derivedProject = null;
  }

  const root = local ? local.root : null;
  const project = local ? local.project : derivedProject;
  const legacyProject = derivedProject ?? project;
  const mode =
    local || (localFailure && localFailureCode !== 'LAVATORY_CWD_INVALID')
      ? 'local'
      : 'archive';

  let captureRegistered = false;
  let captureRegistryError;
  if (local) {
    try {
      const userDataDir = resolveRegistryUserDataDir(activeEnv);
      captureRegistered = isLocalCaptureRegistered({
        root: local.root,
        project: local.project,
        userDataDir,
      });
    } catch (error) {
      captureRegistered = false;
      captureRegistryError =
        typeof error?.code === 'string' && error.code.length > 0
          ? error.code
          : 'CAPTURE_REGISTRY_INVALID';
    }
  }

  const legacyArchive = {
    dataDir: archiveDataDir,
    project: legacyProject,
    docsDbExists: false,
    docCount: 0,
  };
  let legacyFailure = null;
  if (archiveDataDir && !homeFailure) {
    const skippedSamePath = local && samePath(archiveDataDir, local.dataDir);
    if (!skippedSamePath) {
      const archiveDocsPath = path.join(archiveDataDir, 'docs.sqlite');
      const archiveDocsExists = safeExists(archiveDocsPath);
      legacyArchive.docsDbExists = archiveDocsExists;
      if (archiveDocsExists) {
        const inspected = inspectLegacyDocsDb(archiveDocsPath, legacyProject);
        if (!inspected.ok) {
          legacyFailure = {
            code: inspected.reason_code,
            message: inspected.message,
          };
        } else {
          legacyArchive.docCount = inspected.docCount;
        }
      }
    }
  }

  let localDbFailure = null;
  let handoffSnapshot = { exists: false, suggestsActiveDocs: false };
  if (local) {
    const inspected = inspectLocalDocsDb(local);
    if (!inspected.ok) {
      localDbFailure = {
        code: inspected.reason_code,
        message: inspected.message,
      };
    }
    if (!docsDbExists) {
      handoffSnapshot = inspectHandoffSnapshot(local);
    }
  }

  let state;
  let reason_code;
  if (localFailure) {
    state = 'error';
    reason_code = localFailureCode;
  } else if (homeFailure) {
    state = 'error';
    reason_code = homeFailure.code;
  } else if (localDbFailure) {
    state = 'error';
    reason_code = localDbFailure.code;
  } else if (handoffSnapshot.suggestsActiveDocs) {
    state = 'error';
    reason_code = 'DOCS_DB_MISSING_WITH_SNAPSHOT';
  } else if (legacyFailure) {
    state = 'error';
    reason_code = legacyFailure.code;
  } else if (captureRegistryError !== undefined) {
    state = 'error';
    reason_code = captureRegistryError;
  } else if (!local) {
    if (legacyArchive.docCount > 0) {
      state = 'legacy_only';
      reason_code = 'LEGACY_ARCHIVE_DETECTED';
    } else {
      state = 'uninitialized';
      reason_code = 'NO_LAVATORY_FOUND';
    }
  } else if (legacyArchive.docCount > 0) {
    state = 'dual_store_conflict';
    reason_code = 'DUAL_STORE_CONFLICT';
  } else if (local && !docsDbExists) {
    state = 'healthy';
    reason_code = 'LOCAL_INITIALIZED_EMPTY';
  } else {
    state = 'healthy';
    reason_code = 'LOCAL_HEALTHY';
  }

  const report = {
    mode,
    cwd: cwdReal,
    root,
    project,
    dataDir,
    docsDbExists,
    residueDbExists,
    captureRegistered,
    activeEnvKeys,
    state,
    reason_code,
    next_steps: nextStepsFor(state, reason_code, legacyProject),
    unverified: [...UNVERIFIED],
    legacyArchive,
  };
  if (captureRegistryError !== undefined) {
    report.captureRegistryError = captureRegistryError;
  }
  if (handoffSnapshot.suggestsActiveDocs) {
    report.warnings = [
      {
        code: 'DOCS_DB_MISSING_WITH_SNAPSHOT',
        message:
          'Local .lavatory/HANDOFF.md references prior active documents, but .lavatory/local/docs.sqlite is missing.',
      },
    ];
  }
  return report;
}
