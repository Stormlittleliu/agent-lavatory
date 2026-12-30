#!/usr/bin/env node
/**
 * Offline passive-event replay CLI.
 *
 * Usage: node bench/passive-replay.mjs --workspace <abs>
 * stdin: JSONL, one {host, payload} object per line.
 * stdout: exactly one JSON object; never echoes raw input/payload data.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { readPassiveSnapshot } from '../src/core/lav-engine.mjs';
import { createMatcher } from '../src/core/passive.mjs';
import { normalize } from '../src/hosts/passive-protocol.mjs';

function parseWorkspace(argv) {
  let workspace;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--workspace') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) return { error: 'WORKSPACE_REQUIRED' };
      workspace = argv[++i];
    } else if (arg.startsWith('--workspace=')) {
      workspace = arg.slice('--workspace='.length);
    } else if (arg !== '--') {
      return { error: 'INVALID_ARGUMENT' };
    }
  }
  if (typeof workspace !== 'string' || workspace.length === 0) return { error: 'WORKSPACE_REQUIRED' };
  if (!path.isAbsolute(workspace)) return { error: 'WORKSPACE_NOT_ABSOLUTE' };
  return { workspace: path.resolve(workspace) };
}

function sameRoot(a, b) {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function emit(result, exitCode) {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = exitCode;
}

function fail(code) {
  emit({ ok: false, code, events: 0, skipped: 0, hits: [], duration_ms: 0 }, 1);
}

function main() {
  const parsed = parseWorkspace(process.argv.slice(2));
  if (parsed.error) return fail(parsed.error);

  let snapshot;
  try {
    snapshot = readPassiveSnapshot({ workspace: parsed.workspace });
  } catch {
    return fail('READ_MAP_FAILED');
  }
  if (!snapshot || snapshot.ok !== true) return fail(snapshot?.code || 'READ_MAP_FAILED');
  if (typeof snapshot.workspace !== 'string' || !sameRoot(snapshot.workspace, parsed.workspace)) {
    return fail('ROOT_MISMATCH');
  }
  if (!Array.isArray(snapshot.cards)) return fail('READ_MAP_FAILED');

  let input;
  try {
    input = readFileSync(0, 'utf8');
  } catch {
    return fail('STDIN_READ_FAILED');
  }

  let matcher;
  const started = performance.now();
  try {
    matcher = createMatcher({ root: parsed.workspace, cards: snapshot.cards });
    if (!matcher || typeof matcher.consume !== 'function') return fail('MATCHER_FAILED');
  } catch {
    return fail('MATCHER_FAILED');
  }

  let events = 0;
  let skipped = 0;
  const hits = [];

  for (const line of input.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      skipped += 1;
      continue;
    }
    if (!record || typeof record !== 'object' || Array.isArray(record) || typeof record.host !== 'string') {
      skipped += 1;
      continue;
    }

    let event;
    try {
      event = normalize(record.host, record.payload);
    } catch {
      event = null;
    }
    if (!event || typeof event !== 'object') {
      skipped += 1;
      continue;
    }

    try {
      const hit = matcher.consume(event);
      events += 1;
      if (hit && typeof hit === 'object' && typeof hit.key === 'string') {
        hits.push({ key: hit.key, version: hit.version });
      }
    } catch {
      skipped += 1;
    }
  }

  const durationMs = Number((performance.now() - started).toFixed(3));
  emit({ ok: true, events, skipped, hits, duration_ms: durationMs }, 0);
}

try {
  main();
} catch {
  fail('REPLAY_FAILED');
}
