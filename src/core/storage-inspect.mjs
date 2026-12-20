import fs from 'node:fs';
import path from 'node:path';
import { resolveLocalProject } from './local-project.mjs';
import {
  DIAGNOSTICS_MAX_BYTES,
  DIAGNOSTICS_MAX_FILES,
  DIAGNOSTICS_MAX_AGE_MS,
} from './diagnostics.mjs';

const DATABASE_FILES = new Set([
  'local/docs.sqlite',
  'local/docs.sqlite-wal',
  'local/docs.sqlite-shm',
  'local/docs.sqlite-journal',
  'local/residue.sqlite',
  'local/residue.sqlite-wal',
  'local/residue.sqlite-shm',
  'local/residue.sqlite-journal',
]);

const ACTIVE_DIAGNOSTICS_LOG = 'local/logs/diagnostics.jsonl';
const ROTATED_DIAGNOSTICS_LOG_PATTERN = /^local\/logs\/diagnostics\.[^/]+\.jsonl$/;
const TEMP_FILE_PATTERN = /^\.HANDOFF\.md\..+\.tmp$/;

function createEmptyCategories() {
  return {
    databases: { bytes: 0, files: [] },
    derived: { bytes: 0, files: [] },
    logs: { bytes: 0, files: [] },
    other: { bytes: 0, files: [] },
  };
}

function createRetentionPolicy() {
  return {
    databases: 'retained_until_user_backup_or_manual_removal',
    derived: 'regenerated_from_docs_sqlite_on_write_or_refresh',
    logs: {
      max_bytes_per_file: DIAGNOSTICS_MAX_BYTES,
      max_files: DIAGNOSTICS_MAX_FILES,
      max_age_days: Math.round(DIAGNOSTICS_MAX_AGE_MS / (24 * 60 * 60 * 1000)),
    },
  };
}

function classify(relativePath) {
  if (DATABASE_FILES.has(relativePath)) return 'databases';
  if (relativePath === 'HANDOFF.md') return 'derived';
  if (
    relativePath === ACTIVE_DIAGNOSTICS_LOG ||
    ROTATED_DIAGNOSTICS_LOG_PATTERN.test(relativePath)
  ) {
    return 'logs';
  }
  return 'other';
}

function compareByPath(a, b) {
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return 0;
}

/**
 * Read-only inspection of local storage under `<local.root>/.lavatory`.
 * Never creates directories or files, and never follows symlinks.
 */
export function inspectStorage({ root = process.cwd(), env = process.env } = {}) {
  const local = resolveLocalProject({ cwd: root, env });

  if (!local) {
    return {
      ok: true,
      initialized: false,
      categories: createEmptyCategories(),
      total_bytes: 0,
      retention_policy: createRetentionPolicy(),
      cleanup_preview: {
        mode: 'preview_only',
        reclaimable_bytes: 0,
        candidates: [],
      },
    };
  }

  const categories = createEmptyCategories();
  const candidates = [];

  const recordFile = (relativePath, stat, symlink) => {
    const category = symlink ? 'other' : classify(relativePath);
    const bytes = symlink ? 0 : stat.size;
    const fileEntry = { path: relativePath, bytes };
    if (symlink) fileEntry.symlink = true;

    categories[category].bytes += bytes;
    categories[category].files.push(fileEntry);

    if (symlink) return;

    if (category === 'logs' && ROTATED_DIAGNOSTICS_LOG_PATTERN.test(relativePath)) {
      candidates.push({
        path: relativePath,
        bytes,
        category,
        reason: 'rotated_diagnostics_log',
      });
    } else if (category === 'other' && TEMP_FILE_PATTERN.test(relativePath)) {
      candidates.push({
        path: relativePath,
        bytes,
        category,
        reason: 'stale_temp_file',
      });
    }
  };

  const baseDir = path.join(local.root, '.lavatory');
  let baseStat = null;
  try {
    baseStat = fs.lstatSync(baseDir);
  } catch {
    baseStat = null;
  }

  if (baseStat && baseStat.isDirectory() && !baseStat.isSymbolicLink()) {
    const stack = [{ abs: baseDir, rel: '' }];

    while (stack.length > 0) {
      const current = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(current.abs, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        const entryAbs = path.join(current.abs, entry.name);
        const entryRel = current.rel ? `${current.rel}/${entry.name}` : entry.name;

        let stat;
        try {
          stat = fs.lstatSync(entryAbs);
        } catch {
          continue;
        }

        if (stat.isSymbolicLink()) {
          recordFile(entryRel, stat, true);
        } else if (stat.isDirectory()) {
          stack.push({ abs: entryAbs, rel: entryRel });
        } else if (stat.isFile()) {
          recordFile(entryRel, stat, false);
        } else {
          // Other special filesystem entries: record without following or reading.
          categories.other.files.push({ path: entryRel, bytes: 0 });
        }
      }
    }
  }

  for (const categoryName of ['databases', 'derived', 'logs', 'other']) {
    categories[categoryName].files.sort(compareByPath);
  }
  candidates.sort(compareByPath);

  const total_bytes =
    categories.databases.bytes +
    categories.derived.bytes +
    categories.logs.bytes +
    categories.other.bytes;

  const reclaimable_bytes = candidates.reduce((sum, candidate) => sum + candidate.bytes, 0);

  return {
    ok: true,
    initialized: true,
    project_id: local.project,
    categories,
    total_bytes,
    retention_policy: createRetentionPolicy(),
    cleanup_preview: {
      mode: 'preview_only',
      reclaimable_bytes,
      candidates,
    },
  };
}
