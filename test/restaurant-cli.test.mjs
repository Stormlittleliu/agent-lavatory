import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  initRestaurant,
  previewPublication,
  applyPublication,
} from '../src/restaurant/publish.mjs';
import {
  inspectPublicObject,
  PUBLIC_FORMAT,
  PUBLIC_DRAFT_FORMAT,
} from '../src/restaurant/public-object.mjs';

const CLI = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

function makeTemp(t, prefix = 'lv05-cli-') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const real = fs.realpathSync.native(base);
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return real;
}

function cleanBody(topic = 'public documentation') {
  return (
    `# ${topic}\n\n` +
    `This is clean public documentation about ${topic}. It contains ordinary notes for contributors ` +
    'and readers, with nothing secret and no hidden directions.\n\n' +
    'Additional neutral context. '.repeat(8) +
    '\n'
  );
}

function writeCandidate(
  root,
  {
    project = 'demo',
    revision = 1,
    version = '1.0.0',
    commit = 'abc1234',
    format = PUBLIC_FORMAT,
    documents,
  },
) {
  fs.mkdirSync(root, { recursive: true });
  const docs = documents.map((doc) => ({
    key: doc.key,
    kind: doc.kind ?? 'note',
    title: doc.title ?? `${doc.key} title`,
    version: doc.version ?? 1,
    status: doc.status ?? 'active',
    scopes: doc.scopes ?? [],
    source: doc.source ?? 'cli-test-fixture',
    path: doc.path ?? `${doc.key}.md`,
    summary: doc.summary ?? `Summary for ${doc.key}`,
  }));
  const manifest = {
    format,
    project,
    revision,
    applies_to: { version, commit },
    entrypoint: docs[0].path,
    documents: docs,
  };
  fs.writeFileSync(path.join(root, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  for (let index = 0; index < documents.length; index += 1) {
    const source = documents[index];
    const targetPath = path.join(root, ...docs[index].path.split('/'));
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, source.body ?? cleanBody(source.key));
  }
  return manifest;
}

function readManifest(root) {
  return JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
}

function writeManifest(root, manifest) {
  fs.writeFileSync(path.join(root, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

function treeMeta(root) {
  const out = {};
  if (!fs.existsSync(root)) return out;
  const walk = (dir, relDir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      const stat = fs.lstatSync(abs);
      if (stat.isSymbolicLink()) {
        out[rel] = { symlink: true };
      } else if (stat.isDirectory()) {
        out[rel] = { directory: true };
        walk(abs, rel);
      } else {
        out[rel] = { sha256: sha256(fs.readFileSync(abs)), size: stat.size, mtimeMs: stat.mtimeMs };
      }
    }
  };
  walk(root, '');
  return out;
}

function treeHashes(root) {
  const out = {};
  if (!fs.existsSync(root)) return out;
  const walk = (dir, relDir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      const stat = fs.lstatSync(abs);
      if (stat.isSymbolicLink()) out[rel] = 'SYMLINK';
      else if (stat.isDirectory()) walk(abs, rel);
      else out[rel] = sha256(fs.readFileSync(abs));
    }
  };
  walk(root, '');
  return out;
}

function leftoverNames(dir, targetBase) {
  return fs.readdirSync(dir).filter(
    (name) =>
      name.includes('.stage-') ||
      name.includes('.backup-') ||
      name.includes('.quarantine-') ||
      name === `${targetBase}.publish.lock`,
  );
}

function runCli(args, { cwd, env } = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: { ...process.env, ...(env ?? {}) },
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60000,
  });
  if (result.error) throw result.error;
  return result;
}

function parseJsonOutput(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    assert.fail(
      `CLI stdout was not valid JSON (status ${result.status}).\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
}

function assertErrorEnvelope(parsed) {
  assert.equal(parsed.ok, false);
  assert.deepEqual(Object.keys(parsed).sort(), ['code', 'message', 'ok']);
  assert.equal(typeof parsed.code, 'string');
  assert.ok(parsed.code.length > 0);
  assert.equal(typeof parsed.message, 'string');
  assert.ok(parsed.message.length > 0);
}

test('restaurant --help documents every subcommand and the top-level CLI usage mentions restaurant', (t) => {
  const dir = makeTemp(t);
  const help = runCli(['restaurant', '--help'], { cwd: dir });
  assert.equal(help.status, 0, help.stderr);
  for (const command of ['init', 'list', 'read', 'check', 'status', 'publish']) {
    assert.ok(help.stdout.includes(command), `help should mention ${command}`);
  }
  for (const fragment of [
    '--restaurant <dir>',
    '--candidate <dir>',
    '--target <dir>',
    '--apply',
    '--confirm-sha256 <64-hex>',
    '--json',
    'Heuristic scan only',
  ]) {
    assert.ok(help.stdout.includes(fragment), `help should mention ${fragment}`);
  }
  const publishHelp = runCli(['restaurant', 'publish', '--help'], { cwd: dir });
  assert.equal(publishHelp.status, 0);
  assert.ok(publishHelp.stdout.includes('--apply --confirm-sha256 <64-hex>'));

  // The old top-level usage text is still used (no restaurant work is attempted).
  const top = runCli([], { cwd: dir });
  assert.ok((top.stdout + top.stderr).includes('restaurant <init|list|read|check|status|publish>'));
  assert.deepEqual(fs.readdirSync(dir), [], 'showing help must not create files');
});

test('list/read/check/status read only public files and never create or modify .lavatory', (t) => {
  const dir = makeTemp(t);
  const cwd = path.join(dir, 'work');
  const restaurant = path.join(cwd, '.restaurant');
  const guideBody = cleanBody('onboarding guide');
  writeCandidate(restaurant, {
    documents: [
      {
        key: 'architecture',
        kind: 'decision',
        title: 'Architecture decision',
        scopes: ['architecture'],
        path: 'decisions/architecture.md',
        body: cleanBody('architecture decision'),
      },
      {
        key: 'guide',
        kind: 'note',
        title: 'Onboarding guide',
        scopes: ['onboarding'],
        path: 'guide.md',
        body: guideBody,
      },
    ],
  });

  // Start with no .lavatory at all: public commands must not create it.
  const withoutPrivate = runCli(['list', '--json'], { cwd });
  assert.equal(withoutPrivate.status, 0, withoutPrivate.stderr);
  assert.equal(parseJsonOutput(withoutPrivate).ok, true);
  assert.equal(fs.existsSync(path.join(cwd, '.lavatory')), false, 'list must not create .lavatory');
  assert.equal(fs.existsSync(path.join(cwd, '.restaurant')), true);

  // Now place a private sentinel that would fail loudly if SQLite were opened;
  // every public command must leave it byte-for-byte (and mtime) untouched.
  const privateDir = path.join(cwd, '.lavatory');
  fs.mkdirSync(privateDir);
  fs.writeFileSync(path.join(privateDir, 'docs.sqlite'), 'not a real sqlite database - sentinel\n');
  fs.writeFileSync(path.join(privateDir, 'HANDOFF.md'), '# private handoff sentinel\n');
  const before = treeMeta(cwd);

  const listAll = runCli(['restaurant', 'list', '--json'], { cwd });
  assert.equal(listAll.status, 0, listAll.stderr);
  const listed = parseJsonOutput(listAll);
  assert.equal(listed.ok, true);
  assert.equal(listed.domain, 'published');
  assert.equal(listed.project, 'demo');
  assert.equal(listed.revision, 1);
  assert.equal(listed.total, 2);
  assert.deepEqual(listed.items.map((item) => item.key), ['architecture', 'guide']);
  assert.equal(listed.items[1].review_status, 'unverified');

  const queried = parseJsonOutput(runCli(['restaurant', 'list', '--query', 'ONBOARDING', '--json'], { cwd }));
  assert.deepEqual(queried.items.map((item) => item.key), ['guide']);
  const byKind = parseJsonOutput(runCli(['restaurant', 'list', '--kind', 'decision', '--json'], { cwd }));
  assert.deepEqual(byKind.items.map((item) => item.key), ['architecture']);
  const byScope = parseJsonOutput(runCli(['restaurant', 'list', '--scope', 'onboarding', '--json'], { cwd }));
  assert.deepEqual(byScope.items.map((item) => item.key), ['guide']);
  const paged = parseJsonOutput(
    runCli(['restaurant', 'list', '--limit', '1', '--offset', '1', '--json'], { cwd }),
  );
  assert.equal(paged.total, 2);
  assert.deepEqual(paged.items.map((item) => item.key), ['guide']);
  const badLimit = runCli(['restaurant', 'list', '--limit', '0', '--json'], { cwd });
  assert.equal(badLimit.status, 1);
  assertErrorEnvelope(parseJsonOutput(badLimit));

  const readJson = runCli(['restaurant', 'read', 'guide', '--json'], { cwd });
  assert.equal(readJson.status, 0, readJson.stderr);
  const readResult = parseJsonOutput(readJson);
  assert.equal(readResult.ok, true);
  assert.equal(readResult.domain, 'published');
  assert.equal(readResult.project, 'demo');
  assert.equal(readResult.revision, 1);
  assert.equal(readResult.doc.key, 'guide');
  assert.equal(readResult.doc.body, guideBody);
  assert.equal(readResult.doc.path, 'guide.md');
  assert.ok(readResult.freshness && typeof readResult.freshness.status === 'string');
  assert.equal(typeof readResult.review_status, 'string');

  const readText = runCli(['restaurant', 'read', 'guide'], { cwd });
  assert.equal(readText.status, 0, readText.stderr);
  assert.equal(readText.stdout, guideBody, 'text read must print the document body verbatim');

  const checkJson = runCli(['restaurant', 'check', '--json'], { cwd });
  assert.equal(checkJson.status, 0, checkJson.stderr);
  const checked = parseJsonOutput(checkJson);
  assert.equal(checked.ok, true);
  assert.equal(checked.mode, 'standard');
  assert.equal(checked.format, PUBLIC_FORMAT);
  assert.equal(checked.project, 'demo');
  assert.equal(checked.revision, 1);
  assert.equal(checked.documents.length, 2);
  assert.equal(checked.root, restaurant);

  const checkText = runCli(['restaurant', 'check'], { cwd });
  assert.equal(checkText.status, 0, checkText.stderr);
  assert.ok(checkText.stdout.includes('valid public object: yes'));
  assert.ok(checkText.stdout.includes('mode: standard'));
  assert.ok(checkText.stdout.includes('guide'));

  const statusJson = runCli(['restaurant', 'status', '--json'], { cwd });
  assert.equal(statusJson.status, 0, statusJson.stderr);
  const status = parseJsonOutput(statusJson);
  assert.equal(status.ok, true);
  assert.equal(status.exists, true);
  assert.equal(status.valid, true);
  assert.equal(status.mode, 'standard');
  assert.equal(status.project, 'demo');
  assert.equal(status.revision, 1);
  assert.equal(status.document_count, 2);
  assert.equal(status.needs_review, true);
  assert.deepEqual(status.warnings, []);
  assert.equal(status.error, null);

  const statusText = runCli(['restaurant', 'status'], { cwd });
  assert.equal(statusText.status, 0, statusText.stderr);
  assert.ok(statusText.stdout.includes('exists: yes'));
  assert.ok(statusText.stdout.includes('valid: yes'));

  // Missing documents/keys are structured failures with the unified envelope.
  for (const args of [
    ['restaurant', 'read', 'missing-key', '--json'],
    ['restaurant', 'check', '--restaurant', path.join(cwd, 'no-such-restaurant'), '--json'],
    ['restaurant', 'list', '--restaurant', path.join(cwd, 'no-such-restaurant'), '--json'],
  ]) {
    const failed = runCli(args, { cwd });
    assert.equal(failed.status, 1, `${args.join(' ')} should fail`);
    const envelope = parseJsonOutput(failed);
    assertErrorEnvelope(envelope);
    assert.equal(failed.stderr, '', 'JSON errors stay on stdout');
  }

  assert.deepEqual(treeMeta(cwd), before, 'public commands must not modify any existing file or .lavatory sentinel');
  assert.equal(fs.existsSync(path.join(cwd, 'no-such-restaurant')), false);
});

test('a missing restaurant reports status without creating anything', (t) => {
  const dir = makeTemp(t);
  const cwd = path.join(dir, 'empty-work');
  fs.mkdirSync(cwd);
  const before = fs.readdirSync(cwd);

  const statusResult = runCli(['restaurant', 'status', '--json'], { cwd });
  assert.equal(statusResult.status, 0, statusResult.stderr);
  const status = parseJsonOutput(statusResult);
  assert.equal(status.ok, true);
  assert.equal(status.exists, false);
  assert.equal(status.valid, false);
  assert.equal(status.mode, null);
  assert.equal(status.project, null);
  assert.equal(status.revision, null);
  assert.equal(status.document_count, 0);
  assert.deepEqual(status.warnings, []);
  assert.equal(status.needs_review, false);
  assert.equal(status.error, null);
  assert.equal(status.root, path.join(cwd, '.restaurant'));

  const statusText = runCli(['restaurant', 'status'], { cwd });
  assert.equal(statusText.status, 0, statusText.stderr);
  assert.ok(statusText.stdout.includes('exists: no'));
  assert.ok(statusText.stdout.includes('nothing was created'));

  for (const args of [
    ['restaurant', 'list', '--json'],
    ['restaurant', 'check', '--json'],
    ['restaurant', 'read', 'anything', '--json'],
  ]) {
    const failed = runCli(args, { cwd });
    assert.equal(failed.status, 1, `${args.join(' ')} should fail for a missing restaurant`);
    const envelope = parseJsonOutput(failed);
    assertErrorEnvelope(envelope);
    assert.equal(envelope.code.startsWith('PUBLIC_'), true, `unexpected code ${envelope.code}`);
  }

  assert.deepEqual(fs.readdirSync(cwd), before, 'no .restaurant, .lavatory or other files may be created');
  assert.equal(fs.existsSync(path.join(cwd, '.restaurant')), false);
  assert.equal(fs.existsSync(path.join(cwd, '.lavatory')), false);
});

test('a draft restaurant is readable/checkable but clearly marked as not a formal publication', (t) => {
  const dir = makeTemp(t);
  const cwd = path.join(dir, 'draft-work');
  const root = path.join(cwd, '.restaurant');
  writeCandidate(root, {
    format: PUBLIC_DRAFT_FORMAT,
    documents: [{ key: 'guide', path: 'MENU.md', title: 'Draft guide', body: cleanBody('draft guide') }],
  });

  const listed = parseJsonOutput(runCli(['restaurant', 'list', '--json'], { cwd }));
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.items.map((item) => item.key), ['guide']);
  const read = parseJsonOutput(runCli(['restaurant', 'read', 'guide', '--json'], { cwd }));
  assert.equal(read.ok, true);
  assert.equal(read.doc.body, cleanBody('draft guide'));

  const checkedResult = runCli(['restaurant', 'check', '--json'], { cwd });
  assert.equal(checkedResult.status, 0, checkedResult.stderr);
  const checked = parseJsonOutput(checkedResult);
  assert.equal(checked.ok, true);
  assert.equal(checked.mode, 'draft');
  assert.equal(checked.format, PUBLIC_DRAFT_FORMAT);
  assert.equal(checked.needs_review, true);
  assert.equal(checked.warnings.some((warning) => warning.code === 'PUBLIC_LEGACY_DRAFT'), true);

  const checkText = runCli(['restaurant', 'check'], { cwd });
  assert.equal(checkText.status, 0, checkText.stderr);
  assert.ok(checkText.stdout.includes('mode: draft'));
  assert.ok(/NOT a formal publication/i.test(checkText.stdout));
  assert.ok(checkText.stdout.includes('PUBLIC_LEGACY_DRAFT'));

  const status = parseJsonOutput(runCli(['restaurant', 'status', '--json'], { cwd }));
  assert.equal(status.ok, true);
  assert.equal(status.exists, true);
  assert.equal(status.valid, true);
  assert.equal(status.mode, 'draft');
  assert.equal(status.formal, false);
  assert.equal(status.project, 'demo');
  assert.equal(status.revision, 1);
  assert.equal(status.needs_review, true);
  assert.equal(status.warnings.some((warning) => warning.code === 'PUBLIC_LEGACY_DRAFT'), true);

  // A draft is never publishable as a candidate.
  const target = path.join(dir, 'would-be-target');
  const rejected = runCli(
    ['restaurant', 'publish', '--candidate', root, '--target', target, '--json'],
    { cwd },
  );
  assert.equal(rejected.status, 1);
  const envelope = parseJsonOutput(rejected);
  assertErrorEnvelope(envelope);
  assert.equal(envelope.code, 'PUBLIC_CANDIDATE_INVALID');
  assert.equal(fs.existsSync(target), false);
});

test('CLI init creates a standard revision-1 skeleton only in an empty/new target and never overwrites', (t) => {
  const dir = makeTemp(t);
  const cwd = path.join(dir, 'cwd');
  fs.mkdirSync(cwd);
  const target = path.join(dir, 'new-restaurant');

  const created = runCli(
    [
      'restaurant',
      'init',
      '--target',
      target,
      '--project',
      'demo',
      '--version',
      '1.2.3',
      '--commit',
      'abc1234',
      '--title',
      'Demo reviewable menu',
      '--summary',
      'A short summary for CLI init testing.',
      '--json',
    ],
    { cwd },
  );
  assert.equal(created.status, 0, created.stderr);
  const init = parseJsonOutput(created);
  assert.equal(init.ok, true);
  assert.equal(init.mode, 'initialized');
  assert.equal(init.root, target);
  assert.equal(init.project, 'demo');
  assert.equal(init.revision, 1);
  assert.equal(init.format, PUBLIC_FORMAT);
  assert.deepEqual(fs.readdirSync(target).sort(), ['MENU.md', 'manifest.json']);
  assert.equal(fs.existsSync(path.join(cwd, '.lavatory')), false);
  assert.equal(fs.existsSync(path.join(target, '.lavatory')), false);
  assert.equal(fs.existsSync(path.join(target, '.git')), false);
  const manifest = readManifest(target);
  assert.equal(manifest.project, 'demo');
  assert.equal(manifest.revision, 1);
  assert.deepEqual(manifest.applies_to, { version: '1.2.3', commit: 'abc1234' });
  assert.equal(manifest.documents[0].key, 'project-menu');
  assert.equal(manifest.documents[0].source, 'maintainer-draft');
  assert.equal(manifest.documents[0].status, 'active');
  assert.ok(fs.readFileSync(path.join(target, 'MENU.md'), 'utf8').includes('# Demo reviewable menu'));
  assert.equal(inspectPublicObject({ root: target }).mode, 'standard');

  const before = treeHashes(target);
  const again = runCli(['restaurant', 'init', '--target', target, '--project', 'demo', '--json'], { cwd });
  assert.equal(again.status, 1);
  const againEnvelope = parseJsonOutput(again);
  assertErrorEnvelope(againEnvelope);
  assert.equal(againEnvelope.code, 'PUBLIC_TARGET_EXISTS');
  assert.deepEqual(treeHashes(target), before, 'init must never overwrite an existing restaurant');

  const nonEmpty = path.join(dir, 'non-empty');
  fs.mkdirSync(nonEmpty);
  fs.writeFileSync(path.join(nonEmpty, 'keep.txt'), 'keep me\n');
  const beforeNonEmpty = treeMeta(nonEmpty);
  const refused = runCli(['restaurant', 'init', '--target', nonEmpty, '--project', 'demo', '--json'], { cwd });
  assert.equal(refused.status, 1);
  const refusedEnvelope = parseJsonOutput(refused);
  assertErrorEnvelope(refusedEnvelope);
  assert.equal(refusedEnvelope.code, 'PUBLIC_TARGET_EXISTS');
  assert.deepEqual(treeMeta(nonEmpty), beforeNonEmpty);

  const invalidTarget = path.join(dir, 'invalid-project-target');
  const invalid = runCli(['restaurant', 'init', '--target', invalidTarget, '--project', 'Bad Project!', '--json'], { cwd });
  assert.equal(invalid.status, 1);
  const invalidEnvelope = parseJsonOutput(invalid);
  assertErrorEnvelope(invalidEnvelope);
  assert.equal(invalidEnvelope.code, 'PUBLIC_INIT_INVALID');
  assert.equal(fs.existsSync(invalidTarget), false);

  // An existing empty directory is acceptable.
  const emptyDir = path.join(dir, 'empty-dir');
  fs.mkdirSync(emptyDir);
  const inEmpty = runCli(['restaurant', 'init', '--target', emptyDir, '--project', 'empty-demo', '--json'], { cwd });
  assert.equal(inEmpty.status, 0, inEmpty.stderr);
  assert.equal(parseJsonOutput(inEmpty).ok, true);
  assert.deepEqual(fs.readdirSync(emptyDir).sort(), ['MENU.md', 'manifest.json']);

  // Default target is <cwd>/.restaurant, used only when init is explicitly invoked.
  const cwd2 = path.join(dir, 'cwd2');
  fs.mkdirSync(cwd2);
  const defaulted = runCli(['restaurant', 'init', '--project', 'defaulted-demo', '--json'], { cwd: cwd2 });
  assert.equal(defaulted.status, 0, defaulted.stderr);
  const defaultedResult = parseJsonOutput(defaulted);
  assert.equal(defaultedResult.ok, true);
  assert.equal(defaultedResult.root, path.join(cwd2, '.restaurant'));
  assert.deepEqual(fs.readdirSync(path.join(cwd2, '.restaurant')).sort(), ['MENU.md', 'manifest.json']);
  assert.equal(fs.existsSync(path.join(cwd2, '.lavatory')), false);

  // Text output is also usable.
  const textTarget = path.join(dir, 'text-init');
  const textInit = runCli(['restaurant', 'init', '--target', textTarget, '--project', 'text-demo'], { cwd });
  assert.equal(textInit.status, 0, textInit.stderr);
  assert.ok(textInit.stdout.includes('initialized'));
  assert.ok(textInit.stdout.includes('unreviewed'));
});

test('publish previews are read-only and show full candidate text plus approval digest; apply needs both flags', (t) => {
  const dir = makeTemp(t);
  const cwd = path.join(dir, 'work');
  fs.mkdirSync(cwd);
  const candidate = path.join(dir, 'candidate');
  const target = path.join(dir, 'target');
  const sentinelLine = 'UNIQUE_REVIEW_SENTINEL_7c1f — full text must be shown for human review.';
  initRestaurant({
    root: candidate,
    project: 'demo',
    version: '1.2.3',
    commit: 'abc1234',
    title: 'Reviewable demo menu',
    summary: 'A demo summary for the CLI publish preview test.',
  });
  fs.appendFileSync(path.join(candidate, 'MENU.md'), `\n${sentinelLine}\n`);
  const candidateBody = fs.readFileSync(path.join(candidate, 'MENU.md'), 'utf8');
  const candidateManifest = readManifest(candidate);
  candidateManifest.official_tool = {
    name: 'Public Docs Portal',
    url: 'https://docs.example.test/guide?tab=overview',
  };
  writeManifest(candidate, candidateManifest);

  const jsonPreviewResult = runCli(
    ['restaurant', 'publish', '--candidate', candidate, '--target', target, '--json'],
    { cwd },
  );
  assert.equal(jsonPreviewResult.status, 0, jsonPreviewResult.stderr);
  const preview = parseJsonOutput(jsonPreviewResult);
  assert.equal(preview.ok, true);
  assert.equal(preview.mode, 'preview');
  assert.equal(preview.target_root, target);
  assert.equal(preview.candidate_root, candidate);
  assert.equal(preview.current, null);
  assert.equal(preview.candidate.project, 'demo');
  assert.equal(preview.candidate.revision, 1);
  assert.equal(preview.candidate.documents.length, 1);
  assert.equal(preview.candidate.documents[0].body, candidateBody);
  assert.equal(preview.candidate.documents[0].body.includes(sentinelLine), true);
  assert.ok(preview.candidate.documents[0].evidence !== undefined);
  assert.deepEqual(preview.candidate.official_tool, candidateManifest.official_tool);
  assert.equal(preview.privacy.ok, true, JSON.stringify(preview.privacy.findings));
  assert.match(preview.approval.sha256, /^[0-9a-f]{64}$/);
  assert.equal(preview.approval.algorithm, 'sha256');
  assert.equal(preview.approval.binds, 'target-path+current-tree+candidate-tree');
  assert.equal(fs.existsSync(target), false, 'preview must never write the target');
  assert.deepEqual(leftoverNames(dir, 'target'), []);

  const textPreview = runCli(['restaurant', 'publish', '--candidate', candidate, '--target', target], { cwd });
  assert.equal(textPreview.status, 0, textPreview.stderr);
  assert.ok(textPreview.stdout.includes('PREVIEW'));
  assert.ok(textPreview.stdout.includes(candidateBody), 'text preview must include the complete candidate body');
  assert.ok(textPreview.stdout.includes(sentinelLine));
  assert.ok(
    textPreview.stdout.includes(
      'official_tool: name Public Docs Portal | url https://docs.example.test/guide?tab=overview',
    ),
    'text preview must show the full official_tool metadata that approval covers',
  );
  assert.ok(textPreview.stdout.includes(preview.approval.sha256), 'approval digest must be easy to find');
  assert.ok(textPreview.stdout.includes('PRIVACY SCAN: PASS'));
  assert.ok(textPreview.stdout.includes('CHANGES'));
  assert.equal(fs.existsSync(target), false, 'text preview must never write the target');

  // A confirm digest without --apply is refused and writes nothing.
  const confirmOnly = runCli(
    [
      'restaurant',
      'publish',
      '--candidate',
      candidate,
      '--target',
      target,
      '--confirm-sha256',
      preview.approval.sha256,
      '--json',
    ],
    { cwd },
  );
  assert.equal(confirmOnly.status, 1);
  assertErrorEnvelope(parseJsonOutput(confirmOnly));
  assert.equal(fs.existsSync(target), false);

  const missingConfirm = runCli(
    ['restaurant', 'publish', '--candidate', candidate, '--target', target, '--apply', '--json'],
    { cwd },
  );
  assert.equal(missingConfirm.status, 1);
  const missingEnvelope = parseJsonOutput(missingConfirm);
  assertErrorEnvelope(missingEnvelope);
  assert.equal(missingEnvelope.code, 'PUBLIC_CONFIRM_REQUIRED');
  assert.equal(fs.existsSync(target), false);

  const malformed = runCli(
    [
      'restaurant',
      'publish',
      '--candidate',
      candidate,
      '--target',
      target,
      '--apply',
      '--confirm-sha256',
      'not-a-digest',
      '--json',
    ],
    { cwd },
  );
  assert.equal(malformed.status, 1);
  const malformedEnvelope = parseJsonOutput(malformed);
  assertErrorEnvelope(malformedEnvelope);
  assert.equal(malformedEnvelope.code, 'PUBLIC_CONFIRM_INVALID');
  assert.equal(fs.existsSync(target), false);

  const wrongDigest = runCli(
    [
      'restaurant',
      'publish',
      '--candidate',
      candidate,
      '--target',
      target,
      '--apply',
      '--confirm-sha256',
      '0'.repeat(64),
      '--json',
    ],
    { cwd },
  );
  assert.equal(wrongDigest.status, 1);
  const wrongEnvelope = parseJsonOutput(wrongDigest);
  assertErrorEnvelope(wrongEnvelope);
  assert.equal(wrongEnvelope.code, 'PUBLIC_PREVIEW_MISMATCH');
  assert.equal(fs.existsSync(target), false, 'failed apply attempts must create nothing');
  assert.deepEqual(leftoverNames(dir, 'target'), []);

  const appliedResult = runCli(
    [
      'restaurant',
      'publish',
      '--candidate',
      candidate,
      '--target',
      target,
      '--apply',
      '--confirm-sha256',
      preview.approval.sha256,
      '--json',
    ],
    { cwd },
  );
  assert.equal(appliedResult.status, 0, appliedResult.stderr);
  const applied = parseJsonOutput(appliedResult);
  assert.equal(applied.ok, true);
  assert.equal(applied.mode, 'applied');
  assert.equal(applied.project, 'demo');
  assert.equal(applied.revision, 1);
  assert.equal(applied.previous, null);
  assert.equal(applied.approval.sha256, preview.approval.sha256);
  assert.equal(fs.readFileSync(path.join(target, 'MENU.md'), 'utf8'), candidateBody);
  assert.deepEqual(fs.readdirSync(target).sort(), ['MENU.md', 'manifest.json']);
  assert.deepEqual(leftoverNames(dir, 'target'), []);
  const inspected = inspectPublicObject({ root: target });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.mode, 'standard');
  assert.equal(inspected.revision, 1);

  const targetBefore = treeHashes(target);
  const replay = runCli(
    [
      'restaurant',
      'publish',
      '--candidate',
      candidate,
      '--target',
      target,
      '--apply',
      '--confirm-sha256',
      preview.approval.sha256,
      '--json',
    ],
    { cwd },
  );
  assert.equal(replay.status, 1);
  const replayEnvelope = parseJsonOutput(replay);
  assertErrorEnvelope(replayEnvelope);
  assert.equal(replayEnvelope.code, 'PUBLIC_REVISION_CONFLICT');
  assert.deepEqual(treeHashes(target), targetBefore, 'a refused replay must not modify the published target');

  const appliedText = runCli(
    [
      'restaurant',
      'publish',
      '--candidate',
      candidate,
      '--target',
      path.join(dir, 'target-text'),
      '--apply',
      '--confirm-sha256',
      '0'.repeat(64),
    ],
    { cwd },
  );
  assert.equal(appliedText.status, 1);
  assert.ok(appliedText.stderr.includes('PUBLIC_PREVIEW_MISMATCH'));
  assert.equal(fs.existsSync(path.join(dir, 'target-text')), false);
});

test('publish --apply blocks privacy findings, returns a clean error envelope, and never echoes the secret', (t) => {
  const dir = makeTemp(t);
  const cwd = path.join(dir, 'work');
  fs.mkdirSync(cwd);
  const candidate = path.join(dir, 'secret-candidate');
  const target = path.join(dir, 'secret-target');
  const secret = 'CliSentinelApiKey0123456789abcdefXYZ';
  writeCandidate(candidate, {
    documents: [
      {
        key: 'guide',
        path: 'MENU.md',
        title: 'Guide with a credential',
        body: cleanBody('guide') + `\nAPI_KEY = "${secret}"\n`,
      },
    ],
  });

  const previewResult = runCli(
    ['restaurant', 'publish', '--candidate', candidate, '--target', target, '--json'],
    { cwd },
  );
  assert.equal(previewResult.status, 0, previewResult.stderr);
  const preview = parseJsonOutput(previewResult);
  assert.equal(preview.mode, 'preview');
  assert.equal(preview.privacy.ok, false);
  assert.equal(preview.privacy.findings.some((finding) => finding.code === 'SECRET_ASSIGNMENT' && finding.severity === 'block'), true);
  assert.equal(JSON.stringify(preview.privacy).includes(secret), false, 'privacy findings must not echo the secret');
  assert.equal(fs.existsSync(target), false);

  const applyResult = runCli(
    [
      'restaurant',
      'publish',
      '--candidate',
      candidate,
      '--target',
      target,
      '--apply',
      '--confirm-sha256',
      preview.approval.sha256,
      '--json',
    ],
    { cwd },
  );
  assert.equal(applyResult.status, 1);
  const envelope = parseJsonOutput(applyResult);
  assertErrorEnvelope(envelope);
  assert.equal(envelope.code, 'PUBLIC_PRIVACY_BLOCKED');
  assert.equal(applyResult.stdout.includes(secret), false, 'blocked error must not echo secret material');
  assert.equal(applyResult.stderr.includes(secret), false);
  assert.equal(applyResult.stdout.includes('SECRET_ASSIGNMENT'), true);
  assert.equal(fs.existsSync(target), false, 'privacy-blocked apply must not create the target');
  assert.deepEqual(leftoverNames(dir, 'secret-target'), []);
});

test('publish CLI applies a complete revision+1 and refuses a stale digest after candidate/target changes', (t) => {
  const dir = makeTemp(t);
  const cwd = path.join(dir, 'work');
  fs.mkdirSync(cwd);
  const target = path.join(dir, 'target');
  const candidate1 = path.join(dir, 'candidate1');
  writeCandidate(candidate1, {
    project: 'demo',
    documents: [{ key: 'guide', path: 'MENU.md', title: 'Guide v1', body: cleanBody('guide v1') }],
  });
  const p1 = previewPublication({ targetRoot: target, candidateRoot: candidate1 });
  applyPublication({ targetRoot: target, candidateRoot: candidate1, confirmSha256: p1.approval.sha256 });
  const targetV1 = treeHashes(target);

  // Revision 2 candidate derived from the published target.
  const candidate2 = path.join(dir, 'candidate2');
  fs.cpSync(target, candidate2, { recursive: true });
  const manifest2 = readManifest(candidate2);
  manifest2.revision = 2;
  manifest2.documents[0].title = 'Guide v2';
  writeManifest(candidate2, manifest2);
  fs.appendFileSync(path.join(candidate2, 'MENU.md'), '\nComplete v2 content with a unique marker V2_MARKER_91.\n');
  const v2Body = fs.readFileSync(path.join(candidate2, 'MENU.md'), 'utf8');
  const p2 = previewPublication({ targetRoot: target, candidateRoot: candidate2 });
  assert.notEqual(p2.approval.sha256, p1.approval.sha256);

  const v2PreviewResult = runCli(
    ['restaurant', 'publish', '--candidate', candidate2, '--target', target, '--json'],
    { cwd },
  );
  assert.equal(v2PreviewResult.status, 0, v2PreviewResult.stderr);
  const v2Preview = parseJsonOutput(v2PreviewResult);
  assert.equal(v2Preview.mode, 'preview');
  assert.equal(v2Preview.current.revision, 1);
  assert.equal(v2Preview.candidate.revision, 2);
  assert.equal(v2Preview.candidate.documents[0].body, v2Body);
  assert.equal(v2Preview.changes.changed.some((entry) => entry.key === 'guide'), true);
  assert.equal(v2Preview.approval.sha256, p2.approval.sha256);
  assert.deepEqual(treeHashes(target), targetV1);

  // Candidate tampering after preview: the old digest must be refused with zero writes.
  fs.appendFileSync(path.join(candidate2, 'MENU.md'), '\nTampered after preview.\n');
  const staleCandidate = runCli(
    [
      'restaurant',
      'publish',
      '--candidate',
      candidate2,
      '--target',
      target,
      '--apply',
      '--confirm-sha256',
      v2Preview.approval.sha256,
      '--json',
    ],
    { cwd },
  );
  assert.equal(staleCandidate.status, 1);
  const staleCandidateEnvelope = parseJsonOutput(staleCandidate);
  assertErrorEnvelope(staleCandidateEnvelope);
  assert.equal(staleCandidateEnvelope.code, 'PUBLIC_PREVIEW_MISMATCH');
  assert.deepEqual(treeHashes(target), targetV1, 'stale candidate digest must not partially overwrite target');

  // Recreate byte-identical revision 2 with the original digest: it applies.
  const candidate2b = path.join(dir, 'candidate2b');
  fs.cpSync(target, candidate2b, { recursive: true });
  const manifest2b = readManifest(candidate2b);
  manifest2b.revision = 2;
  manifest2b.documents[0].title = 'Guide v2';
  writeManifest(candidate2b, manifest2b);
  fs.appendFileSync(path.join(candidate2b, 'MENU.md'), '\nComplete v2 content with a unique marker V2_MARKER_91.\n');
  const appliedResult = runCli(
    [
      'restaurant',
      'publish',
      '--candidate',
      candidate2b,
      '--target',
      target,
      '--apply',
      '--confirm-sha256',
      v2Preview.approval.sha256,
      '--json',
    ],
    { cwd },
  );
  assert.equal(appliedResult.status, 0, appliedResult.stderr);
  const applied = parseJsonOutput(appliedResult);
  assert.equal(applied.ok, true);
  assert.equal(applied.mode, 'applied');
  assert.equal(applied.revision, 2);
  assert.equal(applied.previous.revision, 1);
  assert.equal(fs.readFileSync(path.join(target, 'MENU.md'), 'utf8'), v2Body);
  assert.deepEqual(treeHashes(target), treeHashes(candidate2b));
  assert.equal(fs.existsSync(path.join(target, 'docs', 'old-guide.md')), false);
  assert.deepEqual(leftoverNames(dir, 'target'), []);

  const statusResult = runCli(['restaurant', 'status', '--restaurant', target, '--json'], { cwd });
  assert.equal(statusResult.status, 0, statusResult.stderr);
  const status = parseJsonOutput(statusResult);
  assert.equal(status.valid, true);
  assert.equal(status.mode, 'standard');
  assert.equal(status.project, 'demo');
  assert.equal(status.revision, 2);
  assert.equal(status.document_count, 1);
});
