import { publicPayload } from './history-public.mjs';
function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function stable(v, seen = new Set()) {
  if (v === null) return 'null';
  const t = typeof v;
  if (t === 'undefined') return 'undefined';
  if (t === 'string') return JSON.stringify(v);
  if (t === 'number') return Number.isFinite(v) ? JSON.stringify(v) : String(v);
  if (t === 'boolean') return v ? 'true' : 'false';
  if (t === 'bigint') return JSON.stringify(v.toString());
  if (t === 'function' || t === 'symbol') return String(v);
  if (seen.has(v)) return '[Circular]';
  seen.add(v);
  const out = Array.isArray(v) ? '[' + v.map((x) => stable(x, seen)).join(',') + ']' : '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k], seen)).join(',') + '}';
  seen.delete(v);
  return out;
}
function isTrunc(o) { return isObj(o) && (o.__lavatory_truncated__ === true || o.truncated === true || o.truncated === 1 || o.__truncated === true || o._truncated === true || o.payload_truncated === true || o.payloadTruncated === true || o.is_truncated === true || o.isTruncated === true); }
function isTruncRow(row, safe) { return isTrunc(row) || isTrunc(safe) || isTrunc(row.payload); }
function matches(type, expected) { return typeof type === 'string' && (type === expected || type.endsWith('/' + expected) || type.endsWith('.' + expected) || type.endsWith(':' + expected)); }
function normStatus(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['success', 'succeeded', 'ok', 'completed', 'complete', 'done', 'passed'].includes(t)) return 'success';
  if (['error', 'failed', 'failure', 'errored'].includes(t)) return 'error';
  if (['cancelled', 'canceled', 'cancel', 'aborted', 'abort', 'interrupted', 'interrupt', 'cancelled_by_user', 'canceled_by_user', 'aborted_by_user'].includes(t)) return 'cancelled';
  if (['unknown', 'pending', 'running', 'in_progress', 'queued'].includes(t)) return 'unknown';
  return null;
}
function cancelText(v) {
  if (typeof v !== 'string') return false;
  const zeroStripped = v
    .toLowerCase()
    .replace(/[._!-]+/g, ' ')
    .replace(/(?:^|[^0-9.])(?:cancel(?:l?ed)?|abort(?:ed)?|interrupt(?:ed)?)\s*[:=]?\s*0+(?=$|[^0-9])/g, ' ')
    .replace(/(?:^|[\s,;(\[])0+\s+(?:cancel(?:l?ed)?|abort(?:ed)?|interrupt(?:ed)?)(?=$|[^a-z0-9])/g, ' ');
  const t = zeroStripped.trim();
  return /(^| )(cancel(?:led|ed)?|abort(?:ed)?|interrupt(?:ed)?)( |$)/.test(t);
}
function cancelSignal(v, depth = 0) {
  if (depth > 3 || v === null || v === undefined) return false;
  if (typeof v === 'string') return cancelText(v);
  if (!isObj(v)) return false;
  if (v.cancelled === true || v.canceled === true || v.aborted === true || v.interrupted === true || v.cancel === true || v.isInterrupt === true || v.is_interrupt === true || v.is_cancelled === true || v.isCanceled === true) return true;
  if (typeof v.name === 'string' && /^(aborterror|cancelederror|cancellederror)$/i.test(v.name)) return true;
  if (typeof v.code === 'string' && /^(ABORT_ERR|ECANCELED|ERR_CANCELED)$/i.test(v.code)) return true;
  for (const k of ['status', 'state', 'reason', 'stop_reason', 'stopReason', 'finish_reason', 'finishReason']) if (typeof v[k] === 'string' && (normStatus(v[k]) === 'cancelled' || /(cancel|abort|interrupt)/i.test(v[k]))) return true;
  for (const k of ['error', 'tool_response', 'toolResponse', 'message', 'meta', 'data']) if (k in v && cancelSignal(v[k], depth + 1)) return true;
  return false;
}
function normId(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.length > 0 ? v : null;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'bigint') return v.toString();
  return null;
}
function normTurn(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return v;
  return null;
}
function normName(v) {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  return null;
}
function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    let out = '';
    for (const p of content) {
      if (typeof p === 'string') out += p;
      else if (isObj(p) && p.type === 'text' && typeof p.text === 'string') out += p.text;
    }
    return out;
  }
  if (isObj(content) && content.type === 'text' && typeof content.text === 'string') return content.text;
  return '';
}
function valueText(v) {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  try { return JSON.stringify(v); } catch { return String(v); }
}
function fieldText(v) {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) {
    if (v.length === 0) return '';
    if (v.some((p) => isObj(p) && p.type === 'text')) return textOf(v);
  }
  return valueText(v);
}
function assocOf(row, safe) {
  const msg = isObj(safe.message) ? safe.message : null;
  const boxes = [row, safe, msg].filter(isObj);
  const turns = new Set();
  const addTurn = (v) => { const t = normTurn(v); if (t !== null) turns.add(t); };
  for (const b of boxes) {
    addTurn(b.turn);
    if (b !== row) { addTurn(b.turn_id); addTurn(b.turnId); addTurn(b.turn_index); addTurn(b.turnIndex); }
  }
  const ids = (...keys) => {
    const s = new Set();
    for (const b of boxes) for (const k of keys) { const id = normId(b[k]); if (id !== null) s.add(id); }
    return s;
  };
  return { turn: turns, agent_id: ids('agent_id', 'agentId'), agent_path: ids('agent_path', 'agentPath'), parent_session_id: ids('parent_session_id', 'parentSessionId') };
}
function assocConflict(a, b) {
  for (const k of ['turn', 'agent_id', 'agent_path', 'parent_session_id']) {
    const x = a[k], y = b[k];
    if (x.size > 1 || y.size > 1) return true;
    if (x.size === 1 && y.size === 1 && x.values().next().value !== y.values().next().value) return true;
  }
  return false;
}
function callStatus(safe) {
  if (cancelSignal(safe)) return 'cancelled';
  if (safe.isError === true || safe.is_error === true) return 'error';
  const st = normStatus(safe.status) || normStatus(safe.state);
  return st === 'cancelled' ? 'cancelled' : st === 'error' ? 'error' : st === 'success' ? 'success' : null;
}
function combinedStatus(callSt, results) {
  if (callSt === 'cancelled') return 'cancelled';
  if (callSt === 'error' || results.some((r) => r.status === 'error')) return 'error';
  if (results.some((r) => r.status === 'cancelled')) return 'cancelled';
  if (results.length > 0 && results.every((r) => r.status === 'success')) return 'success';
  return 'unknown';
}
function dshResultStatus(safe) {
  const msg = isObj(safe.message) ? safe.message : null;
  const meta = isObj(safe.meta) ? safe.meta : null;
  if (cancelSignal(safe)) return 'cancelled';
  const sts = [normStatus(safe.status), msg ? normStatus(msg.status) : null, meta ? normStatus(meta.status) : null];
  if (sts.includes('cancelled')) return 'cancelled';
  if (sts.includes('error')) return 'error';
  const isErr = msg && typeof msg.isError === 'boolean' ? msg.isError : (typeof safe.isError === 'boolean' ? safe.isError : (typeof safe.is_error === 'boolean' ? safe.is_error : undefined));
  if (isErr === true) return 'error';
  if ((safe.error !== undefined && safe.error !== null && safe.error !== '') || (msg && msg.error !== undefined && msg.error !== null && msg.error !== '')) return 'error';
  if (sts.includes('success')) return 'success';
  if (sts.includes('unknown')) return 'unknown';
  if (isErr === false) return 'success';
  return 'unknown';
}
function codexResultStatus(type, safe) {
  if (cancelSignal(safe)) return 'cancelled';
  const tr = safe.tool_response !== undefined ? safe.tool_response : safe.toolResponse;
  if (isObj(tr)) {
    if (tr.isError === true || tr.is_error === true) return 'error';
    if (tr.error !== undefined && tr.error !== null && tr.error !== '') return 'error';
    const code = tr.exit_code !== undefined ? tr.exit_code : tr.exitCode;
    if (code !== undefined && code !== null && code !== '' && code !== 0 && code !== '0') return 'error';
  }
  const explicit = normStatus(safe.status) || normStatus(safe.state);
  if (explicit === 'error') return 'error';
  if (matches(type, 'PostToolUseFailure')) return 'error';
  if (safe.isError === true || safe.is_error === true || (safe.error !== undefined && safe.error !== null && safe.error !== '')) return 'error';
  if (explicit === 'success') return 'success';
  if (explicit) return explicit;
  if (matches(type, 'PostToolUse')) return 'success';
  return 'unknown';
}
function firstTurn(items) { for (const x of items) if (x.turn !== null && x.turn !== undefined) return x.turn; return null; }
function rowIdentity(e) {
  const r = e.row;
  return stable({ event_type: r.event_type, turn: r.turn === undefined ? null : r.turn, step: r.step === undefined ? null : r.step, payload: r.payload === undefined ? null : r.payload, parent_session_id: r.parent_session_id ?? r.parentSessionId ?? null, agent_id: r.agent_id ?? r.agentId ?? null, agent_path: r.agent_path ?? r.agentPath ?? null, truncated: e.trunc });
}
export function projectSession(events) {
  if (!Array.isArray(events) || events.length === 0) throw new TypeError('projectSession requires a non-empty array of events');
  let identity = null, outOfOrder = false, previousSeq = null;
  const entries = [];
  for (let i = 0; i < events.length; i += 1) {
    const row = events[i];
    if (!isObj(row)) throw new TypeError('event at index ' + i + ' must be an object');
    if (typeof row.project !== 'string' || row.project.length === 0 || typeof row.host !== 'string' || row.host.length === 0 || typeof row.session_id !== 'string' || row.session_id.length === 0 || !Number.isInteger(row.seq) || row.seq < 0 || typeof row.event_type !== 'string' || row.event_type.length === 0) throw new TypeError('invalid event row');
    if (identity === null) identity = { project: row.project, host: row.host, session_id: row.session_id };
    else if (row.project !== identity.project || row.host !== identity.host || row.session_id !== identity.session_id) throw new Error('projectSession received events from mixed project/host/session identities');
    if (previousSeq !== null && row.seq < previousSeq) outOfOrder = true;
    previousSeq = row.seq;
    let safe;
    try { safe = publicPayload(row.host, row.event_type, row.payload); } catch { safe = {}; }
    if (!isObj(safe)) safe = {};
    entries.push({ row, safe, trunc: isTruncRow(row, safe), assoc: assocOf(row, safe) });
  }
  const groups = new Map();
  for (const e of entries) { if (!groups.has(e.row.seq)) groups.set(e.row.seq, []); groups.get(e.row.seq).push(e); }
  const dupSet = new Set(), conflictSet = new Set(), truncSet = new Set();
  const chosen = [];
  for (const [seq, group] of groups) {
    if (group.length > 1) dupSet.add(seq);
    if (group.some((e) => e.trunc)) truncSet.add(seq);
    if (group.length > 1 && group.some((e) => rowIdentity(e) !== rowIdentity(group[0]))) { conflictSet.add(seq); continue; }
    chosen.push(group[0]);
  }
  chosen.sort((a, b) => a.row.seq - b.row.seq);
  const seqs = Array.from(groups.keys()).sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < seqs.length; i += 1) if (seqs[i] > seqs[i - 1] + 1) gaps.push({ from: seqs[i - 1] + 1, to: seqs[i] - 1 });
  const parents = new Set();
  let parentBad = false;
  for (const e of entries) { if (e.assoc.parent_session_id.size > 1) parentBad = true; for (const v of e.assoc.parent_session_id) parents.add(v); }
  if (parents.size > 1) parentBad = true;
  if (parentBad) for (const e of entries) if (e.assoc.parent_session_id.size > 0) conflictSet.add(e.row.seq);
  const parentSessionId = parentBad ? null : parents.size === 1 ? Array.from(parents)[0] : null;
  const summary = { project: identity.project, host: identity.host, session_id: identity.session_id, parent_session_id: parentSessionId, event_count: seqs.length, first_seq: seqs[0], last_seq: seqs[seqs.length - 1], subagents: [] };
  const refFor = (seq) => ({ host: identity.host, session_id: identity.session_id, seq });
  const messages = [], calls = [], results = [], turnSpans = new Map(), subMap = new Map(), unmatchedSet = new Set();
  let activeTurn = null, maxNumTurn = 0, fallbackTurn = 0;
  const noteTurn = (t) => { if (typeof t === 'number' && Number.isFinite(t) && t > maxNumTurn) maxNumTurn = t; };
  const nextFallback = () => { fallbackTurn = Math.max(fallbackTurn, maxNumTurn) + 1; return fallbackTurn; };
  const recordTurn = (turn, seq) => {
    if (turn === null || turn === undefined) return;
    const sp = turnSpans.get(turn);
    if (!sp) turnSpans.set(turn, { turn, first_seq: seq, last_seq: seq });
    else { if (seq < sp.first_seq) sp.first_seq = seq; if (seq > sp.last_seq) sp.last_seq = seq; }
  };
  const readTurn = (row, safe) => {
    const msg = isObj(safe.message) ? safe.message : null;
    const cand = [row.turn, safe.turn, safe.turn_id, safe.turnId, safe.turn_index, safe.turnIndex, msg && msg.turn, msg && msg.turn_id, msg && msg.turnId];
    for (const v of cand) { const t = normTurn(v); if (t !== null) return t; }
    return null;
  };
  for (const e of chosen) {
    const { row, safe, trunc, assoc } = e;
    const seq = row.seq, ref = refFor(seq), type = row.event_type;
    const isStart = matches(type, 'turn/start'), isEnd = matches(type, 'turn/end');
    const explicitTurn = readTurn(row, safe);
    if (explicitTurn !== null) noteTurn(explicitTurn);
    let turn;
    if (isStart) { if (explicitTurn !== null) { activeTurn = explicitTurn; turn = explicitTurn; } else { const fb = nextFallback(); activeTurn = fb; turn = fb; } }
    else if (isEnd) { turn = explicitTurn !== null ? explicitTurn : activeTurn; activeTurn = null; }
    else turn = explicitTurn !== null ? explicitTurn : activeTurn;
    recordTurn(turn, seq);
    if (/subagent/i.test(type) && /(start|stop)/i.test(type)) {
      const ag = assoc.agent_id;
      if (ag.size === 1) { const id = Array.from(ag)[0], sp = subMap.get(id); if (!sp) subMap.set(id, { agent_id: id, first_seq: seq, last_seq: seq }); else { if (seq < sp.first_seq) sp.first_seq = seq; if (seq > sp.last_seq) sp.last_seq = seq; } }
    }
    if (trunc) continue;
    const msg = isObj(safe.message) ? safe.message : null;
    if (matches(type, 'user/message')) {
      const src = isObj(safe.source) ? safe.source : (msg && isObj(msg.source) ? msg.source : null);
      if (src && src.kind === 'user') { const text = textOf(safe.content !== undefined ? safe.content : (msg ? msg.content : undefined)); if (text !== '') messages.push({ turn, role: 'user', text, ref }); }
    } else if (matches(type, 'assistant/message')) {
      const text = msg ? textOf(msg.content) : '';
      if (text !== '') messages.push({ turn, role: 'assistant', text, ref });
    } else if (matches(type, 'UserPromptSubmit')) {
      const text = fieldText(safe.prompt);
      if (text !== '') messages.push({ turn, role: 'user', text, ref });
    } else if (matches(type, 'PreInvocation')) {
      if (safe.invocationNum === 0) {
        const text = fieldText(safe.lastUserInput);
        if (text !== '') messages.push({ turn, role: 'user', text, ref });
      }
    } else if (matches(type, 'Stop')) {
      const text = fieldText(safe.last_assistant_message !== undefined ? safe.last_assistant_message : safe.lastAssistantMessage);
      if (text !== '') messages.push({ turn, role: 'assistant', text, ref });
    } else if (matches(type, 'tool/call')) {
      const callId = normId(safe.callId) ?? normId(safe.call_id) ?? normId(safe.toolCallId) ?? normId(safe.tool_use_id);
      const rawName = safe.name !== undefined && safe.name !== null ? safe.name : safe.tool_name;
      const rawArgs = safe.arguments !== undefined ? safe.arguments : (safe.tool_input !== undefined ? safe.tool_input : safe.input);
      calls.push({ seq, turn, ref, call_id: callId, name: normName(rawName), args: valueText(rawArgs), status: callStatus(safe), assoc });
    } else if (matches(type, 'PreToolUse')) {
      if (isObj(safe.toolCall)) {
        const callId = normId(safe.toolCall.id);
        const rawName = safe.toolCall.name;
        const rawArgs = safe.toolCall.args;
        calls.push({ seq, turn, ref, call_id: callId, name: normName(rawName), args: valueText(rawArgs), status: callStatus(safe), assoc });
      } else {
        const callId = normId(safe.tool_use_id) ?? normId(safe.toolUseId) ?? normId(safe.callId) ?? normId(safe.call_id);
        const rawName = safe.tool_name !== undefined && safe.tool_name !== null ? safe.tool_name : safe.name;
        const rawArgs = safe.tool_input !== undefined ? safe.tool_input : safe.arguments;
        calls.push({ seq, turn, ref, call_id: callId, name: normName(rawName), args: valueText(rawArgs), status: callStatus(safe), assoc });
      }
    } else if (matches(type, 'tool/result')) {
      const meta = isObj(safe.meta) ? safe.meta : null;
      const src = msg && isObj(msg.source) ? msg.source : null;
      const rawIds = [msg && msg.toolCallId, src && src.callId, meta && meta.callId];
      const ids = [];
      for (const v of rawIds) { const id = normId(v); if (id !== null && !ids.includes(id)) ids.push(id); }
      const idConflict = ids.length > 1;
      const callId = ids.length === 1 ? ids[0] : (ids.length === 0 ? (normId(safe.callId) ?? normId(safe.call_id)) : null);
      results.push({ seq, turn, ref, call_id: callId, idConflict, text: msg ? textOf(msg.content) : '', status: dshResultStatus(safe), assoc });
    } else if (matches(type, 'PostToolUse') || matches(type, 'PostToolUseFailure')) {
      if (isObj(safe.toolCall)) {
        const callId = normId(safe.toolCall.id);
        const hasErr = safe.error !== undefined && safe.error !== null && safe.error !== '';
        const hasResp = safe.toolResponse !== undefined && safe.toolResponse !== null && safe.toolResponse !== '';
        const rawText = hasErr ? safe.error : hasResp ? safe.toolResponse : '';
        const status = cancelSignal(safe) ? 'cancelled' : hasErr ? 'error' : 'success';
        results.push({ seq, turn, ref, call_id: callId, idConflict: false, text: fieldText(rawText), status, assoc });
      } else {
        const callId = normId(safe.tool_use_id) ?? normId(safe.toolUseId);
        const rawText = matches(type, 'PostToolUseFailure') ? (safe.error !== undefined ? safe.error : (safe.tool_response !== undefined ? safe.tool_response : safe.toolResponse)) : (safe.tool_response !== undefined ? safe.tool_response : safe.toolResponse);
        results.push({ seq, turn, ref, call_id: callId, idConflict: false, text: fieldText(rawText), status: codexResultStatus(type, safe), assoc });
      }
    }
  }
  messages.sort((a, b) => a.ref.seq - b.ref.seq);
  const turns = Array.from(turnSpans.values()).sort((a, b) => a.first_seq - b.first_seq || (String(a.turn) < String(b.turn) ? -1 : String(a.turn) > String(b.turn) ? 1 : 0));
  const callsById = new Map();
  for (const c of calls) if (c.call_id !== null) { if (!callsById.has(c.call_id)) callsById.set(c.call_id, []); callsById.get(c.call_id).push(c); }
  const paired = new Map(), orphans = new Map(), missing = [];
  for (const r of results) {
    if (r.call_id === null) { unmatchedSet.add(r.seq); if (!r.idConflict) missing.push(r); continue; }
    const base = callsById.get(r.call_id) || [];
    const ok = base.filter((c) => !assocConflict(c.assoc, r.assoc));
    if (ok.length === 1) { if (!paired.has(ok[0])) paired.set(ok[0], []); paired.get(ok[0]).push(r); continue; }
    unmatchedSet.add(r.seq);
    if (base.length === 0) { if (!orphans.has(r.call_id)) orphans.set(r.call_id, []); orphans.get(r.call_id).push(r); }
  }
  const actions = [];
  for (const c of calls) {
    const rs = (paired.get(c) || []).slice().sort((a, b) => a.seq - b.seq);
    if (c.call_id === null) unmatchedSet.add(c.seq);
    actions.push({ turn: c.turn !== null ? c.turn : firstTurn(rs), call_id: c.call_id, name: c.name, arguments: c.args, status: combinedStatus(c.status, rs), ref: c.ref, results: rs.map((r) => ({ text: r.text, ref: r.ref })) });
  }
  for (const [id, rs] of orphans) {
    rs.sort((a, b) => a.seq - b.seq);
    actions.push({ turn: firstTurn(rs), call_id: id, name: null, arguments: '', status: combinedStatus(null, rs), ref: rs[0].ref, results: rs.map((r) => ({ text: r.text, ref: r.ref })) });
  }
  for (const r of missing) actions.push({ turn: r.turn, call_id: null, name: null, arguments: '', status: r.status, ref: r.ref, results: [{ text: r.text, ref: r.ref }] });
  actions.sort((a, b) => a.ref.seq - b.ref.seq || (String(a.call_id ?? '') < String(b.call_id ?? '') ? -1 : String(a.call_id ?? '') > String(b.call_id ?? '') ? 1 : 0));
  const health = { gaps, truncated: Array.from(truncSet).sort((a, b) => a - b), duplicates: Array.from(dupSet).sort((a, b) => a - b), conflicts: Array.from(conflictSet).sort((a, b) => a - b), out_of_order: outOfOrder, unmatched: Array.from(unmatchedSet).sort((a, b) => a - b) };
  summary.subagents = Array.from(subMap.values()).sort((a, b) => a.first_seq - b.first_seq || (a.agent_id < b.agent_id ? -1 : a.agent_id > b.agent_id ? 1 : 0));
  return { summary, turns, messages, actions, health };
}
