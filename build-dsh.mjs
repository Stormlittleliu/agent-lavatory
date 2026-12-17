#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLocalProject } from './local-project.mjs';
import { resolveProject } from './project.mjs';

const packageRoot = path.dirname(fileURLToPath(import.meta.url));
const templateDir = path.join(packageRoot, 'dsh');
const launcherPath = path.join(packageRoot, 'launcher.mjs');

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

async function main() {
  const [projectArg, outArg, ...extra] = process.argv.slice(2);
  if (!projectArg || !outArg || extra.length > 0) {
    throw new Error('Usage: node build-dsh.mjs <absolute-existing-project-dir> <absolute-new-output-dir>');
  }

  const projectDir = requireAbsolute('Project directory', projectArg);
  const outDir = requireAbsolute('Output directory', outArg);

  await requireDirectory(projectDir, 'Project directory');
  await requireDirectory(templateDir, 'dsh template directory');
  await requireFile(launcherPath, 'launcher.mjs');

  const [canonicalOutDir, canonicalTemplateDir, canonicalPackageRoot] = await Promise.all([
    canonicalizeForContainment(outDir),
    realpath(templateDir),
    realpath(packageRoot)
  ]);

  if (isSameOrInside(canonicalOutDir, canonicalTemplateDir)) {
    throw new Error('Output directory must not be the dsh template directory or inside it');
  }
  if (isSameOrInside(canonicalOutDir, canonicalPackageRoot)) {
    throw new Error('Output directory must be outside the source package directory');
  }

  const local = resolveLocalProject({ cwd: projectDir, env: {} });
  const projectId = local !== null ? local.project : resolveProject({ cwd: projectDir, env: {} });
  if (typeof projectId !== 'string' || projectId.trim() === '') {
    throw new Error(`resolveProject did not return a project identifier for ${projectDir}`);
  }
  const env =
    local !== null
      ? {
          LAVATORY_ROOT: local.root,
          LAVATORY_PROJECT: local.project,
        }
      : {
          LAVATORY_PROJECT: projectId,
        };
  const suffix = projectSuffix(projectDir);
  const patch = [
    {
      insert: [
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
            toolCallTimeoutMs: 60000
          }
        }
      ]
    }
  ];

  await ensureFreshOutput(outDir);
  await copyDirectory(templateDir, outDir);
  await writeFile(path.join(outDir, 'cordis.patch.yml'), `${JSON.stringify(patch, null, 2)}\n`, 'utf8');
  console.log(`Generated DSH bundle at ${outDir}`);
  console.log(`serverName: lavatory_${suffix}`);
}

main().catch((error) => {
  console.error(`build-dsh: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
