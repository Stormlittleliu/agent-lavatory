import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { apply as applyObserver } from '../dsh-residue-observer/index.js';
import { initLocalProject } from '../src/core/local-project.mjs';
import { resolveProject } from '../src/core/project.mjs';
import { openResidueStore } from '../src/capture/residue.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const BUILD_SCRIPT = path.join(REPO_ROOT, 'build-dsh.mjs');
const LAUNCHER_PATH = path.join(REPO_ROOT, 'launcher.mjs');
const TEMPLATE_DIR = path.join(REPO_ROOT, 'dsh');
const ROOT_PACKAGE_PATH = path.join(REPO_ROOT, 'package.json');
const ROOT_PATCH_PATH = path.join(REPO_ROOT, 'dsh-bundle.patch.yml');
const GENERATOR_SOURCE_PATH = path.join(REPO_ROOT, 'src', 'hosts', 'build-dsh.mjs');

const DSH_TEXT_FILES = [
  'dsh/README.md',
  'dsh/docs/DETAIL.md',
  'dsh/docs/DETAIL.zh.md',
  'dsh/locale/en.json',
  'dsh/locale/zh.json',
  'dsh-residue-observer/README.md',
];

// Final user-facing DSH copy must not drift back to temporary
// release-preparation notices or to the retired profile-option ordering of
// the DSH plugin command (DSH 0.3.0-rc.4 reads --profile before the pnpm args).
const DSH_FORBIDDEN_TERMS = [
  [/release[- ]prepar/i, 'release-preparation wording'],
  [/not (?:yet )?published|unpublished|尚未上\s*npm|尚未发布|未发布|暂不可用|尚未可用/i, 'temporary unavailability wording'],
  [/发布准备|经批准|获批|\bafter approval\b|\bapproved\b/i, 'approval-gated wording'],
  [/not independently verified|未单独验证/i, 'internal verification caveat'],
  [/\bdsh\s+plugin\s+add\b[^\n]*--profile/i, 'misplaced dsh plugin profile option'],
  [/\bdraft\b|草稿|release-preview/i, 'draft or preview wording'],
  [/LV\d{3}-[A-Z0-9-]+/, 'internal task identifier'],
];

function runBuild(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BUILD_SCRIPT, ...args], {
      cwd: REPO_ROOT,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

async function makeTempRoot(t, prefix = 'lavatory-dsh-') {
  const created = await mkdtemp(path.join(tmpdir(), prefix));
  const root = await realpath(created);
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return root;
}

async function makeProject(root, name = 'target-project') {
  const projectDir = path.join(root, name);
  await mkdir(path.join(projectDir, '.git'), { recursive: true });
  return projectDir;
}

function makeObserverContext() {
  const listeners = new Map();
  const ctx = {
    on(eventName, handler) {
      listeners.set(eventName, handler);
      return () => listeners.delete(eventName);
    },
  };
  return { ctx, listeners };
}

test('generates a single-project bundle with the expected patch and template files', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Target Project');
  const outDir = path.join(root, 'generated bundle');

  const result = await runBuild([projectDir, outDir]);
  assert.equal(result.code, 0, result.stderr);

  const expectedProject = resolveProject({ cwd: projectDir, env: {} });
  const rawPatch = await readFile(path.join(outDir, 'cordis.patch.yml'), 'utf8');
  const patch = JSON.parse(rawPatch);
  assert.ok(Array.isArray(patch));
  assert.equal(patch.length, 1);
  assert.ok(Array.isArray(patch[0].insert));
  assert.equal(patch[0].insert.length, 1);

  const row = patch[0].insert[0];
  assert.equal(row.id, 'mcp-agent-lavatory');
  assert.equal(row.name, '@deepseek-ai/dsh-mcp-client');
  assert.equal(row.config.serverName, 'lavatory_target_project');
  assert.equal(row.config.transport, 'stdio');
  assert.equal(row.config.command, process.execPath);
  assert.deepEqual(row.config.args, [LAUNCHER_PATH]);
  assert.equal(row.config.cwd, path.resolve(projectDir));
  assert.deepEqual(row.config.env, {
    LAVATORY_PROJECT: expectedProject,
  });
  assert.equal(Object.hasOwn(row.config.env, 'LAVATORY_HOME'), false);
  assert.equal(Object.hasOwn(row.config.env, 'LAVATORY_HISTORY'), false);
  assert.equal(Object.hasOwn(row.config.env, 'LAVATORY_ALLOW_PROJECTS'), false);
  assert.equal(Object.hasOwn(row.config.env, 'LAVATORY_ROOT'), false);
  assert.equal(row.config.failOnStartupError, true);
  assert.equal(row.config.toolCallTimeoutMs, 60000);

  assert.match(
    result.stdout,
    new RegExp(`Generated DSH bundle at ${outDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  );
  assert.match(result.stdout, new RegExp(`project: ${expectedProject}`));
  assert.match(result.stdout, /serverName: lavatory_target_project/);
  assert.match(result.stdout, /history: disabled/);
  assert.match(result.stdout, /capture: disabled/);

  for (const relative of [
    'package.json',
    'README.md',
    'icon.svg',
    'locale/en.json',
    'locale/zh.json',
    'docs/DETAIL.md',
    'docs/DETAIL.zh.md',
    'docs/preview.svg',
  ]) {
    assert.equal(existsSync(path.join(outDir, relative)), true, `${relative} must be copied`);
  }
  const copiedPackage = JSON.parse(await readFile(path.join(outDir, 'package.json'), 'utf8'));
  assert.equal(copiedPackage.name, '@local/mcp-agent-lavatory');
  assert.equal(copiedPackage.version, '0.2.1');
  assert.equal(copiedPackage.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(
    JSON.stringify(copiedPackage.files),
    JSON.stringify(['cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg', 'README.md']),
  );
  const observerPkg = JSON.parse(
    await readFile(path.join(REPO_ROOT, 'dsh-residue-observer', 'package.json'), 'utf8'),
  );
  assert.equal(observerPkg.version, '0.2.1');
  assert.equal(await readFile(path.join(TEMPLATE_DIR, 'cordis.patch.yml'), 'utf8'), '[]\n');
});

function readJsConfigScalar(patch, field) {
  const prefix = new RegExp(`^\\s*${field}:\\s*!!js\\s+`);
  const line = patch.split(/\r?\n/).find((candidate) => prefix.test(candidate));
  assert.ok(line, `lightweight DSH patch must configure ${field} with a Loader !!js expression`);
  const raw = line.replace(prefix, '').trim();
  if (raw.startsWith('"') && raw.endsWith('"')) return JSON.parse(raw);
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
  return raw;
}

function evaluateLoaderExpression(expression, ctx) {
  // Mirrors @deepseek-ai/cordis-plugin-loader's evaluate(ctx, expr): the
  // expression is evaluated with the row's plugin context in scope.
  return new Function('ctx', `with (ctx) { return eval(${JSON.stringify(expression)}) }`)(ctx);
}

test('root npm package resolves its profile-installed CLI first and keeps the pinned npx fallback', async (t) => {
  const rootPackage = JSON.parse(await readFile(ROOT_PACKAGE_PATH, 'utf8'));
  assert.equal(rootPackage.name, 'agent-lavatory');
  assert.equal(rootPackage.version, '0.2.1');
  assert.equal(rootPackage.exports?.['./launcher.mjs'], './launcher.mjs');
  assert.equal(typeof rootPackage.dsh?.bundle?.patch, 'string');
  const patchPath = path.resolve(REPO_ROOT, rootPackage.dsh.bundle.patch);
  assert.equal(path.relative(REPO_ROOT, patchPath), 'dsh-bundle.patch.yml');
  assert.equal(patchPath, ROOT_PATCH_PATH);
  assert.equal(existsSync(patchPath), true, 'root dsh.bundle.patch must point to an existing file');

  const patch = await readFile(patchPath, 'utf8');
  const ids = [...patch.matchAll(/^\s*-\s+id:\s*([^\s#]+)\s*$/gm)].map((match) => match[1]);
  assert.deepEqual(ids, ['mcp-agent-lavatory', 'mcp-agent-lavatory-mcp']);
  assert.match(patch, /^\s*name:\s*agent-lavatory\/dsh-plugin\s*$/m);
  assert.match(patch, /^\s*name:\s*['"]?@deepseek-ai\/dsh-mcp-client['"]?\s*$/m);
  assert.match(patch, /^\s*serverName:\s*['"]?mcp-agent-lavatory['"]?\s*$/m);
  assert.match(patch, /^\s*transport:\s*['"]?stdio['"]?\s*$/m);
  assert.doesNotMatch(patch, /^\s*command:\s*['"]?npx['"]?\s*$/m, 'command must use the supported Loader expression');
  const commandExpression = readJsConfigScalar(patch, 'command');
  const argsExpression = readJsConfigScalar(patch, 'args');
  assert.match(commandExpression, /createRequire\(baseUrl\)\.resolve\('agent-lavatory\/launcher\.mjs'\)/);
  assert.match(commandExpression, /process\.execPath/);
  assert.match(argsExpression, /createRequire\(baseUrl\)\.resolve\('agent-lavatory\/launcher\.mjs'\)/);
  assert.match(argsExpression, /agent-lavatory@0\.2\.1/);
  assert.equal(`agent-lavatory@${rootPackage.version}`, 'agent-lavatory@0.2.1');

  // Local branch: a profile directory with profile/node_modules/agent-lavatory
  // installed (as dsh plugin add does) resolves to that package's launcher and
  // runs it with the current Node/Electron runtime, with no npx download.
  const root = await makeTempRoot(t, 'lavatory-dsh-profile-');
  const profileDir = path.join(root, 'profile');
  await mkdir(path.join(profileDir, 'node_modules'), { recursive: true });
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  let linked = true;
  try {
    await symlink(REPO_ROOT, path.join(profileDir, 'node_modules', 'agent-lavatory'), linkType);
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EINVAL'].includes(error?.code)) {
      linked = false;
    } else {
      throw error;
    }
  }
  if (linked) {
    const localCtx = { baseUrl: `${pathToFileURL(profileDir).href.replace(/\/?$/, '/')}` };
    assert.equal(evaluateLoaderExpression(commandExpression, localCtx), process.execPath);
    const localArgs = evaluateLoaderExpression(argsExpression, localCtx);
    assert.ok(Array.isArray(localArgs));
    assert.equal(localArgs.length, 1);
    assert.equal(await realpath(localArgs[0]), await realpath(LAUNCHER_PATH));
  }

  // Fallback branch: without a resolvable profile package (or without a
  // profile baseUrl) the pinned npx runtime is kept.
  const emptyDir = path.join(root, 'empty-profile');
  await mkdir(emptyDir);
  for (const fallbackCtx of [{ baseUrl: pathToFileURL(emptyDir).href + '/' }, {}, { baseUrl: undefined }]) {
    assert.equal(evaluateLoaderExpression(commandExpression, fallbackCtx), 'npx');
    assert.deepEqual(evaluateLoaderExpression(argsExpression, fallbackCtx), ['-y', 'agent-lavatory@0.2.1']);
  }

  const envNames = [...patch.matchAll(/^\s+([A-Z][A-Z0-9_]*):/gm)].map((match) => match[1]);
  assert.deepEqual(envNames, ['ELECTRON_RUN_AS_NODE', 'LAVATORY_HISTORY']);
  assert.match(patch, /^\s*ELECTRON_RUN_AS_NODE:\s*['"]?1['"]?\s*$/m);
  assert.match(patch, /^\s*LAVATORY_HISTORY:\s*['"]?1['"]?\s*$/m);
  assert.match(patch, /^\s*failOnStartupError:\s*false\s*$/m);
  assert.match(patch, /^\s*toolCallTimeoutMs:\s*60000\s*$/m);
  assert.doesNotMatch(patch, /^\s*-\s*['"]?agent-lavatory['"]?\s*$/m);
});

test('documents final v0.2.1 DSH routes, install commands and the read-only Restaurant entry', async () => {
  const templatePackage = JSON.parse(await readFile(path.join(TEMPLATE_DIR, 'package.json'), 'utf8'));
  assert.equal(templatePackage.version, '0.2.1');

  const docs = [
    ['dsh/README.md', path.join(TEMPLATE_DIR, 'README.md')],
    ['dsh/docs/DETAIL.md', path.join(TEMPLATE_DIR, 'docs', 'DETAIL.md')],
    ['dsh/docs/DETAIL.zh.md', path.join(TEMPLATE_DIR, 'docs', 'DETAIL.zh.md')],
  ];
  for (const [name, file] of docs) {
    const text = await readFile(file, 'utf8');
    assert.match(text, /v0\.2\.1/, `${name} must show v0.2.1`);
    assert.doesNotMatch(text, /v0\.1\.1/, `${name} must not retain v0.1.1`);
    assert.match(text, /dsh\.bundle\.patch/, `${name} must document the npm lightweight patch route`);
    assert.match(
      text,
      /dsh plugin --profile <profile> add agent-lavatory@0\.2\.1/,
      `${name} must document the verified DSH plugin install command`,
    );
    assert.match(text, /lavatory-workflow/, `${name} must name the bundled Skill`);
    assert.match(text, /ctx\.inject\(/, `${name} must document Cordis-injected optional skills registration`);
    assert.match(text, /session\/event/, `${name} must describe the passive residue observer`);
    assert.match(text, /agent-lavatory@0\.2\.1/, `${name} must document the pinned npx package`);
    assert.match(text, /node build-dsh\.mjs/, `${name} must document local generation`);
    assert.match(text, /lavatory --version/, `${name} must document the version check`);
    assert.match(text, /lavatory doctor --json/, `${name} must document the read-only doctor`);
    assert.match(text, /lavatory restaurant/, `${name} must document the public CLI entry`);
    assert.match(text, /domain:\s*"published"/, `${name} must document the explicit public MCP domain`);
    assert.match(text, /\.lavatory\//, `${name} must mention preserving project memory`);
    assert.match(text, /lavatory init/, `${name} must explain how project-local memory is initialized`);
    assert.match(text, /LAVATORY_HOME/, `${name} must say where uninitialized projects store documents`);
    assert.match(text, /lavatory capture enable/, `${name} must document the local-registry capture opt-in`);
    assert.match(text, /lavatory capture disable/, `${name} must state disable only revokes the local registry entry`);
    assert.match(text, /LAVATORY_ROOT/, `${name} must document the explicit-root capture gate`);
    assert.match(text, /LAVATORY_CAPTURE_PROJECTS/, `${name} must document the allowlist capture gate`);
    assert.match(text, /registry|注册表/i, `${name} must name the local capture registry`);
    assert.match(text, /fallback|回退/i, `${name} must document the user-level fallback gate`);
    assert.match(text, /npx -y agent-lavatory@0\.2\.1/, `${name} must pin the npx runtime to 0.2.1`);
    assert.match(text, /npm install -g agent-lavatory@0\.2\.1/, `${name} must document the global CLI install command`);
    assert.match(text, /runtime|运行时/i, `${name} must explain npx as the package-launched runtime`);
    assert.match(text, /\bglobal\b[^.\n]{0,40}CLI|全局[^。\n]{0,20}CLI/i, `${name} must distinguish the global lavatory CLI`);
    assert.match(text, /plugin\s+manager\s*\/\s*UI|插件管理器\/界面/, `${name} must direct users to the host plugin manager`);
    assert.match(
      text,
      /add the npm package `agent-lavatory@0\.2\.1`|添加 npm 包 `agent-lavatory@0\.2\.1`/,
      `${name} must document adding the pinned npm package in DSH`,
    );
    assert.match(
      text,
      /independent (?:of|from) the npm (?:wrapper|bundle|package)|独立于 npm 包装/i,
      `${name} must document local-generator independence`,
    );
    assert.match(text, /does not invoke npm\/npx|makes no npm\/npx|不调用 npm\/npx/, `${name} must state that local generation calls no npm/npx`);
    assert.match(text, /\.restaurant\/MENU\.md/, `${name} must point to the zero-install public menu`);
    assert.match(
      text,
      /with no installation|without installing anything|zero-install|无需安装|零安装/i,
      `${name} must describe the menu as zero-install`,
    );
    assert.match(text, /back up|备份/i, `${name} must document backing up local data before separate cleanup`);
  }

  const localeFiles = [
    ['dsh/locale/en.json', path.join(TEMPLATE_DIR, 'locale', 'en.json')],
    ['dsh/locale/zh.json', path.join(TEMPLATE_DIR, 'locale', 'zh.json')],
  ];
  for (const [name, file] of localeFiles) {
    const locale = JSON.parse(await readFile(file, 'utf8'));
    const description = locale.meta.description;
    assert.match(description, /v0\.2\.1/, `${name} description must show v0.2.1`);
    assert.doesNotMatch(description, /v0\.1\.1/, `${name} description must not retain v0.1.1`);
    assert.match(description, /dsh\.bundle\.patch/, `${name} must distinguish the npm lightweight route`);
    assert.match(
      description,
      /dsh plugin --profile <profile> add agent-lavatory@0\.2\.1/,
      `${name} must include the verified DSH plugin install command`,
    );
    assert.match(description, /lavatory-workflow/, `${name} must name the bundled Skill`);
    assert.match(description, /agent-lavatory@0\.2\.1/, `${name} must name the pinned npx package`);
    assert.match(description, /node build-dsh\.mjs/, `${name} must distinguish local generation`);
    assert.match(description, /lavatory doctor --json/, `${name} must document the read-only doctor`);
    assert.match(description, /domain:\s*"published"/, `${name} must document the explicit public domain`);
    assert.match(description, /lavatory init/, `${name} must explain how project-local memory is initialized`);
    assert.match(description, /LAVATORY_HOME/, `${name} must say where uninitialized projects store documents`);
    assert.match(description, /lavatory capture enable/, `${name} must document the local-registry capture opt-in`);
    assert.match(description, /lavatory capture disable/, `${name} must state disable only revokes the local registry entry`);
    assert.match(description, /LAVATORY_ROOT/, `${name} must document the explicit-root capture gate`);
    assert.match(description, /LAVATORY_CAPTURE_PROJECTS/, `${name} must document the allowlist capture gate`);
    assert.match(description, /registry|注册表/i, `${name} must name the local capture registry`);
    assert.match(description, /fallback|回退/i, `${name} must document the user-level fallback gate`);
    assert.match(description, /npx -y agent-lavatory@0\.2\.1/, `${name} must pin the npx runtime to 0.2.1`);
    assert.match(description, /npm install -g agent-lavatory@0\.2\.1/, `${name} must document the global CLI install command`);
    assert.match(description, /runtime|运行时/i, `${name} must explain npx as the package-launched runtime`);
    assert.match(description, /\bglobal\b[^.\n]{0,40}CLI|全局[^。\n]{0,20}CLI/i, `${name} must distinguish the global lavatory CLI`);
    assert.match(description, /plugin\s+manager\s*\/\s*UI|插件管理器\/界面/, `${name} must direct users to the host plugin manager`);
    assert.match(
      description,
      /add the npm package `agent-lavatory@0\.2\.1`|添加 npm 包 `agent-lavatory@0\.2\.1`/,
      `${name} must document adding the pinned npm package in DSH`,
    );
    assert.match(description, /lavatory --version/, `${name} must document the version check`);
    assert.match(
      description,
      /independent (?:of|from) the npm (?:wrapper|bundle|package)|独立于 npm 包装/i,
      `${name} must document local-generator independence`,
    );
    assert.match(description, /does not invoke npm\/npx|makes no npm\/npx|不调用 npm\/npx/, `${name} must state that local generation calls no npm/npx`);
    assert.match(description, /\.restaurant\/MENU\.md/, `${name} must point to the zero-install public menu`);
    assert.match(
      description,
      /with no installation|without installing anything|zero-install|无需安装|零安装/i,
      `${name} must describe the menu as zero-install`,
    );
    assert.match(description, /back up|备份/i, `${name} must document backing up local data before separate cleanup`);
  }

  const observerPackage = JSON.parse(
    await readFile(path.join(REPO_ROOT, 'dsh-residue-observer', 'package.json'), 'utf8'),
  );
  assert.equal(observerPackage.version, '0.2.1');
  const observerReadme = await readFile(path.join(REPO_ROOT, 'dsh-residue-observer', 'README.md'), 'utf8');
  assert.match(observerReadme, /v0\.2\.1/);
  assert.doesNotMatch(observerReadme, /v0\.1\.1/);
  assert.match(observerReadme, /dsh\.bundle\.patch/);
  assert.match(observerReadme, /dsh plugin --profile <profile> add agent-lavatory@0\.2\.1/);
  assert.match(observerReadme, /lavatory-workflow/);
  assert.match(observerReadme, /ctx\.inject\(/);
  assert.match(observerReadme, /agent-lavatory@0\.2\.1/);
  assert.match(observerReadme, /node build-dsh\.mjs/);
  assert.match(observerReadme, /lavatory --version/);
  assert.match(observerReadme, /lavatory doctor --json/);
  assert.match(observerReadme, /lavatory init/);
  assert.match(observerReadme, /LAVATORY_HOME/);
  assert.match(observerReadme, /lavatory capture enable/);
  assert.match(observerReadme, /lavatory capture disable/);
  assert.match(observerReadme, /LAVATORY_ROOT/);
  assert.match(observerReadme, /LAVATORY_CAPTURE_PROJECTS/);
  assert.match(observerReadme, /registry/i);
  assert.match(observerReadme, /fallback/i);
  assert.match(observerReadme, /lavatory restaurant/);
  assert.match(observerReadme, /domain:\s*"published"/);
  assert.match(observerReadme, /npx -y agent-lavatory@0\.2\.1/);
  assert.match(observerReadme, /npm install -g agent-lavatory@0\.2\.1/);
  assert.match(observerReadme, /runtime/i);
  assert.match(observerReadme, /\bglobal\b[^.\n]{0,40}CLI/i);
  assert.match(observerReadme, /plugin\s+manager\s*\/\s*UI/);
  assert.match(observerReadme, /add the npm package `agent-lavatory@0\.2\.1`/);
  assert.match(observerReadme, /independent (?:of|from) the npm (?:wrapper|bundle|package)/i);
  assert.match(observerReadme, /makes no npm\/npx/);
  assert.match(observerReadme, /\.restaurant\/MENU\.md/);
  assert.match(observerReadme, /with no installation|zero-install/i);
  assert.match(observerReadme, /back up/i);
});

test('DSH user-facing text keeps permanent 0.2.1 wording and no release-preparation placeholders', async () => {
  for (const relative of DSH_TEXT_FILES) {
    const text = await readFile(path.join(REPO_ROOT, relative), 'utf8');
    assert.match(text, /agent-lavatory@0\.2\.1/, `${relative} must name the pinned 0.2.1 package`);
    for (const [pattern, label] of DSH_FORBIDDEN_TERMS) {
      assert.doesNotMatch(text, pattern, `${relative} must not contain ${label}`);
    }
  }
});

test('local DSH generator stays independent of the npm lightweight bundle', async () => {
  const shim = await readFile(BUILD_SCRIPT, 'utf8');
  assert.match(shim, /from '\.\/src\/hosts\/build-dsh\.mjs'/);
  assert.match(shim, /await runMain\(\)/);
  assert.doesNotMatch(shim, /dsh-bundle\.patch\.yml|\bnpx\b|\bnpm\b|child_process|fetch\(/);
  const generator = await readFile(GENERATOR_SOURCE_PATH, 'utf8');
  assert.doesNotMatch(generator, /dsh-bundle\.patch\.yml|\bchild_process\b|\bfetch\(/);
});

test('supports --enable-history, --enable-capture, --allow-projects, and --data-dir for shared-namespace projects', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Primary DSH Repo');
  const otherProjectDir = await makeProject(root, 'Unrelated DSH Repo');
  const outDir = path.join(root, 'full options bundle');
  const dataDir = path.join(root, 'dsh data');
  const expectedProject = resolveProject({ cwd: projectDir, env: {} });
  const otherProject = resolveProject({ cwd: otherProjectDir, env: {} });
  assert.notEqual(expectedProject, otherProject);

  const result = await runBuild([
    projectDir,
    outDir,
    '--enable-history',
    '--enable-capture',
    '--allow-projects',
    'beta,gamma',
    '--data-dir',
    dataDir,
  ]);
  assert.equal(result.code, 0, result.stderr);

  assert.match(result.stdout, new RegExp(`project: ${expectedProject}`));
  assert.match(result.stdout, /serverName: lavatory_primary_dsh_repo/);
  assert.match(result.stdout, /history: enabled/);
  assert.match(result.stdout, /capture: enabled/);

  const patch = JSON.parse(await readFile(path.join(outDir, 'cordis.patch.yml'), 'utf8'));
  assert.equal(patch.length, 1);
  assert.equal(patch[0].insert.length, 2);

  const mcpRow = patch[0].insert[0];
  assert.equal(mcpRow.id, 'mcp-agent-lavatory');
  assert.deepEqual(mcpRow.config.env, {
    LAVATORY_PROJECT: expectedProject,
    LAVATORY_HISTORY: '1',
    LAVATORY_ALLOW_PROJECTS: 'beta,gamma',
    LAVATORY_HOME: path.resolve(dataDir),
  });

  const observerRow = patch[0].insert[1];
  assert.deepEqual(observerRow, {
    id: 'dsh-residue-observer',
    name: '@local/dsh-residue-observer',
    config: {
      env: {
        LAVATORY_CAPTURE_PROJECTS: `${expectedProject},beta,gamma`,
        LAVATORY_HOME: path.resolve(dataDir),
      },
    },
  });
  assert.equal(Object.hasOwn(observerRow.config.env, 'LAVATORY_PROJECT'), false);
  assert.equal(Object.hasOwn(observerRow.config.env, 'LAVATORY_ROOT'), false);

  const { ctx, listeners } = makeObserverContext();
  const dispose = applyObserver(ctx, observerRow.config);
  t.after(() => dispose());

  assert.deepEqual([...listeners.keys()], ['session/event']);
  const handler = listeners.get('session/event');

  handler(
    { id: 'dsh-shared-session', header: { id: 'dsh-shared-session', cwd: projectDir } },
    {
      type: 'user/message',
      seq: 1,
      time: 1797420000001,
      data: { turn: 1, step: 0, source: { kind: 'user' }, content: [{ type: 'text', text: 'capture me' }] },
    },
  );
  handler(
    { id: 'dsh-unrelated-session', header: { id: 'dsh-unrelated-session', cwd: otherProjectDir } },
    {
      type: 'user/message',
      seq: 1,
      time: 1797420000002,
      data: { turn: 1, step: 0, source: { kind: 'user' }, content: [{ type: 'text', text: 'skip me' }] },
    },
  );
  dispose();

  const store = openResidueStore({ dataDir });
  try {
    const allowedSessions = store.listSessions({ host: 'dsh', project: expectedProject });
    assert.equal(allowedSessions.length, 1);
    assert.equal(allowedSessions[0].session_id, 'dsh-shared-session');
    assert.equal(store.listSessions({ host: 'dsh', project: otherProject }).length, 0);
  } finally {
    store.close();
  }
  assert.equal(existsSync(path.join(dataDir, 'residue-capture-errors.jsonl')), false);

  // Without --data-dir or --allow-projects, observer env omits LAVATORY_HOME and LAVATORY_ROOT
  const minimalCaptureOut = path.join(root, 'minimal-capture');
  const minimalRes = await runBuild([projectDir, minimalCaptureOut, '--enable-capture']);
  assert.equal(minimalRes.code, 0, minimalRes.stderr);
  const minimalPatch = JSON.parse(await readFile(path.join(minimalCaptureOut, 'cordis.patch.yml'), 'utf8'));
  assert.equal(minimalPatch[0].insert.length, 2);
  assert.deepEqual(minimalPatch[0].insert[1], {
    id: 'dsh-residue-observer',
    name: '@local/dsh-residue-observer',
    config: {
      env: {
        LAVATORY_CAPTURE_PROJECTS: expectedProject,
      },
    },
  });
});

test('supports --flag=value syntax and deduplicates allow-projects across MCP and observer envs', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'eq-project');
  const outDir = path.join(root, 'eq-out');
  const dataDir = path.join(root, 'eq-data');
  const resolvedProject = resolveProject({ cwd: projectDir, env: {} });

  const result = await runBuild([
    projectDir,
    outDir,
    '--enable-capture',
    `--allow-projects=${resolvedProject},beta,gamma,beta`,
    `--data-dir=${dataDir}`,
  ]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /history: disabled/);
  assert.match(result.stdout, /capture: enabled/);

  const patch = JSON.parse(await readFile(path.join(outDir, 'cordis.patch.yml'), 'utf8'));
  assert.equal(patch[0].insert.length, 2);
  assert.deepEqual(patch[0].insert[0].config.env, {
    LAVATORY_PROJECT: resolvedProject,
    LAVATORY_ALLOW_PROJECTS: `${resolvedProject},beta,gamma`,
    LAVATORY_HOME: path.resolve(dataDir),
  });
  assert.deepEqual(patch[0].insert[1].config.env, {
    LAVATORY_CAPTURE_PROJECTS: `${resolvedProject},beta,gamma`,
    LAVATORY_HOME: path.resolve(dataDir),
  });
});

test('rejects invalid arguments, unknown/duplicate flags, missing values, and existing output without overwriting', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const freshOut = path.join(root, 'never-created');
  const fileAsProject = path.join(root, 'not-a-dir.txt');
  await writeFile(fileAsProject, 'file', 'utf8');

  const cases = [
    { args: [], pattern: /Usage: node build-dsh\.mjs/ },
    { args: [projectDir], pattern: /Usage: node build-dsh\.mjs/ },
    { args: [projectDir, freshOut, 'extra'], pattern: /Usage: node build-dsh\.mjs/ },
    { args: [projectDir, freshOut, '--unknown'], pattern: /Unknown option: --unknown/ },
    { args: [projectDir, freshOut, '--unknown=1'], pattern: /Unknown option: --unknown/ },
    { args: [projectDir, freshOut, '-x'], pattern: /Unknown option: -x/ },
    { args: [projectDir, freshOut, '--enable-history=1'], pattern: /does not accept a value/ },
    { args: [projectDir, freshOut, '--enable-capture=true'], pattern: /does not accept a value/ },
    {
      args: [projectDir, freshOut, '--enable-history', '--enable-history'],
      pattern: /Duplicate option: --enable-history/,
    },
    {
      args: [projectDir, freshOut, '--enable-capture', '--enable-capture'],
      pattern: /Duplicate option: --enable-capture/,
    },
    {
      args: [projectDir, freshOut, '--allow-projects', 'alpha', '--allow-projects=beta'],
      pattern: /Duplicate option: --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--data-dir', path.join(root, 'd1'), `--data-dir=${path.join(root, 'd2')}`],
      pattern: /Duplicate option: --data-dir/,
    },
    { args: [projectDir, freshOut, '--data-dir'], pattern: /Missing value for --data-dir/ },
    { args: [projectDir, freshOut, '--data-dir='], pattern: /Missing value for --data-dir/ },
    { args: [projectDir, freshOut, '--allow-projects'], pattern: /Missing value for --allow-projects/ },
    { args: [projectDir, freshOut, '--allow-projects='], pattern: /Missing value for --allow-projects/ },
    {
      args: [projectDir, freshOut, '--allow-projects', '--enable-history'],
      pattern: /Missing value for --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--allow-projects', 'beta,'],
      pattern: /Invalid project ID in --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--allow-projects', 'UPPER'],
      pattern: /Invalid project ID in --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--allow-projects=-bad'],
      pattern: /Invalid project ID in --allow-projects/,
    },
    {
      args: [projectDir, freshOut, '--data-dir', 'relative-data'],
      pattern: /Data directory must be an absolute path/,
    },
    { args: ['relative-project', freshOut], pattern: /Project directory must be an absolute path/ },
    { args: [projectDir, 'relative-output'], pattern: /Output directory must be an absolute path/ },
    {
      args: [path.join(root, 'missing-project'), freshOut],
      pattern: /Project directory does not exist/,
    },
    { args: [fileAsProject, freshOut], pattern: /Project directory is not a directory/ },
  ];

  for (const { args, pattern } of cases) {
    const result = await runBuild(args);
    assert.notEqual(result.code, 0, `expected failure for args: ${args.join(' ')}`);
    assert.match(result.stderr, pattern, `unexpected stderr for args: ${args.join(' ')}`);
    assert.equal(existsSync(freshOut), false);
  }

  const existingOut = path.join(root, 'existing-output');
  await mkdir(existingOut);
  const sentinel = path.join(existingOut, 'sentinel.txt');
  await writeFile(sentinel, 'keep-me', 'utf8');

  const result = await runBuild([projectDir, existingOut]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Output directory already exists/);
  assert.equal(await readFile(sentinel, 'utf8'), 'keep-me');
  assert.equal(await readFile(path.join(TEMPLATE_DIR, 'cordis.patch.yml'), 'utf8'), '[]\n');
});

test('rejects output paths inside the source package or template', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const unique = path.basename(root).replace(/[^a-zA-Z0-9_-]/g, '_');
  const insidePackage = path.join(REPO_ROOT, `build-dsh-test-output-${unique}`);
  const insideTemplate = path.join(TEMPLATE_DIR, `build-dsh-test-output-${unique}`);
  t.after(() => rm(insidePackage, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  t.after(() => rm(insideTemplate, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  let result = await runBuild([projectDir, insidePackage]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /outside the source package directory/);
  assert.equal(existsSync(insidePackage), false);

  result = await runBuild([projectDir, insideTemplate]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /dsh template directory or inside it/);
  assert.equal(existsSync(insideTemplate), false);
  assert.equal(await readFile(path.join(TEMPLATE_DIR, 'cordis.patch.yml'), 'utf8'), '[]\n');
});

test('rejects an outside-looking output that reaches the source package through a link', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root);
  const linkPath = path.join(root, 'link-to-source');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    await symlink(REPO_ROOT, linkPath, linkType);
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EINVAL'].includes(error?.code)) {
      t.skip(`directory links are unavailable in this environment: ${error.code}`);
      return;
    }
    throw error;
  }

  const leaf = `build-dsh-link-output-${path.basename(root).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const outViaLink = path.join(linkPath, leaf);
  const actualInsideSource = path.join(REPO_ROOT, leaf);
  t.after(() => rm(actualInsideSource, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  const result = await runBuild([projectDir, outViaLink]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /outside the source package directory/);
  assert.equal(existsSync(outViaLink), false);
  assert.equal(existsSync(actualInsideSource), false);
});

test('generates a local-project DSH bundle with LAVATORY_ROOT and lav-* project ID', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Local DSH Project');
  const local = initLocalProject(projectDir);
  const outDir = path.join(root, 'generated local dsh bundle');

  const result = await runBuild([projectDir, outDir]);
  assert.equal(result.code, 0, result.stderr);

  assert.match(result.stdout, /mode: local/);
  assert.match(result.stdout, new RegExp(`root: ${local.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(result.stdout, new RegExp(`project: ${local.project}`));
  assert.match(result.stdout, /serverName: lavatory_local_dsh_project/);
  assert.match(result.stdout, /history: disabled/);
  assert.match(result.stdout, /capture: disabled/);

  const patch = JSON.parse(await readFile(path.join(outDir, 'cordis.patch.yml'), 'utf8'));
  assert.ok(Array.isArray(patch));
  assert.equal(patch.length, 1);
  assert.equal(patch[0].insert.length, 1);

  const row = patch[0].insert[0];
  assert.equal(row.id, 'mcp-agent-lavatory');
  assert.equal(row.config.serverName, 'lavatory_local_dsh_project');
  assert.equal(row.config.cwd, path.resolve(projectDir));
  assert.match(local.project, /^lav-[0-9a-f]{32}$/);
  assert.deepEqual(row.config.env, {
    LAVATORY_ROOT: local.root,
    LAVATORY_PROJECT: local.project,
  });
  assert.equal(Object.hasOwn(row.config.env, 'LAVATORY_HOME'), false);
});

test('local .lavatory project with --enable-capture wires observerInsert and dual-writes residue while denying unrelated workspaces', async (t) => {
  const root = await makeTempRoot(t);
  const projectDir = await makeProject(root, 'Local Capture DSH');
  const otherGitDir = await makeProject(root, 'Other Git Repo');
  const otherLocalDir = await makeProject(root, 'Other Local Repo');
  const local = initLocalProject(projectDir);
  const otherLocal = initLocalProject(otherLocalDir);
  const outDir = path.join(root, 'local capture dsh bundle');
  const archiveDir = path.join(root, 'archive data');

  const result = await runBuild([
    projectDir,
    outDir,
    '--enable-history',
    '--enable-capture',
    '--allow-projects',
    'extra-proj',
    '--data-dir',
    archiveDir,
  ]);
  assert.equal(result.code, 0, result.stderr);

  assert.match(result.stdout, /mode: local/);
  assert.match(result.stdout, new RegExp(`project: ${local.project}`));
  assert.match(result.stdout, /history: enabled/);
  assert.match(result.stdout, /capture: enabled/);

  const patch = JSON.parse(await readFile(path.join(outDir, 'cordis.patch.yml'), 'utf8'));
  assert.equal(patch.length, 1);
  assert.equal(patch[0].insert.length, 2);

  const mcpRow = patch[0].insert[0];
  assert.deepEqual(mcpRow.config.env, {
    LAVATORY_ROOT: local.root,
    LAVATORY_PROJECT: local.project,
    LAVATORY_HISTORY: '1',
    LAVATORY_ALLOW_PROJECTS: 'extra-proj',
    LAVATORY_HOME: path.resolve(archiveDir),
  });

  const observerInsert = patch[0].insert[1];
  assert.deepEqual(observerInsert, {
    id: 'dsh-residue-observer',
    name: '@local/dsh-residue-observer',
    config: {
      env: {
        LAVATORY_CAPTURE_PROJECTS: `${local.project},extra-proj`,
        LAVATORY_ROOT: local.root,
        LAVATORY_HOME: path.resolve(archiveDir),
      },
    },
  });
  assert.equal(Object.hasOwn(observerInsert.config.env, 'LAVATORY_PROJECT'), false);

  const { ctx, listeners } = makeObserverContext();
  const dispose = applyObserver(ctx, observerInsert.config);
  t.after(() => dispose());

  assert.deepEqual([...listeners.keys()], ['session/event']);
  const handler = listeners.get('session/event');
  const sessionId = 'dsh-local-dual-write';

  handler(
    { id: sessionId, header: { id: sessionId, cwd: projectDir } },
    {
      type: 'user/message',
      seq: 1,
      time: 1797420000010,
      data: {
        turn: 1,
        step: 0,
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'inspect local dsh residue' }],
      },
    },
  );
  handler(
    { id: sessionId, header: { id: sessionId, cwd: projectDir } },
    {
      type: 'tool/call',
      seq: 2,
      time: 1797420000011,
      data: {
        turn: 1,
        step: 1,
        callId: 'call-dsh-1',
        name: 'doc_list',
        arguments: '{}',
      },
    },
  );
  handler(
    { id: 'unrelated-git-session', header: { id: 'unrelated-git-session', cwd: otherGitDir } },
    {
      type: 'user/message',
      seq: 1,
      time: 1797420000012,
      data: {
        turn: 1,
        step: 0,
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'must not capture git' }],
      },
    },
  );
  handler(
    { id: 'unrelated-local-session', header: { id: 'unrelated-local-session', cwd: otherLocalDir } },
    {
      type: 'user/message',
      seq: 1,
      time: 1797420000013,
      data: {
        turn: 1,
        step: 0,
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'must not capture other local' }],
      },
    },
  );
  dispose();

  const archiveDb = path.join(archiveDir, 'residue.sqlite');
  const localDb = path.join(projectDir, '.lavatory', 'local', 'residue.sqlite');
  const otherLocalDb = path.join(otherLocal.dataDir, 'residue.sqlite');
  assert.equal(existsSync(archiveDb), true, 'archive residue.sqlite must exist');
  assert.equal(existsSync(localDb), true, 'project local residue.sqlite must exist');
  assert.equal(existsSync(otherLocalDb), false, 'unrelated local residue.sqlite must not be created');
  assert.equal(existsSync(path.join(archiveDir, 'residue-capture-errors.jsonl')), false);

  for (const dir of [archiveDir, path.join(projectDir, '.lavatory', 'local')]) {
    const store = openResidueStore({ dataDir: dir });
    try {
      const sessions = store.listSessions({ host: 'dsh' });
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0].project, local.project);
      assert.equal(sessions[0].session_id, sessionId);
      assert.equal(sessions[0].event_count, 2);

      const events = store.readSession({
        host: 'dsh',
        session_id: sessionId,
        project: local.project,
      });
      assert.equal(events.length, 2);
      assert.equal(events[0].event_type, 'user/message');
      assert.equal(events[0].payload.content[0].text, 'inspect local dsh residue');
      assert.equal(events[1].event_type, 'tool/call');
      assert.equal(events[1].payload.name, 'doc_list');
    } finally {
      store.close();
    }
  }

  // Local project with --enable-capture and no --data-dir sets LAVATORY_ROOT without LAVATORY_HOME
  const noDataOut = path.join(root, 'local-capture-no-data');
  const noDataRes = await runBuild([projectDir, noDataOut, '--enable-capture']);
  assert.equal(noDataRes.code, 0, noDataRes.stderr);
  const noDataPatch = JSON.parse(await readFile(path.join(noDataOut, 'cordis.patch.yml'), 'utf8'));
  assert.deepEqual(noDataPatch[0].insert[1], {
    id: 'dsh-residue-observer',
    name: '@local/dsh-residue-observer',
    config: {
      env: {
        LAVATORY_CAPTURE_PROJECTS: local.project,
        LAVATORY_ROOT: local.root,
      },
    },
  });
});
