import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initLocalProject } from '../src/core/local-project.mjs';
import { resolveProject } from '../src/core/project.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const BUILD_SCRIPT = path.join(REPO_ROOT, 'build-codex.mjs');
const LAUNCHER_PATH = path.join(REPO_ROOT, 'launcher.mjs');
const HOOK_SCRIPT_PATH = path.join(REPO_ROOT, 'codex-residue-hook.mjs');
const TEMPLATE_DIR = path.join(REPO_ROOT, 'codex');
const EXAMPLE_HOOKS_PATH = path.join(REPO_ROOT, 'codex-hooks.example.json');

const EXPECTED_EVENT_SPECS = {
  SessionStart: { async: false, timeout: 5 },
  UserPromptSubmit: { async: true, timeout: 10 },
  PreToolUse: { async: true, timeout: 10 },
  PostToolUse: { async: true, timeout: 10 },
  PostToolUseFailure: { async: true, timeout: 10 },
  Stop: { async: false, timeout: 10 },
  SubagentStart: { async: true, timeout: 10 },
  SubagentStop: { async: false, timeout: 10 },
  PreCompact: { async: true, timeout: 10 },
  PostCompact: { async: true, timeout: 10 },
  Interrupt: { async: false, timeout: 3 },
  SessionEnd: { async: false, timeout: 3 },
};

function runBuild(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BUILD_SCRIPT, ...args], {
      cwd: REPO_ROOT,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

function cleanHookEnv(extra = {}) {
  const env = { ...process.env };
  delete env.LAVATORY_HOME;
  delete env.PROJECT_DOCS_HOME;
  delete env.LAVATORY_ROOT;
  delete env.LAVATORY_PROJECT;
  delete env.PROJECT_DOCS_PROJECT;
  delete env.LAVATORY_CAPTURE_PROJECTS;
  delete env.LAVATORY_HISTORY;
  delete env.LAVATORY_ALLOW_PROJECTS;
  return { ...env, ...extra };
}

function runShellHookHandler(handler, { cwd, env, stdinText }) {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === 'win32';
    let child;
    if (isWin) {
      const systemRoot = process.env.SystemRoot || process.env.windir || '';
      const psCandidate = systemRoot
        ? path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        : '';
      const powershell =
        psCandidate && existsSync(psCandidate) ? psCandidate : 'powershell.exe';
      child = spawn(
        powershell,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', handler.commandWindows],
        {
          cwd,
          env,
          windowsHide: true,
          shell: false,
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
    } else {
      child = spawn('/bin/sh', ['-c', handler.command], {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    }
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
    child.stdin.end(stdinText, 'utf8');
  });
}

async function makeTempRoot(t, prefix = 'lavatory-codex-') {
  const created = await mkdtemp(path.join(tmpdir(), prefix));
  const root = await realpath(created);
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

async function makeProject(root, name = 'target-project') {
  const projectDir = path.join(root, name);
  await mkdir(path.join(projectDir, '.git'), { recursive: true });
  return projectDir;
}

/**
 * Minimal strict TOML 1.0 parser covering tables, bare/quoted keys,
 * basic strings, arrays of strings, inline tables, and booleans.
 */
function parseSimpleToml(text) {
  assert.equal(text.includes('\r\n'), false, 'TOML must use LF line endings');
  assert.equal(text.endsWith('\n'), true, 'TOML must end with a newline');

  const root = {};
  let currentTable = root;
  const lines = text.split('\n');

  function skipWs(str, pos) {
    while (pos < str.length && (str[pos] === ' ' || str[pos] === '\t')) pos += 1;
    return pos;
  }

  function parseBasicString(str, pos) {
    assert.equal(str[pos], '"', `Expected '"' at ${pos}`);
    pos += 1;
    let out = '';
    while (pos < str.length) {
      const ch = str[pos];
      if (ch === '"') {
        return { value: out, pos: pos + 1 };
      }
      if (ch === '\\') {
        pos += 1;
        const esc = str[pos];
        assert.ok(esc !== undefined, 'Unterminated escape in TOML string');
        if (esc === 'b') out += '\b';
        else if (esc === 't') out += '\t';
        else if (esc === 'n') out += '\n';
        else if (esc === 'f') out += '\f';
        else if (esc === 'r') out += '\r';
        else if (esc === '"') out += '"';
        else if (esc === '\\') out += '\\';
        else if (esc === 'u') {
          const hex = str.slice(pos + 1, pos + 5);
          assert.match(hex, /^[0-9a-fA-F]{4}$/, `Invalid \\u escape: ${hex}`);
          out += String.fromCodePoint(parseInt(hex, 16));
          pos += 4;
        } else if (esc === 'U') {
          const hex = str.slice(pos + 1, pos + 9);
          assert.match(hex, /^[0-9a-fA-F]{8}$/, `Invalid \\U escape: ${hex}`);
          out += String.fromCodePoint(parseInt(hex, 16));
          pos += 8;
        } else {
          assert.fail(`Invalid TOML escape \\${esc}`);
        }
        pos += 1;
      } else {
        assert.ok(ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f, 'Unescaped control char in TOML string');
        out += ch;
        pos += 1;
      }
    }
    assert.fail('Unterminated TOML string');
  }

  function parseKey(str, pos) {
    pos = skipWs(str, pos);
    if (str[pos] === '"') {
      const parsed = parseBasicString(str, pos);
      return { key: parsed.value, pos: parsed.pos };
    }
    const match = /^[A-Za-z0-9_-]+/.exec(str.slice(pos));
    assert.ok(match, `Invalid TOML bare key at: ${str.slice(pos)}`);
    return { key: match[0], pos: pos + match[0].length };
  }

  function parseValue(str, pos) {
    pos = skipWs(str, pos);
    if (str[pos] === '"') {
      return parseBasicString(str, pos);
    }
    if (str[pos] === '[') {
      pos += 1;
      const arr = [];
      pos = skipWs(str, pos);
      if (str[pos] === ']') return { value: arr, pos: pos + 1 };
      for (;;) {
        const item = parseValue(str, pos);
        arr.push(item.value);
        pos = skipWs(str, item.pos);
        if (str[pos] === ',') {
          pos = skipWs(str, pos + 1);
          if (str[pos] === ']') return { value: arr, pos: pos + 1 };
          continue;
        }
        assert.equal(str[pos], ']', `Expected ']' in TOML array at: ${str.slice(pos)}`);
        return { value: arr, pos: pos + 1 };
      }
    }
    if (str[pos] === '{') {
      pos += 1;
      const obj = {};
      pos = skipWs(str, pos);
      if (str[pos] === '}') return { value: obj, pos: pos + 1 };
      for (;;) {
        const keyRes = parseKey(str, pos);
        pos = skipWs(str, keyRes.pos);
        assert.equal(str[pos], '=', `Expected '=' in inline table at: ${str.slice(pos)}`);
        const valRes = parseValue(str, pos + 1);
        assert.equal(Object.hasOwn(obj, keyRes.key), false, `Duplicate inline table key: ${keyRes.key}`);
        obj[keyRes.key] = valRes.value;
        pos = skipWs(str, valRes.pos);
        if (str[pos] === ',') {
          pos += 1;
          // TOML 1.0 inline tables forbid trailing commas
          assert.notEqual(str[skipWs(str, pos)], '}', 'Trailing comma forbidden in TOML 1.0 inline table');
          continue;
        }
        assert.equal(str[pos], '}', `Expected '}' in inline table at: ${str.slice(pos)}`);
        return { value: obj, pos: pos + 1 };
      }
    }
    if (str.startsWith('true', pos)) return { value: true, pos: pos + 4 };
    if (str.startsWith('false', pos)) return { value: false, pos: pos + 5 };
    assert.fail(`Unsupported TOML value at: ${str.slice(pos)}`);
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      assert.equal(line.endsWith(']'), true, `Invalid table header: ${line}`);
      const inner = line.slice(1, -1);
      let pos = 0;
      const parts = [];
      for (;;) {
        const k = parseKey(inner, pos);
        parts.push(k.key);
        pos = skipWs(inner, k.pos);
        if (pos === inner.length) break;
        assert.equal(inner[pos], '.', `Expected '.' in table header: ${line}`);
        pos += 1;
      }
      let target = root;
      for (const part of parts) {
        if (!Object.hasOwn(target, part)) target[part] = {};
        target = target[part];
      }
      currentTable = target;
      continue;
    }
    const keyRes = parseKey(line, 0);
    let pos = skipWs(line, keyRes.pos);
    assert.equal(line[pos], '=', `Expected '=' on line: ${line}`);
    const valRes = parseValue(line, pos + 1);
    pos = skipWs(line, valRes.pos);
    assert.equal(pos, line.length, `Unexpected trailing content on TOML line: ${line.slice(pos)}`);
    currentTable[keyRes.key] = valRes.value;
  }

  return root;
}

function assertCodexHooksSchema(hooksJson, outDir) {
  const expectedCapturePath = path.join(outDir, 'hooks', 'capture.mjs');
  const expectedCommand = `"${process.execPath}" "${expectedCapturePath}"`;
  const expectedCommandWindows = `& "${process.execPath}" "${expectedCapturePath}"`;

  assert.equal(typeof hooksJson.description, 'string');
  assert.ok(hooksJson.hooks && typeof hooksJson.hooks === 'object');
  assert.deepEqual(
    Object.keys(hooksJson.hooks).sort(),
    Object.keys(EXPECTED_EVENT_SPECS).sort(),
  );

  for (const [eventName, spec] of Object.entries(EXPECTED_EVENT_SPECS)) {
    const groups = hooksJson.hooks[eventName];
    assert.equal(Array.isArray(groups), true, `${eventName} must be an array`);
    assert.equal(groups.length, 1, `${eventName} must have 1 group`);
    assert.equal(Array.isArray(groups[0].hooks), true);
    assert.equal(groups[0].hooks.length, 1);
    const handler = groups[0].hooks[0];
    assert.equal(handler.type, 'command');
    assert.equal(handler.command, expectedCommand);
    assert.equal(handler.commandWindows, expectedCommandWindows);
    assert.equal(handler.timeout, spec.timeout);
    assert.equal(Boolean(handler.async), spec.async);
    if (!spec.async) {
      assert.equal(Object.hasOwn(handler, 'async'), false, `${eventName} must not set async`);
    }
    assert.equal(Object.hasOwn(handler, 'additionalContext'), false);
    assert.equal(Object.hasOwn(handler, 'systemMessage'), false);
  }

  return hooksJson.hooks.UserPromptSubmit[0].hooks[0];
}

test('default generation copies template, writes valid config.mcp.toml, and emits no hooks', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Target Project');
  const outDir = path.join(root, 'generated codex');

  const result = await runBuild([projectDir, outDir]);
  assert.equal(result.code, 0, result.stderr);

  const expectedProject = resolveProject({ cwd: projectDir, env: {} });
  const escapedOutDir = outDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(result.stdout, new RegExp(`Generated Codex bundle at ${escapedOutDir}`));
  assert.match(result.stdout, new RegExp(`project: ${expectedProject}`));
  assert.match(result.stdout, /server: mcp-agent-lavatory/);
  assert.match(result.stdout, /history: disabled/);
  assert.match(result.stdout, /capture: disabled/);

  for (const relative of [
    'AGENTS.md',
    'skills/lavatory-workflow/SKILL.md',
    'README.md',
    'config.mcp.toml',
  ]) {
    assert.equal(existsSync(path.join(outDir, relative)), true, `${relative} must exist`);
  }

  assert.equal(existsSync(path.join(outDir, 'hooks')), false, 'default build must not emit hooks/');
  assert.equal(existsSync(path.join(outDir, 'hooks.json')), false, 'default build must not emit hooks.json');

  const copiedRules = await readFile(path.join(outDir, 'AGENTS.md'), 'utf8');
  assert.equal(copiedRules.includes('NEGATIVE_UNANCHORED'), true);
  assert.equal(copiedRules.includes('freshness_status'), true);
  assert.equal(copiedRules.includes('recheck'), true);
  assert.equal(copiedRules.includes('lavatory://'), true);

  const copiedSkill = await readFile(
    path.join(outDir, 'skills', 'lavatory-workflow', 'SKILL.md'),
    'utf8',
  );
  assert.match(copiedSkill, /^---\r?\nname: lavatory-workflow\r?\ndescription: /);
  assert.equal(copiedSkill.includes('NEGATIVE_UNANCHORED'), true);
  assert.equal(copiedSkill.includes('lavatory_explore'), true);
  assert.equal(copiedSkill.includes('lavatory anchor'), true);

  const tomlRaw = await readFile(path.join(outDir, 'config.mcp.toml'), 'utf8');
  assert.match(tomlRaw, /^\[mcp_servers\.mcp-agent-lavatory\]\n/);
  const parsedToml = parseSimpleToml(tomlRaw);
  assert.deepEqual(parsedToml, {
    mcp_servers: {
      'mcp-agent-lavatory': {
        command: process.execPath,
        args: [LAUNCHER_PATH],
        cwd: projectDir,
        env: {
          LAVATORY_PROJECT: expectedProject,
        },
        enabled: true,
      },
    },
  });
});

test('local .lavatory project with full options generates quoted TOML server, hooks.json matching example, dual-writes via shell, and isolates workspaces', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Local Repo');
  const otherGitDir = await makeProject(root, 'Other Git Repo');
  const otherLocalDir = await makeProject(root, 'Other Local Repo');
  const local = initLocalProject(projectDir);
  const otherLocal = initLocalProject(otherLocalDir);
  const outDir = path.join(root, 'custom codex out');
  const archiveDir = path.join(root, 'archive data');

  const result = await runBuild([
    projectDir,
    outDir,
    '--enable-history',
    '--enable-capture',
    '--allow-projects',
    'beta',
    '--data-dir',
    archiveDir,
    '--server-name',
    'lav.v2',
  ]);
  assert.equal(result.code, 0, result.stderr);

  assert.match(local.project, /^lav-[0-9a-f]{32}$/);
  assert.match(result.stdout, /mode: local/);
  assert.match(result.stdout, new RegExp(`root: ${local.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(result.stdout, new RegExp(`project: ${local.project}`));
  assert.match(result.stdout, /server: lav\.v2/);
  assert.match(result.stdout, /history: enabled/);
  assert.match(result.stdout, /capture: enabled/);

  const tomlRaw = await readFile(path.join(outDir, 'config.mcp.toml'), 'utf8');
  assert.match(tomlRaw, /^\[mcp_servers\."lav\.v2"\]\n/);
  const parsedToml = parseSimpleToml(tomlRaw);
  assert.deepEqual(parsedToml, {
    mcp_servers: {
      'lav.v2': {
        command: process.execPath,
        args: [LAUNCHER_PATH],
        cwd: projectDir,
        env: {
          LAVATORY_ROOT: local.root,
          LAVATORY_PROJECT: local.project,
          LAVATORY_HISTORY: '1',
          LAVATORY_ALLOW_PROJECTS: 'beta',
          LAVATORY_HOME: path.resolve(archiveDir),
        },
        enabled: true,
      },
    },
  });

  const hooksJson = JSON.parse(await readFile(path.join(outDir, 'hooks.json'), 'utf8'));
  const exampleHooks = JSON.parse(await readFile(EXAMPLE_HOOKS_PATH, 'utf8'));
  assert.deepEqual(Object.keys(hooksJson.hooks).sort(), Object.keys(exampleHooks.hooks).sort());
  const promptHandler = assertCodexHooksSchema(hooksJson, outDir);
  const stopHandler = hooksJson.hooks.Stop[0].hooks[0];

  const captureWrapper = await readFile(path.join(outDir, 'hooks', 'capture.mjs'), 'utf8');
  assert.equal(captureWrapper.includes('\r\n'), false);
  assert.equal(captureWrapper.endsWith('\n'), true);
  assert.equal(captureWrapper.includes(pathToFileURL(HOOK_SCRIPT_PATH).href), true);
  assert.equal(captureWrapper.includes('LAVATORY_PROJECT'), false);
  assert.equal(
    captureWrapper.includes(`process.env.LAVATORY_ROOT = ${JSON.stringify(local.root)};`),
    true,
  );
  assert.equal(
    captureWrapper.includes(
      `process.env.LAVATORY_CAPTURE_PROJECTS = ${JSON.stringify(`${local.project},beta`)};`,
    ),
    true,
  );

  const childEnv = cleanHookEnv();
  const sessionId = 'codex-shell-local-e2e';

  const promptRun = await runShellHookHandler(promptHandler, {
    cwd: projectDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hook_event_name: 'UserPromptSubmit',
      session_id: sessionId,
      turn_id: 'turn-1',
      prompt: 'inspect local project',
      cwd: projectDir,
    }),
  });
  assert.equal(promptRun.code, 0, promptRun.stderr);
  assert.equal(promptRun.stdout, '');

  const stopRun = await runShellHookHandler(stopHandler, {
    cwd: projectDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hook_event_name: 'Stop',
      session_id: sessionId,
      turn_id: 'turn-1',
      last_assistant_message: 'done',
      cwd: projectDir,
    }),
  });
  assert.equal(stopRun.code, 0, stopRun.stderr);
  assert.equal(stopRun.stdout, '{}');

  const unrelatedGitRun = await runShellHookHandler(promptHandler, {
    cwd: otherGitDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'codex-unrelated-git',
      turn_id: 'turn-0',
      tool_name: 'Bash',
      cwd: otherGitDir,
    }),
  });
  assert.equal(unrelatedGitRun.code, 0, unrelatedGitRun.stderr);
  assert.equal(unrelatedGitRun.stdout, '');

  const unrelatedLocalRun = await runShellHookHandler(promptHandler, {
    cwd: otherLocalDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'codex-unrelated-local',
      turn_id: 'turn-0',
      tool_name: 'Bash',
      cwd: otherLocalDir,
    }),
  });
  assert.equal(unrelatedLocalRun.code, 0, unrelatedLocalRun.stderr);
  assert.equal(unrelatedLocalRun.stdout, '');

  const archiveDb = path.join(archiveDir, 'residue.sqlite');
  const localDb = path.join(projectDir, '.lavatory', 'local', 'residue.sqlite');
  const otherLocalDb = path.join(otherLocal.dataDir, 'residue.sqlite');
  assert.equal(existsSync(archiveDb), true, 'archive residue.sqlite must exist');
  assert.equal(existsSync(localDb), true, 'project local residue.sqlite must exist');
  assert.equal(existsSync(otherLocalDb), false, 'unrelated local residue.sqlite must not be created');
  assert.equal(existsSync(path.join(archiveDir, 'capture-errors.jsonl')), false);

  for (const dataDir of [archiveDir, path.join(projectDir, '.lavatory', 'local')]) {
    const store = openResidueStore({ dataDir });
    try {
      const sessions = store.listSessions({ host: 'codex' });
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0].project, local.project);
      assert.equal(sessions[0].session_id, sessionId);
      assert.equal(sessions[0].event_count, 2);

      const events = store.readSession({
        host: 'codex',
        session_id: sessionId,
        project: local.project,
      });
      assert.equal(events.length, 2);
      assert.equal(events[0].event_type, 'UserPromptSubmit');
      assert.equal(events[0].payload.prompt, 'inspect local project');
      assert.equal(events[1].event_type, 'Stop');
      assert.equal(events[1].payload.last_assistant_message, 'done');
    } finally {
      store.close();
    }
  }
});

test('supports --flag=value syntax, deduplicates allow-projects, and enforces non-local multi-workspace isolation', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'eq-project');
  const otherProjectDir = await makeProject(root, 'other-eq-project');
  const outDir = path.join(root, 'eq-out');
  const dataDir = path.join(root, 'eq-data');
  const resolvedProject = resolveProject({ cwd: projectDir, env: {} });
  const otherProject = resolveProject({ cwd: otherProjectDir, env: {} });

  const result = await runBuild([
    projectDir,
    outDir,
    '--enable-capture',
    `--allow-projects=${resolvedProject},beta,gamma`,
    `--data-dir=${dataDir}`,
    '--server-name=eq-server',
  ]);
  assert.equal(result.code, 0, result.stderr);

  const parsedToml = parseSimpleToml(await readFile(path.join(outDir, 'config.mcp.toml'), 'utf8'));
  assert.deepEqual(parsedToml.mcp_servers['eq-server'].env, {
    LAVATORY_PROJECT: resolvedProject,
    LAVATORY_ALLOW_PROJECTS: `${resolvedProject},beta,gamma`,
    LAVATORY_HOME: path.resolve(dataDir),
  });

  const captureWrapper = await readFile(path.join(outDir, 'hooks', 'capture.mjs'), 'utf8');
  assert.equal(
    captureWrapper.includes(
      `process.env.LAVATORY_CAPTURE_PROJECTS = ${JSON.stringify(`${resolvedProject},beta,gamma`)};`,
    ),
    true,
  );
  assert.equal(captureWrapper.includes('LAVATORY_ROOT'), false);
  assert.equal(captureWrapper.includes('LAVATORY_PROJECT'), false);

  const hooksJson = JSON.parse(await readFile(path.join(outDir, 'hooks.json'), 'utf8'));
  const handler = assertCodexHooksSchema(hooksJson, outDir);
  const childEnv = cleanHookEnv();

  const allowedRun = await runShellHookHandler(handler, {
    cwd: projectDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'eq-allowed',
      turn_id: 't1',
      prompt: 'capture allowed',
      cwd: projectDir,
    }),
  });
  assert.equal(allowedRun.code, 0, allowedRun.stderr);

  const deniedRun = await runShellHookHandler(handler, {
    cwd: otherProjectDir,
    env: childEnv,
    stdinText: JSON.stringify({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'eq-denied',
      turn_id: 't1',
      prompt: 'must not capture',
      cwd: otherProjectDir,
    }),
  });
  assert.equal(deniedRun.code, 0, deniedRun.stderr);

  const store = openResidueStore({ dataDir });
  try {
    const allowedSessions = store.listSessions({ host: 'codex', project: resolvedProject });
    assert.equal(allowedSessions.length, 1);
    assert.equal(allowedSessions[0].session_id, 'eq-allowed');

    const deniedSessions = store.listSessions({ host: 'codex', project: otherProject });
    assert.equal(deniedSessions.length, 0);
  } finally {
    store.close();
  }
});

test('rejects invalid arguments, unknown/duplicate flags, missing values, and existing output', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const freshOut = path.join(root, 'never-created');
  const fileAsProject = path.join(root, 'not-a-dir.txt');
  await writeFile(fileAsProject, 'file', 'utf8');

  const cases = [
    { args: [], pattern: /Usage: node build-codex\.mjs/ },
    { args: [projectDir], pattern: /Usage: node build-codex\.mjs/ },
    { args: [projectDir, freshOut, 'extra'], pattern: /Usage: node build-codex\.mjs/ },
    { args: [projectDir, freshOut, '--unknown'], pattern: /Unknown option: --unknown/ },
    { args: [projectDir, freshOut, '-x'], pattern: /Unknown option: -x/ },
    { args: [projectDir, freshOut, '--enable-history=1'], pattern: /does not accept a value/ },
    {
      args: [projectDir, freshOut, '--enable-capture', '--enable-capture'],
      pattern: /Duplicate option: --enable-capture/,
    },
    {
      args: [projectDir, freshOut, '--server-name', 'alpha', '--server-name=beta'],
      pattern: /Duplicate option: --server-name/,
    },
    { args: [projectDir, freshOut, '--data-dir'], pattern: /Missing value for --data-dir/ },
    { args: [projectDir, freshOut, '--data-dir='], pattern: /Missing value for --data-dir/ },
    {
      args: [projectDir, freshOut, '--allow-projects', '--enable-history'],
      pattern: /Missing value for --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--allow-projects', 'beta,'],
      pattern: /Invalid project ID in --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--allow-projects', 'UPPER'],
      pattern: /Invalid project ID in --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--allow-projects=-bad'],
      pattern: /Invalid project ID in --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--data-dir', 'relative-data'],
      pattern: /Data directory must be an absolute path/,
    },
    {
      args: [projectDir, freshOut, '--server-name', 'Bad_Name'],
      pattern: /Invalid --server-name/,
    },
    {
      args: [projectDir, freshOut, '--server-name', '.leading-dot'],
      pattern: /Invalid --server-name/,
    },
    {
      args: [projectDir, freshOut, '--server-name', 'a'.repeat(65)],
      pattern: /Invalid --server-name/,
    },
    {
      args: ['relative-project', freshOut],
      pattern: /Project directory must be an absolute path/,
    },
    {
      args: [projectDir, 'relative-output'],
      pattern: /Output directory must be an absolute path/,
    },
    {
      args: [path.join(root, 'missing-project'), freshOut],
      pattern: /Project directory does not exist/,
    },
    {
      args: [fileAsProject, freshOut],
      pattern: /Project directory is not a directory/,
    },
  ];

  for (const { args, pattern } of cases) {
    const result = await runBuild(args);
    assert.notEqual(result.code, 0, `expected failure for args: ${args.join(' ')}`);
    assert.match(result.stderr, pattern, `unexpected stderr for args: ${args.join(' ')}`);
    assert.equal(existsSync(freshOut), false);
  }

  const existingOut = path.join(root, 'existing-output');
  await mkdir(existingOut);
  const sentinel = path.join(existingOut, 'sentinel.txt');
  await writeFile(sentinel, 'keep-me', 'utf8');

  const existingResult = await runBuild([projectDir, existingOut]);
  assert.notEqual(existingResult.code, 0);
  assert.match(existingResult.stderr, /Output directory already exists/);
  assert.equal(await readFile(sentinel, 'utf8'), 'keep-me');
});

test('rejects output paths equal to or inside the source package or codex template', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const unique = path.basename(root).replace(/[^a-zA-Z0-9_-]/g, '_');
  const insidePackage = path.join(REPO_ROOT, `build-codex-test-output-${unique}`);
  const insideTemplate = path.join(TEMPLATE_DIR, `build-codex-test-output-${unique}`);
  t.after(() => rm(insidePackage, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  t.after(() => rm(insideTemplate, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  let result = await runBuild([projectDir, REPO_ROOT]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /outside the source package directory/);

  result = await runBuild([projectDir, insidePackage]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /outside the source package directory/);
  assert.equal(existsSync(insidePackage), false);

  result = await runBuild([projectDir, TEMPLATE_DIR]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /codex template directory or inside it/);

  result = await runBuild([projectDir, insideTemplate]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /codex template directory or inside it/);
  assert.equal(existsSync(insideTemplate), false);
});

test('rejects an outside-looking output that reaches the source package or template through a link', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const repoLink = path.join(root, 'link-to-repo');
  const templateLink = path.join(root, 'link-to-template');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';

  try {
    await symlink(REPO_ROOT, repoLink, linkType);
    await symlink(TEMPLATE_DIR, templateLink, linkType);
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EINVAL'].includes(error?.code)) {
      t.skip(`directory links are unavailable in this environment: ${error.code}`);
      return;
    }
    throw error;
  }

  const leaf = `build-codex-link-output-${path.basename(root).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const outViaRepoLink = path.join(repoLink, leaf);
  const actualInsideRepo = path.join(REPO_ROOT, leaf);
  const outViaTemplateLink = path.join(templateLink, leaf);
  const actualInsideTemplate = path.join(TEMPLATE_DIR, leaf);
  t.after(() => rm(actualInsideRepo, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  t.after(() =>
    rm(actualInsideTemplate, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );

  let result = await runBuild([projectDir, outViaRepoLink]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /outside the source package directory/);
  assert.equal(existsSync(outViaRepoLink), false);
  assert.equal(existsSync(actualInsideRepo), false);

  result = await runBuild([projectDir, outViaTemplateLink]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /codex template directory or inside it/);
  assert.equal(existsSync(outViaTemplateLink), false);
  assert.equal(existsSync(actualInsideTemplate), false);
});
