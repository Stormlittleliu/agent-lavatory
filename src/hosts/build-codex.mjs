#!/usr/bin/env node
import { constants, realpathSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveLocalProject } from '../core/local-project.mjs';
import { resolveProject } from '../core/project.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const templateDir = path.join(packageRoot, 'codex');
const launcherPath = path.join(packageRoot, 'launcher.mjs');
const hookScriptPath = path.join(packageRoot, 'codex-residue-hook.mjs');

const DEFAULT_SERVER_NAME = 'mcp-agent-lavatory';
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const SERVER_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const BOOLEAN_FLAGS = new Set(['--enable-history', '--enable-capture']);
const VALUE_FLAGS = new Set(['--allow-projects', '--data-dir', '--server-name']);
const USAGE =
  'Usage: node build-codex.mjs <absolute-existing-project-dir> <absolute-new-output-dir> [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <absolute-dir>] [--server-name <name>]';

const CODEX_HOOK_EVENTS = [
  ['SessionStart', { timeout: 5 }],
  ['UserPromptSubmit', { async: true, timeout: 10 }],
  ['PreToolUse', { async: true, timeout: 10 }],
  ['PostToolUse', { async: true, timeout: 10 }],
  ['PostToolUseFailure', { async: true, timeout: 10 }],
  ['Stop', { timeout: 10 }],
  ['SubagentStart', { async: true, timeout: 10 }],
  ['SubagentStop', { timeout: 10 }],
  ['PreCompact', { async: true, timeout: 10 }],
  ['PostCompact', { async: true, timeout: 10 }],
  ['Interrupt', { timeout: 3 }],
  ['SessionEnd', { timeout: 3 }],
];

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

  const serverName = values.has('--server-name')
    ? values.get('--server-name')
    : DEFAULT_SERVER_NAME;
  if (!SERVER_NAME_RE.test(serverName)) {
    throw new Error(
      `Invalid --server-name: "${serverName}" (must match ${SERVER_NAME_RE})`,
    );
  }

  return {
    projectArg: positionals[0],
    outArg: positionals[1],
    enableHistory,
    enableCapture,
    allowList,
    dataDir,
    serverName,
  };
}

function tomlString(value) {
  return JSON.stringify(value).replace(/\x7f/g, '\\u007f');
}

function tomlTableKey(name) {
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : tomlString(name);
}

function buildMcpToml({ serverName, command, args, cwd, env }) {
  const envPairs = Object.entries(env).map(
    ([key, value]) => `${key} = ${tomlString(value)}`,
  );
  const lines = [
    `[mcp_servers.${tomlTableKey(serverName)}]`,
    `command = ${tomlString(command)}`,
    `args = [${args.map((item) => tomlString(item)).join(', ')}]`,
    `cwd = ${tomlString(cwd)}`,
    `env = { ${envPairs.join(', ')} }`,
    'enabled = true',
    '',
  ];
  return lines.join('\n');
}

function buildCaptureWrapper({ hookScriptUrl, dataDir, captureProjectsCsv, localRoot = null }) {
  const lines = [
    `import { appendCaptureError, runCodexHook } from ${JSON.stringify(hookScriptUrl)};`,
    '',
  ];
  if (dataDir !== null) {
    lines.push(
      `if (!process.env.LAVATORY_HOME && !process.env.PROJECT_DOCS_HOME) process.env.LAVATORY_HOME = ${JSON.stringify(dataDir)};`,
    );
  }
  if (localRoot !== null) {
    lines.push(
      `if (!process.env.LAVATORY_ROOT) process.env.LAVATORY_ROOT = ${JSON.stringify(localRoot)};`,
    );
  }
  if (captureProjectsCsv !== null) {
    lines.push(
      `if (!process.env.LAVATORY_CAPTURE_PROJECTS) process.env.LAVATORY_CAPTURE_PROJECTS = ${JSON.stringify(captureProjectsCsv)};`,
    );
  }
  lines.push(
    '',
    "let rawInput = '';",
    'try {',
    '  const chunks = [];',
    '  for await (const chunk of process.stdin) {',
    "    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));",
    '  }',
    "  rawInput = Buffer.concat(chunks).toString('utf8');",
    '} catch (error) {',
    '  appendCaptureError({',
    '    captured_at: new Date().toISOString(),',
    "    host: 'codex',",
    '    event_type: null,',
    "    error_code: error?.code || error?.name || 'CAPTURE_FAILED',",
    '  });',
    '}',
    'const result = runCodexHook({ rawInput, env: process.env });',
    'if (result.stdout.length > 0) process.stdout.write(result.stdout);',
    'process.exitCode = 0;',
    '',
  );
  return lines.join('\n');
}

function buildHooksConfig(execPath, outCapturePath) {
  const command = `"${execPath}" "${outCapturePath}"`;
  const commandWindows = `& "${execPath}" "${outCapturePath}"`;
  const hooks = {};
  for (const [eventName, options] of CODEX_HOOK_EVENTS) {
    const handler = {
      type: 'command',
      command,
      commandWindows,
    };
    if (options.async) {
      handler.async = true;
    }
    handler.timeout = options.timeout;
    hooks[eventName] = [{ hooks: [handler] }];
  }
  return {
    description:
      'Codex hooks for automatic mcp-agent-lavatory residue capture. Review and trust hooks with /hooks; keep any existing notify setting unchanged.',
    hooks,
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
    serverName,
  } = parseArgs(process.argv.slice(2));

  const projectDir = requireAbsolute('Project directory', projectArg);
  const outDir = requireAbsolute('Output directory', outArg);

  await requireDirectory(projectDir, 'Project directory');
  await requireDirectory(templateDir, 'codex template directory');
  await requireFile(launcherPath, 'launcher.mjs');
  await requireFile(hookScriptPath, 'codex-residue-hook.mjs');

  const [canonicalOutDir, canonicalTemplateDir, canonicalPackageRoot] = await Promise.all([
    canonicalizeForContainment(outDir),
    realpath(templateDir),
    realpath(packageRoot),
  ]);

  if (isSameOrInside(canonicalOutDir, canonicalTemplateDir)) {
    throw new Error('Output directory must not be the codex template directory or inside it');
  }
  if (isSameOrInside(canonicalOutDir, canonicalPackageRoot)) {
    throw new Error('Output directory must be outside the source package directory');
  }

  const local = resolveLocalProject({ cwd: projectDir, env: {} });
  const resolvedProject = local !== null ? local.project : resolveProject({ cwd: projectDir, env: {} });
  if (typeof resolvedProject !== 'string' || !PROJECT_ID_RE.test(resolvedProject)) {
    throw new Error(`resolveProject did not return a valid project identifier for ${projectDir}`);
  }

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

  const mcpToml = buildMcpToml({
    serverName,
    command: process.execPath,
    args: [launcherPath],
    cwd: projectDir,
    env: mcpEnv,
  });

  await ensureFreshOutput(outDir);
  await copyDirectory(templateDir, outDir);
  await writeFile(path.join(outDir, 'config.mcp.toml'), mcpToml, 'utf8');

  if (enableCapture) {
    const outCapturePath = path.join(outDir, 'hooks', 'capture.mjs');
    const captureProjectsCsv = [...new Set([resolvedProject, ...allowList])].join(',');
    const captureWrapper = buildCaptureWrapper({
      hookScriptUrl: pathToFileURL(hookScriptPath).href,
      dataDir,
      captureProjectsCsv,
      localRoot: local !== null ? local.root : null,
    });
    const hooksConfig = buildHooksConfig(process.execPath, outCapturePath);

    await mkdir(path.join(outDir, 'hooks'), { recursive: true });
    await writeFile(outCapturePath, captureWrapper, 'utf8');
    await writeFile(
      path.join(outDir, 'hooks.json'),
      `${JSON.stringify(hooksConfig, null, 2)}\n`,
      'utf8',
    );
  }

  console.log(`Generated Codex bundle at ${outDir}`);
  if (local !== null) {
    console.log('mode: local');
    console.log(`root: ${local.root}`);
  }
  console.log(`project: ${resolvedProject}`);
  console.log(`server: ${serverName}`);
  console.log(`history: ${enableHistory ? 'enabled' : 'disabled'}`);
  console.log(`capture: ${enableCapture ? 'enabled' : 'disabled'}`);
}

export async function runMain(label = 'build-codex') {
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
