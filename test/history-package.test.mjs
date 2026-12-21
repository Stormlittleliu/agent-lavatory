import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectPublicObject } from '../src/restaurant/public-object.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
const REQUIRED_MODULES = [
  'cli.mjs',
  'launcher.mjs',
  'server.mjs',
  'history-cli.mjs',
  'residue-cli.mjs',
  'antigravity-residue-hook.mjs',
  'build-antigravity.mjs',
  'antigravity',
  'claude-residue-hook.mjs',
  'build-claude.mjs',
  'claude',
  'build-codex.mjs',
  'codex',
  'build-dsh.mjs',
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
  'src',
];
// These 0.2.0 root forwarding shims were removed in 0.2.1. The 19 old public
// subpaths stay importable through explicit package.json exports that point at
// the original src implementations; other valid paths use the inherited ./*
// wildcard (covered by test/package-exports.test.mjs).
const RETIRED_ROOT_SHIMS = [
  'freshness.mjs',
  'history-evidence.mjs',
  'history-mcp.mjs',
  'history-project.mjs',
  'history-public.mjs',
  'history-query.mjs',
  'history-search.mjs',
  'init-cli.mjs',
  'local-capture.mjs',
  'local-capture-registry.mjs',
  'local-import.mjs',
  'local-project.mjs',
  'patch.mjs',
  'project.mjs',
  'prompts-mcp.mjs',
  'residue.mjs',
  'residue-retention.mjs',
  'residue-schema.mjs',
  'store.mjs',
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

test('package metadata and lockfile are synchronized for 0.2.1', () => {
  assert.equal(pkg.name, 'agent-lavatory');
  assert.equal(pkg.version, '0.2.1');
  assert.equal(pkg.repository?.url, 'git+https://github.com/Stormlittleliu/agent-lavatory.git');
  assert.equal(pkg.homepage, 'https://github.com/Stormlittleliu/agent-lavatory#readme');
  assert.equal(pkg.bugs?.url, 'https://github.com/Stormlittleliu/agent-lavatory/issues');
  assert.equal(lock.version, '0.2.1');
  assert.equal(lock.packages?.['']?.version, '0.2.1');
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
  assert.equal(dshPkg.version, '0.2.1');
  assert.equal(agyPlugin.version, '0.2.1');
  assert.equal(claudePlugin.version, '0.2.1');
  assert.equal(dshObserverPkg.version, '0.2.1');
  assert.equal(rootPlugin.version, '0.2.1');
  assert.equal(rootPlugin.name, 'mcp-agent-lavatory');
  assert.equal(rootClaudePlugin.version, '0.2.1');
  assert.equal(rootClaudePlugin.repository, 'https://github.com/Stormlittleliu/agent-lavatory');
  assert.equal(rootCodexPlugin.version, '0.2.1');
  assert.equal(rootCodexPlugin.homepage, 'https://github.com/Stormlittleliu/agent-lavatory');
  assert.equal(rootCodexPlugin.repository, 'https://github.com/Stormlittleliu/agent-lavatory');
  assert.equal(rootCodexPlugin.interface?.websiteURL, 'https://github.com/Stormlittleliu/agent-lavatory');
  assert.equal(dshPkg.name, '@local/mcp-agent-lavatory');
  assert.equal(dshObserverPkg.name, '@local/dsh-residue-observer');
  assert.equal(pkg.bin?.['lavatory-history'], 'history-cli.mjs');
  assert.deepEqual(lock.packages?.['']?.bin, pkg.bin);
  assert.deepEqual(lock.packages?.['']?.dependencies, pkg.dependencies);
  for (const name of REQUIRED_MODULES) {
    assert.ok(pkg.files.includes(name), `${name} must be listed in package.json files`);
  }
  for (const name of RETIRED_ROOT_SHIMS) {
    assert.equal(pkg.files.includes(name), false, `retired shim ${name} must not be listed in package.json files`);
    assert.equal(fs.existsSync(path.join(ROOT, name)), false, `retired shim ${name} must be deleted from the repository root`);
  }
  assert.equal(pkg.exports?.['./*'], './*', 'the 0.2.0 ./* export wildcard must stay for compatibility');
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
    'src/core/store.mjs',
    'src/history/history-mcp.mjs',
    'src/capture/residue.mjs',
  ]) {
    assert.ok(packaged.has(expected), `${expected} must be collected in packaged files`);
  }
  for (const retired of RETIRED_ROOT_SHIMS) {
    assert.equal(packaged.has(retired), false, `retired shim ${retired} must not be collected in packaged files`);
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

const PUBLIC_DOC_STATUS_FILES = [
  'README.md',
  'SECURITY.md',
  'PRIVACY.md',
  'CONTRIBUTING.md',
  'docs/architecture.md',
  'docs/hosts.md',
  'docs/reference.md',
  'docs/restaurant.md',
  'dsh/README.md',
  'dsh/docs/DETAIL.md',
  'dsh/docs/DETAIL.zh.md',
  'dsh/locale/en.json',
  'dsh/locale/zh.json',
  'dsh-residue-observer/README.md',
  'antigravity/README.md',
  'claude/README.md',
  'codex/README.md',
];

// Public user material must state permanent version semantics. Historical
// CHANGELOG entries are checked separately so their original wording is kept.
// "candidate" in the Restaurant publish flow is a legitimate technical term and
// is deliberately not part of this list.
const STALE_STATUS_PHRASES = [
  /尚未发布/,
  /未发布/,
  /待发布/,
  /待验收/,
  /待最终复验/,
  /最终验收尚待/,
  /源码修复候选/,
  /修复候选/,
  /源码候选/,
  /发布前候选/,
  /发布准备/,
  /预定标签/,
  /尚未上\s*npm/,
  /尚未上架/,
  /上架后/,
  /发布前请勿安装/,
  /发布状态/,
  /publication status/i,
  /not (?:yet )?published/i,
  /unpublished/i,
  /source (?:fix|repair) candidate/i,
  /release[- ]prepar/i,
  /publish pending/i,
  /publication pending/i,
  /tracked in the DSH/i,
  /LV\d{3}-/,
  /已经发布到\s*npm/,
  /已发布到\s*npm/,
  /已上架/,
  /已经上架/,
];

// Capture documentation used to imply that only an environment allowlist can
// enable R1. The implementation also accepts the per-user local registry for an
// initialized project without explicit LAVATORY_ROOT, and it never falls back
// after captureLocal has accepted or denied an event.
const STALE_CAPTURE_GATE_PHRASES = [
  /capture stays off/i,
  /capture remains off/i,
  /capture is off unless/i,
  /with capture still gated off/i,
  /gated to (?:valid|explicitly listed) (?:logical )?project IDs/i,
  /must set `LAVATORY_CAPTURE_PROJECTS`/i,
  /only the host explicitly sets `LAVATORY_CAPTURE_PROJECTS`/i,
  /只有宿主在环境变量中显式设置/,
  /捕获仅对显式列出的逻辑项目 ID 生效/,
  /R1 捕获保持关闭/,
  /捕获保持关闭/,
];

test('0.2.1 docs describe the final state, pinned DSH entry and revision 2 public object', () => {
  const readDoc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const readme = readDoc('README.md');
  assert.equal(
    readme.split(/\r?\n/)[0],
    '# 你的agent是否在项目仓库里"到处拉屎"?',
    'README first line must keep the original headline',
  );
  assert.match(
    readme,
    /\]\(\.restaurant\/MENU\.md\)/,
    'README must link directly to the repository-root .restaurant/MENU.md',
  );
  assert.match(readme, /dsh plugin --profile <profile> add agent-lavatory@0\.2\.1/);
  assert.match(readme, /dsh\/README\.md/, 'README must point to the DSH details for the source-local route');
  assert.match(readme, /"args": \["-y", "agent-lavatory@latest"\]/, 'README must keep the generic MCP install entry');
  assert.match(readme, /lavatory init/, 'README must explain how project-local memory is initialized');
  assert.match(readme, /lavatory capture enable/, 'README must state that automatic capture needs explicit opt-in');
  assert.match(readme, /lavatory capture disable/, 'README must say disable only revokes the local registration');
  assert.match(readme, /\[PRIVACY\.md\]\(PRIVACY\.md\)/, 'README must link PRIVACY.md for the capture details');
  assert.match(readme, /lavatory --version/, 'README must tell users to verify the running version');
  assert.match(readme, /0\.2\.1/, 'README must describe the 0.2.1 version');
  assert.doesNotMatch(readme, /0\.2\.0/, 'README must not carry the old 0.2.0 defect warning');
  assert.match(readme, /\.lavatory\//);
  assert.match(readme, /不拦着/);
  assert.ok(
    readme.includes('这次 bug 修完了。把目标、为什么这么改、试过的坑和下一步记到项目里，下个会话要用。'),
    'README must keep the handoff example in natural language',
  );
  assert.ok(
    readme.includes('先翻一下上次留下的记录：为什么没用方案 A，哪些坑已经踩过，然后接着做。'),
    'README must keep the takeover example in natural language',
  );

  const changelog = readDoc('CHANGELOG.md');
  assert.match(changelog, /^## \[Unreleased\]$/m);
  assert.match(changelog, /^## \[0\.2\.1\] - 2026-12-21$/m);
  const after021 = changelog.split(/^## \[0\.2\.1\] - 2026-12-21\r?\n/m)[1];
  assert.ok(
    after021.startsWith('\n### Fixed'),
    'CHANGELOG 0.2.1 must go from its dated heading straight into the delivered changes',
  );
  const currentChangelog = changelog.split(/^## \[0\.2\.0\]/m)[0];
  for (const pattern of STALE_STATUS_PHRASES) {
    assert.doesNotMatch(
      currentChangelog,
      pattern,
      `CHANGELOG current sections must not contain stale status wording ${pattern}`,
    );
  }
  for (const pattern of STALE_CAPTURE_GATE_PHRASES) {
    assert.doesNotMatch(
      currentChangelog.replace(/\s+/g, ' '),
      pattern,
      `CHANGELOG current sections must not contain the stale capture-gate wording ${pattern}`,
    );
  }
  assert.match(changelog, /^\[0\.2\.1\]: .*compare\/agent-lavatory-v0\.2\.0\.\.\.main$/m);
  assert.match(changelog, /^## \[0\.2\.0\] - 2026-12-21$/m);
  assert.match(changelog, /^\[0\.2\.0\]: .*agent-lavatory-v0\.2\.0$/m);
  assert.match(changelog, /^## \[0\.1\.1\] - 2026-12-20$/m);
  assert.match(changelog, /^## \[0\.1\.0\]$/m);

  for (const doc of PUBLIC_DOC_STATUS_FILES) {
    const text = readDoc(doc);
    const flat = text.replace(/\s+/g, ' ');
    for (const pattern of STALE_STATUS_PHRASES) {
      assert.doesNotMatch(text, pattern, `${doc} must not contain stale status wording ${pattern}`);
    }
    for (const pattern of STALE_CAPTURE_GATE_PHRASES) {
      assert.doesNotMatch(flat, pattern, `${doc} must not contain the stale capture-gate wording ${pattern}`);
    }
    assert.doesNotMatch(
      text,
      /Stormlittleliu\/mcp-agent-lavatory/,
      `${doc} must not point at the old GitHub repository`,
    );
  }

  for (const doc of [
    'README.md',
    'docs/hosts.md',
    'docs/reference.md',
    'docs/restaurant.md',
    'CHANGELOG.md',
  ]) {
    assert.doesNotMatch(readDoc(doc), /release-preview/i, `${doc} must not reference release-preview`);
  }
  for (const doc of ['docs/hosts.md', 'docs/reference.md']) {
    const text = readDoc(doc);
    assert.match(text, /agent-lavatory@latest/, `${doc} must use @latest install commands for generic hosts/CLI`);
    assert.doesNotMatch(text, /agent-lavatory@0\.2\.0/, `${doc} must not direct users to the old 0.2.0 package`);
    assert.match(text, /0\.2\.1/, `${doc} must describe the 0.2.1 version`);
    assert.doesNotMatch(
      text,
      /dsh plugin[^\n]*agent-lavatory@latest/,
      `${doc} must keep the DSH install pinned to 0.2.1`,
    );
  }
  assert.match(
    readDoc('docs/hosts.md'),
    /dsh plugin --profile <profile> add agent-lavatory@0\.2\.1/,
    'docs/hosts.md must keep the pinned DSH install command',
  );

  // Relative Markdown links in public documentation must resolve to files that
  // exist in the repository/package (external URLs are checked by review).
  for (const doc of PUBLIC_DOC_STATUS_FILES.filter((rel) => rel.endsWith('.md'))) {
    const text = readDoc(doc);
    for (const match of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const raw = match[1].replace(/^<|>$/g, '');
      if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('#')) continue;
      const target = raw.split('#')[0];
      if (!target) continue;
      const abs = path.resolve(path.dirname(path.join(ROOT, doc)), decodeURIComponent(target));
      assert.ok(fs.existsSync(abs), `${doc} links to missing target ${raw}`);
    }
  }

  // The repository-root public object is the revision 2 0.2.1 menu; the
  // 0.2.0 revision 1 object stays on the release tag.
  const restaurantManifest = JSON.parse(readDoc('.restaurant/manifest.json'));
  assert.equal(restaurantManifest.format, 'lavatory-public/1');
  assert.equal(restaurantManifest.project, 'agent-lavatory');
  assert.equal(restaurantManifest.revision, 2);
  assert.equal(restaurantManifest.entrypoint, 'MENU.md');
  assert.equal(restaurantManifest.applies_to?.version, '0.2.1');
  assert.equal(restaurantManifest.applies_to?.commit, 'target-version:0.2.1');
  assert.equal(restaurantManifest.documents?.length, 1);
  const menuDocument = restaurantManifest.documents[0];
  assert.equal(menuDocument.key, 'project-menu');
  assert.equal(menuDocument.version, 2);
  assert.equal(menuDocument.status, 'active');
  assert.equal(menuDocument.source, 'maintainer');
  assert.equal(menuDocument.path, 'MENU.md');
  assert.ok(
    Array.isArray(menuDocument.evidence) && menuDocument.evidence.length > 0,
    'the revision 2 public menu must declare evidence',
  );
  assert.equal(menuDocument.evidence[0].type, 'file');
  assert.equal(menuDocument.evidence[0].path, 'src/core/doctor.mjs');

  const restaurantDocs = readDoc('docs/restaurant.md');
  assert.match(restaurantDocs, /revision: 2/);
  assert.match(restaurantDocs, /version 2/);
  assert.match(restaurantDocs, /applies_to\.version: "0\.2\.1"/);
  assert.match(restaurantDocs, /applies_to\.commit: "target-version:0\.2\.1"/);
  assert.match(restaurantDocs, /source: "maintainer"/);
  assert.match(restaurantDocs, /agent-lavatory-v0\.2\.0/);

  const inspection = inspectPublicObject({ root: path.join(ROOT, '.restaurant') });
  assert.equal(inspection.ok, true, `restaurant check failed: ${JSON.stringify(inspection.warnings ?? inspection)}`);
  assert.equal(inspection.mode, 'standard');
  assert.equal(inspection.project, 'agent-lavatory');
  assert.equal(inspection.revision, 2);
  assert.equal(inspection.entrypoint, 'MENU.md');
  assert.deepEqual(inspection.applies_to, { version: '0.2.1', commit: 'target-version:0.2.1' });
  assert.equal(inspection.needs_review, false);
  assert.deepEqual(inspection.warnings, []);
  const inspectedMenu = inspection.documents.find((doc) => doc.key === 'project-menu');
  assert.ok(inspectedMenu, 'restaurant inspection must include the project-menu document');
  assert.equal(inspectedMenu.version, 2);
  assert.equal(inspectedMenu.status, 'active');
  assert.equal(inspectedMenu.source, 'maintainer');
  assert.equal(inspectedMenu.review_status, 'current');
  assert.deepEqual(inspectedMenu.freshness, {
    status: 'fresh',
    checks: [{ type: 'file', ref: 'src/core/doctor.mjs', status: 'fresh' }],
  });

  for (const entry of ['.restaurant/MENU.md', '.restaurant/manifest.json']) {
    assert.ok(pkg.files.includes(entry), `${entry} must be listed in package.json files`);
  }
});

test('capture privacy docs state registry, explicit-root and fallback gates with scoped revocation', () => {
  const readDoc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const detailedDocs = [
    'PRIVACY.md',
    'SECURITY.md',
    'docs/architecture.md',
    'docs/hosts.md',
    'docs/reference.md',
    'dsh/README.md',
    'dsh/docs/DETAIL.md',
    'dsh/docs/DETAIL.zh.md',
    'dsh-residue-observer/README.md',
    'antigravity/README.md',
    'claude/README.md',
    'codex/README.md',
  ];
  for (const doc of detailedDocs) {
    const flat = readDoc(doc).replace(/\s+/g, ' ');
    for (const needle of [
      'lavatory capture enable',
      'lavatory capture disable',
      'LAVATORY_ROOT',
      'LAVATORY_CAPTURE_PROJECTS',
    ]) {
      assert.ok(flat.includes(needle), `${doc} must document ${needle} in the capture gate`);
    }
    assert.match(flat, /registry|注册表/i, `${doc} must document the local-registry capture gate`);
    assert.match(flat, /fallback|回退/i, `${doc} must document the user-level fallback gate`);
  }

  for (const doc of ['dsh/locale/en.json', 'dsh/locale/zh.json']) {
    const { description } = JSON.parse(readDoc(doc)).meta;
    for (const needle of [
      'lavatory capture enable',
      'lavatory capture disable',
      'LAVATORY_ROOT',
      'LAVATORY_CAPTURE_PROJECTS',
    ]) {
      assert.ok(description.includes(needle), `${doc} description must document ${needle}`);
    }
    assert.match(description, /registry|注册表/i, `${doc} description must document the local-registry gate`);
    assert.match(description, /fallback|回退/i, `${doc} description must document the fallback gate`);
  }

  // The homepage stays short: one natural capture sentence plus a PRIVACY link,
  // not the three technical gate variants.
  const readme = readDoc('README.md');
  assert.match(readme, /lavatory capture enable/);
  assert.match(readme, /lavatory capture disable/);
  assert.match(readme, /\[PRIVACY\.md\]\(PRIVACY\.md\)/);
  assert.doesNotMatch(readme, /LAVATORY_CAPTURE_PROJECTS/, 'README must not move the technical gate detail onto the homepage');
  assert.doesNotMatch(readme, /LAVATORY_ROOT/, 'README must not move the technical gate detail onto the homepage');

  const privacy = readDoc('PRIVACY.md').replace(/\s+/g, ' ');
  assert.match(privacy, /not\*\* continue to the user-level fallback/, 'PRIVACY must state there is no fallback after a captureLocal decision');
  assert.match(privacy, /`LAVATORY_CAPTURE_PROJECTS` is not consulted in this mode/, 'PRIVACY must state the registry path skips the env allowlist');
  assert.match(privacy, /even if empty or invalid/, 'PRIVACY must cover empty/invalid explicit LAVATORY_ROOT');
  assert.match(privacy, /No valid local binding \(legacy\/user-level fallback\)/, 'PRIVACY must document the no-local-binding fallback');
  assert.match(privacy, /does not delete residue already stored/i, 'PRIVACY must state disable does not delete prior captures');
  assert.match(privacy, /independent of capture/i, 'PRIVACY must keep read-only history separate from capture');
  assert.match(privacy, /does not affect explicit-root mode or the user-level fallback/i, 'PRIVACY must scope capture disable to the local registry');

  for (const doc of ['dsh/docs/DETAIL.md', 'dsh/README.md', 'dsh-residue-observer/README.md']) {
    const flat = readDoc(doc).replace(/\s+/g, ' ');
    assert.match(flat, /does not fall (?:through|back)/i, `${doc} must state no fallback after captureLocal decides`);
    assert.match(flat, /delete (?:already )?captured residue|already captured residue is not deleted/i, `${doc} must state prior captures are not deleted`);
    assert.match(flat, /independent of (?:R1 )?capture|independent of capture/i, `${doc} must separate history from capture`);
  }
  const zhDetail = readDoc('dsh/docs/DETAIL.zh.md').replace(/\s+/g, ' ');
  assert.match(zhDetail, /不再回退到用户级归档/, 'DETAIL.zh must state no fallback after captureLocal decides');
  assert.match(zhDetail, /已捕获的残差不会被删除/, 'DETAIL.zh must state prior captures are not deleted');
  assert.match(zhDetail, /与 R1 捕获独立|独立于捕获/, 'DETAIL.zh must separate history from capture');
});
