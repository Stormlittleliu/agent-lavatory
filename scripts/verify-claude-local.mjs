#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = path.join(repoRoot, 'plugin');
const cliPath = path.join(repoRoot, 'src', 'cli', 'cli.mjs');
const isWin = process.platform === 'win32';
const TIMEOUT_MS = 45000;
const NUDGE_MARKER = 'Optional: temp .md detected';

function resolveBin(cmd) {
  const exts = isWin ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = path.join(dir, `${cmd}${ext}`);
      try {
        if (!fs.statSync(p).isFile()) continue;
        if (!isWin) fs.accessSync(p, fs.constants.X_OK);
        return p;
      } catch {}
    }
  }
  return null;
}

function killTree(pid) {
  if (!pid) return;
  if (isWin) return void spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch {} }
}

function buildSafeEnv(isoHome, isoConfig, baseUrl, enableNudge) {
  const keep = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'ComSpec', 'SYSTEMDRIVE', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM'];
  const env = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  Object.assign(env, {
    HOME: isoHome,
    USERPROFILE: isoHome,
    CLAUDE_CONFIG_DIR: isoConfig,
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_API_KEY: 'sk-ant-local-dummy-000000',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_COST_WARNINGS: '1',
    NO_PROXY: '127.0.0.1,localhost',
  });
  if (isWin) Object.assign(env, { APPDATA: path.join(isoHome, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(isoHome, 'AppData', 'Local') });
  if (enableNudge) env.LAVATORY_MD_NUDGE = '1';
  return env;
}

const hasToolResult = (msgs) => Array.isArray(msgs) && msgs.some((m) => Array.isArray(m?.content) && m.content.some((b) => b?.type === 'tool_result'));
const hasNudgeInMessages = (msgs) => Array.isArray(msgs) && JSON.stringify(msgs).includes(NUDGE_MARKER);
const sendSse = (res, ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);

function createMockServer(state) {
  return http.createServer((req, res) => {
    const pathname = (req.url || '').split('?')[0];
    if (req.method !== 'POST') {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{"error":"not_found"}');
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {}
      if (pathname.endsWith('/count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"input_tokens":1}');
      }
      if (!pathname.endsWith('/messages')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end('{"error":"not_found"}');
      }
      state.requests += 1;
      const done = hasToolResult(body.messages);
      if (done) {
        state.nextMessagesCount += 1;
        if (hasNudgeInMessages(body.messages)) state.sawNudgeInMessages = true;
      }
      const model = typeof body.model === 'string' && body.model ? body.model : 'claude-sonnet-4-20250514';
      const id = `msg_lav_${state.requests}`;
      const stopReason = done ? 'end_turn' : 'tool_use';
      const block = done
        ? { type: 'text', text: 'DONE' }
        : { type: 'tool_use', id: `toolu_lav_${state.requests}`, name: 'Write', input: { file_path: state.filePath, content: state.content } };
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model, content: [block], stop_reason: stopReason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
      sendSse(res, 'message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } });
      sendSse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: done ? { type: 'text', text: '' } : { type: 'tool_use', id: block.id, name: block.name, input: {} } });
      sendSse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: done ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
      sendSse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 });
      sendSse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } });
      sendSse(res, 'message_stop', { type: 'message_stop' });
      res.end();
    });
  });
}

function runClaude(bin, args, opts) {
  return new Promise((resolve) => {
    const isScript = isWin && /\.(cmd|bat)$/i.test(bin);
    const q = (s) => (/[\s"&|<>^()]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const cmd = isScript ? (process.env.ComSpec || 'cmd.exe') : bin;
    const cmdArgs = isScript ? ['/d', '/s', '/c', `"${[q(bin), ...args.map(q)].join(' ')}"`] : args;
    const child = spawn(cmd, cmdArgs, { ...opts, detached: !isWin, windowsHide: true, windowsVerbatimArguments: isScript, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, TIMEOUT_MS);
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => { clearTimeout(timer); resolve({ status: null, stdout, stderr: err.code || err.message, timedOut }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, stdout, stderr, timedOut }); });
  });
}

function checkStreamEvents(stdout) {
  let sawHookEvent = false;
  let sawNudge = false;
  const hookSubtypes = new Set();
  for (const line of stdout.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    if (t.includes(NUDGE_MARKER)) sawNudge = true;
    try {
      const ev = JSON.parse(t);
      if (ev?.type === 'system') {
        const subtype = typeof ev?.subtype === 'string' ? ev.subtype : '';
        if (/^hook(?:_[a-z0-9_]+)?$/i.test(subtype)) {
          sawHookEvent = true;
          hookSubtypes.add(subtype);
        }
      }
    } catch {}
  }
  return { sawHookEvent, hookSubtypes: [...hookSubtypes].sort(), sawNudge };
}

async function main() {
  const claudeBin = resolveBin('claude');
  const gitBin = resolveBin('git');
  if (!claudeBin || !gitBin) {
    process.stdout.write(`[FAIL] missing binary: ${!claudeBin ? 'claude ' : ''}${!gitBin ? 'git' : ''}\n`);
    process.exitCode = 1;
    return;
  }
  const isoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-claude-smoke-'));
  const isoHome = path.join(isoRoot, 'home');
  const isoConfig = path.join(isoRoot, 'config');
  const wsDir = path.join(isoRoot, 'ws');
  const settingsPath = path.join(isoRoot, 'settings.json');
  const state = { filePath: '', content: '# Lavatory smoke\n', requests: 0, nextMessagesCount: 0, sawNudgeInMessages: false };
  const server = createMockServer(state);
  let failures = 0;

  try {
    for (const d of [isoHome, isoConfig, wsDir]) fs.mkdirSync(d, { recursive: true });
    if (spawnSync(gitBin, ['init'], { cwd: wsDir, encoding: 'utf8', windowsHide: true }).status !== 0) throw new Error('git init failed');
    if (spawnSync(process.execPath, [cliPath, 'init', '--workspace', wsDir], { cwd: wsDir, encoding: 'utf8', windowsHide: true }).status !== 0) throw new Error('lavatory init failed');
    fs.writeFileSync(settingsPath, JSON.stringify({ permissions: { allow: [`Write(${wsDir.split(path.sep).join('/')}/**)`] } }), 'utf8');
    await new Promise((res) => server.listen(0, '127.0.0.1', res));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const cases = [
      { name: 'default-off debug-notes.md', file: 'debug-notes.md', enableNudge: false, expectNudge: false },
      { name: 'enabled debug-notes.md', file: 'debug-notes.md', enableNudge: true, expectNudge: true },
      { name: 'enabled README.md', file: 'README.md', enableNudge: true, expectNudge: false },
    ];
    for (const c of cases) {
      Object.assign(state, { filePath: path.join(wsDir, c.file), requests: 0, nextMessagesCount: 0, sawNudgeInMessages: false });
      fs.rmSync(state.filePath, { force: true });
      const args = ['-p', 'Write', '--plugin-dir', pluginDir, '--settings', settingsPath, '--tools', 'Write', '--allowedTools', 'Write', '--verbose', '--output-format', 'stream-json', '--include-hook-events', '--no-session-persistence'];
      const res = await runClaude(claudeBin, args, { cwd: wsDir, env: buildSafeEnv(isoHome, isoConfig, baseUrl, c.enableNudge) });
      const wrote = fs.existsSync(state.filePath);
      const { sawHookEvent, hookSubtypes, sawNudge } = checkStreamEvents(res.stdout);
      const ok = !res.timedOut && res.status === 0 && state.requests > 0 && state.nextMessagesCount > 0 && wrote && sawNudge === c.expectNudge && state.sawNudgeInMessages === c.expectNudge;
      if (!ok) failures += 1;
      const hint = state.requests === 0 && /auth|login|api.?key|credential/i.test(res.stdout + res.stderr) ? ' auth-required' : '';
      const hookEvStatus = sawHookEvent ? `true(${hookSubtypes.join(',')})` : 'false';
      process.stdout.write(`[${ok ? 'PASS' : 'FAIL'}] ${c.name} (exit=${res.status ?? 'err'} req=${state.requests} nextMsg=${state.nextMessagesCount} wrote=${wrote} hookEv=${hookEvStatus} streamNudge=${sawNudge} msgNudge=${state.sawNudgeInMessages} expectNudge=${c.expectNudge} timedOut=${res.timedOut}${hint})\n`);
    }
  } catch (err) {
    failures += 1;
    process.stdout.write(`[FAIL] setup: ${err?.message || String(err)}\n`);
  } finally {
    await new Promise((res) => server.close(() => res()));
    fs.rmSync(isoRoot, { recursive: true, force: true });
  }
  process.exitCode = failures > 0 ? 1 : 0;
}

await main();
