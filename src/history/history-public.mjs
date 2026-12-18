import { prepareResiduePayload } from '../capture/residue-schema.mjs';
const REDACTED = '[REDACTED]';
const MAX_DEPTH = 32;
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);
const META_TYPES = new Set(['reasoning', 'thinking', 'private', 'system']);
const BLOCKED_ROLES = new Set(['system', 'developer']);
const TOOL_RESULT_STATUSES = new Set(['cancelled', 'canceled', 'error', 'failed', 'success', 'completed']);
const PROJECT_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
const looksRedacted = (v) => /^(?:\[REDACTED(?::[^\]]*)?\]|<redacted>|REDACTED|\*{3,})$/i.test(String(v).trim());
const isSensitiveKey = (key) => {
  const k = normKey(key);
  return !!k && (k.includes('token') || k.includes('password') || k.includes('passphrase') || ['passwd', 'pwd', 'pass'].includes(k) || k.includes('authorization') || k === 'auth' || k === 'bearer' || k.includes('apikey') || k.includes('secret') || k.includes('credential') || k.includes('cookie') || k.includes('privatekey') || k.includes('accesskey'));
};
const isMetaKey = (key) => {
  const k = normKey(key);
  return !!k && (k.startsWith('system') || k.includes('reasoning') || k.includes('thinking') || k.includes('thought') || k === 'cot' || k.includes('chainofthought') || k === 'analysis' || k.startsWith('private') || k.includes('replaystate'));
};
const isMetaType = (type) => {
  if (typeof type !== 'string') return false;
  const k = normKey(type);
  return !!k && (META_TYPES.has(k) || k.includes('reasoning') || k.includes('thinking') || k.includes('thought') || k === 'cot' || k.includes('chainofthought') || k === 'analysis' || k.startsWith('private') || k.startsWith('system'));
};
const normalizeToolStatus = (status) => {
  if (typeof status !== 'string') return undefined;
  const normalized = status.trim().toLowerCase();
  return TOOL_RESULT_STATUSES.has(normalized) ? normalized : undefined;
};
const KV_RE = /([\x22']?)(token|password|passwd|pwd|passphrase|authorization|api[_-]?key|x[_-]?api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|client[_-]?secret|secret|credentials?|cookie|private[_-]?key|reasoning|thinking|system|private)\1(\s*[:=]\s*)(\[REDACTED(?::[^\]]*)?\]|\x22(?:\\.|[^\x22\\])*\x22|'(?:\\.|[^'\\])*'|\x22[^\x22\n]*|'[^'\n]*|(?:Bearer|Basic)\s+(?:\[REDACTED(?::[^\]]*)?\]|[A-Za-z0-9._~+/=-]{4,})|[^\s,;&\}\]\x22']+)/gi;
const redactKv = (match, q, key, sep, raw) => {
  const quote = raw[0] === '\x22' || raw[0] === '\x27' ? raw[0] : '';
  const closed = !!quote && raw.length > 1 && raw.endsWith(quote);
  const inner = quote ? raw.slice(1, closed ? -1 : undefined) : raw;
  if (looksRedacted(inner) || looksRedacted(inner.replace(/^(?:Bearer|Basic)\s+/i, ''))) return match;
  return q + key + q + sep + (quote ? quote + REDACTED + (closed ? quote : '') : REDACTED);
};
const cleanText = (value) => {
  const prepared = prepareResiduePayload(String(value), { maxPayloadBytes: Number.MAX_SAFE_INTEGER });
  const out = typeof prepared?.value === 'string' ? prepared.value : String(value);
  return out.replace(KV_RE, redactKv).replace(/\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{4,})/gi, (m, s, t) => (looksRedacted(t) ? m : s + ' ' + REDACTED));
};
const sameJson = (a, b) => {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
};
const isJsonContainerText = (value) => {
  const t = String(value).trim();
  return t.length >= 2 && ((t[0] === '{' && t.endsWith('}')) || (t[0] === '[' && t.endsWith(']')) || (t[0] === '"' && t.endsWith('"')));
};
const sanitizeDeep = (value, depth = 0, seen = new WeakSet()) => {
  if (depth > MAX_DEPTH) return REDACTED;
  if (value === null) return null;
  const t = typeof value;
  if (t === 'string') return sanitizeJsonString(value, depth, seen);
  if (t === 'number' || t === 'boolean') return value;
  if (t !== 'object') return undefined;
  if (isObject(value) && isMetaType(value.type)) return undefined;
  if (isObject(value) && typeof value.role === 'string' && BLOCKED_ROLES.has(normKey(value.role))) return undefined;
  if (seen.has(value)) return REDACTED;
  seen.add(value);
  const out = Array.isArray(value) ? [] : {};
  if (Array.isArray(value)) {
    for (const item of value) {
      const clean = sanitizeDeep(item, depth + 1, seen);
      if (clean !== undefined) out.push(clean);
    }
  } else for (const [key, item] of Object.entries(value)) {
    if (DANGEROUS.has(key)) continue;
    if (isSensitiveKey(key)) out[key] = REDACTED;
    else if (isMetaKey(key)) continue;
    else {
      const clean = sanitizeDeep(item, depth + 1, seen);
      if (clean !== undefined) out[key] = clean;
    }
  }
  seen.delete(value);
  return out;
};
const sanitizeJsonString = (value, depth = 0, seen = new WeakSet()) => {
  if (depth > MAX_DEPTH) return REDACTED;
  const text = String(value), trim = text.trim();
  if (trim.length >= 2 && ((trim[0] === '{' && trim.endsWith('}')) || (trim[0] === '[' && trim.endsWith(']')))) {
    try {
      const parsed = JSON.parse(trim);
      if (parsed !== null && typeof parsed === 'object') {
        const clean = sanitizeDeep(parsed, depth, seen);
        if (clean === undefined) return '';
        if (sameJson(parsed, clean)) return text;
        return JSON.stringify(clean);
      }
    } catch {}
  } else if (trim.length >= 2 && trim[0] === '"' && trim.endsWith('"')) {
    try {
      const parsed = JSON.parse(trim);
      if (typeof parsed === 'string' && isJsonContainerText(parsed)) {
        const clean = sanitizeJsonString(parsed, depth + 1, seen);
        if (clean === parsed) return text;
        return JSON.stringify(clean);
      }
    } catch {}
  }
  return cleanText(text);
};
const sanitizeToolString = (value) => sanitizeJsonString(value, 0, new WeakSet());
const sanitizeToolValue = (value) => {
  if (value === undefined || value === null) return value;
  return typeof value === 'string' ? sanitizeToolString(value) : typeof value === 'object' ? sanitizeDeep(value) : typeof value === 'number' || typeof value === 'boolean' ? value : undefined;
};
const normalizeContent = (content, forceArray, sanitize) => {
  if (typeof content === 'string') {
    const text = sanitize(content);
    return forceArray ? [{ type: 'text', text }] : text;
  }
  if (Array.isArray(content)) {
    const out = [];
    for (const part of content) {
      if (typeof part === 'string') out.push({ type: 'text', text: sanitize(part) });
      else if (isObject(part) && part.type === 'text' && typeof part.text === 'string') out.push({ type: 'text', text: sanitize(part.text) });
    }
    return out;
  }
  if (isObject(content) && content.type === 'text' && typeof content.text === 'string') return [{ type: 'text', text: sanitize(content.text) }];
  return forceArray ? [] : null;
};
const toId = (v) => (typeof v === 'string' && v ? cleanText(v) : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined);
const addAgentId = (payload, out) => {
  const id = toId(payload.agent_id);
  if (id !== undefined) out.agent_id = id;
  return out;
};
function handleDshUser(p) {
  const source = isObject(p.source) ? p.source : null;
  if (!source || source.kind !== 'user') return {};
  if (p.role !== undefined && p.role !== 'user') return {};
  return { source: { kind: 'user' }, role: 'user', content: normalizeContent(p.content, true, cleanText) };
}
function handleDshAssistant(p) {
  const msg = isObject(p.message) ? p.message : null;
  if (!msg || (msg.role !== undefined && msg.role !== null && msg.role !== 'assistant')) return {};
  const content = normalizeContent(msg.content, false, cleanText);
  return content === null ? {} : { message: { content } };
}
function handleDshToolCall(p) {
  const out = {}, callId = toId(p.callId);
  if (callId !== undefined) out.callId = callId;
  if (typeof p.name === 'string') out.name = cleanText(p.name);
  const raw = p.arguments;
  if (raw === undefined) return out;
  if (typeof raw === 'string') out.arguments = sanitizeToolString(raw);
  else if (raw === null) out.arguments = '';
  else if (typeof raw === 'object') { const clean = sanitizeDeep(raw); out.arguments = clean === undefined ? '' : JSON.stringify(clean); } else out.arguments = cleanText(String(raw));
  return out;
}
function handleDshToolResult(p) {
  const out = {}, msg = isObject(p.message) ? p.message : null, meta = isObject(p.meta) ? p.meta : null;
  if (msg) {
    const m = {}, id = toId(msg.toolCallId), sourceId = isObject(msg.source) ? toId(msg.source.callId) : undefined;
    if (id !== undefined) m.toolCallId = id;
    if (sourceId !== undefined) m.source = { callId: sourceId };
    const content = normalizeContent(msg.content, false, sanitizeToolString);
    if (content !== null) m.content = content;
    if (typeof msg.isError === 'boolean') m.isError = msg.isError;
    const status = normalizeToolStatus(msg.status);
    if (status !== undefined) m.status = status;
    if ((status === 'cancelled' || status === 'canceled') && m.isError === false) m.isError = true;
    if (Object.keys(m).length) out.message = m;
  }
  const metaId = meta ? toId(meta.callId) : undefined;
  if (metaId !== undefined) out.meta = { callId: metaId };
  return out;
}
const handleCodexPrompt = (p) => addAgentId(p, typeof p.prompt === 'string' ? { prompt: cleanText(p.prompt) } : {});
const handleCodexStop = (p) => addAgentId(p, typeof p.last_assistant_message === 'string' ? { last_assistant_message: cleanText(p.last_assistant_message) } : {});
const handleCodexTool = (p) => {
  const out = {}, id = toId(p.tool_use_id);
  if (id !== undefined) out.tool_use_id = id;
  if (typeof p.tool_name === 'string') out.tool_name = cleanText(p.tool_name);
  for (const field of ['tool_input', 'tool_response', 'error']) {
    if (p[field] === undefined) continue;
    const value = sanitizeToolValue(p[field]);
    if (value !== undefined) out[field] = value;
  }
  return addAgentId(p, out);
};
const handleCodexAgent = (p) => {
  const id = toId(p.agent_id);
  return id === undefined ? {} : { agent_id: id };
};
function handleAntigravitySessionStart(p) {
  if (typeof p.modelName !== 'string' || p.modelName.length === 0) return {};
  const modelName = cleanText(p.modelName);
  return modelName ? { modelName } : {};
}
function handleAntigravityPreInvocation(p) {
  const out = {};
  if (Number.isInteger(p.invocationNum)) out.invocationNum = p.invocationNum;
  if (Number.isInteger(p.initialNumSteps)) out.initialNumSteps = p.initialNumSteps;
  if (out.invocationNum === 0 && typeof p.lastUserInput === 'string') out.lastUserInput = cleanText(p.lastUserInput);
  return out;
}
function handleAntigravityPreToolUse(p) {
  const out = {};
  if (Number.isInteger(p.stepIdx)) out.stepIdx = p.stepIdx;
  if (isObject(p.toolCall)) {
    const tc = p.toolCall, call = {}, id = toId(tc.id);
    if (id !== undefined) call.id = id;
    if (typeof tc.name === 'string') call.name = cleanText(tc.name);
    if (tc.args !== undefined) {
      const args = sanitizeToolValue(tc.args);
      if (args !== undefined) call.args = args;
    }
    if (Object.keys(call).length > 0) out.toolCall = call;
  }
  return out;
}
function handleAntigravityPostToolUse(p) {
  const out = {};
  if (Number.isInteger(p.stepIdx)) out.stepIdx = p.stepIdx;
  if (isObject(p.toolCall)) {
    const tc = p.toolCall, call = {}, id = toId(tc.id);
    if (id !== undefined) call.id = id;
    if (typeof tc.name === 'string') call.name = cleanText(tc.name);
    if (Object.keys(call).length > 0) out.toolCall = call;
  }
  if (p.error !== undefined && p.error !== null && p.error !== '') {
    const err = sanitizeToolValue(p.error);
    if (err !== undefined && err !== null && err !== '') out.error = err;
  }
  const rawResponse = p.toolResponse !== undefined ? p.toolResponse : p.tool_response;
  if (rawResponse !== undefined && rawResponse !== null && rawResponse !== '') {
    const resp = sanitizeToolValue(rawResponse);
    if (resp !== undefined && resp !== null && resp !== '') out.toolResponse = resp;
  }
  return out;
}
function handleAntigravityPostInvocation(p) {
  const out = {};
  if (Number.isInteger(p.invocationNum)) out.invocationNum = p.invocationNum;
  if (Number.isInteger(p.initialNumSteps)) out.initialNumSteps = p.initialNumSteps;
  return out;
}
function handleAntigravityStop(p) {
  const out = {};
  if (Number.isInteger(p.executionNum)) out.executionNum = p.executionNum;
  if (typeof p.terminationReason === 'string' && p.terminationReason.length > 0) {
    const reason = cleanText(p.terminationReason);
    if (reason) out.terminationReason = reason;
  }
  if (p.error !== undefined && p.error !== null && p.error !== '') {
    const err = sanitizeToolValue(p.error);
    if (err !== undefined && err !== null && err !== '') out.error = err;
  }
  if (typeof p.fullyIdle === 'boolean') out.fullyIdle = p.fullyIdle;
  if (typeof p.continuationActive === 'boolean') out.continuationActive = p.continuationActive;
  return out;
}
const DSH_EVENTS = { 'user/message': handleDshUser, 'assistant/message': handleDshAssistant, 'tool/call': handleDshToolCall, 'tool/result': handleDshToolResult };
const CODEX_EVENTS = { UserPromptSubmit: handleCodexPrompt, Stop: handleCodexStop, PreToolUse: handleCodexTool, PostToolUse: handleCodexTool, PostToolUseFailure: handleCodexTool, SubagentStart: handleCodexAgent, SubagentStop: handleCodexAgent };
const ANTIGRAVITY_EVENTS = { SessionStart: handleAntigravitySessionStart, PreInvocation: handleAntigravityPreInvocation, PreToolUse: handleAntigravityPreToolUse, PostToolUse: handleAntigravityPostToolUse, PostInvocation: handleAntigravityPostInvocation, Stop: handleAntigravityStop };
function addAgentType(payload, out) {
  if (typeof payload.agent_type === 'string' && payload.agent_type.length > 0) out.agent_type = cleanText(payload.agent_type);
  return out;
}
function handleClaudeSessionStart(p) {
  const out = {};
  if (typeof p.source === 'string' && p.source.length > 0) out.source = cleanText(p.source);
  if (typeof p.model === 'string' && p.model.length > 0) out.model = cleanText(p.model);
  return out;
}
const handleClaudePrompt = (p) => addAgentId(p, typeof p.prompt === 'string' ? { prompt: cleanText(p.prompt) } : {});
function handleClaudeTool(p) {
  const out = {}, id = toId(p.tool_use_id);
  if (id !== undefined) out.tool_use_id = id;
  if (typeof p.tool_name === 'string' && p.tool_name.length > 0) out.tool_name = cleanText(p.tool_name);
  for (const field of ['tool_input', 'tool_response', 'error']) {
    if (p[field] === undefined) continue;
    const value = sanitizeToolValue(p[field]);
    if (value !== undefined) out[field] = value;
  }
  if (typeof p.is_interrupt === 'boolean') out.is_interrupt = p.is_interrupt;
  return addAgentType(p, addAgentId(p, out));
}
function handleClaudeStop(p) {
  const out = {};
  if (typeof p.last_assistant_message === 'string') out.last_assistant_message = cleanText(p.last_assistant_message);
  if (typeof p.stop_hook_active === 'boolean') out.stop_hook_active = p.stop_hook_active;
  return addAgentId(p, out);
}
const handleClaudeSubagentStart = (p) => addAgentType(p, addAgentId(p, {}));
function handleClaudeSubagentStop(p) {
  const out = addAgentType(p, addAgentId(p, {}));
  if (typeof p.last_assistant_message === 'string') out.last_assistant_message = cleanText(p.last_assistant_message);
  if (typeof p.stop_hook_active === 'boolean') out.stop_hook_active = p.stop_hook_active;
  return out;
}
function handleClaudeLifecycle(p) {
  const out = {};
  if (typeof p.trigger === 'string' && p.trigger.length > 0) out.trigger = cleanText(p.trigger);
  if (typeof p.reason === 'string' && p.reason.length > 0) out.reason = cleanText(p.reason);
  return out;
}
const CLAUDE_EVENTS = {
  SessionStart: handleClaudeSessionStart,
  UserPromptSubmit: handleClaudePrompt,
  PreToolUse: handleClaudeTool,
  PostToolUse: handleClaudeTool,
  PostToolUseFailure: handleClaudeTool,
  Stop: handleClaudeStop,
  SubagentStart: handleClaudeSubagentStart,
  SubagentStop: handleClaudeSubagentStop,
  PreCompact: handleClaudeLifecycle,
  PostCompact: handleClaudeLifecycle,
  SessionEnd: handleClaudeLifecycle,
};
export function publicPayload(host, event_type, payload) {
  if (!isObject(payload)) return {};
  const h = typeof host === 'string' ? host.trim().toLowerCase() : '';
  const ev = typeof event_type === 'string' ? event_type.trim() : '';
  const table = h === 'dsh' ? DSH_EVENTS : h === 'codex' ? CODEX_EVENTS : h === 'antigravity' ? ANTIGRAVITY_EVENTS : h === 'claude' ? CLAUDE_EVENTS : null;
  return table && ev && Object.hasOwn(table, ev) ? table[ev](payload) : {};
}
export function captureAllowed(project, env) {
  if (typeof project !== 'string' || !PROJECT_RE.test(project)) return false;
  const raw = env === undefined || env === null ? process.env.LAVATORY_CAPTURE_PROJECTS : typeof env === 'string' ? env : isObject(env) ? env.LAVATORY_CAPTURE_PROJECTS : undefined;
  if (typeof raw !== 'string') return false;
  const entries = raw.split(',').map((entry) => entry.trim());
  return entries.every((entry) => PROJECT_RE.test(entry)) && entries.includes(project);
}
