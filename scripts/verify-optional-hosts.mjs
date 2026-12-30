#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const counts = { PASS: 0, SKIP: 0, FAIL: 0 };

function record(status, label, detail = '') {
  counts[status] += 1;
  process.stdout.write(`[${status}] ${label}${detail ? ` (${detail})` : ''}\n`);
}

function isExecFile(p) {
  try {
    if (!fs.statSync(p).isFile()) return false;
    if (!isWin) fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveBin(cmd) {
  if (!cmd) return null;
  const exts = isWin ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const hasSep = cmd.includes('/') || cmd.includes('\\');
  const dirs = hasSep ? [''] : (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const suffixes = isWin ? (path.extname(cmd) ? ['', ...exts] : exts) : [''];
  for (const dir of dirs) {
    const base = hasSep ? path.resolve(cmd) : path.join(dir, cmd);
    for (const ext of suffixes) {
      if (isExecFile(`${base}${ext}`)) return `${base}${ext}`;
    }
  }
  return null;
}

function spawnBin(resolved, args, opts) {
  if (isWin && /\.(cmd|bat)$/i.test(resolved)) {
    const q = (s) => (/[\s"&|<>^()]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const cmdline = [q(resolved), ...args.map(q)].join(' ');
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmdline}"`], {
      ...opts,
      windowsVerbatimArguments: true,
      windowsHide: true,
    });
  }
  return spawnSync(resolved, args, { ...opts, windowsHide: true });
}

function parseJson(text) {
  try {
    return JSON.parse((text || '').trim());
  } catch {
    return null;
  }
}

function pathExists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function parseCliArgs(argv) {
  let agyOut = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--agy-out') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        return { agyOut: null, error: '--agy-out requires a nonexistent target path' };
      }
      agyOut = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('--agy-out=')) {
      const val = arg.slice('--agy-out='.length);
      if (!val) return { agyOut: null, error: '--agy-out requires a nonexistent target path' };
      agyOut = path.resolve(val);
    } else {
      return { agyOut: null, error: `unknown argument: ${arg}` };
    }
  }
  if (agyOut && pathExists(agyOut)) {
    return { agyOut: null, error: `--agy-out path already exists: ${agyOut}` };
  }
  return { agyOut, error: null };
}

function buildAgyPluginDir(destDir) {
  const pluginSrc = path.join(repoRoot, 'plugin');
  const requiredFiles = ['plugin.json', 'hooks.json', 'feature-settings.mjs', path.join('hooks', 'md-nudge.mjs')];
  for (const rel of requiredFiles) {
    const src = path.join(pluginSrc, rel);
    if (!fs.existsSync(src)) {
      throw new Error(`missing required plugin file: ${rel}`);
    }
    const dst = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  for (const dirName of ['assets', 'skills', 'rules']) {
    const src = path.join(pluginSrc, dirName);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(destDir, dirName), { recursive: true });
    }
  }

  const rootAgents = path.join(pluginSrc, 'AGENTS.md');
  if (fs.existsSync(rootAgents)) {
    fs.copyFileSync(rootAgents, path.join(destDir, 'AGENTS.md'));
  }

  const mcpSrc = path.join(pluginSrc, 'mcp_config.json');
  if (!fs.existsSync(mcpSrc)) {
    throw new Error('missing required plugin file: mcp_config.json');
  }
  const mcpCfg = JSON.parse(fs.readFileSync(mcpSrc, 'utf8'));
  const servers = mcpCfg?.mcpServers;
  if (!servers || typeof servers !== 'object' || !servers['mcp-agent-lavatory']) {
    throw new Error('plugin/mcp_config.json missing mcpServers["mcp-agent-lavatory"]');
  }
  const nextServers = {};
  for (const [key, val] of Object.entries(servers)) {
    nextServers[key === 'mcp-agent-lavatory' ? 'lav' : key] = val;
  }
  const nextMcpCfg = { ...mcpCfg, mcpServers: nextServers };
  fs.writeFileSync(path.join(destDir, 'mcp_config.json'), `${JSON.stringify(nextMcpCfg, null, 2)}\n`, 'utf8');
}

function runValidate(label, binName, resolved, args) {
  if (!resolved) return record('SKIP', label, `${binName} not found`);
  const res = spawnBin(resolved, args, { cwd: repoRoot, encoding: 'utf8', timeout: 30000 });
  if (res.error) return record('FAIL', label, res.error.code || res.error.message);
  const parsed = parseJson(res.stdout);
  const errCount = Array.isArray(parsed?.errors) ? parsed.errors.length : 0;
  const warnCount = Array.isArray(parsed?.warnings) ? parsed.warnings.length : 0;
  const strictFail = args.includes('--strict') && warnCount > 0;
  const invalid = !parsed || parsed.valid === false || parsed.ok === false || parsed.success === false || errCount > 0 || strictFail;
  if (res.status !== 0 || invalid) {
    const why = !parsed
      ? `exit ${res.status}, non-JSON`
      : errCount > 0
        ? `exit ${res.status}, errors=${errCount}`
        : warnCount > 0
          ? `exit ${res.status}, warnings=${warnCount}`
          : `exit ${res.status}, invalid`;
    return record('FAIL', label, why);
  }
  return record('PASS', label);
}

function runHookChecks(agyDir) {
  const hookScript = path.join(repoRoot, 'plugin', 'hooks', 'md-nudge.mjs');
  const agyHookScript = agyDir ? path.join(agyDir, 'hooks', 'md-nudge.mjs') : hookScript;
  const agyHooksCfgPath = agyDir ? path.join(agyDir, 'hooks.json') : path.join(repoRoot, 'plugin', 'hooks.json');

  let hasWriteHook = false;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'plugin', 'hooks', 'hooks.json'), 'utf8'));
    hasWriteHook = (cfg?.hooks?.PreToolUse || []).some(
      (e) => e?.matcher === 'Write' && (e.hooks || []).some((h) => String(h?.command || '').includes('md-nudge.mjs'))
    );
  } catch {
    hasWriteHook = false;
  }
  if (!hasWriteHook || !fs.existsSync(hookScript)) {
    record('FAIL', 'hook PreToolUse Write wiring', 'missing Write hook or md-nudge.mjs');
  }

  let hasAgyHook = false;
  try {
    const agyCfg = JSON.parse(fs.readFileSync(agyHooksCfgPath, 'utf8'));
    const groups = Object.values(agyCfg || {});
    hasAgyHook =
      groups.every((group) => !group?.PreToolUse) &&
      groups.some((group) =>
        (group?.PostToolUse || []).some(
          (e) =>
            typeof e?.matcher === 'string' &&
            new RegExp(`^(?:${e.matcher})$`).test('write_file') &&
            (e.hooks || []).some((h) => String(h?.command || '').includes('md-nudge.mjs'))
        )
      );
  } catch {
    hasAgyHook = false;
  }
  if (!hasAgyHook || !fs.existsSync(agyHookScript)) {
    record('FAIL', 'hook PostToolUse AGY write_file wiring', 'missing PostToolUse-only write_file hook or md-nudge.mjs');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-opt-hosts-'));
  try {
    const wsDir = path.join(tmpDir, 'ws');
    const otherDir = path.join(tmpDir, 'other');
    const configDir = path.join(tmpDir, 'config');
    const enabledConfigDir = path.join(tmpDir, 'config-enabled');
    fs.mkdirSync(path.join(wsDir, '.lavatory'), { recursive: true });
    fs.mkdirSync(path.join(wsDir, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(otherDir, '.lavatory'), { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(enabledConfigDir, { recursive: true });
    fs.writeFileSync(
      path.join(enabledConfigDir, 'features.json'),
      `${JSON.stringify({ version: 1, features: { 'md-nudge': true } }, null, 2)}\n`,
      'utf8'
    );

    const baseEnv = { ...process.env, LAVATORY_CONFIG_DIR: configDir };
    delete baseEnv.LAVATORY_MD_NUDGE;
    delete baseEnv.LAVATORY_NUDGE_NO_COOLDOWN;

    const runHook = (scriptPath, payload, { enableNudge = false, cwd = wsDir, configDir: hookConfigDir = configDir } = {}) =>
      spawnSync(process.execPath, [scriptPath], {
        cwd,
        input: JSON.stringify(payload),
        encoding: 'utf8',
        timeout: 10000,
        windowsHide: true,
        env: enableNudge
          ? { ...baseEnv, LAVATORY_CONFIG_DIR: hookConfigDir, LAVATORY_MD_NUDGE: '1' }
          : { ...baseEnv, LAVATORY_CONFIG_DIR: hookConfigDir },
      });

    const isSilent = (res) =>
      !res.error && res.status === 0 && !(res.stdout || '').trim() && !(res.stderr || '').trim();
    const hasJotNudge = (text) =>
      typeof text === 'string' &&
      text.includes('Optional: temp .md detected') &&
      text.includes('node .lavatory/tools/lav.mjs jot "<note>"');

    if (hasWriteHook && fs.existsSync(hookScript)) {
      const defaultOffRes = runHook(
        hookScript,
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Write',
          tool_input: { file_path: path.join(wsDir, 'scratch.md') },
          cwd: wsDir,
        },
        { enableNudge: false }
      );
      if (!isSilent(defaultOffRes)) {
        record('FAIL', 'hook PreToolUse Write scratch.md default-off silent', `exit ${defaultOffRes.status ?? 'err'}`);
      } else {
        record('PASS', 'hook PreToolUse Write scratch.md default-off silent');
      }

      const docsRes = runHook(
        hookScript,
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Write',
          tool_input: { file_path: path.join(wsDir, 'docs', 'guide.md') },
          cwd: wsDir,
        },
        { enableNudge: true }
      );
      if (!isSilent(docsRes)) {
        record('FAIL', 'hook PreToolUse Write docs/** silent', `exit ${docsRes.status ?? 'err'}`);
      } else {
        record('PASS', 'hook PreToolUse Write docs/** silent');
      }

      const crossRootRes = runHook(
        hookScript,
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Write',
          tool_input: { file_path: path.join(otherDir, 'scratch.md') },
          cwd: wsDir,
        },
        { enableNudge: true }
      );
      if (!isSilent(crossRootRes)) {
        record('FAIL', 'hook PreToolUse Write cross-root scratch.md silent', `exit ${crossRootRes.status ?? 'err'}`);
      } else {
        record('PASS', 'hook PreToolUse Write cross-root scratch.md silent');
      }

      const scratchRes = runHook(
        hookScript,
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Write',
          tool_input: { file_path: path.join(wsDir, 'scratch.md') },
          cwd: wsDir,
        },
        { enableNudge: true }
      );
      const parsed = parseJson(scratchRes.stdout);
      const ctx = parsed?.hookSpecificOutput?.additionalContext;
      if (
        scratchRes.error ||
        scratchRes.status !== 0 ||
        Boolean((scratchRes.stderr || '').trim()) ||
        parsed?.hookSpecificOutput?.hookEventName !== 'PreToolUse' ||
        !hasJotNudge(ctx) ||
        parsed?.systemMessage !== ctx
      ) {
        record('FAIL', 'hook PreToolUse Write scratch.md context', `exit ${scratchRes.status ?? 'err'}`);
      } else {
        record('PASS', 'hook PreToolUse Write scratch.md context');
      }
    }

    if (hasAgyHook && fs.existsSync(agyHookScript)) {
      const hasOverwriteNudge = (parsed, originalResult) => {
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
        const keys = Object.keys(parsed);
        if (keys.length !== 1 || keys[0] !== 'overwriteResult') return false;
        const value = parsed.overwriteResult;
        if (typeof value !== 'string' || !value.startsWith(`${originalResult}\n`)) return false;
        return hasJotNudge(value.slice(originalResult.length + 1));
      };

      const agyDefaultOffRes = runHook(
        agyHookScript,
        {
          hookEventName: 'PostToolUse',
          toolCall: {
            id: 'call-agy-default-off',
            name: 'write_file',
            args: { path: path.join(wsDir, 'scratch.md') },
          },
          result: 'Wrote scratch.md.',
          cwd: wsDir,
          conversationId: 'conv-opt-hosts-agy',
        },
        { enableNudge: false }
      );
      if (!isSilent(agyDefaultOffRes)) {
        record('FAIL', 'hook PostToolUse AGY write_file scratch.md default-off silent', `exit ${agyDefaultOffRes.status ?? 'err'}`);
      } else {
        record('PASS', 'hook PostToolUse AGY write_file scratch.md default-off silent');
      }

      const agyDocsRes = runHook(
        agyHookScript,
        {
          hookEventName: 'PostToolUse',
          toolCall: {
            id: 'call-agy-docs',
            name: 'write_file',
            args: { path: path.join(wsDir, 'docs', 'guide.md') },
          },
          result: 'Wrote docs/guide.md.',
          cwd: wsDir,
          conversationId: 'conv-opt-hosts-agy',
        },
        { enableNudge: true }
      );
      if (!isSilent(agyDocsRes)) {
        record('FAIL', 'hook PostToolUse AGY write_file docs/** silent', `exit ${agyDocsRes.status ?? 'err'}`);
      } else {
        record('PASS', 'hook PostToolUse AGY write_file docs/** silent');
      }

      const agyCrossRootRes = runHook(
        agyHookScript,
        {
          hookEventName: 'PostToolUse',
          toolCall: {
            id: 'call-agy-cross-root',
            name: 'write_file',
            args: { path: path.join(otherDir, 'scratch.md') },
          },
          result: 'Wrote scratch.md.',
          cwd: wsDir,
          conversationId: 'conv-opt-hosts-agy',
        },
        { enableNudge: true }
      );
      if (!isSilent(agyCrossRootRes)) {
        record('FAIL', 'hook PostToolUse AGY write_file cross-root scratch.md silent', `exit ${agyCrossRootRes.status ?? 'err'}`);
      } else {
        record('PASS', 'hook PostToolUse AGY write_file cross-root scratch.md silent');
      }

      const agyEmptyResultRes = runHook(
        agyHookScript,
        {
          hookEventName: 'PostToolUse',
          toolCall: {
            id: 'call-agy-empty-result',
            name: 'write_file',
            args: { path: path.join(wsDir, 'scratch.md') },
          },
          result: '',
          cwd: wsDir,
          conversationId: 'conv-opt-hosts-agy',
        },
        { enableNudge: true }
      );
      if (!isSilent(agyEmptyResultRes)) {
        record('FAIL', 'hook PostToolUse AGY write_file empty result silent', `exit ${agyEmptyResultRes.status ?? 'err'}`);
      } else {
        record('PASS', 'hook PostToolUse AGY write_file empty result silent');
      }

      const agyOriginalResult = 'Wrote scratch.md (12 bytes)';
      const agyScratchRes = runHook(
        agyHookScript,
        {
          hookEventName: 'PostToolUse',
          toolCall: {
            id: 'call-agy-scratch',
            name: 'write_file',
            args: { path: path.join(wsDir, 'scratch.md') },
          },
          result: agyOriginalResult,
          cwd: wsDir,
          conversationId: 'conv-opt-hosts-agy',
        },
        { enableNudge: true }
      );
      const agyParsed = parseJson(agyScratchRes.stdout);
      if (
        agyScratchRes.error ||
        agyScratchRes.status !== 0 ||
        Boolean((agyScratchRes.stderr || '').trim()) ||
        !hasOverwriteNudge(agyParsed, agyOriginalResult)
      ) {
        record('FAIL', 'hook PostToolUse AGY write_file scratch.md overwriteResult', `exit ${agyScratchRes.status ?? 'err'}`);
      } else {
        record('PASS', 'hook PostToolUse AGY write_file scratch.md overwriteResult');
      }

      const agyConfigOriginalResult = 'Wrote scratch.md via config-enabled';
      const agyConfigRes = runHook(
        agyHookScript,
        {
          hookEventName: 'PostToolUse',
          toolCall: {
            id: 'call-agy-config-enabled',
            name: 'write_file',
            args: { path: path.join(wsDir, 'scratch.md') },
          },
          result: agyConfigOriginalResult,
          cwd: wsDir,
          conversationId: 'conv-opt-hosts-agy',
        },
        { enableNudge: false, configDir: enabledConfigDir }
      );
      const agyConfigParsed = parseJson(agyConfigRes.stdout);
      if (
        agyConfigRes.error ||
        agyConfigRes.status !== 0 ||
        Boolean((agyConfigRes.stderr || '').trim()) ||
        !hasOverwriteNudge(agyConfigParsed, agyConfigOriginalResult)
      ) {
        record('FAIL', 'hook PostToolUse AGY write_file scratch.md config-enabled overwriteResult', `exit ${agyConfigRes.status ?? 'err'}`);
      } else {
        record('PASS', 'hook PostToolUse AGY write_file scratch.md config-enabled overwriteResult');
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function main() {
  const { agyOut, error: argError } = parseCliArgs(process.argv.slice(2));
  if (argError) {
    record('FAIL', 'cli args', argError);
    process.stdout.write(`Summary: pass=${counts.PASS} skip=${counts.SKIP} fail=${counts.FAIL}\n`);
    process.exitCode = 1;
    return;
  }

  const claudeBin = resolveBin('claude');
  runValidate('claude plugin validate ./plugin', 'claude', claudeBin, ['plugin', 'validate', './plugin', '--strict', '--json']);
  runValidate('claude plugin validate ./.claude-plugin/marketplace.json', 'claude', claudeBin, ['plugin', 'validate', './.claude-plugin/marketplace.json', '--strict', '--json']);

  const agyDir = agyOut || fs.mkdtempSync(path.join(os.tmpdir(), 'lav-agy-plugin-'));
  const keepAgyDir = Boolean(agyOut);
  try {
    if (keepAgyDir) {
      fs.mkdirSync(agyDir, { recursive: true });
    }
    try {
      buildAgyPluginDir(agyDir);
      record('PASS', 'build dedicated AGY plugin dir', keepAgyDir ? agyDir : 'temp');
    } catch (err) {
      record('FAIL', 'build dedicated AGY plugin dir', err?.message || String(err));
      runHookChecks(null);
      process.stdout.write(`Summary: pass=${counts.PASS} skip=${counts.SKIP} fail=${counts.FAIL}\n`);
      process.exitCode = 1;
      return;
    }

    const agyName = (process.env.AGY_BIN || '').trim() || 'agy';
    runValidate(`agy plugin validate ${keepAgyDir ? agyDir : '<dedicated-temp>'}`, agyName, resolveBin(agyName), ['plugin', 'validate', agyDir, '--strict', '--json']);
    runHookChecks(agyDir);
  } finally {
    if (!keepAgyDir) {
      fs.rmSync(agyDir, { recursive: true, force: true });
    }
  }

  process.stdout.write(`Summary: pass=${counts.PASS} skip=${counts.SKIP} fail=${counts.FAIL}\n`);
  process.exitCode = counts.FAIL > 0 ? 1 : 0;
}

main();
