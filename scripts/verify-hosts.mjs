#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const CARD_KEY = 'verify-hosts-card';
const CARD_MARKER = 'VERIFY_HOSTS_CARD_MARKER_0_4_RC1';
const EXPECTED_TOOLS = ['lav_map', 'lav_read', 'lav_search'];
const DSH_TOOL_PREFIX = 'mcp__mcp-agent-lavatory__';
const DSH_PROBE_PREFIX = 'LAVATORY_DSH_PROBE ';
const TEMPLATE_PROBE_VALUE = 'VERIFY_HOSTS_TEMPLATE_PROBE_0_4_RC1';
const MAX_BUFFER = 16 * 1024 * 1024;
let failed = false;

class VerifyFailure extends Error {
  constructor(code, exitStatus = 'none') {
    super(code);
    this.name = 'VerifyFailure';
    this.code = code;
    this.exitStatus = String(exitStatus);
  }
}

function fail(code, exitStatus = 'none') {
  throw new VerifyFailure(code, exitStatus);
}

function ensure(condition, code, exitStatus = 'none') {
  if (!condition) fail(code, exitStatus);
}

function failureOf(error) {
  return error instanceof VerifyFailure
    ? error
    : new VerifyFailure('INTERNAL_ERROR', 'none');
}

function reportPass(stage) {
  console.log(`PASS ${stage}`);
}

function reportFail(stage, error) {
  const failure = failureOf(error);
  failed = true;
  console.error(`FAIL ${stage} code=${failure.code} exit=${failure.exitStatus}`);
}

async function runStage(stage, fn) {
  try {
    await fn();
    reportPass(stage);
    return true;
  } catch (error) {
    reportFail(stage, error);
    return false;
  }
}

function lstatOrNull(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

function statOrNull(target) {
  try {
    return fs.statSync(target);
  } catch (error) {
    if (
      error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'ELOOP')
    ) {
      return null;
    }
    throw error;
  }
}

function requireFile(target, code) {
  const st = lstatOrNull(target);
  ensure(st && st.isFile(), code);
  ensure(st.size > 0, code);
}

function requireDirectory(target, code) {
  const st = lstatOrNull(target);
  ensure(st && st.isDirectory(), code);
}

function readText(target, code, exitStatus = 'none') {
  try {
    return fs.readFileSync(target, 'utf8');
  } catch {
    fail(code, exitStatus);
  }
}

function writeText(target, content, code) {
  try {
    fs.writeFileSync(target, content, 'utf8');
  } catch {
    fail(code);
  }
}

function mkdirp(target, code) {
  try {
    fs.mkdirSync(target, { recursive: true });
  } catch {
    fail(code);
  }
}

function parseJson(text, code, exitStatus = 'none') {
  try {
    return JSON.parse(text);
  } catch {
    fail(code, exitStatus);
  }
}

function resolveInside(pkgRoot, relativePath, code) {
  ensure(typeof relativePath === 'string', code);
  const resolved = path.resolve(pkgRoot, relativePath);
  const rel = path.relative(pkgRoot, resolved);
  ensure(rel && !rel.startsWith('..') && !path.isAbsolute(rel), code);
  return resolved;
}

function samePath(a, b) {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function makeIsolatedEnv(tempRoot) {
  const env = {};
  const keep = [
    'PATH',
    'PATHEXT',
    'SystemRoot',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'ComSpec',
    'TMPDIR',
    'LANG',
    'LC_ALL',
  ];
  for (const key of keep) {
    if (typeof process.env[key] === 'string') env[key] = process.env[key];
  }
  const home = path.join(tempRoot, 'home');
  const temp = path.join(tempRoot, 'tmp');
  env.HOME = home;
  env.USERPROFILE = home;
  env.TEMP = temp;
  env.TMP = temp;
  env.USER = 'verify';
  env.LOGNAME = 'verify';
  if (process.platform === 'win32') {
    env.USERNAME = 'verify';
    env.HOMEDRIVE = path.parse(home).root.replace(/\\$/, '');
    env.HOMEPATH = path.sep + path.relative(path.parse(home).root, home);
    env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
    env.APPDATA = path.join(home, 'AppData', 'Roaming');
    if (!env.PATHEXT) env.PATHEXT = '.COM;.EXE;.BAT;.CMD';
  }
  env.DO_NOT_TRACK = '1';
  return env;
}

function makeOfflineEnv(baseEnv, tempRoot, blockedBin = null) {
  const env = {
    ...baseEnv,
    NPM_CONFIG_USERCONFIG: path.join(baseEnv.HOME, '.npmrc-none'),
    NPM_CONFIG_GLOBALCONFIG: path.join(baseEnv.HOME, '.npmrc-global-none'),
    NPM_CONFIG_OFFLINE: 'true',
    npm_config_offline: 'true',
    PNPM_HOME: path.join(baseEnv.HOME, 'pnpm'),
  };
  if (blockedBin) {
    env.PATH = `${blockedBin}${path.delimiter}${baseEnv.PATH ?? ''}`;
  }
  return env;
}

function runSync(command, args, { cwd, env, timeoutMs = 30000, code }) {
  const res = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: MAX_BUFFER,
  });
  if (res.error) {
    if (res.error.code === 'ETIMEDOUT') fail(code, 'timeout');
    fail(code, 'spawn-error');
  }
  if (res.signal) fail(code, String(res.signal));
  return res;
}

function runChecked(command, args, options) {
  const res = runSync(command, args, options);
  ensure(res.status === 0, options.code, res.status ?? 'none');
  return res;
}

function findOnPath(names) {
  const dirs = String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      const st = statOrNull(candidate);
      if (st && st.isFile()) return candidate;
    }
  }
  return null;
}

function executableNames(command, env) {
  if (process.platform !== 'win32') return [command];
  const raw = String(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD');
  const extensions = raw
    .split(';')
    .map((value) => value.trim())
    .filter(Boolean);
  const lower = command.toLowerCase();
  if (extensions.some((ext) => lower.endsWith(ext.toLowerCase()))) return [command];
  return extensions.map((ext) => `${command}${ext}`);
}

function findExecutableOnPath(command, env) {
  const names = executableNames(command, env);
  const dirs = String(env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      const st = statOrNull(candidate);
      if (st && st.isFile()) return candidate;
    }
  }
  return null;
}

function findCodex() {
  const onPath = findOnPath(process.platform === 'win32' ? ['codex.exe'] : ['codex']);
  if (onPath) return onPath;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const known = path.join(
      process.env.LOCALAPPDATA,
      'Programs',
      'OpenAI',
      'Codex',
      'bin',
      'codex.exe',
    );
    const st = statOrNull(known);
    if (st && st.isFile()) return known;
  }
  return null;
}

function dshCliForExe(exe) {
  const archive = path.join(path.dirname(exe), 'resources', 'app.asar');
  const archiveStat = statOrNull(archive);
  if (!archiveStat || !archiveStat.isFile()) return null;
  return path.join(
    archive,
    'dsh',
    'node_modules',
    '@deepseek-ai',
    'dsh-desktop-host',
    'lib',
    'cli.js',
  );
}

function findDsh() {
  const candidates = [];
  if (process.env.DSH_NODE_EXECUTABLE) {
    candidates.push(process.env.DSH_NODE_EXECUTABLE);
  }
  if (process.env.DSH_INSTALL_DIR) {
    let cursor = path.resolve(process.env.DSH_INSTALL_DIR);
    for (let depth = 0; depth < 8; depth += 1) {
      if (path.basename(cursor).toLowerCase() === 'app.asar') {
        const exeDir = path.dirname(path.dirname(cursor));
        candidates.push(
          path.join(exeDir, 'DeepSeek Harness.exe'),
          path.join(exeDir, 'DeepSeek Harness'),
        );
        break;
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
  }
  for (const candidate of candidates) {
    const exeStat = statOrNull(candidate);
    if (!exeStat || !exeStat.isFile()) continue;
    const cliJs = dshCliForExe(candidate);
    if (cliJs) return { exe: path.resolve(candidate), cliJs };
  }
  return null;
}

function matchPathOrContent(resolvedPath, targetPath) {
  let resolvedReal;
  let targetReal;
  try {
    resolvedReal = fs.realpathSync.native(resolvedPath);
    targetReal = fs.realpathSync.native(targetPath);
  } catch {
    fail('DSH_RESOLVE_FAILED');
  }
  if (samePath(resolvedReal, targetReal)) return true;
  try {
    return fs.readFileSync(resolvedReal).equals(fs.readFileSync(targetReal));
  } catch {
    fail('DSH_RESOLVE_FAILED');
  }
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

async function registerCodex({ codex, env, workspace, launcherPath }) {
  const version = runChecked(codex, ['--version'], {
    cwd: workspace,
    env,
    code: 'CODEX_VERSION_FAILED',
  });
  ensure(/codex/i.test(String(version.stdout ?? '')), 'CODEX_VERSION_INVALID', version.status);

  runChecked(
    codex,
    ['mcp', 'add', 'mcp-agent-lavatory', '--', process.execPath, launcherPath, '--mode', 'readonly'],
    { cwd: workspace, env, code: 'CODEX_REGISTER_FAILED' },
  );

  const list = runChecked(codex, ['mcp', 'list', '--json'], {
    cwd: workspace,
    env,
    code: 'CODEX_LIST_FAILED',
  });
  const servers = parseJson(list.stdout, 'CODEX_LIST_INVALID', list.status);
  ensure(Array.isArray(servers), 'CODEX_LIST_INVALID', list.status);
  const configured = servers.find((server) => server?.name === 'mcp-agent-lavatory');
  ensure(Boolean(configured), 'CODEX_CONFIG_MISSING', list.status);
  ensure(configured.enabled === true, 'CODEX_CONFIG_DISABLED', list.status);
  ensure(configured.transport?.type === 'stdio', 'CODEX_TRANSPORT_INVALID', list.status);
  ensure(
    typeof configured.transport.command === 'string' &&
      samePath(configured.transport.command, process.execPath),
    'CODEX_COMMAND_MISMATCH',
    list.status,
  );
  ensure(
    Array.isArray(configured.transport.args) &&
      configured.transport.args.length === 3 &&
      typeof configured.transport.args[0] === 'string' &&
      samePath(configured.transport.args[0], launcherPath) &&
      configured.transport.args[1] === '--mode' &&
      configured.transport.args[2] === 'readonly',
    'CODEX_ARGS_MISMATCH',
    list.status,
  );
}

function readCodexTemplateServer(installedRoot) {
  const templatePath = path.join(installedRoot, 'plugin', '.mcp.json');
  requireFile(templatePath, 'CODEX_TEMPLATE_MCP_MISSING');
  const template = parseJson(
    readText(templatePath, 'CODEX_TEMPLATE_MCP_READ_FAILED'),
    'CODEX_TEMPLATE_MCP_INVALID',
  );
  const server = template?.mcpServers?.['mcp-agent-lavatory'];
  ensure(
    server && typeof server === 'object' && !Array.isArray(server),
    'CODEX_TEMPLATE_MCP_INVALID',
  );
  ensure(
    typeof server.command === 'string' &&
      server.command.length > 0 &&
      server.command.trim() === server.command,
    'CODEX_TEMPLATE_COMMAND_INVALID',
  );
  ensure(
    !/[\\/]/.test(server.command) && !path.isAbsolute(server.command),
    'CODEX_TEMPLATE_COMMAND_INVALID',
  );
  ensure(
    !/^npx(?:\.(?:cmd|bat|ps1|exe))?$/i.test(server.command),
    'CODEX_TEMPLATE_NPX_FORBIDDEN',
  );
  ensure(
    Array.isArray(server.args) && server.args.every((arg) => typeof arg === 'string'),
    'CODEX_TEMPLATE_ARGS_INVALID',
  );
  const modeIndex = server.args.indexOf('--mode');
  ensure(
    modeIndex >= 0 && server.args[modeIndex + 1] === 'readonly',
    'CODEX_TEMPLATE_ARGS_INVALID',
  );
  return server;
}

function verifyTemplateCommandResolution({
  command,
  env,
  installedRoot,
  installedPkg,
  prefix,
}) {
  const binDir = path.join(prefix, 'node_modules', '.bin');
  requireDirectory(binDir, 'CODEX_TEMPLATE_BIN_MISSING');
  const resolved = findExecutableOnPath(command, env);
  ensure(Boolean(resolved), 'CODEX_TEMPLATE_COMMAND_NOT_FOUND');
  ensure(
    samePath(path.dirname(resolved), binDir),
    'CODEX_TEMPLATE_GLOBAL_COMMAND_FORBIDDEN',
  );
  const binRel = installedPkg?.bin?.[command];
  ensure(
    typeof binRel === 'string' && binRel.length > 0,
    'CODEX_TEMPLATE_COMMAND_NOT_PACKAGE',
  );
  const expectedTarget = resolveInside(installedRoot, binRel, 'CODEX_TEMPLATE_COMMAND_NOT_PACKAGE');
  requireFile(expectedTarget, 'CODEX_TEMPLATE_COMMAND_NOT_PACKAGE');
  let expectedReal;
  try {
    expectedReal = fs.realpathSync.native(expectedTarget);
  } catch {
    fail('CODEX_TEMPLATE_COMMAND_NOT_PACKAGE');
  }
  if (process.platform === 'win32') {
    const shimStat = lstatOrNull(resolved);
    ensure(shimStat && shimStat.isFile(), 'CODEX_TEMPLATE_COMMAND_NOT_PACKAGE');
    const extension = path.extname(resolved).toLowerCase();
    ensure(
      extension === '.cmd' || extension === '.bat' || extension === '.ps1',
      'CODEX_TEMPLATE_COMMAND_NOT_PACKAGE',
    );
  } else {
    let resolvedReal;
    try {
      resolvedReal = fs.realpathSync.native(resolved);
    } catch {
      fail('CODEX_TEMPLATE_COMMAND_NOT_PACKAGE');
    }
    const resolvedStat = statOrNull(resolvedReal);
    ensure(
      resolvedStat && resolvedStat.isFile(),
      'CODEX_TEMPLATE_COMMAND_NOT_PACKAGE',
    );
    ensure(samePath(resolvedReal, expectedReal), 'CODEX_TEMPLATE_COMMAND_NOT_PACKAGE');
  }
  return { resolved, binDir, binRel, expectedTarget, expectedReal };
}

function buildTemplateProbeSource({ expectedReal, markerPath }) {
  return `const fs=require('node:fs');
try{
const actual=fs.realpathSync.native(process.argv[1]||'');
const expected=${JSON.stringify(expectedReal)};
const same=process.platform==='win32'?actual.toLowerCase()===expected.toLowerCase():actual===expected;
if(same)fs.writeFileSync(${JSON.stringify(markerPath)},${JSON.stringify(TEMPLATE_PROBE_VALUE)},{flag:'wx'});
}catch{}
`;
}

function prepareTemplateProbe({ tempRoot, expectedTarget }) {
  let expectedReal;
  try {
    expectedReal = fs.realpathSync.native(expectedTarget);
  } catch {
    fail('CODEX_TEMPLATE_COMMAND_NOT_PACKAGE');
  }
  const probePath = path.join(tempRoot, 'template-probe.cjs');
  const markerPath = path.join(tempRoot, 'template-probe.marker');
  ensure(lstatOrNull(markerPath) === null, 'CODEX_TEMPLATE_PROBE_PREPARE_FAILED');
  writeText(
    probePath,
    buildTemplateProbeSource({ expectedReal, markerPath }),
    'CODEX_TEMPLATE_PROBE_PREPARE_FAILED',
  );
  const probeArg = process.platform === 'win32' ? probePath.replace(/\\/g, '/') : probePath;
  return { probePath, markerPath, nodeOptions: `--require "${probeArg}"` };
}

function expectedNpmCmdLaunchLines(installedPkg, binRel) {
  const packageDir = String(installedPkg.name).replace(/\//g, '\\');
  const target = binRel.replace(/\\/g, '/').split('/').filter(Boolean).join('\\');
  const launch = `"%_prog%"  "%dp0%\\..\\${packageDir}\\${target}" %*`;
  return [
    {
      line: `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & ${launch}`,
      pathextLine: null,
    },
    {
      line: `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & ${launch}`,
      pathextLine: 'SET PATHEXT=%PATHEXT:;.JS;=;%',
    },
  ];
}

function verifyNpmCmdLaunchLine({ resolution, installedPkg }) {
  ensure(
    path.extname(resolution.resolved).toLowerCase() === '.cmd',
    'CODEX_TEMPLATE_COMMAND_NOT_PACKAGE',
  );
  let content;
  try {
    content = fs.readFileSync(resolution.resolved, 'utf8');
  } catch {
    fail('CODEX_TEMPLATE_COMMAND_NOT_PACKAGE');
  }
  const expected = expectedNpmCmdLaunchLines(installedPkg, resolution.binRel);
  const lines = content.split(/\r?\n/).map((line) => line.trim());
  const launchLines = lines.filter((line) => line.includes('"%_prog%"'));
  const match =
    launchLines.length === 1 ? expected.find((form) => form.line === launchLines[0]) : null;
  ensure(
    Boolean(match) && (!match.pathextLine || lines.includes(match.pathextLine)),
    'CODEX_TEMPLATE_COMMAND_NOT_PACKAGE',
  );
}

function verifyTemplateProbe({ probe, resolution, installedPkg }) {
  const markerStat = lstatOrNull(probe.markerPath);
  if (markerStat) {
    ensure(markerStat.isFile(), 'CODEX_TEMPLATE_PROBE_INVALID');
    const marker = readText(probe.markerPath, 'CODEX_TEMPLATE_PROBE_READ_FAILED');
    ensure(marker === TEMPLATE_PROBE_VALUE, 'CODEX_TEMPLATE_PROBE_INVALID');
    return;
  }
  if (process.platform === 'win32') {
    verifyNpmCmdLaunchLine({ resolution, installedPkg });
    return;
  }
  fail('CODEX_TEMPLATE_PROBE_MISSING');
}

async function registerCodexTemplate({
  codex,
  env,
  workspace,
  installedRoot,
  installedPkg,
  prefix,
  tempRoot,
}) {
  const server = readCodexTemplateServer(installedRoot);
  const resolution = verifyTemplateCommandResolution({
    command: server.command,
    env,
    installedRoot,
    installedPkg,
    prefix,
  });
  const probe = prepareTemplateProbe({ tempRoot, expectedTarget: resolution.expectedTarget });
  env.NODE_OPTIONS = probe.nodeOptions;

  runChecked(
    codex,
    ['mcp', 'add', 'mcp-agent-lavatory', '--', server.command, ...server.args],
    { cwd: workspace, env, code: 'CODEX_TEMPLATE_REGISTER_FAILED' },
  );

  const list = runChecked(codex, ['mcp', 'list', '--json'], {
    cwd: workspace,
    env,
    code: 'CODEX_TEMPLATE_LIST_FAILED',
  });
  const servers = parseJson(list.stdout, 'CODEX_TEMPLATE_LIST_INVALID', list.status);
  ensure(Array.isArray(servers), 'CODEX_TEMPLATE_LIST_INVALID', list.status);
  const configured = servers.find((entry) => entry?.name === 'mcp-agent-lavatory');
  ensure(Boolean(configured), 'CODEX_TEMPLATE_CONFIG_MISSING', list.status);
  ensure(configured.enabled === true, 'CODEX_TEMPLATE_CONFIG_DISABLED', list.status);
  ensure(configured.transport?.type === 'stdio', 'CODEX_TEMPLATE_TRANSPORT_INVALID', list.status);
  ensure(
    typeof configured.transport.command === 'string' &&
      (configured.transport.command === server.command ||
        samePath(configured.transport.command, server.command)),
    'CODEX_TEMPLATE_COMMAND_MISMATCH',
    list.status,
  );
  ensure(
    Array.isArray(configured.transport.args) &&
      configured.transport.args.length === server.args.length &&
      configured.transport.args.every((arg, index) => arg === server.args[index]),
    'CODEX_TEMPLATE_ARGS_MISMATCH',
    list.status,
  );
  return { probe, resolution };
}

async function verifyCodexHost({ codex, env, workspace, installedVersion }) {
  const child = spawn(codex, ['app-server', '--listen', 'stdio://'], {
    cwd: workspace,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdin.on('error', () => {});
  let stdoutBuffer = '';
  const pending = new Map();
  let exited = false;

  const rejectAll = (error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };

  child.stdout.on('data', (chunk) => {
    stdoutBuffer += String(chunk);
    let newline;
    while ((newline = stdoutBuffer.indexOf('\n')) >= 0) {
      const line = stdoutBuffer.slice(0, newline).trim();
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id === undefined) continue;
      const entry = pending.get(String(message.id));
      if (!entry) continue;
      pending.delete(String(message.id));
      clearTimeout(entry.timer);
      entry.resolve(message);
    }
  });
  child.on('error', () => rejectAll(new VerifyFailure('CODEX_HOST_START_FAILED', 'spawn-error')));
  child.on('exit', (code, signal) => {
    exited = true;
    rejectAll(new VerifyFailure('CODEX_HOST_EXITED', code ?? signal ?? 'none'));
  });

  let nextId = 1;
  const request = (method, params, code) =>
    new Promise((resolve, reject) => {
      const id = nextId;
      nextId += 1;
      const timer = setTimeout(() => {
        pending.delete(String(id));
        reject(new VerifyFailure('CODEX_TIMEOUT', 'timeout'));
      }, 30000);
      pending.set(String(id), {
        timer,
        resolve: (message) => {
          if (message.error) reject(new VerifyFailure(code, 'none'));
          else resolve(message.result);
        },
        reject,
      });
      if (exited || child.stdin.destroyed) {
        clearTimeout(timer);
        pending.delete(String(id));
        reject(new VerifyFailure('CODEX_HOST_START_FAILED', 'none'));
        return;
      }
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      } catch {
        clearTimeout(timer);
        pending.delete(String(id));
        reject(new VerifyFailure('CODEX_HOST_START_FAILED', 'none'));
      }
    });
  const notify = (method, params) => {
    if (exited || child.stdin.destroyed) return;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  };

  try {
    await request(
      'initialize',
      {
        clientInfo: { name: 'lavatory-verify-hosts', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      },
      'CODEX_INIT_FAILED',
    );
    notify('initialized', {});
    const thread = await request(
      'thread/start',
      { cwd: workspace, ephemeral: true },
      'CODEX_THREAD_FAILED',
    );
    const threadId = thread?.thread?.id;
    ensure(typeof threadId === 'string', 'CODEX_THREAD_FAILED', child.exitCode ?? 'none');

    const status = await request(
      'mcpServerStatus/list',
      { serverName: 'mcp-agent-lavatory', detail: 'full', threadId },
      'CODEX_STATUS_FAILED',
    );
    const server = Array.isArray(status?.data)
      ? status.data.find((entry) => entry?.name === 'mcp-agent-lavatory')
      : null;
    ensure(Boolean(server), 'CODEX_MCP_MISSING', child.exitCode ?? 'none');
    ensure(server.runtimeStatus === 'connected', 'CODEX_MCP_NOT_CONNECTED', child.exitCode ?? 'none');
    ensure(
      server.toolsError === undefined || server.toolsError === null,
      'CODEX_TOOLS_ERROR',
      child.exitCode ?? 'none',
    );
    const toolNames = Object.keys(server.tools ?? {}).sort();
    ensure(
      JSON.stringify(toolNames) === JSON.stringify(EXPECTED_TOOLS),
      'CODEX_TOOLS_UNEXPECTED',
      child.exitCode ?? 'none',
    );
    for (const name of toolNames) {
      ensure(
        server.tools?.[name]?.annotations?.readOnlyHint === true,
        'CODEX_TOOL_NOT_READONLY',
        child.exitCode ?? 'none',
      );
    }
    ensure(
      server.serverInfo?.name === 'agent-lavatory' &&
        server.serverInfo?.version === installedVersion,
      'CODEX_SERVER_VERSION_MISMATCH',
      child.exitCode ?? 'none',
    );

    const read = await request(
      'mcpServer/tool/call',
      {
        server: 'mcp-agent-lavatory',
        threadId,
        tool: 'lav_read',
        arguments: { keys: [CARD_KEY], full: true },
      },
      'CODEX_TOOL_CALL_FAILED',
    );
    ensure(read?.isError !== true, 'CODEX_READ_ERROR', child.exitCode ?? 'none');
    const text = Array.isArray(read?.content)
      ? read.content
          .map((item) => (item?.type === 'text' ? String(item.text ?? '') : ''))
          .join('\n')
      : '';
    ensure(text.includes(CARD_KEY), 'CODEX_READ_KEY_MISSING', child.exitCode ?? 'none');
    ensure(text.includes(CARD_MARKER), 'CODEX_READ_MARKER_MISSING', child.exitCode ?? 'none');
  } finally {
    try {
      child.stdin.end();
    } catch {
      // Process may already have exited.
    }
    const stopped = await waitForExit(child, 5000);
    if (!stopped && child.exitCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Process may already have exited.
      }
      await waitForExit(child, 3000);
    }
  }
}

function buildDshProbeSource() {
  return `export const name = 'lavatory-host-verify-probe';
export const inject = ['tools'];
export function apply(ctx) {
  const ready = ctx.get('appReady');
  const exit = ctx.get('appExit');
  const finish = (code) => {
    try {
      if (typeof exit === 'function') exit(code);
      else process.exitCode = code;
    } catch {
      process.exitCode = code;
    }
  };
  const run = async () => {
    try {
      const tools = ctx.get('tools');
      const names = tools.getAll().map((tool) => tool.name).sort();
      const mcpTools = names.filter((name) => name.startsWith(${JSON.stringify(DSH_TOOL_PREFIX)}));
      const expected = ${JSON.stringify(EXPECTED_TOOLS.map((name) => `${DSH_TOOL_PREFIX}${name}`))};
      if (JSON.stringify(mcpTools) !== JSON.stringify(expected)) {
        throw new Error('unexpected DSH MCP tools');
      }
      const controller = new AbortController();
      const result = await tools.execute({
        calls: [{
          id: 'verify-hosts-1',
          name: '${DSH_TOOL_PREFIX}lav_read',
          arguments: JSON.stringify({ keys: [${JSON.stringify(CARD_KEY)}], full: true }),
        }],
        signal: controller.signal,
      });
      process.stdout.write(
        ${JSON.stringify(DSH_PROBE_PREFIX)} + JSON.stringify({ mcpTools, result }) + '\\n',
      );
      finish(0);
    } catch (error) {
      process.stderr.write(
        'LAVATORY_DSH_PROBE_ERROR ' +
          (error && error.stack ? error.stack : String(error)) +
          '\\n',
      );
      finish(1);
    }
  };
  if (ready && typeof ready.onReady === 'function') {
    ready.onReady(() => {
      void run();
    });
  } else {
    setTimeout(() => {
      void run();
    }, 100);
  }
}
`;
}

async function registerDsh({ dsh, env, tempRoot, installedRoot }) {
  const cli = runChecked(dsh.exe, ['--expose-internals', dsh.cliJs, '--version'], {
    cwd: tempRoot,
    env,
    code: 'DSH_VERSION_FAILED',
  });
  ensure(/\d+\.\d+\.\d+/.test(String(cli.stdout ?? '')), 'DSH_VERSION_INVALID', cli.status);

  const pluginEnv = makeOfflineEnv(env, tempRoot);
  runChecked(
    dsh.exe,
    ['--expose-internals', dsh.cliJs, 'plugin', '--profile', 'verify', 'add', '--offline', installedRoot],
    { cwd: tempRoot, env: pluginEnv, code: 'DSH_PLUGIN_ADD_FAILED', timeoutMs: 90000 },
  );

  const profileDir = path.join(env.DSH_HOME, 'profiles', 'verify');
  const profileManifestPath = path.join(profileDir, 'package.json');
  requireFile(profileManifestPath, 'DSH_PROFILE_MISSING');
  const profileManifest = parseJson(
    readText(profileManifestPath, 'DSH_PROFILE_READ_FAILED'),
    'DSH_PROFILE_INVALID',
  );
  ensure(
    typeof profileManifest.dependencies?.['agent-lavatory'] === 'string',
    'DSH_PROFILE_DEPENDENCY_MISSING',
  );
  ensure(
    Array.isArray(profileManifest.dsh?.profile?.bundles) &&
      profileManifest.dsh.profile.bundles.includes('agent-lavatory'),
    'DSH_PROFILE_BUNDLE_MISSING',
  );
  return profileDir;
}

async function verifyDshResolution({ profileDir, installedRoot, installedPkg, launcherPath }) {
  let resolver;
  try {
    resolver = createRequire(path.join(profileDir, 'package.json'));
  } catch {
    fail('DSH_RESOLVE_FAILED');
  }
  const pluginExport = installedPkg.exports?.['./dsh-plugin'];
  const pluginRel =
    typeof pluginExport === 'string' ? pluginExport : './src/hosts/dsh-plugin.mjs';
  const targetPluginEntry = resolveInside(installedRoot, pluginRel, 'DSH_TARGET_ENTRY_INVALID');
  requireFile(targetPluginEntry, 'DSH_TARGET_ENTRY_INVALID');
  requireFile(launcherPath, 'DSH_TARGET_ENTRY_INVALID');

  const bundlePatchRel = installedPkg.dsh?.bundle?.patch;
  const targetBundlePatch = resolveInside(
    installedRoot,
    typeof bundlePatchRel === 'string' && bundlePatchRel.length > 0
      ? bundlePatchRel
      : './plugin/dsh-bundle.patch.yml',
    'DSH_TARGET_ENTRY_INVALID',
  );
  requireFile(targetBundlePatch, 'DSH_TARGET_ENTRY_INVALID');

  const targetPackageJson = path.join(installedRoot, 'package.json');
  requireFile(targetPackageJson, 'DSH_TARGET_ENTRY_INVALID');

  const resolveFromProfile = (specifier) => {
    try {
      return resolver.resolve(specifier);
    } catch {
      fail('DSH_RESOLVE_FAILED');
    }
  };
  const resolvedPackageJson = resolveFromProfile('agent-lavatory/package.json');
  const resolvedLauncher = resolveFromProfile('agent-lavatory/launcher.mjs');
  const resolvedPluginEntry = resolveFromProfile('agent-lavatory/dsh-plugin');

  ensure(
    matchPathOrContent(resolvedPackageJson, targetPackageJson),
    'DSH_RESOLUTION_MISMATCH',
  );
  ensure(
    matchPathOrContent(resolvedLauncher, launcherPath),
    'DSH_RESOLUTION_MISMATCH',
  );
  ensure(
    matchPathOrContent(resolvedPluginEntry, targetPluginEntry),
    'DSH_RESOLUTION_MISMATCH',
  );

  const resolvedPkg = parseJson(
    readText(resolvedPackageJson, 'DSH_RESOLVE_FAILED'),
    'DSH_RESOLVE_FAILED',
  );
  ensure(resolvedPkg.version === installedPkg.version, 'DSH_RESOLUTION_MISMATCH');
  const resolvedPatchRel = resolvedPkg.dsh?.bundle?.patch;
  ensure(
    typeof resolvedPatchRel === 'string' && resolvedPatchRel.length > 0,
    'DSH_RESOLVE_FAILED',
  );
  const resolvedBundlePatch = path.resolve(path.dirname(resolvedPackageJson), resolvedPatchRel);
  ensure(
    matchPathOrContent(resolvedBundlePatch, targetBundlePatch),
    'DSH_RESOLUTION_MISMATCH',
  );

  for (const relativePath of ['src/mcp/server.mjs', 'src/core/lav-engine.mjs']) {
    const targetFile = resolveInside(
      installedRoot,
      relativePath,
      'DSH_TARGET_ENTRY_INVALID',
    );
    requireFile(targetFile, 'DSH_TARGET_ENTRY_INVALID');
    const resolvedFile = resolveFromProfile(`agent-lavatory/${relativePath}`);
    ensure(
      matchPathOrContent(resolvedFile, targetFile),
      'DSH_RESOLUTION_MISMATCH',
    );
  }
}

function createNpxBlocker(tempRoot, code = 'DSH_NPX_BLOCK_FAILED') {
  const dir = path.join(tempRoot, 'blocked-bin');
  mkdirp(dir, code);
  const cmdBody = '@echo off\r\nexit /b 97\r\n';
  writeText(path.join(dir, 'npx.cmd'), cmdBody, code);
  writeText(path.join(dir, 'npx.bat'), cmdBody, code);
  writeText(path.join(dir, 'npx.ps1'), 'exit 97\r\n', code);
  const npxPosix = path.join(dir, 'npx');
  writeText(npxPosix, '#!/bin/sh\nexit 97\n', code);
  try {
    fs.chmodSync(npxPosix, 0o755);
  } catch {
    // Not required on Windows.
  }
  return dir;
}

async function verifyDshHost({ dsh, env, tempRoot, workspace }) {
  const blockedBin = createNpxBlocker(tempRoot);
  const bootEnv = {
    ...makeOfflineEnv(env, tempRoot, blockedBin),
    LAVATORY_MCP: '1',
  };

  const dump = runChecked(
    dsh.exe,
    ['--expose-internals', dsh.cliJs, '--profile', 'verify', '--dump-config'],
    { cwd: tempRoot, env: bootEnv, code: 'DSH_DUMP_CONFIG_FAILED' },
  );
  for (const needle of [
    'agent-lavatory/dsh-plugin',
    '@deepseek-ai/dsh-mcp-client',
    'serverName: mcp-agent-lavatory',
  ]) {
    ensure(String(dump.stdout ?? '').includes(needle), 'DSH_CONFIG_INVALID', dump.status);
  }

  const probePath = path.join(tempRoot, 'probe.mjs');
  const overlayPath = path.join(tempRoot, 'overlay.yml');
  writeText(probePath, buildDshProbeSource(), 'DSH_PROBE_PREPARE_FAILED');
  writeText(
    overlayPath,
    '- insert:\n    - id: lavatory-host-verify-probe\n      name: ./probe.mjs\n',
    'DSH_PROBE_PREPARE_FAILED',
  );

  const boot = runSync(
    dsh.exe,
    ['--expose-internals', dsh.cliJs, '--profile', 'verify', '--patch', overlayPath],
    { cwd: workspace, env: bootEnv, code: 'DSH_BOOT_FAILED', timeoutMs: 90000 },
  );
  ensure(boot.status === 0, 'DSH_BOOT_FAILED', boot.status ?? 'none');

  const probeLine = String(boot.stdout ?? '')
    .split(/\r?\n/)
    .find((line) => line.startsWith(DSH_PROBE_PREFIX));
  ensure(Boolean(probeLine), 'DSH_PROBE_MISSING', boot.status);
  const probe = parseJson(
    probeLine.slice(DSH_PROBE_PREFIX.length),
    'DSH_PROBE_INVALID',
    boot.status,
  );
  const expectedPublic = EXPECTED_TOOLS.map((name) => `${DSH_TOOL_PREFIX}${name}`);
  ensure(Array.isArray(probe.mcpTools), 'DSH_PROBE_INVALID', boot.status);
  ensure(
    JSON.stringify(probe.mcpTools) === JSON.stringify(expectedPublic),
    'DSH_TOOLS_UNEXPECTED',
    boot.status,
  );
  const results = probe.result?.results;
  ensure(
    Array.isArray(results) && results.length === 1,
    'DSH_PROBE_INVALID',
    boot.status,
  );
  ensure(results[0]?.result?.isError !== true, 'DSH_TOOL_CALL_FAILED', boot.status);
  const text = JSON.stringify(results[0]?.result ?? {});
  ensure(text.includes(CARD_KEY), 'DSH_READ_KEY_MISSING', boot.status);
  ensure(text.includes(CARD_MARKER), 'DSH_READ_MARKER_MISSING', boot.status);
}

function finish() {
  if (failed) {
    console.error('verify-hosts: FAILED');
    process.exitCode = 1;
  } else {
    console.log('verify-hosts: OK');
    process.exitCode = 0;
  }
}

async function main() {
  const prefixArg = process.argv[2];
  if (!prefixArg || process.argv.length > 3) {
    console.error('FAIL usage code=USAGE exit=2');
    process.exitCode = 2;
    return;
  }

  const prefix = path.resolve(prefixArg);
  const installedRoot = path.join(prefix, 'node_modules', 'agent-lavatory');
  const packageJsonPath = path.join(installedRoot, 'package.json');
  let installedPkg = null;
  let installedVersion = null;
  let cliPath = null;
  let launcherPath = null;

  const installed = await runStage('installed-package', () => {
    requireDirectory(prefix, 'PREFIX_MISSING');
    requireFile(packageJsonPath, 'PACKAGE_JSON_MISSING');
    installedPkg = parseJson(
      readText(packageJsonPath, 'PACKAGE_JSON_READ_FAILED'),
      'PACKAGE_JSON_INVALID',
    );
    ensure(installedPkg.name === 'agent-lavatory', 'PACKAGE_NAME_INVALID');
    ensure(typeof installedPkg.version === 'string', 'PACKAGE_VERSION_INVALID');
    ensure(
      /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(installedPkg.version),
      'PACKAGE_VERSION_INVALID',
    );
    installedVersion = installedPkg.version;
  });
  if (!installed) {
    finish();
    return;
  }

  await runStage('installed-version', () => {
    const repoPkg = parseJson(
      readText(path.join(REPO_ROOT, 'package.json'), 'REPO_PACKAGE_READ_FAILED'),
      'REPO_PACKAGE_INVALID',
    );
    ensure(typeof repoPkg.version === 'string', 'REPO_PACKAGE_INVALID');
    ensure(
      installedPkg.version === repoPkg.version,
      'VERSION_MISMATCH',
    );
  });

  await runStage('installed-bins', () => {
    const bins = installedPkg.bin;
    ensure(bins && typeof bins === 'object', 'BIN_MISSING');
    ensure(typeof bins.lavatory === 'string', 'BIN_MISSING');
    ensure(typeof bins['agent-lavatory'] === 'string', 'BIN_MISSING');
    cliPath = resolveInside(installedRoot, bins.lavatory, 'BIN_ESCAPE');
    launcherPath = resolveInside(installedRoot, bins['agent-lavatory'], 'BIN_ESCAPE');
    requireFile(cliPath, 'BIN_FILE_MISSING');
    requireFile(launcherPath, 'BIN_FILE_MISSING');
  });

  const codex = findCodex();
  const dsh = findDsh();
  let tempRoot = null;

  try {
    if (cliPath && launcherPath) {
      const tempReady = await runStage('temp-setup', () => {
        try {
          tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lavatory-verify-hosts-'));
        } catch {
          fail('TEMP_CREATE_FAILED');
        }
        mkdirp(path.join(tempRoot, 'home', 'AppData', 'Local'), 'TEMP_SETUP_FAILED');
        mkdirp(path.join(tempRoot, 'home', 'AppData', 'Roaming'), 'TEMP_SETUP_FAILED');
        mkdirp(path.join(tempRoot, 'tmp'), 'TEMP_SETUP_FAILED');
        mkdirp(path.join(tempRoot, 'codex-home'), 'TEMP_SETUP_FAILED');
        mkdirp(path.join(tempRoot, 'codex-template-home'), 'TEMP_SETUP_FAILED');
        mkdirp(path.join(tempRoot, 'dsh-home'), 'TEMP_SETUP_FAILED');
        mkdirp(path.join(tempRoot, 'workspace'), 'TEMP_SETUP_FAILED');
        createNpxBlocker(tempRoot, 'TEMP_SETUP_FAILED');
      });

      if (tempReady) {
        const workspace = path.join(tempRoot, 'workspace');
        const envBase = makeIsolatedEnv(tempRoot);
        const envNode = { ...envBase };
        const envCodex = { ...envBase, CODEX_HOME: path.join(tempRoot, 'codex-home') };
        const templateBaseEnv = makeOfflineEnv(
          envBase,
          tempRoot,
          path.join(tempRoot, 'blocked-bin'),
        );
        const envCodexTemplate = {
          ...templateBaseEnv,
          CODEX_HOME: path.join(tempRoot, 'codex-template-home'),
          PATH: `${path.join(prefix, 'node_modules', '.bin')}${path.delimiter}${templateBaseEnv.PATH ?? ''}`,
        };
        const envDsh = {
          ...envBase,
          DSH_HOME: path.join(tempRoot, 'dsh-home'),
          DSH_TELEMETRY_DISABLED: '1',
          ELECTRON_RUN_AS_NODE: '1',
        };
        const shimPath = path.join(workspace, '.lavatory', 'tools', 'lav.mjs');

        const prepared = await runStage('temp-workspace', () => {
          const init = runChecked(
            process.execPath,
            [
              cliPath,
              'init',
              '--workspace',
              workspace,
              '--project',
              'verify-hosts',
              '--summary',
              'Host acceptance verification',
              '--domain',
              'verify:Verification',
              '--json',
            ],
            { cwd: tempRoot, env: envNode, code: 'TEMP_INIT_FAILED' },
          );
          const initJson = parseJson(init.stdout, 'TEMP_INIT_INVALID', init.status);
          ensure(initJson.ok === true, 'TEMP_INIT_INVALID', init.status);
          ensure(initJson.project?.project_id === 'verify-hosts', 'TEMP_INIT_INVALID', init.status);
          requireFile(shimPath, 'TEMP_SHIM_MISSING');
          const save = runChecked(
            process.execPath,
            [
              shimPath,
              'save',
              '--key',
              CARD_KEY,
              '--category',
              'decision',
              '--domain',
              'verify',
              '--title',
              'Verify Hosts Card',
              '--summary',
              'Real host acceptance card',
              '--body',
              CARD_MARKER,
              '--expected-version',
              '0',
              '--json',
            ],
            { cwd: workspace, env: envNode, code: 'TEMP_CARD_SAVE_FAILED' },
          );
          const saveJson = parseJson(save.stdout, 'TEMP_CARD_SAVE_INVALID', save.status);
          ensure(saveJson.ok === true, 'TEMP_CARD_SAVE_INVALID', save.status);
          ensure(saveJson.card?.key === CARD_KEY, 'TEMP_CARD_SAVE_INVALID', save.status);
          ensure(saveJson.card?.version === 1, 'TEMP_CARD_SAVE_INVALID', save.status);
        });

        if (prepared) {
          if (codex) {
            const registered = await runStage('codex-register', () =>
              registerCodex({ codex, env: envCodex, workspace, launcherPath }),
            );
            if (registered) {
              await runStage('codex-host', () =>
                verifyCodexHost({
                  codex,
                  env: envCodex,
                  workspace,
                  installedVersion,
                }),
              );
            }

            let templateSession = null;
            const templateRegistered = await runStage('codex-template-register', async () => {
              templateSession = await registerCodexTemplate({
                codex,
                env: envCodexTemplate,
                workspace,
                installedRoot,
                installedPkg,
                prefix,
                tempRoot,
              });
            });
            if (templateRegistered) {
              await runStage('codex-template-host', async () => {
                await verifyCodexHost({
                  codex,
                  env: envCodexTemplate,
                  workspace,
                  installedVersion,
                });
                verifyTemplateProbe({
                  probe: templateSession.probe,
                  resolution: templateSession.resolution,
                  installedPkg,
                });
              });
            }
          } else {
            await runStage('codex-register', () => fail('CODEX_NOT_FOUND'));
          }

          if (dsh) {
            let profileDir = null;
            const registered = await runStage('dsh-register', async () => {
              profileDir = await registerDsh({
                dsh,
                env: envDsh,
                tempRoot,
                installedRoot,
              });
            });
            if (registered) {
              const resolved = await runStage('dsh-resolve', () =>
                verifyDshResolution({
                  profileDir,
                  installedRoot,
                  installedPkg,
                  launcherPath,
                }),
              );
              if (resolved) {
                await runStage('dsh-host', () =>
                  verifyDshHost({
                    dsh,
                    env: envDsh,
                    tempRoot,
                    workspace,
                  }),
                );
              }
            }
          } else {
            await runStage('dsh-register', () => fail('DSH_NOT_FOUND'));
          }
        }
      }
    }
  } finally {
    if (tempRoot) {
      try {
        fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        reportPass('cleanup');
      } catch {
        reportFail('cleanup', new VerifyFailure('CLEANUP_FAILED', 'none'));
      }
    }
  }

  finish();
}

main().catch(() => {
  console.error('FAIL unexpected code=UNEXPECTED_FAILURE exit=1');
  process.exitCode = 1;
});
