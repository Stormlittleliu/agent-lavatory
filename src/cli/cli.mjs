#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openStore } from '../core/store.mjs';
import {
  preferredEnvValue,
  resolveDefaultDataDir,
  resolveProject,
} from '../core/project.mjs';
import {
  formatGuideBlock,
  parseProjectInitArgs,
  preflightEntrypointGuide,
  previewEntrypointGuide,
  removeEntrypointGuide,
  runInitCommand,
  writeEntrypointGuide,
} from './init-cli.mjs';
import { initLocalProject, resolveLocalProject } from '../core/local-project.mjs';
import { refreshHandoffView } from '../core/handoff-view.mjs';
import {
  buildSanitizedShare,
  readActiveDocsReadOnly,
  writeSanitizedShare,
} from '../core/share-export.mjs';
import {
  disableLocalCapture,
  enableLocalCapture,
  isLocalCaptureRegistered,
  listLocalCapture,
  resolveRegistryUserDataDir,
} from '../capture/local-capture-registry.mjs';
import { computeFileAnchor } from '../core/freshness.mjs';
import { listDocsWithFreshness, readDocWithFreshness } from '../core/queries.mjs';
import { diagnoseProject } from '../core/doctor.mjs';
import { PACKAGE_NAME, PACKAGE_VERSION } from '../core/version.mjs';
import { createBackup, restoreBackup } from '../core/backup.mjs';
import { emitDiagnosticEvent, readDiagnosticLogs } from '../core/diagnostics.mjs';
import { buildSupportBundle } from '../core/support-bundle.mjs';
import { inspectStorage } from '../core/storage-inspect.mjs';
import { runRestaurantCommand } from './restaurant-cli.mjs';

const NL = '\n';
const SHARE_USAGE =
  'Usage: lavatory share [--keys k1,k2] [--kind handoff,decision] [--out <abs-file>] [--apply --confirm-sha256 <64-hex>] [--json]';
const MISSING_DB_WITH_SNAPSHOT = 'DOCS_DB_MISSING_WITH_SNAPSHOT';
const MISSING_DB_WITH_SNAPSHOT_MESSAGE =
  'DOCS_DB_MISSING_WITH_SNAPSHOT: local .lavatory/local/docs.sqlite is missing while ' +
  '.lavatory/HANDOFF.md references prior active documents. CLI did not create or open the ' +
  'private document store. Run the read-only `lavatory doctor --json` first and verify backups ' +
  'or exports before restoring or writing; do not continue against a new empty database.';

function formatError(err) {
  if (err instanceof Error) {
    return err.message || err.name || 'Error';
  }
  if (err && typeof err === 'object') {
    if (typeof err.code === 'string' && err.code.length > 0) {
      return typeof err.message === 'string' && err.message.length > 0
        ? `${err.code}: ${err.message}`
        : err.code;
    }
    if (typeof err.message === 'string' && err.message.length > 0) {
      return err.message;
    }
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err);
}

function isWithin(parent, child) {
  const p = process.platform === 'win32' ? parent.toLowerCase() : parent;
  const c = process.platform === 'win32' ? child.toLowerCase() : child;
  const rel = path.relative(p, c);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function isInsideLavatory(local, target) {
  if (!local) {
    return false;
  }
  const stateDir = path.join(local.root, '.lavatory');
  if (isWithin(stateDir, target)) {
    return true;
  }
  try {
    const realStateDir = fs.realpathSync(stateDir);
    return isWithin(realStateDir, target);
  } catch {
    return false;
  }
}

function pathExistsLstat(target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return false;
    }
    throw error;
  }
}

function prepareExportDir(input, local) {
  if (typeof input !== 'string' || input.length === 0) {
    throw { ok: false, code: 'EXPORT_DIR_REQUIRED' };
  }
  if (!path.isAbsolute(input)) {
    throw { ok: false, code: 'EXPORT_DIR_NOT_ABSOLUTE' };
  }

  const lexicalCwd = path.resolve(process.cwd());
  const lexicalTarget = path.resolve(input);
  if (isInsideLavatory(local, lexicalTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_INSIDE_LAVATORY' };
  }
  if (isWithin(lexicalCwd, lexicalTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_INSIDE_CWD' };
  }
  if (pathExistsLstat(lexicalTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_EXISTS' };
  }

  const parent = path.dirname(lexicalTarget);
  const base = path.basename(lexicalTarget);
  if (!base || base === '.' || base === '..') {
    throw { ok: false, code: 'EXPORT_DIR_INVALID' };
  }

  let realParent;
  try {
    realParent = fs.realpathSync(parent);
  } catch {
    throw { ok: false, code: 'EXPORT_PARENT_NOT_FOUND' };
  }
  let realCwd;
  try {
    realCwd = fs.realpathSync(lexicalCwd);
  } catch {
    realCwd = lexicalCwd;
  }

  const realTarget = path.resolve(realParent, base);
  if (isInsideLavatory(local, realTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_INSIDE_LAVATORY' };
  }
  if (isWithin(realCwd, realTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_INSIDE_CWD' };
  }
  if (pathExistsLstat(realTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_EXISTS' };
  }

  let stat;
  try {
    stat = fs.statSync(realParent);
  } catch {
    throw { ok: false, code: 'EXPORT_PARENT_NOT_FOUND' };
  }
  if (!stat.isDirectory()) {
    throw { ok: false, code: 'EXPORT_PARENT_NOT_DIRECTORY' };
  }
  return realTarget;
}

function stripBody(item) {
  const copy = {};
  for (const key of Object.keys(item)) {
    if (key !== 'body') {
      copy[key] = item[key];
    }
  }
  return copy;
}

function writeStdout(buf) {
  return new Promise((resolve, reject) => {
    if (!buf || buf.length === 0) {
      resolve();
      return;
    }
    try {
      process.stdout.write(buf, (error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    } catch (error) {
      reject(error);
    }
  });
}

async function writeJson(value) {
  await writeStdout(Buffer.from(JSON.stringify(value, null, 2) + NL, 'utf8'));
}

function cmdExport(store, project, targetDir) {
  const docs = store.snapshot();
  if (!Array.isArray(docs)) {
    throw { ok: false, code: 'INVALID_SNAPSHOT_RESPONSE' };
  }
  const activeDocs = docs.filter((doc) => doc && typeof doc === 'object' && doc.status === 'active');

  try {
    fs.mkdirSync(targetDir);
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      throw { ok: false, code: 'EXPORT_DIR_EXISTS' };
    }
    throw error;
  }

  try {
    const items = [];
    for (const doc of activeDocs) {
      if (typeof doc.body !== 'string') {
        throw { ok: false, code: 'INVALID_DOCUMENT' };
      }
      const buf = Buffer.from(doc.body, 'utf8');
      const fileName = 'doc-' + crypto.randomUUID() + '.md';
      fs.writeFileSync(path.join(targetDir, fileName), buf);
      const digest = crypto.createHash('sha256').update(buf).digest('hex');
      const meta = {};
      for (const key of Object.keys(doc)) {
        if (key !== 'body') {
          meta[key] = doc[key];
        }
      }
      items.push(Object.assign({}, meta, { file: fileName, sha256: digest }));
    }
    const manifest = { project, items };
    fs.writeFileSync(
      path.join(targetDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + NL,
      'utf8',
    );
  } catch (error) {
    try {
      fs.rmSync(targetDir, { recursive: true, force: true });
    } catch {
    }
    throw error;
  }
}

function findGitRoot(startDir) {
  let dir = startDir;
  for (;;) {
    const candidate = path.join(dir, '.git');
    let stat = null;
    try {
      stat = fs.statSync(candidate);
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw error;
      }
      stat = null;
    }
    if (stat && (stat.isFile() || stat.isDirectory())) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

function parseCaptureCommand(args) {
  const usage = 'Usage: lavatory capture <enable|disable|list> [--root <abs-dir>]';
  const sub = args[0];
  if (sub !== 'enable' && sub !== 'disable' && sub !== 'list') {
    throw { ok: false, code: 'USAGE', message: usage };
  }
  if (sub === 'list') {
    if (args.length !== 1) {
      throw { ok: false, code: 'USAGE', message: usage };
    }
    return { sub, root: null };
  }
  let root = null;
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--root') {
      if (root !== null) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      const next = args[i + 1];
      if (typeof next !== 'string' || next.length === 0 || next.startsWith('-')) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      root = next;
      i += 1;
    } else if (arg.startsWith('--root=')) {
      if (root !== null) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      const inline = arg.slice('--root='.length);
      if (inline.length === 0) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      root = inline;
    } else {
      throw { ok: false, code: 'USAGE', message: usage };
    }
  }
  if (root !== null && !path.isAbsolute(root)) {
    throw {
      ok: false,
      code: 'CAPTURE_ROOT_INVALID',
      message: `--root must be an absolute path: ${root}`,
    };
  }
  return { sub, root };
}

function parseRefreshArgs(args) {
  const usage = 'Usage: lavatory refresh [--dir <path>] [--json]';
  let dir = null;
  let json = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') {
      if (json) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      json = true;
    } else if (arg === '--dir') {
      if (dir !== null) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      const next = args[i + 1];
      if (typeof next !== 'string' || next.length === 0 || next.startsWith('-')) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      dir = next;
      i += 1;
    } else if (arg.startsWith('--dir=')) {
      if (dir !== null) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      const inline = arg.slice('--dir='.length);
      if (inline.length === 0) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      dir = inline;
    } else {
      throw { ok: false, code: 'USAGE', message: usage };
    }
  }
  return { dir, json };
}

function parseListArgs(args) {
  const usage =
    'Usage: lavatory list [--query <text>] [--kind <kind>] [--scope <scope>] [--limit <n>] [--offset <n>] [--json]';
  const options = {
    query: undefined,
    kind: undefined,
    scope: undefined,
    limit: undefined,
    offset: undefined,
    json: false,
  };
  const seen = new Set();
  const valueFlags = new Set(['query', 'kind', 'scope', 'limit', 'offset']);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') {
      if (options.json) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      options.json = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      throw { ok: false, code: 'USAGE', message: usage };
    }
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const key = flag.slice(2);
    if (!valueFlags.has(key)) {
      throw { ok: false, code: 'USAGE', message: usage };
    }
    if (seen.has(key)) {
      throw { ok: false, code: 'USAGE', message: usage };
    }
    let value;
    if (eq !== -1) {
      value = arg.slice(eq + 1);
      if (value.length === 0) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
    } else {
      const next = args[i + 1];
      if (typeof next !== 'string' || next.length === 0 || next.startsWith('-')) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      value = next;
      i += 1;
    }
    seen.add(key);
    if (key === 'limit' || key === 'offset') {
      if (!/^[0-9]+$/.test(value)) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed)) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      if (key === 'limit' && (parsed < 1 || parsed > 100)) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      if (key === 'offset' && parsed < 0) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      options[key] = parsed;
    } else {
      options[key] = value;
    }
  }
  return options;
}

function parseShareArgs(args) {
  const usageError = () => ({ ok: false, code: 'USAGE', message: SHARE_USAGE });
  const options = {
    keys: null,
    kinds: null,
    outPath: null,
    confirmSha256: null,
    apply: false,
    json: false,
  };
  const seen = new Set();
  const valueFlags = new Set(['keys', 'kind', 'out', 'confirm-sha256']);
  const parseList = (raw) => {
    const parts = raw.split(',').map((part) => part.trim());
    if (parts.length === 0 || parts.some((part) => part.length === 0)) {
      throw usageError();
    }
    return parts;
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--apply') {
      if (options.apply) {
        throw usageError();
      }
      options.apply = true;
      continue;
    }
    if (arg === '--json') {
      if (options.json) {
        throw usageError();
      }
      options.json = true;
      continue;
    }
    if (typeof arg !== 'string' || !arg.startsWith('--')) {
      throw usageError();
    }
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const key = flag.slice(2);
    if (!valueFlags.has(key) || seen.has(key)) {
      throw usageError();
    }
    let value;
    if (eq !== -1) {
      value = arg.slice(eq + 1);
      if (value.length === 0) {
        throw usageError();
      }
    } else {
      const next = args[i + 1];
      if (typeof next !== 'string' || next.length === 0 || next.startsWith('-')) {
        throw usageError();
      }
      value = next;
      i += 1;
    }
    seen.add(key);
    if (key === 'keys') {
      options.keys = parseList(value);
    } else if (key === 'kind') {
      options.kinds = parseList(value);
    } else if (key === 'out') {
      options.outPath = value;
    } else {
      options.confirmSha256 = value;
    }
  }
  return options;
}

function parseReadArgs(args) {
  const usage = 'Usage: lavatory read <key> [--version <n>] [--json]';
  const usageError = () => ({ ok: false, code: 'USAGE', message: usage });
  const parseVersion = (raw) => {
    if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) {
      throw usageError();
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      throw usageError();
    }
    return parsed;
  };
  let key = null;
  let version;
  let versionSeen = false;
  let json = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') {
      if (json) {
        throw usageError();
      }
      json = true;
    } else if (arg === '--version') {
      if (versionSeen) {
        throw usageError();
      }
      const next = args[i + 1];
      if (typeof next !== 'string' || next.length === 0 || next.startsWith('-')) {
        throw usageError();
      }
      versionSeen = true;
      version = parseVersion(next);
      i += 1;
    } else if (arg.startsWith('--version=')) {
      if (versionSeen) {
        throw usageError();
      }
      versionSeen = true;
      version = parseVersion(arg.slice('--version='.length));
    } else if (arg.startsWith('-')) {
      throw usageError();
    } else {
      if (key !== null) {
        throw usageError();
      }
      key = arg;
    }
  }
  if (key === null || key.length === 0) {
    throw usageError();
  }
  return { key, version, json };
}

function errorEnvelope(error) {
  let code = 'ERROR';
  let message = formatError(error);
  if (error instanceof Error) {
    if (typeof error.code === 'string' && error.code.length > 0) {
      code = error.code;
    }
    if (typeof error.message === 'string' && error.message.length > 0) {
      message = error.message;
    }
  } else if (error && typeof error === 'object') {
    if (typeof error.code === 'string' && error.code.length > 0) {
      code = error.code;
    }
    if (typeof error.message === 'string' && error.message.length > 0) {
      message = error.message;
    }
  } else if (typeof error === 'string' && error.length > 0) {
    code = error;
    message = error;
  }
  if (typeof message !== 'string' || message.length === 0) {
    message = code;
  }
  return { ok: false, code, message };
}

function resolveAnchorRelPath(root, cwdReal, inputPath) {
  if (typeof inputPath !== 'string' || inputPath.length === 0 || inputPath.includes('\u0000')) {
    return inputPath;
  }
  const resolved = path.resolve(cwdReal, inputPath);
  const rel = path.relative(root, resolved);
  return path.sep === '/' ? rel : rel.split(path.sep).join('/');
}

function usageError(message) {
  return { ok: false, code: 'USAGE', message };
}

function parsePositiveIntFlag(raw, usage) {
  if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) {
    throw usageError(usage);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw usageError(usage);
  }
  return parsed;
}

function parseBackupArgs(args) {
  const usage = 'Usage: lavatory backup <outDir> [--include-residue] [--json]';
  let outDir = null;
  let includeResidue = false;
  let json = false;
  for (const arg of args) {
    if (arg === '--include-residue') {
      if (includeResidue) throw usageError(usage);
      includeResidue = true;
    } else if (arg === '--json') {
      if (json) throw usageError(usage);
      json = true;
    } else if (
      typeof arg !== 'string' ||
      arg.length === 0 ||
      arg.startsWith('-') ||
      outDir !== null
    ) {
      throw usageError(usage);
    } else {
      outDir = arg;
    }
  }
  if (outDir === null) {
    throw usageError(usage);
  }
  return { outDir, includeResidue, json };
}

function parseRestoreArgs(args) {
  const usage =
    'Usage: lavatory restore <backupDir> <targetDir> [--apply] [--expected-project <id>] [--include-residue] [--json]';
  const options = {
    backupDir: null,
    targetDir: null,
    apply: false,
    expectedProjectId: null,
    includeResidue: false,
    json: false,
  };
  const seen = new Set();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--apply') {
      if (options.apply) throw usageError(usage);
      options.apply = true;
      continue;
    }
    if (arg === '--include-residue') {
      if (options.includeResidue) throw usageError(usage);
      options.includeResidue = true;
      continue;
    }
    if (arg === '--json') {
      if (options.json) throw usageError(usage);
      options.json = true;
      continue;
    }
    if (typeof arg === 'string' && arg.startsWith('--expected-project')) {
      if (seen.has('expected-project')) throw usageError(usage);
      let value;
      if (arg === '--expected-project') {
        const next = args[i + 1];
        if (typeof next !== 'string' || next.length === 0 || next.startsWith('-')) {
          throw usageError(usage);
        }
        value = next;
        i += 1;
      } else if (arg.startsWith('--expected-project=')) {
        value = arg.slice('--expected-project='.length);
        if (value.length === 0) throw usageError(usage);
      } else {
        throw usageError(usage);
      }
      seen.add('expected-project');
      options.expectedProjectId = value;
      continue;
    }
    if (typeof arg !== 'string' || arg.length === 0 || arg.startsWith('-')) {
      throw usageError(usage);
    }
    if (options.backupDir === null) {
      options.backupDir = arg;
    } else if (options.targetDir === null) {
      options.targetDir = arg;
    } else {
      throw usageError(usage);
    }
  }
  if (options.backupDir === null || options.targetDir === null) {
    throw usageError(usage);
  }
  return options;
}

function parseLogsArgs(args) {
  const usage = 'Usage: lavatory logs [--last <N>] [--json]';
  let last;
  let lastSeen = false;
  let json = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') {
      if (json) throw usageError(usage);
      json = true;
      continue;
    }
    if (arg === '--last' || (typeof arg === 'string' && arg.startsWith('--last='))) {
      if (lastSeen) throw usageError(usage);
      let raw;
      if (arg === '--last') {
        raw = args[i + 1];
        if (typeof raw !== 'string' || raw.length === 0 || raw.startsWith('-')) {
          throw usageError(usage);
        }
        i += 1;
      } else {
        raw = arg.slice('--last='.length);
      }
      last = parsePositiveIntFlag(raw, usage);
      lastSeen = true;
      continue;
    }
    throw usageError(usage);
  }
  return { last, json };
}

function parseSupportBundleArgs(args) {
  const usage =
    'Usage: lavatory support-bundle [--preview] [--apply] [--out <absPath>] [--confirm-sha256 <64-hex>] [--last <N>] [--json]';
  const options = {
    preview: false,
    apply: false,
    outPath: null,
    confirmSha256: null,
    last: undefined,
    json: false,
  };
  const seen = new Set();
  const readValue = (arg, flagName, i) => {
    if (arg === flagName) {
      const next = args[i + 1];
      if (typeof next !== 'string' || next.length === 0 || next.startsWith('-')) {
        throw usageError(usage);
      }
      return { value: next, nextIndex: i + 1 };
    }
    const value = arg.slice(flagName.length + 1);
    if (value.length === 0) throw usageError(usage);
    return { value, nextIndex: i };
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--preview') {
      if (options.preview) throw usageError(usage);
      options.preview = true;
      continue;
    }
    if (arg === '--apply') {
      if (options.apply) throw usageError(usage);
      options.apply = true;
      continue;
    }
    if (arg === '--json') {
      if (options.json) throw usageError(usage);
      options.json = true;
      continue;
    }
    if (
      arg === '--out' ||
      arg === '--confirm-sha256' ||
      arg === '--last' ||
      (typeof arg === 'string' &&
        (arg.startsWith('--out=') ||
          arg.startsWith('--confirm-sha256=') ||
          arg.startsWith('--last=')))
    ) {
      const flagName =
        arg === '--out' || (typeof arg === 'string' && arg.startsWith('--out='))
          ? '--out'
          : arg === '--confirm-sha256' ||
              (typeof arg === 'string' && arg.startsWith('--confirm-sha256='))
            ? '--confirm-sha256'
            : '--last';
      if (seen.has(flagName)) throw usageError(usage);
      const { value, nextIndex } = readValue(arg, flagName, i);
      i = nextIndex;
      seen.add(flagName);
      if (flagName === '--out') {
        options.outPath = value;
      } else if (flagName === '--confirm-sha256') {
        options.confirmSha256 = value;
      } else {
        options.last = parsePositiveIntFlag(value, usage);
      }
      continue;
    }
    throw usageError(usage);
  }
  if (options.preview && options.apply) {
    throw usageError(usage);
  }
  return options;
}

function parseStorageArgs(args) {
  const usage = 'Usage: lavatory storage <status|inspect> [--json]';
  let sub = null;
  let json = false;
  for (const arg of args) {
    if (arg === '--json') {
      if (json) throw usageError(usage);
      json = true;
    } else if (
      typeof arg !== 'string' ||
      arg.length === 0 ||
      arg.startsWith('-') ||
      sub !== null
    ) {
      throw usageError(usage);
    } else {
      sub = arg;
    }
  }
  if (sub === null) sub = 'status';
  if (sub !== 'status' && sub !== 'inspect') {
    throw usageError(usage);
  }
  return { sub, json };
}

function dataDirExists(local) {
  if (!local || typeof local.dataDir !== 'string' || local.dataDir.length === 0) {
    return false;
  }
  try {
    const stat = fs.lstatSync(local.dataDir);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function emitCliDiagnostic(local, { component = 'cli', op, startedAt = Date.now() } = {}) {
  try {
    if (!dataDirExists(local)) return;
    emitDiagnosticEvent({
      dataDir: local.dataDir,
      component,
      op,
      durationMs: Math.max(0, Date.now() - startedAt),
    });
  } catch {
    // Diagnostics must never affect CLI stdout/stderr or exit codes.
  }
}

function resolveCwdLocalSafe() {
  try {
    return resolveLocalProject({ cwd: process.cwd() });
  } catch {
    return null;
  }
}

// Same read-only doctor diagnosis as MCP startup: a valid local binding, no
// docs.sqlite, and a HANDOFF.md whose first bytes mechanically suggest prior
// active documents. Never open the private store to make this decision.
function isMissingDbWithSnapshot(local) {
  if (!local || typeof local.root !== 'string' || local.root.length === 0) return false;
  if (typeof local.dataDir !== 'string' || local.dataDir.length === 0) return false;
  let report;
  try {
    report = diagnoseProject({ cwd: local.root, env: { LAVATORY_ROOT: local.root } });
  } catch {
    return false;
  }
  if (!report || report.mode !== 'local' || report.docsDbExists !== false) return false;
  return (
    report.reason_code === MISSING_DB_WITH_SNAPSHOT ||
    (Array.isArray(report.warnings) &&
      report.warnings.some((warning) => warning && warning.code === MISSING_DB_WITH_SNAPSHOT))
  );
}

function assertSafePrivateStoreOpen(local) {
  if (!isMissingDbWithSnapshot(local)) return;
  const error = new Error(MISSING_DB_WITH_SNAPSHOT_MESSAGE);
  error.code = MISSING_DB_WITH_SNAPSHOT;
  throw error;
}

function formatCounts(counts) {
  const c = counts && typeof counts === 'object' ? counts : {};
  return `docs_total=${c.docs_total ?? 0}, docs_active=${c.docs_active ?? 0}, docs_archived=${c.docs_archived ?? 0}, residue_events=${c.residue_events ?? 0}`;
}

async function run() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const key = argv[1];
  const jsonErrorCommands = new Set([
    'doctor',
    'refresh',
    'list',
    'read',
    'share',
    'backup',
    'restore',
    'logs',
    'support-bundle',
    'storage',
  ]);
  const jsonErrorMode = jsonErrorCommands.has(cmd) && argv.includes('--json');
  let exitCode = 0;
  let store = null;

  try {
    if (argv[0] === '--version' || argv[0] === '-v') {
      const text = argv.includes('--json')
        ? JSON.stringify({ ok: true, name: PACKAGE_NAME, version: PACKAGE_VERSION })
        : `${PACKAGE_VERSION}`;
      await writeStdout(Buffer.from(text + NL, 'utf8'));
      return 0;
    }
    if (cmd === 'restaurant') {
      return await runRestaurantCommand(argv.slice(1));
    }
    if (cmd === 'init') {
      const initArgs = argv.slice(1);
      const first = initArgs[0];
      if (
        initArgs.length === 0 ||
        first === 'project' ||
        first === '--write-guide' ||
        first === '--preview-guide' ||
        first === '--remove-guide' ||
        (typeof first === 'string' && first.startsWith('--write-guide=')) ||
        (typeof first === 'string' && first.startsWith('--preview-guide=')) ||
        (typeof first === 'string' && first.startsWith('--remove-guide='))
      ) {
        const options = parseProjectInitArgs(initArgs);
        const realCwd = fs.realpathSync.native(process.cwd());
        if (options.previewGuide) {
          const preview = previewEntrypointGuide(realCwd, options.guidePath);
          await writeJson({ ok: true, preview });
          return 0;
        }
        if (options.removeGuide) {
          const guideRemoved = removeEntrypointGuide(realCwd, options.guidePath);
          await writeJson({ ok: true, guide_removed: guideRemoved });
          return 0;
        }
        if (options.writeGuide) {
          preflightEntrypointGuide(realCwd, options.guidePath);
        }
        const startedAt = Date.now();
        const result = initLocalProject(realCwd);
        const output = { ...result, guide_snippet: formatGuideBlock() };
        if (options.writeGuide) {
          const written = writeEntrypointGuide(result.root, options.guidePath);
          output.guide_written = {
            path: written.path,
            created: written.created,
            updated: written.updated,
          };
        }
        emitCliDiagnostic(result, { component: 'cli', op: 'init', startedAt });
        await writeJson(output);
        return 0;
      }
      return await runInitCommand(initArgs);
    }
    if (cmd === 'refresh') {
      const options = parseRefreshArgs(argv.slice(1));
      const startedAt = Date.now();
      let local;
      if (options.dir !== null) {
        const refreshEnv = { ...process.env };
        delete refreshEnv.LAVATORY_ROOT;
        local = resolveLocalProject({ cwd: path.resolve(options.dir), env: refreshEnv });
      } else {
        local = resolveLocalProject();
      }
      if (!local) {
        throw {
          ok: false,
          code: 'LAVATORY_NOT_INITIALIZED',
          message: 'Local .lavatory/ project not found; run "lavatory init" first',
        };
      }
      assertSafePrivateStoreOpen(local);
      store = openStore({ project: local.project, dataDir: local.dataDir });
      let res;
      let closeError = null;
      try {
        res = refreshHandoffView({
          projectRoot: local.root,
          project: local.project,
          store,
        });
      } finally {
        try {
          store.close();
        } catch (error) {
          closeError = error;
          if (!options.json) {
            process.stderr.write(formatError(error) + NL);
          }
          exitCode = 1;
        }
        store = null;
      }
      if (closeError && options.json && res.ok) {
        throw closeError;
      }
      if (res.ok) {
        emitCliDiagnostic(local, { component: 'cli', op: 'refresh', startedAt });
      }
      if (!res.ok) {
        const warning = res.warning || {
          code: 'HANDOFF_VIEW_REFRESH_FAILED',
          message: 'Handoff view refresh failed',
        };
        if (options.json) {
          await writeJson({
            ok: false,
            code: warning.code,
            message: warning.message,
          });
        } else {
          process.stderr.write(`${warning.code}: ${warning.message}${NL}`);
        }
      }
      if (options.json) {
        if (res.ok) {
          await writeJson(res);
        }
      } else if (res.ok) {
        await writeStdout(Buffer.from(`Refreshed: ${res.path}${NL}`, 'utf8'));
      }
      return res.ok && exitCode === 0 ? 0 : 1;
    }
    if (cmd === 'doctor') {
      if (argv.length > 2 || (argv.length === 2 && argv[1] !== '--json')) {
        throw { ok: false, code: 'USAGE', message: 'Usage: lavatory doctor [--json]' };
      }
      const asJson = argv[1] === '--json';
      const report = diagnoseProject({ cwd: process.cwd(), env: process.env });
      const thrownDoctorReasons = new Set([
        'LAVATORY_MARKER_INVALID',
        'LAVATORY_LAYOUT_INVALID',
        'LAVATORY_ROOT_INVALID',
        'LAVATORY_PROJECT_CONFLICT',
        'LAVATORY_CWD_INVALID',
        'LAVATORY_HOME_INVALID',
      ]);
      if (report.state === 'error' && thrownDoctorReasons.has(report.reason_code)) {
        const message =
          report.reason_code === 'LAVATORY_HOME_INVALID'
            ? 'LAVATORY_HOME must be an absolute path'
            : report.reason_code;
        throw { ok: false, code: report.reason_code, message };
      }
      if (asJson) {
        await writeJson(report);
      } else {
        const lines = [
          `mode: ${report.mode}`,
          `cwd: ${report.cwd}`,
          `root: ${report.root ?? 'null'}`,
          `project: ${report.project}`,
          `dataDir: ${report.dataDir}`,
          `docsDbExists: ${report.docsDbExists}`,
          `residueDbExists: ${report.residueDbExists}`,
          `captureRegistered: ${report.captureRegistered}`,
          `activeEnvKeys: ${report.activeEnvKeys.length > 0 ? report.activeEnvKeys.join(', ') : '(none)'}`,
          `state: ${report.state}`,
          `reason_code: ${report.reason_code}`,
          `next_steps: ${report.next_steps.length > 0 ? report.next_steps.join('; ') : '(none)'}`,
          `unverified: ${report.unverified.length > 0 ? report.unverified.join('; ') : '(none)'}`,
          `legacyArchive: ${JSON.stringify(report.legacyArchive)}`,
        ];
        if (report.captureRegistryError !== undefined) {
          lines.push(`captureRegistryError: ${report.captureRegistryError}`);
        }
        await writeStdout(Buffer.from(lines.join(NL) + NL, 'utf8'));
      }
      return 0;
    }
    if (cmd === 'status') {
      if (argv.length !== 1) {
        throw { ok: false, code: 'USAGE', message: 'Usage: lavatory status' };
      }
      const local = resolveLocalProject();
      if (!local) {
        await writeJson({ initialized: false });
        return 0;
      }
      let captureRegistered = false;
      let captureRegistryError;
      try {
        const userDataDir = resolveRegistryUserDataDir(process.env);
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
      const statusPayload = { ...local, captureRegistered };
      if (captureRegistryError !== undefined) {
        statusPayload.captureRegistryError = captureRegistryError;
      }
      await writeJson(statusPayload);
      return 0;
    }
    if (cmd === 'capture') {
      const { sub, root: rootArg } = parseCaptureCommand(argv.slice(1));
      const userDataDir = resolveRegistryUserDataDir(process.env);
      if (sub === 'list') {
        await writeJson(listLocalCapture({ userDataDir }));
        return 0;
      }
      if (sub === 'enable') {
        const targetEnv =
          rootArg !== null ? { ...process.env, LAVATORY_ROOT: rootArg } : process.env;
        const targetCwd = rootArg !== null ? rootArg : process.cwd();
        const local = resolveLocalProject({ cwd: targetCwd, env: targetEnv });
        if (!local) {
          throw {
            ok: false,
            code: 'LAVATORY_NOT_INITIALIZED',
            message: 'Local .lavatory/ project not found; run "lavatory init" first',
          };
        }
        const startedAt = Date.now();
        const enabled = enableLocalCapture({
          root: local.root,
          project: local.project,
          userDataDir,
        });
        emitCliDiagnostic(local, { component: 'capture', op: 'capture.enable', startedAt });
        await writeJson(enabled);
        return 0;
      }
      let targetRoot = rootArg;
      if (targetRoot === null) {
        try {
          targetRoot = resolveLocalProject({ cwd: process.cwd(), env: process.env })?.root ?? null;
        } catch (error) {
          if (
            error?.code === 'LAVATORY_ROOT_INVALID' ||
            error?.code === 'LAVATORY_PROJECT_CONFLICT'
          ) {
            throw error;
          }
          targetRoot = null;
        }
        if (targetRoot === null) {
          targetRoot = fs.realpathSync.native(process.cwd());
        }
      }
      const startedAt = Date.now();
      const disabled = disableLocalCapture({ root: targetRoot, userDataDir });
      let localForDiag = null;
      try {
        localForDiag = resolveLocalProject({ cwd: targetRoot, env: process.env });
      } catch {
        localForDiag = null;
      }
      emitCliDiagnostic(localForDiag, { component: 'capture', op: 'capture.disable', startedAt });
      await writeJson(disabled);
      return 0;
    }
    if (cmd === 'import-legacy') {
      if (
        argv.length < 2 ||
        argv.length > 3 ||
        typeof key !== 'string' ||
        key.length === 0 ||
        key.startsWith('-') ||
        (argv.length === 3 && argv[2] !== '--apply')
      ) {
        throw {
          ok: false,
          code: 'USAGE',
          message: 'Usage: lavatory import-legacy <project> [--apply]',
        };
      }
      const { importLegacy } = await import('../capture/local-import.mjs');
      const local = resolveLocalProject();
      if (argv[2] === '--apply') {
        assertSafePrivateStoreOpen(local);
      }
      const startedAt = Date.now();
      const result = importLegacy({
        local,
        sourceProject: key,
        apply: argv[2] === '--apply',
        env: process.env,
      });
      if (
        argv[2] === '--apply' &&
        !(result && typeof result === 'object' && result.ok === false)
      ) {
        emitCliDiagnostic(local, { component: 'cli', op: 'import-legacy', startedAt });
      }
      await writeJson(result);
      return result && typeof result === 'object' && result.ok === false ? 1 : 0;
    }
    if (cmd === 'anchor') {
      if (argv.length < 2) {
        throw { ok: false, code: 'USAGE', message: 'Usage: lavatory anchor <path...>' };
      }
      const local = resolveLocalProject();
      const cwdReal = fs.realpathSync.native(process.cwd());
      const root = local ? local.root : (findGitRoot(cwdReal) ?? cwdReal);
      const anchors = argv.slice(1).map((inputPath) =>
        computeFileAnchor(root, resolveAnchorRelPath(root, cwdReal, inputPath)),
      );
      await writeJson(anchors);
      return 0;
    }
    if (cmd === 'share') {
      const options = parseShareArgs(argv.slice(1));
      const startedAt = Date.now();
      if (options.apply) {
        if (options.keys === null && options.kinds === null) {
          throw {
            ok: false,
            code: 'SHARE_SELECTION_REQUIRED',
            message: 'lavatory share --apply requires explicit --keys or --kind selection',
          };
        }
        if (
          typeof options.confirmSha256 !== 'string' ||
          !/^[0-9a-f]{64}$/.test(options.confirmSha256)
        ) {
          throw {
            ok: false,
            code: 'SHARE_CONFIRM_REQUIRED',
            message:
              'lavatory share --apply requires --confirm-sha256 <64-hex> from preview',
          };
        }
        if (options.outPath === null) {
          throw {
            ok: false,
            code: 'USAGE',
            message: `${SHARE_USAGE} (--apply requires --out <abs-file>)`,
          };
        }
      }
      const local = resolveLocalProject();
      let project;
      let dataDir;
      if (local) {
        project = local.project;
        dataDir = local.dataDir;
      } else {
        project = resolveProject({ cwd: process.cwd(), env: process.env });
        const envHome = preferredEnvValue(process.env, 'LAVATORY_HOME', 'PROJECT_DOCS_HOME');
        if (envHome !== undefined) {
          if (!path.isAbsolute(envHome)) {
            throw new Error('LAVATORY_HOME must be an absolute path');
          }
          dataDir = path.normalize(envHome);
        } else {
          dataDir = resolveDefaultDataDir();
        }
      }
      const projectRoot = local ? local.root : null;
      const readResult = readActiveDocsReadOnly({ dataDir, project });
      const activeDocs = readResult.docs
        .filter(
          (doc) =>
            doc !== null &&
            typeof doc === 'object' &&
            (doc.status === undefined || doc.status === 'active'),
        );
      const latestUpdatedAt = activeDocs
        .map((doc) => doc.updated_at)
        .filter((value) => typeof value === 'string' && value.length > 0)
        .sort()
        .at(-1);
      const res = buildSanitizedShare({
        docs: activeDocs,
        project,
        projectRoot,
        keys: options.keys,
        kinds: options.kinds,
        generatedAt: latestUpdatedAt ?? '1970-01-01T00:00:00.000Z',
      });
      if (!options.apply) {
        if (options.json) {
          await writeJson({
            ok: true,
            mode: 'preview',
            project,
            sha256: res.sha256,
            included_keys: res.included_keys,
            redactions: res.redactions,
            content: res.content,
          });
        } else {
          await writeStdout(Buffer.from(res.content, 'utf8'));
          process.stderr.write(`Preview SHA-256: ${res.sha256}${NL}`);
        }
        return 0;
      }
      const written = writeSanitizedShare({
        outPath: options.outPath,
        content: res.content,
        expectedSha256: options.confirmSha256,
        projectRoot,
      });
      emitCliDiagnostic(local, { component: 'cli', op: 'share', startedAt });
      if (options.json) {
        await writeJson({
          ok: true,
          mode: 'applied',
          project,
          path: written.path,
          sha256: written.sha256,
          bytes: written.bytes,
          included_keys: res.included_keys,
          redactions: res.redactions,
        });
      } else {
        await writeStdout(
          Buffer.from(`Shared: ${written.path} (sha256: ${written.sha256})${NL}`, 'utf8'),
        );
      }
      return 0;
    }
    if (cmd === 'backup') {
      const options = parseBackupArgs(argv.slice(1));
      const startedAt = Date.now();
      const res = await createBackup({
        root: process.cwd(),
        outDir: options.outDir,
        includeResidue: options.includeResidue,
      });
      emitCliDiagnostic(resolveCwdLocalSafe(), {
        component: 'backup',
        op: 'backup',
        startedAt,
      });
      if (options.json) {
        await writeJson(res);
      } else {
        const files = Array.isArray(res.files) ? res.files : [];
        const names = files
          .map((file) => (file && typeof file.path === 'string' ? file.path : null))
          .filter(Boolean)
          .join(', ');
        const consistency =
          res.consistency && typeof res.consistency === 'object' ? res.consistency : {};
        const lines = [
          `Backup created: ${res.backup_dir}`,
          `Project: ${res.project_id}`,
          `Files: ${files.length}${names ? ` (${names})` : ''}`,
          `Consistency: ${consistency.scope ?? 'unknown'} / ${consistency.mode ?? 'unknown'} (quiescent=${String(Boolean(consistency.quiescent))})${consistency.note ? ` - ${consistency.note}` : ''}`,
        ];
        await writeStdout(Buffer.from(lines.join(NL) + NL, 'utf8'));
      }
      return 0;
    }
    if (cmd === 'restore') {
      const options = parseRestoreArgs(argv.slice(1));
      const startedAt = Date.now();
      const res = await restoreBackup({
        backupDir: options.backupDir,
        targetDir: options.targetDir,
        apply: options.apply,
        expectedProjectId: options.expectedProjectId,
        includeResidue: options.includeResidue ? true : null,
      });
      if (options.apply) {
        emitCliDiagnostic(resolveCwdLocalSafe(), {
          component: 'backup',
          op: 'restore',
          startedAt,
        });
      }
      if (options.json) {
        await writeJson(res);
      } else if (!res.apply) {
        const lines = [
          'Restore preview (dry-run)',
          `Backup: ${res.backup_dir}`,
          `Target: ${res.target_dir}`,
          `Project: ${res.project_id}`,
          `Counts: ${formatCounts(res.counts)}`,
          `Will restore residue: ${Boolean(res.will_restore_residue)}`,
          'No files were written. Pass --apply to restore.',
        ];
        await writeStdout(Buffer.from(lines.join(NL) + NL, 'utf8'));
      } else {
        const lines = [
          'Restore completed',
          `Target: ${res.target_dir}`,
          `Project: ${res.project_id}`,
          `Counts: ${formatCounts(res.counts)}`,
          `Residue restored: ${Boolean(res.will_restore_residue)}`,
          `Handoff refreshed: ${Boolean(res.handoff_refreshed)}`,
        ];
        await writeStdout(Buffer.from(lines.join(NL) + NL, 'utf8'));
      }
      return 0;
    }
    if (cmd === 'logs') {
      const options = parseLogsArgs(argv.slice(1));
      const local = resolveLocalProject({ cwd: process.cwd() });
      const res = readDiagnosticLogs({ dataDir: local?.dataDir, last: options.last });
      if (options.json) {
        await writeJson(res);
      } else if (!res.log_dir_exists) {
        await writeStdout(Buffer.from(`No diagnostic logs found.${NL}`, 'utf8'));
      } else if (res.count === 0) {
        await writeStdout(Buffer.from(`No diagnostic events recorded.${NL}`, 'utf8'));
      } else {
        const lines = ['TIME\tSTATUS\tCOMPONENT\tOP\tCODE\tDURATION_MS\tVERSION'];
        for (const event of res.events) {
          lines.push(
            `${event.ts}\t${event.status}\t${event.component}\t${event.op}\t${event.code}\t${event.duration_ms}\t${event.app_version}`,
          );
        }
        await writeStdout(Buffer.from(lines.join(NL) + NL, 'utf8'));
      }
      return 0;
    }
    if (cmd === 'support-bundle') {
      const options = parseSupportBundleArgs(argv.slice(1));
      const res = buildSupportBundle({
        root: process.cwd(),
        last: options.last,
        outPath: options.outPath,
        apply: options.apply,
        confirmSha256: options.confirmSha256,
      });
      if (options.json) {
        await writeJson(res);
      } else if (!res.apply) {
        const lines = [
          'Support bundle preview',
          `Format: ${res.format} (version ${res.format_version})`,
          `Bytes: ${res.bytes}`,
          `Preview SHA-256: ${res.preview_sha256}`,
          'No file written. Pass --apply --out <absPath> --confirm-sha256 <sha256> to write the bundle.',
        ];
        await writeStdout(Buffer.from(lines.join(NL) + NL, 'utf8'));
      } else {
        const lines = [
          `Support bundle written: ${res.out_path}`,
          `Bytes: ${res.bytes}`,
          `SHA-256: ${res.sha256}`,
        ];
        await writeStdout(Buffer.from(lines.join(NL) + NL, 'utf8'));
      }
      return 0;
    }
    if (cmd === 'storage') {
      const options = parseStorageArgs(argv.slice(1));
      const res = inspectStorage({ root: process.cwd() });
      if (options.json) {
        await writeJson(res);
      } else {
        const categories =
          res.categories && typeof res.categories === 'object' ? res.categories : {};
        const lines = [`Storage: ${options.sub}`];
        if (res.project_id) lines.push(`Project: ${res.project_id}`);
        lines.push(`Initialized: ${Boolean(res.initialized)}`);
        lines.push(`Total: ${res.total_bytes ?? 0} bytes`);
        for (const name of ['databases', 'derived', 'logs', 'other']) {
          const category = categories[name] ?? { bytes: 0, files: [] };
          const fileCount = Array.isArray(category.files) ? category.files.length : 0;
          lines.push(`${name}: ${category.bytes ?? 0} bytes (${fileCount} files)`);
        }
        lines.push(`retention_policy: ${JSON.stringify(res.retention_policy ?? {})}`);
        const cleanup =
          res.cleanup_preview && typeof res.cleanup_preview === 'object'
            ? res.cleanup_preview
            : { reclaimable_bytes: 0, candidates: [] };
        lines.push(
          `cleanup preview (${cleanup.mode ?? 'preview_only'}): ${cleanup.reclaimable_bytes ?? 0} reclaimable bytes`,
        );
        const candidates = Array.isArray(cleanup.candidates) ? cleanup.candidates : [];
        if (candidates.length === 0) {
          lines.push('candidates: (none)');
        } else {
          lines.push('candidates:');
          for (const candidate of candidates) {
            lines.push(
              `- ${candidate.path} (${candidate.bytes ?? 0} bytes, ${candidate.reason ?? 'candidate'})`,
            );
          }
        }
        await writeStdout(Buffer.from(lines.join(NL) + NL, 'utf8'));
      }
      return 0;
    }
    if (cmd !== 'list' && cmd !== 'read' && cmd !== 'export') {
      throw {
        ok: false,
        code: 'USAGE',
        message:
          'Usage: lavatory <list [--query <text>] [--kind <kind>] [--scope <scope>] [--limit <n>] [--offset <n>] [--json]|read <key> [--version <n>] [--json]|export <absolute-new-dir>|refresh [--dir <path>] [--json]|anchor <path...>|status|doctor [--json]|capture <enable|disable|list> [--root <abs-dir>]|import-legacy <project> [--apply]|share [--keys k1,k2] [--kind handoff,decision] [--out <abs-file>] [--apply --confirm-sha256 <64-hex>] [--json]|backup <outDir> [--include-residue] [--json]|restore <backupDir> <targetDir> [--apply] [--expected-project <id>] [--include-residue] [--json]|logs [--last <N>] [--json]|support-bundle [--preview] [--apply] [--out <absPath>] [--confirm-sha256 <64-hex>] [--last <N>] [--json]|storage <status|inspect> [--json]|restaurant <init|list|read|check|status|publish> [options] [--json]> | lavatory --version | -v | lavatory init [project|generic|antigravity|claude|codex|dsh] [options] | lavatory init [project] [--write-guide [path] | --preview-guide [path] | --remove-guide [path]]',
      };
    }
    const listOptions = cmd === 'list' ? parseListArgs(argv.slice(1)) : null;
    const readOptions = cmd === 'read' ? parseReadArgs(argv.slice(1)) : null;
    if (cmd === 'export' && (argv.length !== 2 || !key)) {
      throw { ok: false, code: 'USAGE', message: 'Usage: lavatory export <absolute-new-dir>' };
    }

    const local = resolveLocalProject();
    if (local) {
      assertSafePrivateStoreOpen(local);
    }
    const targetDir = cmd === 'export' ? prepareExportDir(key, local) : null;
    let project;
    if (local) {
      project = local.project;
      store = openStore({ project: local.project, dataDir: local.dataDir });
    } else {
      project = resolveProject({ cwd: process.cwd(), env: process.env });
      store = openStore({ project });
    }

    if (cmd === 'list') {
      const listContext = { projectRoot: local ? local.root : null };
      const baseParams = {
        query: listOptions.query,
        kind: listOptions.kind,
        scope: listOptions.scope,
      };
      const validateListResponse = (response) => {
        if (!response || response.ok !== true || !Array.isArray(response.items)) {
          throw response && response.ok === false
            ? response
            : { ok: false, code: 'INVALID_LIST_RESPONSE' };
        }
        return response;
      };
      let listed;
      if (
        listOptions.limit === undefined &&
        listOptions.offset === undefined
      ) {
        const pageSize = 100;
        const allItems = [];
        let offset = 0;
        let firstPage = null;
        for (;;) {
          const page = validateListResponse(
            listDocsWithFreshness(
              store,
              { ...baseParams, limit: pageSize, offset },
              listContext,
            ),
          );
          if (firstPage === null) {
            firstPage = page;
          }
          allItems.push(...page.items);
          if (
            page.items.length === 0 ||
            offset + page.items.length >= page.total
          ) {
            break;
          }
          offset += page.items.length;
        }
        listed = { ...firstPage, items: allItems };
      } else {
        listed = validateListResponse(
          listDocsWithFreshness(
            store,
            {
              ...baseParams,
              limit: listOptions.limit,
              offset: listOptions.offset,
            },
            listContext,
          ),
        );
      }
      const items = listed.items.map(stripBody);
      if (listOptions.json) {
        await writeJson({
          ok: true,
          project,
          total: listed.total,
          items,
          archived_count: listed.archived_count,
          archived_keys: listed.archived_keys,
        });
      } else {
        await writeStdout(Buffer.from(JSON.stringify(items, null, 2) + NL, 'utf8'));
      }
    } else if (cmd === 'read') {
      const readKey = readOptions.key;
      const res = readDocWithFreshness(
        store,
        readOptions.version === undefined
          ? { key: readKey }
          : { key: readKey, version: readOptions.version },
        { projectRoot: local ? local.root : null },
      );
      if (!res || res.ok !== true) {
        throw res || { ok: false, code: 'NOT_FOUND' };
      }
      if (readOptions.json) {
        await writeJson({
          ok: true,
          project,
          doc: res.doc,
          freshness: res.freshness,
        });
      } else {
        const body = res.doc && res.doc.body;
        if (typeof body !== 'string') {
          throw { ok: false, code: 'INVALID_DOCUMENT' };
        }
        await writeStdout(Buffer.from(body, 'utf8'));
      }
    } else {
      cmdExport(store, project, targetDir);
    }
  } catch (error) {
    if (jsonErrorMode) {
      await writeJson(errorEnvelope(error));
    } else {
      process.stderr.write(formatError(error) + NL);
    }
    exitCode = 1;
  } finally {
    if (store) {
      try {
        store.close();
      } catch (error) {
        if (!jsonErrorMode) {
          process.stderr.write(formatError(error) + NL);
        }
        exitCode = 1;
      }
    }
  }

  return exitCode;
}

export async function main() {
  const code = await run();
  if (code !== 0) {
    process.exitCode = code;
  }
  return code;
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync.native(path.resolve(process.argv[1]));
    const b = fs.realpathSync.native(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  await main();
}
