#!/usr/bin/env node
/**
 * Offline passive policy comparison CLI.
 *
 * Usage: node bench/compare-passive.mjs --workspace <absolute project root> [--evidence]
 * stdin: JSONL, one {host, payload} object per line.
 * stdout: exactly one JSON object; never echoes raw input or payload data.
 */
import path from 'node:path';
import readline from 'node:readline';
import { readPassiveSnapshot } from '../src/core/lav-engine.mjs';
import { createPathIndex } from '../src/core/passive.mjs';
import { normalize } from '../src/hosts/passive-protocol.mjs';
import { createObserver } from './policy-diff.mjs';

function parseWorkspace(argv) {
  let workspace;
  let evidence = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--workspace') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) return { error: 'WORKSPACE_REQUIRED' };
      workspace = argv[++i];
    } else if (arg.startsWith('--workspace=')) {
      workspace = arg.slice('--workspace='.length);
    } else if (arg === '--evidence') {
      evidence = true;
    } else if (arg !== '--') {
      return { error: 'INVALID_ARGUMENT' };
    }
  }
  if (typeof workspace !== 'string' || workspace.length === 0) return { error: 'WORKSPACE_REQUIRED' };
  if (!path.isAbsolute(workspace)) return { error: 'WORKSPACE_NOT_ABSOLUTE' };
  return { workspace: path.resolve(workspace), evidence };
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
  emit({ ok: false, code, skipped: 0, ...createObserver().report() }, 1);
}

async function main() {
  const parsed = parseWorkspace(process.argv.slice(2));
  if (parsed.error) return fail(parsed.error);
  const workspace = parsed.workspace;

  let snapshot;
  try {
    snapshot = readPassiveSnapshot({ workspace });
  } catch {
    return fail('READ_MAP_FAILED');
  }
  if (!snapshot || snapshot.ok !== true) return fail(snapshot?.code || 'READ_MAP_FAILED');
  if (typeof snapshot.workspace !== 'string' || !sameRoot(snapshot.workspace, workspace)) {
    return fail('ROOT_MISMATCH');
  }
  if (!Array.isArray(snapshot.cards)) return fail('READ_MAP_FAILED');

  let index;
  let observer;
  try {
    index = createPathIndex({ root: workspace, cards: snapshot.cards });
    observer = parsed.evidence
      ? createObserver({ evidence: true, cards: snapshot.cards })
      : createObserver();
  } catch {
    return fail('INIT_FAILED');
  }
  if (!index || typeof index.match !== 'function') return fail('INIT_FAILED');
  if (!observer || typeof observer.observe !== 'function' || typeof observer.report !== 'function') {
    return fail('INIT_FAILED');
  }

  let skipped = 0;
  let rl;
  try {
    rl = readline.createInterface({
      input: process.stdin,
      crlfDelay: Infinity,
      terminal: false,
    });
    for await (const line of rl) {
      if (typeof line !== 'string' || line.trim() === '') continue;

      let record;
      try {
        record = JSON.parse(line);
      } catch {
        skipped += 1;
        continue;
      }
      if (
        !record ||
        typeof record !== 'object' ||
        Array.isArray(record) ||
        typeof record.host !== 'string'
      ) {
        skipped += 1;
        continue;
      }

      let event;
      try {
        event = normalize(record.host, record.payload);
      } catch {
        event = null;
      }
      if (!event || typeof event !== 'object' || Array.isArray(event)) {
        skipped += 1;
        continue;
      }

      let candidates;
      try {
        candidates = index.match(event);
      } catch {
        skipped += 1;
        continue;
      }
      if (!Array.isArray(candidates)) {
        skipped += 1;
        continue;
      }

      try {
        observer.observe(event, candidates);
      } catch {
        skipped += 1;
      }
    }
  } catch {
    try {
      rl?.close();
    } catch {
      // Best-effort cleanup only.
    }
    return fail('STDIN_READ_FAILED');
  }

  let report;
  try {
    report = observer.report();
  } catch {
    return fail('REPORT_FAILED');
  }
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return fail('REPORT_FAILED');
  }

  emit({ ok: true, skipped, ...report }, 0);
}

try {
  await main();
} catch {
  fail('COMPARE_FAILED');
}
