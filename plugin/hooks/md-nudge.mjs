#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const WRITE_TOOL_RE = /write|create|save/i;
const FORMAL_DIRS = new Set([
  'docs', 'doc', '.github', '.restaurant', '.lavatory',
  'rfc', 'rfcs', 'adr', 'adrs', 'spec', 'specs',
  'guide', 'guides', 'skills', '.agents', '.claude', '.claude-plugin',
  'test', 'tests',
]);
const FORMAL_FILE_RE = /^(?:readme|changelog|contributing|code_of_conduct|license|security|privacy|agents|claude|skill|architecture|design|api|spec|rfc|adr|prd|roadmap|release|migration|install|faq|guide|manual|tutorial|glossary|runbook|troubleshooting|support|maintainers|authors|credits|notice|index|summary)(?:[-_.].*)?\.md$/i;
const TEMP_MD_RE = /^(?:scratch(?:pad)?|tmp|temp|draft|wip|handoff|todo|plan|notes?|debug[-_]notes?|session[-_](?:notes?|log|summary|handoff|state)|task[-_]plan|implementation[-_]plan|exec[-_]plan|work[-_]plan)(?:[-_][a-z0-9]+)*\.md$/i;

function findWorkspaceRoot(startDir) {
  let dir = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(dir, '.lavatory'))) return dir;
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
  if (parts.some((seg) => FORMAL_DIRS.has(seg))) return true;
  return FORMAL_FILE_RE.test(base);
}

function isSuspectedTempMd(posixRel) {
  if (isFormalDoc(posixRel)) return false;
  const base = path.posix.basename(posixRel);
  return TEMP_MD_RE.test(base);
}

function main() {
  if (process.env.LAVATORY_MD_NUDGE !== '1') return;
  const raw = fs.readFileSync(0, 'utf8').trim();
  if (!raw) return;
  const payload = JSON.parse(raw);
  if (!payload || typeof payload !== 'object') return;

  const tc = payload.toolCall && typeof payload.toolCall === 'object' && !Array.isArray(payload.toolCall) ? payload.toolCall : null;
  const toolName = tc?.name || payload.tool_name || payload.toolName || payload.name || '';
  if (!WRITE_TOOL_RE.test(String(toolName))) return;

  const input = tc?.args || payload.tool_input || payload.toolInput || payload.input || payload.arguments || payload;
  const target =
    input?.Path || input?.path || input?.file_path || input?.filePath ||
    input?.FilePath || input?.TargetFile || input?.targetFile || input?.target_file || input?.filepath;
  if (typeof target !== 'string' || !target.toLowerCase().endsWith('.md')) return;

  const cwd = typeof payload.cwd === 'string' && payload.cwd.trim() ? payload.cwd : process.cwd();
  const realCwd = canonPath(cwd);
  const realTarget = canonPath(path.isAbsolute(target) ? target : path.resolve(cwd, target));
  const wsRoot = findWorkspaceRoot(path.dirname(realTarget));
  if (!wsRoot) return;
  const cwdRoot = findWorkspaceRoot(realCwd);
  const realWsRoot = canonPath(wsRoot);
  if (!cwdRoot || canonPath(cwdRoot) !== realWsRoot) return;
  const rel = path.relative(wsRoot, realTarget);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return;
  if (!isSuspectedTempMd(rel.split(path.sep).join('/'))) return;

  const sameRoot = realCwd === realWsRoot;
  const cmd = sameRoot ? 'node .lavatory/tools/lav.mjs jot "<note>"' : 'lavatory jot --workspace <project-root> "<note>"';
  const msg = `Optional: temp .md detected; for a one-line plain note consider \`${cmd}\`, or ignore and continue.`;
  const out = tc
    ? { reason: msg }
    : { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: msg }, systemMessage: msg };
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

try { main(); } catch {}
process.exitCode = 0;
