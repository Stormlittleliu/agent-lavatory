import path from 'node:path';
import { getHostDescriptor } from '../core/passive-contract.mjs';
import { extractPatchPaths } from './codex-paths.mjs';

const MAX_TOOL_CALLS = 32;
const MAX_PATHS = 16;
const MAX_PATH_LENGTH = 4096;
const MAX_CWD_LENGTH = 4096;
const MAX_ID_LENGTH = 256;
const CONTROL_RE = /[\0-\x1f\x7f]/;
const SELF_TOOL_RE = /lavatory/i;
const SAFE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

const READ_TOOLS = new Set([
  'read',
  'readfile',
  'readfiles',
  'readmanyfiles',
  'viewfile',
  'notebookread',
]);
const WRITE_TOOLS = new Set([
  'write',
  'writefile',
  'writetofile',
  'createfile',
  'savefile',
  'newfile',
]);
const EDIT_TOOLS = new Set([
  'edit',
  'editfile',
  'multiedit',
  'replace',
  'replacefilecontent',
  'replaceinfile',
  'replacetext',
  'strreplace',
  'strreplacefile',
  'strreplaceeditor',
  'notebookedit',
  'modifyfile',
  'updatefile',
]);

const PATH_FIELDS = [
  'file_path',
  'filePath',
  'path',
  'Path',
  'notebook_path',
  'notebookPath',
  'target_file',
  'targetFile',
  'TargetFile',
  'absolute_path',
  'absolutePath',
  'AbsolutePath',
  'paths',
  'files',
  'file',
  'filename',
];

const UNSUPPORTED_CAPABILITY = Object.freeze({
  observation: 'unsupported',
  preview: 'unsupported',
  delivery: 'unsupported',
});

export function describePassiveHost(host) {
  const descriptor = getHostDescriptor(host);
  return descriptor ? descriptor.capability : UNSUPPORTED_CAPABILITY;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanId(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > MAX_ID_LENGTH || CONTROL_RE.test(text)) return '';
  return text;
}

function isAbsolutePath(value) {
  return path.posix.isAbsolute(value) || path.win32.isAbsolute(value);
}

function isFailed(value) {
  if (!isObject(value)) return false;
  if (value.is_error === true || value.isError === true || value.failed === true) return true;
  if (value.success === false || value.ok === false) return true;
  if (value.error !== undefined && value.error !== null && value.error !== false && value.error !== '') return true;
  if (typeof value.status === 'string' && /^(?:error|failed|failure)$/i.test(value.status.trim())) return true;
  if (typeof value.exit_code === 'number' && value.exit_code !== 0) return true;
  if (typeof value.exitCode === 'number' && value.exitCode !== 0) return true;
  return false;
}

function isWhitelistedTool(toolName) {
  const canonical = toolName.toLowerCase().replace(/[-_\s]/g, '');
  return READ_TOOLS.has(canonical) || WRITE_TOOLS.has(canonical) || EDIT_TOOLS.has(canonical);
}

function canonicalToolName(toolName) {
  return toolName.toLowerCase().replace(/[-_\s]/g, '');
}

function addPath(paths, seen, value) {
  if (paths.length >= MAX_PATHS || typeof value !== 'string') return;
  const text = value.trim();
  if (!text || text.length > MAX_PATH_LENGTH || CONTROL_RE.test(text)) return;
  if (seen.has(text)) return;
  seen.add(text);
  paths.push(text);
}

function collectPaths(toolInput, paths, seen) {
  if (!isObject(toolInput)) return;
  for (const field of PATH_FIELDS) {
    if (paths.length >= MAX_PATHS) return;
    if (!Object.hasOwn(toolInput, field)) continue;
    const value = toolInput[field];
    if (typeof value === 'string') {
      addPath(paths, seen, value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (paths.length >= MAX_PATHS) return;
        if (typeof item === 'string') addPath(paths, seen, item);
      }
    }
  }
}

function failedResponse(call) {
  return (
    isFailed(call) ||
    isFailed(call.tool_response) ||
    isFailed(call.tool_result) ||
    isFailed(call.result)
  );
}

export function normalize(host, payload) {
  const descriptor = getHostDescriptor(host);
  if (!descriptor || !isObject(payload) || isFailed(payload)) return null;

  if (Object.hasOwn(payload, 'hook_event_name') && payload.hook_event_name !== undefined) {
    if (!descriptor.event || payload.hook_event_name !== descriptor.event) return null;
  }

  const sid = cleanId(payload[descriptor.sidField]);
  if (!sid) return null;

  let agent = 'main';
  if (Object.hasOwn(payload, descriptor.agentField) && payload[descriptor.agentField] !== undefined) {
    agent = cleanId(payload[descriptor.agentField]);
    if (!agent) return null;
  }

  const cwd = typeof payload.cwd === 'string' ? payload.cwd.trim() : '';
  if (
    !cwd ||
    cwd.length > MAX_CWD_LENGTH ||
    CONTROL_RE.test(cwd) ||
    !isAbsolutePath(cwd)
  ) {
    return null;
  }

  let calls;
  if (descriptor.capability.observation === 'batch') {
    if (!Array.isArray(payload.tool_calls) || payload.tool_calls.length === 0) return null;
    calls = payload.tool_calls.slice(0, MAX_TOOL_CALLS);
  } else {
    calls = [payload];
  }

  const paths = [];
  const seen = new Set();
  for (const call of calls) {
    if (paths.length >= MAX_PATHS) break;
    if (!isObject(call) || failedResponse(call)) continue;

    const toolName = typeof call.tool_name === 'string' ? call.tool_name.trim() : '';
    if (!toolName || SELF_TOOL_RE.test(toolName)) continue;

    if (canonicalToolName(toolName) === 'applypatch') {
      if (!descriptor.patchField) continue;
      const input = call.tool_input;
      if (!isObject(input)) continue;
      const patch = input[descriptor.patchField];
      if (typeof patch !== 'string') continue;
      for (const patchPath of extractPatchPaths(patch)) {
        addPath(paths, seen, patchPath);
      }
      continue;
    }

    if (!isWhitelistedTool(toolName)) continue;
    collectPaths(call.tool_input, paths, seen);
  }

  if (paths.length === 0) return null;
  return { host, sid, agent, cwd, paths };
}

export function preview(host, hit) {
  const descriptor = getHostDescriptor(host);
  if (!descriptor || descriptor.capability.preview === 'unsupported') return null;
  if (!isObject(hit)) return null;

  const key = typeof hit.key === 'string' ? hit.key.trim() : '';
  if (!SAFE_KEY_RE.test(key)) return null;

  let version = hit.version;
  if (typeof version === 'string' && /^\d{1,9}$/.test(version)) version = Number(version);
  if (!Number.isInteger(version) || version < 1) return null;

  const pointer = `lavatory:${key}@v${version}`;
  if (descriptor.capability.preview === 'additional_context') return { additional_context: pointer };
  return {
    hookSpecificOutput: {
      hookEventName: descriptor.event,
      additionalContext: pointer,
    },
  };
}
