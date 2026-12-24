import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve('.');

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function readJson(rel) {
  return JSON.parse(readText(rel));
}

test('all plugin manifests parse cleanly and report version 0.3.1', () => {
  const versionedManifests = [
    'plugin/plugin.json',
    'plugin/.claude-plugin/plugin.json',
    'plugin/.codex-plugin/plugin.json',
  ];
  for (const rel of versionedManifests) {
    const data = readJson(rel);
    assert.equal(data.version, '0.3.1', `${rel} should be version 0.3.1`);
  }

  for (const rel of ['plugin/mcp_config.json', 'plugin/.mcp.json', 'plugin/hooks.json', 'plugin/hooks/hooks.json']) {
    assert.doesNotThrow(() => readJson(rel), `${rel} should be valid JSON`);
  }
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

test('mcp_config.json and .mcp.json are byte-identical, default to --mode readonly, and omit LAVATORY_HISTORY', () => {
  const a = readText('plugin/mcp_config.json');
  const b = readText('plugin/.mcp.json');
  assert.equal(a, b, 'plugin/mcp_config.json and plugin/.mcp.json must match exactly');
  assert.equal(a.includes('LAVATORY_HISTORY'), false);
  const parsed = JSON.parse(a);
  const server = parsed.mcpServers['mcp-agent-lavatory'];
  assert.deepEqual(server.args, ['-y', 'agent-lavatory', '--mode', 'readonly']);
  assert.equal(server.env, undefined);
});

test('plugin/rules/AGENTS.md stays concise (<= 240 chars, <= 3 non-empty lines)', () => {
  const text = readText('plugin/rules/AGENTS.md');
  assert.ok(text.length <= 240, `Expected <= 240 chars, got ${text.length}`);
  assert.ok(text.includes('.lavatory/HANDOFF.md'), 'Expected AGENTS.md to direct reading .lavatory/HANDOFF.md first');
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  assert.ok(lines.length <= 3, `Expected <= 3 non-empty lines, got ${lines.length}`);
});

test('hooks.json and hooks/hooks.json register only PreToolUse with self-contained md-nudge.mjs and no ../src/', () => {
  const agyRaw = readText('plugin/hooks.json');
  assert.equal(agyRaw.includes('../src/'), false, 'plugin/hooks.json must not reference ../src/');
  const agy = JSON.parse(agyRaw);
  const agyGroups = Object.keys(agy);
  assert.equal(agyGroups.length, 1);
  const agyEvents = agy[agyGroups[0]];
  assert.deepEqual(Object.keys(agyEvents), ['PreToolUse']);
  assert.equal(agyEvents.PreToolUse.length, 1);
  assert.notEqual(agyEvents.PreToolUse[0].matcher, '*');
  assert.equal(agyEvents.PreToolUse[0].matcher, 'write_file|Write|create_file|save_file');
  assert.equal(agyEvents.PreToolUse[0].hooks[0].command, 'node ./hooks/md-nudge.mjs');

  const claudeRaw = readText('plugin/hooks/hooks.json');
  assert.equal(claudeRaw.includes('../src/'), false, 'plugin/hooks/hooks.json must not reference ../src/');
  const claude = JSON.parse(claudeRaw);
  assert.deepEqual(Object.keys(claude.hooks), ['PreToolUse']);
  assert.equal(claude.hooks.PreToolUse.length, 1);
  assert.notEqual(claude.hooks.PreToolUse[0].matcher, '*');
  assert.equal(claude.hooks.PreToolUse[0].matcher, 'Write');
  assert.equal(claude.hooks.PreToolUse[0].hooks[0].command, 'node "${CLAUDE_PLUGIN_ROOT}/hooks/md-nudge.mjs"');
});

test('dsh-bundle.patch.yml pins fallback to 0.3.1, passes --mode readonly, and references agent-lavatory/dsh-plugin', () => {
  const patch = readText('plugin/dsh-bundle.patch.yml');
  assert.match(patch, /agent-lavatory\/dsh-plugin/);
  assert.match(patch, /agent-lavatory@0\.3\.1/);
  assert.match(patch, /'--mode',\s*'readonly'/);
  assert.match(patch, /launcher\.mjs'\),\s*'--mode',\s*'readonly'/);
  assert.match(patch, /agent-lavatory@0\.3\.1',\s*'--mode',\s*'readonly'/);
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
