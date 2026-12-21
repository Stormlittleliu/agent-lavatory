import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
const REQUIRED_MODULES = [
  'history-cli.mjs',
  'history-public.mjs',
  'history-project.mjs',
  'history-query.mjs',
  'history-mcp.mjs',
  'history-evidence.mjs',
  'history-search.mjs',
  'prompts-mcp.mjs',
  'init-cli.mjs',
  'antigravity-residue-hook.mjs',
  'build-antigravity.mjs',
  'antigravity',
  'claude-residue-hook.mjs',
  'build-claude.mjs',
  'claude',
  'build-codex.mjs',
  'codex',
  'local-project.mjs',
  'local-capture.mjs',
  'local-capture-registry.mjs',
  'local-import.mjs',
  'freshness.mjs',
  'residue-retention.mjs',
  'plugin.json',
  'mcp_config.json',
  'hooks.json',
  '.mcp.json',
  '.claude-plugin',
  '.codex-plugin',
  '.agents',
  'hooks',
  'skills',
  'rules',
  'assets',
  'dsh-plugin.mjs',
  'dsh-bundle.patch.yml',
];

function collectPackagedFiles(entries) {
  const files = new Set();
  const add = (rel) => {
    const abs = path.join(ROOT, rel);
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
        add(path.join(rel, entry.name));
      }
    } else if (stat.isFile()) {
      files.add(rel.split(path.sep).join('/'));
    }
  };
  for (const entry of entries) add(entry);
  return files;
}

test('package metadata and lockfile are synchronized for 0.2.0', () => {
  assert.equal(pkg.version, '0.2.0');
  assert.equal(lock.version, '0.2.0');
  assert.equal(lock.packages?.['']?.version, '0.2.0');
  const dshPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'dsh', 'package.json'), 'utf8'));
  const agyPlugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'antigravity', 'plugin.json'), 'utf8'));
  const claudePlugin = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'claude', '.claude-plugin', 'plugin.json'), 'utf8'),
  );
  const dshObserverPkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'dsh-residue-observer', 'package.json'), 'utf8'),
  );
  const rootPlugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
  const rootClaudePlugin = JSON.parse(
    fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8'),
  );
  const rootCodexPlugin = JSON.parse(
    fs.readFileSync(path.join(ROOT, '.codex-plugin', 'plugin.json'), 'utf8'),
  );
  assert.equal(dshPkg.version, '0.2.0');
  assert.equal(agyPlugin.version, '0.2.0');
  assert.equal(claudePlugin.version, '0.2.0');
  assert.equal(dshObserverPkg.version, '0.2.0');
  assert.equal(rootPlugin.version, '0.2.0');
  assert.equal(rootClaudePlugin.version, '0.2.0');
  assert.equal(rootCodexPlugin.version, '0.2.0');
  assert.equal(pkg.bin?.['lavatory-history'], 'history-cli.mjs');
  assert.deepEqual(lock.packages?.['']?.bin, pkg.bin);
  assert.deepEqual(lock.packages?.['']?.dependencies, pkg.dependencies);
  for (const name of REQUIRED_MODULES) {
    assert.ok(pkg.files.includes(name), `${name} must be listed in package.json files`);
  }
});

test('packaged file list is closed over local imports and bin targets', () => {
  const packaged = collectPackagedFiles(pkg.files);
  const queue = [];
  for (const target of Object.values(pkg.bin)) {
    assert.ok(packaged.has(target), `bin target ${target} must be packaged`);
    queue.push(target);
  }
  for (const file of packaged) {
    if (file.endsWith('.mjs') || file.endsWith('.js')) queue.push(file);
  }
  const seen = new Set();
  while (queue.length > 0) {
    const rel = queue.pop();
    if (seen.has(rel)) continue;
    seen.add(rel);
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const match of source.matchAll(/\b(?:from|import)\s*(?:\(\s*)?['"](\.\.?\/[^'"]+)['"]/g)) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1]));
      assert.ok(packaged.has(resolved), `${rel} imports ${match[1]} but ${resolved} is not packaged`);
      queue.push(resolved);
    }
  }
  assert.equal(
    [...packaged].some((file) => ['test/', 'node_modules/', '.git/', '.env'].some((prefix) => file.startsWith(prefix))),
    false,
    'packaged files must not include tests, dependencies, git data, or env files',
  );
  for (const expected of [
    'plugin.json',
    'mcp_config.json',
    'hooks.json',
    '.mcp.json',
    '.claude-plugin/plugin.json',
    '.codex-plugin/plugin.json',
    'dsh-plugin.mjs',
    'dsh-bundle.patch.yml',
  ]) {
    assert.ok(packaged.has(expected), `${expected} must be collected in packaged files`);
  }
  assert.ok(
    [...packaged].some((file) => file.startsWith('.agents/')),
    '.agents dotdir must be collected in packaged files',
  );
  assert.equal(
    [...packaged].some((file) => /\.sqlite|\.tgz$|\.jsonl$/.test(file)),
    false,
    'packaged files must not include databases, archives, or logs',
  );
});

test('0.2.0 release docs use the final version, tag and repository-root public entry', () => {
  const readDoc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const readme = readDoc('README.md');
  const firstScreen = readme.split(/\r?\n/).slice(0, 3).join('\n');
  assert.match(
    firstScreen,
    /\]\(\.restaurant\/MENU\.md\)/,
    'README first screen must link directly to the repository-root .restaurant/MENU.md',
  );
  assert.match(readme, /npm install -g agent-lavatory@0\.2\.0/);
  assert.match(readme, /npx -y agent-lavatory@0\.2\.0/);

  const changelog = readDoc('CHANGELOG.md');
  assert.match(changelog, /^## \[0\.2\.0\] - 2026-12-21$/m);
  assert.match(changelog, /^\[0\.2\.0\]: .*agent-lavatory-v0\.2\.0$/m);

  for (const doc of [
    'README.md',
    'docs/hosts.md',
    'docs/reference.md',
    'docs/restaurant.md',
    'CHANGELOG.md',
  ]) {
    assert.doesNotMatch(readDoc(doc), /release-preview/i, `${doc} must not reference release-preview`);
  }
  for (const doc of ['README.md', 'docs/hosts.md', 'docs/reference.md']) {
    assert.match(readDoc(doc), /agent-lavatory@0\.2\.0/, `${doc} must use fixed 0.2.0 install commands`);
  }

  const line44 = readDoc('docs/restaurant.md').split(/\r?\n/)[43];
  assert.match(line44, /lavatory-public\/1/);
  assert.doesNotMatch(line44, /lavatory-public\/1-draft/);
  assert.match(line44, /revision: 1/);
  assert.match(line44, /applies_to\.version: "0\.2\.0"/);
  assert.match(line44, /applies_to\.commit.*agent-lavatory-v0\.2\.0/);
  assert.match(line44, /source: "maintainer"/);

  for (const entry of ['.restaurant/MENU.md', '.restaurant/manifest.json']) {
    assert.ok(pkg.files.includes(entry), `${entry} must be listed in package.json files`);
  }
});
