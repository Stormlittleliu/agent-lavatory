import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initLocalProject } from '../src/core/local-project.mjs';
import { enableLocalCapture } from '../src/capture/local-capture-registry.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';
import { queryHistory } from '../src/history/history-query.mjs';
import { runAntigravityHook } from '../antigravity-residue-hook.mjs';
import { runCodexHook } from '../codex-residue-hook.mjs';
import { runClaudeHook } from '../claude-residue-hook.mjs';
import { createDshResidueObserver } from '../dsh-residue-observer/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CODEX_HOOK = path.join(ROOT, 'codex-residue-hook.mjs');
const CLAUDE_HOOK = path.join(ROOT, 'claude-residue-hook.mjs');

function makeTempDir(t, prefix = 'lavatory-contract-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
    }
  });
  return dir;
}

function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^(LAVATORY_|PROJECT_DOCS_)/.test(k)) {
      env[k] = v;
    }
  }
  return { ...env, ...extra };
}

function spawnHookAsync(scriptPath, inputText, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(inputText, 'utf8');
  });
}

test('cross-host R1 contract: all 4 hosts capture non-zero events, redact secrets/reasoning, preserve verifiable parent_session_id, and project optional Antigravity toolResponse', (t) => {
  const tmp = makeTempDir(t);
  const projectDir = path.join(tmp, 'repo');
  const userHome = path.join(tmp, 'user-home');
  fs.mkdirSync(path.join(projectDir, '.git'), { recursive: true });
  fs.mkdirSync(userHome, { recursive: true });

  const local = initLocalProject(projectDir);
  enableLocalCapture({ root: local.root, project: local.project, userDataDir: userHome });
  const env = cleanEnv({ LAVATORY_HOME: userHome });

  const secret = 'sk_test_51ContractSecretValue999999';
  const hiddenThought = 'internal-cot-must-not-persist';

  // 1. Codex (camelCase delegation aliases accepted)
  const codexRes = runCodexHook({
    rawInput: JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'codex-child-1',
      parentSessionId: 'codex-parent-1',
      agentId: 'codex-worker',
      agentPath: '/worker/a',
      cwd: projectDir,
      tool_use_id: 'cx-1',
      tool_name: 'shell',
      tool_input: { cmd: 'echo ok', token: secret, reasoning: hiddenThought },
    }),
    env,
  });
  assert.equal(codexRes.ok, true);

  // 2. Claude (snake_case delegation preserved)
  const claudeRes = runClaudeHook({
    rawInput: JSON.stringify({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'claude-child-1',
      parent_session_id: 'claude-parent-1',
      agent_id: 'claude-sub',
      cwd: projectDir,
      prompt: `check password=${secret}`,
    }),
    env,
  });
  assert.equal(claudeRes.ok, true);

  // 3. DSH observer
  const dshObserver = createDshResidueObserver({ env });
  t.after(() => dshObserver.close());
  const dshRes = dshObserver.handleSessionEvent(
    { id: 'dsh-child-1', header: { cwd: projectDir, parentSessionId: 'dsh-parent-1', agentId: 'dsh-exec' } },
    { type: 'tool/call', seq: 1, data: { callId: 'd-1', name: 'read', arguments: JSON.stringify({ api_key: secret, thinking: hiddenThought }) } },
  );
  assert.equal(dshRes?.ok, true);

  // 4. Antigravity (keeps parent_session_id: null; preserves optional sanitized toolResponse)
  const agPre = runAntigravityHook({
    stdinText: JSON.stringify({
      hookEventName: 'PreToolUse',
      conversationId: 'ag-sess-1',
      stepIdx: 1,
      cwd: projectDir,
      toolCall: { id: 'ag-call-1', name: 'run_command', args: { cmd: 'npm test', token: secret, reasoning: hiddenThought } },
    }),
    env,
  });
  assert.equal(agPre.ok, true);

  const agPost = runAntigravityHook({
    stdinText: JSON.stringify({
      hookEventName: 'PostToolUse',
      conversationId: 'ag-sess-1',
      stepIdx: 2,
      cwd: projectDir,
      toolCall: { id: 'ag-call-1', name: 'run_command' },
      toolResponse: { ok: true, output: `done bearer ${secret}`, reasoning: hiddenThought },
    }),
    env,
  });
  assert.equal(agPost.ok, true);

  const store = openResidueStore({ dataDir: local.dataDir });
  t.after(() => store.close());
  const sessions = store.listSessions({ project: local.project });
  const countsByHost = Object.fromEntries(sessions.map((s) => [s.host, s.event_count]));
  assert.equal(countsByHost.codex, 1);
  assert.equal(countsByHost.claude, 1);
  assert.equal(countsByHost.dsh, 1);
  assert.equal(countsByHost.antigravity, 2);

  // Inspect through queryHistory
  const qOpts = { dataDir: local.dataDir, project: local.project };
  const listed = queryHistory('history_list', { limit: 20 }, qOpts);
  assert.equal(listed.ok, true);
  const byHost = Object.fromEntries(listed.items.map((item) => [item.host, item]));
  assert.equal(byHost.codex.parent_session_id, 'codex-parent-1');
  assert.equal(byHost.claude.parent_session_id, 'claude-parent-1');
  assert.equal(byHost.dsh.parent_session_id, 'dsh-parent-1');
  assert.equal(byHost.antigravity.parent_session_id, null);

  const agTimeline = queryHistory('history_timeline', { host: 'antigravity', session_id: 'ag-sess-1' }, qOpts);
  assert.equal(agTimeline.ok, true);
  const agActions = agTimeline.items.filter((item) => item.kind === 'action');
  assert.equal(agActions.length, 1);
  assert.equal(agActions[0].status, 'success');

  const agAction = queryHistory('history_action', { host: 'antigravity', session_id: 'ag-sess-1', seq: 2 }, qOpts);
  assert.equal(agAction.ok, true);
  assert.equal(agAction.items.length, 1);
  assert.equal(agAction.items[0].results.length, 1);
  assert.match(agAction.items[0].results[0].text, /done/);
  assert.equal(agAction.items[0].results[0].text.includes(secret), false);
  assert.equal(agAction.items[0].results[0].text.includes(hiddenThought), false);

  for (const host of ['codex', 'claude', 'dsh', 'antigravity']) {
    const raw = JSON.stringify(store.readSession({ host, session_id: byHost[host].session_id, limit: 10 }));
    assert.equal(raw.includes(secret), false, `${host} must redact secret`);
    assert.equal(raw.includes(hiddenThought), false, `${host} must drop reasoning/thinking`);
  }
});

test('concurrent multi-process Codex and Claude hooks preserve contiguous monotonic seq without gaps', async (t) => {
  const tmp = makeTempDir(t, 'lavatory-concurrent-hooks-');
  const projectDir = path.join(tmp, 'repo');
  const userHome = path.join(tmp, 'user-home');
  fs.mkdirSync(path.join(projectDir, '.git'), { recursive: true });
  fs.mkdirSync(userHome, { recursive: true });

  const local = initLocalProject(projectDir);
  enableLocalCapture({ root: local.root, project: local.project, userDataDir: userHome });
  const env = cleanEnv({ LAVATORY_HOME: userHome });

  const codexPayloads = Array.from({ length: 6 }, (_, i) => JSON.stringify({
    hook_event_name: 'PreToolUse',
    session_id: 'concurrent-codex',
    cwd: projectDir,
    tool_use_id: `cx-parallel-${i}`,
    tool_name: 'shell',
    tool_input: { step: i },
  }));
  const claudePayloads = Array.from({ length: 6 }, (_, i) => JSON.stringify({
    hook_event_name: 'PreToolUse',
    session_id: 'concurrent-claude',
    cwd: projectDir,
    tool_use_id: `cl-parallel-${i}`,
    tool_name: 'Bash',
    tool_input: { step: i },
  }));

  const runs = await Promise.all([
    ...codexPayloads.map((body) => spawnHookAsync(CODEX_HOOK, body, { cwd: projectDir, env })),
    ...claudePayloads.map((body) => spawnHookAsync(CLAUDE_HOOK, body, { cwd: projectDir, env })),
  ]);
  for (const r of runs) {
    assert.equal(r.status, 0, r.stderr);
  }

  const qOpts = { dataDir: local.dataDir, project: local.project };
  const listed = queryHistory('history_list', {}, qOpts);
  assert.equal(listed.ok, true);
  const bySession = Object.fromEntries(listed.items.map((item) => [`${item.host}:${item.session_id}`, item]));
  for (const [host, sessionId] of [['codex', 'concurrent-codex'], ['claude', 'concurrent-claude']]) {
    assert.equal(bySession[`${host}:${sessionId}`]?.event_count, 6, `${host} should capture all 6 concurrent events`);
    const tl = queryHistory('history_timeline', { host, session_id: sessionId }, qOpts);
    assert.equal(tl.ok, true);
    assert.equal(tl.items.length, 6, `${host} timeline should list all 6 events`);
    assert.deepEqual(tl.health.gaps, [], `${host} concurrent capture must have zero seq gaps`);
    assert.deepEqual(tl.health.conflicts, [], `${host} concurrent capture must have zero seq conflicts`);
  }
});
