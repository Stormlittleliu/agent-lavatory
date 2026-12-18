import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DEFAULT_PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;

const INIT_USAGE = 'Usage: lavatory init [project|generic|antigravity|claude|codex|dsh] [options]';
const GENERIC_USAGE =
  'Usage: lavatory init generic [--enable-history] [--project <id>] [--allow-projects <id1,id2>] [--data-dir <abs-dir>] [--npx]';
const CODEX_USAGE = 'Usage: lavatory init codex [--node <path>] [--repo <path>]';

const GENERIC_BOOLEAN_FLAGS = new Set(['--enable-history', '--npx']);
const GENERIC_VALUE_FLAGS = new Set(['--project', '--allow-projects', '--data-dir']);
const CODEX_VALUE_FLAGS = new Set(['--node', '--repo']);

function parseFlags(args, { booleanFlags, valueFlags }) {
  const seenFlags = new Set();
  const booleans = new Set();
  const values = new Map();

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (typeof arg !== 'string' || !arg.startsWith('-')) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }

    const eqIndex = arg.indexOf('=');
    if (eqIndex !== -1) {
      const flag = arg.slice(0, eqIndex);
      const inlineValue = arg.slice(eqIndex + 1);
      if (booleanFlags.has(flag)) {
        throw new Error(`Option ${flag} does not accept a value`);
      }
      if (!valueFlags.has(flag)) {
        throw new Error(`Unknown option: ${flag}`);
      }
      if (seenFlags.has(flag)) {
        throw new Error(`Duplicate option: ${flag}`);
      }
      seenFlags.add(flag);
      if (inlineValue.trim().length === 0) {
        throw new Error(`Missing value for ${flag}`);
      }
      values.set(flag, inlineValue);
    } else if (booleanFlags.has(arg)) {
      if (seenFlags.has(arg)) {
        throw new Error(`Duplicate option: ${arg}`);
      }
      seenFlags.add(arg);
      booleans.add(arg);
    } else if (valueFlags.has(arg)) {
      if (seenFlags.has(arg)) {
        throw new Error(`Duplicate option: ${arg}`);
      }
      seenFlags.add(arg);
      const next = args[i + 1];
      if (next === undefined || next.trim().length === 0 || next.startsWith('-')) {
        throw new Error(`Missing value for ${arg}`);
      }
      i += 1;
      values.set(arg, next);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return { booleans, values };
}

function runGeneric(rest, { execPath, packageRoot, stdout, stderr }) {
  try {
    const { booleans, values } = parseFlags(rest, {
      booleanFlags: GENERIC_BOOLEAN_FLAGS,
      valueFlags: GENERIC_VALUE_FLAGS,
    });

    const useNpx = booleans.has('--npx');
    const enableHistory = booleans.has('--enable-history');

    let project = null;
    if (values.has('--project')) {
      const rawProject = values.get('--project');
      if (!PROJECT_ID_RE.test(rawProject)) {
        throw new Error(
          `Invalid --project: "${rawProject}" (must match ${PROJECT_ID_RE})`,
        );
      }
      project = rawProject;
    }

    const allowList = [];
    if (values.has('--allow-projects')) {
      const rawAllow = values.get('--allow-projects');
      const seen = new Set();
      for (const part of rawAllow.split(',')) {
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

    let dataDir = null;
    if (values.has('--data-dir')) {
      const rawDataDir = values.get('--data-dir');
      if (rawDataDir.trim() === '' || !path.isAbsolute(rawDataDir)) {
        throw new Error(`--data-dir must be an absolute path: ${rawDataDir}`);
      }
      dataDir = path.resolve(rawDataDir);
    }

    const serverConfig = useNpx
      ? {
          command: 'npx',
          args: ['-y', 'mcp-agent-lavatory'],
        }
      : {
          command: execPath,
          args: [path.join(packageRoot, 'launcher.mjs')],
        };

    const env = {};
    if (project !== null) {
      env.LAVATORY_PROJECT = project;
    }
    if (allowList.length > 0) {
      env.LAVATORY_ALLOW_PROJECTS = allowList.join(',');
    }
    if (dataDir !== null) {
      env.LAVATORY_HOME = dataDir;
    }
    if (enableHistory) {
      env.LAVATORY_HISTORY = '1';
    }
    if (Object.keys(env).length > 0) {
      serverConfig.env = env;
    }

    const payload = {
      mcpServers: {
        'mcp-agent-lavatory': serverConfig,
      },
    };
    stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`lavatory init generic: ${message}\n${GENERIC_USAGE}\n`);
    return 1;
  }
}

function renderCodexValue(value, nodePath, repoPath) {
  if (typeof value === 'string') {
    return value.replace(/<NODE_EXE>|<REPO_ROOT>/g, (match) =>
      match === '<NODE_EXE>' ? nodePath : repoPath,
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => renderCodexValue(item, nodePath, repoPath));
  }
  if (value && typeof value === 'object') {
    const copy = {};
    for (const [k, v] of Object.entries(value)) {
      copy[k] = renderCodexValue(v, nodePath, repoPath);
    }
    return copy;
  }
  return value;
}

function runCodex(rest, { execPath, packageRoot, stdout, stderr }) {
  try {
    const { values } = parseFlags(rest, {
      booleanFlags: new Set(),
      valueFlags: CODEX_VALUE_FLAGS,
    });

    const nodePath = values.has('--node') ? values.get('--node') : execPath;
    const repoPath = values.has('--repo') ? values.get('--repo') : packageRoot;

    if (typeof nodePath !== 'string' || nodePath.trim().length === 0) {
      throw new Error('--node must be a non-empty string');
    }
    if (typeof repoPath !== 'string' || repoPath.trim().length === 0) {
      throw new Error('--repo must be a non-empty string');
    }

    const normalizedRepoPath =
      repoPath.length > 1 && /[\\/]$/.test(repoPath) && !/^[a-zA-Z]:[\\/]$/.test(repoPath)
        ? repoPath.replace(/[\\/]+$/, '')
        : repoPath;

    const templatePath = path.join(packageRoot, 'codex-hooks.example.json');
    const raw = fs.readFileSync(templatePath, 'utf8');
    const parsed = JSON.parse(raw);
    const rendered = renderCodexValue(parsed, nodePath, normalizedRepoPath);

    if (
      rendered &&
      typeof rendered === 'object' &&
      !Array.isArray(rendered) &&
      typeof rendered.description === 'string'
    ) {
      rendered.description =
        'Generated user-level Codex hooks for automatic mcp-agent-lavatory residue capture. Review paths before copying into hooks.json, then review and trust the hooks with /hooks. Keep any existing notify setting unchanged.';
    }

    stdout.write(`${JSON.stringify(rendered, null, 2)}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`lavatory init codex: ${message}\n${CODEX_USAGE}\n`);
    return 1;
  }
}

function runSubScript(scriptName, rest, { execPath, packageRoot, stdout, stderr }) {
  const scriptPath = path.join(packageRoot, scriptName);
  const inheritStdio = stdout === process.stdout && stderr === process.stderr;
  const result = spawnSync(execPath, [scriptPath, ...rest], {
    stdio: inheritStdio ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });

  if (!inheritStdio) {
    if (result.stdout) {
      stdout.write(result.stdout);
    }
    if (result.stderr) {
      stderr.write(result.stderr);
    }
  }

  if (result.error) {
    stderr.write(`lavatory init: ${result.error.message}\n`);
    return 1;
  }
  return typeof result.status === 'number' ? result.status : 1;
}

export function runInitCommand(
  args = [],
  {
    execPath = process.execPath,
    packageRoot = DEFAULT_PACKAGE_ROOT,
    stdout = process.stdout,
    stderr = process.stderr,
  } = {},
) {
  if (!Array.isArray(args) || args.length === 0) {
    stderr.write(`${INIT_USAGE}\n`);
    return 1;
  }

  const [target, ...rest] = args;
  const ctx = { execPath, packageRoot, stdout, stderr };

  switch (target) {
    case 'generic':
      return runGeneric(rest, ctx);
    case 'antigravity':
      return runSubScript('build-antigravity.mjs', rest, ctx);
    case 'claude':
      return runSubScript('build-claude.mjs', rest, ctx);
    case 'dsh':
      return runSubScript('build-dsh.mjs', rest, ctx);
    case 'codex':
      if (rest.length > 0 && !rest[0].startsWith('-')) {
        return runSubScript('build-codex.mjs', rest, ctx);
      }
      return runCodex(rest, ctx);
    default:
      stderr.write(`lavatory init: unknown target "${target}"\n${INIT_USAGE}\n`);
      return 1;
  }
}
