#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const WRITE_TOOL_RE = /write|create|save/i;
const AGY_POST_WRITE_TOOLS = new Set(['write_to_file', 'write_file', 'create_file', 'save_file']);
const FORMAL_DIRS = new Set([
  'docs', 'doc', '.github', '.restaurant', '.lavatory', 'rfc', 'rfcs', 'adr', 'adrs',
  'spec', 'specs', 'guide', 'guides', 'skills', '.agents', '.claude', '.claude-plugin', 'test', 'tests',
]);
const FORMAL_FILE_RE = /^(?:readme|changelog|contributing|code_of_conduct|license|security|privacy|agents|claude|skill|architecture|design|api|spec|rfc|adr|prd|roadmap|release|migration|install|faq|guide|manual|tutorial|glossary|runbook|troubleshooting|support|maintainers|authors|credits|notice|index|summary)(?:[-_.].*)?\.md$/i;
const TEMP_MD_RE = /^(?:scratch(?:pad)?|tmp|temp|draft|wip|handoff|todo|plan|notes?|debug[-_]notes?|session[-_](?:notes?|log|summary|handoff|state)|task[-_]plan|implementation[-_]plan|exec[-_]plan|work[-_]plan)(?:[-_][a-z0-9]+)*\.md$/i;
function findWorkspaceRoot(startDir) {
  let dir = path.resolve(startDir);
  while (true) {
    try { const st = fs.lstatSync(path.join(dir, '.lavatory')); return st.isDirectory() && !st.isSymbolicLink() ? dir : null; }
    catch (err) { if (err?.code !== 'ENOENT') return null; }
    if (fs.existsSync(path.join(dir, '.git'))) return null;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
function canonPath(p) {
  let cur = path.resolve(p);
  const tail = [];
  for (;;) {
    try { const real = fs.realpathSync.native(cur); return tail.length ? path.join(real, ...tail.reverse()) : real; } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(p);
    tail.push(path.basename(cur));
    cur = parent;
  }
}
function isFormalDoc(posixRel) {
  const parts = posixRel.toLowerCase().split('/');
  const base = parts.pop() || '';
  return parts.some((seg) => FORMAL_DIRS.has(seg)) || FORMAL_FILE_RE.test(base);
}
function isSuspectedTempMd(posixRel) { return !isFormalDoc(posixRel) && TEMP_MD_RE.test(path.posix.basename(posixRel)); }
function parseApplyPatchTarget(command) {
  if (typeof command !== 'string') return null;
  const lines = command.replace(/\r?\n$/, '').split(/\r?\n/);
  if (lines.length < 3 || lines[0] !== '*** Begin Patch' || lines[lines.length - 1] !== '*** End Patch') return null;
  const match = /^\*\*\* Add File: (.+)$/.exec(lines[1]);
  if (!match) return null;
  const target = match[1].trim();
  if (!target) return null;
  for (let i = 2; i < lines.length - 1; i += 1) {
    if (!lines[i].startsWith('+')) return null;
  }
  return target;
}
function parseWriteEvent(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const eventName = 'hook_event_name' in payload ? payload.hook_event_name : payload.hookEventName;
  const isPost = eventName === 'PostToolUse';
  if (eventName !== undefined && eventName !== 'PreToolUse' && !isPost) return null;
  const tc = payload.toolCall && typeof payload.toolCall === 'object' && !Array.isArray(payload.toolCall) ? payload.toolCall : null;
  if (isPost && (!tc || payload.error || typeof payload.result !== 'string' || !payload.result.trim())) return null;
  const toolName = isPost ? (typeof tc.name === 'string' ? tc.name : '') : String(tc?.name || payload.tool_name || payload.toolName || payload.name || '');
  if (/lavatory/i.test(toolName) || (isPost && !AGY_POST_WRITE_TOOLS.has(toolName))) return null;
  const input = tc?.args || payload.tool_input || payload.toolInput || payload.input || payload.arguments || payload;
  const target = toolName === 'apply_patch'
    ? parseApplyPatchTarget(input?.command)
    : WRITE_TOOL_RE.test(toolName)
      ? input?.Path || input?.path || input?.file_path || input?.filePath || input?.FilePath || input?.TargetFile || input?.targetFile || input?.target_file || input?.filepath
      : null;
  if (typeof target !== 'string' || !target.toLowerCase().endsWith('.md')) return null;
  return { host: tc ? 'agy' : 'claude', event: isPost ? 'PostToolUse' : 'PreToolUse', result: isPost ? payload.result : '', target, cwd: typeof payload.cwd === 'string' && payload.cwd.trim() ? payload.cwd : process.cwd() };
}
function resolveProjectFact(obs) {
  const realCwd = canonPath(obs.cwd);
  const realTarget = canonPath(path.isAbsolute(obs.target) ? obs.target : path.resolve(obs.cwd, obs.target));
  const wsRoot = findWorkspaceRoot(path.dirname(realTarget));
  if (!wsRoot) return null;
  const cwdRoot = findWorkspaceRoot(realCwd);
  const realWsRoot = canonPath(wsRoot);
  if (!cwdRoot || canonPath(cwdRoot) !== realWsRoot) return null;
  const rel = path.relative(wsRoot, realTarget);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return { posixRel: rel.split(path.sep).join('/'), sameRoot: realCwd === realWsRoot, realWsRoot };
}
function buildNudgeMessage(fact) {
  if (!fact || !isSuspectedTempMd(fact.posixRel)) return null;
  const cmd = fact.sameRoot ? 'node .lavatory/tools/lav.mjs jot "<note>"' : 'lavatory jot --workspace <project-root> "<note>"';
  return `Optional: temp .md detected; for a one-line plain note consider \`${cmd}\`, or ignore and continue.`;
}
function encodeHostOutput(obs, msg) {
  if (obs.host !== 'agy') return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: msg }, systemMessage: msg };
  return obs.event === 'PostToolUse' ? { overwriteResult: `${obs.result}\n${msg}` } : { reason: msg };
}
async function isFeatureEnabled(root) {
  try {
    const { hostFeatures } = await import('../feature-settings.mjs');
    return typeof hostFeatures === 'function' && hostFeatures(root)['md-nudge']?.enabled === true;
  } catch { return false; }
}
async function main() {
  const env = process.env.LAVATORY_MD_NUDGE;
  if (env !== undefined && env !== '1') return;
  const raw = fs.readFileSync(0, 'utf8').trim();
  if (!raw) return;
  const obs = parseWriteEvent(JSON.parse(raw));
  const fact = obs && resolveProjectFact(obs);
  const msg = buildNudgeMessage(fact);
  if (!msg || (env === undefined && !(await isFeatureEnabled(fact.realWsRoot))) || (obs.event === 'PostToolUse' && obs.result.includes(msg))) return;
  process.stdout.write(`${JSON.stringify(encodeHostOutput(obs, msg))}\n`);
}
try { await main(); } catch {}
process.exitCode = 0;
