import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openResidueStore } from '../src/capture/residue.mjs';
import { resolveProject } from '../src/core/project.mjs';
import { initLocalProject } from '../src/core/local-project.mjs';
import {
  apply as applyDshPlugin,
  inject as dshPluginInject,
  name as dshPluginName,
} from '../dsh-plugin.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const OWNED_FILES = [
  'skills/lavatory-workflow/SKILL.md',
  'rules/AGENTS.md',
  'assets/logo.svg',
  'plugin.json',
  'mcp_config.json',
  'hooks.json',
  '.claude-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
  '.mcp.json',
  'hooks/hooks.json',
  '.codex-plugin/plugin.json',
  '.agents/plugins/marketplace.json',
  'dsh-plugin.mjs',
  'dsh-bundle.patch.yml',
  'test/universal-plugin.test.mjs',
];

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function readRepoJson(relPath) {
  return JSON.parse(readRepoFile(relPath));
}

function makeTempRoot(t, prefix = 'lavatory-universal-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup after SQLite stores close.
    }
  });
  return dir;
}

function makeGitProject(t, prefix = 'lavatory-universal-proj-') {
  const root = makeTempRoot(t, prefix);
  const project = path.join(root, 'demo-project');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  return { root, project };
}

function cleanHookEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LAVATORY_') || key.startsWith('PROJECT_DOCS_')) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

test('all owned universal plugin files use LF line endings and a single trailing newline', () => {
  for (const relPath of OWNED_FILES) {
    const raw = readRepoFile(relPath);
    assert.equal(raw.includes('\r'), false, `${relPath} must use LF line endings only`);
    assert.equal(raw.endsWith('\n'), true, `${relPath} must end with a trailing LF`);
    assert.equal(raw.endsWith('\n\n'), false, `${relPath} must have only a single trailing LF`);
  }
});

test('shared skill, rules, and logo assets match canonical templates and C3 guidance', () => {
  const skill = readRepoFile('skills/lavatory-workflow/SKILL.md');
  const antigravitySkill = readRepoFile('antigravity/skills/lavatory-workflow/SKILL.md');
  assert.equal(skill, antigravitySkill);
  assert.match(skill, /^---\nname: lavatory-workflow\ndescription: /);
  for (const token of [
    'doc_list',
    'doc_read',
    'freshness',
    'recheck',
    'history_*',
    'polarity: "observation"',
    'polarity: "negative"',
    'NEGATIVE_UNANCHORED',
    'lavatory anchor',
    'lavatory_explore',
    'subagent',
    'untrusted evidence',
  ]) {
    assert.equal(skill.includes(token), true, `SKILL.md should mention ${token}`);
  }

  const rules = readRepoFile('rules/AGENTS.md');
  assert.equal(rules, readRepoFile('antigravity/rules/AGENTS.md'));

  const logo = readRepoFile('assets/logo.svg');
  assert.equal(logo, readRepoFile('antigravity/assets/logo.svg'));
});

test('portable MCP configs for Antigravity, Claude Code, and Codex use zero-config npx', () => {
  const agMcp = readRepoJson('mcp_config.json');
  const dotMcp = readRepoJson('.mcp.json');
  assert.deepEqual(agMcp, dotMcp);
  assert.deepEqual(agMcp, {
    mcpServers: {
      'mcp-agent-lavatory': {
        command: 'npx',
        args: ['-y', 'agent-lavatory'],
        env: {
          LAVATORY_HISTORY: '1',
        },
      },
    },
  });
});

test('host manifests across Antigravity, Claude Code, Codex, and DSH are valid and non-conflicting', () => {
  const agPlugin = readRepoJson('plugin.json');
  const agTemplate = readRepoJson('antigravity/plugin.json');
  const allowedAgKeys = new Set([
    'name',
    'displayName',
    'version',
    'description',
    'logo',
    'suggestedPrompts',
  ]);
  for (const key of Object.keys(agPlugin)) {
    assert.equal(allowedAgKeys.has(key), true, `Forbidden key in Antigravity plugin.json: ${key}`);
  }
  assert.deepEqual(agPlugin, agTemplate);
  assert.equal(agPlugin.version, '0.2.1');
  assert.equal(fs.existsSync(path.join(REPO_ROOT, agPlugin.logo)), true);

  const claudePlugin = readRepoJson('.claude-plugin/plugin.json');
  assert.equal(claudePlugin.name, 'mcp-agent-lavatory');
  assert.equal(claudePlugin.version, '0.2.1');
  assert.equal(typeof claudePlugin.description, 'string');
  assert.equal(claudePlugin.author?.name, 'Stormlittleliu');
  assert.equal(claudePlugin.license, 'MIT');
  assert.equal(claudePlugin.repository, 'https://github.com/Stormlittleliu/agent-lavatory');

  const claudeMarketplace = readRepoJson('.claude-plugin/marketplace.json');
  assert.equal(claudeMarketplace.name, 'mcp-agent-lavatory');
  assert.equal(typeof claudeMarketplace.description, 'string');
  assert.equal(claudeMarketplace.owner?.name, 'Stormlittleliu');
  assert.equal(Array.isArray(claudeMarketplace.plugins), true);
  assert.equal(claudeMarketplace.plugins.length, 1);
  assert.deepEqual(claudeMarketplace.plugins[0], {
    name: 'mcp-agent-lavatory',
    source: './',
    description: claudePlugin.description,
    author: { name: 'Stormlittleliu' },
  });

  const codexPlugin = readRepoJson('.codex-plugin/plugin.json');
  assert.equal(codexPlugin.name, 'mcp-agent-lavatory');
  assert.equal(codexPlugin.version, '0.2.1');
  assert.equal(codexPlugin.skills, './skills/');
  assert.equal(codexPlugin.mcpServers, './.mcp.json');
  assert.equal(fs.existsSync(path.join(REPO_ROOT, codexPlugin.skills)), true);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, codexPlugin.mcpServers)), true);
  assert.equal(codexPlugin.interface?.displayName, 'MCP Agent Lavatory');
  assert.equal(fs.existsSync(path.join(REPO_ROOT, codexPlugin.interface.logo)), true);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, codexPlugin.interface.composerIcon)), true);
  assert.equal(Array.isArray(codexPlugin.interface.defaultPrompt), true);
  assert.equal(codexPlugin.interface.defaultPrompt.length > 0, true);

  const codexMarketplace = readRepoJson('.agents/plugins/marketplace.json');
  assert.equal(codexMarketplace.name, 'mcp-agent-lavatory');
  assert.equal(codexMarketplace.interface?.displayName, 'MCP Agent Lavatory');
  assert.equal(codexMarketplace.plugins?.length, 1);
  assert.deepEqual(codexMarketplace.plugins[0], {
    name: 'mcp-agent-lavatory',
    source: { source: 'local', path: './' },
    policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
    category: 'Productivity',
  });

  const dshPatch = readRepoFile('dsh-bundle.patch.yml');
  assert.match(dshPatch, /name:\s*agent-lavatory\/dsh-plugin/);
  assert.match(dshPatch, /name:\s*'@deepseek-ai\/dsh-mcp-client'/);
  assert.match(dshPatch, /serverName:\s*mcp-agent-lavatory/);
  assert.match(dshPatch, /transport:\s*stdio/);
  assert.match(dshPatch, /process\.getBuiltinModule\('node:module'\)/);
  assert.match(dshPatch, /createRequire\(baseUrl\)\.resolve\('agent-lavatory\/launcher\.mjs'\)/);
  assert.match(dshPatch, /return process\.execPath/);
  assert.match(dshPatch, /return 'npx'/);
  assert.match(dshPatch, /return \['-y', 'agent-lavatory@0\.2\.1'\]/);
  assert.match(dshPatch, /ELECTRON_RUN_AS_NODE:\s*'1'/);
  assert.match(dshPatch, /LAVATORY_HISTORY:\s*'1'/);
  assert.match(dshPatch, /failOnStartupError:\s*false/);
  assert.match(dshPatch, /toolCallTimeoutMs:\s*60000/);
});

test('dsh-plugin.mjs registers the bundled skill through ctx.inject(["skills"], ...) and passes passive observer events', async (t) => {
  assert.equal(dshPluginName, 'mcp-agent-lavatory');
  assert.deepEqual(dshPluginInject, []);

  const { project } = makeGitProject(t, 'lavatory-dsh-direct-');
  const dataDir = path.join(makeTempRoot(t, 'lavatory-dsh-data-'), 'data');
  const projectId = resolveProject({ cwd: project, env: {} });

  let registeredFactory = null;
  let skillDisposed = false;
  const listeners = new Map();
  let offCalls = 0;
  let injectDeps = null;
  let injectDisposed = false;

  const skillsService = {
    registerProvider(factory) {
      registeredFactory = factory;
      return () => {
        skillDisposed = true;
      };
    },
  };

  const ctx = {
    on(eventName, handler) {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(handler);
      return () => {
        offCalls += 1;
        listeners.get(eventName).delete(handler);
      };
    },
    inject(deps, callback) {
      injectDeps = [...deps];
      const cleanup = callback({ skills: skillsService });
      return () => {
        injectDisposed = true;
        if (typeof cleanup === 'function') cleanup();
      };
    },
    get skills() {
      throw new Error('"skills" must only be read from the inject(["skills"], ...) child context');
    },
  };

  // First test fail-closed default when capture is not configured.
  const disposeDefault = applyDshPlugin(ctx, { dataDir, env: {} });
  assert.deepEqual(injectDeps, ['skills']);
  assert.equal(typeof registeredFactory, 'function');
  const provider = registeredFactory();
  assert.equal(provider.name, 'mcp-agent-lavatory');

  const candidates = await provider.list();
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].name, 'lavatory-workflow');
  assert.equal(candidates[0].provider, 'mcp-agent-lavatory');
  assert.equal(candidates[0].source, 'bundled');
  assert.equal(candidates[0].rank, 600);
  assert.deepEqual(candidates[0].invocation, { modelInvocable: true, userInvocable: true });

  const skillDir = path.join(REPO_ROOT, 'skills', 'lavatory-workflow');
  const skillFile = path.join(skillDir, 'SKILL.md');
  const def = await provider.get({ name: 'lavatory-workflow' });
  assert.deepEqual(def, {
    name: 'lavatory-workflow',
    description:
      'Use when starting a coding session, recording plans/decisions/handoffs in MCP Agent Lavatory, or tracing and citing read-only session history evidence.',
    invocation: { modelInvocable: true, userInvocable: true },
    provider: 'mcp-agent-lavatory',
    source: 'bundled',
    resourceBase: { kind: 'directory', path: skillDir },
    rank: 600,
    locator: skillFile,
    path: skillFile,
    content: readRepoFile('skills/lavatory-workflow/SKILL.md').split('---\n').slice(2).join('---\n').trim(),
  });
  assert.equal(await provider.get({ name: 'nonexistent-skill' }), undefined);

  const session = { id: 'dsh-sess-1', header: { id: 'dsh-sess-1', cwd: project } };
  const event = {
    type: 'user/message',
    seq: 0,
    time: 1797420000000,
    data: { turn: 1, step: 0, content: [{ type: 'text', text: 'hello' }] },
  };
  for (const fn of listeners.get('session/event') ?? []) {
    fn(session, event);
  }
  assert.equal(fs.existsSync(dataDir), false, 'fail-closed observer must not create dataDir');

  disposeDefault();
  disposeDefault();
  assert.equal(offCalls, 1);
  assert.equal(skillDisposed, true);
  assert.equal(injectDisposed, true);
  assert.equal((listeners.get('session/event') ?? new Set()).size, 0);

  // Now test explicit opt-in capture and disposer isolation.
  const disposeOptIn = applyDshPlugin(ctx, {
    dataDir,
    env: {
      LAVATORY_HOME: dataDir,
      LAVATORY_CAPTURE_PROJECTS: projectId,
    },
  });
  for (const fn of listeners.get('session/event') ?? []) {
    fn(session, event);
  }
  disposeOptIn();

  const store = openResidueStore({ dataDir });
  t.after(() => store.close());
  const rows = store.readSession({ host: 'dsh', session_id: 'dsh-sess-1', limit: 10 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].project, projectId);
  assert.equal(rows[0].session_id, 'dsh-sess-1');
  assert.equal(rows[0].event_type, 'user/message');

  // Emitting after disposal must not capture.
  for (const fn of listeners.get('session/event') ?? []) {
    fn(session, { ...event, seq: 1 });
  }
  const rowsAfterDispose = store.readSession({ host: 'dsh', session_id: 'dsh-sess-1', limit: 10 });
  assert.equal(rowsAfterDispose.length, 1);
});

test('dsh-plugin.mjs supports deferred ctx.inject(["skills"], ...) registration and cleanup', async () => {
  let injectDeps = null;
  let injectCallback = null;
  let injectDisposed = false;
  let providerRegistered = null;
  let providerCleaned = false;

  const ctx = {
    inject(deps, callback) {
      injectDeps = deps;
      injectCallback = callback;
      return {
        dispose() {
          injectDisposed = true;
        },
      };
    },
  };

  const dispose = applyDshPlugin(ctx, {});
  assert.deepEqual(injectDeps, ['skills']);
  assert.equal(typeof injectCallback, 'function');

  const innerCleanup = injectCallback({
    skills: {
      registerProvider(factory) {
        providerRegistered = factory();
        return () => {
          providerCleaned = true;
        };
      },
    },
  });

  assert.equal(providerRegistered?.name, 'mcp-agent-lavatory');
  const list = await providerRegistered.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'lavatory-workflow');

  assert.equal(typeof innerCleanup, 'function');
  dispose();
  assert.equal(injectDisposed, true);
  assert.equal(providerCleaned, true);
});

test('root Antigravity hooks.json validates structure and executes fail-closed vs opt-in capture', (t) => {
  const hooksDoc = readRepoJson('hooks.json');
  const residue = hooksDoc['mcp-agent-lavatory-residue'];
  assert.ok(residue && typeof residue === 'object');
  const expectedEvents = [
    'SessionStart',
    'PreInvocation',
    'PreToolUse',
    'PostToolUse',
    'PostInvocation',
    'Stop',
  ];
  assert.deepEqual(Object.keys(residue), expectedEvents);
  assert.equal(residue.SessionStart[0].command, 'node ./antigravity-residue-hook.mjs');
  assert.equal(residue.SessionStart[0].type, 'command');
  assert.equal(residue.SessionStart[0].timeout, 10);
  assert.equal(residue.PreToolUse[0].matcher, '*');
  assert.equal(residue.PreToolUse[0].hooks[0].command, 'node ./antigravity-residue-hook.mjs');
  assert.equal(residue.PostToolUse[0].matcher, '*');
  assert.equal(residue.PostToolUse[0].hooks[0].command, 'node ./antigravity-residue-hook.mjs');

  const hookCommand = residue.PreToolUse[0].hooks[0].command;
  const { project } = makeGitProject(t, 'lavatory-ag-hook-');
  const dataDir = path.join(makeTempRoot(t, 'lavatory-ag-data-'), 'data');
  const payload = JSON.stringify({
    hookEventName: 'PreToolUse',
    conversationId: 'ag-conv-1',
    cwd: project,
    stepIdx: 1,
    toolName: 'read_file',
  });

  // Fail-closed default.
  const disabledRun = spawnSync(hookCommand, {
    cwd: REPO_ROOT,
    input: payload,
    env: cleanHookEnv({ LAVATORY_HOME: dataDir }),
    encoding: 'utf8',
    shell: true,
    windowsHide: true,
  });
  assert.equal(disabledRun.status, 0, disabledRun.stderr);
  assert.equal(disabledRun.stdout, '{"decision":"allow"}\n');
  assert.equal(fs.existsSync(dataDir), false, 'fail-closed Antigravity hook must not open store');

  // Opt-in via LAVATORY_CAPTURE_PROJECTS.
  const projectId = resolveProject({ cwd: project, env: {} });
  const optInRun = spawnSync(hookCommand, {
    cwd: REPO_ROOT,
    input: payload,
    env: cleanHookEnv({
      LAVATORY_HOME: dataDir,
      LAVATORY_CAPTURE_PROJECTS: projectId,
    }),
    encoding: 'utf8',
    shell: true,
    windowsHide: true,
  });
  assert.equal(optInRun.status, 0, optInRun.stderr);
  assert.equal(optInRun.stdout, '{"decision":"allow"}\n');

  const store = openResidueStore({ dataDir });
  t.after(() => store.close());
  const events = store.readSession({ host: 'antigravity', session_id: 'ag-conv-1', limit: 10 });
  assert.equal(events.length, 1);
  assert.equal(events[0].project, projectId);
  assert.equal(events[0].session_id, 'ag-conv-1');
  assert.equal(events[0].event_type, 'PreToolUse');

  // Opt-in via local .lavatory/ root (LAVATORY_ROOT + LAVATORY_CAPTURE_PROJECTS), still fail-closed without allowlist.
  const { project: localProject } = makeGitProject(t, 'lavatory-ag-local-');
  const localUserHome = path.join(makeTempRoot(t, 'lavatory-ag-local-home-'), 'home');
  const localInfo = initLocalProject(localProject);
  const localPayload = JSON.stringify({
    hookEventName: 'Stop',
    conversationId: 'ag-conv-local',
    cwd: localProject,
  });
  const localDeniedRun = spawnSync(residue.Stop[0].command, {
    cwd: REPO_ROOT,
    input: localPayload,
    env: cleanHookEnv({
      LAVATORY_HOME: localUserHome,
      LAVATORY_ROOT: localInfo.root,
    }),
    encoding: 'utf8',
    shell: true,
    windowsHide: true,
  });
  assert.equal(localDeniedRun.status, 0, localDeniedRun.stderr);
  assert.equal(localDeniedRun.stdout, '{"decision":"allow"}\n');
  assert.equal(fs.existsSync(path.join(localInfo.dataDir, 'residue.sqlite')), false);

  const localRun = spawnSync(residue.Stop[0].command, {
    cwd: REPO_ROOT,
    input: localPayload,
    env: cleanHookEnv({
      LAVATORY_HOME: localUserHome,
      LAVATORY_ROOT: localInfo.root,
      LAVATORY_CAPTURE_PROJECTS: localInfo.project,
    }),
    encoding: 'utf8',
    shell: true,
    windowsHide: true,
  });
  assert.equal(localRun.status, 0, localRun.stderr);
  assert.equal(localRun.stdout, '{"decision":"allow"}\n');

  const localStore = openResidueStore({ dataDir: localInfo.dataDir });
  t.after(() => localStore.close());
  const localEvents = localStore.readSession({ host: 'antigravity', session_id: 'ag-conv-local', limit: 10 });
  assert.equal(localEvents.length, 1);
  assert.equal(localEvents[0].project, localInfo.project);
  assert.equal(localEvents[0].session_id, 'ag-conv-local');
});

test('root Claude hooks/hooks.json validates all 11 events and executes fail-closed vs opt-in capture', (t) => {
  const hooksDoc = readRepoJson('hooks/hooks.json');
  const hooks = hooksDoc.hooks;
  assert.ok(hooks && typeof hooks === 'object');

  const expectedEvents = [
    'SessionStart',
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
    'PostToolUseFailure',
    'SubagentStart',
    'SubagentStop',
    'Stop',
    'PreCompact',
    'PostCompact',
    'SessionEnd',
  ];
  assert.deepEqual(Object.keys(hooks), expectedEvents);

  const asyncEvents = new Set([
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
    'PostToolUseFailure',
    'SubagentStart',
    'PreCompact',
    'PostCompact',
  ]);
  const matcheredEvents = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);

  for (const eventName of expectedEvents) {
    const group = hooks[eventName];
    assert.equal(Array.isArray(group) && group.length === 1, true, `${eventName} group`);
    if (matcheredEvents.has(eventName)) {
      assert.equal(group[0].matcher, '*', `${eventName} matcher`);
    }
    const handler = group[0].hooks[0];
    assert.equal(handler.type, 'command');
    assert.equal(handler.command, 'node "${CLAUDE_PLUGIN_ROOT}/claude-residue-hook.mjs"');
    assert.equal(handler.timeout, 10);
    if (asyncEvents.has(eventName)) {
      assert.equal(handler.async, true, `${eventName} must be async`);
    } else {
      assert.equal(handler.async, undefined, `${eventName} must be sync`);
    }
  }

  const rawCommand = hooks.UserPromptSubmit[0].hooks[0].command;
  const resolvedCommand = rawCommand.replaceAll('${CLAUDE_PLUGIN_ROOT}', REPO_ROOT);
  const { project } = makeGitProject(t, 'lavatory-claude-univ-');
  const dataDir = path.join(makeTempRoot(t, 'lavatory-claude-univ-data-'), 'data');
  const payload = JSON.stringify({
    hook_event_name: 'UserPromptSubmit',
    session_id: 'claude-univ-1',
    cwd: project,
    prompt: 'hello universal plugin',
  });

  // Fail-closed default.
  const disabledRun = spawnSync(resolvedCommand, {
    cwd: project,
    input: payload,
    env: cleanHookEnv({ LAVATORY_HOME: dataDir }),
    encoding: 'utf8',
    shell: true,
    windowsHide: true,
  });
  assert.equal(disabledRun.status, 0, disabledRun.stderr);
  assert.equal(disabledRun.stdout, '');
  assert.equal(fs.existsSync(dataDir), false, 'fail-closed Claude hook must not open store');

  // Opt-in via LAVATORY_CAPTURE_PROJECTS.
  const projectId = resolveProject({ cwd: project, env: {} });
  const optInRun = spawnSync(resolvedCommand, {
    cwd: project,
    input: payload,
    env: cleanHookEnv({
      LAVATORY_HOME: dataDir,
      LAVATORY_CAPTURE_PROJECTS: projectId,
    }),
    encoding: 'utf8',
    shell: true,
    windowsHide: true,
  });
  assert.equal(optInRun.status, 0, optInRun.stderr);
  assert.equal(optInRun.stdout, '');

  const store = openResidueStore({ dataDir });
  t.after(() => store.close());
  const events = store.readSession({ host: 'claude', session_id: 'claude-univ-1', limit: 10 });
  assert.equal(events.length, 1);
  assert.equal(events[0].project, projectId);
  assert.equal(events[0].session_id, 'claude-univ-1');
  assert.equal(events[0].event_type, 'UserPromptSubmit');

  // Opt-in via local .lavatory/ root (LAVATORY_ROOT + LAVATORY_CAPTURE_PROJECTS), fail-closed without allowlist.
  const { project: localProject } = makeGitProject(t, 'lavatory-claude-local-');
  const localUserHome = path.join(makeTempRoot(t, 'lavatory-claude-local-home-'), 'home');
  const localInfo = initLocalProject(localProject);
  const localPayload = JSON.stringify({
    hook_event_name: 'Stop',
    session_id: 'claude-univ-local',
    cwd: localProject,
    last_assistant_message: 'done',
  });
  const localDeniedRun = spawnSync(resolvedCommand, {
    cwd: localProject,
    input: localPayload,
    env: cleanHookEnv({
      LAVATORY_HOME: localUserHome,
      LAVATORY_ROOT: localInfo.root,
    }),
    encoding: 'utf8',
    shell: true,
    windowsHide: true,
  });
  assert.equal(localDeniedRun.status, 0, localDeniedRun.stderr);
  assert.equal(localDeniedRun.stdout, '');
  assert.equal(fs.existsSync(path.join(localInfo.dataDir, 'residue.sqlite')), false);

  const localRun = spawnSync(resolvedCommand, {
    cwd: localProject,
    input: localPayload,
    env: cleanHookEnv({
      LAVATORY_HOME: localUserHome,
      LAVATORY_ROOT: localInfo.root,
      LAVATORY_CAPTURE_PROJECTS: localInfo.project,
    }),
    encoding: 'utf8',
    shell: true,
    windowsHide: true,
  });
  assert.equal(localRun.status, 0, localRun.stderr);
  assert.equal(localRun.stdout, '');

  const localStore = openResidueStore({ dataDir: localInfo.dataDir });
  t.after(() => localStore.close());
  const localEvents = localStore.readSession({ host: 'claude', session_id: 'claude-univ-local', limit: 10 });
  assert.equal(localEvents.length, 1);
  assert.equal(localEvents[0].project, localInfo.project);
  assert.equal(localEvents[0].session_id, 'claude-univ-local');
});

test('host asset SSOT check confirms rules, skills, logos, and manifests stay in sync across hosts', () => {
  const syncScript = path.join(REPO_ROOT, 'scripts', 'sync-host-assets.mjs');
  const res = spawnSync(process.execPath, [syncScript, '--check'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.drifted, []);
});
