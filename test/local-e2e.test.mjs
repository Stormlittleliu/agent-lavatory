import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createDshResidueObserver } from '../dsh-residue-observer/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(REPO_ROOT, 'cli.mjs');
const LAUNCHER = path.join(REPO_ROOT, 'launcher.mjs');
const CODEX_HOOK = path.join(REPO_ROOT, 'codex-residue-hook.mjs');
const ANTIGRAVITY_HOOK = path.join(REPO_ROOT, 'antigravity-residue-hook.mjs');
const HOSTS = ['codex', 'antigravity', 'dsh'];

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isolatedEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith('LAVATORY_') || key === 'PROJECT_DOCS_PROJECT') continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

function spawnNode(script, { args = [], cwd, env, input, timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`timeout running ${path.basename(script)} ${args.join(' ')}`));
    }, timeout);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(input ?? '');
  });
}

async function runNode(script, options) {
  const result = await spawnNode(script, options);
  assert.equal(
    result.code,
    0,
    `${path.basename(script)} exited with ${result.code} | stdout: ${result.stdout} | stderr: ${result.stderr}`,
  );
  return result;
}

function parseJson(text, label) {
  const trimmed = String(text).trim();
  assert.ok(trimmed.length > 0, `${label}: empty output`);
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    assert.ok(start >= 0 && end > start, `${label}: not JSON: ${trimmed.slice(0, 500)}`);
    return JSON.parse(trimmed.slice(start, end + 1));
  }
}

function toolJson(result) {
  assert.ok(Array.isArray(result?.content) && result.content.length > 0, 'MCP result has no content');
  const text = result.content[0]?.text;
  assert.equal(typeof text, 'string', 'MCP result content[0].text must be a string');
  if (result.isError) assert.fail(`MCP tool error: ${text}`);
  return parseJson(text, 'MCP tool result');
}

async function withClient({ cwd, env }, fn) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [LAUNCHER],
    cwd,
    env,
    windowsHide: true,
  });
  const client = new Client({ name: 'lavatory-e2e', version: '1.0.0' });
  try {
    await client.connect(transport);
    return await fn(client);
  } finally {
    try {
      await client.close();
    } catch {
    }
  }
}

function rejectedResult(result) {
  if (result?.isError === true) return true;
  const text = result?.content?.[0]?.text;
  if (typeof text !== 'string') return false;
  try {
    const body = JSON.parse(text);
    return body?.ok === false || Boolean(body?.error);
  } catch {
    return false;
  }
}

async function expectRejected(env, cwd, toolName, args) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [LAUNCHER],
    cwd,
    env,
    windowsHide: true,
  });
  const client = new Client({ name: 'lavatory-e2e-reject', version: '1.0.0' });
  try {
    try {
      await client.connect(transport);
    } catch {
      return;
    }
    let result;
    try {
      result = await client.callTool({ name: toolName, arguments: args });
    } catch {
      return;
    }
    assert.ok(rejectedResult(result), `expected rejection, got: ${JSON.stringify(result)}`);
  } finally {
    try {
      await client.close();
    } catch {
    }
  }
}

function hostsIn(value) {
  const found = new Set();
  const add = (host) => {
    if (typeof host === 'string' && host) found.add(host);
  };
  const visit = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (!node || typeof node !== 'object') return;
    for (const key of Object.keys(node)) {
      if (HOSTS.includes(key)) add(key);
    }
    add(node.host);
    add(node.hostId);
    if (Array.isArray(node.hosts)) {
      for (const host of node.hosts) {
        if (typeof host === 'string') add(host);
        else if (host && typeof host === 'object') {
          add(host.id);
          add(host.name);
          add(host.host);
        }
      }
    } else if (node.hosts && typeof node.hosts === 'object') {
      Object.keys(node.hosts).forEach(add);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'host' && key !== 'hostId' && key !== 'hosts') visit(child);
    }
  };
  visit(value);
  return found;
}

function assertThreeHosts(value) {
  const found = hostsIn(value);
  for (const host of HOSTS) {
    assert.ok(found.has(host), `expected host ${host} in history_list: ${JSON.stringify(value).slice(0, 1200)}`);
  }
}

function assertHistoryEmpty(value, tokens, label) {
  const text = JSON.stringify(value);
  for (const token of tokens) {
    assert.ok(!text.includes(token), `${label}: unexpected captured event ${token}: ${text.slice(0, 1200)}`);
  }
  assert.equal(hostsIn(value).size, 0, `${label}: expected empty history: ${text.slice(0, 1200)}`);
}

async function initProject(base, name) {
  const root = path.join(base, name);
  const userHome = path.join(base, `${name}-home`);
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(userHome, { recursive: true });
  const userEnv = { HOME: userHome, USERPROFILE: userHome };
  const cliEnv = isolatedEnv({ ...userEnv, LAVATORY_HOME: userHome });
  await runNode(CLI, { args: ['init'], cwd: root, env: cliEnv });
  const status = parseJson((await runNode(CLI, { args: ['status'], cwd: root, env: cliEnv })).stdout, 'cli status');
  assert.match(status.project, /^lav-[0-9a-f]{32}$/);
  return { root, userHome, userEnv, project: status.project };
}

test('local project e2e: capture, move, reopen without user archive', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'lavatory-e2e-'));
  try {
    const { root, userHome, userEnv, project } = await initProject(base, 'project');
    const emptyHome = path.join(base, 'empty-home');
    const renamedRoot = path.join(base, 'project-renamed');
    const movedUserHome = path.join(base, 'user-home-moved');
    await fs.mkdir(emptyHome, { recursive: true });

    const marker = JSON.parse(await fs.readFile(path.join(root, '.lavatory', 'project.json'), 'utf8'));
    assert.equal(marker.version, 1);
    assert.equal(marker.id, project);

    const mainEnv = isolatedEnv({
      ...userEnv,
      LAVATORY_ROOT: root,
      LAVATORY_HOME: userHome,
      LAVATORY_HISTORY: '1',
      LAVATORY_CAPTURE_PROJECTS: project,
    });

    await withClient({ cwd: base, env: mainEnv }, async (client) => {
      const saved = toolJson(await client.callTool({
        name: 'doc_save',
        arguments: {
          key: 'test',
          expected_version: 0,
          title: 't',
          source: 'test',
          body: '[证据](lavatory://codex/sample/1)',
        },
      }));
      assert.ok(saved);
    });

    const externalStatus = parseJson((await runNode(CLI, {
      args: ['status'],
      cwd: base,
      env: isolatedEnv({
        ...userEnv,
        LAVATORY_ROOT: root,
        LAVATORY_HOME: userHome,
      }),
    })).stdout, 'external cli status');
    assert.equal(externalStatus.project, project);

    await runNode(CODEX_HOOK, {
      cwd: base,
      env: mainEnv,
      input: JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'sample',
        cwd: root,
        prompt: 'hello sample',
      }),
    });

    await runNode(ANTIGRAVITY_HOOK, {
      cwd: base,
      env: mainEnv,
      input: JSON.stringify({
        hookEventName: 'PreInvocation',
        conversationId: 'ant',
        sessionId: 'ant',
        cwd: root,
        workspacePaths: [root],
        invocationNum: 0,
        lastUserInput: 'example',
      }),
    });

    const observer = createDshResidueObserver({ env: mainEnv });
    try {
      await observer.handleSessionEvent(
        { id: 'dsh-s', header: { cwd: root } },
        {
          type: 'user/message',
          seq: 4,
          data: {
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'public' }],
          },
        },
      );
    } finally {
      await observer.close();
    }

    await withClient({
      cwd: base,
      env: isolatedEnv({
        ...userEnv,
        LAVATORY_HOME: userHome,
        LAVATORY_HISTORY: '1',
        LAVATORY_PROJECT: project,
      }),
    }, async (client) => {
      assertThreeHosts(toolJson(await client.callTool({ name: 'history_list', arguments: {} })));
    });

    await withClient({
      cwd: base,
      env: isolatedEnv({
        ...userEnv,
        LAVATORY_ROOT: root,
        LAVATORY_HOME: emptyHome,
        LAVATORY_HISTORY: '1',
      }),
    }, async (client) => {
      assertThreeHosts(toolJson(await client.callTool({ name: 'history_list', arguments: {} })));
    });

    assert.ok((await fs.stat(path.join(root, '.lavatory', 'local'))).isDirectory());

    await delay(200);
    await fs.rename(root, renamedRoot);
    await fs.rename(userHome, movedUserHome);

    const reopenedEnv = isolatedEnv({
      ...userEnv,
      LAVATORY_ROOT: renamedRoot,
      LAVATORY_HOME: userHome,
      LAVATORY_HISTORY: '1',
    });

    await withClient({ cwd: base, env: reopenedEnv }, async (client) => {
      const doc = toolJson(await client.callTool({ name: 'doc_read', arguments: { key: 'test' } }));
      assert.equal(doc.evidence?.[0]?.status, 'available', `doc_read: ${JSON.stringify(doc)}`);

      assertThreeHosts(toolJson(await client.callTool({ name: 'history_list', arguments: {} })));

      const timeline = toolJson(await client.callTool({
        name: 'history_timeline',
        arguments: { host: 'codex', session_id: 'sample' },
      }));
      assert.ok(
        JSON.stringify(timeline).includes('hello sample'),
        `history_timeline: ${JSON.stringify(timeline)}`,
      );
    });

    const fakeProject = 'lav-' + '0'.repeat(32);
    for (const key of ['LAVATORY_PROJECT', 'PROJECT_DOCS_PROJECT']) {
      await expectRejected(isolatedEnv({
        ...userEnv,
        LAVATORY_ROOT: renamedRoot,
        LAVATORY_HOME: userHome,
        LAVATORY_HISTORY: '1',
        LAVATORY_CAPTURE_PROJECTS: project,
        [key]: fakeProject,
      }), base, 'doc_read', { key: 'test' });
    }
  } finally {
    await fs.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('isolation: unauthorized capture from Codex hook is discarded', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'lavatory-auth-'));
  try {
    const { root, userHome, userEnv, project } = await initProject(base, 'project');
    const emptyHome = path.join(base, 'empty-home');
    await fs.mkdir(emptyHome, { recursive: true });

    const wrongProject = 'lav-' + 'f'.repeat(32);
    const unauthorizedEnv = isolatedEnv({
      ...userEnv,
      LAVATORY_ROOT: root,
      LAVATORY_HOME: userHome,
      LAVATORY_HISTORY: '1',
      LAVATORY_CAPTURE_PROJECTS: wrongProject,
    });

    await runNode(CODEX_HOOK, {
      cwd: root,
      env: unauthorizedEnv,
      input: JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'unauthorized-session',
        cwd: root,
        prompt: 'unauthorized capture must be dropped',
      }),
    });

    const forbidden = ['unauthorized-session', 'unauthorized capture must be dropped'];

    await withClient({
      cwd: base,
      env: isolatedEnv({
        ...userEnv,
        LAVATORY_ROOT: root,
        LAVATORY_HOME: emptyHome,
        LAVATORY_HISTORY: '1',
      }),
    }, async (client) => {
      const history = toolJson(await client.callTool({ name: 'history_list', arguments: {} }));
      assertHistoryEmpty(history, forbidden, 'project history_list');
    });

    await withClient({
      cwd: base,
      env: isolatedEnv({
        ...userEnv,
        LAVATORY_HOME: userHome,
        LAVATORY_HISTORY: '1',
        LAVATORY_PROJECT: project,
      }),
    }, async (client) => {
      const history = toolJson(await client.callTool({ name: 'history_list', arguments: {} }));
      assertHistoryEmpty(history, forbidden, 'user archive history_list');
    });
  } finally {
    await fs.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
