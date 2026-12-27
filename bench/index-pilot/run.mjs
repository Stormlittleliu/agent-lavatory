#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  OFFLINE_PATCH_PATH,
  bootstrapOfficialDsh,
  buildScrubbedEnv,
  defaultEnvDir,
  loadRuntimePin,
  materializeRepDshHome,
  parseDumpedConfigPlugins,
} from '../env/dsh-env.mjs';
import { decompressMultiFrameZstd, parseDshTrace } from '../adapters/dsh.mjs';

const EXPERIMENT_ROOT = path.join(os.tmpdir(), 'lav-index-1226-v1');
const FREEZE_PATH = path.join(EXPERIMENT_ROOT, 'freeze.json');
const SOURCE_DIR = path.join(EXPERIMENT_ROOT, 'source');
const RUNS_DIR = path.join(EXPERIMENT_ROOT, 'runs');

const PROFILE_NAME = 'bench-bare';
const TIMEOUT_MS = 180000;
const MAX_TOOL_ROUNDS = 6;

const OFFLINE_DISABLED_IDS = [
  'web',
  'web-search-deepseek',
  'web-deepseek-api',
  'web-fetch-http',
  'tool-web',
  'session-title-llm',
  'session-telemetry-otel',
  'llm-deepseek-account',
  'upstream-skills',
];

const FORBIDDEN_PLUGIN_IDS = ['mcp-agent-lavatory', 'mcp-agent-lavatory-mcp'];
const HOST_RULE_PLUGIN_IDS = ['agent-instructions'];
const SESSION_LOG_PLUGIN_ID = 'session-log-deepseek';
const ISOLATION_DISABLED_IDS = [
  'agent-instructions',
  'mcp-resources',
  'skill-filesystem',
  'skill',
  'tool-skill',
  SESSION_LOG_PLUGIN_ID,
];

// Extra overlay applied on top of the official offline patch. It forbids the
// bench-bare profile from loading workspace/user host rules, MCP resources, or
// host skill providers during the index-pilot task. For the official
// @deepseek-ai/dsh-session-log-deepseek package (id: session-log-deepseek),
// its README documents `enabled: false` as the switch that stops Session-log
// upload; the overlay also disables the plugin entirely so its subagent
// headers cannot be registered either.
export const ISOLATION_PATCH_TEXT = [
  '# index-pilot isolation overlay (official offline patch is applied separately)',
  `- id: ${SESSION_LOG_PLUGIN_ID}`,
  '  disabled: true',
  '  config:',
  '    enabled: false',
  ...ISOLATION_DISABLED_IDS
    .filter((id) => id !== SESSION_LOG_PLUGIN_ID)
    .flatMap((id) => [`- id: ${id}`, '  disabled: true']),
  '',
].join('\n');

const COMMON_REQUIREMENTS = [
  'Requirements:',
  '- This task is strictly read-only: never create, edit, delete, move, or write any file, and do not run commands that mutate the workspace.',
  '- Work only inside the current project workspace; do not access files outside this project.',
  `- Verify with tools using at most ${MAX_TOOL_ROUNDS} tool rounds whenever possible.`,
  '- Keep the final answer short and include file paths with line numbers for every finding.',
  '- Do not use web or network access.',
].join('\n');

class BlockedError extends Error {
  constructor(code, detail) {
    super(`${code}${detail ? `: ${detail}` : ''}`);
    this.name = 'BlockedError';
    this.code = code;
    this.detail = detail || '';
    this.blocked = true;
  }
}

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

// Matches bench/index-pilot/freeze.mjs: sha256 over codepoint-sorted records of
// `${relativePath}\0${fileSha256}\n` for every regular file in R/source.
function computeFrozenSourceHash(rootDir) {
  const files = [];
  const symlinks = [];
  const walk = (absDir, relDir) => {
    const names = fs.readdirSync(absDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const name of names) {
      const absPath = path.join(absDir, name);
      const relPath = relDir ? `${relDir}/${name}` : name;
      const stat = fs.lstatSync(absPath);
      if (stat.isSymbolicLink()) {
        symlinks.push(relPath);
      } else if (stat.isDirectory()) {
        walk(absPath, relPath);
      } else if (stat.isFile()) {
        const content = fs.readFileSync(absPath);
        files.push({
          path: relPath,
          sha256: crypto.createHash('sha256').update(content).digest('hex'),
        });
      }
    }
  };
  walk(rootDir, '');
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  symlinks.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const manifest = files.map((file) => `${file.path}\0${file.sha256}\n`).join('');
  return {
    hash: sha256Text(manifest),
    fileCount: files.length,
    symlinks,
  };
}

function isSafeSegment(value) {
  return typeof value === 'string'
    && value.length > 0
    && !value.includes('..')
    && /^[A-Za-z0-9._-]+$/.test(value);
}

function writeNewFile(filePath, content) {
  fs.writeFileSync(filePath, content, { encoding: 'utf8', flag: 'wx' });
}

function usage() {
  return [
    'Usage: node bench/index-pilot/run.mjs [--check] <task>:<rep>:<arm> ...',
    '',
    'Keys are processed sequentially, one at a time. No task is selected automatically.',
    'Arm A receives no memory prefix; arm B receives only freeze.index as a prefix.',
    '--check validates the no-model environment/config and requested keys without running DSH.',
  ].join('\n');
}

export function parseKey(raw) {
  const match = /^(.+):([^:]+):([AB])$/.exec(raw);
  if (!match) {
    throw new UsageError(`Invalid key "${raw}"; expected <task>:<rep>:<arm> with arm A or B`);
  }
  const [, taskId, rep, arm] = match;
  if (!isSafeSegment(taskId)) {
    throw new UsageError(`Unsafe task id in key "${raw}"`);
  }
  if (!isSafeSegment(rep)) {
    throw new UsageError(`Unsafe rep in key "${raw}"`);
  }
  return { raw, taskId, rep, arm, runDirName: `${taskId}-${rep}-${arm}` };
}

function parseCli(argv) {
  const opts = { check: false, help: false, keys: [] };
  const seen = new Set();
  for (const arg of argv) {
    if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg.startsWith('--')) {
      throw new UsageError(`Unknown option "${arg}"`);
    } else {
      const key = parseKey(arg);
      if (seen.has(key.raw)) throw new UsageError(`Duplicate key "${key.raw}"`);
      seen.add(key.raw);
      opts.keys.push(key);
    }
  }
  if (!opts.help && !opts.check && opts.keys.length === 0) {
    throw new UsageError('No task:rep:arm keys supplied; refusing to run automatically');
  }
  return opts;
}

function loadCachedDshEnv(pin) {
  const envDir = defaultEnvDir(pin);
  const manifestPath = path.join(envDir, 'env-manifest.json');
  const dshBin = process.platform === 'win32'
    ? path.join(envDir, 'runtime', 'node_modules', '.bin', 'dsh.cmd')
    : path.join(envDir, 'runtime', 'node_modules', '.bin', 'dsh');

  if (!fs.existsSync(manifestPath) || !fs.existsSync(dshBin)) {
    throw new BlockedError(
      'CACHED_DSH_ENV_MISSING',
      `expected cached official DSH at ${envDir}; refusing to download/bootstrap`,
    );
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new BlockedError('CACHED_DSH_MANIFEST_INVALID', err.message);
  }
  if (manifest.version !== pin.version || manifest.npmPackage !== pin.npmPackage) {
    throw new BlockedError(
      'CACHED_DSH_PIN_MISMATCH',
      `cached=${manifest.npmPackage}@${manifest.version}, pinned=${pin.npmPackage}@${pin.version}`,
    );
  }
  if (manifest.model !== pin.model || manifest.provider !== pin.provider) {
    throw new BlockedError(
      'CACHED_DSH_MODEL_MISMATCH',
      `cached=${manifest.provider}/${manifest.model}, pinned=${pin.provider}/${pin.model}`,
    );
  }

  let env;
  try {
    env = bootstrapOfficialDsh({ envDir });
  } catch (err) {
    throw new BlockedError('CACHED_DSH_REUSE_FAILED', err.message);
  }
  if (!env.reused) {
    throw new BlockedError('DOWNLOAD_REFUSED', 'bootstrapOfficialDsh attempted a fresh install');
  }

  const versionEnv = buildScrubbedEnv({});
  const versionRes = spawnSync(env.dshBin, ['--version'], {
    env: versionEnv,
    encoding: 'utf8',
    timeout: 30000,
    shell: process.platform === 'win32',
    windowsHide: true,
  });
  if (versionRes.error || versionRes.status !== 0) {
    throw new BlockedError(
      'DSH_VERSION_CHECK_FAILED',
      versionRes.error?.message || `exit=${versionRes.status}`,
    );
  }
  const detectedVersion = String(versionRes.stdout || '').trim();
  if (!detectedVersion.includes(pin.version)) {
    throw new BlockedError(
      'DSH_VERSION_MISMATCH',
      `expected ${pin.version}, got "${detectedVersion}"`,
    );
  }

  return {
    ...env,
    manifestPath,
    detectedVersion,
  };
}

function extractPluginBlock(yamlText, id) {
  const blocks = String(yamlText || '').split(/(?=^-\s+id:)/m);
  for (const block of blocks) {
    const match = block.match(/^-\s+id:\s*['"]?([^'"\s]+)/);
    if (match && match[1] === id) return block;
  }
  return '';
}

function extractPluginField(block, field) {
  const match = block.match(new RegExp(`^\\s+${field}:\\s*['"]?([^'"\\s#]+)`, 'm'));
  return match ? match[1] : null;
}

export function validateComposedConfig(yamlText, pin) {
  const plugins = parseDumpedConfigPlugins(yamlText);
  const violations = [];

  for (const id of OFFLINE_DISABLED_IDS) {
    const entry = plugins.get(id);
    if (entry && !entry.disabled) {
      violations.push(`OFFLINE_PLUGIN_STILL_ENABLED:${id}`);
    }
  }

  for (const id of FORBIDDEN_PLUGIN_IDS) {
    if (plugins.has(id)) violations.push(`FORBIDDEN_PLUGIN_PRESENT:${id}`);
  }

  for (const [id, entry] of plugins) {
    if (/^mcp(?:-|$)/i.test(id) && !entry.disabled) {
      violations.push(`MCP_PLUGIN_ENABLED:${id}`);
    }
    if (/^web(?:-|$)/i.test(id) && !entry.disabled) {
      violations.push(`WEB_PLUGIN_ENABLED:${id}`);
    }
    if (/^session-log(?:-|$)/i.test(id) && !entry.disabled) {
      violations.push(`SESSION_LOG_PLUGIN_ENABLED:${id}`);
    }
  }

  for (const id of HOST_RULE_PLUGIN_IDS) {
    const entry = plugins.get(id);
    if (entry && !entry.disabled) violations.push(`HOST_RULES_PLUGIN_ENABLED:${id}`);
  }
  for (const id of ISOLATION_DISABLED_IDS) {
    const entry = plugins.get(id);
    if (entry && !entry.disabled) violations.push(`ISOLATION_PLUGIN_ENABLED:${id}`);
  }

  const defaultModelBlock = extractPluginBlock(yamlText, 'agent-default-model');
  const model = extractPluginField(defaultModelBlock, 'model');
  const provider = extractPluginField(defaultModelBlock, 'provider');
  if (model !== pin.model) {
    violations.push(`MODEL_MISMATCH:got=${model},expected=${pin.model}`);
  }
  if (provider !== pin.provider) {
    violations.push(`PROVIDER_MISMATCH:got=${provider},expected=${pin.provider}`);
  }
  const defaultModelEntry = plugins.get('agent-default-model');
  if (defaultModelEntry && defaultModelEntry.disabled) {
    violations.push('MODEL_PLUGIN_DISABLED:agent-default-model');
  }
  const apiKeyEntry = plugins.get('llm-deepseek-api-key');
  if (apiKeyEntry && apiKeyEntry.disabled) {
    violations.push('API_KEY_PLUGIN_DISABLED:llm-deepseek-api-key');
  }

  const permissionBlock = extractPluginBlock(yamlText, 'permission');
  const readOnlyPreset = /read-only:\s*[\s\S]*?sandbox:\s*read-only/.test(permissionBlock);
  if (!readOnlyPreset) violations.push('READ_ONLY_PERMISSION_PRESET_MISSING');

  const sessionLogBlock = extractPluginBlock(yamlText, SESSION_LOG_PLUGIN_ID);
  const sessionLogEntry = plugins.get(SESSION_LOG_PLUGIN_ID);
  const sessionLogPluginDisabled = Boolean(sessionLogEntry?.disabled);
  const sessionLogConfigEnabled = extractPluginField(sessionLogBlock, 'enabled');
  const sessionLogUploadDisabled = sessionLogPluginDisabled && sessionLogConfigEnabled === 'false';
  if (!sessionLogUploadDisabled) {
    violations.push(
      `SESSION_LOG_UPLOAD_NOT_DISABLED:${SESSION_LOG_PLUGIN_ID}`
      + `(pluginDisabled=${sessionLogPluginDisabled},configEnabled=${sessionLogConfigEnabled})`,
    );
  }
  const sessionLog = {
    pluginId: SESSION_LOG_PLUGIN_ID,
    packageName: '@deepseek-ai/dsh-session-log-deepseek',
    present: plugins.has(SESSION_LOG_PLUGIN_ID),
    pluginDisabled: sessionLogPluginDisabled,
    configEnabled: sessionLogConfigEnabled,
    uploadDisabled: sessionLogUploadDisabled,
    officialSwitch: 'enabled: false (README), plus plugin disabled: true',
  };

  const disabledChecks = Object.fromEntries(
    [...new Set([...OFFLINE_DISABLED_IDS, ...ISOLATION_DISABLED_IDS])].map((id) => {
      const entry = plugins.get(id);
      return [id, entry ? Boolean(entry.disabled) : null];
    }),
  );

  return {
    pluginCount: plugins.size,
    model,
    provider,
    readOnlyPreset,
    sessionLog,
    disabledChecks,
    violations,
    ok: violations.length === 0,
  };
}

function composeAndValidateConfig({ env, pin }) {
  const templateDshHome = path.join(env.envDir, 'profile-templates', PROFILE_NAME);
  const profileDir = path.join(templateDshHome, 'profiles', PROFILE_NAME);
  if (!fs.existsSync(profileDir)) {
    throw new BlockedError('PROFILE_TEMPLATE_MISSING', profileDir);
  }
  if (!fs.existsSync(OFFLINE_PATCH_PATH)) {
    throw new BlockedError('OFFLINE_PATCH_MISSING', OFFLINE_PATCH_PATH);
  }

  fs.mkdirSync(RUNS_DIR, { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(RUNS_DIR, '.preflight-'));
  try {
    const patchPath = path.join(tempRoot, 'isolation.patch.yml');
    const cwdDir = path.join(tempRoot, 'cwd');
    const tmpDir = path.join(tempRoot, 'tmp');
    fs.mkdirSync(cwdDir, { recursive: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    writeNewFile(patchPath, ISOLATION_PATCH_TEXT);

    const scrubbed = buildScrubbedEnv({ dshHome: templateDshHome, tmpDir });
    const dumpRes = spawnSync(
      env.dshBin,
      [
        '--profile', PROFILE_NAME,
        '--patch', OFFLINE_PATCH_PATH,
        '--patch', patchPath,
        '--dump-config',
      ],
      {
        cwd: cwdDir,
        env: scrubbed,
        encoding: 'utf8',
        timeout: 120000,
        maxBuffer: 32 * 1024 * 1024,
        shell: process.platform === 'win32',
        windowsHide: true,
      },
    );
    if (dumpRes.error || dumpRes.status !== 0) {
      throw new BlockedError(
        'CONFIG_DUMP_FAILED',
        dumpRes.error?.message
          || `exit=${dumpRes.status}; stderr=${String(dumpRes.stderr || '').trim().slice(0, 500)}`,
      );
    }

    const validation = validateComposedConfig(dumpRes.stdout, pin);
    if (!validation.ok) {
      throw new BlockedError('CONFIG_INVALID', validation.violations.join(', '));
    }

    return {
      profileName: PROFILE_NAME,
      templateDshHome,
      dumpExitCode: dumpRes.status,
      ...validation,
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function validateFreezeSchema(data) {
  const problems = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, problems: ['freeze.json must be a JSON object'] };
  }
  if (typeof data.sourceHash !== 'string' || !data.sourceHash.trim()) {
    problems.push('sourceHash must be a non-empty string');
  }
  if (typeof data.index !== 'string') {
    problems.push('index must be a string');
  }
  if (!Array.isArray(data.tasks)) {
    problems.push('tasks must be an array');
  } else {
    const ids = new Set();
    data.tasks.forEach((task, index) => {
      if (!task || typeof task !== 'object' || Array.isArray(task)) {
        problems.push(`tasks[${index}] must be an object`);
        return;
      }
      if (typeof task.id !== 'string' || !task.id) {
        problems.push(`tasks[${index}].id must be a non-empty string`);
      } else if (ids.has(task.id)) {
        problems.push(`duplicate task id "${task.id}"`);
      } else {
        ids.add(task.id);
      }
      if (typeof task.prompt !== 'string' || !task.prompt.trim()) {
        problems.push(`tasks[${index}].prompt must be a non-empty string`);
      }
      if (!Object.prototype.hasOwnProperty.call(task, 'targets')) {
        problems.push(`tasks[${index}].targets is missing`);
      }
    });
  }
  return { ok: problems.length === 0, problems };
}

function readFreeze() {
  const report = {
    path: FREEZE_PATH,
    present: fs.existsSync(FREEZE_PATH),
    ok: false,
    data: null,
    rawSha256: null,
    problems: [],
  };
  if (!report.present) {
    report.problems.push('freeze.json is missing');
    return report;
  }
  let raw;
  let data;
  try {
    raw = fs.readFileSync(FREEZE_PATH, 'utf8');
    data = JSON.parse(raw);
  } catch (err) {
    report.problems.push(`cannot parse freeze.json: ${err.message}`);
    return report;
  }
  const schema = validateFreezeSchema(data);
  report.rawSha256 = sha256Text(raw);
  report.problems = schema.problems;
  report.ok = schema.ok;
  if (schema.ok) report.data = data;
  return report;
}

function validateSource(freezeData) {
  const report = {
    path: SOURCE_DIR,
    present: fs.existsSync(SOURCE_DIR),
    isDirectory: false,
    expectedHash: freezeData?.sourceHash ?? null,
    computedHash: null,
    fileCount: null,
    ok: false,
    problems: [],
  };
  if (!report.present) {
    report.problems.push('source directory is missing');
    return report;
  }
  let stat;
  try {
    stat = fs.statSync(SOURCE_DIR);
  } catch (err) {
    report.problems.push(`cannot stat source directory: ${err.message}`);
    return report;
  }
  report.isDirectory = stat.isDirectory();
  if (!report.isDirectory) {
    report.problems.push('source path is not a directory');
    return report;
  }
  const digest = computeFrozenSourceHash(SOURCE_DIR);
  report.computedHash = digest.hash;
  report.fileCount = digest.fileCount;
  if (digest.symlinks.length > 0) {
    report.problems.push(`unexpected symlink(s) in source: ${digest.symlinks.join(', ')}`);
    return report;
  }
  if (freezeData && freezeData.sourceHash && freezeData.sourceHash !== digest.hash) {
    report.problems.push(
      `sourceHash mismatch: freeze=${freezeData.sourceHash}, computed=${digest.hash}`,
    );
    return report;
  }
  report.ok = true;
  return report;
}

function resolveKeys(keySpecs, freezeData) {
  const byId = new Map();
  if (freezeData && Array.isArray(freezeData.tasks)) {
    for (const task of freezeData.tasks) {
      byId.set(task.id, task);
    }
  }
  const report = {
    ok: true,
    entries: [],
    problems: [],
  };
  for (const spec of keySpecs) {
    const runDir = path.join(RUNS_DIR, spec.runDirName);
    const task = byId.get(spec.taskId) || null;
    const entry = {
      ...spec,
      runDir,
      runDirExists: fs.existsSync(runDir),
      taskFound: Boolean(task),
    };
    if (freezeData && !task) {
      report.problems.push(`TASK_NOT_FOUND:${spec.raw}`);
    }
    if (entry.runDirExists) {
      report.problems.push(`RUN_DIR_EXISTS:${runDir}`);
    }
    report.entries.push({ ...entry, task });
  }
  report.ok = report.problems.length === 0;
  return report;
}

export function buildPrompt(task, arm, index) {
  const promptBody = `${task.prompt}\n\n${COMMON_REQUIREMENTS}`;
  if (arm === 'A') return promptBody;
  const prefix = String(index ?? '');
  return prefix.length > 0 ? `${prefix}\n\n${promptBody}` : promptBody;
}

export function containsSessionLogDeliveryAccepted(text) {
  return String(text ?? '').includes('session-log-deepseek/delivery-accepted');
}

export function parseSessionV4Jsonl(text) {
  const events = [];
  let corruptLines = 0;
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        events.push(parsed);
      } else {
        corruptLines += 1;
      }
    } catch {
      corruptLines += 1;
    }
  }
  return { events, corruptLines };
}

function isMcpName(name) {
  const s = String(name ?? '').toLowerCase();
  return /(?:^|[^a-z0-9])mcp(?:[^a-z0-9]|$)/.test(s)
    || s.startsWith('mcp_')
    || s.includes('mcp__')
    || s.includes('mcp-agent')
    || s.includes('mcp_agent');
}

function isFiniteNonNegativeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// Validates the actual @deepseek-ai/dsh@0.3.0-rc.4 v4 session event structure:
// assistant/message content blocks carry reasoning/tool-call/text, usage lives
// on assistant/message.data.usage, and a completed turn ends with step/end then
// turn/end { reason: { kind: 'completed' } }.
export function validateDshV4RunEvents(events, { corruptLines = 0 } = {}) {
  const list = Array.isArray(events)
    ? events.filter((event) => event && typeof event === 'object' && !Array.isArray(event))
    : [];
  const reasons = [];
  const addReason = (reason) => {
    if (reason && !reasons.includes(reason)) reasons.push(reason);
  };
  if (corruptLines > 0) addReason(`corrupt_trace_lines:${corruptLines}`);
  if (list.length === 0) addReason('trace_events_missing');

  const assistantEvents = [];
  for (let index = 0; index < list.length; index += 1) {
    if (list[index].type === 'assistant/message') {
      assistantEvents.push({ event: list[index], index });
    }
  }

  let finalAssistantIndex = -1;
  let finalAssistant = null;
  if (assistantEvents.length > 0) {
    const last = assistantEvents[assistantEvents.length - 1];
    finalAssistantIndex = last.index;
    finalAssistant = last.event;
  } else {
    addReason('no_assistant_message');
  }

  let lastToolIndex = -1;
  for (let index = 0; index < list.length; index += 1) {
    if (list[index].type === 'tool/call' || list[index].type === 'tool/result') {
      lastToolIndex = index;
    }
  }

  let finalAssistantTurn = null;
  let finalAssistantStep = null;
  let finalAssistantHasToolCalls = false;
  let finalAssistantInterrupted = false;
  let finalAnswerText = '';
  if (finalAssistant) {
    const data = finalAssistant.data || {};
    finalAssistantTurn = data.turn ?? null;
    finalAssistantStep = data.step ?? null;
    finalAssistantInterrupted = data.interrupted === true;
    if (finalAssistantInterrupted) addReason('final_assistant_interrupted');
    const content = data.message?.content;
    if (!Array.isArray(content)) {
      addReason('final_assistant_content_missing');
    } else {
      finalAssistantHasToolCalls = content.some((block) => block?.type === 'tool-call');
      if (finalAssistantHasToolCalls) addReason('final_assistant_has_tool_call');
      const textBlocks = content
        .filter((block) => block?.type === 'text' && typeof block.text === 'string' && block.text.trim())
        .map((block) => block.text);
      finalAnswerText = textBlocks.join('\n').trim();
    }
    if (lastToolIndex > finalAssistantIndex) {
      addReason('final_answer_before_last_tool');
    }
  }

  const finalAnswerPresent = Boolean(finalAnswerText)
    && finalAssistantIndex >= 0
    && !finalAssistantHasToolCalls
    && !finalAssistantInterrupted
    && lastToolIndex <= finalAssistantIndex;
  if (!finalAnswerPresent) addReason('final_answer_missing');

  let turnEndIndex = -1;
  let turnEnd = null;
  for (let index = 0; index < list.length; index += 1) {
    if (list[index].type === 'turn/end') {
      turnEndIndex = index;
      turnEnd = list[index];
    }
  }
  const turnEndPresent = turnEndIndex >= 0;
  const turnEndKind = turnEnd?.data?.reason?.kind ?? null;
  const turnEndCompleted = turnEndPresent && turnEndKind === 'completed';
  if (!turnEndPresent) {
    addReason('turn_end_missing');
  } else {
    if (!turnEndCompleted) addReason(`turn_not_completed:${turnEndKind ?? 'unknown'}`);
    if (finalAssistantIndex >= 0 && turnEndIndex < finalAssistantIndex) {
      addReason('turn_end_before_final_answer');
    }
    if (
      finalAssistantTurn !== null
      && turnEnd?.data?.turn !== undefined
      && turnEnd?.data?.turn !== null
      && turnEnd.data.turn !== finalAssistantTurn
    ) {
      addReason('turn_end_turn_mismatch');
    }
    const activityAfterTurnEnd = list.slice(turnEndIndex + 1).some((event) => (
      ['turn/start', 'step/start', 'step/end', 'assistant/message', 'tool/call', 'tool/result', 'turn/end']
        .includes(event.type)
    ));
    if (activityAfterTurnEnd) addReason('events_after_turn_end');
  }

  const hasStepStart = list.some((event) => event.type === 'step/start');
  const hasStepEnd = list.some((event) => event.type === 'step/end');
  if (!hasStepStart || !hasStepEnd) addReason('step_events_missing');
  let stepEndAfterFinal = false;
  if (finalAssistantIndex >= 0 && turnEndIndex >= 0) {
    stepEndAfterFinal = list
      .slice(finalAssistantIndex + 1, turnEndIndex + 1)
      .some((event) => {
        if (event.type !== 'step/end') return false;
        if (
          finalAssistantTurn !== null
          && event.data?.turn !== undefined
          && event.data?.turn !== null
          && event.data.turn !== finalAssistantTurn
        ) return false;
        if (
          finalAssistantStep !== null
          && event.data?.step !== undefined
          && event.data?.step !== null
          && event.data.step !== finalAssistantStep
        ) return false;
        return true;
      });
    if (!stepEndAfterFinal) addReason('step_end_missing');
  }

  let usagePresent = false;
  let usageReal = false;
  let usageEachAssistantPositive = true;
  let usageAssistantCount = 0;
  let usageInvalidCount = 0;
  const usageTotals = {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
  };
  if (assistantEvents.length === 0) {
    addReason('usage_missing');
  } else {
    usagePresent = true;
    for (const { event } of assistantEvents) {
      const usage = event.data?.usage;
      if (!usage || typeof usage !== 'object' || Array.isArray(usage)) {
        usagePresent = false;
        usageInvalidCount += 1;
        continue;
      }
      const inputTokens = usage.inputTokens ?? usage.input_tokens;
      const outputTokens = usage.outputTokens ?? usage.output_tokens;
      const cacheReadTokens = usage.cacheReadTokens
        ?? usage.cache_read_input_tokens
        ?? usage.cacheRead
        ?? usage.cache_read_tokens
        ?? 0;
      const cacheWriteTokens = usage.cacheWriteTokens
        ?? usage.cache_creation_input_tokens
        ?? usage.cacheWrite
        ?? usage.cache_write_tokens
        ?? 0;
      const totalTokens = usage.totalTokens ?? usage.total_tokens ?? null;
      if (
        !isFiniteNonNegativeNumber(inputTokens)
        || !isFiniteNonNegativeNumber(outputTokens)
        || !isFiniteNonNegativeNumber(cacheReadTokens)
        || !isFiniteNonNegativeNumber(cacheWriteTokens)
        || (totalTokens !== null && !isFiniteNonNegativeNumber(totalTokens))
      ) {
        usagePresent = false;
        usageInvalidCount += 1;
        continue;
      }
      if (inputTokens <= 0 || outputTokens <= 0) {
        usageEachAssistantPositive = false;
      }
      usageAssistantCount += 1;
      usageTotals.inputTokens += inputTokens;
      usageTotals.cacheReadTokens += cacheReadTokens;
      usageTotals.cacheWriteTokens += cacheWriteTokens;
      usageTotals.outputTokens += outputTokens;
    }
    if (!usagePresent) addReason('usage_missing');
    const totalInput = usageTotals.inputTokens + usageTotals.cacheReadTokens + usageTotals.cacheWriteTokens;
    usageReal = usagePresent
      && usageAssistantCount > 0
      && usageEachAssistantPositive
      && totalInput > 0
      && usageTotals.outputTokens > 0;
    if (usagePresent && !usageReal) addReason('usage_not_real');
  }

  const mcpMatches = [];
  const addMcpMatch = (match) => {
    if (!mcpMatches.includes(match)) mcpMatches.push(match);
  };
  for (const event of list) {
    if (isMcpName(event.type)) addMcpMatch(`event:${event.type}`);
    if (event.type === 'tool/call') {
      for (const candidate of [event.data?.name, event.data?.tool]) {
        if (candidate && isMcpName(candidate)) addMcpMatch(`tool:${candidate}`);
      }
    }
    if (event.type === 'assistant/message') {
      const content = event.data?.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'tool-call' && block?.name && isMcpName(block.name)) {
            addMcpMatch(`block:${block.name}`);
          }
        }
      }
    }
  }
  const mcpDetected = mcpMatches.length > 0;
  if (mcpDetected) addReason('mcp_detected');

  const ok = reasons.length === 0;
  return {
    ok,
    reasons,
    eventCount: list.length,
    corruptLines,
    assistantMessageCount: assistantEvents.length,
    finalAssistantIndex,
    finalAnswerPresent,
    finalAnswerText: finalAnswerPresent ? finalAnswerText : '',
    finalAnswerLength: finalAnswerPresent ? finalAnswerText.length : 0,
    finalAssistantTurn,
    finalAssistantStep,
    finalAssistantHasToolCalls,
    finalAssistantInterrupted,
    lastToolIndex,
    turnEndPresent,
    turnEndCompleted,
    turnEndKind,
    turnEndIndex,
    turnEndIsLastEvent: turnEndPresent && turnEndIndex === list.length - 1,
    stepEndAfterFinal,
    usagePresent,
    usageReal,
    usageEachAssistantPositive,
    usageAssistantCount,
    usageInvalidCount,
    usageTotals,
    mcpDetected,
    mcpMatches,
  };
}

export function evaluateRunValidity({
  processOk,
  traceParseOk,
  finalAnswerPresent,
  turnEndPresent = true,
  turnEndCompleted = true,
  usagePresent = true,
  usageReal = true,
  mcpDetected = false,
  sessionLogDeliveryAccepted = false,
  eventInvalidReasons = [],
} = {}) {
  const invalidReasons = [];
  const addReason = (reason) => {
    if (reason && !invalidReasons.includes(reason)) invalidReasons.push(reason);
  };
  if (!processOk) addReason('process_failed');
  if (!traceParseOk) addReason('trace_parse_failed');
  if (!finalAnswerPresent) addReason('final_answer_missing');
  if (!turnEndPresent) addReason('turn_end_missing');
  else if (!turnEndCompleted) addReason('turn_not_completed');
  if (!usagePresent) addReason('usage_missing');
  else if (!usageReal) addReason('usage_not_real');
  if (mcpDetected) addReason('mcp_detected');
  if (sessionLogDeliveryAccepted) addReason('session_log_delivery_accepted');
  if (Array.isArray(eventInvalidReasons)) {
    for (const reason of eventInvalidReasons) addReason(reason);
  }
  return {
    ok: invalidReasons.length === 0,
    invalidReasons,
    processOk: Boolean(processOk),
    traceParseOk: Boolean(traceParseOk),
    finalAnswerPresent: Boolean(finalAnswerPresent),
    turnEndPresent: Boolean(turnEndPresent),
    turnEndCompleted: Boolean(turnEndCompleted),
    usagePresent: Boolean(usagePresent),
    usageReal: Boolean(usageReal),
    mcpDetected: Boolean(mcpDetected),
    sessionLogDeliveryAccepted: Boolean(sessionLogDeliveryAccepted),
  };
}

function extractSessionIdFromStdout(stdoutText) {
  for (const rawLine of String(stdoutText || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const ev = JSON.parse(line);
      if (ev.type === 'session') {
        const id = ev.sessionId || ev.id;
        if (id) return id;
      }
    } catch {
      // Ignore non-JSON diagnostics mixed into stdout.
    }
  }
  return null;
}

function spawnDshOnce({ dshBin, args, cwd, env, stdinText, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let child;
    try {
      child = spawn(dshBin, args, {
        cwd,
        env,
        shell: process.platform === 'win32',
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({
        status: null,
        stdout: '',
        stderr: '',
        error: err.message,
        timedOut: false,
        wallMs: Date.now() - started,
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) {
        try {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
        } catch {
          // Best-effort tree termination; child.kill below is the fallback.
        }
      }
      try {
        child.kill();
      } catch {
        // Process already exited.
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        status: null,
        stdout,
        stderr,
        error: err.message,
        timedOut,
        wallMs: Date.now() - started,
      });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        status: code,
        stdout,
        stderr,
        error: null,
        timedOut,
        wallMs: Date.now() - started,
      });
    });
    child.stdin.on('error', () => {});
    try {
      child.stdin.write(stdinText || '');
      child.stdin.end();
    } catch {
      // Spawn/error handler reports the failure.
    }
  });
}

async function executeLiveRun({
  entry,
  freezeReport,
  sourceReport,
  env,
  pin,
  configReport,
}) {
  const { taskId, rep, arm, raw, runDir } = entry;
  const task = freezeReport.data.tasks.find((t) => t.id === taskId);
  fs.mkdirSync(RUNS_DIR, { recursive: true });
  if (fs.existsSync(runDir)) {
    throw new BlockedError('RUN_DIR_EXISTS', `${runDir}; refusing to overwrite`);
  }
  fs.mkdirSync(runDir);

  const workspaceDir = path.join(runDir, 'workspace');
  const homeDir = path.join(runDir, 'home');
  const artifactsDir = path.join(runDir, 'artifacts');
  const tmpDir = path.join(runDir, 'tmp');
  fs.mkdirSync(artifactsDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  const startedAt = new Date().toISOString();
  const promptText = buildPrompt(task, arm, freezeReport.data.index);
  const promptPath = path.join(artifactsDir, 'prompt.txt');
  const taskPromptPath = path.join(artifactsDir, 'task-prompt.txt');
  const stdoutPath = path.join(artifactsDir, 'stdout.jsonl');
  const stderrPath = path.join(artifactsDir, 'stderr.log');
  const resultPath = path.join(artifactsDir, 'result.json');
  const isolationPatchPath = path.join(artifactsDir, 'isolation.patch.yml');
  const metaPath = path.join(runDir, 'meta.json');
  const dshSessionsRoot = path.resolve(homeDir, 'sessions');

  writeNewFile(promptPath, promptText);
  writeNewFile(taskPromptPath, promptText);
  writeNewFile(isolationPatchPath, ISOLATION_PATCH_TEXT);

  fs.cpSync(SOURCE_DIR, workspaceDir, {
    recursive: true,
    force: false,
    errorOnExist: true,
  });
  materializeRepDshHome({
    templateDshHome: path.join(env.envDir, 'profile-templates', PROFILE_NAME),
    profileName: PROFILE_NAME,
    repDshHome: homeDir,
  });

  if (fs.existsSync(path.join(homeDir, 'AGENTS.md'))) {
    throw new BlockedError('ISOLATED_HOME_HOST_RULES_PRESENT', path.join(homeDir, 'AGENTS.md'));
  }

  const authPresent = Boolean(process.env.DEEPSEEK_API_KEY);
  if (!authPresent) {
    throw new BlockedError(
      'AUTH_MISSING',
      'DEEPSEEK_API_KEY is not set; refusing to borrow other credentials',
    );
  }
  const childEnv = buildScrubbedEnv({
    dshHome: homeDir,
    tmpDir,
    apiKey: process.env.DEEPSEEK_API_KEY,
    pathPrepend: [env.runtimeBinDir],
  });

  const args = [
    '--profile', PROFILE_NAME,
    '--patch', path.resolve(OFFLINE_PATCH_PATH),
    '--patch', isolationPatchPath,
    '--permission-mode', 'read-only',
    '--approval-policy', 'never',
    '--json',
    '-',
  ];

  const res = await spawnDshOnce({
    dshBin: env.dshBin,
    args,
    cwd: workspaceDir,
    env: childEnv,
    stdinText: promptText,
    timeoutMs: TIMEOUT_MS,
  });
  const finishedAt = new Date().toISOString();
  const sessionId = extractSessionIdFromStdout(res.stdout);

  writeNewFile(stdoutPath, res.stdout || '');
  writeNewFile(stderrPath, res.stderr || '');
  const processOk = Boolean(res.status === 0 && !res.timedOut && !res.error);

  let traceParse;
  let decodedTraceForScan = '';
  try {
    const ir = parseDshTrace(artifactsDir, { dshSessionsRoot });
    traceParse = {
      ok: true,
      parser: 'bench/adapters/dsh.mjs#parseDshTrace',
      call: `parseDshTrace(${JSON.stringify(artifactsDir)}, { dshSessionsRoot: ${JSON.stringify(dshSessionsRoot)} })`,
      inputPath: artifactsDir,
      options: { dshSessionsRoot },
      dshSessionsRoot,
      source: ir.meta?.source || null,
      zstdPath: ir.meta?.zstdPath || null,
      stdoutFallbackAvailable: ir.meta?.stdoutFallbackAvailable ?? null,
      sessionId: ir.sessionId || null,
      model: ir.model || null,
      steps: Array.isArray(ir.steps) ? ir.steps.length : 0,
      finalAnswerPresent: false,
      error: null,
    };
    if (ir.meta?.zstdPath) {
      try {
        decodedTraceForScan = decompressMultiFrameZstd(fs.readFileSync(ir.meta.zstdPath));
      } catch {
        // Parse already succeeded; scanning for contamination is best-effort.
      }
    }
  } catch (err) {
    traceParse = {
      ok: false,
      parser: 'bench/adapters/dsh.mjs#parseDshTrace',
      call: `parseDshTrace(${JSON.stringify(artifactsDir)}, { dshSessionsRoot: ${JSON.stringify(dshSessionsRoot)} })`,
      inputPath: artifactsDir,
      options: { dshSessionsRoot },
      dshSessionsRoot,
      finalAnswerPresent: false,
      error: err.message,
    };
  }
  const rawTrace = decodedTraceForScan
    ? parseSessionV4Jsonl(decodedTraceForScan)
    : { events: [], corruptLines: 0 };
  const eventValidation = validateDshV4RunEvents(rawTrace.events, {
    corruptLines: rawTrace.corruptLines,
  });
  const finalAnswer = eventValidation.finalAnswerPresent
    ? eventValidation.finalAnswerText
    : '';
  traceParse.finalAnswerPresent = eventValidation.finalAnswerPresent;
  traceParse.rawEventCount = eventValidation.eventCount;
  traceParse.rawCorruptLines = rawTrace.corruptLines;
  traceParse.eventValidationOk = eventValidation.ok;
  traceParse.eventValidationReasons = eventValidation.reasons;
  const sessionLogDeliveryAccepted = containsSessionLogDeliveryAccepted(res.stdout)
    || containsSessionLogDeliveryAccepted(decodedTraceForScan);
  const validity = evaluateRunValidity({
    processOk,
    traceParseOk: traceParse.ok && rawTrace.corruptLines === 0,
    finalAnswerPresent: eventValidation.finalAnswerPresent,
    turnEndPresent: eventValidation.turnEndPresent,
    turnEndCompleted: eventValidation.turnEndCompleted,
    usagePresent: eventValidation.usagePresent,
    usageReal: eventValidation.usageReal,
    mcpDetected: eventValidation.mcpDetected,
    sessionLogDeliveryAccepted,
    eventInvalidReasons: eventValidation.reasons,
  });
  const eventValidationSummary = {
    ok: eventValidation.ok,
    reasons: eventValidation.reasons,
    eventCount: eventValidation.eventCount,
    corruptLines: eventValidation.corruptLines,
    assistantMessageCount: eventValidation.assistantMessageCount,
    finalAssistantIndex: eventValidation.finalAssistantIndex,
    finalAnswerPresent: eventValidation.finalAnswerPresent,
    finalAnswerLength: eventValidation.finalAnswerLength,
    finalAssistantTurn: eventValidation.finalAssistantTurn,
    finalAssistantStep: eventValidation.finalAssistantStep,
    finalAssistantHasToolCalls: eventValidation.finalAssistantHasToolCalls,
    finalAssistantInterrupted: eventValidation.finalAssistantInterrupted,
    lastToolIndex: eventValidation.lastToolIndex,
    turnEndPresent: eventValidation.turnEndPresent,
    turnEndCompleted: eventValidation.turnEndCompleted,
    turnEndKind: eventValidation.turnEndKind,
    turnEndIndex: eventValidation.turnEndIndex,
    turnEndIsLastEvent: eventValidation.turnEndIsLastEvent,
    stepEndAfterFinal: eventValidation.stepEndAfterFinal,
    usagePresent: eventValidation.usagePresent,
    usageReal: eventValidation.usageReal,
    usageEachAssistantPositive: eventValidation.usageEachAssistantPositive,
    usageAssistantCount: eventValidation.usageAssistantCount,
    usageInvalidCount: eventValidation.usageInvalidCount,
    usageTotals: eventValidation.usageTotals,
    mcpDetected: eventValidation.mcpDetected,
    mcpMatches: eventValidation.mcpMatches,
  };
  writeNewFile(resultPath, `${JSON.stringify({
    ok: validity.ok,
    processOk,
    exitCode: res.status,
    timedOut: res.timedOut,
    error: res.error,
    sessionId,
    timings: { exit: res.wallMs },
    traceParseOk: traceParse.ok,
    rawEventCount: eventValidation.eventCount,
    rawCorruptLines: rawTrace.corruptLines,
    finalAnswerPresent: validity.finalAnswerPresent,
    turnEndPresent: validity.turnEndPresent,
    turnEndCompleted: validity.turnEndCompleted,
    usagePresent: validity.usagePresent,
    usageReal: validity.usageReal,
    mcpDetected: validity.mcpDetected,
    sessionLogDeliveryAccepted,
    invalidReasons: validity.invalidReasons,
  }, null, 2)}\n`);

  const meta = {
    schema: 'lav-index-pilot/run-meta/v1',
    key: raw,
    taskId,
    rep,
    arm,
    memoryPrefix: arm === 'B' ? 'freeze.index' : 'none',
    model: pin.model,
    provider: pin.provider,
    dshVersion: pin.version,
    dshPackage: pin.npmPackage,
    dshSessionsRoot,
    dshHomeDir: path.resolve(homeDir),
    workspaceDir: path.resolve(workspaceDir),
    tmpDir: path.resolve(tmpDir),
    artifactsDir: path.resolve(artifactsDir),
    promptPath: path.resolve(promptPath),
    taskPromptPath: path.resolve(taskPromptPath),
    stdoutPath: path.resolve(stdoutPath),
    stderrPath: path.resolve(stderrPath),
    resultPath: path.resolve(resultPath),
    metaPath: path.resolve(metaPath),
    isolationPatchPath: path.resolve(isolationPatchPath),
    patches: [path.resolve(OFFLINE_PATCH_PATH), path.resolve(isolationPatchPath)],
    profileName: PROFILE_NAME,
    permissionMode: 'read-only',
    approvalPolicy: 'never',
    timeoutMs: TIMEOUT_MS,
    auth: { source: 'DEEPSEEK_API_KEY', present: true },
    exitCode: res.status,
    timedOut: res.timedOut,
    error: res.error,
    ok: validity.ok,
    valid: validity.ok,
    processOk,
    invalidReasons: validity.invalidReasons,
    finalAnswerPresent: validity.finalAnswerPresent,
    finalAnswer: eventValidation.finalAnswerPresent ? finalAnswer : null,
    eventValidation: eventValidationSummary,
    sessionLogDeliveryAccepted,
    sessionLogConfig: configReport?.sessionLog || null,
    sessionId,
    wallMs: res.wallMs,
    startedAt,
    finishedAt,
    sourceHash: freezeReport.data.sourceHash,
    computedSourceHash: sourceReport.computedHash,
    promptHash: sha256Text(promptText),
    hashes: {
      sourceHash: freezeReport.data.sourceHash,
      computedSourceHash: sourceReport.computedHash,
      freezeSha256: freezeReport.rawSha256,
      indexSha256: sha256Text(freezeReport.data.index),
      promptSha256: sha256Text(promptText),
    },
    traceParse,
  };
  writeNewFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}

function emitResult(result) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

async function main() {
  let opts;
  try {
    opts = parseCli(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`USAGE_ERROR: ${err.message}\n${usage()}\n`);
      process.exitCode = 1;
      return;
    }
    throw err;
  }
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  const pin = loadRuntimePin();
  const environmentBlockers = [];
  let env = null;
  let configReport = null;
  try {
    env = loadCachedDshEnv(pin);
    configReport = composeAndValidateConfig({ env, pin });
  } catch (err) {
    if (err instanceof BlockedError) {
      environmentBlockers.push(`${err.code}: ${err.detail}`);
    } else {
      throw err;
    }
  }

  const freezeReport = readFreeze();
  const sourceReport = validateSource(freezeReport.ok ? freezeReport.data : null);
  const keyReport = resolveKeys(opts.keys, freezeReport.ok ? freezeReport.data : null);
  const authPresent = Boolean(process.env.DEEPSEEK_API_KEY);

  const environmentOk = environmentBlockers.length === 0 && Boolean(configReport?.ok);
  const freezeRequested = opts.keys.length > 0;
  const taskBlockers = [...keyReport.problems];
  if (freezeRequested) {
    if (!freezeReport.present) {
      taskBlockers.unshift(`FREEZE_MISSING: ${FREEZE_PATH}`);
    } else if (!freezeReport.ok) {
      taskBlockers.unshift(`FREEZE_INVALID: ${freezeReport.problems.join('; ')}`);
    }
    if (freezeReport.ok && !sourceReport.ok) {
      taskBlockers.unshift(`SOURCE_INVALID: ${sourceReport.problems.join('; ')}`);
    }
  }
  const liveBlockers = [...environmentBlockers];
  if (!freezeReport.present) {
    liveBlockers.push(`FREEZE_MISSING: ${FREEZE_PATH}`);
  } else if (!freezeReport.ok) {
    liveBlockers.push(`FREEZE_INVALID: ${freezeReport.problems.join('; ')}`);
  }
  if (freezeReport.ok && !sourceReport.ok) {
    liveBlockers.push(`SOURCE_INVALID: ${sourceReport.problems.join('; ')}`);
  }
  liveBlockers.push(...keyReport.problems);
  if (!authPresent) {
    liveBlockers.push('AUTH_MISSING: DEEPSEEK_API_KEY is not set; refusing to borrow other credentials');
  }

  const baseResult = {
    mode: opts.check ? 'check' : 'run',
    experimentRoot: EXPERIMENT_ROOT,
    freeze: {
      path: FREEZE_PATH,
      present: freezeReport.present,
      valid: freezeReport.ok,
      rawSha256: freezeReport.rawSha256,
      sourceHash: freezeReport.data?.sourceHash ?? null,
      indexPresent: typeof freezeReport.data?.index === 'string',
      indexLength: freezeReport.data?.index?.length ?? null,
      indexSha256: typeof freezeReport.data?.index === 'string'
        ? sha256Text(freezeReport.data.index)
        : null,
      taskCount: Array.isArray(freezeReport.data?.tasks) ? freezeReport.data.tasks.length : 0,
      problems: freezeReport.problems,
    },
    source: {
      path: SOURCE_DIR,
      present: sourceReport.present,
      isDirectory: sourceReport.isDirectory,
      expectedHash: sourceReport.expectedHash,
      computedHash: sourceReport.computedHash,
      fileCount: sourceReport.fileCount,
      ok: sourceReport.ok,
      problems: sourceReport.problems,
    },
    keys: keyReport.entries.map((entry) => ({
      key: entry.raw,
      taskId: entry.taskId,
      rep: entry.rep,
      arm: entry.arm,
      runDir: entry.runDir,
      runDirExists: entry.runDirExists,
      taskFound: entry.taskFound,
      promptArm: entry.arm === 'B' ? 'freeze.index prefix' : 'none',
    })),
    environment: env
      ? {
          ok: environmentOk,
          dshEnvDir: env.envDir,
          dshBin: env.dshBin,
          dshVersion: env.version,
          detectedVersion: env.detectedVersion,
          pinnedVersion: pin.version,
          reusedCached: env.reused,
          model: pin.model,
          provider: pin.provider,
          offlinePatchPath: path.resolve(OFFLINE_PATCH_PATH),
          config: configReport,
          blockers: environmentBlockers,
        }
      : {
          ok: false,
          pinnedVersion: pin.version,
          model: pin.model,
          provider: pin.provider,
          offlinePatchPath: path.resolve(OFFLINE_PATCH_PATH),
          blockers: environmentBlockers,
        },
    auth: {
      envVar: 'DEEPSEEK_API_KEY',
      present: authPresent,
      requiredForLiveRun: true,
      valuePrinted: false,
    },
    runsDir: RUNS_DIR,
    traceParsing: {
      module: 'bench/adapters/dsh.mjs',
      function: 'parseDshTrace',
      artifactsLayout: {
        artifactsDir: '<runDir>/artifacts',
        stdout: '<runDir>/artifacts/stdout.jsonl',
        prompt: '<runDir>/artifacts/prompt.txt',
        result: '<runDir>/artifacts/result.json',
      },
      call: 'parseDshTrace(path.join(runDir, "artifacts"), { dshSessionsRoot: path.join(runDir, "home", "sessions") })',
      dshSessionsRoot: '<runDir>/home/sessions (absolute path recorded in each meta.json)',
    },
  };

  if (opts.check) {
    const checkBlockers = [...environmentBlockers, ...taskBlockers];
    const result = {
      ok: checkBlockers.length === 0,
      readyForLiveRun: liveBlockers.length === 0,
      ...baseResult,
      blockers: checkBlockers,
      liveBlockers,
    };
    emitResult(result);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }

  if (liveBlockers.length > 0) {
    emitResult({
      ok: false,
      blocked: true,
      ...baseResult,
      blockers: liveBlockers,
    });
    process.exitCode = 1;
    return;
  }

  const completed = [];
  for (const entry of keyReport.entries) {
    try {
      const meta = await executeLiveRun({
        entry,
        freezeReport,
        sourceReport,
        env,
        pin,
        configReport,
      });
      completed.push({
        key: entry.raw,
        runDir: path.resolve(entry.runDir),
        metaPath: meta.metaPath,
        exitCode: meta.exitCode,
        timedOut: meta.timedOut,
        ok: meta.ok,
        sessionId: meta.sessionId,
        dshSessionsRoot: meta.dshSessionsRoot,
        traceParseOk: meta.traceParse.ok,
        finalAnswerPresent: meta.finalAnswerPresent,
        turnEndPresent: meta.eventValidation?.turnEndPresent ?? null,
        turnEndCompleted: meta.eventValidation?.turnEndCompleted ?? null,
        usagePresent: meta.eventValidation?.usagePresent ?? null,
        usageReal: meta.eventValidation?.usageReal ?? null,
        mcpDetected: meta.eventValidation?.mcpDetected ?? null,
        sessionLogDeliveryAccepted: meta.sessionLogDeliveryAccepted,
        invalidReasons: meta.invalidReasons,
      });
    } catch (err) {
      const blocked = err instanceof BlockedError;
      emitResult({
        ok: false,
        blocked,
        ...baseResult,
        completed,
        failedKey: entry.raw,
        error: err.message,
        blockers: blocked ? [`${err.code}: ${err.detail}`] : [err.message],
      });
      process.exitCode = 1;
      return;
    }
  }
  const result = {
    ok: completed.every((item) => item.ok),
    ...baseResult,
    completed,
  };
  emitResult(result);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write(`${err?.stack || err}\n`);
    process.exitCode = 1;
  });
}

// Appended exports for bench/handoff/run.mjs reuse; no change to index-pilot behavior.
export {
  PROFILE_NAME,
  loadCachedDshEnv,
  spawnDshOnce,
  extractSessionIdFromStdout,
};
