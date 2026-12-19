#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openStore } from '../core/store.mjs';
import {
  preferredEnvValue,
  resolveDefaultDataDir,
  resolveProject,
} from '../core/project.mjs';
import {
  formatGuideBlock,
  parseProjectInitArgs,
  preflightEntrypointGuide,
  runInitCommand,
  writeEntrypointGuide,
} from './init-cli.mjs';
import { initLocalProject, resolveLocalProject } from '../core/local-project.mjs';
import { refreshHandoffView } from '../core/handoff-view.mjs';
import {
  disableLocalCapture,
  enableLocalCapture,
  isLocalCaptureRegistered,
  listLocalCapture,
  resolveRegistryUserDataDir,
} from '../capture/local-capture-registry.mjs';
import { computeFileAnchor } from '../core/freshness.mjs';
import { listDocsWithFreshness, readDocWithFreshness } from '../core/queries.mjs';

const PAGE_SIZE = 100;
const NL = '\n';

function formatError(err) {
  if (err instanceof Error) {
    return err.message || err.name || 'Error';
  }
  if (err && typeof err === 'object') {
    if (typeof err.code === 'string' && err.code.length > 0) {
      return typeof err.message === 'string' && err.message.length > 0
        ? `${err.code}: ${err.message}`
        : err.code;
    }
    if (typeof err.message === 'string' && err.message.length > 0) {
      return err.message;
    }
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err);
}

function isWithin(parent, child) {
  const p = process.platform === 'win32' ? parent.toLowerCase() : parent;
  const c = process.platform === 'win32' ? child.toLowerCase() : child;
  const rel = path.relative(p, c);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function isInsideLavatory(local, target) {
  if (!local) {
    return false;
  }
  const stateDir = path.join(local.root, '.lavatory');
  if (isWithin(stateDir, target)) {
    return true;
  }
  try {
    const realStateDir = fs.realpathSync(stateDir);
    return isWithin(realStateDir, target);
  } catch {
    return false;
  }
}

function pathExistsLstat(target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return false;
    }
    throw error;
  }
}

function prepareExportDir(input, local) {
  if (typeof input !== 'string' || input.length === 0) {
    throw { ok: false, code: 'EXPORT_DIR_REQUIRED' };
  }
  if (!path.isAbsolute(input)) {
    throw { ok: false, code: 'EXPORT_DIR_NOT_ABSOLUTE' };
  }

  const lexicalCwd = path.resolve(process.cwd());
  const lexicalTarget = path.resolve(input);
  if (isInsideLavatory(local, lexicalTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_INSIDE_LAVATORY' };
  }
  if (isWithin(lexicalCwd, lexicalTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_INSIDE_CWD' };
  }
  if (pathExistsLstat(lexicalTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_EXISTS' };
  }

  const parent = path.dirname(lexicalTarget);
  const base = path.basename(lexicalTarget);
  if (!base || base === '.' || base === '..') {
    throw { ok: false, code: 'EXPORT_DIR_INVALID' };
  }

  let realParent;
  try {
    realParent = fs.realpathSync(parent);
  } catch {
    throw { ok: false, code: 'EXPORT_PARENT_NOT_FOUND' };
  }
  let realCwd;
  try {
    realCwd = fs.realpathSync(lexicalCwd);
  } catch {
    realCwd = lexicalCwd;
  }

  const realTarget = path.resolve(realParent, base);
  if (isInsideLavatory(local, realTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_INSIDE_LAVATORY' };
  }
  if (isWithin(realCwd, realTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_INSIDE_CWD' };
  }
  if (pathExistsLstat(realTarget)) {
    throw { ok: false, code: 'EXPORT_DIR_EXISTS' };
  }

  let stat;
  try {
    stat = fs.statSync(realParent);
  } catch {
    throw { ok: false, code: 'EXPORT_PARENT_NOT_FOUND' };
  }
  if (!stat.isDirectory()) {
    throw { ok: false, code: 'EXPORT_PARENT_NOT_DIRECTORY' };
  }
  return realTarget;
}

function stripBody(item) {
  const copy = {};
  for (const key of Object.keys(item)) {
    if (key !== 'body') {
      copy[key] = item[key];
    }
  }
  return copy;
}

function listAll(store, projectRoot = null) {
  const all = [];
  let offset = 0;
  let total = 0;
  let archivedCount = 0;
  let archivedKeys = [];
  for (;;) {
    const res = listDocsWithFreshness(
      store,
      { limit: PAGE_SIZE, offset },
      { projectRoot },
    );
    if (!res || res.ok !== true || !Array.isArray(res.items)) {
      throw res && res.ok === false ? res : { ok: false, code: 'INVALID_LIST_RESPONSE' };
    }
    total = res.total;
    archivedCount = res.archived_count;
    archivedKeys = res.archived_keys;
    all.push(...res.items);
    offset += res.items.length;
    if (res.items.length === 0 || offset >= total) {
      break;
    }
  }
  return {
    items: all,
    total,
    archived_count: archivedCount,
    archived_keys: archivedKeys,
  };
}

function writeStdout(buf) {
  return new Promise((resolve, reject) => {
    if (!buf || buf.length === 0) {
      resolve();
      return;
    }
    try {
      process.stdout.write(buf, (error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    } catch (error) {
      reject(error);
    }
  });
}

async function writeJson(value) {
  await writeStdout(Buffer.from(JSON.stringify(value, null, 2) + NL, 'utf8'));
}

function cmdExport(store, project, targetDir) {
  const docs = store.snapshot();
  if (!Array.isArray(docs)) {
    throw { ok: false, code: 'INVALID_SNAPSHOT_RESPONSE' };
  }
  const activeDocs = docs.filter((doc) => doc && typeof doc === 'object' && doc.status === 'active');

  try {
    fs.mkdirSync(targetDir);
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      throw { ok: false, code: 'EXPORT_DIR_EXISTS' };
    }
    throw error;
  }

  try {
    const items = [];
    for (const doc of activeDocs) {
      if (typeof doc.body !== 'string') {
        throw { ok: false, code: 'INVALID_DOCUMENT' };
      }
      const buf = Buffer.from(doc.body, 'utf8');
      const fileName = 'doc-' + crypto.randomUUID() + '.md';
      fs.writeFileSync(path.join(targetDir, fileName), buf);
      const digest = crypto.createHash('sha256').update(buf).digest('hex');
      const meta = {};
      for (const key of Object.keys(doc)) {
        if (key !== 'body') {
          meta[key] = doc[key];
        }
      }
      items.push(Object.assign({}, meta, { file: fileName, sha256: digest }));
    }
    const manifest = { project, items };
    fs.writeFileSync(
      path.join(targetDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + NL,
      'utf8',
    );
  } catch (error) {
    try {
      fs.rmSync(targetDir, { recursive: true, force: true });
    } catch {
    }
    throw error;
  }
}

function findGitRoot(startDir) {
  let dir = startDir;
  for (;;) {
    const candidate = path.join(dir, '.git');
    let stat = null;
    try {
      stat = fs.statSync(candidate);
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw error;
      }
      stat = null;
    }
    if (stat && (stat.isFile() || stat.isDirectory())) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

function parseCaptureCommand(args) {
  const usage = 'Usage: lavatory capture <enable|disable|list> [--root <abs-dir>]';
  const sub = args[0];
  if (sub !== 'enable' && sub !== 'disable' && sub !== 'list') {
    throw { ok: false, code: 'USAGE', message: usage };
  }
  if (sub === 'list') {
    if (args.length !== 1) {
      throw { ok: false, code: 'USAGE', message: usage };
    }
    return { sub, root: null };
  }
  let root = null;
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--root') {
      if (root !== null) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      const next = args[i + 1];
      if (typeof next !== 'string' || next.length === 0 || next.startsWith('-')) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      root = next;
      i += 1;
    } else if (arg.startsWith('--root=')) {
      if (root !== null) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      const inline = arg.slice('--root='.length);
      if (inline.length === 0) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      root = inline;
    } else {
      throw { ok: false, code: 'USAGE', message: usage };
    }
  }
  if (root !== null && !path.isAbsolute(root)) {
    throw {
      ok: false,
      code: 'CAPTURE_ROOT_INVALID',
      message: `--root must be an absolute path: ${root}`,
    };
  }
  return { sub, root };
}

function parseRefreshArgs(args) {
  const usage = 'Usage: lavatory refresh [--dir <path>] [--json]';
  let dir = null;
  let json = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') {
      if (json) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      json = true;
    } else if (arg === '--dir') {
      if (dir !== null) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      const next = args[i + 1];
      if (typeof next !== 'string' || next.length === 0 || next.startsWith('-')) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      dir = next;
      i += 1;
    } else if (arg.startsWith('--dir=')) {
      if (dir !== null) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      const inline = arg.slice('--dir='.length);
      if (inline.length === 0) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      dir = inline;
    } else {
      throw { ok: false, code: 'USAGE', message: usage };
    }
  }
  return { dir, json };
}

function parseListArgs(args) {
  const usage = 'Usage: lavatory list [--json]';
  let json = false;
  for (const arg of args) {
    if (arg === '--json') {
      if (json) {
        throw { ok: false, code: 'USAGE', message: usage };
      }
      json = true;
    } else {
      throw { ok: false, code: 'USAGE', message: usage };
    }
  }
  return { json };
}

function parseReadArgs(args) {
  const usage = 'Usage: lavatory read <key> [--version <n>] [--json]';
  const usageError = () => ({ ok: false, code: 'USAGE', message: usage });
  const parseVersion = (raw) => {
    if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) {
      throw usageError();
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      throw usageError();
    }
    return parsed;
  };
  let key = null;
  let version;
  let versionSeen = false;
  let json = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') {
      if (json) {
        throw usageError();
      }
      json = true;
    } else if (arg === '--version') {
      if (versionSeen) {
        throw usageError();
      }
      const next = args[i + 1];
      if (typeof next !== 'string' || next.length === 0 || next.startsWith('-')) {
        throw usageError();
      }
      versionSeen = true;
      version = parseVersion(next);
      i += 1;
    } else if (arg.startsWith('--version=')) {
      if (versionSeen) {
        throw usageError();
      }
      versionSeen = true;
      version = parseVersion(arg.slice('--version='.length));
    } else if (arg.startsWith('-')) {
      throw usageError();
    } else {
      if (key !== null) {
        throw usageError();
      }
      key = arg;
    }
  }
  if (key === null || key.length === 0) {
    throw usageError();
  }
  return { key, version, json };
}

function errorEnvelope(error) {
  let code = 'ERROR';
  let message = formatError(error);
  if (error instanceof Error) {
    if (typeof error.code === 'string' && error.code.length > 0) {
      code = error.code;
    }
    if (typeof error.message === 'string' && error.message.length > 0) {
      message = error.message;
    }
  } else if (error && typeof error === 'object') {
    if (typeof error.code === 'string' && error.code.length > 0) {
      code = error.code;
    }
    if (typeof error.message === 'string' && error.message.length > 0) {
      message = error.message;
    }
  } else if (typeof error === 'string' && error.length > 0) {
    code = error;
    message = error;
  }
  if (typeof message !== 'string' || message.length === 0) {
    message = code;
  }
  return { ok: false, code, message };
}

function resolveAnchorRelPath(root, cwdReal, inputPath) {
  if (typeof inputPath !== 'string' || inputPath.length === 0 || inputPath.includes('\u0000')) {
    return inputPath;
  }
  const resolved = path.resolve(cwdReal, inputPath);
  const rel = path.relative(root, resolved);
  return path.sep === '/' ? rel : rel.split(path.sep).join('/');
}

async function run() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const key = argv[1];
  const jsonErrorCommands = new Set(['doctor', 'refresh', 'list', 'read']);
  const jsonErrorMode = jsonErrorCommands.has(cmd) && argv.includes('--json');
  let exitCode = 0;
  let store = null;

  try {
    if (cmd === 'init') {
      const initArgs = argv.slice(1);
      const first = initArgs[0];
      if (
        initArgs.length === 0 ||
        first === 'project' ||
        first === '--write-guide' ||
        (typeof first === 'string' && first.startsWith('--write-guide='))
      ) {
        const options = parseProjectInitArgs(initArgs);
        const realCwd = fs.realpathSync.native(process.cwd());
        if (options.writeGuide) {
          preflightEntrypointGuide(realCwd, options.guidePath);
        }
        const result = initLocalProject(realCwd);
        const output = { ...result, guide_snippet: formatGuideBlock() };
        if (options.writeGuide) {
          const written = writeEntrypointGuide(result.root, options.guidePath);
          output.guide_written = {
            path: written.path,
            created: written.created,
            updated: written.updated,
          };
        }
        await writeJson(output);
        return 0;
      }
      return await runInitCommand(initArgs);
    }
    if (cmd === 'refresh') {
      const options = parseRefreshArgs(argv.slice(1));
      let local;
      if (options.dir !== null) {
        const refreshEnv = { ...process.env };
        delete refreshEnv.LAVATORY_ROOT;
        local = resolveLocalProject({ cwd: path.resolve(options.dir), env: refreshEnv });
      } else {
        local = resolveLocalProject();
      }
      if (!local) {
        throw {
          ok: false,
          code: 'LAVATORY_NOT_INITIALIZED',
          message: 'Local .lavatory/ project not found; run "lavatory init" first',
        };
      }
      store = openStore({ project: local.project, dataDir: local.dataDir });
      let res;
      let closeError = null;
      try {
        res = refreshHandoffView({
          projectRoot: local.root,
          project: local.project,
          store,
        });
      } finally {
        try {
          store.close();
        } catch (error) {
          closeError = error;
          if (!options.json) {
            process.stderr.write(formatError(error) + NL);
          }
          exitCode = 1;
        }
        store = null;
      }
      if (closeError && options.json && res.ok) {
        throw closeError;
      }
      if (!res.ok) {
        const warning = res.warning || {
          code: 'HANDOFF_VIEW_REFRESH_FAILED',
          message: 'Handoff view refresh failed',
        };
        if (options.json) {
          await writeJson({
            ok: false,
            code: warning.code,
            message: warning.message,
          });
        } else {
          process.stderr.write(`${warning.code}: ${warning.message}${NL}`);
        }
      }
      if (options.json) {
        if (res.ok) {
          await writeJson(res);
        }
      } else if (res.ok) {
        await writeStdout(Buffer.from(`Refreshed: ${res.path}${NL}`, 'utf8'));
      }
      return res.ok && exitCode === 0 ? 0 : 1;
    }
    if (cmd === 'doctor') {
      if (argv.length > 2 || (argv.length === 2 && argv[1] !== '--json')) {
        throw { ok: false, code: 'USAGE', message: 'Usage: lavatory doctor [--json]' };
      }
      const asJson = argv[1] === '--json';
      const cwdReal = fs.realpathSync.native(process.cwd());
      const local = resolveLocalProject({ cwd: cwdReal, env: process.env });
      const mode = local ? 'local' : 'archive';
      const root = local ? local.root : null;
      const project = local
        ? local.project
        : resolveProject({ cwd: cwdReal, env: process.env });
      let dataDir;
      if (local) {
        dataDir = local.dataDir;
      } else {
        const configuredHome = preferredEnvValue(
          process.env,
          'LAVATORY_HOME',
          'PROJECT_DOCS_HOME',
        );
        if (configuredHome !== undefined) {
          if (!path.isAbsolute(configuredHome)) {
            throw { ok: false, code: 'LAVATORY_HOME_INVALID', message: 'LAVATORY_HOME must be an absolute path' };
          }
          dataDir = path.normalize(configuredHome);
        } else {
          dataDir = resolveDefaultDataDir();
        }
      }
      const docsDbExists = fs.existsSync(path.join(dataDir, 'docs.sqlite'));
      const residueDbExists = fs.existsSync(path.join(dataDir, 'residue.sqlite'));
      let captureRegistered = false;
      let captureRegistryError;
      if (local) {
        try {
          const userDataDir = resolveRegistryUserDataDir(process.env);
          captureRegistered = isLocalCaptureRegistered({
            root: local.root,
            project: local.project,
            userDataDir,
          });
        } catch (error) {
          captureRegistered = false;
          captureRegistryError =
            typeof error?.code === 'string' && error.code.length > 0
              ? error.code
              : 'CAPTURE_REGISTRY_INVALID';
        }
      }
      const activeEnvKeys = Object.keys(process.env)
        .filter(
          (name) =>
            (name.startsWith('LAVATORY_') || name.startsWith('PROJECT_DOCS_')) &&
            typeof process.env[name] === 'string' &&
            process.env[name].length > 0,
        )
        .sort();
      const report = {
        mode,
        cwd: cwdReal,
        root,
        project,
        dataDir,
        docsDbExists,
        residueDbExists,
        captureRegistered,
        activeEnvKeys,
      };
      if (captureRegistryError !== undefined) {
        report.captureRegistryError = captureRegistryError;
      }
      if (asJson) {
        await writeJson(report);
      } else {
        const lines = [
          `mode: ${report.mode}`,
          `cwd: ${report.cwd}`,
          `root: ${report.root ?? 'null'}`,
          `project: ${report.project}`,
          `dataDir: ${report.dataDir}`,
          `docsDbExists: ${report.docsDbExists}`,
          `residueDbExists: ${report.residueDbExists}`,
          `captureRegistered: ${report.captureRegistered}`,
          `activeEnvKeys: ${report.activeEnvKeys.length > 0 ? report.activeEnvKeys.join(', ') : '(none)'}`,
        ];
        if (report.captureRegistryError !== undefined) {
          lines.push(`captureRegistryError: ${report.captureRegistryError}`);
        }
        await writeStdout(Buffer.from(lines.join(NL) + NL, 'utf8'));
      }
      return 0;
    }
    if (cmd === 'status') {
      if (argv.length !== 1) {
        throw { ok: false, code: 'USAGE', message: 'Usage: lavatory status' };
      }
      const local = resolveLocalProject();
      if (!local) {
        await writeJson({ initialized: false });
        return 0;
      }
      let captureRegistered = false;
      let captureRegistryError;
      try {
        const userDataDir = resolveRegistryUserDataDir(process.env);
        captureRegistered = isLocalCaptureRegistered({
          root: local.root,
          project: local.project,
          userDataDir,
        });
      } catch (error) {
        captureRegistered = false;
        captureRegistryError =
          typeof error?.code === 'string' && error.code.length > 0
            ? error.code
            : 'CAPTURE_REGISTRY_INVALID';
      }
      const statusPayload = { ...local, captureRegistered };
      if (captureRegistryError !== undefined) {
        statusPayload.captureRegistryError = captureRegistryError;
      }
      await writeJson(statusPayload);
      return 0;
    }
    if (cmd === 'capture') {
      const { sub, root: rootArg } = parseCaptureCommand(argv.slice(1));
      const userDataDir = resolveRegistryUserDataDir(process.env);
      if (sub === 'list') {
        await writeJson(listLocalCapture({ userDataDir }));
        return 0;
      }
      if (sub === 'enable') {
        const targetEnv =
          rootArg !== null ? { ...process.env, LAVATORY_ROOT: rootArg } : process.env;
        const targetCwd = rootArg !== null ? rootArg : process.cwd();
        const local = resolveLocalProject({ cwd: targetCwd, env: targetEnv });
        if (!local) {
          throw {
            ok: false,
            code: 'LAVATORY_NOT_INITIALIZED',
            message: 'Local .lavatory/ project not found; run "lavatory init" first',
          };
        }
        await writeJson(
          enableLocalCapture({
            root: local.root,
            project: local.project,
            userDataDir,
          }),
        );
        return 0;
      }
      let targetRoot = rootArg;
      if (targetRoot === null) {
        try {
          targetRoot = resolveLocalProject({ cwd: process.cwd(), env: process.env })?.root ?? null;
        } catch (error) {
          if (
            error?.code === 'LAVATORY_ROOT_INVALID' ||
            error?.code === 'LAVATORY_PROJECT_CONFLICT'
          ) {
            throw error;
          }
          targetRoot = null;
        }
        if (targetRoot === null) {
          targetRoot = fs.realpathSync.native(process.cwd());
        }
      }
      await writeJson(disableLocalCapture({ root: targetRoot, userDataDir }));
      return 0;
    }
    if (cmd === 'import-legacy') {
      if (
        argv.length < 2 ||
        argv.length > 3 ||
        typeof key !== 'string' ||
        key.length === 0 ||
        key.startsWith('-') ||
        (argv.length === 3 && argv[2] !== '--apply')
      ) {
        throw {
          ok: false,
          code: 'USAGE',
          message: 'Usage: lavatory import-legacy <project> [--apply]',
        };
      }
      const { importLegacy } = await import('../capture/local-import.mjs');
      const result = importLegacy({
        local: resolveLocalProject(),
        sourceProject: key,
        apply: argv[2] === '--apply',
        env: process.env,
      });
      await writeJson(result);
      return result && typeof result === 'object' && result.ok === false ? 1 : 0;
    }
    if (cmd === 'anchor') {
      if (argv.length < 2) {
        throw { ok: false, code: 'USAGE', message: 'Usage: lavatory anchor <path...>' };
      }
      const local = resolveLocalProject();
      const cwdReal = fs.realpathSync.native(process.cwd());
      const root = local ? local.root : (findGitRoot(cwdReal) ?? cwdReal);
      const anchors = argv.slice(1).map((inputPath) =>
        computeFileAnchor(root, resolveAnchorRelPath(root, cwdReal, inputPath)),
      );
      await writeJson(anchors);
      return 0;
    }
    if (cmd !== 'list' && cmd !== 'read' && cmd !== 'export') {
      throw {
        ok: false,
        code: 'USAGE',
        message:
          'Usage: lavatory <list|read <key>|export <absolute-new-dir>|refresh [--dir <path>] [--json]|anchor <path...>|status|doctor [--json]|capture <enable|disable|list> [--root <abs-dir>]|import-legacy <project> [--apply]> | lavatory init [project|generic|antigravity|claude|codex|dsh] [options] | lavatory init [project] [--write-guide [path]]',
      };
    }
    const listOptions = cmd === 'list' ? parseListArgs(argv.slice(1)) : null;
    const readOptions = cmd === 'read' ? parseReadArgs(argv.slice(1)) : null;
    if (cmd === 'export' && (argv.length !== 2 || !key)) {
      throw { ok: false, code: 'USAGE', message: 'Usage: lavatory export <absolute-new-dir>' };
    }

    const local = resolveLocalProject();
    const targetDir = cmd === 'export' ? prepareExportDir(key, local) : null;
    let project;
    if (local) {
      project = local.project;
      store = openStore({ project: local.project, dataDir: local.dataDir });
    } else {
      project = resolveProject({ cwd: process.cwd(), env: process.env });
      store = openStore({ project });
    }

    if (cmd === 'list') {
      const listed = listAll(store, local ? local.root : null);
      const items = listed.items.map(stripBody);
      if (listOptions.json) {
        await writeJson({
          ok: true,
          project,
          total: listed.total,
          items,
          archived_count: listed.archived_count,
          archived_keys: listed.archived_keys,
        });
      } else {
        await writeStdout(Buffer.from(JSON.stringify(items, null, 2) + NL, 'utf8'));
      }
    } else if (cmd === 'read') {
      const readKey = readOptions.key;
      const res = readDocWithFreshness(
        store,
        readOptions.version === undefined
          ? { key: readKey }
          : { key: readKey, version: readOptions.version },
        { projectRoot: local ? local.root : null },
      );
      if (!res || res.ok !== true) {
        throw res || { ok: false, code: 'NOT_FOUND' };
      }
      if (readOptions.json) {
        await writeJson({
          ok: true,
          project,
          doc: res.doc,
          freshness: res.freshness,
        });
      } else {
        const body = res.doc && res.doc.body;
        if (typeof body !== 'string') {
          throw { ok: false, code: 'INVALID_DOCUMENT' };
        }
        await writeStdout(Buffer.from(body, 'utf8'));
      }
    } else {
      cmdExport(store, project, targetDir);
    }
  } catch (error) {
    if (jsonErrorMode) {
      await writeJson(errorEnvelope(error));
    } else {
      process.stderr.write(formatError(error) + NL);
    }
    exitCode = 1;
  } finally {
    if (store) {
      try {
        store.close();
      } catch (error) {
        if (!jsonErrorMode) {
          process.stderr.write(formatError(error) + NL);
        }
        exitCode = 1;
      }
    }
  }

  return exitCode;
}

export async function main() {
  const code = await run();
  if (code !== 0) {
    process.exitCode = code;
  }
  return code;
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync.native(path.resolve(process.argv[1]));
    const b = fs.realpathSync.native(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  await main();
}
