const SAFE_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const MAX_ID = 512;

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function normalizeId(raw) {
  if (typeof raw !== 'string') return null;
  if (raw.length > MAX_ID || hasControlChars(raw)) return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

function hostDescriptor({
  observation = 'single',
  preview = 'unsupported',
  event = null,
  sidField = 'session_id',
  agentField = 'agent_id',
  patchField = null,
}) {
  return Object.freeze({
    capability: Object.freeze({ observation, preview, delivery: 'unsupported' }),
    event,
    sidField,
    agentField,
    patchField,
  });
}

const HOST_DESCRIPTORS = Object.freeze(
  Object.assign(Object.create(null), {
    claude: hostDescriptor({ observation: 'batch', preview: 'hook', event: 'PostToolBatch' }),
    codex: hostDescriptor({ preview: 'hook', event: 'PostToolUse', patchField: 'command' }),
    gemini: hostDescriptor({ preview: 'hook', event: 'AfterTool' }),
    antigravity: hostDescriptor({ preview: 'additional_context', event: 'PostToolUse' }),
    dsh: hostDescriptor({ sidField: 'sid', agentField: 'agent', patchField: 'input' }),
  }),
);

export function getHostDescriptor(host) {
  if (typeof host !== 'string' || !Object.hasOwn(HOST_DESCRIPTORS, host)) return null;
  return HOST_DESCRIPTORS[host];
}

export function isPassiveKey(key) {
  return typeof key === 'string' && SAFE_KEY_RE.test(key);
}

export function normalizeActor(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  const host = event.host;
  if (!getHostDescriptor(host)) return null;
  const sid = normalizeId(event.sid);
  if (!sid) return null;
  const agent = normalizeId(event.agent === undefined ? 'main' : event.agent);
  if (!agent) return null;
  return { host, sid, agent };
}
