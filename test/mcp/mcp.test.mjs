import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initWorkspace } from '../../src/core/lav-engine.mjs';

const LAUNCHER_PATH = path.resolve('src/mcp/launcher.mjs');

function makeTempDir(prefix = 'lav-v03-mcp-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getToolText(result) {
  assert.ok(Array.isArray(result.content) && result.content.length === 1, 'Expected single content item');
  assert.equal(result.content[0].type, 'text');
  return result.content[0].text;
}

async function connectMcp(args, { cwd } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [LAUNCHER_PATH, ...args],
    cwd,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'lav-test-client', version: '1.0.0' });
  await client.connect(transport);
  return { client, transport };
}

test('readonly mode exposes exactly 3 tools and never creates .lavatory/', async () => {
  const dir = makeTempDir();
  const { client } = await connectMcp(['--mode', 'readonly', '--workspace', dir]);
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['lav_map', 'lav_read', 'lav_search']);

    const instructions = client.getInstructions();
    assert.ok(instructions && instructions.length > 0);
    assert.match(instructions, /lav_read/);
    assert.match(instructions, /exclude_domains/);

    const mapRes = await client.callTool({ name: 'lav_map', arguments: {} });
    assert.equal(mapRes.isError, true);
    const mapText = getToolText(mapRes);
    assert.match(mapText, /^ERROR NOT_INITIALIZED:/);
    assert.doesNotMatch(mapText, /^\s*\{/);
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lav_read with public_menu=true reads .restaurant/MENU.md when .lavatory/ is absent', async () => {
  const dir = makeTempDir();
  const restaurantDir = path.join(dir, '.restaurant');
  fs.mkdirSync(restaurantDir, { recursive: true });
  fs.writeFileSync(path.join(restaurantDir, 'MENU.md'), '# Public Menu\n\nHello from static menu.\n', 'utf8');

  const { client } = await connectMcp(['--mode', 'readonly', '--workspace', dir]);
  try {
    const res = await client.callTool({ name: 'lav_read', arguments: { public_menu: true } });
    assert.notEqual(res.isError, true);
    const text = getToolText(res);
    assert.equal(text, '# Public Menu\n\nHello from static menu.\n');
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('full mode exposes exactly 5 tools, returns compact plain text, and holds zero SQLite locks while running', async () => {
  const dir = makeTempDir();
  initWorkspace({
    workspace: dir,
    projectId: 'mcp-demo',
    projectSummary: 'MCP integration test',
    domains: { mcp: 'Stdio MCP layer' },
  });

  const { client } = await connectMcp(['--mode', 'full', '--workspace', dir]);
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['lav_focus', 'lav_map', 'lav_read', 'lav_search', 'lav_write']);

    // Focus
    const focusRes = await client.callTool({
      name: 'lav_focus',
      arguments: {
        summary: 'Verify MCP v0.3 cycle',
        next_steps: ['Check Windows handle release'],
      },
    });
    assert.notEqual(focusRes.isError, true);
    assert.equal(getToolText(focusRes), 'OK focus v1: Verify MCP v0.3 cycle');

    // Save
    const saveRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'save',
        key: 'zero-lock-mcp',
        category: 'decision',
        domain: 'mcp',
        title: 'Zero Persistent SQLite Handles',
        summary: 'Open and close SQLite per MCP tool call',
        body: 'Each MCP tool invocation runs synchronously through lav-engine and releases file handles immediately.',
        waypoints: ['src/mcp/server.mjs'],
        expected_version: 0,
      },
    });
    assert.notEqual(saveRes.isError, true);
    assert.equal(getToolText(saveRes), 'OK save zero-lock-mcp v1');

    // Patch
    const patchRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'patch',
        key: 'zero-lock-mcp',
        old_text: 'immediately.',
        new_text: 'immediately in finally blocks.',
        expected_version: 1,
      },
    });
    assert.notEqual(patchRes.isError, true);
    assert.equal(getToolText(patchRes), 'OK patch zero-lock-mcp v2');

    // Map (compact formatted text only, no duplicated JSON wrapper)
    const mapRes = await client.callTool({ name: 'lav_map', arguments: { domain: 'mcp' } });
    assert.notEqual(mapRes.isError, true);
    const mapText = getToolText(mapRes);
    assert.doesNotMatch(mapText, /^\s*\{/);
    assert.doesNotMatch(mapText, /"formatted"\s*:/);
    assert.match(mapText, /zero-lock-mcp/);

    // Search (compact formatted text only)
    const searchRes = await client.callTool({ name: 'lav_search', arguments: { query: 'finally blocks', domain: 'mcp' } });
    assert.notEqual(searchRes.isError, true);
    const searchText = getToolText(searchRes);
    assert.doesNotMatch(searchText, /^\s*\{/);
    assert.doesNotMatch(searchText, /"formatted"\s*:/);
    assert.match(searchText, /zero-lock-mcp/);

    // Read (keys mode, compact formatted text only)
    const readRes = await client.callTool({ name: 'lav_read', arguments: { keys: ['zero-lock-mcp', 'current'], full: true } });
    assert.notEqual(readRes.isError, true);
    const readText = getToolText(readRes);
    assert.doesNotMatch(readText, /^\s*\{/);
    assert.doesNotMatch(readText, /"formatted"\s*:/);
    assert.match(readText, /\[zero-lock-mcp\]/);
    assert.match(readText, /\[current\]/);

    // Error formatting: missing key, empty args, version conflict
    const missRes = await client.callTool({ name: 'lav_read', arguments: { keys: ['no-such-card'] } });
    assert.equal(missRes.isError, true);
    assert.match(getToolText(missRes), /^ERROR NOT_FOUND:.*\(missing=no-such-card\)$/);

    const emptyRes = await client.callTool({ name: 'lav_read', arguments: {} });
    assert.equal(emptyRes.isError, true);
    assert.match(getToolText(emptyRes), /^ERROR INVALID_INPUT:/);

    const conflictRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'archive',
        key: 'zero-lock-mcp',
        expected_version: 1,
      },
    });
    assert.equal(conflictRes.isError, true);
    assert.match(getToolText(conflictRes), /^ERROR VERSION_CONFLICT:.*\(current_version=2\)$/);

    // Archive
    const archRes = await client.callTool({
      name: 'lav_write',
      arguments: {
        action: 'archive',
        key: 'zero-lock-mcp',
        expected_version: 2,
      },
    });
    assert.notEqual(archRes.isError, true);
    assert.equal(getToolText(archRes), 'OK archive zero-lock-mcp v3');

    // Critical Windows check: delete .lavatory/ while MCP server process is STILL RUNNING.
    fs.rmSync(path.join(dir, '.lavatory'), { recursive: true, force: true });
    assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lav_read supports exclusion layer read, max_chars deferral, and other_domains footer', async () => {
  const dir = makeTempDir();
  initWorkspace({
    workspace: dir,
    projectId: 'layer-demo',
    projectSummary: 'Layer read MCP test',
    domains: {
      mcp: 'MCP server',
      billing: 'Payments',
      legacy: 'Deprecated flows',
    },
  });

  const { client } = await connectMcp(['--mode', 'full', '--workspace', dir]);
  try {
    const filler = 'detail '.repeat(120);
    const seeds = [
      { key: 'global-rules', domain: 'global', category: 'concept', title: 'Global Rules', summary: 'Core invariants', body: `Global invariants. ${filler}` },
      { key: 'mcp-transport', domain: 'mcp', category: 'decision', title: 'MCP Transport', summary: 'Use stdio transport', body: `Stdio transport decision. ${filler}` },
      { key: 'billing-retry', domain: 'billing', category: 'note', title: 'Billing Retry', summary: 'Idempotency key required', body: `Billing retry note. ${filler}` },
      { key: 'legacy-auth', domain: 'legacy', category: 'note', title: 'Legacy Auth', summary: 'Old cookie flow', body: 'LEGACY_ONLY_SENTINEL cookie flow.' },
    ];
    for (const s of seeds) {
      const r = await client.callTool({ name: 'lav_write', arguments: { action: 'save', ...s, expected_version: 0 } });
      assert.notEqual(r.isError, true);
    }

    // all=true with exclude_domains
    const exclRes = await client.callTool({
      name: 'lav_read',
      arguments: { all: true, exclude_domains: ['legacy'] },
    });
    assert.notEqual(exclRes.isError, true);
    const exclText = getToolText(exclRes);
    assert.match(exclText, /^Layer Read: returned=3\/4 cards \| focus=0 \| excluded=1 \(domains: legacy\) \| deferred=0/);
    assert.match(exclText, /\[global-rules\]/);
    assert.match(exclText, /\[mcp-transport\]/);
    assert.match(exclText, /\[billing-retry\]/);
    assert.doesNotMatch(exclText, /LEGACY_ONLY_SENTINEL/);

    // max_chars triggers Deferred section
    const budgetRes = await client.callTool({
      name: 'lav_read',
      arguments: { all: true, max_chars: 1000 },
    });
    assert.notEqual(budgetRes.isError, true);
    const budgetText = getToolText(budgetRes);
    assert.match(budgetText, /## Deferred \(over max_chars budget\)/);

    // domain filter includes global + target domain and prints Other domains footer
    const domRes = await client.callTool({
      name: 'lav_read',
      arguments: { domain: 'mcp' },
    });
    assert.notEqual(domRes.isError, true);
    const domText = getToolText(domRes);
    assert.match(domText, /\[global-rules\]/);
    assert.match(domText, /\[mcp-transport\]/);
    assert.doesNotMatch(domText, /Billing retry note\./);
    assert.doesNotMatch(domText, /LEGACY_ONLY_SENTINEL/);
    assert.match(domText, /Other domains: billing \(1\), legacy \(1\)/);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
