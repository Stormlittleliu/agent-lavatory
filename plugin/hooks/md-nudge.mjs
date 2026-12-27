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
    try {
      if (fs.statSync(path.join(dir, '.lavatory')).isDirectory()) return dir;
    } catch {
      // Keep walking upward.
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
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

  const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
  const absTarget = path.isAbsolute(target) ? path.resolve(target) : path.resolve(cwd, target);
  const wsRoot = findWorkspaceRoot(path.dirname(absTarget)) || findWorkspaceRoot(cwd);
  if (!wsRoot) return;

  const rel = path.relative(wsRoot, absTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;

  const posixRel = rel.split(path.sep).join('/');
  if (isFormalWhitelist(posixRel)) return;

  const sessionId = payload.session_id || payload.sessionId || payload.conversation_id || payload.conversationId;
  if (sessionId && process.env.LAVATORY_NUDGE_NO_COOLDOWN !== '1') {
    const hash = createHash('sha256').update(`${wsRoot}\0${sessionId}`).digest('hex').slice(0, 16);
    const markerPath = path.join(os.tmpdir(), `lav-nudge-${hash}.flag`);
    if (fs.existsSync(markerPath)) return;
    try {
      fs.writeFileSync(markerPath, '1', 'utf8');
    } catch {
      // Best-effort cooldown marker; still nudge.
    }
  }

  const msg =
    'Note: this workspace keeps working notes in .lavatory/—run `node .lavatory/tools/lav.mjs apply --stdin` (or `help write`) to store process knowledge, or ignore this note and continue if this is an intentional formal document.';
  const out = tc
    ? { reason: msg }
    : {
        hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: msg },
        systemMessage: msg,
      };
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

try {
  main();
} catch {
  // Never block tool calls.
}
process.exitCode = 0;