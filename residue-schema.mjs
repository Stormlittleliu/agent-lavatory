import { createHash } from 'node:crypto';

export const RESIDUE_SCHEMA_VERSION = 1;
export const RESIDUE_DB_FILE = 'residue.sqlite';
export const RESIDUE_MAX_PAYLOAD_BYTES = 256 * 1024;
export const RESIDUE_HOSTS = Object.freeze(['codex', 'dsh', 'antigravity', 'claude']);

const PROJECT_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const REDACTION_RULES = [
  {
    id: 'private-key',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED:private-key]',
  },
  {
    id: 'bearer',
    pattern: /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: '$1[REDACTED:bearer]',
  },
  {
    id: 'github-token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{8,}\b/g,
    replacement: '[REDACTED:github-token]',
  },
  {
    id: 'github-pat',
    pattern: /\bgithub_pat_[A-Za-z0-9_]{8,}\b/g,
    replacement: '[REDACTED:github-pat]',
  },
  {
    id: 'slack-token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g,
    replacement: '[REDACTED:slack-token]',
  },
  {
    id: 'openai-key',
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED:openai-key]',
  },
];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasForbiddenText(value) {
  if (value.includes('\u0000')) return true;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertString(value, name) {
  if (typeof value !== 'string' || value.length === 0 || hasForbiddenText(value)) {
    throw new TypeError(`${name} must be a non-empty string without NUL or unpaired surrogates`);
  }
  return value;
}

function optionalString(value, name) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || hasForbiddenText(value)) {
    throw new TypeError(`${name} must be a string when present`);
  }
  return value.length === 0 ? null : value;
}

function optionalScalarString(value, name) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && !hasForbiddenText(value)) return value;
  throw new TypeError(`${name} must be a string or finite number when present`);
}

function redactString(value, hits) {
  let result = value;
  for (const rule of REDACTION_RULES) {
    rule.pattern.lastIndex = 0;
    result = result.replace(rule.pattern, (...args) => {
      hits.add(rule.id);
      return rule.replacement.replace('$1', args[1] ?? '$1');
    });
    rule.pattern.lastIndex = 0;
  }
  return result;
}

function redactValue(value, hits) {
  if (typeof value === 'string') return redactString(value, hits);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, hits));
  if (isPlainObject(value)) {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = redactValue(item, hits);
    }
    return result;
  }
  return value;
}

function utf8Prefix(text, maxBytes) {
  let used = 0;
  let result = '';
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8');
    if (used + size > maxBytes) break;
    result += char;
    used += size;
  }
  return result;
}

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Deterministically redact and bound a JSON-serializable payload.
 * No semantic classification, model call, network request or content-based dedupe happens here.
 *
 * @param {unknown} payload
 * @param {{ maxPayloadBytes?: number }} [options]
 */
export function prepareResiduePayload(payload, options = {}) {
  const maxBytes =
    options.maxPayloadBytes === undefined ? RESIDUE_MAX_PAYLOAD_BYTES : options.maxPayloadBytes;
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError('maxPayloadBytes must be a positive integer');
  }

  const source = payload === undefined ? {} : payload;
  let normalizedText;
  try {
    normalizedText = JSON.stringify(source);
  } catch {
    throw new TypeError('payload must be JSON-serializable');
  }
  if (normalizedText === undefined) {
    throw new TypeError('payload must be JSON-serializable');
  }
  const normalized = JSON.parse(normalizedText);
  const hits = new Set();
  const redacted = redactValue(normalized, hits);
  let json = JSON.stringify(redacted);
  const originalBytes = Buffer.byteLength(json, 'utf8');
  let truncated = false;
  if (originalBytes > maxBytes) {
    const wrapped = {
      __lavatory_truncated__: true,
      original_bytes: originalBytes,
      text_prefix: utf8Prefix(json, maxBytes),
    };
    json = JSON.stringify(wrapped);
    truncated = true;
  }
  return {
    value: JSON.parse(json),
    json,
    sha256: sha256(json),
    redactions: [...hits].sort(),
    truncated,
    original_bytes: originalBytes,
  };
}

/**
 * Normalize a host event into the v1 residue envelope used by adapters and storage.
 * `seq` may be null: storage allocates a per-(host, session_id) monotonic sequence.
 *
 * @param {Record<string, any>} input
 * @param {{ now?: number, maxPayloadBytes?: number }} [options]
 */
export function normalizeResidueEvent(input, options = {}) {
  if (!isPlainObject(input)) throw new TypeError('event must be an object');
  const host = input.host;
  if (!RESIDUE_HOSTS.includes(host)) {
    throw new TypeError(`host must be one of ${RESIDUE_HOSTS.join(', ')}`);
  }
  const session_id = assertString(input.session_id, 'session_id');
  const event_type = assertString(input.event_type, 'event_type');
  let project = null;
  if (input.project !== undefined && input.project !== null) {
    if (typeof input.project !== 'string' || !PROJECT_PATTERN.test(input.project)) {
      throw new TypeError('project must match /^[a-z0-9][a-z0-9._-]{0,79}$/ when present');
    }
    project = input.project;
  }
  let seq = null;
  if (input.seq !== undefined && input.seq !== null) {
    if (!Number.isInteger(input.seq) || input.seq < 0) {
      throw new TypeError('seq must be a non-negative integer when present');
    }
    seq = input.seq;
  }
  const now = Number.isFinite(options.now) ? Math.trunc(options.now) : Date.now();
  let occurredAt = now;
  if (typeof input.occurred_at === 'number' && Number.isFinite(input.occurred_at)) {
    occurredAt = Math.trunc(input.occurred_at);
  } else if (typeof input.occurred_at === 'string') {
    const parsed = Date.parse(input.occurred_at);
    if (Number.isFinite(parsed)) occurredAt = parsed;
  }
  const prepared = prepareResiduePayload(input.payload, {
    ...(options.maxPayloadBytes === undefined ? {} : { maxPayloadBytes: options.maxPayloadBytes }),
  });
  return {
    schema_version: RESIDUE_SCHEMA_VERSION,
    project,
    host,
    session_id,
    parent_session_id: optionalString(input.parent_session_id, 'parent_session_id'),
    agent_id: optionalString(input.agent_id, 'agent_id'),
    agent_path: optionalString(input.agent_path, 'agent_path'),
    seq,
    event_type,
    turn: optionalScalarString(input.turn, 'turn'),
    step: optionalScalarString(input.step, 'step'),
    occurred_at: occurredAt,
    captured_at: now,
    cwd: optionalString(input.cwd, 'cwd'),
    payload: prepared.value,
    payload_json: prepared.json,
    payload_sha256: prepared.sha256,
    redactions: prepared.redactions,
    truncated: prepared.truncated,
    original_bytes: prepared.original_bytes,
  };
}
