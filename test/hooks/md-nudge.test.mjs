import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const HOOK_PATH = path.resolve('plugin/hooks/md-nudge.mjs');
const FORWARDER_PATH = path.resolve('src/hooks/md-nudge.mjs');

function makeTempDir(prefix = 'lav-md-nudge-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runHook(payload, { cwd, hookPath = HOOK_PATH } = {}) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return spawnSync(process.execPath, [hookPath], {
    input,
    cwd: cwd ?? process.cwd(),
    encoding: 'utf8',
  });
}

function withLavatoryWorkspace(fn) {
  const dir = makeTempDir();
  fs.mkdirSync(path.join(dir, '.lavatory'), { recursive: true });
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('plugin/hooks/md-nudge.mjs has zero external deps and stays within 90 lines', () => {
  const src = fs.readFileSync(HOOK_PATH, 'utf8');
  assert.ok(src.startsWith('#!/usr/bin/env node'), 'Expected node shebang');
  const lineCount = src.replace(/\r?\n$/, '').split(/\r?\n/).length;
  assert.ok(lineCount <= 90, `Expected <= 90 lines, got ${lineCount}`);
  const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.ok(imports.length > 0);
  for (const spec of imports) {
    assert.ok(spec.startsWith('node:'), `Expected node: built-in import, got "${spec}"`);
  }
});

test('src/hooks/md-nudge.mjs is a 2-line forwarder to plugin/hooks/md-nudge.mjs', () => {
  const src = fs.readFileSync(FORWARDER_PATH, 'utf8');
  const lines = src.replace(/\r?\n$/, '').split(/\r?\n/);
  assert.equal(lines.length, 2, `Expected 2 lines in forwarder, got ${lines.length}`);
  assert.equal(lines[0], '#!/usr/bin/env node');
  assert.equal(lines[1], "import '../../plugin/hooks/md-nudge.mjs';");

  withLavatoryWorkspace((dir) => {
    const nudge = runHook(
      { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'PLAN.md') } },
      { cwd: dir, hookPath: FORWARDER_PATH },
    );
    assert.equal(nudge.status, 0);
    const parsed = JSON.parse(nudge.stdout.trim());
    assert.equal(parsed.hookSpecificOutput?.hookEventName, 'PreToolUse');
    assert.ok(parsed.hookSpecificOutput?.additionalContext?.includes('node .lavatory/tools/lav.mjs apply --stdin'));

    const allowed = runHook(
      { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'README.md') } },
      { cwd: dir, hookPath: FORWARDER_PATH },
    );
    assert.equal(allowed.status, 0);
    assert.equal(allowed.stdout, '');
  });
});

test('formal whitelist paths exit 0 silently inside .lavatory/ workspace', () => {
  withLavatoryWorkspace((dir) => {
    const allowed = [
      'README.md',
      'README.zh-CN.md',
      'CHANGELOG.md',
      'CONTRIBUTING.md',
      'CODE_OF_CONDUCT.md',
      'LICENSE.md',
      'SECURITY.md',
      'PRIVACY.md',
      'AGENTS.md',
      'CLAUDE.md',
      'docs/guide.md',
      'docs/hosts/codex.md',
      '.github/PULL_REQUEST_TEMPLATE.md',
      '.restaurant/MENU.md',
      '.lavatory/HANDOFF.md',
      'skills/x/SKILL.md',
    ];
    for (const rel of allowed) {
      const res = runHook({
        tool_name: 'write_file',
        tool_input: { Path: path.join(dir, rel) },
      });
      assert.equal(res.status, 0, `Expected exit 0 for ${rel}`);
      assert.equal(res.stdout, '', `Expected silent stdout for whitelisted ${rel}`);
    }
  });
});

test('workspace without .lavatory/ exits 0 silently', () => {
  const dir = makeTempDir('lav-no-ws-');
  try {
    const res = runHook(
      {
        tool_name: 'write_file',
        tool_input: { Path: path.join(dir, 'PLAN.md') },
      },
      { cwd: dir },
    );
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('target outside .lavatory/ workspace exits 0 silently', () => {
  withLavatoryWorkspace((ws) => {
    const outside = makeTempDir('lav-outside-');
    try {
      const res = runHook(
        {
          tool_name: 'write_file',
          tool_input: { Path: path.join(outside, 'NOTES.md') },
        },
        { cwd: ws },
      );
      assert.equal(res.status, 0);
      assert.equal(res.stdout, '');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

test('non-write tools and non-markdown files exit 0 silently', () => {
  withLavatoryWorkspace((dir) => {
    for (const toolName of ['read_file', 'view_file', 'delete_file', 'grep_search', 'list_dir', 'edit_file']) {
      const res = runHook({
        tool_name: toolName,
        tool_input: { Path: path.join(dir, 'PLAN.md') },
      });
      assert.equal(res.status, 0);
      assert.equal(res.stdout, '', `Expected silent stdout for ${toolName}`);
    }

    const nonMd = runHook({
      tool_name: 'write_file',
      tool_input: { Path: path.join(dir, 'src/index.mjs') },
    });
    assert.equal(nonMd.status, 0);
    assert.equal(nonMd.stdout, '');
  });
});

test('stray markdown files nudge cleanly with exit 0 across Claude, Codex, and flat payloads', () => {
  withLavatoryWorkspace((dir) => {
    const cases = [
      {
        label: 'Flat write_file Path PLAN.md',
        payload: { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'PLAN.md') } },
      },
      {
        label: 'Claude src/NOTES.md',
        payload: { tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src/NOTES.md') } },
      },
      {
        label: 'Codex TargetFile',
        payload: { toolName: 'create_file', tool_input: { TargetFile: path.join(dir, 'SCRATCH.MD') } },
      },
      {
        label: 'Generic save path',
        payload: { name: 'save_file', tool_input: { path: 'NOTES.md' }, cwd: dir },
      },
    ];

    for (const { label, payload } of cases) {
      const res = runHook(payload, { cwd: dir });
      assert.equal(res.status, 0, `${label}: must exit 0`);
      const parsed = JSON.parse(res.stdout.trim());
      assert.equal(parsed.hookSpecificOutput?.hookEventName, 'PreToolUse', `${label}: hookEventName`);
      assert.ok(parsed.hookSpecificOutput?.additionalContext?.includes('node .lavatory/tools/lav.mjs apply --stdin'), `${label}: additionalContext apply --stdin`);
      assert.ok(parsed.hookSpecificOutput?.additionalContext?.includes('help write'), `${label}: additionalContext help write`);
      assert.ok(parsed.systemMessage?.includes('ignore'), `${label}: polite opt-out in systemMessage`);
    }
  });
});

test('malformed or empty stdin exits 0 silently', () => {
  for (const raw of ['', '   ', '{not-json']) {
    const res = runHook(raw);
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '');
  }
});

test('per-session cooldown nudges once per session and still nudges without session_id', () => {
  withLavatoryWorkspace((dir) => {
    const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const s1 = `s1-${nonce}`;
    const s2 = `s2-${nonce}`;
    const markerFor = (sid) =>
      path.join(
        os.tmpdir(),
        `lav-nudge-${createHash('sha256').update(`${path.resolve(dir)}\0${sid}`).digest('hex').slice(0, 16)}.flag`,
      );
    const m1 = markerFor(s1);
    const m2 = markerFor(s2);

    try {
      const first = runHook(
        { tool_name: 'write_file', session_id: s1, tool_input: { Path: path.join(dir, 'PLAN.md') } },
        { cwd: dir },
      );
      assert.equal(first.status, 0);
      assert.equal(JSON.parse(first.stdout.trim()).hookSpecificOutput?.hookEventName, 'PreToolUse');
      assert.equal(fs.existsSync(m1), true);

      const second = runHook(
        { tool_name: 'write_file', session_id: s1, tool_input: { Path: path.join(dir, 'NOTES.md') } },
        { cwd: dir },
      );
      assert.equal(second.status, 0);
      assert.equal(second.stdout, '');

      const otherSession = runHook(
        { tool_name: 'write_file', session_id: s2, tool_input: { Path: path.join(dir, 'NOTES.md') } },
        { cwd: dir },
      );
      assert.equal(otherSession.status, 0);
      assert.equal(JSON.parse(otherSession.stdout.trim()).hookSpecificOutput?.hookEventName, 'PreToolUse');
      assert.equal(fs.existsSync(m2), true);

      const noSession = runHook(
        { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'SCRATCH.md') } },
        { cwd: dir },
      );
      assert.equal(noSession.status, 0);
      assert.equal(JSON.parse(noSession.stdout.trim()).hookSpecificOutput?.hookEventName, 'PreToolUse');
    } finally {
      fs.rmSync(m1, { force: true });
      fs.rmSync(m2, { force: true });
    }
  });
});

test('AGY nested PreToolUse protocol handles silent whitelist, scratch.md after README.md, cooldown, and filePath alias', () => {
  withLavatoryWorkspace((dir) => {
    const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const conv1 = `agy-conv-1-${nonce}`;
    const conv2 = `agy-conv-2-${nonce}`;
    const markerFor = (cid) =>
      path.join(
        os.tmpdir(),
        `lav-nudge-${createHash('sha256').update(`${path.resolve(dir)}\0${cid}`).digest('hex').slice(0, 16)}.flag`,
      );
    const m1 = markerFor(conv1);
    const m2 = markerFor(conv2);

    try {
      // Whitelisted README.md and docs/** exit 0 silently and must not trigger cooldown.
      const readmeRes = runHook(
        {
          hookEventName: 'PreToolUse',
          toolCall: { id: 'call-readme', name: 'write_file', args: { path: path.join(dir, 'README.md') } },
          cwd: dir,
          conversationId: conv1,
        },
        { cwd: dir },
      );
      assert.equal(readmeRes.status, 0);
      assert.equal(readmeRes.stdout, '');

      const docsRes = runHook(
        {
          hookEventName: 'PreToolUse',
          toolCall: { id: 'call-docs', name: 'write_file', args: { path: path.join(dir, 'docs', 'guide.md') } },
          cwd: dir,
          conversationId: conv1,
        },
        { cwd: dir },
      );
      assert.equal(docsRes.status, 0);
      assert.equal(docsRes.stdout, '');

      // scratch.md after README.md whitelist in the same conversationId nudges with reason only (no decision/overwrite).
      const scratchRes = runHook(
        {
          hookEventName: 'PreToolUse',
          toolCall: { id: 'call-scratch', name: 'write_file', args: { path: path.join(dir, 'scratch.md') } },
          cwd: dir,
          conversationId: conv1,
        },
        { cwd: dir },
      );
      assert.equal(scratchRes.status, 0);
      const scratchParsed = JSON.parse(scratchRes.stdout.trim());
      assert.equal(typeof scratchParsed.reason, 'string');
      assert.ok(scratchParsed.reason.trim().length > 0);
      assert.ok(scratchParsed.reason.includes('node .lavatory/tools/lav.mjs apply --stdin'));
      assert.equal('decision' in scratchParsed, false, 'AGY output must not include decision');
      assert.equal('overwrite' in scratchParsed, false, 'AGY output must not include overwrite');

      // Second stray markdown write in the same conversationId is suppressed by cooldown.
      const cooldownRes = runHook(
        {
          hookEventName: 'PreToolUse',
          toolCall: { id: 'call-notes', name: 'write_file', args: { path: path.join(dir, 'NOTES.md') } },
          cwd: dir,
          conversationId: conv1,
        },
        { cwd: dir },
      );
      assert.equal(cooldownRes.status, 0);
      assert.equal(cooldownRes.stdout, '');

      // filePath alias in a fresh conversationId nudges with reason and no decision/overwrite.
      const filePathRes = runHook(
        {
          hookEventName: 'PreToolUse',
          toolCall: { id: 'call-filepath', name: 'write_file', args: { filePath: path.join(dir, 'PLAN.md') } },
          cwd: dir,
          conversationId: conv2,
        },
        { cwd: dir },
      );
      assert.equal(filePathRes.status, 0);
      const filePathParsed = JSON.parse(filePathRes.stdout.trim());
      assert.equal(typeof filePathParsed.reason, 'string');
      assert.ok(filePathParsed.reason.trim().length > 0);
      assert.ok(filePathParsed.reason.includes('node .lavatory/tools/lav.mjs apply --stdin'));
      assert.equal('decision' in filePathParsed, false, 'AGY output must not include decision');
      assert.equal('overwrite' in filePathParsed, false, 'AGY output must not include overwrite');
    } finally {
      fs.rmSync(m1, { force: true });
      fs.rmSync(m2, { force: true });
    }
  });
});
