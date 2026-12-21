import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  PUBLIC_DRAFT_FORMAT,
  PUBLIC_FORMAT,
  PublicObjectError,
  capturePublicObjectSnapshot,
  inspectPublicObject,
  listPublicDocuments,
  readPublicDocument,
  resolveRestaurantRoot,
} from '../src/restaurant/public-object.mjs';

const ARGUMENT_INVALID = 'PUBLIC_ARGUMENT_INVALID';
const MANIFEST_INVALID = 'PUBLIC_MANIFEST_INVALID';
const FORMAT_UNSUPPORTED = 'PUBLIC_FORMAT_UNSUPPORTED';
const PATH_INVALID = 'PUBLIC_PATH_INVALID';
const SYMLINK_REJECTED = 'PUBLIC_SYMLINK_REJECTED';
const SIZE_EXCEEDED = 'PUBLIC_SIZE_EXCEEDED';
const DUPLICATE_KEY = 'PUBLIC_DUPLICATE_KEY';
const FILE_MISSING = 'PUBLIC_FILE_MISSING';
const NOT_FOUND = 'PUBLIC_NOT_FOUND';

function makeTempDir(t, prefix = 'lv05-restaurant-public-') {
  const canonicalTmp = realpathSync.native(tmpdir());
  const dir = mkdtempSync(path.join(canonicalTmp, prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });
  return dir;
}

function makeProject(t) {
  const workspace = makeTempDir(t);
  const projectRoot = path.join(workspace, 'project');
  const root = path.join(projectRoot, '.restaurant');
  mkdirSync(root, { recursive: true });
  return { workspace, projectRoot, root };
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function writeAt(base, relativePosix, data) {
  const absolute = path.join(base, ...relativePosix.split('/'));
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, data);
  return absolute;
}

function writeManifest(root, manifest) {
  return writeAt(root, 'manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
}

function writeRawManifest(root, data) {
  writeFileSync(path.join(root, 'manifest.json'), data);
}

function baseDoc(overrides = {}) {
  return {
    key: 'guide',
    kind: 'note',
    title: 'Guide',
    version: 1,
    status: 'active',
    scopes: ['overview'],
    source: 'public-object-tests',
    path: 'docs/guide.md',
    summary: 'A concise guide summary.',
    ...overrides,
  };
}

function baseManifest(overrides = {}) {
  return {
    format: PUBLIC_FORMAT,
    project: 'demo-project',
    revision: 1,
    applies_to: { version: '1.0.0', commit: 'abc1234def' },
    entrypoint: 'docs/guide.md',
    documents: [baseDoc()],
    ...overrides,
  };
}

function manifestWith(documents, overrides = {}) {
  return baseManifest({
    entrypoint: documents[0]?.path ?? 'docs/guide.md',
    documents,
    ...overrides,
  });
}

function standardFixture(t, body = '# Guide\n\n## Start\n\nGuide body.\n') {
  const env = makeProject(t);
  writeAt(env.root, 'docs/guide.md', body);
  writeManifest(env.root, baseManifest());
  return env;
}

function expectError(fn, code, label = '') {
  let caught;
  assert.throws(
    fn,
    (error) => {
      caught = error;
      assert.ok(
        error instanceof PublicObjectError,
        `${label}: expected PublicObjectError, got ${error?.name ?? typeof error}: ${error?.message}`,
      );
      assert.equal(error.name, 'PublicObjectError', `${label}: error.name`);
      assert.equal(error.code, code, `${label}: error.code (${error.message})`);
      assert.ok(
        error.details !== null && typeof error.details === 'object',
        `${label}: error.details must be an object`,
      );
      return true;
    },
    label,
  );
  return caught;
}

function sorted(value) {
  return [...value].sort();
}

function snapshotTree(root) {
  const entries = [];
  function visit(directory, relativeDirectory) {
    for (const name of readdirSync(directory).sort()) {
      const absolute = path.join(directory, name);
      const relative = relativeDirectory ? `${relativeDirectory}/${name}` : name;
      const stats = lstatSync(absolute);
      if (stats.isSymbolicLink()) {
        entries.push({ path: relative, type: 'symlink', mtimeMs: stats.mtimeMs });
      } else if (stats.isDirectory()) {
        entries.push({ path: relative, type: 'directory', mtimeMs: stats.mtimeMs });
        visit(absolute, relative);
      } else if (stats.isFile()) {
        entries.push({
          path: relative,
          type: 'file',
          size: stats.size,
          mtimeMs: stats.mtimeMs,
          sha256: sha256(readFileSync(absolute)),
        });
      } else {
        entries.push({ path: relative, type: 'other', mtimeMs: stats.mtimeMs });
      }
    }
  }
  visit(root, '');
  return entries;
}

function createSymlinkOrSkip(t, target, linkPath, type) {
  try {
    symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL', 'UNKNOWN'].includes(error?.code)) {
      t.skip(`symlink creation is not permitted on this platform: ${error.code}`);
      return false;
    }
    throw error;
  }
}

test('PublicObjectError, constants and resolveRestaurantRoot match the stable contract', () => {
  assert.equal(PUBLIC_FORMAT, 'lavatory-public/1');
  assert.equal(PUBLIC_DRAFT_FORMAT, 'lavatory-public/1-draft');

  const error = new PublicObjectError('PUBLIC_EXAMPLE', 'example message', { field: 'x' });
  assert.ok(error instanceof Error);
  assert.ok(error instanceof PublicObjectError);
  assert.equal(error.name, 'PublicObjectError');
  assert.equal(error.code, 'PUBLIC_EXAMPLE');
  assert.equal(error.message, 'example message');
  assert.deepEqual(error.details, { field: 'x' });
  assert.deepEqual(new PublicObjectError('PUBLIC_EXAMPLE').details, {});

  const workspace = path.join(tmpdir(), 'lv05-resolve-workspace');
  const cwd = path.join(workspace, 'work');
  assert.equal(
    resolveRestaurantRoot({ cwd }),
    path.join(path.resolve(cwd), '.restaurant'),
  );
  assert.equal(
    resolveRestaurantRoot({ cwd, explicitRoot: 'custom/public' }),
    path.resolve(cwd, 'custom/public'),
  );
  const absoluteExplicit = path.join(workspace, 'elsewhere', 'restaurant');
  assert.equal(
    resolveRestaurantRoot({ cwd, explicitRoot: absoluteExplicit }),
    path.resolve(absoluteExplicit),
  );
  assert.equal(
    resolveRestaurantRoot(),
    path.join(path.resolve(process.cwd()), '.restaurant'),
  );

  expectError(() => resolveRestaurantRoot(null), ARGUMENT_INVALID, 'null options');
  expectError(() => resolveRestaurantRoot('bad'), ARGUMENT_INVALID, 'string options');
  expectError(() => resolveRestaurantRoot({ cwd: '' }), PATH_INVALID, 'empty cwd');
  expectError(() => resolveRestaurantRoot({ cwd: 42 }), PATH_INVALID, 'numeric cwd');
  expectError(
    () => resolveRestaurantRoot({ cwd, explicitRoot: '' }),
    PATH_INVALID,
    'empty explicit root',
  );
  expectError(
    () => resolveRestaurantRoot({ cwd, explicitRoot: 42 }),
    PATH_INVALID,
    'numeric explicit root',
  );
});

test('standard single-MENU object: exact shapes, headings, absence of body and no writes', (t) => {
  const env = makeProject(t);
  const body = [
    '# Guide',
    '',
    'INTRO_BODY_ONLY_SENTINEL',
    '',
    '## Start Here',
    '',
    'Read this first.',
    '',
    '```md',
    '## Fenced Heading Must Be Ignored',
    '```',
    '',
    '### Detail',
    '',
    'More detail.',
    '',
  ].join('\n');
  writeAt(env.root, 'MENU.md', body);
  writeManifest(
    env.root,
    baseManifest({
      entrypoint: 'MENU.md',
      documents: [baseDoc({ path: 'MENU.md', title: 'Guide', summary: 'The public guide.' })],
    }),
  );

  const before = snapshotTree(env.projectRoot);
  const inspected = inspectPublicObject({ root: env.root });
  const listed = listPublicDocuments({ root: env.root });
  const read = readPublicDocument({ root: env.root, key: 'guide' });
  const after = snapshotTree(env.projectRoot);
  assert.deepEqual(after, before, 'inspect/list/read must not mutate any file or directory');

  assert.deepEqual(sorted(Object.keys(inspected)), sorted([
    'ok',
    'root',
    'format',
    'mode',
    'project',
    'revision',
    'entrypoint',
    'applies_to',
    'documents',
    'warnings',
    'needs_review',
  ]));
  assert.equal(inspected.ok, true);
  assert.equal(inspected.root, realpathSync.native(env.root));
  assert.equal(inspected.format, PUBLIC_FORMAT);
  assert.equal(inspected.mode, 'standard');
  assert.equal(inspected.project, 'demo-project');
  assert.equal(inspected.revision, 1);
  assert.equal(inspected.entrypoint, 'MENU.md');
  assert.deepEqual(inspected.applies_to, { version: '1.0.0', commit: 'abc1234def' });
  assert.deepEqual(inspected.warnings, []);
  assert.equal(inspected.needs_review, true);

  assert.equal(inspected.documents.length, 1);
  const document = inspected.documents[0];
  assert.deepEqual(sorted(Object.keys(document)), sorted([
    'key',
    'kind',
    'title',
    'version',
    'status',
    'scopes',
    'source',
    'path',
    'summary',
    'evidence',
    'freshness',
    'review_status',
  ]));
  assert.equal(document.key, 'guide');
  assert.equal(document.path, 'MENU.md');
  assert.deepEqual(document.evidence, []);
  assert.deepEqual(document.freshness, { status: 'none', checks: [] });
  assert.equal(document.review_status, 'unverified');
  assert.equal(Object.hasOwn(document, 'body'), false);

  assert.deepEqual(sorted(Object.keys(listed)), sorted([
    'ok',
    'domain',
    'project',
    'revision',
    'total',
    'items',
    'archived_count',
    'archived_keys',
  ]));
  assert.equal(listed.ok, true);
  assert.equal(listed.domain, 'published');
  assert.equal(listed.project, 'demo-project');
  assert.equal(listed.revision, 1);
  assert.equal(listed.total, 1);
  assert.equal(listed.archived_count, 0);
  assert.deepEqual(listed.archived_keys, []);
  assert.equal(listed.items.length, 1);
  const item = listed.items[0];
  assert.deepEqual(sorted(Object.keys(item)), sorted([
    'key',
    'kind',
    'title',
    'version',
    'status',
    'scopes',
    'source',
    'path',
    'summary',
    'evidence',
    'freshness_status',
    'review_status',
    'headings',
  ]));
  assert.deepEqual(item.headings, ['Start Here', 'Detail']);
  assert.equal(item.freshness_status, 'none');
  assert.equal(item.review_status, 'unverified');
  assert.equal(Object.hasOwn(item, 'body'), false);
  assert.equal(JSON.stringify(listed).includes('INTRO_BODY_ONLY_SENTINEL'), false);
  assert.equal(JSON.stringify(listed).includes('Fenced Heading Must Be Ignored'), false);
  assert.equal(JSON.stringify(listed).includes('Read this first.'), false);

  assert.deepEqual(sorted(Object.keys(read)), sorted([
    'ok',
    'domain',
    'project',
    'revision',
    'doc',
    'freshness',
    'review_status',
  ]));
  assert.equal(read.ok, true);
  assert.equal(read.domain, 'published');
  assert.equal(read.project, 'demo-project');
  assert.equal(read.revision, 1);
  assert.deepEqual(read.freshness, { status: 'none', checks: [] });
  assert.equal(read.review_status, 'unverified');
  assert.deepEqual(sorted(Object.keys(read.doc)), sorted([
    'key',
    'kind',
    'title',
    'version',
    'status',
    'scopes',
    'source',
    'path',
    'summary',
    'evidence',
    'body',
  ]));
  assert.equal(read.doc.key, 'guide');
  assert.equal(read.doc.body, body);
  assert.equal(Object.hasOwn(read.doc, 'headings'), false);
  assert.equal(Object.hasOwn(read.doc, 'freshness'), false);
});

test('standard object with matching evidence is fresh/current and needs no review', (t) => {
  const env = makeProject(t);
  writeAt(env.root, 'docs/guide.md', '# Guide\n\n## Verified\n\nEvidence-backed body.\n');
  writeAt(env.projectRoot, 'docs/architecture.md', '# Architecture\n\nStable evidence.\n');
  writeAt(env.projectRoot, 'README.md', '# Project\n\nRead me.\n');
  const evidence = [
    {
      type: 'file',
      path: 'docs/architecture.md',
      sha256: sha256('# Architecture\n\nStable evidence.\n'),
    },
    { type: 'file', path: 'README.md', sha256: sha256('# Project\n\nRead me.\n') },
  ];
  writeManifest(env.root, manifestWith([baseDoc({ evidence })]));

  const inspected = inspectPublicObject({ root: env.root });
  const document = inspected.documents[0];
  assert.deepEqual(document.evidence, evidence);
  assert.deepEqual(document.freshness, {
    status: 'fresh',
    checks: [
      { type: 'file', ref: 'docs/architecture.md', status: 'fresh' },
      { type: 'file', ref: 'README.md', status: 'fresh' },
    ],
  });
  assert.equal(document.review_status, 'current');
  assert.equal(inspected.needs_review, false);
  assert.deepEqual(inspected.warnings, []);

  const listed = listPublicDocuments({ root: env.root });
  assert.equal(listed.items[0].freshness_status, 'fresh');
  assert.equal(listed.items[0].review_status, 'current');
  assert.deepEqual(listed.items[0].evidence, evidence);
  const read = readPublicDocument({ root: env.root, key: 'guide' });
  assert.equal(read.freshness.status, 'fresh');
  assert.equal(read.review_status, 'current');
  assert.equal(read.doc.body, '# Guide\n\n## Verified\n\nEvidence-backed body.\n');
});

test('changed or missing evidence becomes stale/pending_review and reads never write', (t) => {
  const env = makeProject(t);
  const docBody = '# Guide\n\n## Guide Section\n\nOriginal guide body.\n';
  const architecture = 'architecture-v1\n';
  const readme = 'readme-v1\n';
  writeAt(env.root, 'docs/guide.md', docBody);
  writeAt(env.projectRoot, 'docs/architecture.md', architecture);
  writeAt(env.projectRoot, 'README.md', readme);
  const evidence = [
    { type: 'file', path: 'docs/architecture.md', sha256: sha256(architecture) },
    { type: 'file', path: 'README.md', sha256: sha256(readme) },
  ];
  writeManifest(env.root, manifestWith([baseDoc({ evidence })]));
  assert.equal(inspectPublicObject({ root: env.root }).documents[0].freshness.status, 'fresh');

  writeAt(env.projectRoot, 'docs/architecture.md', 'architecture-v2-changed\n');
  const before = snapshotTree(env.projectRoot);
  const inspected = inspectPublicObject({ root: env.root });
  const document = inspected.documents[0];
  assert.equal(document.freshness.status, 'stale');
  assert.deepEqual(document.freshness.checks, [
    { type: 'file', ref: 'docs/architecture.md', status: 'stale', detail: 'changed' },
    { type: 'file', ref: 'README.md', status: 'fresh' },
  ]);
  assert.equal(document.review_status, 'pending_review');
  assert.equal(inspected.needs_review, true);
  assert.deepEqual(inspected.warnings, []);

  const listed = listPublicDocuments({ root: env.root });
  assert.equal(listed.items[0].freshness_status, 'stale');
  assert.equal(listed.items[0].review_status, 'pending_review');
  const read = readPublicDocument({ root: env.root, key: 'guide' });
  assert.equal(read.freshness.status, 'stale');
  assert.equal(read.review_status, 'pending_review');
  assert.equal(read.doc.body, docBody);
  const after = snapshotTree(env.projectRoot);
  assert.deepEqual(after, before, 'stale-evidence inspection must not repair or write files');

  rmSync(path.join(env.projectRoot, 'README.md'));
  const missing = inspectPublicObject({ root: env.root }).documents[0];
  assert.equal(missing.freshness.status, 'stale');
  assert.deepEqual(missing.freshness.checks, [
    { type: 'file', ref: 'docs/architecture.md', status: 'stale', detail: 'changed' },
    { type: 'file', ref: 'README.md', status: 'stale', detail: 'missing' },
  ]);
  assert.equal(missing.review_status, 'pending_review');
  listPublicDocuments({ root: env.root });
  readPublicDocument({ root: env.root, key: 'guide' });
  assert.equal(existsSync(path.join(env.projectRoot, 'README.md')), false);
});

test('an unreadable or non-regular evidence path yields unknown/pending_review without hiding the document', (t) => {
  const env = makeProject(t);
  writeAt(env.root, 'docs/guide.md', '# Guide\n\n## Still Readable\n\nBody.\n');
  mkdirSync(path.join(env.projectRoot, 'docs', 'facts'), { recursive: true });
  writeManifest(
    env.root,
    manifestWith([
      baseDoc({
        evidence: [
          {
            type: 'file',
            path: 'docs/facts',
            sha256: '0'.repeat(64),
          },
        ],
      }),
    ]),
  );

  const inspected = inspectPublicObject({ root: env.root });
  const document = inspected.documents[0];
  assert.equal(document.freshness.status, 'unknown');
  assert.deepEqual(document.freshness.checks, [
    { type: 'file', ref: 'docs/facts', status: 'unknown', detail: 'not_a_file' },
  ]);
  assert.equal(document.review_status, 'pending_review');
  assert.equal(inspected.needs_review, true);
  const read = readPublicDocument({ root: env.root, key: 'guide' });
  assert.equal(read.ok, true);
  assert.equal(read.freshness.status, 'unknown');
  assert.equal(read.review_status, 'pending_review');
  assert.equal(read.doc.body, '# Guide\n\n## Still Readable\n\nBody.\n');
  const listed = listPublicDocuments({ root: env.root });
  assert.equal(listed.items[0].freshness_status, 'unknown');
  assert.equal(listed.items[0].review_status, 'pending_review');
});

test('legacy draft manifest is read-only preview, warns, stays unverified and ignores extra draft files', (t) => {
  const env = makeProject(t);
  const menu = [
    '# Agent Lavatory 项目知识菜单',
    '',
    '## 按任务找入口',
    '- 架构入口',
    '',
    '### 只读不应迁移',
    '草稿正文。',
    '',
  ].join('\n');
  writeAt(env.root, 'MENU.md', menu);
  writeAt(env.root, 'unreferenced/extra.txt', 'draft-time extra file');
  const manifest = {
    format: PUBLIC_DRAFT_FORMAT,
    project: 'agent-lavatory',
    revision: 1,
    applies_to: { version: '0.1.1', commit: 'b15b379' },
    entrypoint: 'MENU.md',
    documents: [
      {
        key: 'project-menu',
        kind: 'note',
        title: 'Agent Lavatory 项目知识菜单',
        version: 1,
        status: 'active',
        scopes: ['overview', 'architecture'],
        source: 'maintainer-draft',
        path: 'MENU.md',
        summary: 'Agent Lavatory 项目知识菜单的维护者草稿，概览项目定位与核心架构的静态阅读入口。',
      },
    ],
  };
  writeManifest(env.root, manifest);

  const inspected = inspectPublicObject({ root: env.root });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.format, PUBLIC_DRAFT_FORMAT);
  assert.equal(inspected.mode, 'draft');
  assert.equal(inspected.project, 'agent-lavatory');
  assert.equal(inspected.revision, 1);
  assert.equal(inspected.entrypoint, 'MENU.md');
  assert.equal(inspected.warnings.length, 1);
  assert.equal(inspected.warnings[0].code, 'PUBLIC_LEGACY_DRAFT');
  assert.equal(typeof inspected.warnings[0].message, 'string');
  assert.ok(inspected.warnings[0].message.length > 0);
  assert.equal(inspected.needs_review, true);
  const document = inspected.documents[0];
  assert.deepEqual(document.evidence, []);
  assert.deepEqual(document.freshness, { status: 'none', checks: [] });
  assert.equal(document.review_status, 'unverified');

  const listed = listPublicDocuments({ root: env.root });
  assert.equal(listed.domain, 'published');
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].key, 'project-menu');
  assert.equal(listed.items[0].freshness_status, 'none');
  assert.equal(listed.items[0].review_status, 'unverified');
  assert.deepEqual(listed.items[0].headings, ['按任务找入口', '只读不应迁移']);
  assert.equal(listed.archived_count, 0);

  const read = readPublicDocument({ root: env.root, key: 'project-menu' });
  assert.equal(read.ok, true);
  assert.equal(read.domain, 'published');
  assert.equal(read.doc.body, menu);
  assert.equal(read.freshness.status, 'none');
  assert.equal(read.review_status, 'unverified');

  const captured = capturePublicObjectSnapshot(env.root);
  assert.deepEqual(captured.inspection, inspected);
  assert.equal(captured.inspection.mode, 'draft');
  assert.equal(captured.inspection.format, PUBLIC_DRAFT_FORMAT);
  assert.equal(captured.inspection.warnings[0].code, 'PUBLIC_LEGACY_DRAFT');
  assert.equal(captured.documents.length, 1);
  assert.equal(captured.documents[0].key, 'project-menu');
  assert.equal(captured.documents[0].path, 'MENU.md');
  assert.equal(captured.documents[0].body, menu);
  assert.equal(Buffer.compare(captured.documents[0].bytes, Buffer.from(menu, 'utf8')), 0);

  const withUnknownField = structuredClone(manifest);
  withUnknownField.approved = true;
  writeManifest(env.root, withUnknownField);
  expectError(() => inspectPublicObject({ root: env.root }), MANIFEST_INVALID, 'draft unknown field');

  const promoted = structuredClone(manifest);
  promoted.format = PUBLIC_FORMAT;
  writeManifest(env.root, promoted);
  const strictFailure = expectError(
    () => inspectPublicObject({ root: env.root }),
    MANIFEST_INVALID,
    'draft contents are not accepted as standard while extra files exist',
  );
  assert.equal(strictFailure.details.reason, 'unexpected_entry');
});

test('list filters, sorts, paginates and accounts for archived state separately', (t) => {
  const env = makeProject(t);
  const documents = [
    baseDoc({
      key: 'alpha',
      title: 'Alpha Manual',
      kind: 'note',
      scopes: ['overview'],
      path: 'docs/alpha.md',
      summary: 'SUMMARY_NEEDLE_ALPHA',
    }),
    baseDoc({
      key: 'bravo',
      title: 'TITLE_NEEDLE_BRAVO',
      kind: 'decision',
      scopes: ['design'],
      path: 'docs/bravo.md',
      summary: 'Bravo summary',
    }),
    baseDoc({
      key: 'charlie',
      title: 'Third Entry',
      kind: 'decision',
      scopes: ['design', 'overview'],
      path: 'docs/charlie.md',
      summary: 'Third summary',
    }),
    baseDoc({
      key: 'delta',
      title: 'Fourth Entry',
      kind: 'report',
      scopes: ['operations'],
      path: 'docs/delta.md',
      summary: 'Fourth summary',
    }),
    baseDoc({
      key: 'echo',
      title: 'Echo Superseded',
      kind: 'note',
      scopes: ['overview'],
      path: 'docs/echo.md',
      summary: 'Echo summary',
      status: 'superseded',
    }),
    baseDoc({
      key: 'foxtrot',
      title: 'Foxtrot Archived',
      kind: 'note',
      scopes: ['archive'],
      path: 'docs/foxtrot.md',
      summary: 'Foxtrot summary',
      status: 'archived',
    }),
    baseDoc({
      key: 'golf',
      title: 'Golf Archived',
      kind: 'report',
      scopes: ['archive'],
      path: 'docs/golf.md',
      summary: 'Golf summary',
      status: 'archived',
    }),
  ];
  writeAt(env.root, 'docs/alpha.md', '# Alpha\n\n## Alpha Section\n\nAlpha body.\n');
  writeAt(env.root, 'docs/bravo.md', '# Bravo\n\nBravo body.\n');
  writeAt(env.root, 'docs/charlie.md', '# Charlie\n\nCharlie body.\n');
  writeAt(env.root, 'docs/delta.md', '# Delta\n\nBODY_NEEDLE_DELTA\n');
  writeAt(env.root, 'docs/echo.md', '# Echo\n\nEcho body.\n');
  writeAt(env.root, 'docs/foxtrot.md', '# Foxtrot\n\nFoxtrot body.\n');
  writeAt(env.root, 'docs/golf.md', '# Golf\n\nGolf body.\n');
  writeManifest(env.root, manifestWith(documents));

  const all = listPublicDocuments({ root: env.root });
  assert.deepEqual(all.items.map((item) => item.key), ['alpha', 'bravo', 'charlie', 'delta']);
  assert.equal(all.total, 4);
  assert.equal(all.archived_count, 2);
  assert.deepEqual(all.archived_keys, ['foxtrot', 'golf']);
  for (const item of all.items) {
    assert.equal(item.status, 'active');
    assert.equal(Object.hasOwn(item, 'body'), false);
    assert.equal(Array.isArray(item.headings), true);
  }
  assert.deepEqual(all.items.find((item) => item.key === 'alpha').headings, ['Alpha Section']);
  assert.equal(JSON.stringify(all).includes('BODY_NEEDLE_DELTA'), false, 'body must not leak into list items');
  assert.equal(JSON.stringify(all).includes('SUMMARY_NEEDLE_ALPHA'), true, 'manifest summary is metadata');

  const cases = [
    ['SUMMARY_NEEDLE_ALPHA', ['alpha']],
    ['title_needle_bravo', ['bravo']],
    ['CHARLIE', ['charlie']],
    ['body_needle_delta', ['delta']],
    ['NEEDLE', ['alpha', 'bravo', 'delta']],
    ['does-not-exist', []],
  ];
  for (const [query, expectedKeys] of cases) {
    const listed = listPublicDocuments({ root: env.root, query });
    assert.deepEqual(listed.items.map((item) => item.key), expectedKeys, `query ${query}`);
    assert.equal(listed.total, expectedKeys.length, `query total ${query}`);
    assert.equal(listed.archived_count, 2, `archived count stays project-wide for query ${query}`);
    assert.deepEqual(listed.archived_keys, ['foxtrot', 'golf']);
  }

  const byKind = listPublicDocuments({ root: env.root, kind: 'decision' });
  assert.deepEqual(byKind.items.map((item) => item.key), ['bravo', 'charlie']);
  assert.equal(byKind.total, 2);
  assert.equal(byKind.archived_count, 2);
  const byScope = listPublicDocuments({ root: env.root, scope: 'overview' });
  assert.deepEqual(byScope.items.map((item) => item.key), ['alpha', 'charlie']);
  assert.equal(byScope.total, 2);
  const combined = listPublicDocuments({
    root: env.root,
    kind: 'decision',
    scope: 'overview',
  });
  assert.deepEqual(combined.items.map((item) => item.key), ['charlie']);
  assert.equal(combined.total, 1);

  const paged = listPublicDocuments({ root: env.root, query: 'needle', limit: 1, offset: 1 });
  assert.equal(paged.total, 3);
  assert.deepEqual(paged.items.map((item) => item.key), ['bravo']);
  const beyond = listPublicDocuments({ root: env.root, offset: 99 });
  assert.equal(beyond.total, 4);
  assert.deepEqual(beyond.items, []);
  assert.equal(beyond.archived_count, 2);

  for (const key of ['echo', 'foxtrot', 'golf', 'never-declared']) {
    expectError(
      () => readPublicDocument({ root: env.root, key }),
      NOT_FOUND,
      `read must treat ${key} as not found`,
    );
  }
  const caseSensitive = expectError(
    () => readPublicDocument({ root: env.root, key: 'ALPHA' }),
    NOT_FOUND,
    'read keys are exact',
  );
  assert.equal(caseSensitive.details.key, 'ALPHA');
});

test('list default limit is 20 and query/filter/limit/offset misuse throws PublicObjectError', (t) => {
  const env = makeProject(t);
  const documents = [];
  for (let index = 1; index <= 25; index += 1) {
    const suffix = String(index).padStart(2, '0');
    const relative = `docs/doc-${suffix}.md`;
    documents.push(
      baseDoc({
        key: `doc-${suffix}`,
        title: `Document ${suffix}`,
        path: relative,
        summary: `Summary ${suffix}`,
      }),
    );
    writeAt(env.root, relative, `# Document ${suffix}\n\nBody ${suffix}.\n`);
  }
  writeManifest(env.root, manifestWith(documents));

  const defaults = listPublicDocuments({ root: env.root });
  assert.equal(defaults.total, 25);
  assert.equal(defaults.items.length, 20);
  assert.equal(defaults.items[0].key, 'doc-01');
  assert.equal(defaults.items[19].key, 'doc-20');
  assert.equal(defaults.archived_count, 0);
  assert.deepEqual(defaults.archived_keys, []);

  const maximum = listPublicDocuments({ root: env.root, limit: 100 });
  assert.equal(maximum.items.length, 25);
  assert.equal(maximum.items[24].key, 'doc-25');
  const lastPage = listPublicDocuments({ root: env.root, limit: 5, offset: 23 });
  assert.equal(lastPage.total, 25);
  assert.deepEqual(lastPage.items.map((item) => item.key), ['doc-24', 'doc-25']);

  const invalidCalls = [
    ['query number', { query: 7 }],
    ['query null', { query: null }],
    ['unknown kind', { kind: 'bogus' }],
    ['non-string kind', { kind: 3 }],
    ['invalid scope', { scope: 'Bad Scope' }],
    ['empty scope', { scope: '' }],
    ['limit zero', { limit: 0 }],
    ['limit negative', { limit: -1 }],
    ['limit 101', { limit: 101 }],
    ['fractional limit', { limit: 1.5 }],
    ['string limit', { limit: '20' }],
    ['negative offset', { offset: -1 }],
    ['fractional offset', { offset: 0.5 }],
    ['string offset', { offset: '0' }],
  ];
  for (const [label, extra] of invalidCalls) {
    expectError(
      () => listPublicDocuments({ root: env.root, ...extra }),
      ARGUMENT_INVALID,
      label,
    );
  }
  expectError(() => listPublicDocuments(null), ARGUMENT_INVALID, 'null list options');
  expectError(() => listPublicDocuments('bad'), ARGUMENT_INVALID, 'string list options');
  expectError(() => inspectPublicObject(null), ARGUMENT_INVALID, 'null inspect options');
  expectError(() => readPublicDocument(null), ARGUMENT_INVALID, 'null read options');
  expectError(() => readPublicDocument({ root: env.root }), NOT_FOUND, 'missing read key');
  expectError(
    () => readPublicDocument({ root: env.root, key: 42 }),
    NOT_FOUND,
    'non-string read key',
  );
});

test('manifest schema whitelist, field types, scopes and URL validation use documented codes', (t) => {
  const env = standardFixture(t);
  const cases = [
    ['missing format', (m) => delete m.format, MANIFEST_INVALID],
    ['non-string format', (m) => { m.format = 1; }, MANIFEST_INVALID],
    ['unsupported format', (m) => { m.format = 'lavatory-public/2'; }, FORMAT_UNSUPPORTED],
    ['near-miss draft format', (m) => { m.format = 'lavatory-public/1-draft-extra'; }, FORMAT_UNSUPPORTED],
    ['unknown top-level field', (m) => { m.extra = true; }, MANIFEST_INVALID],
    ['invalid project characters', (m) => { m.project = 'Bad Project'; }, MANIFEST_INVALID],
    ['non-string project', (m) => { m.project = 7; }, MANIFEST_INVALID],
    ['zero revision', (m) => { m.revision = 0; }, MANIFEST_INVALID],
    ['fractional revision', (m) => { m.revision = 1.5; }, MANIFEST_INVALID],
    ['string revision', (m) => { m.revision = '1'; }, MANIFEST_INVALID],
    ['missing applies_to', (m) => delete m.applies_to, MANIFEST_INVALID],
    ['applies_to is array', (m) => { m.applies_to = []; }, MANIFEST_INVALID],
    ['empty applies_to.version', (m) => { m.applies_to.version = ''; }, MANIFEST_INVALID],
    ['numeric applies_to.commit', (m) => { m.applies_to.commit = 5; }, MANIFEST_INVALID],
    ['unknown applies_to field', (m) => { m.applies_to.branch = 'main'; }, MANIFEST_INVALID],
    ['entrypoint is not a declared path', (m) => { m.entrypoint = 'docs/other.md'; }, MANIFEST_INVALID],
    ['non-string entrypoint', (m) => { m.entrypoint = 42; }, MANIFEST_INVALID],
    ['documents is empty', (m) => { m.documents = []; }, MANIFEST_INVALID],
    ['documents is not an array', (m) => { m.documents = {}; }, MANIFEST_INVALID],
    ['document is null', (m) => { m.documents = [null]; }, MANIFEST_INVALID],
    ['unknown document field', (m) => { m.documents[0].body = 'hidden'; }, MANIFEST_INVALID],
    ['missing document field', (m) => delete m.documents[0].summary, MANIFEST_INVALID],
    ['invalid key', (m) => { m.documents[0].key = 'Bad Key'; }, MANIFEST_INVALID],
    ['empty key', (m) => { m.documents[0].key = ''; }, MANIFEST_INVALID],
    ['invalid kind', (m) => { m.documents[0].kind = 'memo'; }, MANIFEST_INVALID],
    ['empty title', (m) => { m.documents[0].title = ''; }, MANIFEST_INVALID],
    ['non-string title', (m) => { m.documents[0].title = 5; }, MANIFEST_INVALID],
    ['zero document version', (m) => { m.documents[0].version = 0; }, MANIFEST_INVALID],
    ['string document version', (m) => { m.documents[0].version = '1'; }, MANIFEST_INVALID],
    ['invalid status', (m) => { m.documents[0].status = 'draft'; }, MANIFEST_INVALID],
    ['scopes is not an array', (m) => { m.documents[0].scopes = 'overview'; }, MANIFEST_INVALID],
    ['duplicate scopes', (m) => { m.documents[0].scopes = ['overview', 'overview']; }, MANIFEST_INVALID],
    ['bad scope value', (m) => { m.documents[0].scopes = ['Bad Scope']; }, MANIFEST_INVALID],
    ['numeric scope', (m) => { m.documents[0].scopes = [3]; }, MANIFEST_INVALID],
    [
      'too many scopes',
      (m) => {
        m.documents[0].scopes = Array.from({ length: 13 }, (_, index) => `scope-${index}`);
      },
      MANIFEST_INVALID,
    ],
    ['empty source', (m) => { m.documents[0].source = ''; }, MANIFEST_INVALID],
    ['numeric source', (m) => { m.documents[0].source = 12; }, MANIFEST_INVALID],
    ['empty summary', (m) => { m.documents[0].summary = ''; }, MANIFEST_INVALID],
    ['summary 501 characters', (m) => { m.documents[0].summary = 's'.repeat(501); }, MANIFEST_INVALID],
    ['numeric summary', (m) => { m.documents[0].summary = 42; }, MANIFEST_INVALID],
    ['evidence is not an array', (m) => { m.documents[0].evidence = {}; }, MANIFEST_INVALID],
    [
      'too many evidence entries',
      (m) => {
        m.documents[0].evidence = Array.from({ length: 17 }, () => ({
          type: 'file',
          path: 'docs/guide.md',
          sha256: '0'.repeat(64),
        }));
      },
      MANIFEST_INVALID,
    ],
    ['evidence item is a string', (m) => { m.documents[0].evidence = ['x']; }, MANIFEST_INVALID],
    [
      'unknown evidence field',
      (m) => {
        m.documents[0].evidence = [
          { type: 'file', path: 'docs/guide.md', sha256: '0'.repeat(64), extra: true },
        ];
      },
      MANIFEST_INVALID,
    ],
    [
      'unsupported evidence type',
      (m) => {
        m.documents[0].evidence = [
          { type: 'commit', path: 'docs/guide.md', sha256: '0'.repeat(64) },
        ];
      },
      MANIFEST_INVALID,
    ],
    [
      'short evidence sha256',
      (m) => {
        m.documents[0].evidence = [{ type: 'file', path: 'docs/guide.md', sha256: 'abc' }];
      },
      MANIFEST_INVALID,
    ],
    [
      'uppercase evidence sha256',
      (m) => {
        m.documents[0].evidence = [
          { type: 'file', path: 'docs/guide.md', sha256: 'A'.repeat(64) },
        ];
      },
      MANIFEST_INVALID,
    ],
    [
      'numeric evidence path',
      (m) => {
        m.documents[0].evidence = [{ type: 'file', path: 5, sha256: '0'.repeat(64) }];
      },
      MANIFEST_INVALID,
    ],
    ['official_tool is a string', (m) => { m.official_tool = 'https://example.invalid'; }, MANIFEST_INVALID],
    [
      'official_tool ftp URL',
      (m) => { m.official_tool = { name: 'Docs', url: 'ftp://example.invalid/docs' }; },
      MANIFEST_INVALID,
    ],
    [
      'official_tool javascript URL',
      (m) => { m.official_tool = { name: 'Docs', url: 'javascript:alert(1)' }; },
      MANIFEST_INVALID,
    ],
    [
      'official_tool relative URL',
      (m) => { m.official_tool = { name: 'Docs', url: '/docs' }; },
      MANIFEST_INVALID,
    ],
    [
      'unknown official_tool field',
      (m) => {
        m.official_tool = { name: 'Docs', url: 'https://example.invalid', extra: true };
      },
      MANIFEST_INVALID,
    ],
    [
      'official_tool missing name',
      (m) => { m.official_tool = { url: 'https://example.invalid' }; },
      MANIFEST_INVALID,
    ],
  ];

  for (const [label, mutate, expectedCode] of cases) {
    const manifest = baseManifest();
    mutate(manifest);
    writeManifest(env.root, manifest);
    expectError(
      () => inspectPublicObject({ root: env.root }),
      expectedCode,
      `schema case: ${label}`,
    );
  }

  const tooManyDocuments = Array.from({ length: 101 }, (_, index) =>
    baseDoc({ key: `doc-${index}`, path: `docs/doc-${index}.md` }),
  );
  writeManifest(env.root, manifestWith(tooManyDocuments));
  expectError(
    () => inspectPublicObject({ root: env.root }),
    MANIFEST_INVALID,
    'more than 100 documents',
  );
});

test('duplicate document keys and duplicate JSON object members raise PUBLIC_DUPLICATE_KEY', (t) => {
  const env = standardFixture(t);
  writeManifest(
    env.root,
    manifestWith([baseDoc(), baseDoc({ title: 'Second copy of the same key' })]),
  );
  const documentDuplicate = expectError(
    () => inspectPublicObject({ root: env.root }),
    DUPLICATE_KEY,
    'duplicate document key',
  );
  assert.equal(documentDuplicate.details.key, 'guide');
  assert.equal(documentDuplicate.details.reason, 'duplicate_document_key');

  writeManifest(env.root, baseManifest());
  const original = readFileSync(path.join(env.root, 'manifest.json'), 'utf8');
  const duplicateMember = original.replace(
    '"project": "demo-project",',
    '"project": "demo-project",\n  "project": "hidden-second-project",',
  );
  assert.notEqual(duplicateMember, original);
  writeRawManifest(env.root, duplicateMember);
  const jsonDuplicate = expectError(
    () => inspectPublicObject({ root: env.root }),
    DUPLICATE_KEY,
    'duplicate JSON member',
  );
  assert.equal(jsonDuplicate.details.reason, 'duplicate_json_key');
  assert.equal(jsonDuplicate.details.key, 'project');
});

test('missing root, manifest and declared documents raise PUBLIC_FILE_MISSING', (t) => {
  const env = standardFixture(t);
  const missingRoot = path.join(env.workspace, 'does-not-exist', '.restaurant');
  expectError(() => inspectPublicObject({ root: missingRoot }), FILE_MISSING, 'missing root inspect');
  expectError(
    () => listPublicDocuments({ root: missingRoot }),
    FILE_MISSING,
    'missing root list',
  );
  expectError(
    () => readPublicDocument({ root: missingRoot, key: 'guide' }),
    FILE_MISSING,
    'missing root read',
  );

  const emptyRestaurant = path.join(env.workspace, 'empty-project', '.restaurant');
  mkdirSync(emptyRestaurant, { recursive: true });
  expectError(
    () => inspectPublicObject({ root: emptyRestaurant }),
    FILE_MISSING,
    'existing root without manifest',
  );
  const fileRoot = writeAt(env.workspace, 'not-a-directory.txt', 'x');
  expectError(() => inspectPublicObject({ root: fileRoot }), PATH_INVALID, 'root is a file');
  expectError(() => inspectPublicObject({}), PATH_INVALID, 'missing root argument');
  expectError(() => inspectPublicObject({ root: 42 }), PATH_INVALID, 'numeric root argument');

  writeManifest(env.root, manifestWith([baseDoc({ path: 'docs/missing.md' })]));
  expectError(
    () => inspectPublicObject({ root: env.root }),
    FILE_MISSING,
    'declared document file missing',
  );
  expectError(
    () => readPublicDocument({ root: env.root, key: 'guide' }),
    FILE_MISSING,
    'missing declared document through read',
  );

  writeManifest(env.root, baseManifest());
  rmSync(path.join(env.root, 'manifest.json'));
  expectError(() => inspectPublicObject({ root: env.root }), FILE_MISSING, 'manifest removed');
});

test('malformed JSON, BOM and invalid UTF-8 in manifest or document are rejected', (t) => {
  const env = standardFixture(t);

  writeRawManifest(env.root, '{"format":');
  expectError(() => inspectPublicObject({ root: env.root }), MANIFEST_INVALID, 'truncated JSON');
  writeRawManifest(env.root, '[]');
  expectError(() => inspectPublicObject({ root: env.root }), MANIFEST_INVALID, 'JSON array root');
  writeRawManifest(env.root, 'null');
  expectError(() => inspectPublicObject({ root: env.root }), MANIFEST_INVALID, 'JSON null root');
  writeRawManifest(env.root, `${JSON.stringify(baseManifest())} trailing`);
  expectError(() => inspectPublicObject({ root: env.root }), MANIFEST_INVALID, 'trailing JSON data');

  const manifestText = JSON.stringify(baseManifest());
  const bomManifest = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(manifestText, 'utf8'),
  ]);
  writeRawManifest(env.root, bomManifest);
  const bomFailure = expectError(
    () => inspectPublicObject({ root: env.root }),
    MANIFEST_INVALID,
    'BOM in manifest',
  );
  assert.equal(bomFailure.details.reason, 'utf8_bom');
  writeRawManifest(env.root, Buffer.from([0x7b, 0xff, 0x7d]));
  const utf8Failure = expectError(
    () => inspectPublicObject({ root: env.root }),
    MANIFEST_INVALID,
    'invalid UTF-8 in manifest',
  );
  assert.equal(utf8Failure.details.reason, 'invalid_utf8');

  writeManifest(env.root, baseManifest());
  const docPath = path.join(env.root, 'docs', 'guide.md');
  writeFileSync(
    docPath,
    Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('# Guide\n', 'utf8'),
    ]),
  );
  const documentBom = expectError(
    () => inspectPublicObject({ root: env.root }),
    MANIFEST_INVALID,
    'BOM in document',
  );
  assert.equal(documentBom.details.reason, 'utf8_bom');
  writeFileSync(docPath, Buffer.from([0x23, 0x20, 0xff, 0x0a]));
  const documentUtf8 = expectError(
    () => inspectPublicObject({ root: env.root }),
    MANIFEST_INVALID,
    'invalid UTF-8 in document',
  );
  assert.equal(documentUtf8.details.reason, 'invalid_utf8');
});

test('unsafe, absolute, reserved, overlong and sensitive paths raise PUBLIC_PATH_INVALID', (t) => {
  const env = standardFixture(t);
  const invalidPaths = [
    ['empty path', ''],
    ['absolute POSIX path', '/etc/passwd.md'],
    ['absolute drive path', 'C:/outside.md'],
    ['drive-relative path', 'C:outside.md'],
    ['backslash UNC path', '\\\\server\\share\\outside.md'],
    ['backslash separator', 'docs\\guide.md'],
    ['leading dot segment', './docs/guide.md'],
    ['parent traversal', 'docs/../guide.md'],
    ['empty segment', 'docs//guide.md'],
    ['trailing slash', 'docs/guide.md/'],
    ['single dot', '.'],
    ['double dot', '..'],
    ['trailing dot', 'docs/guide.'],
    ['trailing space', 'docs/guide '],
    ['reserved AUX filename', 'docs/aux.md'],
    ['reserved CON filename', 'CON.md'],
    ['reserved COM1 filename', 'docs/COM1.md'],
    ['NUL control character', 'docs/guide\u0000.md'],
    ['newline control character', 'docs/guide\n.md'],
    ['over 200 characters', `docs/${'a'.repeat(201)}.md`],
    ['colon alternate stream', 'docs/guide.md:secret'],
    ['private store segment', '.lavatory/private.md'],
    ['git metadata segment', '.git/config.md'],
    ['dotenv file', 'docs/.env'],
    ['dotenv variant', 'docs/.env.local'],
    ['ssh directory', '.ssh/id.md'],
    ['aws directory', '.aws/credentials.md'],
    ['node_modules directory', 'node_modules/pkg/readme.md'],
    ['logs directory', 'logs/debug.md'],
    ['singular log directory', 'log/debug.md'],
    ['log file suffix', 'trace.log'],
    ['database suffix', 'data/secret.db'],
    ['sqlite suffix', 'data/secret.sqlite'],
    ['key suffix', 'keys/private.key'],
    ['pem suffix', 'certs/server.pem'],
  ];

  for (const [label, invalidPath] of invalidPaths) {
    const manifest = baseManifest();
    manifest.entrypoint = invalidPath;
    manifest.documents[0].path = invalidPath;
    writeManifest(env.root, manifest);
    expectError(
      () => inspectPublicObject({ root: env.root }),
      PATH_INVALID,
      `path case: ${label}`,
    );
  }

  for (const invalidPath of ['', '../outside.md', '/abs.md', '.env', '.git/config.md', 'docs/x\\y.md']) {
    const manifest = baseManifest();
    manifest.documents[0].evidence = [
      { type: 'file', path: invalidPath, sha256: '0'.repeat(64) },
    ];
    writeManifest(env.root, manifest);
    expectError(
      () => inspectPublicObject({ root: env.root }),
      PATH_INVALID,
      `evidence path case: ${JSON.stringify(invalidPath)}`,
    );
  }
});

test('manifest and document size limits are enforced before reading content', (t) => {
  const env = standardFixture(t);
  const manifestBytes = Buffer.byteLength(JSON.stringify(baseManifest(), null, 2));
  assert.ok(manifestBytes < 256 * 1024);
  writeRawManifest(env.root, `${JSON.stringify(baseManifest(), null, 2)}${' '.repeat(256 * 1024 - manifestBytes)}`);
  const atLimit = inspectPublicObject({ root: env.root });
  assert.equal(atLimit.ok, true);
  const capturedManifestAtLimit = capturePublicObjectSnapshot(env.root);
  assert.equal(capturedManifestAtLimit.manifest.size, 256 * 1024);
  assert.deepEqual(capturedManifestAtLimit.inspection, atLimit);

  writeRawManifest(env.root, `${JSON.stringify(baseManifest(), null, 2)}${' '.repeat(256 * 1024 - manifestBytes + 1)}`);
  expectError(
    () => inspectPublicObject({ root: env.root }),
    SIZE_EXCEEDED,
    'manifest 256 KiB + 1 byte',
  );
  expectError(
    () => capturePublicObjectSnapshot(env.root),
    SIZE_EXCEEDED,
    'snapshot manifest 256 KiB + 1 byte',
  );

  writeManifest(env.root, baseManifest());
  const docPath = path.join(env.root, 'docs', 'guide.md');
  writeFileSync(docPath, Buffer.alloc(1024 * 1024, 0x61));
  const documentAtLimit = inspectPublicObject({ root: env.root });
  assert.equal(documentAtLimit.ok, true);
  const readAtLimit = readPublicDocument({ root: env.root, key: 'guide' });
  assert.equal(readAtLimit.doc.body.length, 1024 * 1024);
  const capturedDocumentAtLimit = capturePublicObjectSnapshot(env.root);
  assert.equal(capturedDocumentAtLimit.documents[0].size, 1024 * 1024);
  assert.equal(capturedDocumentAtLimit.documents[0].body.length, 1024 * 1024);
  assert.equal(capturedDocumentAtLimit.documents[0].sha256, sha256(capturedDocumentAtLimit.documents[0].bytes));

  writeFileSync(docPath, Buffer.alloc(1024 * 1024 + 1, 0x61));
  expectError(() => inspectPublicObject({ root: env.root }), SIZE_EXCEEDED, 'document 1 MiB + 1 byte');
  expectError(() => listPublicDocuments({ root: env.root }), SIZE_EXCEEDED, 'oversized list document');
  expectError(
    () => readPublicDocument({ root: env.root, key: 'guide' }),
    SIZE_EXCEEDED,
    'oversized read document',
  );
  expectError(
    () => capturePublicObjectSnapshot(env.root),
    SIZE_EXCEEDED,
    'snapshot oversized document',
  );
});

test('symlinked document escaping the public root raises PUBLIC_SYMLINK_REJECTED', (t) => {
  const env = makeProject(t);
  const outsideDirectory = path.join(env.workspace, 'outside');
  mkdirSync(outsideDirectory, { recursive: true });
  const outsideFile = path.join(outsideDirectory, 'secret.md');
  writeFileSync(outsideFile, '# Outside secret\n\nMust never be exposed.\n');
  writeAt(env.root, 'docs/guide.md', '# Guide\n');
  const linkPath = path.join(env.root, 'docs', 'leak.md');
  if (!createSymlinkOrSkip(t, outsideFile, linkPath, 'file')) return;
  writeManifest(env.root, manifestWith([baseDoc({ path: 'docs/leak.md' })]));

  const inspectFailure = expectError(
    () => inspectPublicObject({ root: env.root }),
    SYMLINK_REJECTED,
    'escaping symlink inspect',
  );
  assert.equal(inspectFailure.details.path, 'docs/leak.md');
  expectError(
    () => listPublicDocuments({ root: env.root }),
    SYMLINK_REJECTED,
    'escaping symlink list',
  );
  expectError(
    () => readPublicDocument({ root: env.root, key: 'guide' }),
    SYMLINK_REJECTED,
    'escaping symlink read',
  );
});

test('internal file symlinks are rejected even without escaping the root', (t) => {
  const env = makeProject(t);
  writeAt(env.root, 'docs/real.md', '# Real\n');
  const internalLink = path.join(env.root, 'docs', 'link.md');
  if (!createSymlinkOrSkip(t, path.join(env.root, 'docs', 'real.md'), internalLink, 'file')) return;
  writeManifest(env.root, manifestWith([baseDoc({ path: 'docs/link.md' })]));
  expectError(
    () => inspectPublicObject({ root: env.root }),
    SYMLINK_REJECTED,
    'internal symlink is rejected even without escape',
  );
});

test('directory junctions/symlinks escaping the root are rejected', (t) => {
  const env = makeProject(t);
  const outsideDirectory = path.join(env.workspace, 'outside-directory');
  mkdirSync(outsideDirectory, { recursive: true });
  writeFileSync(path.join(outsideDirectory, 'secret.md'), '# Outside directory secret\n');
  writeAt(env.root, 'docs/real.md', '# Real\n');
  const linkedDirectory = path.join(env.root, 'docs', 'linked');
  if (
    !createSymlinkOrSkip(
      t,
      outsideDirectory,
      linkedDirectory,
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  ) {
    return;
  }
  writeManifest(env.root, manifestWith([baseDoc({ path: 'docs/linked/secret.md' })]));
  const junctionFailure = expectError(
    () => inspectPublicObject({ root: env.root }),
    SYMLINK_REJECTED,
    'directory junction escape',
  );
  assert.equal(junctionFailure.details.path, 'docs/linked/secret.md');
});

test('a real directory junction/symlink supplied as the restaurant root is rejected without following it', (t) => {
  const target = standardFixture(t, '# Target restaurant\n\n## Only Here\n\nTarget workspace body.\n');
  const linkParent = makeTempDir(t);
  const linkedRoot = path.join(linkParent, '.restaurant');
  if (
    !createSymlinkOrSkip(
      t,
      target.root,
      linkedRoot,
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  ) {
    return;
  }
  assert.equal(lstatSync(linkedRoot).isSymbolicLink(), true);

  // The real target is valid; only consuming it through the linked root fails.
  assert.equal(inspectPublicObject({ root: target.root }).ok, true);
  assert.equal(readPublicDocument({ root: target.root, key: 'guide' }).ok, true);
  const rootFailure = expectError(
    () => inspectPublicObject({ root: linkedRoot }),
    SYMLINK_REJECTED,
    'linked restaurant root inspect',
  );
  assert.equal(rootFailure.details.reason, 'root_link');
  assert.equal(rootFailure.details.path, path.resolve(linkedRoot));
  assert.equal(rootFailure.details.component, path.resolve(linkedRoot));
  expectError(
    () => listPublicDocuments({ root: linkedRoot }),
    SYMLINK_REJECTED,
    'linked restaurant root list',
  );
  expectError(
    () => readPublicDocument({ root: linkedRoot, key: 'guide' }),
    SYMLINK_REJECTED,
    'linked restaurant root read',
  );
  expectError(
    () => capturePublicObjectSnapshot(linkedRoot),
    SYMLINK_REJECTED,
    'linked restaurant root snapshot',
  );
  assert.equal(inspectPublicObject({ root: target.root }).ok, true);
});

test('detectable symlink/junction ancestors of the restaurant root are rejected', (t) => {
  const target = standardFixture(t);
  const viewParent = makeTempDir(t);
  const alias = path.join(viewParent, 'aliased-workspace');
  if (
    !createSymlinkOrSkip(
      t,
      target.projectRoot,
      alias,
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  ) {
    return;
  }
  const viaAlias = path.join(alias, '.restaurant');
  assert.equal(lstatSync(viaAlias).isDirectory(), true, 'the leaf itself looks ordinary');
  const ancestorFailure = expectError(
    () => inspectPublicObject({ root: viaAlias }),
    SYMLINK_REJECTED,
    'junction ancestor inspect',
  );
  assert.equal(ancestorFailure.details.reason, 'ancestor_link');
  assert.equal(ancestorFailure.details.component, path.resolve(alias));
  expectError(
    () => listPublicDocuments({ root: viaAlias }),
    SYMLINK_REJECTED,
    'junction ancestor list',
  );
  expectError(
    () => readPublicDocument({ root: viaAlias, key: 'guide' }),
    SYMLINK_REJECTED,
    'junction ancestor read',
  );
  expectError(
    () => capturePublicObjectSnapshot(viaAlias),
    SYMLINK_REJECTED,
    'junction ancestor snapshot',
  );
  assert.equal(inspectPublicObject({ root: target.root }).ok, true);
});

test('hard links and non-regular documents are rejected', (t) => {
  const env = standardFixture(t);
  const source = path.join(env.workspace, 'outside-hardlink-source.md');
  writeFileSync(source, '# Hard link source\n');
  const hardLink = path.join(env.root, 'docs', 'hard.md');
  try {
    linkSync(source, hardLink);
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP', 'EXDEV', 'UNKNOWN'].includes(error?.code)) {
      t.skip(`hard-link creation is not permitted on this platform: ${error.code}`);
      return;
    }
    throw error;
  }
  assert.ok(lstatSync(hardLink).nlink >= 2);
  writeManifest(
    env.root,
    manifestWith([baseDoc(), baseDoc({ key: 'hard', path: 'docs/hard.md' })]),
  );
  const hardLinkFailure = expectError(
    () => inspectPublicObject({ root: env.root }),
    SYMLINK_REJECTED,
    'hard-linked document',
  );
  assert.equal(hardLinkFailure.details.reason, 'hard_link');
  assert.equal(hardLinkFailure.details.path, 'docs/hard.md');

  const env2 = makeProject(t);
  writeAt(env2.root, 'docs/child.md', '# Child\n');
  writeManifest(
    env2.root,
    manifestWith([
      baseDoc({ path: 'docs' }),
      baseDoc({ key: 'child', path: 'docs/child.md' }),
    ]),
  );
  const directoryFailure = expectError(
    () => inspectPublicObject({ root: env2.root }),
    PATH_INVALID,
    'a directory is not a regular document',
  );
  assert.equal(directoryFailure.details.reason, 'not_regular');
  assert.equal(directoryFailure.details.path, 'docs');
});

test('standard objects reject unreferenced files and directories while allowing referenced nesting', (t) => {
  const env = standardFixture(t);

  writeAt(env.root, 'EXTRA.md', '# Unexpected extra file\n');
  const rootExtra = expectError(
    () => inspectPublicObject({ root: env.root }),
    MANIFEST_INVALID,
    'unexpected root file',
  );
  assert.equal(rootExtra.details.reason, 'unexpected_entry');
  assert.equal(rootExtra.details.path, 'EXTRA.md');
  rmSync(path.join(env.root, 'EXTRA.md'));

  writeAt(env.root, 'docs/extra.txt', 'unexpected');
  const nestedExtra = expectError(
    () => inspectPublicObject({ root: env.root }),
    MANIFEST_INVALID,
    'unexpected nested file',
  );
  assert.equal(nestedExtra.details.reason, 'unexpected_entry');
  assert.equal(nestedExtra.details.path, 'docs/extra.txt');
  rmSync(path.join(env.root, 'docs', 'extra.txt'));

  mkdirSync(path.join(env.root, 'docs', 'empty'), { recursive: true });
  const directoryExtra = expectError(
    () => inspectPublicObject({ root: env.root }),
    MANIFEST_INVALID,
    'unexpected empty directory',
  );
  assert.equal(directoryExtra.details.reason, 'unexpected_entry');
  assert.equal(directoryExtra.details.path, 'docs/empty');
  assert.equal(directoryExtra.details.type, 'directory');
  rmSync(path.join(env.root, 'docs', 'empty'), { recursive: true });

  writeAt(env.root, 'docs/deep/nested/guide.md', '# Nested guide\n\n## Nested Heading\n');
  rmSync(path.join(env.root, 'docs', 'guide.md'));
  writeManifest(env.root, manifestWith([baseDoc({ path: 'docs/deep/nested/guide.md' })]));
  const nested = inspectPublicObject({ root: env.root });
  assert.equal(nested.ok, true);
  assert.equal(nested.entrypoint, 'docs/deep/nested/guide.md');
  assert.deepEqual(listPublicDocuments({ root: env.root }).items[0].headings, ['Nested Heading']);
  assert.equal(readPublicDocument({ root: env.root, key: 'guide' }).doc.path, 'docs/deep/nested/guide.md');
});

test('capturePublicObjectSnapshot returns exact raw bytes and the verified inspection from one capture', (t) => {
  const env = makeProject(t);
  const alphaBody = '# Alpha\n\n## A Heading\n\nAlpha body — café.\n';
  const betaBody = '# Beta\n\nBeta body.\n';
  const architecture = 'architecture-v1\n';
  const readme = 'readme-v1\n';
  writeAt(env.root, 'docs/alpha.md', alphaBody);
  writeAt(env.root, 'docs/beta.md', betaBody);
  writeAt(env.projectRoot, 'docs/architecture.md', architecture);
  writeAt(env.projectRoot, 'README.md', readme);
  const documents = [
    baseDoc({
      key: 'alpha',
      title: 'Alpha',
      path: 'docs/alpha.md',
      summary: 'Alpha summary.',
      evidence: [
        { type: 'file', path: 'docs/architecture.md', sha256: sha256(architecture) },
        { type: 'file', path: 'README.md', sha256: sha256(readme) },
      ],
    }),
    baseDoc({
      key: 'beta',
      kind: 'decision',
      title: 'Beta',
      scopes: ['design'],
      path: 'docs/beta.md',
      summary: 'Beta summary.',
    }),
  ];
  writeManifest(env.root, manifestWith(documents));

  const expectedInspection = inspectPublicObject({ root: env.root });
  const snapshot = capturePublicObjectSnapshot(env.root);
  assert.deepEqual(
    sorted(Object.keys(snapshot)),
    sorted(['ok', 'root', 'inspection', 'manifest', 'documents']),
  );
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.root, realpathSync.native(env.root));
  assert.deepEqual(snapshot.inspection, expectedInspection);
  assert.equal(snapshot.inspection.documents[0].freshness.status, 'fresh');
  assert.equal(Object.hasOwn(snapshot.inspection.documents[0], 'bytes'), false);
  assert.equal(Object.hasOwn(snapshot.inspection.documents[0], 'sha256'), false);

  const rawManifest = readFileSync(path.join(env.root, 'manifest.json'));
  assert.deepEqual(
    sorted(Object.keys(snapshot.manifest)),
    sorted(['path', 'bytes', 'sha256', 'size']),
  );
  assert.equal(snapshot.manifest.path, 'manifest.json');
  assert.equal(Buffer.isBuffer(snapshot.manifest.bytes), true);
  assert.equal(Buffer.compare(snapshot.manifest.bytes, rawManifest), 0);
  assert.equal(snapshot.manifest.size, rawManifest.length);
  assert.equal(snapshot.manifest.sha256, sha256(rawManifest));

  assert.equal(snapshot.documents.length, 2);
  const expectedDocuments = [
    ['alpha', 'docs/alpha.md', alphaBody],
    ['beta', 'docs/beta.md', betaBody],
  ];
  for (let index = 0; index < expectedDocuments.length; index += 1) {
    const [key, relativePath, body] = expectedDocuments[index];
    const captured = snapshot.documents[index];
    assert.deepEqual(
      sorted(Object.keys(captured)),
      sorted(['key', 'path', 'bytes', 'sha256', 'size', 'body']),
    );
    assert.equal(captured.key, key);
    assert.equal(captured.path, relativePath);
    assert.equal(captured.body, body);
    assert.equal(Buffer.isBuffer(captured.bytes), true);
    const rawDocument = readFileSync(path.join(env.root, ...relativePath.split('/')));
    assert.equal(Buffer.compare(captured.bytes, rawDocument), 0);
    assert.equal(captured.size, rawDocument.length);
    assert.equal(captured.sha256, sha256(rawDocument));
    assert.equal(captured.sha256, sha256(captured.bytes));
  }

  // A captured snapshot is a value: later filesystem changes do not alter it.
  writeAt(env.projectRoot, 'docs/architecture.md', 'architecture-v2-changed\n');
  assert.equal(snapshot.inspection.documents[0].freshness.status, 'fresh');
  assert.equal(snapshot.inspection.documents[0].review_status, 'current');
  assert.equal(inspectPublicObject({ root: env.root }).documents[0].freshness.status, 'stale');
  writeRawManifest(env.root, 'no longer JSON');
  writeFileSync(path.join(env.root, 'docs', 'alpha.md'), 'replaced alpha');
  writeFileSync(path.join(env.root, 'docs', 'beta.md'), 'replaced beta');
  assert.equal(Buffer.compare(snapshot.manifest.bytes, rawManifest), 0);
  assert.equal(snapshot.documents[0].body, alphaBody);
  assert.equal(snapshot.documents[1].body, betaBody);
  assert.equal(snapshot.inspection.documents[0].freshness.status, 'fresh');
});

test('ordinary inspect/list/read do not allocate max-size buffers for 100 tiny documents', (t) => {
  const env = makeProject(t);
  const documents = [];
  let expectedDocumentBytes = 0;
  for (let index = 0; index < 100; index += 1) {
    const suffix = String(index).padStart(3, '0');
    const relative = `docs/mem-${suffix}.md`;
    const body = `${suffix}:${'x'.repeat(100)}`;
    documents.push(
      baseDoc({
        key: `mem-${suffix}`,
        title: `Memory ${suffix}`,
        path: relative,
        summary: `Tiny document ${suffix}`,
      }),
    );
    writeAt(env.root, relative, body);
    expectedDocumentBytes += Buffer.byteLength(body);
  }
  writeManifest(env.root, manifestWith(documents));

  const moduleUrl = new URL('../src/restaurant/public-object.mjs', import.meta.url).href;
  const script = [
    `import { inspectPublicObject, listPublicDocuments, readPublicDocument, capturePublicObjectSnapshot } from ${JSON.stringify(moduleUrl)};`,
    'const root = process.env.FIXTURE_ROOT;',
    'global.gc();',
    'const baseline = process.memoryUsage().arrayBuffers;',
    'const inspected = inspectPublicObject({ root });',
    'const afterInspect = process.memoryUsage().arrayBuffers;',
    'const listed = listPublicDocuments({ root });',
    'const afterList = process.memoryUsage().arrayBuffers;',
    'const read = readPublicDocument({ root, key: "mem-050" });',
    'const afterRead = process.memoryUsage().arrayBuffers;',
    'const captured = capturePublicObjectSnapshot(root);',
    'const afterCapture = process.memoryUsage().arrayBuffers;',
    'process.stdout.write(JSON.stringify({ baseline, afterInspect, afterList, afterRead, afterCapture, docs: inspected.documents.length, total: listed.total, bodyLength: read.doc.body.length, capturedDocs: captured.documents.length, capturedBytes: captured.documents.reduce((n, d) => n + d.bytes.length, 0) }));',
  ].join('\n');
  const child = spawnSync(
    process.execPath,
    ['--expose-gc', '--input-type=module', '--eval', script],
    {
      encoding: 'utf8',
      env: { ...process.env, FIXTURE_ROOT: env.root },
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    },
  );
  assert.equal(child.status, 0, `memory probe failed: ${child.stderr}`);
  const metrics = JSON.parse(child.stdout);
  assert.equal(metrics.docs, 100);
  assert.equal(metrics.total, 100);
  assert.equal(metrics.bodyLength, 104);
  assert.equal(metrics.capturedDocs, 100);
  assert.equal(metrics.capturedBytes, expectedDocumentBytes);

  // The old implementation reserved 1 MiB + 1 per document even for these
  // ~104-byte files, so each ordinary call left roughly 100 MiB of external
  // ArrayBuffers pending GC. Only actual-size transient buffers are allowed.
  const allowance = 8 * 1024 * 1024;
  for (const label of ['afterInspect', 'afterList', 'afterRead']) {
    const delta = metrics[label] - metrics.baseline;
    assert.ok(
      delta < allowance,
      `${label} retained too many ArrayBuffers: ${delta} bytes (allowance ${allowance})`,
    );
  }
});

test('official_tool http(s) links are returned for display only and never fetched', (t) => {
  const env = standardFixture(t);
  const manifest = baseManifest({
    official_tool: { name: 'Official reader', url: 'https://example.invalid/never-fetched' },
  });
  writeManifest(env.root, manifest);

  const originalFetch = globalThis.fetch;
  const originalHttpGet = http.get;
  const originalHttpRequest = http.request;
  const originalHttpsGet = https.get;
  const originalHttpsRequest = https.request;
  let attempts = 0;
  const trap = () => {
    attempts += 1;
    throw new Error('network access attempted during a public-object read');
  };
  globalThis.fetch = trap;
  http.get = trap;
  http.request = trap;
  https.get = trap;
  https.request = trap;
  let inspected;
  let listed;
  let read;
  try {
    inspected = inspectPublicObject({ root: env.root });
    listed = listPublicDocuments({ root: env.root });
    read = readPublicDocument({ root: env.root, key: 'guide' });
  } finally {
    globalThis.fetch = originalFetch;
    http.get = originalHttpGet;
    http.request = originalHttpRequest;
    https.get = originalHttpsGet;
    https.request = originalHttpsRequest;
  }
  assert.equal(attempts, 0);
  assert.deepEqual(inspected.official_tool, manifest.official_tool);
  assert.equal(inspected.ok, true);
  assert.equal(listed.ok, true);
  assert.equal(read.ok, true);

  writeManifest(
    env.root,
    baseManifest({ official_tool: { name: 'HTTP reader', url: 'http://example.invalid/also-not-fetched' } }),
  );
  const second = inspectPublicObject({ root: env.root });
  assert.deepEqual(second.official_tool, {
    name: 'HTTP reader',
    url: 'http://example.invalid/also-not-fetched',
  });
  assert.equal(attempts, 0);
});
