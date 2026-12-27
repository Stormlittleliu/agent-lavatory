/**
 * Extract modified paths from a raw Codex apply_patch command.
 *
 * Pure function: performs no file-system or network access, keeps no patch
 * content, and leaves path traversal checks to the downstream core.
 */

const MAX_PATCH_BYTES = 256 * 1024;
const MAX_PATHS = 32;

const BEGIN_PATCH = '*** Begin Patch';
const END_PATCH = '*** End Patch';
const END_OF_FILE = '*** End of File';

const UPDATE_PREFIX = '*** Update File: ';
const ADD_PREFIX = '*** Add File: ';
const DELETE_PREFIX = '*** Delete File: ';
const MOVE_PREFIX = '*** Move to: ';
const MOVE_MARKER = '*** Move to:';

const FILE_HEADER_PREFIXES = [UPDATE_PREFIX, ADD_PREFIX, DELETE_PREFIX];
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

function isFileHeaderStart(line) {
  return FILE_HEADER_PREFIXES.some((prefix) => line.startsWith(prefix));
}

function parsePathHeader(line, prefix) {
  if (!line.startsWith(prefix)) return null;
  const candidate = line.slice(prefix.length).trim();
  if (!candidate || CONTROL_CHAR_RE.test(candidate)) return null;
  return candidate;
}

/**
 * @param {unknown} command
 * @returns {string[]}
 */
export function extractPatchPaths(command) {
  if (typeof command !== 'string' || command.length === 0) return [];
  if (command.length > MAX_PATCH_BYTES) return [];
  if (Buffer.byteLength(command, 'utf8') > MAX_PATCH_BYTES) return [];

  const normalized = command.replace(/\r\n/g, '\n');
  if (normalized.includes('\r')) return [];

  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length < 2) return [];
  if (lines[0] !== BEGIN_PATCH || lines[lines.length - 1] !== END_PATCH) return [];

  const body = lines.slice(1, -1);
  const paths = [];
  const seen = new Set();

  const recordPath = (value) => {
    if (paths.length >= MAX_PATHS || seen.has(value)) return;
    seen.add(value);
    paths.push(value);
  };

  let index = 0;

  while (index < body.length) {
    const line = body[index];

    if (line.startsWith(UPDATE_PREFIX)) {
      const filePath = parsePathHeader(line, UPDATE_PREFIX);
      if (filePath === null) return [];
      recordPath(filePath);
      index += 1;

      if (index < body.length && body[index].startsWith(MOVE_PREFIX)) {
        const movePath = parsePathHeader(body[index], MOVE_PREFIX);
        if (movePath === null) return [];
        recordPath(movePath);
        index += 1;
      }

      if (index < body.length && body[index].startsWith(MOVE_MARKER)) return [];

      let inHunk = false;
      while (index < body.length) {
        const current = body[index];
        if (isFileHeaderStart(current)) break;
        if (current.startsWith(MOVE_MARKER)) return [];
        if (current === END_OF_FILE) {
          if (!inHunk) return [];
          index += 1;
          continue;
        }
        if (current === '@@' || current.startsWith('@@ ')) {
          inHunk = true;
          index += 1;
          continue;
        }
        if (current.startsWith(' ') || current.startsWith('+') || current.startsWith('-')) {
          inHunk = true;
          index += 1;
          continue;
        }
        return [];
      }
      continue;
    }

    if (line.startsWith(ADD_PREFIX)) {
      const filePath = parsePathHeader(line, ADD_PREFIX);
      if (filePath === null) return [];
      recordPath(filePath);
      index += 1;

      while (index < body.length) {
        const current = body[index];
        if (isFileHeaderStart(current)) break;
        if (current.startsWith('+')) {
          index += 1;
          continue;
        }
        return [];
      }
      continue;
    }

    if (line.startsWith(DELETE_PREFIX)) {
      const filePath = parsePathHeader(line, DELETE_PREFIX);
      if (filePath === null) return [];
      recordPath(filePath);
      index += 1;

      while (index < body.length) {
        const current = body[index];
        if (isFileHeaderStart(current)) break;
        return [];
      }
      continue;
    }

    return [];
  }

  return paths;
}
