#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from './residue.mjs';
import { purgeResidue } from './residue-retention.mjs';
import { RESIDUE_HOSTS } from './residue-schema.mjs';
import { resolveLocalProject } from '../core/local-project.mjs';

const USAGE =
  `Usage: lavatory-residue <list [--project <id>] [--host <${RESIDUE_HOSTS.join('|')}>] | ` +
  'read <host> <session_id> [--from-seq <n>] [--limit <n>] [--project <id>] | ' +
  'export <host> <session_id> <absolute-new-file> [--project <id>] | ' +
  `purge [--session <id>] [--before <iso>] [--host <${RESIDUE_HOSTS.join('|')}>] [--apply]>`;

function usageError(message = USAGE) {
  return { code: 'USAGE', message };
}

function formatError(error) {
  if (error instanceof Error) return error.message || error.name || 'Error';
  if (error && typeof error === 'object') {
    if (typeof error.code === 'string' && error.code.length > 0) {
      return typeof error.message === 'string' && error.message.length > 0
        ? `${error.code}: ${error.message}`
        : error.code;
    }
    if (typeof error.message === 'string' && error.message.length > 0) return error.message;
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

function parseOptions(args, allowed, flags = {}) {
  const options = {};
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      if (Object.hasOwn(flags, arg)) {
        const key = flags[arg];
        if (Object.hasOwn(options, key)) throw usageError(`Duplicate option: ${arg}\n${USAGE}`);
        options[key] = true;
        continue;
      }
      const key = allowed[arg];
      if (!key) throw usageError(`Unknown option: ${arg}\n${USAGE}`);
      if (Object.hasOwn(options, key)) throw usageError(`Duplicate option: ${arg}\n${USAGE}`);
      if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
        throw usageError(`Missing value for ${arg}\n${USAGE}`);
      }
      options[key] = args[(i += 1)];
    } else {
      positionals.push(arg);
    }
  }
  return { options, positionals };
}

function parseCommand(argv) {
  const [command, ...rest] = argv;
  if (command === 'list') {
    const { options, positionals } = parseOptions(rest, {
      '--project': 'project',
      '--host': 'host',
    });
    if (positionals.length !== 0) throw usageError();
    return { command, options };
  }
  if (command === 'read') {
    const { options, positionals } = parseOptions(rest, {
      '--project': 'project',
      '--from-seq': 'fromSeq',
      '--limit': 'limit',
    });
    if (positionals.length !== 2 || !positionals[0] || !positionals[1]) throw usageError();
    return {
      command,
      host: positionals[0],
      sessionId: positionals[1],
      options,
    };
  }
  if (command === 'export') {
    const { options, positionals } = parseOptions(rest, { '--project': 'project' });
    if (positionals.length !== 3 || positionals.some((value) => value.length === 0)) {
      throw usageError();
    }
    return {
      command,
      host: positionals[0],
      sessionId: positionals[1],
      file: positionals[2],
      options,
    };
  }
  if (command === 'purge') {
    const { options, positionals } = parseOptions(
      rest,
      {
        '--session': 'session',
        '--before': 'before',
        '--host': 'host',
      },
      { '--apply': 'apply' },
    );
    if (positionals.length !== 0) throw usageError();
    if (
      options.session === undefined &&
      options.before === undefined &&
      options.host === undefined
    ) {
      throw usageError(`purge requires at least one of --session, --before, or --host\n${USAGE}`);
    }
    return { command, options };
  }
  throw usageError();
}

function parseCount(value, name, { min }) {
  if (!/^(0|[1-9]\d*)$/.test(value)) {
    throw new TypeError(`${name} must be a non-negative integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min) {
    throw new TypeError(`${name} must be an integer >= ${min}`);
  }
  return parsed;
}

function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  );
}

function isInsideLavatory(local, target) {
  if (!local) return false;
  const stateDir = path.join(local.root, '.lavatory');
  if (isWithin(stateDir, target)) return true;
  try {
    const realStateDir = fs.realpathSync(stateDir);
    return isWithin(realStateDir, target);
  } catch {
    return false;
  }
}

function pathExists(filePath) {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
    throw error;
  }
}

function prepareExportFile(input, cwd, local) {
  if (typeof input !== 'string' || input.length === 0) {
    throw { code: 'EXPORT_FILE_REQUIRED', message: 'export file is required' };
  }
  if (!path.isAbsolute(input)) {
    throw { code: 'EXPORT_FILE_NOT_ABSOLUTE', message: 'export file must be an absolute path' };
  }
  const lexicalCwd = path.resolve(cwd);
  const lexicalTarget = path.resolve(input);
  if (isInsideLavatory(local, lexicalTarget)) {
    throw { code: 'EXPORT_FILE_INSIDE_LAVATORY', message: 'export file must be outside the .lavatory directory' };
  }
  if (isWithin(lexicalCwd, lexicalTarget)) {
    throw { code: 'EXPORT_FILE_INSIDE_CWD', message: 'export file must be outside the current cwd' };
  }
  if (pathExists(lexicalTarget)) {
    throw { code: 'EXPORT_FILE_EXISTS', message: 'export file already exists' };
  }
  const parent = path.dirname(lexicalTarget);
  const base = path.basename(lexicalTarget);
  if (!base || base === '.' || base === '..') {
    throw { code: 'EXPORT_FILE_INVALID', message: 'export file name is invalid' };
  }
  let realParent;
  try {
    realParent = fs.realpathSync(parent);
  } catch {
    throw { code: 'EXPORT_PARENT_NOT_FOUND', message: 'export parent directory does not exist' };
  }
  let stat;
  try {
    stat = fs.statSync(realParent);
  } catch {
    throw { code: 'EXPORT_PARENT_NOT_FOUND', message: 'export parent directory does not exist' };
  }
  if (!stat.isDirectory()) {
    throw { code: 'EXPORT_PARENT_NOT_DIRECTORY', message: 'export parent is not a directory' };
  }
  let realCwd;
  try {
    realCwd = fs.realpathSync(lexicalCwd);
  } catch {
    realCwd = lexicalCwd;
  }
  const realTarget = path.resolve(realParent, base);
  if (isInsideLavatory(local, realTarget)) {
    throw { code: 'EXPORT_FILE_INSIDE_LAVATORY', message: 'export file must be outside the .lavatory directory' };
  }
  if (isWithin(realCwd, realTarget)) {
    throw { code: 'EXPORT_FILE_INSIDE_CWD', message: 'export file must be outside the current cwd' };
  }
  if (pathExists(realTarget)) {
    throw { code: 'EXPORT_FILE_EXISTS', message: 'export file already exists' };
  }
  return { target: realTarget, parent: realParent, base };
}

function writeNewFileAtomically({ target, parent }, content) {
  const temp = path.join(
    parent,
    `.lavatory-residue-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`,
  );
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temp, target);
  } catch (error) {
    try {
      fs.unlinkSync(temp);
    } catch {
    }
    if (error && error.code === 'EEXIST') {
      throw { code: 'EXPORT_FILE_EXISTS', message: 'export file already exists' };
    }
    throw error;
  }
}

function writeJson(stream, value) {
  stream.write(JSON.stringify(value, null, 2) + '\n');
}

export function run(
  argv = process.argv.slice(2),
  { stdout = process.stdout, stderr = process.stderr, cwd = process.cwd() } = {},
) {
  let exitCode = 0;
  let store = null;
  try {
    const parsed = parseCommand(argv);
    const local = resolveLocalProject({ cwd, env: process.env });
    if (local) {
      if (parsed.options.project !== undefined && parsed.options.project !== local.project) {
        throw { code: 'PROJECT_MISMATCH', message: '--project must match the local project' };
      }
      parsed.options.project = local.project;
    }
    if (parsed.command === 'purge') {
      const purgeOptions = {};
      if (local) purgeOptions.dataDir = local.dataDir;
      if (parsed.options.session !== undefined) purgeOptions.session = parsed.options.session;
      if (parsed.options.before !== undefined) purgeOptions.before = parsed.options.before;
      if (parsed.options.host !== undefined) purgeOptions.host = parsed.options.host;
      if (parsed.options.apply === true) purgeOptions.apply = true;
      writeJson(stdout, purgeResidue(purgeOptions));
      return exitCode;
    }
    let exportPlan = null;
    if (parsed.command === 'export') {
      exportPlan = prepareExportFile(parsed.file, cwd, local);
    } else if (parsed.command === 'read') {
      if (parsed.options.fromSeq !== undefined) {
        parsed.options.fromSeq = parseCount(parsed.options.fromSeq, 'fromSeq', { min: 0 });
      }
      if (parsed.options.limit !== undefined) {
        parsed.options.limit = parseCount(parsed.options.limit, 'limit', { min: 1 });
      }
    }
    store = local ? openResidueStore({ dataDir: local.dataDir }) : openResidueStore();
    if (parsed.command === 'list') {
      const filters = {};
      if (parsed.options.project !== undefined) filters.project = parsed.options.project;
      if (parsed.options.host !== undefined) filters.host = parsed.options.host;
      writeJson(stdout, store.listSessions(filters));
    } else if (parsed.command === 'read') {
      const options = {
        host: parsed.host,
        session_id: parsed.sessionId,
      };
      if (parsed.options.fromSeq !== undefined) options.fromSeq = parsed.options.fromSeq;
      if (parsed.options.limit !== undefined) options.limit = parsed.options.limit;
      if (parsed.options.project !== undefined) options.project = parsed.options.project;
      writeJson(stdout, store.readSession(options));
    } else {
      const options = {
        host: parsed.host,
        session_id: parsed.sessionId,
      };
      if (parsed.options.project !== undefined) options.project = parsed.options.project;
      const jsonl = store.exportSession(options);
      writeNewFileAtomically(exportPlan, jsonl);
    }
  } catch (error) {
    stderr.write(formatError(error) + '\n');
    exitCode = 1;
  } finally {
    if (store) {
      try {
        store.close();
      } catch (error) {
        stderr.write(formatError(error) + '\n');
        exitCode = 1;
      }
    }
  }
  return exitCode;
}

export function runMain() {
  const code = run();
  if (code !== 0) process.exitCode = code;
  return code;
}

if (
  process.argv[1] &&
  (() => {
    try {
      const a = fs.realpathSync.native(path.resolve(process.argv[1]));
      const b = fs.realpathSync.native(fileURLToPath(import.meta.url));
      return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
    } catch {
      return false;
    }
  })()
) {
  runMain();
}
