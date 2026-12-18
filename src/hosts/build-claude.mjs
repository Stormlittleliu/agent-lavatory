#!/usr/bin/env node
import { constants, realpathSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveLocalProject } from '../core/local-project.mjs';
import { resolveProject } from '../core/project.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const templateDir = path.join(packageRoot, 'claude');
const launcherPath = path.join(packageRoot, 'launcher.mjs');
const hookScriptPath = path.join(packageRoot, 'claude-residue-hook.mjs');

const DEFAULT_PLUGIN_NAME = 'mcp-agent-lavatory';
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ALLOWED_PLUGIN_FIELDS = [
  'name',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
];
const BOOLEAN_FLAGS = new Set(['--enable-history', '--enable-capture']);
const VALUE_FLAGS = new Set(['--allow-projects', '--data-dir', '--plugin-name']);
const USAGE =
  'Usage: node build-claude.mjs <absolute-existing-project-dir> <absolute-new-output-dir> [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <absolute-dir>] [--plugin-name <name>]';

function comparePath(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSameOrInside(target, parent) {
  const relative = path.relative(comparePath(parent), comparePath(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function canonicalizeForContainment(targetPath) {
  const absolute = path.resolve(targetPath);
  let current = absolute;
  const suffix = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return suffix.length > 0 ? path.join(real, ...suffix.reverse()) : real;
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

function requireAbsolute(label, value) {
  if (typeof value !== 'string' || value.trim() === '' || !path.isAbsolute(value)) {
    throw new Error(`${label} must be an absolute path: ${value ?? '(missing)'}`);
  }
  return path.resolve(value);
}

async function requireFile(filePath, label) {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    throw new Error(`${label} does not exist: ${filePath}`);
  }
  if (!info.isFile()) throw new Error(`${label} is not a file: ${filePath}`);
}

async function requireDirectory(directoryPath, label) {
  let info;
  try {
    info = await stat(directoryPath);
  } catch {
    throw new Error(`${label} does not exist: ${directoryPath}`);
  }
  if (!info.isDirectory()) throw new Error(`${label} is not a directory: ${directoryPath}`);
}

async function ensureFreshOutput(outDir) {
  try {
    await lstat(outDir);
    throw new Error(`Output directory already exists: ${outDir}`);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  await mkdir(path.dirname(outDir), { recursive: true });
  try {
    await mkdir(outDir);
  } catch (error) {
    if (error?.code === 'EEXIST') throw new Error(`Output directory already exists: ${outDir}`);
    throw error;
  }
}

async function copyDirectory(source, destination) {
  const entries = await readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      await mkdir(to);
      await copyDirectory(from, to);
    } else if (entry.isFile()) {
      await copyFile(from, to, constants.COPYFILE_EXCL);
    } else {
      throw new Error(`Unsupported template entry: ${from}`);
    }
  }
}

function parseArgs(argv) {
  const positionals = [];
  const seenFlags = new Set();
  const values = new Map();
  let enableHistory = false;
  let enableCapture = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('-')) {
      const eqIndex = arg.indexOf('=');
      if (eqIndex !== -1) {
        const flag = arg.slice(0, eqIndex);
        const inlineValue = arg.slice(eqIndex + 1);
        if (BOOLEAN_FLAGS.has(flag)) {
          throw new Error(`Option ${flag} does not accept a value\n${USAGE}`);
        }
        if (!VALUE_FLAGS.has(flag)) {
          throw new Error(`Unknown option: ${flag}\n${USAGE}`);
        }
        if (seenFlags.has(flag)) {
          throw new Error(`Duplicate option: ${flag}\n${USAGE}`);
        }
        seenFlags.add(flag);
        if (inlineValue.length === 0) {
          throw new Error(`Missing value for ${flag}\n${USAGE}`);
        }
        values.set(flag, inlineValue);
      } else if (BOOLEAN_FLAGS.has(arg)) {
        if (seenFlags.has(arg)) {
          throw new Error(`Duplicate option: ${arg}\n${USAGE}`);
        }
        seenFlags.add(arg);
        if (arg === '--enable-history') enableHistory = true;
        if (arg === '--enable-capture') enableCapture = true;
      } else if (VALUE_FLAGS.has(arg)) {
        if (seenFlags.has(arg)) {
          throw new Error(`Duplicate option: ${arg}\n${USAGE}`);
        }
        seenFlags.add(arg);
        const next = argv[i + 1];
        if (next === undefined || next.length === 0 || next.startsWith('-')) {
          throw new Error(`Missing value for ${arg}\n${USAGE}`);
        }
        i += 1;
        values.set(arg, next);
      } else {
        throw new Error(`Unknown option: ${arg}\n${USAGE}`);
      }
    } else {
      positionals.push(arg);
    }
  }

  if (positionals.length !== 2) {
    throw new Error(USAGE);
  }

  const allowList = [];
  if (values.has('--allow-projects')) {
    const raw = values.get('--allow-projects');
    const seen = new Set();
    for (const part of raw.split(',')) {
      const entry = part.trim();
      if (!PROJECT_ID_RE.test(entry)) {
        throw new Error(
          `Invalid project ID in --allow-projects: "${entry}" (must match ${PROJECT_ID_RE})`,
        );
      }
      if (!seen.has(entry)) {
        seen.add(entry);
        allowList.push(entry);
      }
    }
  }

  const dataDir = values.has('--data-dir')
    ? requireAbsolute('Data directory', values.get('--data-dir'))
    : null;

  const pluginName = values.has('--plugin-name')
    ? values.get('--plugin-name')
    : DEFAULT_PLUGIN_NAME;
  if (!PLUGIN_NAME_RE.test(pluginName)) {
    throw new Error(
      `Invalid --plugin-name: "${pluginName}" (must match ${PLUGIN_NAME_RE})`,
    );
  }

  return {
    projectArg: positionals[0],
    outArg: positionals[1],
    enableHistory,
    enableCapture,
    allowList,
    dataDir,
    pluginName,
  };
}

function buildPluginManifest(templatePlugin, pluginName) {
  if (!templatePlugin || typeof templatePlugin !== 'object' || Array.isArray(templatePlugin)) {
    throw new Error('claude/.claude-plugin/plugin.json must be a JSON object');
  }
  const manifest = {};
  for (const field of ALLOWED_PLUGIN_FIELDS) {
    if (Object.hasOwn(templatePlugin, field)) {
      manifest[field] = templatePlugin[field];
    }
  }
  manifest.name = pluginName;
  return manifest;
}

function buildCaptureWrapper({ hookScriptUrl, dataDir, captureProjectsCsv, localRoot = null }) {
  const lines = [
    `import { main } from ${JSON.stringify(hookScriptUrl)};`,
    '',
    'const env = { ...process.env };',
  ];
  if (dataDir !== null) {
    lines.push(
      `if (!env.LAVATORY_HOME && !env.PROJECT_DOCS_HOME) env.LAVATORY_HOME = ${JSON.stringify(dataDir)};`,
    );
  }
  if (localRoot !== null) {
    lines.push(
      `if (!env.LAVATORY_ROOT) env.LAVATORY_ROOT = ${JSON.stringify(localRoot)};`,
    );
  }
  if (captureProjectsCsv !== null) {
    lines.push(
      `if (!env.LAVATORY_CAPTURE_PROJECTS) env.LAVATORY_CAPTURE_PROJECTS = ${JSON.stringify(captureProjectsCsv)};`,
    );
  }
  lines.push('await main(env);', '');
  return lines.join('\n');
}

function buildHooksConfig(execPath) {
  const command = `"${execPath}" "\${CLAUDE_PLUGIN_ROOT}/hooks/capture.mjs"`;
  const syncEntry = () => ({ type: 'command', command, timeout: 10 });
  const asyncEntry = () => ({ type: 'command', command, timeout: 10, async: true });
  const unmatchered = (entryFn) => [{ hooks: [entryFn()] }];
  const matchered = (entryFn) => [{ matcher: '*', hooks: [entryFn()] }];
  return {
    hooks: {
      SessionStart: unmatchered(syncEntry),
      UserPromptSubmit: unmatchered(asyncEntry),
      PreToolUse: matchered(asyncEntry),
      PostToolUse: matchered(asyncEntry),
      PostToolUseFailure: matchered(asyncEntry),
      SubagentStart: unmatchered(asyncEntry),
      SubagentStop: unmatchered(syncEntry),
      Stop: unmatchered(syncEntry),
      PreCompact: unmatchered(asyncEntry),
      PostCompact: unmatchered(asyncEntry),
      SessionEnd: unmatchered(syncEntry),
    },
  };
}

export async function main() {
  const {
    projectArg,
    outArg,
    enableHistory,
    enableCapture,
    allowList,
    dataDir,
    pluginName,
  } = parseArgs(process.argv.slice(2));

  const projectDir = requireAbsolute('Project directory', projectArg);
  const outDir = requireAbsolute('Output directory', outArg);

  await requireDirectory(projectDir, 'Project directory');
  await requireDirectory(templateDir, 'claude template directory');
  await requireFile(launcherPath, 'launcher.mjs');
  if (enableCapture) {
    await requireFile(hookScriptPath, 'claude-residue-hook.mjs');
  }

  const [canonicalOutDir, canonicalTemplateDir, canonicalPackageRoot] = await Promise.all([
    canonicalizeForContainment(outDir),
    realpath(templateDir),
    realpath(packageRoot),
  ]);

  if (isSameOrInside(canonicalOutDir, canonicalTemplateDir)) {
    throw new Error('Output directory must not be the claude template directory or inside it');
  }
  if (isSameOrInside(canonicalOutDir, canonicalPackageRoot)) {
    throw new Error('Output directory must be outside the source package directory');
  }

  const local = resolveLocalProject({ cwd: projectDir, env: {} });
  const resolvedProject = local !== null ? local.project : resolveProject({ cwd: projectDir, env: {} });
  if (typeof resolvedProject !== 'string' || !PROJECT_ID_RE.test(resolvedProject)) {
    throw new Error(`resolveProject did not return a valid project identifier for ${projectDir}`);
  }

  const templatePluginRaw = await readFile(
    path.join(templateDir, '.claude-plugin', 'plugin.json'),
    'utf8',
  );
  const templatePlugin = JSON.parse(templatePluginRaw);
  const pluginManifest = buildPluginManifest(templatePlugin, pluginName);

  const mcpEnv = {};
  if (local !== null) {
    mcpEnv.LAVATORY_ROOT = local.root;
  }
  mcpEnv.LAVATORY_PROJECT = resolvedProject;
  if (enableHistory) {
    mcpEnv.LAVATORY_HISTORY = '1';
  }
  if (allowList.length > 0) {
    mcpEnv.LAVATORY_ALLOW_PROJECTS = allowList.join(',');
  }
  if (dataDir !== null) {
    mcpEnv.LAVATORY_HOME = dataDir;
  }

  const mcpConfig = {
    mcpServers: {
      [pluginName]: {
        command: process.execPath,
        args: [launcherPath],
        env: mcpEnv,
      },
    },
  };

  await ensureFreshOutput(outDir);
  await copyDirectory(templateDir, outDir);

  const templateKeys = Object.keys(templatePlugin);
  const hasDisallowedKey = templateKeys.some((key) => !ALLOWED_PLUGIN_FIELDS.includes(key));
  if (pluginName !== templatePlugin.name || hasDisallowedKey) {
    await writeFile(
      path.join(outDir, '.claude-plugin', 'plugin.json'),
      `${JSON.stringify(pluginManifest, null, 2)}\n`,
      'utf8',
    );
  }

  await writeFile(
    path.join(outDir, '.mcp.json'),
    `${JSON.stringify(mcpConfig, null, 2)}\n`,
    'utf8',
  );

  if (enableCapture) {
    const captureProjectsCsv = [...new Set([resolvedProject, ...allowList])].join(',');
    const captureWrapper = buildCaptureWrapper({
      hookScriptUrl: pathToFileURL(hookScriptPath).href,
      dataDir,
      captureProjectsCsv,
      localRoot: local !== null ? local.root : null,
    });
    const hooksConfig = buildHooksConfig(process.execPath);

    await mkdir(path.join(outDir, 'hooks'), { recursive: true });
    await writeFile(path.join(outDir, 'hooks', 'capture.mjs'), captureWrapper, 'utf8');
    await writeFile(
      path.join(outDir, 'hooks', 'hooks.json'),
      `${JSON.stringify(hooksConfig, null, 2)}\n`,
      'utf8',
    );
  }

  console.log(`Generated Claude Code plugin at ${outDir}`);
  if (local !== null) {
    console.log('mode: local');
    console.log(`root: ${local.root}`);
  }
  console.log(`project: ${resolvedProject}`);
  console.log(`plugin: ${pluginName}`);
  console.log(`history: ${enableHistory ? 'enabled' : 'disabled'}`);
  console.log(`capture: ${enableCapture ? 'enabled' : 'disabled'}`);
}

export async function runMain(label = 'build-claude') {
  try {
    await main();
  } catch (error) {
    console.error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

const isDirect = Boolean(process.argv[1]) && (() => {
  try {
    const a = realpathSync.native(path.resolve(process.argv[1]));
    const b = realpathSync.native(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
})();
if (isDirect) {
  await runMain();
}
