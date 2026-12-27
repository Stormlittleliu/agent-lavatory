import fs from 'node:fs';
import path from 'node:path';
import {
  classifyToolCall,
  createEmptyIr,
  getByteLength,
} from '../lib/ir.mjs';

function extractOutputText(output) {
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) {
    return output
      .map((item) => (typeof item === 'string' ? item : (item?.text ?? JSON.stringify(item))))
      .join('\n');
  }
  if (output && typeof output === 'object') return JSON.stringify(output);
  return '';
}

export function parseCodexTrace(filePath, options = {}) {
  const absPath = path.resolve(filePath);
  const raw = fs.readFileSync(absPath, 'utf8');
  const goldFiles = options.goldFiles || [];

  let sessionId = null;
  let cwd = null;
  let model = null;
  let bootBytes = 0;
  let finalText = '';
  let firstTs = null;
  let lastTs = null;

  const steps = [];
  const seenResponseIds = new Set();
  const callIndex = new Map();
  let pendingStep = null;

  const flushPending = (timestamp) => {
    if (!pendingStep) {
      pendingStep = {
        step: steps.length + 1,
        timestamp: timestamp || null,
        usage: null,
        calls: [],
      };
    }
    return pendingStep;
  };

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (ev.timestamp) {
      const ms = Date.parse(ev.timestamp);
      if (Number.isFinite(ms)) {
        if (firstTs === null || ms < firstTs) firstTs = ms;
        if (lastTs === null || ms > lastTs) lastTs = ms;
      }
    }

    const p = ev.payload;
    if (ev.type === 'session_meta' && p) {
      sessionId = p.session_id || p.id || sessionId;
      cwd = p.cwd || cwd;
      continue;
    }

    if (ev.type === 'turn_context' && p) {
      cwd = p.cwd || cwd;
      continue;
    }

    if (ev.type === 'event_msg' && p?.type === 'thread_settings_applied') {
      model = p.thread_settings?.model || model;
      continue;
    }

    if (ev.type === 'response_item' && p) {
      if (p.type === 'message' && (p.role === 'developer' || p.role === 'system')) {
        const bytes = getByteLength(p.content);
        if (bytes > bootBytes) bootBytes = bytes;
        continue;
      }

      if (p.type === 'message' && p.role === 'assistant') {
        const text = extractOutputText(p.content);
        if (text.trim()) finalText = text;
        continue;
      }

      if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        const stepRec = flushPending(ev.timestamp);
        const callId = p.call_id || p.id || `${stepRec.step}:${stepRec.calls.length}`;
        const rawTool = p.name || p.type;
        const args = p.arguments ?? p.input ?? {};
        const cls = classifyToolCall(rawTool, args, cwd, { goldFiles });
        const callRec = {
          callId,
          rawTool,
          primitive: cls.primitive,
          targets: cls.targets,
          tags: cls.tags,
          inputBytes: getByteLength(args),
          resultBytes: 0,
          isError: false,
        };
        stepRec.calls.push(callRec);
        callIndex.set(callId, callRec);
        continue;
      }

      if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        const callRec = p.call_id ? callIndex.get(p.call_id) : null;
        if (callRec) {
          const text = extractOutputText(p.output);
          callRec.resultBytes = getByteLength(text);
          callRec.isError = /\b(?:error|failed|exception)\b/i.test(text.slice(0, 200)) && /exit code\s+[1-9]|traceback/i.test(text);
        }
        continue;
      }
    }

    if (ev.type === 'token_usage_record' && p?.usage) {
      const respId = p.response_id || `${ev.ordinal ?? steps.length}`;
      if (seenResponseIds.has(respId)) continue;
      seenResponseIds.add(respId);
      if (p.model && !model) model = p.model;

      const u = p.usage;
      const inputInclusive = Number(u.input_tokens ?? 0);
      const cacheRead = Number(u.cached_input_tokens ?? 0);
      const cacheWrite = Number(u.cache_write_input_tokens ?? 0);
      const uncachedInput = Math.max(0, inputInclusive - cacheRead - cacheWrite);
      const output = Number(u.output_tokens ?? 0);

      const stepRec = flushPending(ev.timestamp);
      stepRec.usage = {
        uncachedInput,
        cacheRead,
        cacheWrite,
        output,
        ctxSize: inputInclusive > 0 ? inputInclusive : (uncachedInput + cacheRead + cacheWrite),
      };
      steps.push(stepRec);
      pendingStep = null;
    }
  }

  if (pendingStep && pendingStep.calls.length > 0) {
    steps.push(pendingStep);
  }

  const usageAvailable = steps.some((s) => s.usage !== null);
  const wallSeconds =
    firstTs !== null && lastTs !== null && lastTs >= firstTs
      ? Number(((lastTs - firstTs) / 1000).toFixed(2))
      : null;

  return createEmptyIr({
    harness: 'codex',
    sessionId,
    model,
    cwd,
    usageAvailable,
    bootBytes,
    steps,
    finalText,
    wallSeconds,
    meta: { source: path.basename(absPath) },
  });
}
