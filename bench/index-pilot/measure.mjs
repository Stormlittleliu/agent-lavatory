#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { decompressMultiFrameZstd } from '../adapters/dsh.mjs';
import {
  classifyToolCall,
  extractArgsObject,
  normalizeRelPath,
  toPosix,
} from '../lib/ir.mjs';

export const DEFAULT_ROOT = path.join(os.tmpdir(), 'lav-index-1226-v1');
export const METRICS_SCHEMA = 'lav-index-pilot/metrics/v1';
export const UNKNOWN = 'unknown';

const SEARCH_LIKE_TOOL_RE = /(?:^|[^a-z0-9])(?:grep|rg|ripgrep|glob|find|search|list|ls|tree|map|locate|query)(?:[^a-z0-9]|$)/i;
const READ_LIKE_TOOL_RE = /(?:^|[^a-z0-9])(?:read|read_file|readfile|view_file|cat|open_file|get_file|get_file_contents|file_read)(?:[^a-z0-9]|$)/i;
const SHELL_TOOL_RE = /^(?:pwsh|powershell|bash|sh|shell|exec|run_command|terminal|cmd|exec_command)$/i;
const CONTENT_PATH_KEYS = [
  'file_path', 'filePath', 'path', 'Path',
  'target_file', 'TargetFile', 'file', 'filename',
];

function isAbsoluteAny(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  return path.isAbsolute(value)
    || /^[A-Za-z]:[\\/]/.test(value)
    || /^\\\\[^\\]/.test(value);
}

function normalizeTargetPath(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return null;
  if (isAbsoluteAny(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) return null;
  const posix = toPosix(trimmed).replace(/^\.\//, '');
  const normalized = path.posix.normalize(posix);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) return null;
  return normalized.replace(/^\.\//, '');
}

function canonicalPathKey(value) {
  const posix = toPosix(String(value ?? '')).replace(/^\.\//, '').replace(/\/+/g, '/');
  return posix.toLowerCase();
}

function isMcpToolName(name) {
  const s = String(name ?? '').toLowerCase();
  return /(?:^|[^a-z0-9])mcp(?:[^a-z0-9]|$)/.test(s)
    || s.startsWith('mcp_')
    || s.includes('mcp__')
    || s.includes('mcp-agent')
    || s.includes('mcp_agent');
}

function readJsonFileStrict(filePath, label) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new Error(`Missing ${label}: ${filePath}`);
  }
  if (!stat.isFile()) throw new Error(`Not a file for ${label}: ${filePath}`);
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read ${label}: ${filePath} (${err.message})`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid JSON in ${label}: ${filePath} (${err.message})`);
  }
}

function loadFreeze(root) {
  const freezePath = path.join(root, 'freeze.json');
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`Experiment root not found or not a directory: ${root}`);
  }
  const freeze = readJsonFileStrict(freezePath, 'freeze.json');
  if (!freeze || typeof freeze !== 'object' || Array.isArray(freeze)) {
    throw new Error('freeze.json must be a JSON object');
  }
  if (typeof freeze.index !== 'string') {
    throw new Error('freeze.json must contain a string `index`');
  }
  if (!Array.isArray(freeze.tasks) || freeze.tasks.length === 0) {
    throw new Error('freeze.json must contain a non-empty `tasks` array');
  }
  const seenIds = new Set();
  const tasks = freeze.tasks.map((task, index) => {
    if (!task || typeof task !== 'object' || Array.isArray(task)) {
      throw new Error(`freeze.json tasks[${index}] must be an object`);
    }
    if (typeof task.id !== 'string' || task.id.trim().length === 0) {
      throw new Error(`freeze.json tasks[${index}].id must be a non-empty string`);
    }
    if (/[\\/]/.test(task.id)) {
      throw new Error(`freeze.json task id must not contain path separators: ${task.id}`);
    }
    if (seenIds.has(task.id)) {
      throw new Error(`freeze.json duplicate task id: ${task.id}`);
    }
    seenIds.add(task.id);
    if (typeof task.prompt !== 'string') {
      throw new Error(`freeze.json task ${task.id}.prompt must be a string`);
    }
    if (!Array.isArray(task.targets) || task.targets.length === 0) {
      throw new Error(`freeze.json task ${task.id}.targets must be a non-empty array`);
    }
    const targets = [];
    const seenTargets = new Set();
    for (const rawTarget of task.targets) {
      const normalized = normalizeTargetPath(rawTarget);
      if (!normalized) {
        throw new Error(`freeze.json task ${task.id} has invalid relative target: ${JSON.stringify(rawTarget)}`);
      }
      const key = canonicalPathKey(normalized);
      if (!seenTargets.has(key)) {
        seenTargets.add(key);
        targets.push(normalized);
      }
    }
    if (targets.length === 0) {
      throw new Error(`freeze.json task ${task.id} has no usable targets`);
    }
    return {
      id: task.id,
      targets,
      prompt: task.prompt,
      order: index,
    };
  });

  const salt = crypto.createHash('sha256')
    .update(JSON.stringify({
      index: freeze.index,
      tasks: tasks.map((t) => ({ id: t.id, targets: t.targets, prompt: t.prompt })),
    }))
    .digest('hex');

  return { tasks, index: freeze.index, salt };
}

function parseRunDirName(name, tasks) {
  const matchingTasks = tasks
    .filter((task) => name.startsWith(`${task.id}-`))
    .sort((a, b) => b.id.length - a.id.length);
  if (matchingTasks.length === 0) {
    throw new Error(`Unrecognized run directory name (not <task>-<rep>-<arm>): ${name}`);
  }
  for (const task of matchingTasks) {
    const rest = name.slice(task.id.length + 1);
    const separator = rest.indexOf('-');
    if (separator <= 0 || separator === rest.length - 1) continue;
    const repRaw = rest.slice(0, separator);
    const arm = rest.slice(separator + 1);
    if (!/^\d+$/.test(repRaw)) continue;
    if (!arm || arm.trim().length === 0) continue;
    return { task, rep: Number(repRaw), arm };
  }
  throw new Error(`Unrecognized run directory name (not <task>-<rep>-<arm>): ${name}`);
}

function validateMeta(meta, runName) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    throw new Error(`meta.json in ${runName} must be a JSON object`);
  }
  if (typeof meta.dshSessionsRoot !== 'string' || !isAbsoluteAny(meta.dshSessionsRoot)) {
    throw new Error(`meta.json in ${runName} must contain an absolute dshSessionsRoot`);
  }
  if (!Object.prototype.hasOwnProperty.call(meta, 'exitCode')) {
    throw new Error(`meta.json in ${runName} is missing exitCode`);
  }
  const exitCode = meta.exitCode;
  if (!(exitCode === null || (typeof exitCode === 'number' && Number.isFinite(exitCode)))) {
    throw new Error(`meta.json in ${runName} exitCode must be a finite number or null`);
  }
  return meta;
}

function discoverRuns(root, tasks) {
  const runsDir = path.join(root, 'runs');
  let stat;
  try {
    stat = fs.statSync(runsDir);
  } catch {
    throw new Error(`No runs directory: ${runsDir}`);
  }
  if (!stat.isDirectory()) throw new Error(`runs path is not a directory: ${runsDir}`);
  const entries = fs.readdirSync(runsDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  if (entries.length === 0) {
    throw new Error(`No run data found in ${runsDir}`);
  }

  const seenKeys = new Set();
  const runs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      throw new Error(`Unexpected non-directory entry in runs: ${entry.name}`);
    }
    const { task, rep, arm } = parseRunDirName(entry.name, tasks);
    const key = `${task.id}\0${rep}\0${arm}`;
    if (seenKeys.has(key)) {
      throw new Error(`Duplicate run case for task=${task.id} rep=${rep} arm=${arm}`);
    }
    seenKeys.add(key);
    const runDir = path.join(runsDir, entry.name);
    const metaPath = path.join(runDir, 'meta.json');
    const meta = validateMeta(readJsonFileStrict(metaPath, `meta.json for ${entry.name}`), entry.name);
    runs.push({
      runId: entry.name,
      runDir,
      metaPath,
      meta,
      taskId: task.id,
      task,
      rep,
      arm,
    });
  }
  if (runs.length === 0) throw new Error(`No run data found in ${runsDir}`);

  runs.sort((a, b) => {
    if (a.task.order !== b.task.order) return a.task.order - b.task.order;
    if (a.rep !== b.rep) return a.rep - b.rep;
    return a.arm.localeCompare(b.arm);
  });
  return runs;
}

function makeBlindId(salt, run) {
  const digest = crypto.createHash('sha256')
    .update(`lav-index-pilot/blind-id/v1\0${salt}\0${run.taskId}\0${run.rep}\0${run.arm}`)
    .digest('hex');
  return `blind-${digest.slice(0, 16)}`;
}

function stableShuffle(items, salt) {
  const out = [...items];
  const seed = crypto.createHash('sha256')
    .update(`lav-index-pilot/blind-order/v1\0${salt}`)
    .digest();
  let counter = 0;
  const nextUint32 = () => {
    const block = crypto.createHash('sha256')
      .update(seed)
      .update(`\0${counter}`)
      .digest();
    counter += 1;
    return block.readUInt32BE(0);
  };
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = nextUint32() % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  // Guarantee a non-identity permutation whenever there is more than one item.
  if (out.length > 1 && out.every((item, idx) => item.blindId === items[idx].blindId)) {
    out.push(out.shift());
  }
  return out;
}

function walkSessionFiles(rootDir) {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === 'session.v4.jsonl.zstd') {
        found.push(abs);
      } else if (entry.isDirectory()) {
        walk(abs, depth + 1);
      }
    }
  };
  walk(rootDir, 0);
  return found;
}

function findSessionFile(meta, runId) {
  const sessionsRoot = meta.dshSessionsRoot;
  let rootStat;
  try {
    rootStat = fs.statSync(sessionsRoot);
  } catch {
    throw new Error(`dshSessionsRoot does not exist for ${runId}: ${sessionsRoot}`);
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`dshSessionsRoot is not a directory for ${runId}: ${sessionsRoot}`);
  }
  const all = walkSessionFiles(sessionsRoot);
  const sessionId = typeof meta.sessionId === 'string' && meta.sessionId.length > 0
    ? meta.sessionId
    : null;

  if (sessionId) {
    const matching = all.filter((file) => {
      const parent = path.basename(path.dirname(file));
      const grandParent = path.basename(path.dirname(path.dirname(file)));
      return parent === sessionId || grandParent === sessionId;
    });
    if (matching.length === 1) return matching[0];
    if (matching.length > 1) {
      throw new Error(`Multiple DSH session files match sessionId for ${runId}`);
    }
    if (all.length === 0) {
      throw new Error(`No official DSH session.v4.jsonl.zstd found for ${runId}`);
    }
    if (all.length === 1) return all[0];
    throw new Error(`Unable to resolve DSH session file unambiguously for ${runId}`);
  }

  if (all.length === 0) {
    throw new Error(`No official DSH session.v4.jsonl.zstd found for ${runId}`);
  }
  if (all.length > 1) {
    throw new Error(`Multiple DSH session files in dshSessionsRoot for ${runId}; meta.sessionId is required`);
  }
  return all[0];
}

function parseJsonLines(text) {
  const events = [];
  let corruptLines = 0;
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') events.push(parsed);
      else corruptLines += 1;
    } catch {
      corruptLines += 1;
    }
  }
  return { events, corruptLines };
}

function extractResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item.text === 'string') return item.text;
        try {
          return JSON.stringify(item);
        } catch {
          return '';
        }
      })
      .join('\n');
  }
  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') return content.text;
    try {
      return JSON.stringify(content);
    } catch {
      return '';
    }
  }
  return '';
}

function extractAssistantText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = content
      .map((block) => {
        if (typeof block === 'string') return block;
        if (block && block.type === 'text' && typeof block.text === 'string') return block.text;
        if (block && typeof block.text === 'string' && !block.type) return block.text;
        return null;
      })
      .filter((part) => part !== null);
    return parts.join('\n');
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
  return '';
}

function readUsageField(obj, keys) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const raw = obj[key];
      if (raw === null || raw === undefined) {
        return { present: true, valid: false, value: null };
      }
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0) {
        return { present: true, valid: false, value: null };
      }
      return { present: true, valid: true, value };
    }
  }
  return { present: false, valid: false, value: null };
}

function parseUsage(usage) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const keys = [
    'inputTokens', 'input_tokens',
    'outputTokens', 'output_tokens',
    'cacheReadTokens', 'cache_read_input_tokens', 'cacheRead', 'cache_read_tokens',
    'cacheWriteTokens', 'cache_creation_input_tokens', 'cacheWrite', 'cache_write_tokens',
  ];
  if (!keys.some((key) => Object.prototype.hasOwnProperty.call(usage, key))) return null;

  const inputField = readUsageField(usage, ['inputTokens', 'input_tokens']);
  const outputField = readUsageField(usage, ['outputTokens', 'output_tokens']);
  const cacheReadField = readUsageField(usage, ['cacheReadTokens', 'cache_read_input_tokens', 'cacheRead', 'cache_read_tokens']);
  const cacheWriteField = readUsageField(usage, ['cacheWriteTokens', 'cache_creation_input_tokens', 'cacheWrite', 'cache_write_tokens']);

  const uncachedInput = inputField.valid ? inputField.value : null;
  // DSH may omit zero-valued cache fields on a complete usage object; when the
  // uncached-input field itself is missing/invalid, do not fabricate zero cache.
  const cacheRead = cacheReadField.present
    ? (cacheReadField.valid ? cacheReadField.value : null)
    : (uncachedInput !== null ? 0 : null);
  const cacheWrite = cacheWriteField.present
    ? (cacheWriteField.valid ? cacheWriteField.value : null)
    : (uncachedInput !== null ? 0 : null);
  const output = outputField.valid ? outputField.value : null;
  const missingInput = uncachedInput === null || cacheRead === null || cacheWrite === null;
  const missingOutput = output === null;
  return {
    uncachedInput,
    cacheRead,
    cacheWrite,
    output,
    inputTotal: missingInput ? null : uncachedInput + cacheRead + cacheWrite,
    missingInput,
    missingOutput,
  };
}

function normalizeLooseCallPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim().replace(/^["']|["']$/g, '');
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return null;
  const posix = toPosix(trimmed);
  const normalized = path.posix.normalize(posix);
  return normalized;
}

function collectCallPathCandidates(rawTool, args, cwd) {
  const out = [];
  const obj = extractArgsObject(args);
  for (const key of CONTENT_PATH_KEYS) {
    if (typeof obj[key] === 'string') {
      const rel = normalizeRelPath(obj[key], cwd) || normalizeLooseCallPath(obj[key]);
      if (rel) out.push(rel);
    }
  }
  if (typeof args === 'string') {
    const trimmed = args.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      // Already handled through extractArgsObject when JSON parses.
    } else {
      const rel = normalizeLooseCallPath(trimmed);
      if (rel) out.push(rel);
    }
  }
  return out;
}

function matchesAnyTarget(candidates, targetKeySet, cwd) {
  for (const candidate of candidates) {
    const rel = normalizeRelPath(candidate, cwd) || normalizeLooseCallPath(candidate);
    if (!rel) continue;
    const key = canonicalPathKey(rel);
    if (targetKeySet.has(key)) return true;
    if (isAbsoluteAny(rel)) {
      for (const targetKey of targetKeySet) {
        if (key === targetKey || key.endsWith(`/${targetKey}`)) return true;
      }
    }
  }
  return false;
}

function shellCommandText(args) {
  const obj = extractArgsObject(args);
  for (const key of ['command', 'CommandLine', 'cmd', 'script', 'code']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) return obj[key];
  }
  if (typeof obj.raw === 'string') return obj.raw;
  if (typeof args === 'string') return args;
  return '';
}

function extractShellPathCandidates(command) {
  const tokens = [];
  const text = String(command ?? '');
  const tokenRe = /"([^"]*)"|'([^']*)'|([^\s"'`|;&<>()]+)/g;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    const rawToken = match[1] ?? match[2] ?? match[3] ?? '';
    const token = rawToken.trim();
    if (!token) continue;
    // Unquoted flags are not paths; quoted paths are kept verbatim.
    if (match[3] !== undefined && token.startsWith('-')) continue;
    tokens.push(token);
  }
  return tokens;
}

function analyzeCall(call, cwd, task) {
  const rawTool = String(call.rawTool ?? '').trim();
  const lowerTool = rawTool.toLowerCase();
  const targetKeySet = new Set(task.targets.map(canonicalPathKey));
  const searchLike = SEARCH_LIKE_TOOL_RE.test(lowerTool);
  const readLikeName = READ_LIKE_TOOL_RE.test(lowerTool);
  const isShell = SHELL_TOOL_RE.test(rawTool);

  let cls;
  try {
    cls = classifyToolCall(rawTool, call.args, cwd, { goldFiles: task.targets });
  } catch {
    cls = { primitive: 'OTHER', targets: [], tags: [] };
  }

  let contentRead = false;
  if (!searchLike) {
    if (isShell) {
      contentRead = cls.primitive === 'READ';
    } else if (cls.primitive === 'READ') {
      contentRead = true;
    } else if (readLikeName && cls.primitive !== 'WEB' && cls.primitive !== 'MUTATE') {
      // Unknown/MCP read tool names outside the generic classifier.
      contentRead = true;
    }
  }

  const candidates = [];
  if (!isShell) {
    for (const target of cls.targets || []) candidates.push(target);
  }
  candidates.push(...collectCallPathCandidates(rawTool, call.args, cwd));
  const resultText = call.resultText || '';
  if (isShell && contentRead) {
    const cmd = shellCommandText(call.args);
    candidates.push(...extractShellPathCandidates(cmd));
  }

  const matchedTarget = contentRead && matchesAnyTarget(candidates, targetKeySet, cwd);
  const hasContent = call.hasResult === true
    && call.isError !== true
    && typeof resultText === 'string'
    && resultText.trim().length > 0;
  const readSuccess = contentRead && hasContent;

  return {
    contentRead,
    matchedTarget,
    readSuccess,
    targetReadSuccess: Boolean(matchedTarget && readSuccess),
    primitive: cls.primitive,
    resultBytes: Buffer.byteLength(resultText, 'utf8'),
  };
}

export function parseDshSession(rawText, { task }) {
  const { events, corruptLines } = parseJsonLines(rawText);
  if (events.length === 0) {
    throw new Error(`DSH session contains no parseable events for task ${task.id}`);
  }

  let sessionId = null;
  let cwd = null;
  for (const ev of events) {
    if (ev.type === 'session') {
      sessionId = ev.id || ev.sessionId || sessionId;
      cwd = ev.cwd || cwd;
    }
  }

  const steps = new Map();
  const calls = [];
  const callIndex = new Map();
  let autoStep = 0;
  let currentStep = null;
  let finalText = '';
  let traceErrorEventCount = 0;
  let orphanResults = 0;

  const resolveStep = (rawStep, fallback = null) => {
    const num = Number(rawStep);
    if (Number.isFinite(num) && num > 0) return num;
    if (fallback !== null && Number.isFinite(Number(fallback)) && Number(fallback) > 0) {
      return Number(fallback);
    }
    autoStep = Math.max(autoStep + 1, steps.size + 1);
    return autoStep;
  };

  const ensureStep = (stepNum, turn = null) => {
    if (!steps.has(stepNum)) {
      steps.set(stepNum, {
        step: stepNum,
        turn: Number.isFinite(Number(turn)) ? Number(turn) : null,
        hasAssistant: false,
        assistantEvents: 0,
        usage: null,
        usageMissing: false,
        calls: [],
      });
    }
    const rec = steps.get(stepNum);
    if (rec.turn === null && Number.isFinite(Number(turn))) rec.turn = Number(turn);
    return rec;
  };

  for (const ev of events) {
    const type = typeof ev.type === 'string' ? ev.type : '';
    const d = ev.data && typeof ev.data === 'object' ? ev.data : {};

    if (type === 'error' || /(?:^|\/)error$/i.test(type) || /^(?:fatal)$/i.test(type) || d.error) {
      traceErrorEventCount += 1;
    }

    if (type === 'assistant/message') {
      const stepNum = resolveStep(d.step);
      const rec = ensureStep(stepNum, d.turn);
      rec.hasAssistant = true;
      rec.assistantEvents += 1;
      currentStep = stepNum;
      const usage = parseUsage(d.usage);
      if (usage) {
        rec.usage = usage;
        if (usage.missingInput || usage.missingOutput) rec.usageMissing = true;
      } else {
        rec.usageMissing = true;
      }
      const text = extractAssistantText(d.message?.content);
      if (text && text.trim().length > 0) finalText = text;
      continue;
    }

    if (type === 'tool/call') {
      const stepNum = resolveStep(d.step, currentStep);
      const rec = ensureStep(stepNum, d.turn);
      currentStep = stepNum;
      const rawTool = d.name || d.tool || d.toolName || 'unknown';
      const args = d.arguments ?? d.input ?? d.args ?? {};
      const rawCallId = d.callId ?? d.call_id ?? d.id;
      const callId = rawCallId !== undefined && rawCallId !== null
        ? String(rawCallId)
        : `${stepNum}:${rec.calls.length}`;
      const callRec = {
        callId,
        rawTool: String(rawTool),
        args,
        step: stepNum,
        turn: Number.isFinite(Number(d.turn)) ? Number(d.turn) : rec.turn,
        order: calls.length,
        hasResult: false,
        isError: false,
        resultText: '',
      };
      rec.calls.push(callRec);
      calls.push(callRec);
      if (!callIndex.has(callId)) callIndex.set(callId, callRec);
      else {
        // Keep every call, but tool results with ambiguous duplicate ids should not attach blindly.
        callIndex.set(callId, callRec);
      }
      continue;
    }

    if (type === 'tool/result') {
      const rawCallId = d.callId ?? d.call_id ?? d.message?.toolCallId ?? d.toolCallId;
      const callId = rawCallId !== undefined && rawCallId !== null ? String(rawCallId) : null;
      const text = extractResultText(d.message?.content ?? d.result ?? d.content ?? '');
      const isErr = Boolean(
        d.isError
        || d.message?.isError
        || d.error
        || d.ok === false
        || d.success === false
        || d.status === 'error'
        || d.status === 'failed',
      );
      if (callId !== null && callIndex.has(callId)) {
        const callRec = callIndex.get(callId);
        callRec.hasResult = true;
        callRec.resultText = text;
        if (isErr) callRec.isError = true;
      } else {
        orphanResults += 1;
      }
    }
  }

  const sortedSteps = [...steps.values()].sort((a, b) => a.step - b.step);
  const assistantSteps = sortedSteps.filter((s) => s.hasAssistant);
  const missingUsage = assistantSteps.length === 0
    || sortedSteps.some((s) => {
      if (s.hasAssistant) {
        return s.usage === null
          || s.usageMissing
          || s.usage.missingInput
          || s.usage.missingOutput;
      }
      return s.calls.length > 0;
    });

  const analyzedCalls = calls.map((call) => ({ ...call, ...analyzeCall(call, cwd, task) }));
  const firstTargetReadCall = analyzedCalls.find((call) => call.targetReadSuccess) || null;
  const firstTargetReadStep = firstTargetReadCall ? firstTargetReadCall.step : UNKNOWN;
  const mcpToolCalls = analyzedCalls.filter((call) => isMcpToolName(call.rawTool)).length;
  const toolErrorCount = analyzedCalls.filter((call) => call.isError).length;
  const unansweredToolCalls = analyzedCalls.filter((call) => !call.hasResult).length;

  const sumUsageField = (stepList, pick) => {
    if (stepList.length === 0) return UNKNOWN;
    let total = 0;
    for (const s of stepList) {
      if (!s.usage) return UNKNOWN;
      const value = pick(s.usage);
      if (value === null || value === undefined) return UNKNOWN;
      total += value;
    }
    return total;
  };

  // Every recorded step carries a model request usage; a call-only or partial
  // usage step keeps the affected field unknown instead of fabricating zero.
  const tokenSteps = sortedSteps;
  const totalUncachedInputTokens = sumUsageField(tokenSteps, (u) => u.uncachedInput);
  const totalCacheReadTokens = sumUsageField(tokenSteps, (u) => u.cacheRead);
  const totalCacheWriteTokens = sumUsageField(tokenSteps, (u) => u.cacheWrite);
  const totalInputTokens = sumUsageField(tokenSteps, (u) => u.inputTotal);
  const totalOutputTokens = sumUsageField(tokenSteps, (u) => u.output);
  const totalTokens = (totalInputTokens === UNKNOWN || totalOutputTokens === UNKNOWN)
    ? UNKNOWN
    : totalInputTokens + totalOutputTokens;
  const firstRoundInputTokens = tokenSteps.length === 0 || !tokenSteps[0].usage
    || tokenSteps[0].usage.inputTotal === null
    ? UNKNOWN
    : tokenSteps[0].usage.inputTotal;
  const rounds = assistantSteps.length === 0 ? UNKNOWN : assistantSteps.length;

  let cumulativeInputThroughReadStep = UNKNOWN;
  let cumulativeInputIncludingNextRound = UNKNOWN;
  let nextRoundStep = UNKNOWN;
  if (firstTargetReadStep !== UNKNOWN) {
    const readIdx = tokenSteps.findIndex((s) => s.step === firstTargetReadStep);
    let endIdx = readIdx;
    if (readIdx === -1) {
      let lessIdx = -1;
      for (let i = 0; i < tokenSteps.length; i += 1) {
        if (tokenSteps[i].step <= firstTargetReadStep) lessIdx = i;
        else break;
      }
      endIdx = lessIdx;
    }
    if (endIdx >= 0) {
      cumulativeInputThroughReadStep = sumUsageField(
        tokenSteps.slice(0, endIdx + 1),
        (u) => u.inputTotal,
      );
      const nextIdx = endIdx + 1;
      if (nextIdx < tokenSteps.length) {
        nextRoundStep = tokenSteps[nextIdx].step;
        cumulativeInputIncludingNextRound = sumUsageField(
          tokenSteps.slice(0, nextIdx + 1),
          (u) => u.inputTotal,
        );
      } else {
        cumulativeInputIncludingNextRound = UNKNOWN;
        nextRoundStep = UNKNOWN;
      }
    }
  }

  let toolBatchReadCount = UNKNOWN;
  let toolBatchReadCallCount = UNKNOWN;
  let toolBatchTargetReadCount = UNKNOWN;
  let toolBatchToolCallCount = UNKNOWN;
  if (firstTargetReadStep !== UNKNOWN) {
    const batch = analyzedCalls.filter((call) => {
      if (call.step !== firstTargetReadStep) return false;
      if (firstTargetReadCall.turn === null || call.turn === null) return true;
      return call.turn === firstTargetReadCall.turn;
    });
    toolBatchToolCallCount = batch.length;
    toolBatchReadCount = batch.filter((call) => call.contentRead && call.readSuccess).length;
    toolBatchReadCallCount = batch.filter((call) => call.contentRead).length;
    toolBatchTargetReadCount = batch.filter((call) => call.targetReadSuccess).length;
  }

  const successfulCalls = analyzedCalls.filter((call) => call.contentRead && call.readSuccess);
  const readBatches = new Set(
    successfulCalls.map((call) => `${call.step}:${call.turn ?? ''}`),
  );

  const exitCode = Number.isFinite(Number(task.meta?.exitCode)) && task.meta?.exitCode !== null
    ? Number(task.meta.exitCode)
    : null;
  const exitCodeNonZero = exitCode === null ? true : exitCode !== 0;
  const metaMcp = task.meta?.mcp === true || task.meta?.hasMcp === true;
  const mcp = mcpToolCalls > 0 || metaMcp;
  const exception = Boolean(
    exitCodeNonZero
    || toolErrorCount > 0
    || traceErrorEventCount > 0
    || (task.meta && task.meta.error != null && task.meta.error !== ''),
  );

  const finalAnswer = finalText && finalText.trim().length > 0
    ? finalText
    : (typeof task.meta?.finalAnswer === 'string' && task.meta.finalAnswer.length > 0
      ? task.meta.finalAnswer
      : (typeof task.meta?.answer === 'string' && task.meta.answer.length > 0
        ? task.meta.answer
        : (typeof task.meta?.text === 'string' && task.meta.text.length > 0
          ? task.meta.text
          : UNKNOWN)));

  const metrics = {
    totalInputTokens,
    totalOutputTokens,
    totalTokens,
    totalUncachedInputTokens,
    totalCacheReadTokens,
    totalCacheWriteTokens,
    firstRoundInputTokens,
    rounds,
    firstTargetReadStep,
    cumulativeInputThroughReadStep,
    cumulativeInputIncludingNextRound,
    nextRoundStep,
    toolBatchReadCount,
    toolBatchReadCallCount,
    toolBatchTargetReadCount,
    toolBatchToolCallCount,
    successfulTargetReadCount: analyzedCalls.filter((call) => call.targetReadSuccess).length,
    readCallCount: analyzedCalls.filter((call) => call.contentRead).length,
    successfulReadCallCount: successfulCalls.length,
    toolReadBatchCount: readBatches.size,
  };

  const contamination = {
    mcp,
    exception,
    missingUsage,
    mcpToolCalls,
    toolErrorCount,
    traceErrorEventCount,
    unansweredToolCalls,
    exitCodeNonZero,
    orphanResults,
    corruptLines,
  };

  const unknownMetrics = Object.entries(metrics)
    .filter(([, value]) => value === UNKNOWN)
    .map(([key]) => key);

  return {
    sessionId,
    cwd,
    finalAnswer,
    metrics,
    contamination,
    unknownMetrics,
    steps: sortedSteps,
    calls: analyzedCalls,
  };
}

export function measureRoot(root = DEFAULT_ROOT) {
  const resolvedRoot = path.resolve(root);
  const freeze = loadFreeze(resolvedRoot);
  const runs = discoverRuns(resolvedRoot, freeze.tasks);

  const cases = [];
  const blindEntries = [];
  const blindMap = {};
  const seenBlindIds = new Set();

  for (const run of runs) {
    const blindId = makeBlindId(freeze.salt, run);
    if (seenBlindIds.has(blindId)) {
      throw new Error(`Blind id collision for run ${run.runId}`);
    }
    seenBlindIds.add(blindId);
    run.blindId = blindId;

    const sessionPath = findSessionFile(run.meta, run.runId);
    let rawText;
    try {
      const compressed = fs.readFileSync(sessionPath);
      rawText = decompressMultiFrameZstd(compressed);
    } catch (err) {
      throw new Error(`Failed to read official DSH zstd session for ${run.runId}: ${err.message}`);
    }

    const parsed = parseDshSession(rawText, {
      task: {
        ...run.task,
        meta: run.meta,
      },
    });

    blindMap[blindId] = {
      taskId: run.taskId,
      rep: run.rep,
      arm: run.arm,
      runId: run.runId,
    };

    cases.push({
      blindId,
      runId: run.runId,
      taskId: run.taskId,
      rep: run.rep,
      arm: run.arm,
      exitCode: run.meta.exitCode,
      ...parsed.metrics,
      mcp: parsed.contamination.mcp,
      exception: parsed.contamination.exception,
      missingUsage: parsed.contamination.missingUsage,
      contamination: parsed.contamination,
      unknownMetrics: parsed.unknownMetrics,
    });

    blindEntries.push({
      blindId,
      taskId: run.taskId,
      finalAnswer: parsed.finalAnswer,
    });
  }

  const blind = stableShuffle(blindEntries, freeze.salt);
  const metricsDoc = {
    schema: METRICS_SCHEMA,
    root: resolvedRoot,
    freeze: {
      indexSha256: crypto.createHash('sha256').update(freeze.index).digest('hex'),
      taskCount: freeze.tasks.length,
      runCount: cases.length,
    },
    blindMap,
    cases,
  };

  const metricsPath = path.join(resolvedRoot, 'metrics.json');
  const blindPath = path.join(resolvedRoot, 'blind.json');
  fs.writeFileSync(metricsPath, `${JSON.stringify(metricsDoc, null, 2)}\n`, 'utf8');
  fs.writeFileSync(blindPath, `${JSON.stringify(blind, null, 2)}\n`, 'utf8');

  return { metrics: metricsDoc, blind, metricsPath, blindPath };
}

function parseCliArgs(argv) {
  const opts = { root: DEFAULT_ROOT };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root' && argv[i + 1]) {
      opts.root = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      process.stdout.write('Usage: node bench/index-pilot/measure.mjs [--root <experiment-root>]\n');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function main() {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = measureRoot(opts.root);
    process.stdout.write(`${JSON.stringify({
      ok: true,
      root: path.resolve(opts.root),
      cases: result.metrics.cases.length,
      metricsPath: result.metricsPath,
      blindPath: result.blindPath,
    })}\n`);
  } catch (err) {
    process.stderr.write(`index-pilot measurement failed: ${err.message}\n`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
