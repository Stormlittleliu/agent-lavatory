#!/usr/bin/env node
/**
 * Read-only-first CLI for public "restaurant" objects plus the explicit
 * publish/init write paths. This module intentionally does NOT import the
 * store, SQLite, or any private-memory code: `list`, `read`, `check`, `status`
 * only read the public directory and never create `.lavatory` (or anything
 * else).
 *
 * Errors in `--json` mode are always emitted as {ok:false, code, message}.
 */
import fs from 'node:fs';
import {
  listPublicDocuments,
  readPublicDocument,
  inspectPublicObject,
  resolveRestaurantRoot,
} from '../restaurant/public-object.mjs';
import { previewPublication, applyPublication, initRestaurant } from '../restaurant/publish.mjs';

export const RESTAURANT_USAGE = [
  'Usage: lavatory restaurant <init|list|read|check|status|publish> [options] [--json]',
  '',
  'Read-only public restaurant commands (never open or create .lavatory):',
  '  list   [--restaurant <dir>] [--query <text>] [--kind <kind>] [--scope <scope>] [--limit <n>] [--offset <n>] [--json]',
  '  read   <key> [--restaurant <dir>] [--json]',
  '  check  [--restaurant <dir>] [--json]',
  '  status [--restaurant <dir>] [--json]',
  '',
  'Write commands (explicit only):',
  '  init    [--target <dir>] [--project <id>] [--version <v>] [--commit <rev>] [--title <text>] [--summary <text>] [--json]',
  '  publish --candidate <dir> --target <dir> [--json]',
  '          Read-only preview: prints full candidate contents, diff, privacy scan, and approval.sha256. Never writes.',
  '  publish --candidate <dir> --target <dir> --apply --confirm-sha256 <64-hex> [--json]',
  '          Apply the reviewed preview. The digest must match a fresh recomputation under lock; no apply = no write.',
  '',
  'Options:',
  '  --restaurant <dir>  Public object directory for list/read/check/status. Default: <cwd>/.restaurant.',
  '  --target <dir>      Explicit publication/init target. init defaults to <cwd>/.restaurant.',
  '  --candidate <dir>   Author-prepared standard public object (lavatory-public/1) to publish. Drafts are rejected.',
  '  --json              Emit machine-readable JSON. Errors: {ok:false, code, message}.',
  '  --help              Show this help (or help for one subcommand).',
  '',
  'Notes:',
  '  - list/read/check/status only inspect public files; a missing restaurant is not created.',
  '  - A draft restaurant (lavatory-public/1-draft) is readable/checkable but is never a formal publication.',
  '  - publish requires candidate revision 1 for a new target, or same project + current revision + 1 for an existing target.',
  '  - Privacy findings and prompt-injection-like text are never obeyed. Heuristic scan only: pattern matching cannot prove',
  '    a document is safe; a human must review the full preview. Blocking findings stop --apply with zero target writes.',
].join('\n');

const LIST_USAGE =
  'Usage: lavatory restaurant list [--restaurant <dir>] [--query <text>] [--kind <kind>] [--scope <scope>] [--limit <n>] [--offset <n>] [--json]';
const READ_USAGE = 'Usage: lavatory restaurant read <key> [--restaurant <dir>] [--json]';
const CHECK_USAGE = 'Usage: lavatory restaurant check [--restaurant <dir>] [--json]';
const STATUS_USAGE = 'Usage: lavatory restaurant status [--restaurant <dir>] [--json]';
const INIT_USAGE =
  'Usage: lavatory restaurant init [--target <dir>] [--project <id>] [--version <v>] [--commit <rev>] [--title <text>] [--summary <text>] [--json]';
const PUBLISH_USAGE = [
  'Usage: lavatory restaurant publish --candidate <dir> --target <dir> [--json]',
  '       lavatory restaurant publish --candidate <dir> --target <dir> --apply --confirm-sha256 <64-hex> [--json]',
].join('\n');

const SUB_USAGE = {
  list: LIST_USAGE,
  read: READ_USAGE,
  check: CHECK_USAGE,
  status: STATUS_USAGE,
  init: INIT_USAGE,
  publish: PUBLISH_USAGE,
};

function usageError(message) {
  return { ok: false, code: 'USAGE', message };
}

function emitLine(text) {
  process.stdout.write(text + '\n');
}

function emitJson(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

function errorEnvelope(error) {
  if (error && typeof error === 'object') {
    const code = typeof error.code === 'string' && error.code.length > 0 ? error.code : 'RESTAURANT_ERROR';
    const message =
      typeof error.message === 'string' && error.message.length > 0
        ? error.message
        : typeof error.code === 'string' && error.code.length > 0
          ? error.code
          : 'Restaurant command failed.';
    return { ok: false, code, message };
  }
  return { ok: false, code: 'RESTAURANT_ERROR', message: String(error) };
}

function throwIfNotOk(result, fallbackCode) {
  if (!result || result.ok !== true) {
    throw {
      ok: false,
      code: typeof result?.code === 'string' ? result.code : fallbackCode,
      message:
        typeof result?.message === 'string' && result.message.length > 0
          ? result.message
          : 'Restaurant operation did not succeed.',
    };
  }
  return result;
}

/**
 * Minimal strict option parser: supports `--name value`, `--name=value` for
 * value options and `--name` for boolean flags. Returns { values, flags, positionals }.
 */
function parseOptions(args, { value = [], bool = [] }, usage) {
  const valueSet = new Set(value);
  const boolSet = new Set(bool);
  const values = {};
  const flags = new Set();
  const positionals = [];
  const seen = new Set();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') {
      positionals.push(...args.slice(index + 1));
      break;
    }
    if (typeof arg !== 'string' || arg.length === 0) throw usageError(usage);
    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eq = body.indexOf('=');
      const name = eq === -1 ? body : body.slice(0, eq);
      const inline = eq === -1 ? null : body.slice(eq + 1);
      if (valueSet.has(name)) {
        if (seen.has(name)) throw usageError(usage);
        seen.add(name);
        let resolved = inline;
        if (resolved === null) {
          index += 1;
          if (index >= args.length) throw usageError(usage);
          resolved = args[index];
        }
        if (typeof resolved !== 'string') throw usageError(usage);
        values[name] = resolved;
      } else if (boolSet.has(name)) {
        if (inline !== null) throw usageError(usage);
        if (seen.has(name)) throw usageError(usage);
        seen.add(name);
        flags.add(name);
      } else {
        throw usageError(usage);
      }
    } else if (arg.startsWith('-') && arg.length > 1) {
      throw usageError(usage);
    } else {
      positionals.push(arg);
    }
  }
  return { values, flags, positionals };
}

function parseNonNegativeInteger(raw, min, max, usage) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) throw usageError(usage);
  const number = Number(raw);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw usageError(usage);
  return number;
}

function resolveReadRoot(explicitRoot) {
  // resolveRestaurantRoot is filesystem-free and defaults to <cwd>/.restaurant.
  return resolveRestaurantRoot({ cwd: process.cwd(), explicitRoot: explicitRoot ?? null });
}

function warningText(warning) {
  if (typeof warning === 'string') return warning;
  if (warning && typeof warning === 'object') {
    const code = typeof warning.code === 'string' ? warning.code : 'WARNING';
    const message = typeof warning.message === 'string' ? warning.message : JSON.stringify(warning);
    return `${code}: ${message}`;
  }
  return String(warning);
}

function printWarnings(lines, warnings, indent = '  ') {
  if (!Array.isArray(warnings) || warnings.length === 0) {
    lines.push(`${indent}(none)`);
    return;
  }
  for (const warning of warnings) lines.push(`${indent}- ${warningText(warning)}`);
}

function runList(args, jsonMode) {
  void jsonMode;
  const parsed = parseOptions(args, {
    value: ['restaurant', 'query', 'kind', 'scope', 'limit', 'offset'],
    bool: ['json'],
  }, LIST_USAGE);
  if (parsed.positionals.length > 0) throw usageError(LIST_USAGE);
  const root = resolveReadRoot(parsed.values.restaurant);
  const params = { root };
  if (parsed.values.query !== undefined) params.query = parsed.values.query;
  if (parsed.values.kind !== undefined) params.kind = parsed.values.kind;
  if (parsed.values.scope !== undefined) params.scope = parsed.values.scope;
  if (parsed.values.limit !== undefined) {
    params.limit = parseNonNegativeInteger(parsed.values.limit, 1, 100, LIST_USAGE);
  }
  if (parsed.values.offset !== undefined) {
    params.offset = parseNonNegativeInteger(parsed.values.offset, 0, Number.MAX_SAFE_INTEGER, LIST_USAGE);
  }
  const result = throwIfNotOk(listPublicDocuments(params), 'PUBLIC_LIST_FAILED');
  if (parsed.flags.has('json')) {
    emitJson(result);
    return 0;
  }
  const items = Array.isArray(result.items) ? result.items : [];
  const lines = [];
  lines.push(`restaurant: ${root}`);
  if (typeof result.project === 'string') lines.push(`project: ${result.project}`);
  if (result.revision !== undefined) lines.push(`revision: ${result.revision}`);
  lines.push(`active matches: ${result.total ?? items.length}; shown: ${items.length}`);
  if (Number.isInteger(result.archived_count) && result.archived_count > 0) {
    lines.push(`archived (not listed): ${result.archived_count}`);
  }
  lines.push('');
  if (items.length === 0) {
    lines.push('(no matching active documents)');
  } else {
    for (const item of items) {
      lines.push(`- ${item.key} [${item.kind}] v${item.version} (${item.status}) — ${item.title}`);
      lines.push(`  path: ${item.path}  review: ${item.review_status ?? 'unknown'}  freshness: ${item.freshness_status ?? 'unknown'}`);
      if (typeof item.summary === 'string' && item.summary.length > 0) lines.push(`  summary: ${item.summary}`);
    }
  }
  emitLine(lines.join('\n'));
  return 0;
}

function runRead(args, jsonMode) {
  void jsonMode;
  const parsed = parseOptions(args, { value: ['restaurant'], bool: ['json'] }, READ_USAGE);
  if (parsed.positionals.length !== 1 || parsed.positionals[0].length === 0) throw usageError(READ_USAGE);
  const key = parsed.positionals[0];
  const root = resolveReadRoot(parsed.values.restaurant);
  const result = throwIfNotOk(readPublicDocument({ root, key }), 'PUBLIC_NOT_FOUND');
  if (parsed.flags.has('json')) {
    emitJson(result);
    return 0;
  }
  const body = result?.doc?.body;
  if (typeof body !== 'string') throw { ok: false, code: 'RESTAURANT_ERROR', message: 'Public document did not include a text body.' };
  process.stdout.write(body);
  return 0;
}

function runCheck(args, jsonMode) {
  void jsonMode;
  const parsed = parseOptions(args, { value: ['restaurant'], bool: ['json'] }, CHECK_USAGE);
  if (parsed.positionals.length > 0) throw usageError(CHECK_USAGE);
  const root = resolveReadRoot(parsed.values.restaurant);
  const inspection = throwIfNotOk(inspectPublicObject({ root }), 'PUBLIC_INSPECT_FAILED');
  if (parsed.flags.has('json')) {
    emitJson(inspection);
    return 0;
  }
  const lines = [];
  lines.push(`restaurant: ${inspection.root ?? root}`);
  lines.push('valid public object: yes');
  lines.push(`format: ${inspection.format}`);
  lines.push(`mode: ${inspection.mode}${inspection.mode === 'draft' ? ' (preview only — NOT a formal publication)' : ''}`);
  lines.push(`project: ${inspection.project}`);
  lines.push(`revision: ${inspection.revision}`);
  lines.push(`entrypoint: ${inspection.entrypoint}`);
  if (inspection.applies_to) {
    lines.push(`applies_to: version ${inspection.applies_to.version}, commit ${inspection.applies_to.commit}`);
  }
  lines.push(`documents: ${Array.isArray(inspection.documents) ? inspection.documents.length : 0}`);
  for (const doc of inspection.documents ?? []) {
    lines.push(
      `- ${doc.key} [${doc.kind}] v${doc.version} (${doc.status}) ${doc.title} → ${doc.path}` +
        `  review=${doc.review_status ?? 'unknown'} freshness=${doc.freshness?.status ?? 'unknown'}`,
    );
  }
  lines.push(`needs_review: ${inspection.needs_review ? 'yes' : 'no'}`);
  lines.push('warnings:');
  printWarnings(lines, inspection.warnings);
  if (inspection.mode === 'draft') {
    lines.push('warning: draft mode is a read-only preview; it is not an approved or published object.');
  }
  emitLine(lines.join('\n'));
  return 0;
}

function runStatus(args, jsonMode) {
  void jsonMode;
  const parsed = parseOptions(args, { value: ['restaurant'], bool: ['json'] }, STATUS_USAGE);
  if (parsed.positionals.length > 0) throw usageError(STATUS_USAGE);
  const root = resolveReadRoot(parsed.values.restaurant);
  let exists = false;
  try {
    fs.lstatSync(root);
    exists = true;
  } catch (error) {
    if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) {
      throw { ok: false, code: typeof error?.code === 'string' ? error.code : 'RESTAURANT_ERROR', message: 'Could not read restaurant status.' };
    }
  }
  const status = {
    ok: true,
    exists,
    valid: false,
    root,
    mode: null,
    format: null,
    project: null,
    revision: null,
    document_count: 0,
    warnings: [],
    needs_review: false,
    error: null,
  };
  if (exists) {
    let inspection = null;
    try {
      inspection = inspectPublicObject({ root });
      if (!inspection || inspection.ok !== true) {
        status.error = {
          code: typeof inspection?.code === 'string' ? inspection.code : 'PUBLIC_INSPECT_FAILED',
          message: typeof inspection?.message === 'string' ? inspection.message : 'Public object is not valid.',
        };
      }
    } catch (error) {
      status.error = {
        code: typeof error?.code === 'string' ? error.code : 'PUBLIC_INSPECT_FAILED',
        message: typeof error?.message === 'string' ? error.message : 'Public object is not valid.',
      };
    }
    if (inspection && inspection.ok === true) {
      status.valid = true;
      status.root = inspection.root ?? root;
      status.mode = inspection.mode;
      status.format = inspection.format;
      status.project = inspection.project;
      status.revision = inspection.revision;
      status.entrypoint = inspection.entrypoint;
      status.applies_to = inspection.applies_to;
      status.document_count = Array.isArray(inspection.documents) ? inspection.documents.length : 0;
      status.warnings = inspection.warnings ?? [];
      status.needs_review = Boolean(inspection.needs_review);
      status.formal = inspection.mode === 'standard';
    }
  }
  if (parsed.flags.has('json')) {
    emitJson(status);
    return 0;
  }
  const lines = [];
  lines.push(`restaurant: ${status.root}`);
  lines.push(`exists: ${status.exists ? 'yes' : 'no'}`);
  lines.push(`valid: ${status.valid ? 'yes' : 'no'}`);
  if (status.valid) {
    lines.push(`mode: ${status.mode}${status.mode === 'draft' ? ' (preview only — not a formal publication)' : ''}`);
    lines.push(`format: ${status.format}`);
    lines.push(`project: ${status.project}`);
    lines.push(`revision: ${status.revision}`);
    lines.push(`documents: ${status.document_count}`);
    lines.push(`needs_review: ${status.needs_review ? 'yes' : 'no'}`);
    lines.push('warnings:');
    printWarnings(lines, status.warnings);
  } else if (status.exists) {
    lines.push(`error: ${status.error?.code ?? 'PUBLIC_INSPECT_FAILED'}`);
    if (status.error?.message) lines.push(`message: ${status.error.message}`);
  } else {
    lines.push('(no public restaurant found; nothing was created)');
  }
  emitLine(lines.join('\n'));
  return 0;
}

function runInit(args, jsonMode) {
  void jsonMode;
  const parsed = parseOptions(args, {
    value: ['target', 'restaurant', 'project', 'version', 'commit', 'title', 'summary'],
    bool: ['json'],
  }, INIT_USAGE);
  if (parsed.positionals.length > 0) throw usageError(INIT_USAGE);
  if (parsed.values.target !== undefined && parsed.values.restaurant !== undefined) throw usageError(INIT_USAGE);
  const target = parsed.values.target ?? parsed.values.restaurant;
  const options = { cwd: process.cwd() };
  if (target !== undefined) options.root = target;
  if (parsed.values.project !== undefined) options.project = parsed.values.project;
  if (parsed.values.version !== undefined) options.version = parsed.values.version;
  if (parsed.values.commit !== undefined) options.commit = parsed.values.commit;
  if (parsed.values.title !== undefined) options.title = parsed.values.title;
  if (parsed.values.summary !== undefined) options.summary = parsed.values.summary;
  const result = initRestaurant(options);
  if (parsed.flags.has('json')) {
    emitJson(result);
    return 0;
  }
  const lines = [];
  lines.push('Public restaurant skeleton initialized (unreviewed maintainer draft).');
  lines.push(`root: ${result.root}`);
  lines.push(`format: ${result.format}`);
  lines.push(`project: ${result.project}`);
  lines.push(`revision: ${result.revision}`);
  lines.push(`entrypoint: ${result.entrypoint}`);
  lines.push(`manifest_sha256: ${result.manifest_sha256}`);
  lines.push('files:');
  for (const file of Object.keys(result.files ?? {})) lines.push(`- ${file} (sha256 ${result.files[file]})`);
  lines.push('warnings:');
  printWarnings(lines, result.warnings);
  emitLine(lines.join('\n'));
  return 0;
}

function renderPreview(preview) {
  const lines = [];
  const candidate = preview.candidate;
  lines.push('Public restaurant publication PREVIEW (read-only; nothing was written).');
  lines.push(`target_root: ${preview.target_root}`);
  lines.push(`candidate_root: ${preview.candidate_root}`);
  lines.push(`project: ${candidate.project}`);
  lines.push(
    preview.current === null
      ? `current: none (new target); candidate revision: ${candidate.revision}`
      : `current: project ${preview.current.project}, revision ${preview.current.revision}, manifest_sha256 ${preview.current.manifest_sha256}; candidate revision: ${candidate.revision}`,
  );
  lines.push(`candidate format: ${candidate.format}; entrypoint: ${candidate.entrypoint ?? '(none)'}`);
  if (candidate.applies_to) {
    lines.push(`applies_to: version ${candidate.applies_to.version}, commit ${candidate.applies_to.commit}`);
  }
  if (candidate.official_tool) {
    lines.push(
      `official_tool: name ${candidate.official_tool.name} | url ${candidate.official_tool.url}`,
    );
  } else {
    lines.push('official_tool: (none)');
  }
  lines.push(`candidate manifest_sha256: ${candidate.manifest_sha256}`);
  lines.push(`candidate files:`);
  for (const file of Object.keys(candidate.files ?? {})) {
    lines.push(`  - ${file}: ${candidate.files[file]}`);
  }
  lines.push(`candidate needs_review: ${candidate.needs_review ? 'yes' : 'no'}`);
  lines.push('candidate warnings:');
  printWarnings(lines, candidate.warnings);
  lines.push('');
  lines.push(`CANDIDATE DOCUMENTS — FULL CONTENTS FOR REVIEW (${candidate.documents.length})`);
  candidate.documents.forEach((doc, index) => {
    lines.push('');
    lines.push(`===== document ${index + 1}/${candidate.documents.length}: key=${doc.key} path=${doc.path} =====`);
    lines.push(`title: ${doc.title}`);
    lines.push(`kind: ${doc.kind} | version: ${doc.version} | status: ${doc.status}`);
    lines.push(`scopes: ${Array.isArray(doc.scopes) && doc.scopes.length > 0 ? doc.scopes.join(', ') : '(none)'}`);
    lines.push(`source: ${doc.source}`);
    lines.push(`summary: ${doc.summary}`);
    lines.push(`review_status: ${doc.review_status ?? 'unknown'} | freshness: ${doc.freshness?.status ?? 'unknown'}`);
    lines.push(`evidence: ${JSON.stringify(doc.evidence ?? [])}`);
    lines.push('----- body begin -----');
    lines.push(typeof doc.body === 'string' ? doc.body : '');
    lines.push('----- body end -----');
  });
  lines.push('');
  lines.push('CHANGES');
  lines.push(`  manifest.json: ${preview.changes.manifest?.status ?? 'unknown'}`);
  for (const kind of ['added', 'removed', 'changed', 'unchanged']) {
    const entries = preview.changes[kind] ?? [];
    lines.push(`  ${kind} (${entries.length}):`);
    for (const entry of entries) {
      const reasons = Array.isArray(entry.reasons) && entry.reasons.length > 0 ? ` [${entry.reasons.join(', ')}]` : '';
      const moved = entry.previous_path ? ` (was ${entry.previous_path})` : '';
      lines.push(`    - ${entry.key} → ${entry.path}${moved}${reasons}`);
    }
  }
  lines.push('');
  lines.push(`PRIVACY SCAN: ${preview.privacy.ok ? 'PASS' : 'BLOCKED'}`);
  lines.push('  findings:');
  if (!Array.isArray(preview.privacy.findings) || preview.privacy.findings.length === 0) {
    lines.push('    (none)');
  } else {
    for (const finding of preview.privacy.findings) {
      const where = [finding.path, finding.field].filter(Boolean).join(':');
      lines.push(`    - [${finding.severity ?? 'block'}] ${finding.code}${where ? ` (${where})` : ''}: ${finding.message ?? ''}`);
    }
  }
  lines.push('  warnings:');
  printWarnings(lines, preview.privacy.warnings, '    ');
  if (preview.privacy.note) lines.push(`  note: ${preview.privacy.note}`);
  if (!preview.privacy.ok) {
    lines.push('  This publication would be BLOCKED: sensitive-looking findings must be resolved before applying.');
  }
  lines.push('');
  lines.push(`APPROVAL sha256: ${preview.approval.sha256}`);
  lines.push(`approval algorithm: ${preview.approval.algorithm}`);
  lines.push(`approval binds: ${preview.approval.binds}`);
  lines.push(`reviewed candidate?: ${candidate.needs_review ? 'needs_review=true — review the full text above manually' : 'inspect warnings above before approving'}`);
  lines.push('To write after review (never automatic):');
  lines.push('  lavatory restaurant publish --candidate <same-dir> --target <same-dir> --apply --confirm-sha256 ' + preview.approval.sha256 + ' --json');
  return lines.join('\n') + '\n';
}

function runPublish(args, jsonMode) {
  void jsonMode;
  const parsed = parseOptions(args, {
    value: ['candidate', 'target', 'confirm-sha256'],
    bool: ['json', 'apply'],
  }, PUBLISH_USAGE);
  if (parsed.positionals.length > 0) throw usageError(PUBLISH_USAGE);
  if (parsed.values.candidate === undefined || parsed.values.target === undefined) throw usageError(PUBLISH_USAGE);
  const candidateRoot = parsed.values.candidate;
  const targetRoot = parsed.values.target;
  const cwd = process.cwd();
  if (!parsed.flags.has('apply')) {
    if (parsed.values['confirm-sha256'] !== undefined) {
      throw usageError(
        PUBLISH_USAGE + '\n--confirm-sha256 is only accepted together with --apply. Nothing was written.',
      );
    }
    const preview = previewPublication({ targetRoot, candidateRoot, cwd });
    if (parsed.flags.has('json')) {
      emitJson(preview);
    } else {
      process.stdout.write(renderPreview(preview));
    }
    return 0;
  }
  // Missing/malformed digest and a stale digest each get distinct error codes
  // from applyPublication: PUBLIC_CONFIRM_REQUIRED / PUBLIC_CONFIRM_INVALID /
  // PUBLIC_PREVIEW_MISMATCH. Nothing is written unless all checks pass.
  const applied = applyPublication({
    targetRoot,
    candidateRoot,
    confirmSha256: parsed.values['confirm-sha256'],
    cwd,
  });
  if (parsed.flags.has('json')) {
    emitJson(applied);
    return 0;
  }
  const lines = [];
  lines.push('Public restaurant publication APPLIED.');
  lines.push(`target_root: ${applied.target_root}`);
  lines.push(`candidate_root: ${applied.candidate_root}`);
  lines.push(`project: ${applied.project}`);
  lines.push(`revision: ${applied.revision}`);
  lines.push(`manifest_sha256: ${applied.manifest_sha256}`);
  lines.push(`approval sha256: ${applied.approval.sha256}`);
  lines.push(
    applied.previous
      ? `previous: project ${applied.previous.project}, revision ${applied.previous.revision}`
      : 'previous: none (new target)',
  );
  lines.push(`files: ${Object.keys(applied.files ?? {}).join(', ')}`);
  if (Array.isArray(applied.warnings) && applied.warnings.length > 0) {
    lines.push('warnings:');
    printWarnings(lines, applied.warnings);
  }
  emitLine(lines.join('\n'));
  return 0;
}

/**
 * Entry point used by src/cli/cli.mjs:
 *   if (cmd === 'restaurant') return await runRestaurantCommand(argv.slice(1));
 *
 * @param {string[]} argv arguments after the "restaurant" command word
 * @returns {Promise<number>} exit code (0 success, 1 structured/usage error)
 */
export async function runRestaurantCommand(argv = []) {
  const args = Array.isArray(argv) ? argv.slice() : [];
  const jsonMode = args.includes('--json');
  try {
    if (args.length === 0) {
      emitLine(RESTAURANT_USAGE);
      return 0;
    }
    const first = args[0];
    if (first === '--help' || first === '-h' || first === 'help') {
      if (first === 'help' && typeof args[1] === 'string' && Object.prototype.hasOwnProperty.call(SUB_USAGE, args[1])) {
        emitLine(SUB_USAGE[args[1]]);
      } else {
        emitLine(RESTAURANT_USAGE);
      }
      return 0;
    }
    if (first === '--json') {
      throw usageError('A restaurant subcommand is required: init, list, read, check, status, or publish.');
    }
    if (!Object.prototype.hasOwnProperty.call(SUB_USAGE, first)) {
      throw usageError(`Unknown restaurant subcommand "${String(first)}".\n${RESTAURANT_USAGE}`);
    }
    const rest = args.slice(1);
    if (rest.includes('--help') || rest.includes('-h')) {
      emitLine(SUB_USAGE[first]);
      return 0;
    }
    switch (first) {
      case 'list':
        return runList(rest, jsonMode);
      case 'read':
        return runRead(rest, jsonMode);
      case 'check':
        return runCheck(rest, jsonMode);
      case 'status':
        return runStatus(rest, jsonMode);
      case 'init':
        return runInit(rest, jsonMode);
      case 'publish':
        return runPublish(rest, jsonMode);
      default:
        throw usageError(RESTAURANT_USAGE);
    }
  } catch (error) {
    const envelope = errorEnvelope(error);
    if (jsonMode) {
      emitJson(envelope);
    } else {
      process.stderr.write(`${envelope.code}: ${envelope.message}\n`);
    }
    return 1;
  }
}
