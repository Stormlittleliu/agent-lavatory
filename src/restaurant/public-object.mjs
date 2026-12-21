import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { extractHeadings } from '../core/store.mjs';

export const PUBLIC_FORMAT = 'lavatory-public/1';
export const PUBLIC_DRAFT_FORMAT = 'lavatory-public/1-draft';

const MANIFEST_FILE = 'manifest.json';
const MANIFEST_MAX_BYTES = 256 * 1024;
const DOCUMENT_MAX_BYTES = 1024 * 1024;
const PATH_MAX_CHARS = 200;
const EVIDENCE_MAX = 16;
const DOCUMENTS_MAX = 100;
const SCOPES_MAX = 12;
const SUMMARY_MAX_CODE_POINTS = 500;

const ARGUMENT_INVALID = 'PUBLIC_ARGUMENT_INVALID';
const MANIFEST_INVALID = 'PUBLIC_MANIFEST_INVALID';
const FORMAT_UNSUPPORTED = 'PUBLIC_FORMAT_UNSUPPORTED';
const PATH_INVALID = 'PUBLIC_PATH_INVALID';
const SYMLINK_REJECTED = 'PUBLIC_SYMLINK_REJECTED';
const SIZE_EXCEEDED = 'PUBLIC_SIZE_EXCEEDED';
const DUPLICATE_KEY = 'PUBLIC_DUPLICATE_KEY';
const FILE_MISSING = 'PUBLIC_FILE_MISSING';
const NOT_FOUND = 'PUBLIC_NOT_FOUND';

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const WINDOWS_RESERVED_RE =
  /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

const KINDS = Object.freeze([
  'note',
  'decision',
  'contract',
  'plan',
  'handoff',
  'investigation',
  'report',
]);
const KIND_SET = new Set(KINDS);
const STATUSES = Object.freeze(['active', 'superseded', 'archived']);
const STATUS_SET = new Set(STATUSES);

const TOP_LEVEL_FIELDS = new Set([
  'format',
  'project',
  'revision',
  'applies_to',
  'entrypoint',
  'documents',
  'official_tool',
]);
const REQUIRED_TOP_LEVEL_FIELDS = [
  'format',
  'project',
  'revision',
  'applies_to',
  'entrypoint',
  'documents',
];
const APPLIES_TO_FIELDS = new Set(['version', 'commit']);
const OFFICIAL_TOOL_FIELDS = new Set(['name', 'url']);
const DOCUMENT_FIELDS = new Set([
  'key',
  'kind',
  'title',
  'version',
  'status',
  'scopes',
  'source',
  'path',
  'summary',
  'evidence',
]);
const REQUIRED_DOCUMENT_FIELDS = [
  'key',
  'kind',
  'title',
  'version',
  'status',
  'scopes',
  'source',
  'path',
  'summary',
];
const EVIDENCE_FIELDS = new Set(['type', 'path', 'sha256']);

const SENSITIVE_SEGMENTS = new Set([
  '.lavatory',
  '.git',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  'node_modules',
  'log',
  'logs',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.git-credentials',
  '.htpasswd',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
]);
const SENSITIVE_SUFFIXES = [
  '.db',
  '.sqlite',
  '.sqlite3',
  '.sqlite-wal',
  '.sqlite-shm',
  '.sqlite-journal',
  '.db-wal',
  '.db-shm',
  '.db-journal',
  '.log',
  '.key',
  '.pem',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.kdbx',
];

const READ_FLAGS =
  fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_BINARY ?? 0);
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const CASE_INSENSITIVE_TREE = process.platform === 'win32' || process.platform === 'darwin';

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function treeKey(relativePath) {
  return CASE_INSENSITIVE_TREE ? relativePath.toLowerCase() : relativePath;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value >= 1;
}

function isName(value) {
  return typeof value === 'string' && NAME_RE.test(value);
}

function isNonBlankString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function codePointLength(value) {
  return Array.from(value).length;
}

function fail(code, message, details = {}) {
  throw new PublicObjectError(code, message, details);
}

/**
 * Error type for all public Restaurant object failures. `details` is always an
 * object; callers may log it, but only `code` is part of the routing contract.
 */
export class PublicObjectError extends Error {
  constructor(code, message = '', details = {}) {
    super(typeof message === 'string' && message.length > 0 ? message : String(code));
    this.name = 'PublicObjectError';
    this.code = code;
    this.details = details ?? {};
  }
}

/**
 * Resolve the restaurant directory without touching the filesystem.
 *
 * Explicit roots win. Relative explicit roots are resolved against `cwd`;
 * otherwise the default is `<cwd>/.restaurant`. The returned path is absolute.
 */
export function resolveRestaurantRoot(options = {}) {
  if (!isPlainObject(options)) {
    fail(ARGUMENT_INVALID, 'Options must be an object', { argument: 'options' });
  }
  const { cwd = process.cwd(), explicitRoot = null } = options;
  if (typeof cwd !== 'string' || cwd.trim().length === 0 || cwd.includes('\u0000')) {
    fail(PATH_INVALID, 'cwd must be a non-empty path string', { argument: 'cwd' });
  }
  let base;
  try {
    base = path.resolve(cwd);
  } catch {
    fail(PATH_INVALID, 'cwd is not a valid path', { argument: 'cwd' });
  }

  if (explicitRoot === null || explicitRoot === undefined) {
    return path.join(base, '.restaurant');
  }
  if (
    typeof explicitRoot !== 'string' ||
    explicitRoot.trim().length === 0 ||
    explicitRoot.includes('\u0000')
  ) {
    fail(PATH_INVALID, 'explicitRoot must be null or a non-empty path string', {
      argument: 'explicitRoot',
    });
  }
  try {
    return path.resolve(base, explicitRoot);
  } catch {
    fail(PATH_INVALID, 'explicitRoot is not a valid path', { argument: 'explicitRoot' });
  }
}

function assertOptions(options) {
  if (!isPlainObject(options)) {
    fail(ARGUMENT_INVALID, 'Options must be an object', { argument: 'options' });
  }
}

function validatePublicPath(value, where) {
  const invalid = (reason, message) => {
    fail(PATH_INVALID, `Invalid public path at ${where}: ${message}`, {
      field: where,
      reason,
      path: value,
    });
  };

  if (typeof value !== 'string') {
    fail(MANIFEST_INVALID, `${where} must be a string`, {
      field: where,
      reason: 'invalid_type',
    });
  }
  if (value.length === 0) invalid('empty', 'path is empty');
  if (value.length > PATH_MAX_CHARS) {
    invalid('too_long', `path exceeds ${PATH_MAX_CHARS} characters`);
  }
  if (value.includes('\\')) invalid('backslash', 'backslashes are not allowed');
  if (value.startsWith('/')) invalid('absolute', 'absolute paths are not allowed');
  if (value.includes(':')) invalid('drive_or_colon', 'drive letters and colons are not allowed');
  if (CONTROL_RE.test(value)) invalid('control_character', 'control characters are not allowed');
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
      invalid('invalid_unicode', 'unpaired surrogates are not allowed');
    }
  }

  const segments = value.split('/');
  for (const segment of segments) {
    if (segment.length === 0) invalid('empty_segment', 'empty path segments are not allowed');
    if (segment === '.' || segment === '..') {
      invalid('dot_segment', 'dot segments are not allowed');
    }
    if (segment.endsWith('.') || segment.endsWith(' ')) {
      invalid('trailing_dot_or_space', 'segments may not end in a dot or space');
    }
    if (WINDOWS_RESERVED_RE.test(segment)) {
      invalid('windows_reserved_name', 'Windows reserved device names are not allowed');
    }
    const lower = segment.toLowerCase();
    if (
      SENSITIVE_SEGMENTS.has(lower) ||
      lower.startsWith('.env') ||
      SENSITIVE_SUFFIXES.some((suffix) => lower.endsWith(suffix))
    ) {
      invalid('sensitive_path', 'credential, private-store, dependency or log paths are not public');
    }
  }
  return value;
}

function assertKnownFields(object, allowed, where) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) {
      fail(MANIFEST_INVALID, `Unknown field ${where}.${key}`, {
        reason: 'unknown_field',
        field: `${where}.${key}`,
      });
    }
  }
}

function assertRequiredFields(object, fields, where) {
  for (const field of fields) {
    if (!hasOwn(object, field)) {
      fail(MANIFEST_INVALID, `Missing required field ${where}.${field}`, {
        reason: 'missing_field',
        field: `${where}.${field}`,
      });
    }
  }
}

function validateAppliesTo(value) {
  if (!isPlainObject(value)) {
    fail(MANIFEST_INVALID, 'applies_to must be an object', {
      reason: 'invalid_type',
      field: 'applies_to',
    });
  }
  assertKnownFields(value, APPLIES_TO_FIELDS, 'applies_to');
  assertRequiredFields(value, ['version', 'commit'], 'applies_to');
  if (!isNonBlankString(value.version)) {
    fail(MANIFEST_INVALID, 'applies_to.version must be a non-empty string', {
      reason: 'invalid_field',
      field: 'applies_to.version',
    });
  }
  if (!isNonBlankString(value.commit)) {
    fail(MANIFEST_INVALID, 'applies_to.commit must be a non-empty string', {
      reason: 'invalid_field',
      field: 'applies_to.commit',
    });
  }
  return { version: value.version, commit: value.commit };
}

function validateOfficialTool(value) {
  if (!isPlainObject(value)) {
    fail(MANIFEST_INVALID, 'official_tool must be an object', {
      reason: 'invalid_type',
      field: 'official_tool',
    });
  }
  assertKnownFields(value, OFFICIAL_TOOL_FIELDS, 'official_tool');
  assertRequiredFields(value, ['name', 'url'], 'official_tool');
  if (!isNonBlankString(value.name)) {
    fail(MANIFEST_INVALID, 'official_tool.name must be a non-empty string', {
      reason: 'invalid_field',
      field: 'official_tool.name',
    });
  }
  if (typeof value.url !== 'string' || value.url.trim().length === 0) {
    fail(MANIFEST_INVALID, 'official_tool.url must be a non-empty string', {
      reason: 'invalid_field',
      field: 'official_tool.url',
    });
  }
  let parsed;
  try {
    parsed = new URL(value.url);
  } catch {
    fail(MANIFEST_INVALID, 'official_tool.url must be an absolute HTTP(S) URL', {
      reason: 'invalid_url',
      field: 'official_tool.url',
    });
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.hostname.length === 0) {
    fail(MANIFEST_INVALID, 'official_tool.url must use http or https and name a host', {
      reason: 'invalid_url',
      field: 'official_tool.url',
    });
  }
  // Keep the declared value for display only. It is never fetched.
  return { name: value.name, url: value.url };
}

function validateEvidence(value, where) {
  if (!Array.isArray(value) || value.length > EVIDENCE_MAX) {
    fail(MANIFEST_INVALID, `${where} must be an array of at most ${EVIDENCE_MAX} file entries`, {
      reason: 'invalid_field',
      field: where,
    });
  }
  return value.map((entry, index) => {
    const itemWhere = `${where}[${index}]`;
    if (!isPlainObject(entry)) {
      fail(MANIFEST_INVALID, `${itemWhere} must be an object`, {
        reason: 'invalid_type',
        field: itemWhere,
      });
    }
    assertKnownFields(entry, EVIDENCE_FIELDS, itemWhere);
    assertRequiredFields(entry, ['type', 'path', 'sha256'], itemWhere);
    if (entry.type !== 'file') {
      fail(MANIFEST_INVALID, `${itemWhere}.type must be "file"`, {
        reason: 'invalid_field',
        field: `${itemWhere}.type`,
      });
    }
    if (typeof entry.path !== 'string') {
      fail(MANIFEST_INVALID, `${itemWhere}.path must be a string`, {
        reason: 'invalid_type',
        field: `${itemWhere}.path`,
      });
    }
    const evidencePath = validatePublicPath(entry.path, `${itemWhere}.path`);
    if (typeof entry.sha256 !== 'string' || !SHA256_RE.test(entry.sha256)) {
      fail(MANIFEST_INVALID, `${itemWhere}.sha256 must be 64 lowercase hexadecimal characters`, {
        reason: 'invalid_field',
        field: `${itemWhere}.sha256`,
      });
    }
    return { type: 'file', path: evidencePath, sha256: entry.sha256 };
  });
}

function validateDocument(value, index, seenKeys) {
  const where = `documents[${index}]`;
  if (!isPlainObject(value)) {
    fail(MANIFEST_INVALID, `${where} must be an object`, {
      reason: 'invalid_type',
      field: where,
    });
  }
  assertKnownFields(value, DOCUMENT_FIELDS, where);
  assertRequiredFields(value, REQUIRED_DOCUMENT_FIELDS, where);

  if (!isName(value.key)) {
    fail(MANIFEST_INVALID, `${where}.key must match ^[a-z0-9][a-z0-9._-]{0,79}$`, {
      reason: 'invalid_field',
      field: `${where}.key`,
    });
  }
  if (seenKeys.has(value.key)) {
    fail(DUPLICATE_KEY, `Duplicate document key: ${value.key}`, {
      reason: 'duplicate_document_key',
      key: value.key,
      index,
    });
  }
  seenKeys.add(value.key);

  if (!KIND_SET.has(value.kind)) {
    fail(MANIFEST_INVALID, `${where}.kind is not a supported document kind`, {
      reason: 'invalid_field',
      field: `${where}.kind`,
    });
  }
  if (!isNonBlankString(value.title)) {
    fail(MANIFEST_INVALID, `${where}.title must be a non-empty string`, {
      reason: 'invalid_field',
      field: `${where}.title`,
    });
  }
  if (!isPositiveInteger(value.version)) {
    fail(MANIFEST_INVALID, `${where}.version must be an integer >= 1`, {
      reason: 'invalid_field',
      field: `${where}.version`,
    });
  }
  if (!STATUS_SET.has(value.status)) {
    fail(MANIFEST_INVALID, `${where}.status must be active, superseded or archived`, {
      reason: 'invalid_field',
      field: `${where}.status`,
    });
  }
  if (!Array.isArray(value.scopes) || value.scopes.length > SCOPES_MAX) {
    fail(MANIFEST_INVALID, `${where}.scopes must be an array of at most ${SCOPES_MAX} unique names`, {
      reason: 'invalid_field',
      field: `${where}.scopes`,
    });
  }
  const seenScopes = new Set();
  for (const scope of value.scopes) {
    if (!isName(scope) || seenScopes.has(scope)) {
      fail(MANIFEST_INVALID, `${where}.scopes must contain unique valid names`, {
        reason: 'invalid_scope',
        field: `${where}.scopes`,
      });
    }
    seenScopes.add(scope);
  }
  if (!isNonBlankString(value.source)) {
    fail(MANIFEST_INVALID, `${where}.source must be a non-empty string`, {
      reason: 'invalid_field',
      field: `${where}.source`,
    });
  }
  if (typeof value.path !== 'string') {
    fail(MANIFEST_INVALID, `${where}.path must be a string`, {
      reason: 'invalid_type',
      field: `${where}.path`,
    });
  }
  const documentPath = validatePublicPath(value.path, `${where}.path`);
  if (
    !isNonBlankString(value.summary) ||
    codePointLength(value.summary) < 1 ||
    codePointLength(value.summary) > SUMMARY_MAX_CODE_POINTS
  ) {
    fail(
      MANIFEST_INVALID,
      `${where}.summary must be a non-empty string of at most ${SUMMARY_MAX_CODE_POINTS} characters`,
      { reason: 'invalid_field', field: `${where}.summary` },
    );
  }
  const evidence = hasOwn(value, 'evidence')
    ? validateEvidence(value.evidence, `${where}.evidence`)
    : [];

  return {
    key: value.key,
    kind: value.kind,
    title: value.title,
    version: value.version,
    status: value.status,
    scopes: value.scopes.slice(),
    source: value.source,
    path: documentPath,
    summary: value.summary,
    evidence,
  };
}

function validateManifest(manifest) {
  if (!isPlainObject(manifest)) {
    fail(MANIFEST_INVALID, 'Manifest must be a JSON object', { reason: 'manifest_not_object' });
  }
  if (!hasOwn(manifest, 'format')) {
    fail(MANIFEST_INVALID, 'Manifest is missing format', {
      reason: 'missing_field',
      field: 'format',
    });
  }
  if (typeof manifest.format !== 'string') {
    fail(MANIFEST_INVALID, 'Manifest format must be a string', {
      reason: 'invalid_type',
      field: 'format',
    });
  }
  let mode;
  if (manifest.format === PUBLIC_FORMAT) mode = 'standard';
  else if (manifest.format === PUBLIC_DRAFT_FORMAT) mode = 'draft';
  else {
    fail(FORMAT_UNSUPPORTED, `Unsupported public object format: ${manifest.format}`, {
      format: manifest.format,
    });
  }

  assertKnownFields(manifest, TOP_LEVEL_FIELDS, 'manifest');
  assertRequiredFields(manifest, REQUIRED_TOP_LEVEL_FIELDS, 'manifest');
  if (!isName(manifest.project)) {
    fail(MANIFEST_INVALID, 'project must match ^[a-z0-9][a-z0-9._-]{0,79}$', {
      reason: 'invalid_field',
      field: 'project',
    });
  }
  if (!isPositiveInteger(manifest.revision)) {
    fail(MANIFEST_INVALID, 'revision must be an integer >= 1', {
      reason: 'invalid_field',
      field: 'revision',
    });
  }
  const appliesTo = validateAppliesTo(manifest.applies_to);
  if (typeof manifest.entrypoint !== 'string') {
    fail(MANIFEST_INVALID, 'entrypoint must be a string', {
      reason: 'invalid_type',
      field: 'entrypoint',
    });
  }
  const entrypoint = validatePublicPath(manifest.entrypoint, 'entrypoint');
  const officialTool = hasOwn(manifest, 'official_tool')
    ? validateOfficialTool(manifest.official_tool)
    : null;

  if (!Array.isArray(manifest.documents)) {
    fail(MANIFEST_INVALID, 'documents must be an array', {
      reason: 'invalid_type',
      field: 'documents',
    });
  }
  if (manifest.documents.length < 1 || manifest.documents.length > DOCUMENTS_MAX) {
    fail(MANIFEST_INVALID, `documents must contain between 1 and ${DOCUMENTS_MAX} entries`, {
      reason: 'invalid_field',
      field: 'documents',
    });
  }
  const seenKeys = new Set();
  const documents = manifest.documents.map((document, index) =>
    validateDocument(document, index, seenKeys),
  );
  if (!documents.some((document) => document.path === entrypoint)) {
    fail(MANIFEST_INVALID, 'entrypoint must equal the path of a declared document', {
      reason: 'entrypoint_not_document',
      field: 'entrypoint',
    });
  }

  return {
    format: manifest.format,
    mode,
    project: manifest.project,
    revision: manifest.revision,
    applies_to: appliesTo,
    entrypoint,
    official_tool: officialTool,
    documents,
  };
}

function invalidJson(reason, position) {
  throw new PublicObjectError(MANIFEST_INVALID, `Invalid manifest JSON: ${reason}`, {
    reason: 'invalid_json',
    detail: reason,
    position,
  });
}

/**
 * A small RFC 8259 parser is used instead of plain JSON.parse so duplicate
 * object member names are rejected before the later one can hide the earlier.
 */
function parseStrictJson(text) {
  const length = text.length;
  let position = 0;
  const numberRe = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

  function skipWhitespace() {
    while (position < length) {
      const code = text.charCodeAt(position);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) position += 1;
      else break;
    }
  }

  function parseString() {
    const start = position;
    position += 1;
    while (position < length) {
      const code = text.charCodeAt(position);
      if (code === 0x22) {
        position += 1;
        try {
          return JSON.parse(text.slice(start, position));
        } catch {
          return invalidJson('invalid_string', start);
        }
      }
      if (code === 0x5c) {
        position += 1;
        if (position >= length) invalidJson('unterminated_escape', start);
        const escape = text[position];
        if (escape === 'u') {
          for (let offset = 1; offset <= 4; offset += 1) {
            const hex = text.charCodeAt(position + offset);
            const isHex =
              (hex >= 0x30 && hex <= 0x39) ||
              (hex >= 0x41 && hex <= 0x46) ||
              (hex >= 0x61 && hex <= 0x66);
            if (!isHex) invalidJson('invalid_unicode_escape', position - 1);
          }
          position += 5;
        } else if ('"\\/bfnrt'.includes(escape)) {
          position += 1;
        } else {
          invalidJson('invalid_escape', position - 1);
        }
      } else if (code < 0x20) {
        invalidJson('control_character_in_string', position);
      } else {
        position += 1;
      }
    }
    return invalidJson('unterminated_string', start);
  }

  function parseNumber() {
    numberRe.lastIndex = position;
    const match = numberRe.exec(text);
    if (!match) return invalidJson('invalid_number', position);
    position = numberRe.lastIndex;
    return Number(match[0]);
  }

  function parseArray(depth, pathParts) {
    position += 1;
    const array = [];
    skipWhitespace();
    if (text[position] === ']') {
      position += 1;
      return array;
    }
    while (position < length) {
      array.push(parseValue(depth + 1, pathParts.concat(String(array.length))));
      skipWhitespace();
      if (text[position] === ',') {
        position += 1;
        continue;
      }
      if (text[position] === ']') {
        position += 1;
        return array;
      }
      invalidJson('expected_comma_or_closing_bracket', position);
    }
    return invalidJson('unterminated_array', position);
  }

  function parseObject(depth, pathParts) {
    position += 1;
    const object = {};
    skipWhitespace();
    if (text[position] === '}') {
      position += 1;
      return object;
    }
    while (position < length) {
      skipWhitespace();
      if (text[position] !== '"') invalidJson('expected_object_key', position);
      const key = parseString();
      if (hasOwn(object, key)) {
        const memberPath = pathParts.concat(key).join('.');
        throw new PublicObjectError(DUPLICATE_KEY, `Duplicate JSON key in manifest: ${memberPath}`, {
          reason: 'duplicate_json_key',
          key,
          path: memberPath,
        });
      }
      skipWhitespace();
      if (text[position] !== ':') invalidJson('expected_colon', position);
      position += 1;
      const value = parseValue(depth + 1, pathParts.concat(key));
      Object.defineProperty(object, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      skipWhitespace();
      if (text[position] === ',') {
        position += 1;
        continue;
      }
      if (text[position] === '}') {
        position += 1;
        return object;
      }
      invalidJson('expected_comma_or_closing_brace', position);
    }
    return invalidJson('unterminated_object', position);
  }

  function parseValue(depth, pathParts) {
    if (depth > 64) invalidJson('nesting_too_deep', position);
    skipWhitespace();
    if (position >= length) invalidJson('unexpected_end', position);
    const character = text[position];
    if (character === '{') return parseObject(depth, pathParts);
    if (character === '[') return parseArray(depth, pathParts);
    if (character === '"') return parseString();
    if (character === 't' && text.startsWith('true', position)) {
      position += 4;
      return true;
    }
    if (character === 'f' && text.startsWith('false', position)) {
      position += 5;
      return false;
    }
    if (character === 'n' && text.startsWith('null', position)) {
      position += 4;
      return null;
    }
    if (character === '-' || (character >= '0' && character <= '9')) return parseNumber();
    return invalidJson('unexpected_token', position);
  }

  const value = parseValue(0, []);
  skipWhitespace();
  if (position !== length) invalidJson('trailing_characters', position);
  return value;
}

function decodeUtf8Strict(bytes, fileLabel, relativePath) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    fail(MANIFEST_INVALID, `${fileLabel} must not start with a UTF-8 BOM`, {
      reason: 'utf8_bom',
      file: fileLabel,
      path: relativePath,
    });
  }
  try {
    return UTF8_STRICT.decode(bytes);
  } catch {
    fail(MANIFEST_INVALID, `${fileLabel} is not valid UTF-8`, {
      reason: 'invalid_utf8',
      file: fileLabel,
      path: relativePath,
    });
  }
}

function validateUtf8Strict(bytes, fileLabel, relativePath) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    fail(MANIFEST_INVALID, `${fileLabel} must not start with a UTF-8 BOM`, {
      reason: 'utf8_bom',
      file: fileLabel,
      path: relativePath,
    });
  }
  if (!isUtf8(bytes)) {
    fail(MANIFEST_INVALID, `${fileLabel} is not valid UTF-8`, {
      reason: 'invalid_utf8',
      file: fileLabel,
      path: relativePath,
    });
  }
}

function wrapFsError(error, fallbackCode, message, details = {}) {
  if (error instanceof PublicObjectError) return error;
  const systemCode = error && typeof error === 'object' ? error.code : undefined;
  if (systemCode === 'ENOENT' || systemCode === 'ENOTDIR') {
    return new PublicObjectError(FILE_MISSING, message, {
      ...details,
      reason: 'missing',
      system_code: systemCode,
    });
  }
  if (systemCode === 'ELOOP') {
    return new PublicObjectError(SYMLINK_REJECTED, message, {
      ...details,
      reason: 'symlink',
      system_code: systemCode,
    });
  }
  if (systemCode === 'EACCES' || systemCode === 'EPERM') {
    return new PublicObjectError(FILE_MISSING, message, {
      ...details,
      reason: 'unreadable',
      system_code: systemCode,
    });
  }
  return new PublicObjectError(fallbackCode, message, {
    ...details,
    reason: details.reason ?? 'filesystem_error',
    system_code: systemCode,
  });
}

/**
 * lstat every component of an absolute root path. Root directories are a
 * trust boundary, so unlike declared document paths they are never allowed to
 * pass through a symlink, junction, or other detectable reparse alias.
 */
function validateRootChain(resolvedPath) {
  const filesystemRoot = path.parse(resolvedPath).root;
  const remainder = resolvedPath.slice(filesystemRoot.length);
  const segments = remainder.split(path.sep).filter((segment) => segment.length > 0);
  const prefixes = [filesystemRoot];
  let current = filesystemRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    prefixes.push(current);
  }

  let finalStats = null;
  for (let index = 0; index < prefixes.length; index += 1) {
    const component = prefixes[index];
    let stats;
    try {
      stats = lstatSync(component);
    } catch (error) {
      throw wrapFsError(error, FILE_MISSING, 'Restaurant root path is missing or unreadable', {
        path: resolvedPath,
        component,
        reason: 'missing_root',
      });
    }
    if (stats.isSymbolicLink()) {
      fail(
        SYMLINK_REJECTED,
        `Restaurant root path contains a symlink or junction: ${component}`,
        {
          path: resolvedPath,
          component,
          reason: index === prefixes.length - 1 ? 'root_link' : 'ancestor_link',
        },
      );
    }
    if (!stats.isDirectory()) {
      fail(PATH_INVALID, `Restaurant root path component is not a directory: ${component}`, {
        path: resolvedPath,
        component,
        reason: index === prefixes.length - 1 ? 'root_not_directory' : 'not_directory',
      });
    }
    finalStats = stats;
  }
  return finalStats;
}

function resolveRootDirectory(rootInput) {
  if (
    typeof rootInput !== 'string' ||
    rootInput.trim().length === 0 ||
    rootInput.includes('\u0000')
  ) {
    fail(PATH_INVALID, 'root must be a non-empty path string', { argument: 'root' });
  }
  let resolved;
  try {
    resolved = path.resolve(rootInput);
  } catch {
    fail(PATH_INVALID, 'root is not a valid path', { argument: 'root' });
  }

  const entry = validateRootChain(resolved);
  let realRoot;
  try {
    realRoot = realpathSync.native(resolved);
  } catch (error) {
    throw wrapFsError(error, FILE_MISSING, 'Restaurant root cannot be resolved', {
      path: resolved,
      reason: 'missing_root',
    });
  }
  if (treeKey(path.resolve(realRoot)) !== treeKey(resolved)) {
    fail(PATH_INVALID, 'Restaurant root does not resolve to its literal canonical path', {
      path: resolved,
      real_root: realRoot,
      reason: 'root_not_canonical',
    });
  }
  const canonicalEntry = validateRootChain(realRoot);

  let fd;
  try {
    fd = openSync(resolved, READ_FLAGS);
    const opened = fstatSync(fd);
    if (!opened.isDirectory()) {
      fail(PATH_INVALID, 'Restaurant root is not a directory', {
        path: resolved,
        reason: 'root_not_directory',
      });
    }
    if (
      opened.dev !== entry.dev ||
      opened.ino !== entry.ino ||
      opened.dev !== canonicalEntry.dev ||
      opened.ino !== canonicalEntry.ino
    ) {
      fail(SYMLINK_REJECTED, 'Restaurant root identity changed while it was being validated', {
        path: resolved,
        real_root: realRoot,
        reason: 'root_changed_during_validation',
      });
    }
    const afterEntry = validateRootChain(resolved);
    if (
      afterEntry.isSymbolicLink() ||
      afterEntry.dev !== opened.dev ||
      afterEntry.ino !== opened.ino
    ) {
      fail(SYMLINK_REJECTED, 'Restaurant root identity changed while it was being validated', {
        path: resolved,
        real_root: realRoot,
        reason: 'root_changed_during_validation',
      });
    }
  } catch (error) {
    throw wrapFsError(error, PATH_INVALID, 'Unable to validate the restaurant root directory', {
      path: resolved,
      reason: 'root_unreadable',
    });
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Closing the read-only directory handle must not hide the primary result.
      }
    }
  }
  return { requested: resolved, realRoot };
}

function isWithinRoot(root, target) {
  const relative = path.relative(root, target);
  return (
    relative.length > 0 &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * Walk every POSIX component with lstat. Links are never followed and every
 * file in the chain must be a directory (or the final ordinary file).
 */
function resolveFileStrict(rootReal, relativePath) {
  const segments = relativePath.split('/');
  let current = rootReal;
  let stats;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    try {
      stats = lstatSync(current);
    } catch (error) {
      throw wrapFsError(error, FILE_MISSING, `Cannot access public path: ${relativePath}`, {
        path: relativePath,
        reason: 'unreadable',
      });
    }
    if (stats.isSymbolicLink()) {
      fail(SYMLINK_REJECTED, `Symbolic links and junctions are not allowed: ${relativePath}`, {
        path: relativePath,
        reason: 'symlink',
      });
    }
    if (index < segments.length - 1) {
      if (!stats.isDirectory()) {
        fail(PATH_INVALID, `Path component is not a directory: ${relativePath}`, {
          path: relativePath,
          reason: 'not_directory',
        });
      }
    } else {
      if (!stats.isFile()) {
        fail(PATH_INVALID, `Public path is not an ordinary file: ${relativePath}`, {
          path: relativePath,
          reason: 'not_regular',
        });
      }
      if (stats.nlink !== 1) {
        fail(SYMLINK_REJECTED, `Hard-linked files are not allowed: ${relativePath}`, {
          path: relativePath,
          reason: 'hard_link',
        });
      }
    }
  }

  let real;
  try {
    real = realpathSync.native(current);
  } catch (error) {
    throw wrapFsError(error, FILE_MISSING, `Cannot resolve public path: ${relativePath}`, {
      path: relativePath,
      reason: 'unreadable',
    });
  }
  if (!isWithinRoot(rootReal, real)) {
    fail(PATH_INVALID, `Public path resolves outside the allowed root: ${relativePath}`, {
      path: relativePath,
      reason: 'path_escapes_root',
    });
  }
  return { abs: current, real, relative: relativePath, stat: stats };
}

function withOpenRegularFile(info, consume) {
  let fd;
  try {
    fd = openSync(info.abs, READ_FLAGS);
    const opened = fstatSync(fd);
    if (!opened.isFile()) {
      fail(PATH_INVALID, `Public path is not an ordinary file: ${info.relative}`, {
        path: info.relative,
        reason: 'not_regular',
      });
    }
    if (opened.nlink !== 1) {
      fail(SYMLINK_REJECTED, `Hard-linked files are not allowed: ${info.relative}`, {
        path: info.relative,
        reason: 'hard_link',
      });
    }
    if (
      info.stat &&
      (info.stat.dev !== opened.dev ||
        info.stat.ino !== opened.ino ||
        info.stat.size !== opened.size ||
        info.stat.mtimeMs !== opened.mtimeMs)
    ) {
      fail(SYMLINK_REJECTED, `File changed while being read: ${info.relative}`, {
        path: info.relative,
        reason: 'changed_during_read',
      });
    }
    return consume(fd, opened);
  } catch (error) {
    throw wrapFsError(error, FILE_MISSING, `Unable to read public file: ${info.relative}`, {
      path: info.relative,
      reason: 'unreadable',
    });
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Closing a read-only handle must not hide the primary result/error.
      }
    }
  }
}

function sizeExceeded(relativePath, limit, size) {
  return new PublicObjectError(
    SIZE_EXCEEDED,
    `Public file exceeds its size limit (${limit} bytes): ${relativePath}`,
    { path: relativePath, limit, size },
  );
}

function fileChangedDuringRead(relativePath) {
  return new PublicObjectError(SYMLINK_REJECTED, `File changed while being read: ${relativePath}`, {
    path: relativePath,
    reason: 'changed_during_read',
  });
}

function readLimitedBytes(info, maxBytes) {
  if (typeof info.stat.size === 'number' && info.stat.size > maxBytes) {
    throw sizeExceeded(info.relative, maxBytes, info.stat.size);
  }
  return withOpenRegularFile(info, (fd, opened) => {
    if (opened.size > maxBytes) throw sizeExceeded(info.relative, maxBytes, opened.size);
    const size = opened.size;
    // Allocate only the size fstat reported. The previous implementation
    // reserved maxBytes + 1 for every document, which made a tiny manifest
    // retain about 100 MiB of array buffers even for ordinary inspect/list/read.
    const buffer = size === 0 ? Buffer.alloc(0) : Buffer.allocUnsafe(size);
    let total = 0;
    while (total < size) {
      let bytesRead;
      try {
        bytesRead = readSync(fd, buffer, total, size - total, total);
      } catch (error) {
        throw wrapFsError(error, FILE_MISSING, `Unable to read public file: ${info.relative}`, {
          path: info.relative,
          reason: 'unreadable',
        });
      }
      if (bytesRead === 0) throw fileChangedDuringRead(info.relative);
      total += bytesRead;
    }

    // Detect a file that grew after fstat without reserving maxBytes + 1.
    const probe = Buffer.allocUnsafe(1);
    let extra;
    try {
      extra = readSync(fd, probe, 0, 1, size);
    } catch (error) {
      throw wrapFsError(error, FILE_MISSING, `Unable to read public file: ${info.relative}`, {
        path: info.relative,
        reason: 'unreadable',
      });
    }
    const after = fstatSync(fd);
    if (after.size > maxBytes) throw sizeExceeded(info.relative, maxBytes, after.size);
    if (extra > 0) throw fileChangedDuringRead(info.relative);
    if (
      after.dev !== opened.dev ||
      after.ino !== opened.ino ||
      after.size !== opened.size ||
      after.mtimeMs !== opened.mtimeMs
    ) {
      throw fileChangedDuringRead(info.relative);
    }
    return buffer;
  });
}

function sha256OfRegularFile(info) {
  return withOpenRegularFile(info, (fd) => {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  });
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function assertNoUnexpectedEntries(rootReal, documents) {
  const allowedFiles = new Set([MANIFEST_FILE]);
  const allowedDirectories = new Set();
  for (const document of documents) {
    allowedFiles.add(treeKey(document.path));
    const parts = document.path.split('/');
    for (let index = 1; index < parts.length; index += 1) {
      allowedDirectories.add(treeKey(parts.slice(0, index).join('/')));
    }
  }

  function visit(directory, relativeDirectory) {
    let names;
    try {
      names = readdirSync(directory);
    } catch (error) {
      throw wrapFsError(error, MANIFEST_INVALID, 'Cannot scan the public object directory', {
        path: relativeDirectory || '.',
        reason: 'unreadable',
      });
    }
    names.sort();
    for (const name of names) {
      const relative = relativeDirectory ? `${relativeDirectory}/${name}` : name;
      const relativeKey = treeKey(relative);
      const absolute = path.join(directory, name);
      let stats;
      try {
        stats = lstatSync(absolute);
      } catch (error) {
        throw wrapFsError(error, MANIFEST_INVALID, 'Cannot inspect a public object entry', {
          path: relative,
          reason: 'unreadable',
        });
      }
      if (stats.isSymbolicLink()) {
        fail(SYMLINK_REJECTED, `Symbolic links and junctions are not allowed: ${relative}`, {
          path: relative,
          reason: 'symlink',
        });
      }
      if (stats.isDirectory()) {
        if (!allowedDirectories.has(relativeKey)) {
          fail(MANIFEST_INVALID, `Unexpected directory in standard public object: ${relative}`, {
            reason: 'unexpected_entry',
            path: relative,
            type: 'directory',
          });
        }
        visit(absolute, relative);
      } else if (stats.isFile()) {
        if (!allowedFiles.has(relativeKey)) {
          fail(MANIFEST_INVALID, `Unexpected file in standard public object: ${relative}`, {
            reason: 'unexpected_entry',
            path: relative,
            type: 'file',
          });
        }
        if (stats.nlink !== 1) {
          fail(SYMLINK_REJECTED, `Hard-linked files are not allowed: ${relative}`, {
            path: relative,
            reason: 'hard_link',
          });
        }
      } else {
        fail(PATH_INVALID, `Public path is not an ordinary file or directory: ${relative}`, {
          path: relative,
          reason: 'not_regular',
        });
      }
    }
  }

  visit(rootReal, '');
}

function evaluateEvidence(parentRoot, evidence) {
  try {
    const info = resolveFileStrict(parentRoot, evidence.path);
    const actual = sha256OfRegularFile(info);
    if (actual === evidence.sha256) {
      return { type: 'file', ref: evidence.path, status: 'fresh' };
    }
    return { type: 'file', ref: evidence.path, status: 'stale', detail: 'changed' };
  } catch (error) {
    if (error instanceof PublicObjectError) {
      const reason = error.details && error.details.reason;
      if (error.code === FILE_MISSING) {
        if (reason === 'missing') {
          return { type: 'file', ref: evidence.path, status: 'stale', detail: 'missing' };
        }
        return { type: 'file', ref: evidence.path, status: 'unknown', detail: 'unreadable' };
      }
      if (error.code === SYMLINK_REJECTED) {
        return { type: 'file', ref: evidence.path, status: 'unknown', detail: 'unsafe_path' };
      }
      if (error.code === PATH_INVALID) {
        const detail = reason === 'not_regular' ? 'not_a_file' : 'unsafe_path';
        return { type: 'file', ref: evidence.path, status: 'unknown', detail };
      }
    }
    return { type: 'file', ref: evidence.path, status: 'unknown', detail: 'unreadable' };
  }
}

function freshnessFor(parentRoot, evidence) {
  if (evidence.length === 0) return { status: 'none', checks: [] };
  const checks = evidence.map((entry) => evaluateEvidence(parentRoot, entry));
  let status = 'fresh';
  if (checks.some((check) => check.status === 'stale')) status = 'stale';
  else if (checks.some((check) => check.status === 'unknown')) status = 'unknown';
  return { status, checks };
}

function reviewStatusFor(mode, freshnessStatus) {
  if (mode === 'draft') return 'unverified';
  if (freshnessStatus === 'fresh') return 'current';
  if (freshnessStatus === 'stale' || freshnessStatus === 'unknown') return 'pending_review';
  return 'unverified';
}

/**
 * Read and validate one public object. Nothing is ever written, repaired,
 * refreshed, fetched or executed.
 */
function loadPublicObject(
  rootInput,
  { capture = false, keepBodies = 'none', wantedKey = null } = {},
) {
  const { realRoot } = resolveRootDirectory(rootInput);
  const manifestInfo = resolveFileStrict(realRoot, MANIFEST_FILE);
  const manifestBytes = readLimitedBytes(manifestInfo, MANIFEST_MAX_BYTES);
  const manifestText = decodeUtf8Strict(manifestBytes, 'manifest', MANIFEST_FILE);
  const manifestJson = parseStrictJson(manifestText);
  const model = validateManifest(manifestJson);

  const parentRoot = path.dirname(realRoot);
  const documents = model.documents.map((metadata) => {
    const info = resolveFileStrict(realRoot, metadata.path);
    const bytes = readLimitedBytes(info, DOCUMENT_MAX_BYTES);
    const shouldKeepBody =
      capture ||
      keepBodies === 'all' ||
      (keepBodies === 'active' && metadata.status === 'active') ||
      (keepBodies === 'key' && metadata.status === 'active' && metadata.key === wantedKey);
    let body;
    if (shouldKeepBody) {
      body = decodeUtf8Strict(bytes, 'document', metadata.path);
    } else {
      validateUtf8Strict(bytes, 'document', metadata.path);
    }
    const freshness = freshnessFor(parentRoot, metadata.evidence);
    const document = {
      ...metadata,
      freshness,
      review_status: reviewStatusFor(model.mode, freshness.status),
    };
    if (shouldKeepBody) document.body = body;
    if (capture) {
      document.bytes = bytes;
      document.sha256 = sha256Hex(bytes);
    }
    return document;
  });
  if (model.mode === 'standard') assertNoUnexpectedEntries(realRoot, model.documents);
  const warnings =
    model.mode === 'draft'
      ? [
          {
            code: 'PUBLIC_LEGACY_DRAFT',
            message:
              'Legacy draft preview: read-only and unverified, not an approved publication candidate.',
          },
        ]
      : [];
  const needsReview =
    model.mode === 'draft' || documents.some((document) => document.review_status !== 'current');

  const result = {
    ...model,
    root: realRoot,
    documents,
    warnings,
    needs_review: needsReview,
  };
  if (capture) {
    result.manifest = {
      path: MANIFEST_FILE,
      bytes: manifestBytes,
      sha256: sha256Hex(manifestBytes),
    };
  }
  return result;
}

function copyFreshness(freshness) {
  return { status: freshness.status, checks: freshness.checks.map((check) => ({ ...check })) };
}

function inspectDocument(document) {
  return {
    key: document.key,
    kind: document.kind,
    title: document.title,
    version: document.version,
    status: document.status,
    scopes: document.scopes.slice(),
    source: document.source,
    path: document.path,
    summary: document.summary,
    evidence: document.evidence.map((entry) => ({ ...entry })),
    freshness: copyFreshness(document.freshness),
    review_status: document.review_status,
  };
}

function buildInspection(snapshot) {
  const result = {
    ok: true,
    root: snapshot.root,
    format: snapshot.format,
    mode: snapshot.mode,
    project: snapshot.project,
    revision: snapshot.revision,
    entrypoint: snapshot.entrypoint,
    applies_to: { ...snapshot.applies_to },
  };
  if (snapshot.official_tool !== null) {
    result.official_tool = { ...snapshot.official_tool };
  }
  result.documents = snapshot.documents.map(inspectDocument);
  result.warnings = snapshot.warnings.map((warning) => ({ ...warning }));
  result.needs_review = snapshot.needs_review;
  return result;
}

/**
 * Inspect a public object and return metadata plus freshness. Synchronous and
 * strictly read-only.
 */
export function inspectPublicObject(options = {}) {
  assertOptions(options);
  return buildInspection(loadPublicObject(options.root));
}

/**
 * Read the manifest and every declared document exactly once, validate them,
 * and return the verified inspection together with the exact raw bytes used
 * for that inspection. Callers that need a consistent preview/staging view
 * should consume only these returned buffers and this inspection; re-reading
 * the filesystem would reintroduce a TOCTOU window.
 *
 * `root` is the positional restaurant-directory path (the directory that
 * contains manifest.json). The returned buffers are fresh, exact-size buffers
 * owned by the caller and are not live views of the filesystem. Freshness
 * values are as-of-capture and this function never writes,
 * repairs, refreshes, executes, or fetches anything.
 *
 * @param {string} root
 * @returns {{
 *   ok: true,
 *   root: string,
 *   inspection: object,
 *   manifest: {path: string, bytes: Buffer, sha256: string, size: number},
 *   documents: Array<{key: string, path: string, bytes: Buffer, sha256: string, size: number, body: string}>
 * }}
 */
export function capturePublicObjectSnapshot(root) {
  const captured = loadPublicObject(root, { capture: true });
  const inspection = buildInspection(captured);
  const manifestBytes = captured.manifest.bytes;
  return {
    ok: true,
    root: captured.root,
    inspection,
    manifest: {
      path: captured.manifest.path,
      bytes: manifestBytes,
      sha256: captured.manifest.sha256,
      size: manifestBytes.length,
    },
    documents: captured.documents.map((document) => {
      return {
        key: document.key,
        path: document.path,
        bytes: document.bytes,
        sha256: document.sha256,
        size: document.bytes.length,
        body: document.body,
      };
    }),
  };
}

function listItem(document) {
  return {
    key: document.key,
    kind: document.kind,
    title: document.title,
    version: document.version,
    status: document.status,
    scopes: document.scopes.slice(),
    source: document.source,
    path: document.path,
    summary: document.summary,
    evidence: document.evidence.map((entry) => ({ ...entry })),
    freshness_status: document.freshness.status,
    review_status: document.review_status,
    headings: extractHeadings(document.body),
  };
}

function compareKeys(left, right) {
  if (left.key < right.key) return -1;
  if (left.key > right.key) return 1;
  return 0;
}

/**
 * List active published documents. Bodies are only used in memory for query
 * matching and heading extraction; they are never included in returned items.
 */
export function listPublicDocuments(options = {}) {
  assertOptions(options);
  const {
    root,
    query = '',
    kind,
    scope,
    limit = 20,
    offset = 0,
  } = options;
  if (typeof query !== 'string') {
    fail(ARGUMENT_INVALID, 'query must be a string', { argument: 'query' });
  }
  if (kind !== undefined && !KIND_SET.has(kind)) {
    fail(ARGUMENT_INVALID, 'kind must be a supported document kind', { argument: 'kind' });
  }
  if (scope !== undefined && !isName(scope)) {
    fail(ARGUMENT_INVALID, 'scope must match ^[a-z0-9][a-z0-9._-]{0,79}$', {
      argument: 'scope',
    });
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    fail(ARGUMENT_INVALID, 'limit must be an integer between 1 and 100', { argument: 'limit' });
  }
  if (!Number.isSafeInteger(offset) || offset < 0) {
    fail(ARGUMENT_INVALID, 'offset must be an integer >= 0', { argument: 'offset' });
  }

  const snapshot = loadPublicObject(root, { keepBodies: 'active' });
  const sorted = snapshot.documents.slice().sort(compareKeys);
  const needle = query.toLowerCase();
  const matching = sorted.filter((document) => {
    if (document.status !== 'active') return false;
    if (kind !== undefined && document.kind !== kind) return false;
    if (scope !== undefined && !document.scopes.includes(scope)) return false;
    if (needle.length === 0) return true;
    return [document.key, document.title, document.body, document.summary].some((text) =>
      text.toLowerCase().includes(needle),
    );
  });
  const archived = sorted.filter((document) => document.status === 'archived');
  return {
    ok: true,
    domain: 'published',
    project: snapshot.project,
    revision: snapshot.revision,
    total: matching.length,
    items: matching.slice(offset, offset + limit).map(listItem),
    archived_count: archived.length,
    archived_keys: archived.map((document) => document.key),
  };
}

/**
 * Read one active published document, including its body and current
 * freshness. Inactive or missing keys are reported as PUBLIC_NOT_FOUND.
 */
export function readPublicDocument(options = {}) {
  assertOptions(options);
  const key = options.key;
  const snapshot = loadPublicObject(options.root, { keepBodies: 'key', wantedKey: key });
  const document =
    typeof key === 'string' && key.length > 0
      ? snapshot.documents.find((candidate) => candidate.key === key && candidate.status === 'active')
      : undefined;
  if (!document) {
    fail(NOT_FOUND, `Public document is not available: ${typeof key === 'string' ? key : '<invalid key>'}`, {
      key: typeof key === 'string' ? key : null,
    });
  }
  return {
    ok: true,
    domain: 'published',
    project: snapshot.project,
    revision: snapshot.revision,
    doc: {
      key: document.key,
      kind: document.kind,
      title: document.title,
      version: document.version,
      status: document.status,
      scopes: document.scopes.slice(),
      source: document.source,
      path: document.path,
      summary: document.summary,
      evidence: document.evidence.map((entry) => ({ ...entry })),
      body: document.body,
    },
    freshness: copyFreshness(document.freshness),
    review_status: document.review_status,
  };
}
