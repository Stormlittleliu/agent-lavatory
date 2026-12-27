import fs from 'node:fs';
import path from 'node:path';
import {
  classifyToolCall,
  createEmptyIr,
  getByteLength,
} from '../lib/ir.mjs';

function extractContentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item?.type === 'text' && typeof item.text === 'string') return item.text;
        return JSON.stringify(item);
      })
      .join('\n');
  }
  if (content && typeof content === 'object') return JSON.stringify(content);
  return '';
}

export function parseClaudeTrace(filePath, options = {}) {
  const absPath = path.resolve(filePath);
  const raw = fs.readFileSync(absPath, 'utf8');
  const goldFiles = options.goldFiles || [];

  let sessionId = null;
  let cwd = null;
  let model = null;
  let bootBytes = 0;
  let wallSeconds = null;
  let finalText = '';

  const stepOrder = [];
  const messageMap = new Map();
  const callIndex = new Map();
  let anonCounter = 0;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (ev.sessionId && !sessionId) sessionId = ev.sessionId;
    if (ev.cwd && !cwd) cwd = ev.cwd;

    if (ev.type === 'api-request-shape' && ev.shape) {
      const bytes = getByteLength(ev.shape.system ?? ev.shape);
      if (bytes > bootBytes) bootBytes = bytes;
      continue;
    }

    if (ev.type === 'cost-state' && typeof ev.totalDuration === 'number') {
      wallSeconds = Number((ev.totalDuration / 1000).toFixed(2));
      continue;
    }

    if (ev.type === 'assistant' && ev.message) {
      const msg = ev.message;
      if (msg.model && !model) model = msg.model;
      const msgId = msg.id || ev.requestRef || `anon-${++anonCounter}`;

      if (!messageMap.has(msgId)) {
        const stepRec = {
          step: stepOrder.length + 1,
          timestamp: ev.timestamp || null,
          usage: null,
          calls: [],
          _seenToolIds: new Set(),
        };
        messageMap.set(msgId, stepRec);
        stepOrder.push(stepRec);
      }

      const stepRec = messageMap.get(msgId);
      // Record usage ONLY ONCE per message.id (Claude Code splits thinking/tool_use/text across lines).
      if (!stepRec.usage && msg.usage && typeof msg.usage === 'object') {
        const u = msg.usage;
        const uncachedInput = Number(u.input_tokens ?? 0);
        const cacheRead = Number(u.cache_read_input_tokens ?? 0);
        const cacheWrite = Number(u.cache_creation_input_tokens ?? 0);
        const output = Number(u.output_tokens ?? 0);
        stepRec.usage = {
          uncachedInput,
          cacheRead,
          cacheWrite,
          output,
          ctxSize: uncachedInput + cacheRead + cacheWrite,
        };
      }

      const content = Array.isArray(msg.content) ? msg.content : [];
      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'tool_use') {
          const callId = block.id || `${msgId}:${stepRec.calls.length}`;
          if (stepRec._seenToolIds.has(callId)) continue;
          stepRec._seenToolIds.add(callId);
          const rawTool = block.name || 'unknown';
          const args = block.input ?? {};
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
        } else if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          finalText = block.text;
        }
      }
      continue;
    }

    if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
      for (const block of ev.message.content) {
        if (block?.type === 'tool_result' && block.tool_use_id) {
          const callRec = callIndex.get(block.tool_use_id);
          if (callRec) {
            callRec.resultBytes = getByteLength(extractContentText(block.content));
            callRec.isError = Boolean(block.is_error);
          }
        }
      }
    }
  }

  const steps = stepOrder.map(({ _seenToolIds, ...rest }) => rest);
  const usageAvailable = steps.some((s) => s.usage !== null);

  return createEmptyIr({
    harness: 'claude',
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
