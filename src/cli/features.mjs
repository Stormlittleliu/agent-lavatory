import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  FEATURE_KEYS,
  hasProject,
  readSettings,
  resolveFeatures,
  settingsPath,
} from '../../plugin/feature-settings.mjs';
import { findLeadingCommandIndex } from './command-routing.mjs';
import { updateFeatures } from './feature-store.mjs';

const VALID_KEYS = new Set(FEATURE_KEYS);
const WRITE_ACTIONS = new Set(['enable', 'disable', 'reset']);
const TAIL_OPTIONS = {
  workspace: { type: 'string' },
  'show-origin': { type: 'boolean' },
  global: { type: 'boolean' },
  local: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
};
const LEAD_OPTIONS = { workspace: { type: 'string' } };

export function formatFeaturesHelp() {
  return [
    'Usage:',
    '  lavatory features [list] [--show-origin] [--workspace ROOT] [--json]',
    '  lavatory features enable|disable|reset <key>... (--global | --local) [--workspace ROOT] [--json]',
    '  lavatory features --help | lavatory help features',
    '',
    `Keys (default false): ${FEATURE_KEYS.join(', ')}`,
    'Options: --global, --local, --workspace ROOT (list/--local only), --show-origin, --json, -h/--help',
    'Notes: Host overrides reflect only this process (LAVATORY_MD_NUDGE=1); external hosts are not inspected.',
    '       dsh-prefetch and dsh-hit-notice depend on dsh-shadow. Restart host/session after changes.',
  ].join('\n');
}

function readHostOverrides() {
  if (!Object.prototype.hasOwnProperty.call(process.env, 'LAVATORY_MD_NUDGE')) return {};
  return process.env.LAVATORY_MD_NUDGE === undefined ? {} : { 'md-nudge': process.env.LAVATORY_MD_NUDGE === '1' };
}

function detectJson(argv) {
  let json = false;
  for (const token of Array.isArray(argv) ? argv : []) {
    if (token === '--json' || token === '--json=true') json = true;
    else if (token === '--json=false') json = false;
  }
  return json;
}

function emit(json, payload, text, stream = process.stdout) {
  if (json) process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  else stream.write(text);
}

function fail(json, message, code = 'INVALID_ARGS', extra = {}) {
  emit(json, { ok: false, code, message, ...extra }, `Error: ${message}\n`, process.stderr);
  return 1;
}

function safeErrorMessage(err) {
  if (err instanceof SyntaxError || err?.name === 'SyntaxError') {
    return 'Feature settings configuration is corrupted (invalid JSON).';
  }
  return err?.message ?? String(err);
}

function assertWorkspaceTokens(tokens) {
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === '--workspace') {
      const next = tokens[i + 1];
      if (next === undefined || next.trim().length === 0 || next.startsWith('-')) {
        throw new Error(`Invalid value for --workspace: '${next ?? ''}'.`);
      }
      i += 1;
    } else if (t.startsWith('--workspace=')) {
      const val = t.slice('--workspace='.length);
      if (val.trim().length === 0 || val.startsWith('-')) {
        throw new Error(`Invalid value for --workspace: '${val}'.`);
      }
    }
  }
}

function stripJson(tokens, state) {
  const rest = [];
  for (const t of tokens) {
    if (t === '--json' || t === '--json=true' || t === '--json=false') {
      if (state.jsonSeen) throw new Error('Duplicate or conflicting --json option.');
      state.jsonSeen = true;
      state.json = t !== '--json=false';
    } else rest.push(t);
  }
  return rest;
}

function parseSlice(args, options, seen, allowPositionals) {
  const parsed = parseArgs({ args, options, strict: true, tokens: true, allowPositionals });
  for (const tok of parsed.tokens) {
    if (tok.kind !== 'option') continue;
    if (seen.has(tok.name)) throw new Error(`Duplicate --${tok.name} option.`);
    seen.add(tok.name);
  }
  const ws = parsed.values.workspace;
  if (ws !== undefined && (ws.trim().length === 0 || ws.startsWith('-'))) {
    throw new Error(`Invalid value for --workspace: '${ws}'.`);
  }
  return parsed;
}

function parseFeaturesArgs(argv, commandIndex) {
  if (!Array.isArray(argv)) throw new Error('Arguments must be an array.');
  if (argv.includes('--')) throw new Error("Unexpected '--' option terminator.");
  const idx = Number.isInteger(commandIndex) && argv[commandIndex] === 'features'
    ? commandIndex
    : findLeadingCommandIndex(argv, { allowEmptyWorkspace: true });
  if (idx === -1 || argv[idx] !== 'features') throw new Error("Expected 'features' command.");

  const state = { jsonSeen: false, json: false };
  const seen = new Set();
  const leadRaw = argv.slice(0, idx);
  const tailRaw = argv.slice(idx + 1);
  assertWorkspaceTokens(leadRaw);
  assertWorkspaceTokens(tailRaw);
  const lead = parseSlice(stripJson(leadRaw, state), LEAD_OPTIONS, seen, false);
  const tail = parseSlice(stripJson(tailRaw, state), TAIL_OPTIONS, seen, true);
  const workspace = tail.values.workspace ?? lead.values.workspace;
  const workspaceSeen = workspace !== undefined;
  const { global: isGlobal = false, local: isLocal = false, 'show-origin': showOrigin = false, help = false } = tail.values;

  if (isGlobal && isLocal) throw new Error('Conflicting options: cannot combine --global and --local.');
  if (help) {
    if (isGlobal || isLocal || showOrigin) throw new Error('Help cannot be combined with scope or --show-origin.');
    return { action: 'help', json: state.json };
  }

  const [sub = 'list', ...keys] = tail.positionals;
  if (sub === 'help') {
    if (keys.length || isGlobal || isLocal || showOrigin || workspaceSeen) {
      throw new Error("'features help' takes no keys, scope, --workspace, or --show-origin.");
    }
    return { action: 'help', json: state.json };
  }
  if (sub === 'list') {
    if (keys.length) throw new Error(`Unexpected arguments for 'features list': ${keys.join(', ')}`);
    if (isGlobal || isLocal) throw new Error('--global and --local are only valid with enable, disable, or reset.');
    return { action: 'list', json: state.json, workspaceSeen, workspace };
  }
  if (!WRITE_ACTIONS.has(sub)) {
    throw new Error(`Unknown features subcommand '${sub}'. Expected: list, enable, disable, reset, help.`);
  }
  if (showOrigin) throw new Error("--show-origin is only valid with 'features list'.");
  if (!isGlobal && !isLocal) throw new Error(`Must specify --global or --local for 'features ${sub}'.`);
  const scope = isGlobal ? 'global' : 'local';
  if (scope === 'global' && workspaceSeen) throw new Error('--workspace cannot be used with --global.');
  if (!keys.length) throw new Error(`Must specify at least one feature key for 'features ${sub}'.`);

  const uniqueKeys = new Set();
  for (const key of keys) {
    if (!key.trim()) throw new Error('Feature key must not be empty.');
    if (!VALID_KEYS.has(key)) throw new Error(`Unknown feature key '${key}'. Valid: ${FEATURE_KEYS.join(', ')}.`);
    if (uniqueKeys.has(key)) throw new Error(`Duplicate feature key '${key}'.`);
    uniqueKeys.add(key);
  }
  return { action: sub, scope, keys, json: state.json, workspaceSeen, workspace };
}

function depWarnings(resolved) {
  if (resolved?.['dsh-shadow']?.enabled) return [];
  return ['dsh-prefetch', 'dsh-hit-notice']
    .filter((k) => resolved?.[k]?.enabled)
    .map((k) => `${k} is enabled while dsh-shadow is off; enable dsh-shadow for it to take effect.`);
}

function formatFeatures(resolved, keys = FEATURE_KEYS) {
  return keys.map((k) => {
    const e = resolved[k] ?? { enabled: false, source: 'default' };
    return `  ${k.padEnd(16)} ${e.enabled ? 'on ' : 'off'} (${e.source})`;
  });
}

function handleList(p) {
  const root = path.resolve(p.workspaceSeen ? p.workspace : process.cwd());
  if (p.workspaceSeen) {
    let st;
    try {
      st = fs.lstatSync(root);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return fail(p.json, `Workspace directory does not exist: ${root}`, 'WORKSPACE_NOT_FOUND', { action: 'list', workspace: root });
      }
      return fail(p.json, safeErrorMessage(err), 'FEATURE_READ_ERROR', { action: 'list', workspace: root });
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return fail(p.json, `Workspace must be a real, non-symlink directory: ${root}`, 'INVALID_WORKSPACE', { action: 'list', workspace: root });
    }
  }
  const hostOverrides = readHostOverrides();
  try {
    const projectInitialized = hasProject(root);
    const paths = { global: settingsPath('global', null), local: projectInitialized ? settingsPath('local', root) : null };
    const features = resolveFeatures(root, hostOverrides);
    const warnings = depWarnings(features);
    const lines = [
      'Features:',
      ...formatFeatures(features),
      '',
      `Global: ${paths.global}`,
      `Local:  ${paths.local ?? `(not initialized in ${root})`}`,
      ...(Object.keys(hostOverrides).length ? ['Host override (this process only, not written): LAVATORY_MD_NUDGE'] : []),
      ...warnings.map((w) => `Note:   ${w}`),
      'Note:   External host processes are not inspected. Restart host/session after changes.',
    ];
    emit(p.json, { ok: true, action: 'list', workspace: root, projectInitialized, paths, features, hostOverrides, warnings }, `${lines.join('\n')}\n`);
    return 0;
  } catch (err) {
    return fail(p.json, safeErrorMessage(err), 'FEATURE_READ_ERROR', { action: 'list', workspace: root });
  }
}

function handleWrite(p) {
  const { action, scope, keys, json } = p;
  const targetRoot = scope === 'local' ? path.resolve(p.workspaceSeen ? p.workspace : process.cwd()) : null;
  const hostOverrides = scope === 'local' ? readHostOverrides() : {};
  const extra = { action, scope, keys, ...(targetRoot !== null ? { workspace: targetRoot } : {}) };

  try {
    updateFeatures(scope, targetRoot, action, keys);
  } catch (err) {
    return fail(json, safeErrorMessage(err), 'FEATURE_WRITE_ERROR', { ...extra, written: false });
  }

  let targetPath = null;
  let layerValues = null;
  try {
    targetPath = settingsPath(scope, targetRoot);
    layerValues = readSettings(scope, targetRoot);
  } catch (err) {
    const msg = safeErrorMessage(err);
    return fail(json, `Updated ${scope} layer, but failed to read back ${scope}: ${msg}`, 'FEATURE_READBACK_ERROR', { ...extra, written: true, path: targetPath, readbackError: msg });
  }

  try {
    const features = resolveFeatures(targetRoot, hostOverrides);
    const warnings = depWarnings(features);
    const past = action === 'reset' ? 'reset' : `${action}d`;
    const lines = [
      `Updated ${scope} layer (${targetPath}): ${past} ${keys.join(', ')}.`,
      ...formatFeatures(features, keys),
      ...(scope === 'local' && keys.includes('md-nudge') && 'md-nudge' in hostOverrides
        ? ['Note:   Current process LAVATORY_MD_NUDGE override was not written to disk.'] : []),
      ...warnings.map((w) => `Note:   ${w}`),
      'Note:   Restart host/session for changes to take effect.',
    ];
    emit(json, { ok: true, ...extra, written: true, path: targetPath, layerValues, features, hostOverrides, warnings }, `${lines.join('\n')}\n`);
    return 0;
  } catch (err) {
    const otherLayer = scope === 'local' ? 'global' : 'local';
    const msg = safeErrorMessage(err);
    const text = `Updated ${scope} layer (${targetPath}): ${action} ${keys.join(', ')}.\nWarning: Failed to read ${otherLayer} layer: ${msg}\n`;
    if (json) emit(true, { ok: false, code: 'FEATURE_OTHER_LAYER_READ_ERROR', message: `Updated ${scope} layer, but failed to read ${otherLayer} layer: ${msg}`, ...extra, written: true, path: targetPath, layerValues, otherLayer, otherLayerReadError: msg });
    else { process.stdout.write(text.split('\n')[0] + '\n'); process.stderr.write(text.split('\n')[1] + '\n'); }
    return 1;
  }
}

export function runFeatures(argv, { commandIndex } = {}) {
  const fallbackJson = detectJson(argv);
  let parsed;
  try {
    parsed = parseFeaturesArgs(argv, commandIndex);
  } catch (err) {
    return fail(fallbackJson, err?.message ?? String(err));
  }
  if (parsed.action === 'help') {
    process.stdout.write(`${formatFeaturesHelp()}\n`);
    return 0;
  }
  return parsed.action === 'list' ? handleList(parsed) : handleWrite(parsed);
}
