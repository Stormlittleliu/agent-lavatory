import fs from 'node:fs';
import path from 'node:path';
import { parseDshTrace } from './dsh.mjs';
import { parseClaudeTrace } from './claude.mjs';
import { parseCodexTrace } from './codex.mjs';

export function detectHarness(inputPath) {
  const absPath = path.resolve(inputPath);
  const stat = fs.statSync(absPath);
  if (stat.isDirectory()) return 'dsh';
  const lower = absPath.toLowerCase();
  if (lower.endsWith('.zstd') || lower.endsWith('stdout.jsonl')) return 'dsh';
  const head = fs.readFileSync(absPath, 'utf8').slice(0, 8192);
  const firstLine = head.split(/\r?\n/).find((l) => l.trim());
  if (!firstLine) throw new Error(`Empty trace file: ${absPath}`);
  let obj;
  try {
    obj = JSON.parse(firstLine);
  } catch (err) {
    throw new Error(`Cannot parse first JSON line of ${absPath}: ${err.message}`);
  }
  if (obj.irVersion && Array.isArray(obj.steps)) return 'ir';
  if (obj.type === 'session_meta' || obj.type === 'response_item' || obj.type === 'token_usage_record') return 'codex';
  if (obj.type === 'session' || obj.type === 'assistant/message' || obj.type === 'permission/preset') return 'dsh';
  if (obj.type === 'queue-operation' || obj.type === 'assistant' || obj.type === 'api-request-shape' || obj.parentUuid !== undefined) return 'claude';
  throw new Error(`Unable to auto-detect harness format for ${absPath}`);
}

export function loadTrace(inputPath, options = {}) {
  const harness = options.harness && options.harness !== 'auto' ? options.harness : detectHarness(inputPath);
  switch (harness) {
    case 'ir':
      return JSON.parse(fs.readFileSync(path.resolve(inputPath), 'utf8'));
    case 'dsh':
      return parseDshTrace(inputPath, options);
    case 'claude':
      return parseClaudeTrace(inputPath, options);
    case 'codex':
      return parseCodexTrace(inputPath, options);
    default:
      throw new Error(`Unsupported harness "${harness}". Expected auto|dsh|claude|codex|ir.`);
  }
}

export { parseDshTrace, parseClaudeTrace, parseCodexTrace };
