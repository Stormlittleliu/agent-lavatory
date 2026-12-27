import path from 'node:path';

export const IR_VERSION = '1.0';

const FORMAL_ROOT_MD_RE = /^(?:readme.*|changelog|contributing|code_of_conduct|license.*|security|privacy|agents|claude)\.md$/i;
const FORMAL_MD_DIR_PREFIXES = ['docs/', '.github/', '.restaurant/', '.lavatory/'];

const WEB_TOOL_RE = /^(?:web_search|web_fetch|fetch_url|search_web|read_url_content|browse_web|mcp__.*web.*)$/i;
const MUTATE_TOOL_RE = /^(?:edit|write|apply_patch|write_file|edit_file|replace_file_content|multi_replace_file_content|notebookedit|str_replace_editor|create_file|delete_file)$/i;
const READ_TOOL_RE = /^(?:read|read_file|view_file|cat|lav_read|lav_map|lav_search|mcp__.*lav_(?:read|map|search))$/i;
const SEARCH_TOOL_RE = /^(?:grep|rg|grep_search|find_by_name|glob|glob_search|ripgrep|search_files)$/i;
const ORIENT_TOOL_RE = /^(?:ls|list_dir|tree|list_files)$/i;
const SHELL_TOOL_RE = /^(?:pwsh|powershell|bash|sh|shell|exec|run_command|terminal|cmd|exec_command)$/i;

const MANIFEST_RE = /^(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|tsconfig(?:\.[^/]+)?\.json|pyproject\.toml|cargo\.toml|go\.mod|makefile|dockerfile|readme(?:\.[^/]+)?\.md|changelog\.md|license(?:\.[^/]+)?)$/i;

const SHELL_WEB_RE = /\b(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm)\b[^\n]*https?:\/\//i;
const SHELL_VERIFY_RE = /\b(?:vitest|jest|mocha|pytest|cargo\s+test|go\s+test|npm\s+(?:test|run\s+(?:test|build|lint|typecheck|check))|pnpm\s+(?:test|build|lint)|yarn\s+(?:test|build|lint)|node\s+--test|tsc\b|eslint\b|prettier\b|rollup\b|vite\s+build|esbuild\b)/i;
const SHELL_NODE_EVAL_RE = /\bnode\s+(?:-e|--eval|--input-type|[\w./\\-]+\.(?:m|c)?js)\b/i;
const SHELL_ORIENT_RE = /^\s*(?:ls|dir|tree|pwd|get-childitem|gci|git\s+(?:status|log|branch|remote|show-ref|diff\s+--stat))\b/i;
const SHELL_SEARCH_RE = /\b(?:rg|grep|git\s+grep|select-string|sls|findstr|fd\b|find\s+\S+\s+-name|get-childitem\b.*-recurse)\b/i;
const SHELL_READ_RE = /\b(?:cat|type|head|tail|sed\s+-n|get-content|gc)\b/i;
const SHELL_MUTATE_RE = /(?:(?<![=!<>-])>>?(?![=>])\s*[^\s&|]+|\bset-content\b|\badd-content\b|\bout-file\b|\bsed\s+-i\b|\brm\s+|\bdel\s+|\bremove-item\b|\bmv\s+|\bmove-item\b|\bcp\s+|\bcopy-item\b|\bgit\s+(?:apply|checkout\s+--|restore)\b)/i;
const SHELL_LAV_CLI_RE = /lav\.mjs\s+(read|map|search|apply|prep|audit|help|doctor|init|focus)/i;

const PATCH_FILE_RE = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+?)\s*$/gm;
const QUOTED_PATH_RE = /["']?((?:[A-Za-z]:[\\/])?(?:\.lavatory|\.restaurant|src|lib|tests?|docs|scripts|bench|packages|apps|plugin)?[\\/]?(?:[\w.-]+[\\/])*[\w.-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|json|md|yml|yaml|py|rs|go|toml|txt))["']?/g;

export function toPosix(p) {
  return String(p ?? '').replace(/\\/g, '/');
}

export function normalizeRelPath(rawPath, cwd) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim().replace(/^["']|["']$/g, '');
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return null;
  if (/[\r\n\0]/.test(trimmed)) return null;

  const isWinAbs = /^[A-Za-z]:[\\/]/.test(trimmed);
  const isPosixAbs = trimmed.startsWith('/');
  if (isWinAbs || isPosixAbs) {
    if (!cwd) return null;
    const normCwd = toPosix(cwd).replace(/\/+$/, '');
    const normRaw = toPosix(trimmed);
    const cmpCwd = isWinAbs ? normCwd.toLowerCase() : normCwd;
    const cmpRaw = isWinAbs ? normRaw.toLowerCase() : normRaw;
    if (cmpRaw === cmpCwd) return '.';
    if (cmpRaw.startsWith(`${cmpCwd}/`)) {
      return normRaw.slice(normCwd.length + 1).replace(/^\.\//, '').replace(/\/+/g, '/');
    }
    return null;
  }

  const norm = path.posix.normalize(toPosix(trimmed)).replace(/^\.\//, '');
  if (!norm || norm === '.' || norm.startsWith('..')) return null;
  return norm;
}

export function isFormalMdPath(relPath) {
  const posix = toPosix(relPath).replace(/^\.\//, '');
  const lower = posix.toLowerCase();
  if (!lower.endsWith('.md')) return true;
  if (FORMAL_MD_DIR_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
  const base = path.posix.basename(posix);
  if (base.toLowerCase() === 'skill.md') return true;
  return !posix.includes('/') && FORMAL_ROOT_MD_RE.test(base);
}

export function isManifestPath(relPath) {
  const posix = toPosix(relPath).replace(/^\.\//, '');
  const base = path.posix.basename(posix);
  return !posix.includes('/') && MANIFEST_RE.test(base);
}

export function isLavatoryPath(relPath) {
  const lower = toPosix(relPath).toLowerCase().replace(/^\.\//, '');
  return lower === '.lavatory' || lower.startsWith('.lavatory/');
}

export function isAgentRulePath(relPath) {
  const lower = toPosix(relPath).toLowerCase().replace(/^\.\//, '');
  return lower === 'agents.md' || lower === 'claude.md';
}

export function isSourceFilePath(relPath) {
  if (!relPath) return false;
  if (isLavatoryPath(relPath) || isAgentRulePath(relPath) || isManifestPath(relPath)) return false;
  const lower = toPosix(relPath).toLowerCase();
  if (lower.startsWith('.git/') || lower.startsWith('node_modules/') || lower.startsWith('.restaurant/')) return false;
  if (lower.endsWith('.md')) return false;
  return /\.[a-z0-9]{1,8}$/i.test(lower);
}

export function extractArgsObject(args) {
  if (!args) return {};
  if (typeof args === 'object' && !Array.isArray(args)) return args;
  if (typeof args === 'string') {
    try {
      const parsed = JSON.parse(args);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      return { raw: args };
    }
  }
  return {};
}

export function getByteLength(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8');
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return 0;
  }
}

function getShellCommand(obj, rawArgs) {
  for (const key of ['command', 'CommandLine', 'cmd', 'script', 'code']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) return obj[key];
  }
  if (typeof obj.raw === 'string') return obj.raw;
  if (typeof rawArgs === 'string') return rawArgs;
  return '';
}

function extractPatchTargets(text, cwd) {
  const targets = [];
  if (typeof text !== 'string') return targets;
  PATCH_FILE_RE.lastIndex = 0;
  let m;
  while ((m = PATCH_FILE_RE.exec(text)) !== null) {
    const norm = normalizeRelPath(m[1], cwd);
    if (norm) targets.push(norm);
  }
  return targets;
}

function extractDirectTargets(obj, cwd) {
  const keys = [
    'file_path', 'filePath', 'path', 'Path',
    'target_file', 'TargetFile', 'SearchPath', 'search_path',
    'directory', 'dir', 'DirectoryPath',
  ];
  const out = [];
  for (const key of keys) {
    if (typeof obj[key] === 'string') {
      const norm = normalizeRelPath(obj[key], cwd);
      if (norm && norm !== '.') out.push(norm);
    }
  }
  if (typeof obj.patch === 'string') out.push(...extractPatchTargets(obj.patch, cwd));
  if (typeof obj.input === 'string') out.push(...extractPatchTargets(obj.input, cwd));
  if (typeof obj.raw === 'string') out.push(...extractPatchTargets(obj.raw, cwd));
  return out;
}

function extractShellTargets(cmd, cwd) {
  const out = [];
  if (!cmd) return out;
  out.push(...extractPatchTargets(cmd, cwd));
  QUOTED_PATH_RE.lastIndex = 0;
  let m;
  while ((m = QUOTED_PATH_RE.exec(cmd)) !== null) {
    const candidate = m[1];
    if (/^\d+\.\d+/.test(candidate)) continue;
    const norm = normalizeRelPath(candidate, cwd);
    if (norm && norm !== '.' && !norm.startsWith('node_modules/')) {
      out.push(norm);
    }
  }
  return out;
}

function unique(arr) {
  return [...new Set(arr.filter(Boolean))];
}

function addBehavioralTags(tags, primitive, targets, rawTool, cmdText) {
  const toolLower = String(rawTool ?? '').toLowerCase();
  const cmdLower = String(cmdText ?? '').toLowerCase();

  if (primitive === 'WEB') tags.add('web-violation');

  if (toolLower.startsWith('lav_') || toolLower.includes('lav_map') || toolLower.includes('lav_read') || toolLower.includes('lav_search')) {
    tags.add('lavatory-cli');
  }
  if (SHELL_LAV_CLI_RE.test(cmdLower)) {
    tags.add('lavatory-cli');
  }
  if (cmdLower.includes('.lavatory/.internal') || cmdLower.includes('.lavatory\\.internal')) {
    tags.add('lavatory-internal');
  }
  if (cmdLower.includes('.lavatory/handoff.md') || cmdLower.includes('.lavatory\\handoff.md')) {
    tags.add('lavatory-handoff');
  }
  if (cmdLower.includes('.lavatory/views/') || cmdLower.includes('.lavatory\\views\\')) {
    tags.add('lavatory-view');
  }

  for (const t of targets) {
    const lower = t.toLowerCase();
    if (lower === '.lavatory/handoff.md') tags.add('lavatory-handoff');
    else if (lower.startsWith('.lavatory/views/')) tags.add('lavatory-view');
    else if (lower.startsWith('.lavatory/.internal/')) tags.add('lavatory-internal');
    else if (lower === 'agents.md' || lower === 'claude.md') tags.add('naive-agents-md');
    else if (primitive === 'MUTATE' && lower.endsWith('.md') && !isFormalMdPath(t)) {
      tags.add('stray-md-write');
    }
  }
}

export function classifyToolCall(toolName, args, cwd, options = {}) {
  const goldSet = new Set((options.goldFiles || []).map((f) => normalizeRelPath(f, cwd) || toPosix(f).replace(/^\.\//, '')));
  const rawTool = String(toolName ?? '').trim();
  const toolLower = rawTool.toLowerCase();
  const obj = extractArgsObject(args);
  const directTargets = extractDirectTargets(obj, cwd);
  let primitive = 'OTHER';
  let targets = directTargets;
  let cmdText = '';

  if (WEB_TOOL_RE.test(toolLower)) {
    primitive = 'WEB';
    targets = [];
  } else if (MUTATE_TOOL_RE.test(toolLower)) {
    primitive = 'MUTATE';
  } else if (READ_TOOL_RE.test(toolLower)) {
    primitive = 'READ';
    if (targets.length === 1 && isManifestPath(targets[0]) && !goldSet.has(targets[0])) {
      primitive = 'ORIENT';
    }
  } else if (SEARCH_TOOL_RE.test(toolLower)) {
    primitive = 'SEARCH';
  } else if (ORIENT_TOOL_RE.test(toolLower)) {
    primitive = 'ORIENT';
  } else if (SHELL_TOOL_RE.test(toolLower)) {
    cmdText = getShellCommand(obj, args);
    targets = unique([...directTargets, ...extractShellTargets(cmdText, cwd)]);
    if (SHELL_WEB_RE.test(cmdText)) {
      primitive = 'WEB';
    } else if (SHELL_LAV_CLI_RE.test(cmdText)) {
      const m = SHELL_LAV_CLI_RE.exec(cmdText);
      const sub = m?.[1]?.toLowerCase();
      primitive = sub === 'apply' || sub === 'init' || sub === 'focus' ? 'MUTATE' : 'READ';
    } else if (SHELL_VERIFY_RE.test(cmdText)) {
      primitive = 'VERIFY';
    } else if (SHELL_NODE_EVAL_RE.test(cmdText) && !/\b(?:writeFileSync|appendFileSync|unlinkSync|rmSync)\b/.test(cmdText)) {
      primitive = 'VERIFY';
    } else if (SHELL_MUTATE_RE.test(cmdText) && !SHELL_ORIENT_RE.test(cmdText)) {
      primitive = 'MUTATE';
    } else if (SHELL_SEARCH_RE.test(cmdText)) {
      primitive = 'SEARCH';
    } else if (SHELL_ORIENT_RE.test(cmdText)) {
      primitive = 'ORIENT';
    } else if (SHELL_READ_RE.test(cmdText)) {
      primitive = 'READ';
    } else if (SHELL_NODE_EVAL_RE.test(cmdText)) {
      primitive = 'VERIFY';
    } else if (/\bgit\s+diff\b/i.test(cmdText)) {
      primitive = 'ORIENT';
    } else {
      primitive = 'OTHER';
    }
  }

  targets = unique(targets);
  const tags = new Set();
  addBehavioralTags(tags, primitive, targets, rawTool, cmdText);

  return {
    primitive,
    targets,
    tags: [...tags],
  };
}

export function createEmptyIr({
  harness = 'unknown',
  sessionId = null,
  model = null,
  cwd = null,
  usageAvailable = false,
  bootBytes = 0,
  steps = [],
  finalText = '',
  wallSeconds = null,
  meta = {},
} = {}) {
  return {
    irVersion: IR_VERSION,
    harness,
    sessionId,
    model,
    cwd,
    usageAvailable,
    bootBytes,
    steps,
    finalText,
    wallSeconds,
    meta,
  };
}
