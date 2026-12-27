import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CLI_PATH = path.resolve('src/cli/cli.mjs');

function makeTempDir(prefix = 'lav-product-boundary-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runNode(script, args, { cwd, input } = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 15000,
  });
}

test('product boundary: real CLI init stays detached, preserves user rules, and works cross-process through sunk tool', () => {
  const sandbox = makeTempDir();
  try {
    const workspace = path.join(sandbox, 'workspace');
    fs.mkdirSync(workspace);

    const agentsText = '# User Rules\nKEEP_AGENTS_SENTINEL\n';
    const readmeText = '# User README\nKEEP_README_SENTINEL\n';
    fs.writeFileSync(path.join(workspace, 'AGENTS.md'), agentsText, 'utf8');
    fs.writeFileSync(path.join(workspace, 'README.md'), readmeText, 'utf8');

    const init = runNode(
      CLI_PATH,
      [
        'init',
        '--workspace', workspace,
        '--project', 'boundary-demo',
        '--summary', 'Product boundary regression',
        '--domain', 'core:Core boundary',
        '--json',
      ],
      { cwd: workspace },
    );
    assert.equal(init.error, undefined, 'init should not time out');
    assert.equal(init.status, 0, init.stderr);
    const initJson = JSON.parse(init.stdout);
    assert.equal(initJson.ok, true);

    assert.equal(fs.readFileSync(path.join(workspace, 'AGENTS.md'), 'utf8'), agentsText);
    assert.equal(fs.readFileSync(path.join(workspace, 'README.md'), 'utf8'), readmeText);
    assert.equal(fs.existsSync(path.join(workspace, '.restaurant')), false);
    assert.deepEqual(
      fs.readdirSync(workspace).sort(),
      ['.gitignore', '.lavatory', 'AGENTS.md', 'README.md'].sort(),
    );

    // Move the workspace away from its init path and run only its sunk shim,
    // from an unrelated cwd, with no node_modules anywhere in the workspace.
    const detached = path.join(sandbox, 'detached-workspace');
    const foreignCwd = path.join(sandbox, 'foreign-cwd');
    fs.mkdirSync(foreignCwd);
    fs.renameSync(workspace, detached);
    assert.equal(fs.existsSync(path.join(detached, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(detached, '.lavatory', 'node_modules')), false);

    const sunk = path.join(detached, '.lavatory', 'tools', 'lav.mjs');
    const runSunk = (args, input) => runNode(sunk, args, { cwd: foreignCwd, input });

    const apply = runSunk(
      ['apply', '--stdin', '--json'],
      JSON.stringify({
        focus: {
          summary: 'Boundary focus from detached tool',
          next_steps: ['Read back in another process'],
        },
        cards: [
          {
            key: 'boundary-decision',
            category: 'decision',
            domain: 'core',
            title: 'Boundary Decision',
            summary: 'Stored via sunk tool after detaching workspace',
            body: 'PRODUCT_BOUNDARY_BODY_SENTINEL',
          },
        ],
      }),
    );
    assert.equal(apply.error, undefined, 'sunk write should not time out');
    assert.equal(apply.status, 0, apply.stderr);
    assert.equal(JSON.parse(apply.stdout).ok, true);

    const read = runSunk(['read', 'boundary-decision', '--json']);
    assert.equal(read.error, undefined, 'sunk read should not time out');
    assert.equal(read.status, 0, read.stderr);
    const readJson = JSON.parse(read.stdout);
    assert.equal(readJson.ok, true);
    assert.match(readJson.cards[0].body, /PRODUCT_BOUNDARY_BODY_SENTINEL/);

    const map = runSunk(['map', '--json']);
    assert.equal(map.error, undefined, 'sunk map should not time out');
    assert.equal(map.status, 0, map.stderr);
    const mapJson = JSON.parse(map.stdout);
    assert.equal(mapJson.ok, true);
    assert.equal(mapJson.focus.summary, 'Boundary focus from detached tool');
    assert.ok(mapJson.cards.some((card) => card.key === 'boundary-decision'));

    const handoffPath = path.join(detached, '.lavatory', 'HANDOFF.md');
    assert.ok(fs.existsSync(handoffPath));
    fs.rmSync(handoffPath);
    const rebuild = runSunk(['focus', '--summary', 'Rebuilt handoff from another process', '--json']);
    assert.equal(rebuild.error, undefined, 'sunk rebuild should not time out');
    assert.equal(rebuild.status, 0, rebuild.stderr);
    assert.equal(JSON.parse(rebuild.stdout).ok, true);
    assert.ok(fs.existsSync(handoffPath));
    const handoff = fs.readFileSync(handoffPath, 'utf8');
    assert.match(handoff, /Rebuilt handoff from another process/);
    assert.ok(handoff.trimEnd().split('\n').length <= 50);

    assert.equal(fs.readFileSync(path.join(detached, 'AGENTS.md'), 'utf8'), agentsText);
    assert.equal(fs.readFileSync(path.join(detached, 'README.md'), 'utf8'), readmeText);
    assert.equal(fs.existsSync(path.join(detached, '.restaurant')), false);
    assert.deepEqual(
      fs.readdirSync(detached).sort(),
      ['.gitignore', '.lavatory', 'AGENTS.md', 'README.md'].sort(),
    );
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
