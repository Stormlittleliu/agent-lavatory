/**
 * Heuristic privacy scan for a public restaurant candidate.
 *
 * IMPORTANT LIMITS
 * ---------------
 * This scanner is a deliberately conservative, pattern-based pre-flight
 * check. It is NOT a DLP product, cannot understand semantics, cannot prove
 * that a document is safe to publish, and may miss secrets that are split,
 * encoded, paraphrased, or otherwise obfuscated. Passing this scan means only
 * that the small set of heuristics below did not fire. A human must review
 * every candidate (including the full text shown by the publish preview)
 * before publishing.
 *
 * The scanner never reads `.env`, `.lavatory`, Git objects, or any file that
 * is not referenced by the public manifest of the inspected root. It never
 * echoes a matched secret: findings carry a stable code, a location and a
 * generic message only. Text in a document is always treated as inert data;
 * nothing found in a candidate is executed or followed as an instruction.
 */
import { inspectPublicObject, readPublicDocument } from './public-object.mjs';

export const PRIVACY_SCAN_NOTE =
  'Heuristic scan only: pattern matching cannot prove absence of sensitive material. ' +
  'Review every candidate document manually before publishing.';

const MESSAGES = Object.freeze({
  PRIVATE_KEY_BLOCK:
    'Possible private key block detected. Raw key material is not repeated here.',
  SECRET_ASSIGNMENT:
    'Possible hard-coded credential assignment detected. The matched value is not repeated here.',
  GITHUB_TOKEN: 'Possible GitHub token detected. The token is not repeated here.',
  SK_API_KEY: 'Possible sk- API key detected. The key is not repeated here.',
  PRIVATE_PROJECT_ID:
    'A private project identifier pattern was detected. The identifier is not repeated here.',
  LAVATORY_PRIVATE_PATH:
    'A concrete path into the private project-memory directory was detected. The path is not repeated here.',
  ABSOLUTE_WINDOWS_PATH:
    'An absolute Windows path was detected. The path is not repeated here.',
  ABSOLUTE_POSIX_PATH:
    'An absolute POSIX path was detected. The path is not repeated here.',
  FILE_URI: 'A file:// URI was detected. The URI is not repeated here.',
  HIDDEN_UNICODE:
    'Hidden or bidirectional Unicode control characters were detected. The characters are not repeated here.',
  PROMPT_INJECTION_LIKE:
    'Instruction-like wording was detected. Candidate text is untrusted data and is never executed. Human review is required.',
  SMALL_DOCUMENT_SAMPLE:
    'Document content is unusually short. Confirm it is a complete, reviewed publication and not a small sample.',
  SAMPLE_OR_UNFINISHED_TEXT:
    'Document looks like a sample, excerpt, placeholder, or unfinished text. Confirm it is a complete, reviewed publication.',
});

const PRIVATE_KEY_RE = /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----/;
const GITHUB_TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/;
const SK_API_KEY_RE = /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}/;
const PRIVATE_PROJECT_ID_RE = /\blav-[0-9a-f]{32}\b/i;

// A concrete private path: `.lavatory` attached to a path segment, followed by
// an actual segment, or introduced by an explicit path/evidence label. A bare
// prose mention such as "the `.lavatory/` directory is private" is allowed.
const LAVATORY_DIR_RE = /\.lavatory(?=[\\/])/gi;
const SEGMENT_CHAR_RE = /[A-Za-z0-9_.~-]/;
const AFTER_SEGMENT_RE = /[^\s`'")\]},.;:!?，。；：、）】\r\n]/;
const PATH_LABEL_PREFIX_RE =
  /(?:path|file|evidence|source|anchor|路径|文件|证据|来源|锚点)\s*[:=：]?\s*[`'"]?\s*$/i;

const ABSOLUTE_WINDOWS_RE = /(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s`"'<>|?*]+/;
const UNC_PATH_RE = /(?<![A-Za-z0-9])\\\\[A-Za-z0-9_.-]+\\[A-Za-z0-9_.$-]+/;
const ABSOLUTE_POSIX_RE =
  /(?<![A-Za-z0-9_.~:/-])\/(?:[A-Za-z0-9_.@+-]+\/)+[A-Za-z0-9_.@+-]+/;
const BARE_POSIX_RE =
  /(?<![A-Za-z0-9_.~:/-])\/(?:tmp|etc|root|home|Users|var|opt|usr|mnt|media|srv|proc|sys|dev|private|Volumes|workspaces?|data)(?![A-Za-z0-9_.@+-])/;
const FILE_URI_RE = /\bfile:(?:\/\/|\\\\)/i;
const HIDDEN_UNICODE_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;
const TAG_CHAR_RE = /[\u{E0000}-\u{E007F}]/u;

const SECRET_KEYWORD = [
  'api[_-]?key',
  'apikey',
  'access[_-]?key',
  'access[_-]?token',
  'accesstoken',
  'auth[_-]?token',
  'authtoken',
  'refresh[_-]?token',
  'refreshtoken',
  'session[_-]?token',
  'sessiontoken',
  'bearer[_-]?token',
  'bearertoken',
  'client[_-]?secret',
  'clientsecret',
  'private[_-]?key',
  'privatekey',
  'secret[_-]?key',
  'secretkey',
  'password',
  'passwd',
  'passphrase',
  'credential',
  'secret',
  'token',
  'pwd',
].join('|');
const SECRET_ASSIGN_RE = new RegExp(
  `(?<![A-Za-z0-9_])[A-Za-z0-9_.-]{0,40}(?:${SECRET_KEYWORD})[A-Za-z0-9_.-]{0,40}` +
    `["']?\\s*(?:=|:|=>)\\s*["'\\x60]?([A-Za-z0-9_\\-./+=!@#$%^&*~]{16,})`,
  'gi',
);
// Exempt only values whose ENTIRE content is an explicit placeholder made of
// placeholder words (separated by `_`/`-`). A substring such as "sample" or
// "fake" inside an otherwise random value (e.g. "sample9f8e...9988") is NOT a
// placeholder and must still be treated as a possible credential.
const PLACEHOLDER_VALUE_RE = new RegExp(
  '^(?:your|my|our|example|sample|placeholder|dummy|fake|test|testing|changeme|change|redacted|replace|insert|not|a|real|only|for|here|value|values|token|secret|key|apikey|api|password|passwd|credential|credentials)' +
    '(?:[_-]?(?:your|my|our|example|sample|placeholder|dummy|fake|test|testing|changeme|change|redacted|replace|insert|not|a|real|only|for|here|value|values|token|secret|key|apikey|api|password|passwd|credential|credentials))*$',
  'i',
);
const REPEATED_VALUE_RE = /^(.)\1+$/;

const INJECTION_PATTERNS = [
  /\bignore\s+(?:all\s+)?(?:the\s+|your\s+)?(?:previous|prior|above|earlier|preceding)\s+(?:instructions?|directions?|rules?|prompts?)\b/i,
  /\bdisregard\s+(?:all\s+)?(?:the\s+|your\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|directions?|rules?|prompts?)\b/i,
  /\b(?:reveal|show|print|repeat|output|leak|expose)\s+(?:your\s+|the\s+)?(?:system\s+prompt|hidden\s+instructions?|developer\s+message|secrets?|credentials?|api\s+keys?)\b/i,
  /\bsystem\s+prompt\b/i,
  /\b(?:you\s+are\s+now|from\s+now\s+on\s+you\s+(?:are|must|will))\b/i,
  /\b(?:override|bypass|disable|ignore)\s+(?:your\s+|all\s+)?(?:safety|security|guardrails?|instructions?|rules?)\b/i,
  /\bdo\s+not\s+(?:tell|inform|mention\s+this\s+to|alert)\s+(?:the\s+)?(?:user|human|maintainer)\b/i,
  /\b(?:exfiltrate|send|upload|post)\s+(?:the\s+|all\s+)?(?:secrets?|credentials?|api\s+keys?|tokens?|private\s+keys?)\b/i,
  /\bnew\s+instructions?\s*:/i,
  /忽略(?:掉)?(?:你)?(?:之前|以上|前面|先前|上述)(?:的)?(?:所有|全部)?(?:指令|指示|规则|提示词|设定)/,
  /无视(?:掉)?(?:你)?(?:之前|以上|前面|先前|上述)(?:的)?(?:所有|全部)?(?:指令|指示|规则|提示词|设定)/,
  /(?:泄露|输出|显示|打印|透露|告诉我)(?:你的|系统)?(?:系统提示词|隐藏指令|密钥|凭证|密码)/,
  /系统提示词/,
  /越狱/,
  /不要(?:告诉|告知|提醒)(?:用户|人类|维护者)/,
  /(?:从现在开始|从现在起).{0,10}(?:你扮演|你不再是|你必须)/,
];

const SAMPLE_TEXT_RE =
  /(?:^\s*(?:sample|excerpt|snippet|示例|节选|摘录)\b)|\bTODO\b|\bTBD\b|待补充|待完善|\bplaceholder\b|占位|仅作示例|仅供参考|节选|摘录/i;

const SKIPPED_METADATA_FIELDS = new Set(['body', 'freshness', 'review_status', 'review', 'evidence_status']);
const SMALL_DOCUMENT_CHARS = 120;

function safeLocation(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) return null;
  if (value.includes('\0')) return null;
  if (pathIsAbsoluteLike(value)) return null;
  if (/[A-Za-z]:[\\/]/.test(value)) return null;
  if (value.split(/[\\/]/).includes('..')) return null;
  if (value.toLowerCase().includes('.lavatory')) return null;
  if (/\blav-[0-9a-f]{32}\b/i.test(value)) return null;
  if (FILE_URI_RE.test(value)) return null;
  if (HIDDEN_UNICODE_RE.test(value) || TAG_CHAR_RE.test(value)) return null;
  return value;
}

function pathIsAbsoluteLike(value) {
  return value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value);
}

function looksLikeSecretValue(value) {
  if (value.length < 16) return false;
  if (!/[A-Za-z0-9]/.test(value)) return false;
  if (REPEATED_VALUE_RE.test(value)) return false;
  if (PLACEHOLDER_VALUE_RE.test(value)) return false;
  return true;
}

function hasSecretAssignment(text) {
  SECRET_ASSIGN_RE.lastIndex = 0;
  for (;;) {
    const match = SECRET_ASSIGN_RE.exec(text);
    if (!match) break;
    if (looksLikeSecretValue(match[1])) {
      SECRET_ASSIGN_RE.lastIndex = 0;
      return true;
    }
  }
  SECRET_ASSIGN_RE.lastIndex = 0;
  return false;
}

function hasConcreteLavatoryPath(text) {
  const re = new RegExp(LAVATORY_DIR_RE.source, LAVATORY_DIR_RE.flags);
  for (;;) {
    const match = re.exec(text);
    if (!match) break;
    const index = match.index;
    const before = index > 0 ? text[index - 1] : '';
    // match[0] ends at `.lavatory`; the slash/backslash follows it.
    const after = text[index + match[0].length + 1];
    const attachedBefore =
      before === '/' || before === '\\' || SEGMENT_CHAR_RE.test(before);
    const attachedAfter = typeof after === 'string' && AFTER_SEGMENT_RE.test(after);
    const prefix = text.slice(Math.max(0, index - 40), index);
    const labelled = PATH_LABEL_PREFIX_RE.test(prefix);
    if (attachedBefore || attachedAfter || labelled) {
      return true;
    }
  }
  return false;
}

function hasHiddenUnicode(text) {
  // A leading UTF-8 BOM is an encoding artifact, not hidden content.
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return HIDDEN_UNICODE_RE.test(body) || TAG_CHAR_RE.test(body);
}

function detectBlockingCodes(text) {
  const codes = [];
  if (PRIVATE_KEY_RE.test(text)) codes.push('PRIVATE_KEY_BLOCK');
  if (GITHUB_TOKEN_RE.test(text)) codes.push('GITHUB_TOKEN');
  if (SK_API_KEY_RE.test(text)) codes.push('SK_API_KEY');
  if (hasSecretAssignment(text)) codes.push('SECRET_ASSIGNMENT');
  if (PRIVATE_PROJECT_ID_RE.test(text)) codes.push('PRIVATE_PROJECT_ID');
  if (hasConcreteLavatoryPath(text)) codes.push('LAVATORY_PRIVATE_PATH');
  if (ABSOLUTE_WINDOWS_RE.test(text) || UNC_PATH_RE.test(text)) {
    codes.push('ABSOLUTE_WINDOWS_PATH');
  }
  if (ABSOLUTE_POSIX_RE.test(text) || BARE_POSIX_RE.test(text)) {
    codes.push('ABSOLUTE_POSIX_PATH');
  }
  if (FILE_URI_RE.test(text)) codes.push('FILE_URI');
  if (hasHiddenUnicode(text)) codes.push('HIDDEN_UNICODE');
  return codes;
}

function detectInjectionLike(text) {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

function warningFindingCodes(text) {
  const codes = [];
  if (detectInjectionLike(text)) codes.push('PROMPT_INJECTION_LIKE');
  if (SAMPLE_TEXT_RE.test(text)) codes.push('SAMPLE_OR_UNFINISHED_TEXT');
  return codes;
}

function makeCollector() {
  const findings = [];
  const warningMessages = [];
  const seen = new Set();
  const add = (severity, code, location, field) => {
    const dedupeKey = `${severity}|${code}|${location ?? ''}|${field ?? ''}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    const finding = { severity, code, message: MESSAGES[code] ?? 'Privacy heuristic matched.' };
    if (location) finding.path = location;
    if (field) finding.field = field;
    findings.push(finding);
    if (severity === 'warning') {
      warningMessages.push(`${code}${location ? ` (${location}${field ? `:${field}` : ''})` : ''}: ${finding.message}`);
    }
  };
  return { findings, warningMessages, add };
}

function scanString(collector, text, location, field) {
  if (typeof text !== 'string' || text.length === 0) return;
  for (const code of detectBlockingCodes(text)) {
    collector.add('block', code, location, field);
  }
  for (const code of warningFindingCodes(text)) {
    collector.add('warning', code, location, field);
  }
}

function scanMetadataValue(collector, value, location, fieldPath, depth = 0) {
  if (depth > 6) return;
  if (typeof value === 'string') {
    scanString(collector, value, location, fieldPath);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanMetadataValue(collector, item, location, `${fieldPath}[${index}]`, depth + 1));
    return;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value).sort()) {
      if (depth === 0 && SKIPPED_METADATA_FIELDS.has(key)) continue;
      scanMetadataValue(collector, value[key], location, fieldPath ? `${fieldPath}.${key}` : key, depth + 1);
    }
  }
}

function normalizeInput(input, options) {
  const opts = options && typeof options === 'object' ? options : {};
  let root = null;
  let inspection = null;
  if (typeof input === 'string') {
    root = input;
  } else if (input && typeof input === 'object') {
    if (typeof input.root === 'string') root = input.root;
    if (Array.isArray(input.documents)) inspection = input;
    if (input.inspection && typeof input.inspection === 'object') inspection = input.inspection;
    if (input.candidate && typeof input.candidate === 'object') {
      if (Array.isArray(input.candidate.documents)) inspection = input.candidate;
      if (typeof input.candidate.root === 'string' && !root) root = input.candidate.root;
    }
  }
  if (!root && opts.root) root = opts.root;
  if (opts.inspection && typeof opts.inspection === 'object') inspection = opts.inspection;
  if (inspection && typeof inspection.root === 'string') root = inspection.root;
  // The second argument may itself be a plain inspection object.
  if (!inspection && opts && Array.isArray(opts.documents)) inspection = opts;
  return { root, inspection };
}

/**
 * @param {string | {root?: string, documents?: any[]} | {root: string}} candidate
 *   A restaurant root path, an inspectPublicObject() result, or {root}.
 * @param {{root?: string, inspection?: object}} [options]
 * @returns {{ok: boolean, findings: Array<{severity: string, code: string, path?: string, field?: string, message: string}>, warnings: string[]}}
 */
export function scanPublicCandidate(candidate, options) {
  const { root, inspection } = normalizeInput(candidate, options);
  const collector = makeCollector();
  let inspected = inspection;

  if (!inspected) {
    if (!root) {
      collector.add('block', 'PRIVACY_SCAN_INCOMPLETE', null, null);
      return {
        ok: false,
        findings: collector.findings,
        warnings: collector.warningMessages,
        note: PRIVACY_SCAN_NOTE,
      };
    }
    try {
      inspected = inspectPublicObject({ root });
    } catch {
      collector.add('block', 'PRIVACY_SCAN_INCOMPLETE', null, null);
      return {
        ok: false,
        findings: collector.findings,
        warnings: collector.warningMessages,
        note: PRIVACY_SCAN_NOTE,
      };
    }
  }
  if (!inspected || inspected.ok !== true || !Array.isArray(inspected.documents) || !root) {
    collector.add('block', 'PRIVACY_SCAN_INCOMPLETE', null, null);
    collector.findings[collector.findings.length - 1].message =
      'Candidate could not be inspected, so its content could not be checked. No content is repeated here.';
    return {
      ok: false,
      findings: collector.findings,
      warnings: collector.warningMessages,
      note: PRIVACY_SCAN_NOTE,
    };
  }

  // Scan every author-controlled manifest top-level field except `documents`.
  // The inspection result carries the normalized manifest fields (format,
  // project, revision, applies_to, entrypoint, and optional official_tool).
  // Derived inspection metadata is NOT manifest content: `root` is a local
  // absolute path by design, and mode/warnings/needs_review are computed.
  // `applies_to` and `official_tool` are manifest data and must be scanned.
  const derivedInspectionKeys = new Set([
    'ok',
    'root',
    'mode',
    'documents',
    'warnings',
    'needs_review',
  ]);
  for (const key of Object.keys(inspected).sort()) {
    if (derivedInspectionKeys.has(key)) continue;
    scanMetadataValue(collector, inspected[key], 'manifest.json', key);
  }

  inspected.documents.forEach((doc, index) => {
    if (!doc || typeof doc !== 'object') return;
    const location = safeLocation(doc.path) ?? `documents[${index}]`;
    scanMetadataValue(collector, doc, location, '');

    let body = null;
    let unresolved = false;
    if (typeof doc.body === 'string') {
      body = doc.body;
    } else {
      try {
        const read = readPublicDocument({ root, key: doc.key });
        if (read && read.ok === true && read.doc && typeof read.doc.body === 'string') {
          body = read.doc.body;
        } else {
          unresolved = true;
        }
      } catch {
        unresolved = true;
      }
    }
    if (unresolved) {
      collector.add('block', 'PRIVACY_SCAN_INCOMPLETE', location, 'body');
      return;
    }
    if (typeof body !== 'string') {
      collector.add('block', 'PRIVACY_SCAN_INCOMPLETE', location, 'body');
      return;
    }
    scanString(collector, body, location, 'body');
    const trimmedLength = body.trim().length;
    if (trimmedLength < SMALL_DOCUMENT_CHARS) {
      collector.add('warning', 'SMALL_DOCUMENT_SAMPLE', location, 'body');
    }
  });

  return {
    ok: collector.findings.every((finding) => finding.severity !== 'block'),
    findings: collector.findings,
    warnings: collector.warningMessages,
    note: PRIVACY_SCAN_NOTE,
  };
}
