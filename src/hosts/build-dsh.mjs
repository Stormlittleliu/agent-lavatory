#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLocalProject } from '../core/local-project.mjs';
import { resolveProject } from '../core/project.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const templateDir = path.join(packageRoot, 'dsh');
const launcherPath = path.join(packageRoot, 'launcher.mjs');

const PROJECT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const BOOLEAN_FLAGS = new Set(['--enable-history', '--enable-capture']);
const VALUE_FLAGS = new Set(['--allow-projects', '--data-dir']);
const USAGE =
  'Usage: node build-dsh.mjs <absolute-existing-project-dir> <absolute-new-output-dir> [--enable-history] [--enable-capture] [--allow-projects <id1,id2>] [--data-dir <absolute-dir>]';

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

function projectSuffix(projectDir) {
  const slug = path.basename(projectDir)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32)
    .replace(/_+$/g, '');
  if (slug) return slug;
  const digest = createHash('sha256').update(projectDir).digest('hex').slice(0, 8);
  return `project_${digest}`;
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

  return {
    projectArg: positionals[0],
    outArg: positionals[1],
    enableHistory,
    enableCapture,
    allowList,
    dataDir,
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
  } = parseArgs(process.argv.slice(2));

  const projectDir = requireAbsolute('Project directory', projectArg);
  const outDir = requireAbsolute('Output directory', outArg);

  await requireDirectory(projectDir, 'Project directory');
  await requireDirectory(templateDir, 'dsh template directory');
  await requireFile(launcherPath, 'launcher.mjs');

  const [canonicalOutDir, canonicalTemplateDir, canonicalPackageRoot] = await Promise.all([
    canonicalizeForContainment(outDir),
    realpath(templateDir),
    realpath(packageRoot),
  ]);

  if (isSameOrInside(canonicalOutDir, canonicalTemplateDir)) {
    throw new Error('Output directory must not be the dsh template directory or inside it');
  }
  if (isSameOrInside(canonicalOutDir, canonicalPackageRoot)) {
    throw new Error('Output directory must be outside the source package directory');
  }

  const local = resolveLocalProject({ cwd: projectDir, env: {} });
  const projectId = local !== null ? local.project : resolveProject({ cwd: projectDir, env: {} });
  if (typeof projectId !== 'string' || !PROJECT_ID_RE.test(projectId)) {
    throw new Error(`resolveProject did not return a valid project identifier for ${projectDir}`);
  }

  const env = {};
  if (local !== null) {
    env.LAVATORY_ROOT = local.root;
  }
  env.LAVATORY_PROJECT = projectId;
  if (enableHistory) {
    env.LAVATORY_HISTORY = '1';
  }
  if (allowList.length > 0) {
    env.LAVATORY_ALLOW_PROJECTS = allowList.join(',');
  }
  if (dataDir !== null) {
    env.LAVATORY_HOME = dataDir;
  }

  const suffix = projectSuffix(projectDir);
  const insert = [
    {
      id: 'mcp-agent-lavatory',
      name: '@deepseek-ai/dsh-mcp-client',
      config: {
        serverName: `lavatory_${suffix}`,
        transport: 'stdio',
        command: process.execPath,
        args: [launcherPath],
        cwd: projectDir,
        env,
        failOnStartupError: true,
        toolCallTimeoutMs: 60000,
      },
    },
  ];

  if (enableCapture) {
    const captureProjects = [...new Set([projectId, ...allowList])];
    const observerEnv = {
      LAVATORY_CAPTURE_PROJECTS: captureProjects.join(','),
    };
    if (local !== null) {
      observerEnv.LAVATORY_ROOT = local.root;
    }
    if (dataDir !== null) {
      observerEnv.LAVATORY_HOME = dataDir;
    }
    insert.push({
      id: 'dsh-residue-observer',
      name: '@local/dsh-residue-observer',
      config: {
        env: observerEnv,
      },
    });
  }

  const patch = [{ insert }];

  await ensureFreshOutput(outDir);
  await copyDirectory(templateDir, outDir);
  await writeFile(path.join(outDir, 'cordis.patch.yml'), `${JSON.stringify(patch, null, 2)}\n`, 'utf8');
  console.log(`Generated DSH bundle at ${outDir}`);
  if (local !== null) {
    console.log('mode: local');
    console.log(`root: ${local.root}`);
  }
  console.log(`project: ${projectId}`);
  console.log(`serverName: lavatory_${suffix}`);
  console.log(`history: ${enableHistory ? 'enabled' : 'disabled'}`);
  console.log(`capture: ${enableCapture ? 'enabled' : 'disabled'}`);
}

export async function runMain(label = 'build-dsh') {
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
