import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve('.');
const PACKAGE = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = PACKAGE.version;
const EXPECTED_VERSION = VERSION;
const EXPECTED_MCP_TEMPLATE = { command: 'agent-lavatory', args: ['--mode', 'readonly'] };
const EXPECTED_AGY_MCP_ARGS = [...EXPECTED_MCP_TEMPLATE.args, '--client-root'];

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function readJson(rel) {
  return JSON.parse(readText(rel));
}

function stripYamlComments(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
}

test(`all plugin manifests parse cleanly and report version ${VERSION}`, () => {
  const versionedManifests = [
    'plugin/plugin.json',
    'plugin/.claude-plugin/plugin.json',
    'plugin/.codex-plugin/plugin.json',
  ];
  for (const rel of versionedManifests) {
    const data = readJson(rel);
    assert.equal(data.version, VERSION, `${rel} should be version ${VERSION}`);
  }

  for (const rel of ['plugin/mcp_config.json', 'plugin/.mcp.json', 'plugin/hooks.json', 'plugin/hooks/hooks.json']) {
    assert.doesNotThrow(() => readJson(rel), `${rel} should be valid JSON`);
  }
});

test(`version consistency includes package, lockfile, plugin manifests, templates, and engine constants (${EXPECTED_VERSION})`, async () => {
  assert.equal(PACKAGE.version, EXPECTED_VERSION);
  const lock = readJson('package-lock.json');
  assert.equal(lock.version, EXPECTED_VERSION);
  assert.equal(lock.packages[''].version, EXPECTED_VERSION);

  for (const rel of [
    'plugin/plugin.json',
    'plugin/.claude-plugin/plugin.json',
    'plugin/.codex-plugin/plugin.json',
  ]) {
    assert.equal(readJson(rel).version, EXPECTED_VERSION, `${rel} should report ${EXPECTED_VERSION}`);
  }

  for (const rel of ['plugin/mcp_config.json', 'plugin/.mcp.json']) {
    const raw = readText(rel);
    const server = JSON.parse(raw).mcpServers['mcp-agent-lavatory'];
    const expectedArgs = rel === 'plugin/mcp_config.json' ? EXPECTED_AGY_MCP_ARGS : EXPECTED_MCP_TEMPLATE.args;
    assert.equal(server.command, EXPECTED_MCP_TEMPLATE.command, `${rel} should use ${EXPECTED_MCP_TEMPLATE.command}`);
    assert.deepEqual(server.args, expectedArgs, `${rel} should preserve installed PATH readonly MCP template`);
    assert.equal(/\bnpx\b/.test(raw), false, `${rel} must not use npx`);
  }
  const patchCode = stripYamlComments(readText('plugin/dsh-bundle.patch.yml'));
  assert.equal(/\bnpx\b/.test(patchCode), false, 'plugin/dsh-bundle.patch.yml must not fall back to npx');
  assert.equal(patchCode.includes('agent-lavatory@'), false, 'plugin/dsh-bundle.patch.yml must not reference npx version fallback');

  const engine = await import(pathToFileURL(path.join(ROOT, 'src/core/lav-engine.mjs')).href);
  assert.equal(engine.ENGINE_VERSION, EXPECTED_VERSION);
  assert.equal(engine.SCHEMA_VERSION, 3);
});

test('lavatory-workflow SKILL.md reports stable version and uses lavatory CLI instead of stale lav', () => {
  const skill = readText('plugin/skills/lavatory-workflow/SKILL.md');
  assert.ok(skill.includes(`Agent Lavatory ${EXPECTED_VERSION}`), `SKILL.md should mention Agent Lavatory ${EXPECTED_VERSION}`);
  assert.ok(skill.includes(`ENGINE_VERSION='${EXPECTED_VERSION}'`), `SKILL.md should mention ENGINE_VERSION='${EXPECTED_VERSION}'`);
  assert.equal(skill.includes('0.4.0-rc.1'), false, 'SKILL.md must not reference 0.4.0-rc.1');
  assert.equal(skill.includes('local candidate'), false, 'SKILL.md must not claim local candidate');
  assert.equal(/`lav\s+promote\b/.test(skill), false, 'SKILL.md must not use stale lav CLI');
  assert.ok(skill.includes('`lavatory promote --apply`'), 'SKILL.md should use lavatory promote --apply');
});

test('plugin manifests, hooks, rules, skill, and dsh patch contain no v0.2 history/residue references', () => {
  const files = [
    'plugin/plugin.json',
    'plugin/.claude-plugin/plugin.json',
    'plugin/.codex-plugin/plugin.json',
    'plugin/mcp_config.json',
    'plugin/.mcp.json',
    'plugin/hooks.json',
    'plugin/hooks/hooks.json',
    'plugin/dsh-bundle.patch.yml',
    'plugin/rules/AGENTS.md',
    'plugin/skills/lavatory-workflow/SKILL.md',
  ];
  const forbidden = [/history/i, /residue/i, /lavatory:\/\//i, /LAVATORY_HISTORY/];
  for (const rel of files) {
    const text = readText(rel);
    for (const re of forbidden) {
      assert.equal(re.test(text), false, `${rel} must not match ${re}`);
    }
  }
});

test('mcp_config.json derives from .mcp.json by appending only --client-root, preserves readonly without npx, and omits LAVATORY_HISTORY', () => {
  const sourceRaw = readText('plugin/.mcp.json');
  const agyRaw = readText('plugin/mcp_config.json');
  assert.equal(sourceRaw.includes('LAVATORY_HISTORY'), false);
  assert.equal(agyRaw.includes('LAVATORY_HISTORY'), false);
  assert.equal(/\bnpx\b/.test(sourceRaw), false, 'MCP template must not use npx');
  assert.equal(/\bnpx\b/.test(agyRaw), false, 'AGY MCP template must not use npx');

  const source = JSON.parse(sourceRaw);
  const agy = JSON.parse(agyRaw);
  const sourceServer = source.mcpServers['mcp-agent-lavatory'];
  const agyServer = agy.mcpServers['mcp-agent-lavatory'];
  assert.equal(sourceServer.command, EXPECTED_MCP_TEMPLATE.command);
  assert.deepEqual(sourceServer.args, EXPECTED_MCP_TEMPLATE.args);
  assert.equal(sourceServer.env, undefined);

  const expectedAgy = {
    ...source,
    mcpServers: {
      ...source.mcpServers,
      'mcp-agent-lavatory': {
        ...sourceServer,
        args: EXPECTED_AGY_MCP_ARGS,
      },
    },
  };
  assert.deepEqual(agy, expectedAgy, 'plugin/mcp_config.json must match plugin/.mcp.json with only --client-root appended to args');
  assert.equal(agyServer.env, undefined);
});

test('plugin/rules/AGENTS.md stays concise (<= 240 chars, <= 3 non-empty lines)', () => {
  const text = readText('plugin/rules/AGENTS.md');
  assert.ok(text.length <= 240, `Expected <= 240 chars, got ${text.length}`);
  assert.ok(text.includes('.lavatory/HANDOFF.md'), 'Expected AGENTS.md to direct reading .lavatory/HANDOFF.md first');
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  assert.ok(lines.length <= 3, `Expected <= 3 non-empty lines, got ${lines.length}`);
});

test('hooks.json registers only PostToolUse and hooks/hooks.json registers only PreToolUse with self-contained md-nudge.mjs and no ../src/', () => {
  const agyRaw = readText('plugin/hooks.json');
  assert.equal(agyRaw.includes('../src/'), false, 'plugin/hooks.json must not reference ../src/');
  const agy = JSON.parse(agyRaw);
  const agyGroups = Object.keys(agy);
  assert.equal(agyGroups.length, 1);
  const agyEvents = agy[agyGroups[0]];
  assert.deepEqual(Object.keys(agyEvents), ['PostToolUse']);
  assert.equal(agyEvents.PostToolUse.length, 1);
  assert.notEqual(agyEvents.PostToolUse[0].matcher, '*');
  assert.equal(agyEvents.PostToolUse[0].matcher, 'write_to_file|write_file|create_file|save_file');
  assert.equal(agyEvents.PostToolUse[0].hooks[0].command, 'node ./hooks/md-nudge.mjs');

  const claudeRaw = readText('plugin/hooks/hooks.json');
  assert.equal(claudeRaw.includes('../src/'), false, 'plugin/hooks/hooks.json must not reference ../src/');
  const claude = JSON.parse(claudeRaw);
  assert.deepEqual(Object.keys(claude.hooks), ['PreToolUse']);
  assert.equal(claude.hooks.PreToolUse.length, 1);
  assert.notEqual(claude.hooks.PreToolUse[0].matcher, '*');
  assert.equal(claude.hooks.PreToolUse[0].matcher, 'Write');
  assert.equal(claude.hooks.PreToolUse[0].hooks[0].command, 'node "${CLAUDE_PLUGIN_ROOT}/hooks/md-nudge.mjs"');
});

test('dsh-bundle.patch.yml uses local launcher with --mode readonly and explicit --workspace, has no npx fallback, and references agent-lavatory/dsh-plugin', () => {
  const patchCode = stripYamlComments(readText('plugin/dsh-bundle.patch.yml'));
  assert.match(patchCode, /agent-lavatory\/dsh-plugin/);
  assert.match(patchCode, /agent-lavatory\/launcher\.mjs/);
  assert.match(patchCode, /process\.execPath/);
  assert.match(patchCode, /['"]--mode['"],\s*['"]readonly['"]/);
  assert.match(patchCode, /['"]--workspace['"]/);
  assert.equal(/\bnpx\b/.test(patchCode), false, 'dsh-bundle.patch.yml must not fall back to npx');
  assert.equal(patchCode.includes('agent-lavatory@'), false, 'dsh-bundle.patch.yml must not pin an npx package fallback');
});

test('package-lock.json root metadata matches package.json name, version, license, dependencies, bin, and engines', () => {
  const lock = readJson('package-lock.json');
  const root = lock.packages[''];
  assert.equal(lock.name, PACKAGE.name);
  assert.equal(lock.version, VERSION);
  assert.equal(root.name, PACKAGE.name);
  assert.equal(root.version, VERSION);
  assert.equal(root.license, PACKAGE.license);
  assert.deepEqual(root.dependencies, PACKAGE.dependencies);
  assert.deepEqual(root.bin, PACKAGE.bin);
  assert.deepEqual(root.engines, PACKAGE.engines);
});

test('dsh-plugin.mjs imports cleanly with no deleted v0.2 references', async () => {
  const src = readText('src/hosts/dsh-plugin.mjs');
  for (const re of [/capture/, /history/, /store\.mjs/, /residue/i]) {
    assert.equal(re.test(src), false, `dsh-plugin.mjs must not reference ${re}`);
  }
  const mod = await import(pathToFileURL(path.join(ROOT, 'src/hosts/dsh-plugin.mjs')).href);
  assert.equal(mod.name, 'mcp-agent-lavatory');
  assert.deepEqual(mod.inject, []);
  assert.equal(typeof mod.apply, 'function');
  const dispose = mod.apply({}, {});
  assert.equal(typeof dispose, 'function');
  assert.doesNotThrow(() => dispose());
});

test('package.json files excludes docs/engineering.md and keeps existing exclusions', () => {
  const files = PACKAGE.files;
  const docsIndex = files.indexOf('docs');
  const engineeringIndex = files.indexOf('!docs/engineering.md');
  assert.ok(docsIndex >= 0, 'files must include docs');
  assert.ok(engineeringIndex > docsIndex, 'files must place !docs/engineering.md after docs');
  for (const entry of ['!bench', '!test', '!.lavatory', '!src/cli/passive-replay.mjs']) {
    assert.ok(files.includes(entry), `files must keep ${entry}`);
  }
});
