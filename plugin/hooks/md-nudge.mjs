#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';

const WRITE_TOOL_RE = /write|create|save/i;
const ROOT_FORMAL_RE = /^(?:readme.*|changelog|contributing|code_of_conduct|license.*|security|privacy|agents|claude)\.md$/i;
const FORMAL_DIR_PREFIXES = ['docs/', '.github/', '.restaurant/', '.lavatory/'];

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
  const abs = path.resolve(p);
  try {
    return fs.realpathSync.native(abs);
  } catch {
    return abs;
  }
}

function isFormalWhitelist(posixRel) {
  const lower = posixRel.toLowerCase();
  if (FORMAL_DIR_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
  const base = path.posix.basename(posixRel);
  if (base.toLowerCase() === 'skill.md') return true;
  return !posixRel.includes('/') && ROOT_FORMAL_RE.test(base);
}

function main() {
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
  const absTarget = path.isAbsolute(target) ? path.resolve(target) : path.resolve(cwd, target);
  const wsRoot = findWorkspaceRoot(path.dirname(absTarget));
  if (!wsRoot) return;

  const rel = path.relative(wsRoot, absTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
  if (isFormalWhitelist(rel.split(path.sep).join('/'))) return;

  const sessionId = payload.session_id || payload.sessionId || payload.conversation_id || payload.conversationId;
  if (sessionId && process.env.LAVATORY_NUDGE_NO_COOLDOWN !== '1') {
    const hash = createHash('sha256').update(`${wsRoot}\0${sessionId}`).digest('hex').slice(0, 16);
    const markerPath = path.join(os.tmpdir(), `lav-nudge-${hash}.flag`);
    if (fs.existsSync(markerPath)) return;
    try { fs.writeFileSync(markerPath, '1', 'utf8'); } catch {}
  }

  const sameRoot = canonPath(cwd) === canonPath(wsRoot);
  const msg = sameRoot
    ? 'Note: this workspace keeps working notes in .lavatory/—run `node .lavatory/tools/lav.mjs apply --stdin` (or `help write`) to store process knowledge, or ignore this note and continue if this is an intentional formal document.'
    : `Note: target project keeps working notes in .lavatory/—run \`lavatory apply --workspace <absolute-project-root> --stdin\` (or \`help write\`) with target ${JSON.stringify({ workspace: wsRoot })}, or ignore this note and continue if this is an intentional formal document.`;
  const out = tc
    ? { reason: msg }
    : { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: msg }, systemMessage: msg };
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

try { main(); } catch {}
process.exitCode = 0;
