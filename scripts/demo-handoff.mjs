#!/usr/bin/env node
/**
 * Zero-model, offline, two-subprocess CLI handoff demo for Agent Lavatory.
 *
 * Orchestrates two independent fresh Node.js child processes against a real
 * temporary workspace directory:
 *   - Agent A (writer subprocess): initializes .lavatory/, writes a migration
 *     decision card with a unique per-run token + reason + next action, and
 *     sets focus via the CLI.
 *   - Agent B (reader subprocess): receives NO key/token/reason via args or
 *     env; discovers the card key and focus next action by reading
 *     .lavatory/HANDOFF.md, then reads the full card via the CLI.
 *
 * Asserts token match, expected reason, expected next action, distinct OS PIDs,
 * and path redaction, then cleans up the temporary directory.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXPECTED_KEY = 'test-db-migration';
const EXPECTED_TITLE = '测试库重建走迁移';
const EXPECTED_REASON = '测试库启动会重建，直接改表会丢';
const EXPECTED_NEXT_ACTION = '将修复写入 migrations/ 迁移脚本后重启测试库并运行测试';
const EXPECTED_SUMMARY = `${EXPECTED_REASON}；修复写进 migrations/ 迁移`;
const EXPECTED_FOCUS_SUMMARY = '测试库修复必须走 migrations/ 迁移';

function buildRedactor({ tempDir, repoRoot }) {
  const candidates = [];
  const addVariants = (rawPath, label) => {
    if (!rawPath || typeof rawPath !== 'string') return;
    const resolved = path.resolve(rawPath);
    const variants = new Set([
      rawPath,
      resolved,
      resolved.replaceAll('\\', '/'),
      resolved.replaceAll('/', '\\'),
    ]);
    try {
      const real = realpathSync(resolved);
      variants.add(real);
      variants.add(real.replaceAll('\\', '/'));
      variants.add(real.replaceAll('/', '\\'));
    } catch {
      // Path may already be cleaned up or non-existent.
    }
    for (const v of variants) {
      if (v && v.length > 3) {
        candidates.push({ raw: v, label });
      }
    }
  };

  addVariants(tempDir, '<TEMP_WORKSPACE>');
  addVariants(repoRoot, '<REPO_ROOT>');
  addVariants(os.tmpdir(), '<OS_TMPDIR>');
  addVariants(os.homedir(), '<USER_HOME>');
  candidates.sort((a, b) => b.raw.length - a.raw.length);

  return function redact(input) {
    let text = String(input ?? '');
    for (const { raw, label } of candidates) {
      text = text.split(raw).join(label);
    }
    text = text.replace(/[A-Za-z]:[\\/][^\s"'`<>|)\]}]+/g, '<REDACTED_PATH>');
    text = text.replace(
      /(^|[\s(`"'\[])\/(?:Users|home|tmp|var|private|etc)\/[^\s"'`<>|)\]}]+/g,
      '$1<REDACTED_PATH>',
    );
    return text;
  };
}

function cleanDemoEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_DEMO_')) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

function runCliJson(cliPath, args, { cwd, input } = {}) {
  const child = spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (child.error) {
    throw new Error(`CLI spawn failed (${args[0] || 'unknown'}): ${child.error.message}`);
  }
  let parsed = null;
  try {
    parsed = JSON.parse((child.stdout || '').trim());
  } catch {
    parsed = null;
  }
  if (child.status !== 0 || !parsed || parsed.ok !== true) {
    const detail = parsed
      ? `${parsed.code || 'ERROR'}: ${parsed.message || 'CLI returned ok=false'}`
      : (child.stderr || child.stdout || `exit=${child.status}`).trim();
    throw new Error(`CLI command "${args[0] || ''}" failed: ${detail}`);
  }
  return {
    cliPid: child.pid,
    data: parsed,
  };
}

function runAgentA() {
  const cliPath = process.env.LAVATORY_DEMO_CLI;
  const workspace = process.env.LAVATORY_DEMO_WORKSPACE;
  const token = process.env.LAVATORY_DEMO_TOKEN;
  assert.ok(cliPath && workspace && token, 'Agent A requires CLI path, workspace, and token.');

  const initRes = runCliJson(
    cliPath,
    ['init', '--workspace', workspace, '--project', 'demo-handoff', '--json'],
    { cwd: workspace },
  );

  const body = [
    `原因：${EXPECTED_REASON}。`,
    `下一步：${EXPECTED_NEXT_ACTION}。`,
    `校验令牌：${token}`,
  ].join('\n');

  const saveRes = runCliJson(
    cliPath,
    [
      'save',
      '--workspace',
      workspace,
      '--key',
      EXPECTED_KEY,
      '--category',
      'decision',
      '--title',
      EXPECTED_TITLE,
      '--summary',
      EXPECTED_SUMMARY,
      '--expected-version',
      '0',
      '--stdin',
      '--json',
    ],
    { cwd: workspace, input: body },
  );

  const focusRes = runCliJson(
    cliPath,
    [
      'focus',
      '--workspace',
      workspace,
      '--summary',
      EXPECTED_FOCUS_SUMMARY,
      '--next',
      EXPECTED_NEXT_ACTION,
      '--expected-version',
      '0',
      '--json',
    ],
    { cwd: workspace },
  );

  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      role: 'agent-a',
      pid: process.pid,
      initCliPid: initRes.cliPid,
      saveCliPid: saveRes.cliPid,
      focusCliPid: focusRes.cliPid,
      savedKey: saveRes.data.card.key,
      savedVersion: saveRes.data.card.version,
      focusVersion: focusRes.data.card.version,
    })}\n`,
  );
}

function discoverFromHandoff(handoffText) {
  const inlineMatch = handoffText.match(
    /^### `([a-z0-9][a-z0-9._-]{0,79})` \([^)]*\/decision\)/m,
  );
  const listMatch = handoffText.match(
    /^- `([a-z0-9][a-z0-9._-]{0,79})` (?:\([^)]*decision[^)]*\)|\[[^\]]+\]):/m,
  );
  const discoveredKey = inlineMatch?.[1] || listMatch?.[1] || null;
  const nextMatch = handoffText.match(/^- Next:\s*(.+)$/m);
  const handoffNext = nextMatch ? nextMatch[1].trim() : '';
  return { discoveredKey, handoffNext };
}

function runAgentB() {
  const cliPath = process.env.LAVATORY_DEMO_CLI;
  const workspace = process.env.LAVATORY_DEMO_WORKSPACE;
  assert.ok(cliPath && workspace, 'Agent B requires CLI path and workspace.');
  assert.equal(
    process.env.LAVATORY_DEMO_TOKEN,
    undefined,
    'Agent B must not receive the token via environment.',
  );

  const handoffPath = path.join(workspace, '.lavatory', 'HANDOFF.md');
  const handoffText = readFileSync(handoffPath, 'utf8');
  const { discoveredKey, handoffNext } = discoverFromHandoff(handoffText);
  assert.ok(discoveredKey, 'Agent B failed to discover decision card key from .lavatory/HANDOFF.md.');

  const readRes = runCliJson(
    cliPath,
    ['read', discoveredKey, '--workspace', workspace, '--full', '--json'],
    { cwd: workspace },
  );
  assert.equal(readRes.data.mode, 'keys');
  assert.equal(readRes.data.cards.length, 1);

  const card = readRes.data.cards[0];
  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      role: 'agent-b',
      pid: process.pid,
      readCliPid: readRes.cliPid,
      discoveredKey,
      handoffNext,
      card: {
        key: card.key,
        category: card.category,
        domain: card.domain,
        title: card.title,
        summary: card.summary,
        body: card.body,
        version: card.version,
      },
    })}\n`,
  );
}

function spawnRoleSubprocess(selfPath, role, { cwd, env, redact }) {
  const child = spawnSync(process.execPath, [selfPath, '--role', role], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (child.error) {
    throw new Error(`Subprocess ${role} failed to spawn: ${redact(child.error.message)}`);
  }
  if (child.status !== 0) {
    const detail = redact((child.stderr || child.stdout || `exit=${child.status}`).trim());
    throw new Error(`Subprocess ${role} exited with ${child.status}: ${detail}`);
  }
  let parsed;
  try {
    parsed = JSON.parse((child.stdout || '').trim());
  } catch {
    throw new Error(`Subprocess ${role} returned non-JSON output: ${redact(child.stdout)}`);
  }
  return parsed;
}

function runOrchestrator() {
  const selfPath = fileURLToPath(import.meta.url);
  const repoRoot = path.resolve(path.dirname(selfPath), '..');
  const cliPath = path.join(repoRoot, 'src', 'cli', 'cli.mjs');
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'lavatory-demo-handoff-'));
  const redact = buildRedactor({ tempDir, repoRoot });
  const uniqueToken = `MIG-${randomBytes(6).toString('hex')}`;

  try {
    const agentA = spawnRoleSubprocess(selfPath, 'agent-a', {
      cwd: tempDir,
      env: cleanDemoEnv({
        LAVATORY_DEMO_CLI: cliPath,
        LAVATORY_DEMO_WORKSPACE: tempDir,
        LAVATORY_DEMO_TOKEN: uniqueToken,
      }),
      redact,
    });

    const agentB = spawnRoleSubprocess(selfPath, 'agent-b', {
      cwd: tempDir,
      env: cleanDemoEnv({
        LAVATORY_DEMO_CLI: cliPath,
        LAVATORY_DEMO_WORKSPACE: tempDir,
      }),
      redact,
    });

    // Assert distinct OS processes across parent, Agent A, Agent B, and CLI calls.
    assert.ok(Number.isInteger(agentA.pid) && agentA.pid > 0, 'Agent A PID must be a positive integer.');
    assert.ok(Number.isInteger(agentB.pid) && agentB.pid > 0, 'Agent B PID must be a positive integer.');
    assert.notEqual(agentA.pid, agentB.pid, 'Agent A and Agent B must have different PIDs.');
    assert.notEqual(agentA.pid, process.pid, 'Agent A must be a separate subprocess from orchestrator.');
    assert.notEqual(agentB.pid, process.pid, 'Agent B must be a separate subprocess from orchestrator.');
    assert.notEqual(agentA.saveCliPid, agentB.readCliPid, 'Write CLI and Read CLI must have different PIDs.');

    // Assert handoff discovery and card content.
    assert.equal(agentB.discoveredKey, EXPECTED_KEY, 'Agent B must discover the migration decision key via HANDOFF.md.');
    assert.equal(agentB.card.key, EXPECTED_KEY, 'Read card key must match discovered key.');
    assert.equal(agentB.card.category, 'decision', 'Read card category must be decision.');
    assert.ok(agentB.card.body.includes(uniqueToken), 'Read card body must contain the unique per-run token.');
    assert.ok(
      agentB.card.summary.includes(EXPECTED_REASON) && agentB.card.body.includes(EXPECTED_REASON),
      'Read card must preserve the expected reason.',
    );
    assert.ok(
      agentB.card.body.includes(EXPECTED_NEXT_ACTION) && agentB.handoffNext.includes(EXPECTED_NEXT_ACTION),
      'Read card and HANDOFF focus must preserve the expected next action.',
    );

    const summary = {
      ok: true,
      mode: 'zero-model-cli-handoff-demo',
      network: 'none',
      workspace: '<TEMP_WORKSPACE>',
      token: uniqueToken,
      agent_a: {
        pid: agentA.pid,
        cli_pids: {
          init: agentA.initCliPid,
          save: agentA.saveCliPid,
          focus: agentA.focusCliPid,
        },
        wrote_key: agentA.savedKey,
        version: agentA.savedVersion,
      },
      agent_b: {
        pid: agentB.pid,
        cli_pids: {
          read: agentB.readCliPid,
        },
        discovered_from: '.lavatory/HANDOFF.md',
        discovered_key: agentB.discoveredKey,
        read_title: agentB.card.title,
        reason_matched: true,
        next_action_matched: true,
        token_matched: true,
      },
      assertions: {
        different_agent_pids: agentA.pid !== agentB.pid,
        different_cli_pids: agentA.saveCliPid !== agentB.readCliPid,
        discovered_via_handoff: agentB.discoveredKey === EXPECTED_KEY,
        token_verified: agentB.card.body.includes(uniqueToken),
        reason_verified: agentB.card.body.includes(EXPECTED_REASON),
        next_action_verified:
          agentB.card.body.includes(EXPECTED_NEXT_ACTION) &&
          agentB.handoffNext.includes(EXPECTED_NEXT_ACTION),
        local_paths_redacted: true,
      },
    };

    const output = redact(`${JSON.stringify(summary, null, 2)}\n`);
    assert.ok(!output.includes(tempDir), 'Output must not leak temporary workspace path.');
    assert.ok(!output.includes(repoRoot), 'Output must not leak repository root path.');
    assert.ok(!output.includes(os.homedir()), 'Output must not leak user home path.');
    process.stdout.write(output);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const roleIdx = process.argv.indexOf('--role');
const role = roleIdx !== -1 ? process.argv[roleIdx + 1] : null;

try {
  if (role === 'agent-a') {
    runAgentA();
  } else if (role === 'agent-b') {
    runAgentB();
  } else {
    runOrchestrator();
  }
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`DEMO_FAILED: ${msg}\n`);
  process.exitCode = 1;
}
