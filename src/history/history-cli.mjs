#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { resolveProject, preferredEnvValue, resolveDefaultDataDir } from '../core/project.mjs';
import { resolveLocalProject } from '../core/local-project.mjs';
import { queryHistory } from './history-query.mjs';
import { RESIDUE_HOSTS } from '../capture/residue-schema.mjs';

const HOST_SET = new Set(RESIDUE_HOSTS);
const PROJECT_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
class CliError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function parseUint(raw, code, min, max) {
  if (typeof raw !== 'string' || raw.length === 0) throw new CliError(code);
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    if (c < 48 || c > 57) throw new CliError(code);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || (max !== undefined && value > max)) throw new CliError(code);
  return value;
}
function parseHost(raw) {
  if (typeof raw !== 'string' || !HOST_SET.has(raw)) throw new CliError('invalid_host');
  return raw;
}
function parseText(raw, code) {
  if (typeof raw !== 'string' || raw.trim().length === 0) throw new CliError(code);
  return raw;
}
function parseCli(argv) {
  if (!Array.isArray(argv) || argv.length === 0) throw new CliError('missing_command');
  const command = argv[0];
  const spec = {
    list: { method: 'history_list', count: 0, hostFlag: true },
    timeline: { method: 'history_timeline', count: 2, hostFlag: false },
    action: { method: 'history_action', count: 3, hostFlag: false },
    search: { method: 'history_search', count: 3, hostFlag: false },
  }[command];
  if (!spec) throw new CliError('unknown_command');
  const positionals = [];
  const seen = new Set();
  let hostFlag;
  let offset = 0;
  let limit = 20;
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== 'string') throw new CliError('invalid_arguments');
    if (token === '-p' || token.startsWith('-p=') || token.startsWith('--project')) throw new CliError('project_option_forbidden');
    if (token.startsWith('--')) {
      const at = token.indexOf('=');
      const name = at === -1 ? token.slice(2) : token.slice(2, at);
      let value = at === -1 ? undefined : token.slice(at + 1);
      if (name === 'project' || name === 'projectId' || name === 'project-id') throw new CliError('project_option_forbidden');
      if (name !== 'offset' && name !== 'limit' && name !== 'host') throw new CliError('unknown_option');
      if (name === 'host' && !spec.hostFlag) throw new CliError('illegal_option');
      if (seen.has(name)) throw new CliError('duplicate_option');
      seen.add(name);
      if (value === undefined) {
        if (i + 1 >= argv.length || typeof argv[i + 1] !== 'string') throw new CliError('missing_option_value');
        value = argv[++i];
      }
      if (value.length === 0) throw new CliError('missing_option_value');
      if (name === 'offset') offset = parseUint(value, 'invalid_offset', 0);
      else if (name === 'limit') limit = parseUint(value, 'invalid_limit', 1, 100);
      else hostFlag = parseHost(value);
      continue;
    }
    if (token.startsWith('-') && token !== '-') throw new CliError('unknown_option');
    positionals.push(token);
  }
  if (positionals.length < spec.count) throw new CliError('missing_argument');
  if (positionals.length > spec.count) throw new CliError('unexpected_argument');
  const args = { offset, limit };
  if (command === 'list') {
    if (hostFlag !== undefined) args.host = hostFlag;
    return { method: spec.method, args };
  }
  args.host = parseHost(positionals[0]);
  args.session_id = parseText(positionals[1], 'invalid_session_id');
  if (command === 'action') args.seq = parseUint(positionals[2], 'invalid_seq', 0);
  if (command === 'search') args.query = parseText(positionals[2], 'invalid_query');
  return { method: spec.method, args };
}
function writeResult(result) {
  process.stdout.write(JSON.stringify(result) + String.fromCharCode(10));
}
function emitFailure(code) {
  writeResult({ ok: false, code });
  process.exitCode = 1;
}
function main(argv = process.argv.slice(2)) {
  let request;
  let context;
  try {
    request = parseCli(argv);
    const local = resolveLocalProject();
    let project;
    let dataDir;
    if (local) {
      project = local.project;
      dataDir = local.dataDir;
    } else {
      project = resolveProject();
      dataDir = preferredEnvValue(process.env, 'LAVATORY_HOME', 'PROJECT_DOCS_HOME') ?? resolveDefaultDataDir();
    }
    if (typeof project !== 'string' || project.trim().length === 0) throw new CliError('project_unavailable');
    if (!PROJECT_RE.test(project)) throw new CliError('invalid_project');
    if (typeof dataDir !== 'string' || dataDir.trim().length === 0) throw new CliError('data_dir_unavailable');
    if (!path.isAbsolute(dataDir)) throw new CliError('data_dir_not_absolute');
    context = { project, dataDir };
  } catch (error) {
    emitFailure(error instanceof CliError ? error.code : 'context_failed');
    return;
  }
  let result;
  try {
    result = queryHistory(request.method, request.args, context);
    if (result === null || typeof result !== 'object' || typeof result.then === 'function') throw new CliError('invalid_query_result');
  } catch (error) {
    result = { ok: false, code: error instanceof CliError ? error.code : 'query_failed' };
  }
  writeResult(result);
  if (result.ok !== true) process.exitCode = 1;
}
function normalizeRealPath(filePath) {
  const resolved = path.resolve(filePath);
  let real;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    real = resolved;
  }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  return normalizeRealPath(process.argv[1]) === normalizeRealPath(fileURLToPath(import.meta.url));
}

if (isDirectInvocation()) main();
export { main };
