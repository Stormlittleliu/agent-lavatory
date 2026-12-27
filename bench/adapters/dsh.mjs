import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  classifyToolCall,
  createEmptyIr,
  getByteLength,
} from '../lib/ir.mjs';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

export function decompressMultiFrameZstd(buf) {
  if (typeof zlib.zstdDecompressSync !== 'function') {
    throw new Error('Node.js zlib.zstdDecompressSync is required to parse DSH session.v4.jsonl.zstd files.');
  }
  const offsets = [];
  let pos = 0;
  while ((pos = buf.indexOf(ZSTD_MAGIC, pos)) !== -1) {
    offsets.push(pos);
    pos += 4;
  }
  if (offsets.length === 0) {
    return zlib.zstdDecompressSync(buf).toString('utf8');
  }
  const chunks = [];
  for (let i = 0; i < offsets.length; i += 1) {
    const start = offsets[i];
    const end = offsets[i + 1] ?? buf.length;
    const frame = buf.subarray(start, end);
    chunks.push(zlib.zstdDecompressSync(frame).toString('utf8'));
  }
  return chunks.join('');
}

function findDshSessionZstd(sessionId, dshSessionsRoot) {
  const root = dshSessionsRoot ?? path.join(os.homedir(), '.dsh', 'sessions');
  if (!fs.existsSync(root)) return null;
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  if (sessionId) {
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === sessionId) {
        const direct = path.join(root, entry.name, 'session.v4.jsonl.zstd');
        if (fs.existsSync(direct)) return direct;
      }
      const nested = path.join(root, entry.name, sessionId, 'session.v4.jsonl.zstd');
      if (fs.existsSync(nested)) return nested;
    }
  }
  // Fallback ONLY when an explicit isolated per-rep dshSessionsRoot is supplied and holds exactly 1 session file
  if (dshSessionsRoot) {
    const found = [];
    const walk = (dir, depth) => {
      if (depth > 3 || found.length > 1) return;
      let kids;
      try { kids = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const k of kids) {
        const p = path.join(dir, k.name);
        if (k.isFile() && k.name === 'session.v4.jsonl.zstd') found.push(p);
        else if (k.isDirectory()) walk(p, depth + 1);
      }
    };
    walk(root, 0);
    if (found.length === 1) return found[0];
  }
  return null;
}

function parseJsonLines(text) {
  const events = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // Skip partial/corrupt lines cleanly.
    }
  }
  return events;
}

function extractResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item === 'string' ? item : (item?.text ?? JSON.stringify(item))))
      .join('\n');
  }
  if (content && typeof content === 'object') return JSON.stringify(content);
  return '';
}

function parseDshV4Events(events, options = {}) {
  const goldFiles = options.goldFiles || [];
  let sessionId = null;
  let cwd = null;
  let model = null;
  let bootBytes = 0;
  let firstTime = null;
  let lastTime = null;
  let finalText = '';

  const stepMap = new Map();
  const callIndex = new Map();

  const ensureStep = (stepNum, time) => {
    const key = Number.isFinite(stepNum) && stepNum > 0 ? stepNum : (stepMap.size + 1);
    if (!stepMap.has(key)) {
      stepMap.set(key, {
        step: key,
        timestamp: time ? new Date(time).toISOString() : null,
        usage: null,
        calls: [],
      });
    }
    const rec = stepMap.get(key);
    if (!rec.timestamp && time) rec.timestamp = new Date(time).toISOString();
    return rec;
  };

  for (const ev of events) {
    if (typeof ev.time === 'number') {
      if (firstTime === null || ev.time < firstTime) firstTime = ev.time;
      if (lastTime === null || ev.time > lastTime) lastTime = ev.time;
    }

    if (ev.type === 'session') {
      sessionId = ev.id || sessionId;
      cwd = ev.cwd || cwd;
      continue;
    }

    if (ev.type === 'request/context') {
      model = ev.data?.model || model;
      continue;
    }

    if (ev.type === 'system/message') {
      const content = ev.data?.message?.content;
      const bytes = getByteLength(content);
      if (bytes > bootBytes) bootBytes = bytes;
      continue;
    }

    if (ev.type === 'assistant/message') {
      const stepNum = ev.data?.step;
      const rec = ensureStep(stepNum, ev.time);
      const u = ev.data?.usage;
      if (u && typeof u === 'object') {
        const uncachedInput = Number(u.inputTokens ?? u.input_tokens ?? 0);
        const cacheRead = Number(u.cacheReadTokens ?? u.cache_read_input_tokens ?? 0);
        const cacheWrite = Number(u.cacheWriteTokens ?? u.cache_creation_input_tokens ?? 0);
        const output = Number(u.outputTokens ?? u.output_tokens ?? 0);
        rec.usage = {
          uncachedInput,
          cacheRead,
          cacheWrite,
          output,
          ctxSize: uncachedInput + cacheRead + cacheWrite,
        };
      }
      const content = ev.data?.message?.content;
      if (Array.isArray(content)) {
        const textParts = content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text);
        if (textParts.length > 0) finalText = textParts.join('\n');
      }
      continue;
    }

    if (ev.type === 'tool/call') {
      const d = ev.data || {};
      const rec = ensureStep(d.step, ev.time);
      const rawTool = d.name || d.tool || 'unknown';
      const args = d.arguments ?? d.input ?? {};
      const cls = classifyToolCall(rawTool, args, cwd, { goldFiles });
      const callRec = {
        callId: d.callId || `${rec.step}:${rec.calls.length}`,
        rawTool,
        primitive: cls.primitive,
        targets: cls.targets,
        tags: cls.tags,
        inputBytes: getByteLength(args),
        resultBytes: 0,
        isError: false,
      };
      rec.calls.push(callRec);
      callIndex.set(callRec.callId, callRec);
      continue;
    }

    if (ev.type === 'tool/result') {
      const d = ev.data || {};
      const callId = d.callId || d.message?.toolCallId;
      const text = extractResultText(d.message?.content ?? d.result);
      const isErr = Boolean(d.isError || d.message?.isError || /^error\b|\[exit code:\s*[1-9]/i.test(text.trim()));
      const callRec = callId ? callIndex.get(callId) : null;
      if (callRec) {
        callRec.resultBytes = getByteLength(text);
        callRec.isError = isErr;
      }
    }
  }

  const steps = [...stepMap.values()].sort((a, b) => a.step - b.step);
  const usageAvailable = steps.some((s) => s.usage !== null);
  const wallSeconds =
    typeof options.wallSeconds === 'number'
      ? options.wallSeconds
      : (firstTime !== null && lastTime !== null && lastTime >= firstTime ? Number(((lastTime - firstTime) / 1000).toFixed(2)) : null);

  return createEmptyIr({
    harness: 'dsh',
    sessionId,
    model,
    cwd,
    usageAvailable,
    bootBytes,
    steps,
    finalText: options.finalText || finalText,
    wallSeconds,
    meta: { source: 'session.v4.jsonl.zstd' },
  });
}

function parseDshStdoutEvents(events, options = {}) {
  const goldFiles = options.goldFiles || [];
  let sessionId = null;
  let cwd = null;
  let finalText = '';
  let currentStep = 0;

  const stepMap = new Map();
  const callIndex = new Map();

  const ensureStep = (stepNum) => {
    const key = Number.isFinite(stepNum) && stepNum > 0 ? stepNum : 1;
    if (!stepMap.has(key)) {
      stepMap.set(key, { step: key, timestamp: null, usage: null, calls: [] });
    }
    return stepMap.get(key);
  };

  for (const ev of events) {
    if (ev.type === 'session') {
      sessionId = ev.sessionId || sessionId;
      cwd = ev.cwd || cwd;
      continue;
    }
    if (ev.type === 'status') {
      if (ev.phase === 'step_start' || ev.phase === 'turn_start') {
        if (typeof ev.step === 'number' && ev.step > 0) currentStep = ev.step;
      }
      continue;
    }
    if (ev.type === 'thinking') {
      currentStep += 1;
      ensureStep(currentStep);
      continue;
    }
    if (ev.type === 'tool_call') {
      if (currentStep === 0) currentStep = 1;
      const rec = ensureStep(currentStep);
      const rawTool = ev.tool || ev.name || 'unknown';
      const args = ev.input ?? ev.arguments ?? {};
      const cls = classifyToolCall(rawTool, args, cwd, { goldFiles });
      const callRec = {
        callId: ev.callId || `${rec.step}:${rec.calls.length}`,
        rawTool,
        primitive: cls.primitive,
        targets: cls.targets,
        tags: cls.tags,
        inputBytes: getByteLength(args),
        resultBytes: 0,
        isError: false,
      };
      rec.calls.push(callRec);
      callIndex.set(callRec.callId, callRec);
      continue;
    }
    if (ev.type === 'tool_result') {
      const callRec = ev.callId ? callIndex.get(ev.callId) : null;
      const text = extractResultText(ev.result);
      if (callRec) {
        callRec.resultBytes = getByteLength(text);
        callRec.isError = ev.status === 'failed' || ev.status === 'error';
      }
      continue;
    }
    if (ev.type === 'text' && typeof ev.text === 'string') {
      finalText = ev.text;
    } else if (ev.type === 'final' && typeof ev.text === 'string') {
      finalText = ev.text;
    }
  }

  const steps = [...stepMap.values()].sort((a, b) => a.step - b.step);
  return createEmptyIr({
    harness: 'dsh',
    sessionId,
    model: null,
    cwd,
    usageAvailable: false,
    bootBytes: 0,
    steps,
    finalText: options.finalText || finalText,
    wallSeconds: typeof options.wallSeconds === 'number' ? options.wallSeconds : null,
    meta: { source: 'stdout.jsonl' },
  });
}

export function parseDshTrace(inputPath, options = {}) {
  const absPath = path.resolve(inputPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`DSH trace not found: ${absPath}`);
  }
  const stat = fs.statSync(absPath);

  if (stat.isFile() && absPath.toLowerCase().endsWith('.zstd')) {
    const raw = decompressMultiFrameZstd(fs.readFileSync(absPath));
    return parseDshV4Events(parseJsonLines(raw), options);
  }

  const runDir = stat.isDirectory() ? absPath : path.dirname(absPath);
  const stdoutPath = stat.isFile() ? absPath : path.join(runDir, 'stdout.jsonl');
  const resultPath = path.join(runDir, 'result.json');

  let wallSeconds = options.wallSeconds;
  let finalText = options.finalText;
  let resultSessionId = null;

  if (fs.existsSync(resultPath)) {
    try {
      const res = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
      resultSessionId = res.sessionId || null;
      if (wallSeconds === undefined && typeof res.timings?.exit === 'number') {
        wallSeconds = Number((res.timings.exit / 1000).toFixed(2));
      }
      if (!finalText && typeof res.text === 'string') finalText = res.text;
    } catch {
      // Ignore malformed result.json
    }
  }

  let stdoutEvents = [];
  let stdoutSessionId = null;
  if (fs.existsSync(stdoutPath)) {
    stdoutEvents = parseJsonLines(fs.readFileSync(stdoutPath, 'utf8'));
    const sessEv = stdoutEvents.find((e) => e.type === 'session');
    stdoutSessionId = sessEv?.sessionId || null;
  }

  const sessionId = stdoutSessionId || resultSessionId;
  const zstdPath = findDshSessionZstd(sessionId, options.dshSessionsRoot);
  if (zstdPath) {
    const raw = decompressMultiFrameZstd(fs.readFileSync(zstdPath));
    const ir = parseDshV4Events(parseJsonLines(raw), {
      ...options,
      wallSeconds,
      finalText,
    });
    ir.meta.stdoutFallbackAvailable = stdoutEvents.length > 0;
    ir.meta.zstdPath = zstdPath;
    return ir;
  }

  if (stdoutEvents.length > 0) {
    return parseDshStdoutEvents(stdoutEvents, {
      ...options,
      wallSeconds,
      finalText,
    });
  }

  throw new Error(`No readable DSH trace found at ${absPath}`);
}
